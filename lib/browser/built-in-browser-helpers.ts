import "server-only";

import { pushCdpAiCursor } from "./ai-cursor-cdp";
import { cdpInspectDom } from "./dom-inspect";
import {
  getVirtualBrowserSnapshot,
  normalizeVirtualBrowserUrl,
} from "./live-mirror";
import { getLiveMirrorInternalState, reportAiBrowserActivity, setMirrorControlMode } from "./live-mirror-state";
import { cdpNavigate } from "./navigation";
import { listCdpPageTabs, pickBestTab, sleep } from "./pool";
import { CdpSession } from "./session";
import type { CdpDomElement } from "./types";

export interface IndexedElementEntry {
  index: number;
  name: string;
  type: string;
  x: number;
  y: number;
  viewportWidth: number;
  viewportHeight: number;
  tabUrl: string;
  cachedAt: number;
}

const PAYMENT_HOST_RE =
  /(?:^|\.)(?:checkout\.stripe\.com|checkout\.razorpay\.com|checkout\.xendit\.co|app\.midtrans\.com|app\.sandbox\.midtrans\.com)$/i;
const PAYMENT_PATH_RE =
  /(?:^|\/)(?:checkout(?:[-_.][^/]*)?|payment(?:s)?(?:[-_.][^/]*)?|pay-now(?:[-_.][^/]*)?)(?:\/|$)/i;
