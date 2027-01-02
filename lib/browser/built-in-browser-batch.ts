import "server-only";

import { cdpScroll } from "./dom-input";
import { cdpNavigate } from "./navigation";
import { fetchCdpHttp, normalizeCdpWsUrl } from "./pool";
import { CdpSession } from "./session";
import { detectSensitiveBrowserPage } from "./built-in-browser-helpers";
import { normalizeVirtualBrowserUrl } from "./live-mirror-input";
import { reportAiBrowserActivity, setMirrorControlMode } from "./live-mirror-state";
import type { CdpTabInfo } from "./types";

export interface CompactDigestLike {
  url?: string;
  title?: string;
  textSample: string;
}

export interface BatchPageResult {
  url: string;
  title?: string;
  pageText?: string;
  ok: boolean;
  pausedForUser?: boolean;
  pauseReason?: "payment" | "captcha";
  error?: string;
}

const PARALLEL_BATCH_CONCURRENCY = 3;

async function openBackgroundCdpTab(port: number): Promise<{ id: string; wsUrl: string } | null> {
  for (const method of ["PUT", "GET"] as const) {
    try {
      const res = await fetchCdpHttp(port, "/json/new?about:blank", {
        method,
        timeoutMs: 1_800,
      });
      if (!res || !res.ok) continue;
      const data = (await res.json()) as { id?: string; webSocketDebuggerUrl?: string };
      if (data?.id && data?.webSocketDebuggerUrl) {
        return { id: data.id, wsUrl: normalizeCdpWsUrl(data.webSocketDebuggerUrl) };
      }
    } catch {
      // Try fallback method or fall back to single-tab mode
    }
  }
  return null;
}

async function closeBackgroundCdpTab(port: number, tabId: string): Promise<void> {
  try {
    await fetchCdpHttp(port, `/json/close/${encodeURIComponent(tabId)}`, {
      timeoutMs: 1_500,
    });
  } catch {
    // Non-fatal tab close error
  }
}

async function inspectUrlInBackgroundTab(
  port: number,
  targetUrl: string,
  deadline: number
): Promise<BatchPageResult | null> {
  const bgTab = await openBackgroundCdpTab(port);
  if (!bgTab) return null; // Runtime doesn't support /json/new -> caller falls back to locked tab

  let session: CdpSession | null = null;
  try {
    session = await CdpSession.acquire(bgTab.wsUrl, 4_000);
    await session.send("Page.enable", {}, 2_500).catch(() => {});
    await session.send("Page.navigate", { url: targetUrl }, 8_000);

    // Smart readiness poll: wait for readyState + non-empty body up to remaining budget (max 4.5s)
    const waitUntil = Math.min(deadline, Date.now() + 4_500);
    let snap: { url: string; title: string; text: string; ready: string } | null = null;
    while (Date.now() < waitUntil) {
      snap = await session
        .evalJson<{ url: string; title: string; text: string; ready: string }>(
          `(() => ({
            url: location.href || "",
            title: document.title || "",
            ready: document.readyState || "",
            text: (document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 2200)
          }))()`,
          1_800
        )
        .catch(() => null);
      if (snap && snap.ready === "complete" && snap.text.length >= 60 && !snap.url.startsWith("about:")) {
        break;
      }
      await new Promise((r) => setTimeout(r, 180));
    }

    const resolvedUrl = snap?.url || targetUrl;
    const resolvedTitle = snap?.title || "";
    const textSample = snap?.text || "";
    const postSensitive = detectSensitiveBrowserPage({
      url: resolvedUrl,
      title: resolvedTitle,
      textSample,
    });
    if (postSensitive.sensitive) {
      setMirrorControlMode("manual");
      return {
        url: resolvedUrl,
        title: resolvedTitle,
        ok: false,
        pausedForUser: true,
        pauseReason: postSensitive.reason,
        error: postSensitive.message,
      };
    }
    return {
      url: resolvedUrl,
      title: resolvedTitle,
      pageText: textSample,
      ok: true,
    };
  } catch (err) {
    return {
      url: targetUrl,
      ok: false,
      error: err instanceof Error ? err.message : "Background tab inspection failed",
    };
  } finally {
    if (session) {
      try {
        session.close();
      } catch {
        // ignore
      }
    }
    await closeBackgroundCdpTab(port, bgTab.id);
  }
}