const NON_PAYMENT_DOC_PATH_RE = /(?:^|\/)(?:docs|blog|wiki|articles?|issues?|pull|pulls|guides?)\//i;
const CAPTCHA_CHALLENGE_RE =
  /\b(?:verify you are human|please verify you are a human|i['’]?m not a robot|complete the captcha|cloudflare turnstile|security check.*captcha|prove you are human|just a moment\.\.\.)\b/i;

export function detectSensitiveBrowserPage(input: {
  url?: string;
  title?: string;
  textSample?: string;
}): { sensitive: boolean; reason?: "payment" | "captcha"; message?: string } {
  const rawUrl = input.url || "";
  const title = input.title || "";
  const sample = input.textSample || "";
  if (CAPTCHA_CHALLENGE_RE.test(title) || CAPTCHA_CHALLENGE_RE.test(sample)) {
    return {
      sensitive: true,
      reason: "captcha",
      message:
        "A CAPTCHA or human verification check is visible in the Built-in Browser. Paused autonomous control so you can complete it directly.",
    };
  }
  try {
    if (rawUrl) {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      const pathname = u.pathname.toLowerCase();
      const isPaypalCheckout = host.endsWith("paypal.com") && pathname.includes("/checkout");
      const isPaymentPath = PAYMENT_PATH_RE.test(pathname) && !NON_PAYMENT_DOC_PATH_RE.test(pathname);
      if (PAYMENT_HOST_RE.test(host) || isPaypalCheckout || isPaymentPath) {
        return {
          sensitive: true,
          reason: "payment",
          message:
            "A payment/checkout page is open in the Built-in Browser. Paused autonomous control so you can review and complete payment safely.",
        };
      }
    }
  } catch {
    // Ignore malformed URLs
  }
  return { sensitive: false };
}

export async function resolveBuiltInTargetTab(port: number, tabMatch?: string, forceRefresh = false) {
  const st = getLiveMirrorInternalState();
  let tabs = await listCdpPageTabs(port, forceRefresh);
  if (tabs.length === 0 && !forceRefresh) {
    tabs = await listCdpPageTabs(port, true);
  }
  if (tabs.length === 0) return null;
  return pickBestTab(tabs, tabMatch, st.activeTabId);
}

export async function captureCompactBuiltInDigest(
  port: number,
  options?: { tabMatch?: string; wsUrl?: string; waitIfLoading?: boolean }
): Promise<{ url?: string; title?: string; textSample: string } | null> {
  try {
    let wsUrl = options?.wsUrl;
    let fallbackUrl: string | undefined;
    let fallbackTitle: string | undefined;
    if (!wsUrl) {
      const tab = await resolveBuiltInTargetTab(port, options?.tabMatch);
      wsUrl = tab?.webSocketDebuggerUrl;
      fallbackUrl = tab?.url;
      fallbackTitle = tab?.title;
    }
    if (!wsUrl) return null;
    const session = await CdpSession.acquire(wsUrl, 2_500);
    const maxAttempts = options?.waitIfLoading ? 14 : 1;
    let lastRes: { url?: string; title?: string; text?: string; readyState?: string } | null = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const res = await session.evalJson<{
          url?: string;
          title?: string;
          text?: string;
          readyState?: string;
        }>(
          `(() => {
            const raw = (document.body?.innerText || document.documentElement?.innerText || "").replace(/[ \\t]+/g, " ").replace(/\\n{3,}/g, "\\n\\n").trim();
            return { url: location.href, title: document.title, text: raw.slice(0, 1200), readyState: document.readyState };
          })()`,
          1_800
        );
        if (res) {
          lastRes = res;
          const isBlank = !res.url || res.url.toLowerCase().startsWith("about:");
          if (!isBlank && res.readyState !== "loading" && (res.text || attempt >= 3)) break;
        }
      } catch {
        // Execution context may swap during initial tab load
      }
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    if (!lastRes) return null;
    return {
      url: lastRes.url || fallbackUrl,
      title: lastRes.title || fallbackTitle,
      textSample: typeof lastRes.text === "string" ? lastRes.text : "",
    };
  } catch {
    return null;
  }
}

export async function captureActiveBuiltInScreenshot(port: number, tabMatch?: string) {
  const tab = await resolveBuiltInTargetTab(port, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      action: "screenshot" as const,
      port,
      error: "No active Built-in Browser tab found to capture.",
    };
  }
  reportAiBrowserActivity({ status: "Analyzing", targetLabel: "Capturing viewport" });
  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl, 4_000);
  const [metrics, shot] = await Promise.all([
    session
      .evalJson<{ w: number; h: number; url: string; title: string }>(
        `({ w: Math.round(window.innerWidth || 1280), h: Math.round(window.innerHeight || 800), url: location.href, title: document.title })`,
        2_000
      )
      .catch(() => null),
    session.send("Page.captureScreenshot", { format: "jpeg", quality: 78, fromSurface: true }, 6_000),
  ]);
  const b64 = typeof shot.data === "string" ? shot.data : "";
  if (!b64) {
    return {
      ok: false,
      action: "screenshot" as const,
      port,
      error: "Failed to capture screenshot from Built-in Browser tab.",
    };
  }
  reportAiBrowserActivity({
    status: "Verified",
    viewportWidth: metrics?.w || 1280,
    viewportHeight: metrics?.h || 800,
    targetLabel: metrics?.title || tab.title,
  });
  return {
    ok: true,
    action: "screenshot" as const,
    port,
    url: metrics?.url || tab.url,
    title: metrics?.title || tab.title,
    screenshotDataUrl: `data:image/jpeg;base64,${b64}`,
    detail: `Captured live viewport screenshot of "${metrics?.title || tab.title}" (${metrics?.w || 1280}x${metrics?.h || 800}).`,
  };
}

export async function clickBuiltInByCoordinates(
  port: number,
  x: number,
  y: number,
  button: "left" | "right" | "double",
  label: string,
  tabMatch?: string,
  cachedViewport?: { width: number; height: number }
) {
  const tab = await resolveBuiltInTargetTab(port, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, action: "click" as const, port, error: "No active Built-in Browser tab found." };
  }
  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl, 4_000);
  const metrics =
    cachedViewport && cachedViewport.width > 0 && cachedViewport.height > 0
      ? { w: cachedViewport.width, h: cachedViewport.height }
      : await session
          .evalJson<{ w: number; h: number }>(
            `({ w: Math.round(window.innerWidth || 1280), h: Math.round(window.innerHeight || 800) })`,
            1_500
          )
          .catch(() => ({ w: 1280, h: 800 }));

  reportAiBrowserActivity({
    status: "Clicking",
    x,
    y,
    viewportWidth: metrics?.w || 1280,
    viewportHeight: metrics?.h || 800,
    targetLabel: label,
  });

  const cdpButton = button === "right" ? "right" : "left";
  const clickCount = button === "double" ? 2 : 1;
  await session.send("Page.bringToFront", {}, 1_200).catch(() => {});
  await pushCdpAiCursor(session, {
    status: "Clicking",
    x,
    y,
    targetLabel: label,
    ripple: true,
  });
  await sleep(95);
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (let c = 1; c <= clickCount; c += 1) {
    await session.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: cdpButton,
      clickCount: c,
      buttons: cdpButton === "right" ? 2 : 1,
    });
    await session.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: cdpButton,
      clickCount: c,
      buttons: 0,
    });
  }

  return {
    ok: true,
    action: "click" as const,
    port,
    url: tab.url,
    title: tab.title,
    detail: `Clicked [${label}] at (${x}, ${y}) in Built-in Browser.`,
  };
}

const INDEXED_CACHE_TTL_MS = 30_000;

function normalizeTabUrlForCache(raw: string): string {
  return (raw || "").trim().replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
}

export function isIndexedCacheFresh(
  cached: Pick<IndexedElementEntry, "tabUrl" | "cachedAt">,
  activeTabUrl?: string,
  nowMs = Date.now()
): boolean {
  if (!Number.isFinite(cached.cachedAt) || nowMs - cached.cachedAt > INDEXED_CACHE_TTL_MS) {
    return false;
  }
  if (!activeTabUrl || !cached.tabUrl) return true;
  return normalizeTabUrlForCache(cached.tabUrl) === normalizeTabUrlForCache(activeTabUrl);
}

export async function capturePostActionSnapshot(
  port: number,
  setIndexedCache: (items: IndexedElementEntry[]) => void,
  opts?: { tabMatch?: string; maxElements?: number; settleMs?: number }
) {
  if (opts?.settleMs && opts.settleMs > 0) {
    await new Promise((r) => setTimeout(r, opts.settleMs));
  }
  const domRes = await cdpInspectDom(undefined, opts?.tabMatch, opts?.maxElements ?? 20, port).catch(() => null);
  if (!domRes?.ok) return null;

  const vw = domRes.windowRect?.width || 1280;
  const vh = domRes.windowRect?.height || 800;
  const indexed: IndexedElementEntry[] = (domRes.elements ?? []).slice(0, opts?.maxElements ?? 20).map((el, i) => ({
    index: i + 1,
    name: el.name,
    type: el.controlType,
    x: el.x,
    y: el.y,
    viewportWidth: vw,
    viewportHeight: vh,
    tabUrl: domRes.url || "",
    cachedAt: Date.now(),
  }));
  setIndexedCache(indexed);

  const sensitive = detectSensitiveBrowserPage({
    url: domRes.url,
    title: domRes.title,
    textSample: domRes.textSample,
  });
  if (sensitive.sensitive) {
    setMirrorControlMode("manual");
  }

  return {
    url: domRes.url,
    title: domRes.title,
    pageText: domRes.textSample || "",
    errorOverlays: domRes.errorOverlays ?? [],
    elementsSummary: indexed.map((item) => `[${item.index}] ${item.type} "${item.name}" @(${item.x},${item.y})`).join("\n"),
    indexedElements: indexed.map((it) => ({
      index: it.index,
      type: it.type,
      name: it.name,
      x: it.x,
      y: it.y,
    })),
    sensitive,
  };
}