export async function executeBatchInspectUrls(params: {
  port: number;
  urls: string[];
  tabMatch?: string;
  resolveTargetTab: (port: number, tabMatch?: string) => Promise<CdpTabInfo | null>;
  captureCompactPageDigest: (
    port: number,
    opts?: { tabMatch?: string; waitIfLoading?: boolean }
  ) => Promise<CompactDigestLike | null>;
}) {
  const { port, tabMatch, resolveTargetTab, captureCompactPageDigest } = params;
  const rawUrls = (params.urls ?? []).map((u) => String(u || "").trim()).filter(Boolean).slice(0, 5);
  if (rawUrls.length === 0) {
    return { ok: false, action: "batch_inspect_urls" as const, port, error: "urls array (1-5 URLs) is required." };
  }

  const batchDeadline = Date.now() + 35_000;
  const pages: BatchPageResult[] = new Array(rawUrls.length);
  const validatedIndices: Array<{ idx: number; url: string }> = [];

  for (let i = 0; i < rawUrls.length; i++) {
    const candidate = rawUrls[i];
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(/^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`);
    } catch {
      pages[i] = { url: candidate, ok: false, error: "Malformed URL rejected in batch_inspect_urls." };
      continue;
    }
    if ((parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || parsedUrl.username || parsedUrl.password) {
      pages[i] = { url: candidate, ok: false, error: "Unsupported protocol or embedded credentials in URL." };
      continue;
    }
    const normalized = normalizeVirtualBrowserUrl(parsedUrl.toString());
    if (!normalized.ok) {
      pages[i] = { url: candidate, ok: false, error: normalized.error };
      continue;
    }
    const preSensitive = detectSensitiveBrowserPage({ url: normalized.url });
    if (preSensitive.sensitive) {
      setMirrorControlMode("manual");
      pages[i] = {
        url: normalized.url,
        ok: false,
        pausedForUser: true,
        pauseReason: preSensitive.reason,
        error: preSensitive.message,
      };
      break;
    }
    validatedIndices.push({ idx: i, url: normalized.url });
  }

  let usedParallelTabs = false;
  let parallelUnsupported = false;
  if (validatedIndices.length >= 2) {
    // Run up to 3 background CDP tabs concurrently (cuts 5-page inspection from ~35s to ~8-12s!)
    reportAiBrowserActivity({ status: "Analyzing", targetLabel: `Inspecting ${validatedIndices.length} URLs in parallel` });
    let cursor = 0;
    const workerCount = Math.min(PARALLEL_BATCH_CONCURRENCY, validatedIndices.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < validatedIndices.length && !parallelUnsupported) {
          if (Date.now() > batchDeadline) break;
          const job = validatedIndices[cursor++];
          const res = await inspectUrlInBackgroundTab(port, job.url, batchDeadline);
          if (res === null) {
            parallelUnsupported = true;
            break;
          }
          usedParallelTabs = true;
          pages[job.idx] = res;
        }
      })
    );
  }

  // Fallback for single URL or single-tab runtimes where /json/new isn't supported
  const remaining = validatedIndices.filter((j) => !pages[j.idx]);
  if (remaining.length > 0) {
    const lockedTab = await resolveTargetTab(port, tabMatch);
    const lockedTabId = lockedTab?.id;
    for (const job of remaining) {
      if (Date.now() > batchDeadline) {
        pages[job.idx] = { url: job.url, ok: false, error: "Batch time budget (35s) exceeded." };
        break;
      }
      const navRes = await cdpNavigate(job.url, lockedTabId || tabMatch, false, port);
      if (!navRes.ok) {
        pages[job.idx] = { url: job.url, ok: false, error: navRes.error || "Navigation failed" };
        continue;
      }
      const digest = await captureCompactPageDigest(port, { tabMatch: lockedTabId || tabMatch, waitIfLoading: true });
      const resolvedUrl = digest?.url || navRes.url || job.url;
      const resolvedTitle = digest?.title || navRes.title;
      const postSensitive = detectSensitiveBrowserPage({
        url: resolvedUrl,
        title: resolvedTitle,
        textSample: digest?.textSample,
      });
      if (postSensitive.sensitive) {
        setMirrorControlMode("manual");
        pages[job.idx] = {
          url: resolvedUrl,
          title: resolvedTitle,
          ok: false,
          pausedForUser: true,
          pauseReason: postSensitive.reason,
          error: postSensitive.message,
        };
        break;
      }
      pages[job.idx] = {
        url: resolvedUrl,
        title: resolvedTitle,
        pageText: digest?.textSample || "",
        ok: true,
      };
    }
  }

  const finalPages = pages.filter(Boolean);
  const pausedEntry = finalPages.find((p) => p.pausedForUser);
  const okCount = finalPages.filter((p) => p.ok).length;
  const lastOk = [...finalPages].reverse().find((p) => p.ok);
  return {
    ok: okCount > 0,
    action: "batch_inspect_urls" as const,
    port,
    url: lastOk?.url ?? finalPages[finalPages.length - 1]?.url,
    title: lastOk?.title,
    ...(pausedEntry ? { pausedForUser: true, pauseReason: pausedEntry.pauseReason } : {}),
    data: {
      pages: finalPages,
      okCount,
      totalRequested: rawUrls.length,
      parallelTabs: usedParallelTabs,
    },
    detail: `Inspected ${okCount}/${rawUrls.length} URLs in one Built-in Browser batch${usedParallelTabs ? " (parallel tabs)" : ""}.`,
  };
}

export async function executeExpandSections(params: {
  port: number;
  tabMatch?: string;
  resolveTargetTab: (port: number, tabMatch?: string) => Promise<CdpTabInfo | null>;
  captureCompactPageDigest: (
    port: number,
    opts?: { tabMatch?: string; waitIfLoading?: boolean }
  ) => Promise<CompactDigestLike | null>;
}) {
  const { port, tabMatch, resolveTargetTab, captureCompactPageDigest } = params;
  const tab = await resolveTargetTab(port, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, action: "expand_sections" as const, port, error: "No active Built-in Browser tab found." };
  }
  const preSensitive = detectSensitiveBrowserPage({ url: tab.url, title: tab.title });
  if (preSensitive.sensitive) {
    setMirrorControlMode("manual");
    return {
      ok: false,
      action: "expand_sections" as const,
      port,
      url: tab.url,
      title: tab.title,
      pausedForUser: true,
      pauseReason: preSensitive.reason,
      error: preSensitive.message,
    };
  }
  reportAiBrowserActivity({ status: "Analyzing", targetLabel: "Expanding read-only sections" });
  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl, 4_000);
  const res = await session.evalJson<{ expandedDetails: number; clickedReadOnly: number }>(
    `(() => {
      let expandedDetails = 0;
      document.querySelectorAll("details:not([open])").forEach((el) => {
        el.setAttribute("open", "");
        expandedDetails += 1;
      });
      let clickedReadOnly = 0;
      const safeRe = /^(?:show more|load more|read more|expand|see more|view more|more details|tampilkan lebih|selengkapnya)$/i;
      const dangerRe = /delete|remove|submit|buy|pay|checkout|logout|sign out|save|confirm|apply|send|post|create|publish|deploy|restart|stop|kill|account|profile|settings|cart|menu|reset|cancel|revoke|disconnect|archive|merge|hapus|keluar|kirim|bayar|beli/i;
      const btns = Array.from(document.querySelectorAll('button, [role="button"], [aria-expanded="false"]'));
      for (const el of btns) {
        if (clickedReadOnly >= 8) break;
        if (el.tagName === "A" || el.closest("a[href], nav, header, footer, form")) continue;
        if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") continue;
        if (el.getAttribute("aria-haspopup")) continue;
        if (el instanceof HTMLButtonElement && el.type === "submit") continue;
        const visibleTxt = (el.textContent || "").replace(/\\s+/g, " ").trim();
        const labelCombo = [visibleTxt, el.getAttribute("aria-label") || "", el.getAttribute("title") || ""]
          .join(" ")
          .replace(/\\s+/g, " ")
          .trim();
        if (!labelCombo || labelCombo.length > 80 || dangerRe.test(labelCombo)) continue;
        const isExplicitMore = safeRe.test(visibleTxt || (el.getAttribute("aria-label") || "").trim());
        const isSafeAccordion =
          el.getAttribute("aria-expanded") === "false" &&
          Boolean(el.getAttribute("aria-controls") || el.closest('main, article, section, [role="region"]'));
        if (isExplicitMore || isSafeAccordion) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0 && el instanceof HTMLElement) {
            el.click();
            clickedReadOnly += 1;
          }
        }
      }
      return { expandedDetails, clickedReadOnly };
    })()`,
    3_000
  );
  const digest = await captureCompactPageDigest(port, { tabMatch: tab.id || tabMatch });
  const postSensitive = detectSensitiveBrowserPage({
    url: digest?.url || tab.url,
    title: digest?.title || tab.title,
    textSample: digest?.textSample,
  });
  if (postSensitive.sensitive) {
    setMirrorControlMode("manual");
    return {
      ok: false,
      action: "expand_sections" as const,
      port,
      url: digest?.url || tab.url,
      title: digest?.title || tab.title,
      pausedForUser: true,
      pauseReason: postSensitive.reason,
      error: postSensitive.message,
    };
  }
  return {
    ok: true,
    action: "expand_sections" as const,
    port,
    url: digest?.url || tab.url,
    title: digest?.title || tab.title,
    ...(digest?.textSample ? { pageText: digest.textSample } : {}),
    data: res ?? { expandedDetails: 0, clickedReadOnly: 0 },
    detail: `Expanded ${(res?.expandedDetails ?? 0) + (res?.clickedReadOnly ?? 0)} read-only section(s).`,
  };
}

/**
 * Smart infinite-scroll guard (Recommendation #19):
 * When scrolling down with a large amount (>= 10), performs stepped scrolls and stops
 * automatically once 2 consecutive cycles yield zero new content/DOM height growth.
 */
export async function executeSmartBoundedScroll(params: {
  port: number;
  direction: "up" | "down";
  amount: number;
  tabMatch?: string;
  resolveTargetTab: (port: number, tabMatch?: string) => Promise<CdpTabInfo | null>;
}) {
  const { port, direction, amount, tabMatch, resolveTargetTab } = params;
  if (direction !== "down" || amount < 10) {
    const res = await cdpScroll(direction, amount, tabMatch, port);
    return {
      ok: res.ok,
      action: "scroll" as const,
      port,
      url: res.url,
      title: res.title,
      detail: res.detail,
      error: res.error,
    };
  }

  const tab = await resolveTargetTab(port, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    const res = await cdpScroll(direction, amount, tabMatch, port);
    return { ok: res.ok, action: "scroll" as const, port, url: res.url, title: res.title, detail: res.detail, error: res.error };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl, 4_000);
  const maxCycles = Math.min(6, Math.ceil(amount / 5));
  let staleCycles = 0;
  let lastCount = -1;
  let cyclesRun = 0;

  for (let c = 0; c < maxCycles; c++) {
    cyclesRun += 1;
    const stepScroll = await cdpScroll("down", 5, tabMatch, port);
    if (stepScroll.verifiedChanged === false) {
      staleCycles += 1;
      break;
    }
    await new Promise((r) => setTimeout(r, 80));
    const metric = await session
      .evalJson<{ height: number; items: number }>(
        `({ height: document.documentElement?.scrollHeight || 0, items: document.querySelectorAll("article, li, tr, [role='listitem'], [role='row'], section").length })`,
        1_500
      )
      .catch(() => null);
    const sig = metric ? metric.items * 100_000 + Math.floor(metric.height / 80) : -1;
    if (sig >= 0 && sig === lastCount) {
      staleCycles += 1;
      if (staleCycles >= 2) break;
    } else {
      staleCycles = 0;
      lastCount = sig;
    }
  }

  return {
    ok: true,
    action: "scroll" as const,
    port,
    url: tab.url,
    title: tab.title,
    data: { cyclesRun, stoppedEarly: staleCycles >= 2 },
    detail:
      staleCycles >= 2
        ? `Smart scroll stopped cleanly after ${cyclesRun} cycle(s) (end of feed reached — 2 consecutive cycles with no new items).`
        : `Scrolled down ${cyclesRun} cycle(s).`,
  };
}