export async function inspectBuiltInPageDom(
  port: number,
  setIndexedCache: (items: IndexedElementEntry[]) => void,
  search?: string,
  tabMatch?: string
) {
  reportAiBrowserActivity({ status: "Analyzing", targetLabel: search || "Inspecting page" });
  const domRes = await cdpInspectDom(search, tabMatch, 45, port);
  if (!domRes.ok) {
    return {
      ok: false,
      action: "inspect" as const,
      port,
      error: domRes.error || "Failed to inspect Built-in Browser DOM.",
    };
  }

  const vw = domRes.windowRect?.width || 1280;
  const vh = domRes.windowRect?.height || 800;
  const elements: CdpDomElement[] = domRes.elements ?? [];
  const indexed: IndexedElementEntry[] = elements.map((el, i) => ({
    index: i + 1,
    name: el.name,
    type: el.controlType,
    x: el.x,
    y: el.y,
    viewportWidth: vw,
    viewportHeight: vh,
    tabUrl: domRes.url || "",
    cachedAt: Date.now(),
  }));
  setIndexedCache(indexed);

  const lines = indexed.map((item) => `[${item.index}] ${item.type} "${item.name}" @(${item.x},${item.y})`);
  const sensitive = detectSensitiveBrowserPage({
    url: domRes.url,
    title: domRes.title,
    textSample: domRes.textSample,
  });
  if (sensitive.sensitive) {
    setMirrorControlMode("manual");
    return {
      ok: false,
      action: "inspect" as const,
      port,
      url: domRes.url,
      title: domRes.title,
      pausedForUser: true,
      pauseReason: sensitive.reason,
      error: sensitive.message,
    };
  }

  return {
    ok: true,
    action: "inspect" as const,
    port,
    url: domRes.url,
    title: domRes.title,
    ...(domRes.textSample ? { pageText: domRes.textSample } : {}),
    elementsSummary: lines.join("\n"),
    indexedElements: indexed.map((it) => ({
      index: it.index,
      type: it.type,
      name: it.name,
      x: it.x,
      y: it.y,
    })),
    data: {
      totalMatched: domRes.totalMatched,
      errorOverlays: domRes.errorOverlays ?? [],
      textSample: domRes.textSample ?? "",
    },
    detail: `Inspected "${domRes.title}" (${indexed.length} interactive elements indexed [1..${indexed.length}]).`,
  };
}

export async function enrichBuiltInActionResult<
  T extends {
    ok: boolean;
    url?: string;
    title?: string;
    detail?: string;
    pageText?: string;
    pausedForUser?: boolean;
    pauseReason?: "payment" | "captcha" | "manual";
    elementsSummary?: string;
    indexedElements?: Array<{ index: number; type: string; name: string; x: number; y: number }>;
  },
>(
  base: T,
  port: number,
  setIndexedCache: (items: IndexedElementEntry[]) => void,
  opts?: { tabMatch?: string; maxElements?: number; settleMs?: number }
): Promise<T> {
  if (!base.ok || base.pausedForUser) return base;
  const snap = await capturePostActionSnapshot(port, setIndexedCache, opts);
  if (!snap) return base;
  if (snap.sensitive.sensitive) {
    return {
      ...base,
      url: snap.url || base.url,
      title: snap.title || base.title,
      pausedForUser: true,
      pauseReason: snap.sensitive.reason,
      detail: snap.sensitive.message,
    };
  }
  return {
    ...base,
    url: snap.url || base.url,
    title: snap.title || base.title,
    ...(snap.pageText ? { pageText: snap.pageText } : {}),
    ...(snap.elementsSummary ? { elementsSummary: snap.elementsSummary } : {}),
    ...(snap.indexedElements.length > 0 ? { indexedElements: snap.indexedElements } : {}),
  };
}

export async function executeBuiltInOpenOrNavigate(params: {
  action: "open" | "navigate";
  port: number;
  url?: string;
  openNewTab?: boolean;
  tabMatch?: string;
  beforeTabIds?: string[];
  setIndexedCache: (items: IndexedElementEntry[]) => void;
}) {
  const { action, port, url, openNewTab, tabMatch, beforeTabIds, setIndexedCache } = params;
  if (!url || !url.trim()) {
    const snap = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
    return {
      ok: true,
      action: "open" as const,
      port,
      url: snap.tabs.find((t) => t.active)?.url ?? snap.tabs[0]?.url,
      title: snap.tabs.find((t) => t.active)?.title ?? snap.tabs[0]?.title,
      tabs: snap.tabs,
      detail: `Built-in Virtual Browser is open (${snap.tabs.length} tab(s)).`,
    };
  }

  const normalized = normalizeVirtualBrowserUrl(url);
  if (!normalized.ok) {
    return { ok: false, action, port, error: normalized.error };
  }
  const sensitiveTarget = detectSensitiveBrowserPage({ url: normalized.url });

  if (process.env.BITTER_NATIVE_BROWSER === "1" && openNewTab) {
    const prevIds = new Set(beforeTabIds ?? []);
    let created: Awaited<ReturnType<typeof listCdpPageTabs>>[number] | undefined;
    for (let attempt = 0; attempt < 4 && !created; attempt += 1) {
      await new Promise((r) => setTimeout(r, 100));
      const tabs = await listCdpPageTabs(port, true);
      created = tabs.find((t) => !prevIds.has(t.id));
    }
    if (created) {
      const st = getLiveMirrorInternalState();
      st.activeTabId = created.id;
      st.activeTabWsUrl = created.webSocketDebuggerUrl ?? null;
      let digest = await captureCompactBuiltInDigest(port, {
        wsUrl: created.webSocketDebuggerUrl,
        waitIfLoading: true,
      });
      // If the newly spawned Native WebView2 tab is still stuck on about:blank, drive it directly via CDP
      if (!digest?.url || digest.url.toLowerCase().startsWith("about:")) {
        await cdpNavigate(normalized.url, created.id, false, port).catch(() => null);
        digest = await captureCompactBuiltInDigest(port, {
          wsUrl: created.webSocketDebuggerUrl,
          waitIfLoading: true,
        });
      }
      const resolvedUrl =
        digest?.url && !digest.url.toLowerCase().startsWith("about:")
          ? digest.url
          : created.url && !created.url.toLowerCase().startsWith("about:")
            ? created.url
            : normalized.url;
      const resolvedTitle = digest?.title || created.title || normalized.url;
      const postSensitive = detectSensitiveBrowserPage({
        url: resolvedUrl,
        title: resolvedTitle,
        textSample: digest?.textSample,
      });
      const effectiveSensitive = sensitiveTarget.sensitive ? sensitiveTarget : postSensitive;
      if (effectiveSensitive.sensitive) setMirrorControlMode("manual");
      return enrichBuiltInActionResult(
        {
          ok: true,
          action,
          port,
          url: resolvedUrl,
          title: resolvedTitle,
          ...(digest?.textSample && !effectiveSensitive.sensitive ? { pageText: digest.textSample } : {}),
          ...(effectiveSensitive.sensitive
            ? { pausedForUser: true, pauseReason: effectiveSensitive.reason, detail: effectiveSensitive.message }
            : { detail: `Opened new Built-in Browser tab at ${resolvedUrl}` }),
        },
        port,
        setIndexedCache,
        { tabMatch: resolvedUrl, maxElements: 20 }
      );
    }
  }

  const navRes = await cdpNavigate(normalized.url, tabMatch, Boolean(openNewTab), port);
  const snap = navRes.ok
    ? await capturePostActionSnapshot(port, setIndexedCache, {
        tabMatch: openNewTab ? normalized.url : tabMatch,
        maxElements: 20,
        settleMs: openNewTab ? 160 : 0,
      })
    : null;
  const resolvedUrl = snap?.url || navRes.url || normalized.url;
  const resolvedTitle = snap?.title || navRes.title;
  const postRedirectSensitive = snap?.sensitive ?? detectSensitiveBrowserPage({ url: resolvedUrl, title: resolvedTitle });
  const effectiveSensitive = sensitiveTarget.sensitive ? sensitiveTarget : postRedirectSensitive;
  if (effectiveSensitive.sensitive) {
    setMirrorControlMode("manual");
    return {
      ok: true,
      action,
      port,
      url: resolvedUrl,
      title: resolvedTitle,
      pausedForUser: true,
      pauseReason: effectiveSensitive.reason,
      detail: effectiveSensitive.message,
    };
  }
  return {
    ok: navRes.ok,
    action,
    port,
    url: resolvedUrl,
    title: resolvedTitle,
    ...(snap?.pageText ? { pageText: snap.pageText } : {}),
    ...(snap?.elementsSummary ? { elementsSummary: snap.elementsSummary } : {}),
    ...(snap?.indexedElements?.length ? { indexedElements: snap.indexedElements } : {}),
    detail: navRes.detail,
    error: navRes.error,
  };
}
