import "server-only";

import { EphemeralCdpClient } from "@/lib/web-preview/cdp-client";
import { findInstalledChromiumBinary } from "@/lib/web-preview/utils";
import {
  acquireWarmChromiumBrowser,
  closeWarmPreviewTab,
  openWarmPreviewTab,
  scheduleWarmBrowserIdleShutdown,
  type WarmPreviewBrowserState,
} from "@/lib/web-preview/warm-browser";
import { formatScrapeMetadataHeader, htmlToCleanText } from "./html-extract";
import { isBlockedPrivateHost, isPublicResolvableHost } from "./net";
import { assessWebDocumentQuality } from "./quality-gate";
import type { ScrapeWebUrlResult } from "./scrape";

const MAX_SCRAPE_CHARS = 18_000;
const POST_COMPLETE_HYDRATION_MS = 1_600;

const SCRAPE_BLOCKED_RESOURCE_PATTERNS = [
  "*.png",
  "*.jpg",
  "*.jpeg",
  "*.gif",
  "*.webp",
  "*.avif",
  "*.svg",
  "*.ico",
  "*.woff",
  "*.woff2",
  "*.ttf",
  "*.otf",
  "*.mp4",
  "*.webm",
  "*.mp3",
  "*.m3u8",
  "*doubleclick.net*",
  "*googlesyndication.com*",
  "*googletagmanager.com*",
  "*google-analytics.com*",
  "*facebook.net/en_US/fbevents.js*",
];

function isSafeFinalHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return !isBlockedPrivateHost(parsed.hostname);
  } catch {
    return false;
  }
}

async function evalCdpJson<T>(
  cdp: EphemeralCdpClient,
  expression: string,
  timeoutMs = 2_500
): Promise<T | null> {
  const res = await cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: false, returnByValue: true },
    timeoutMs
  );
  const resultObj = res.result as { value?: T } | undefined;
  return resultObj?.value ?? null;
}

function attachSsrfRequestInterceptor(cdp: EphemeralCdpClient): void {
  const hostSafeCache = new Map<string, Promise<boolean>>();

  const isUrlPermitted = async (reqUrl: string): Promise<boolean> => {
    if (reqUrl === "about:blank") return true;
    let parsed: URL;
    try {
      parsed = new URL(reqUrl);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (isBlockedPrivateHost(host)) return false;

    let cached = hostSafeCache.get(host);
    if (!cached) {
      cached = isPublicResolvableHost(host);
      hostSafeCache.set(host, cached);
    }
    return cached;
  };

  cdp.setEventListener((method, params) => {
    if (method !== "Fetch.requestPaused") return;
    const requestId = String(params.requestId || "");
    const reqUrl = String(((params.request as { url?: string } | undefined)?.url) || "");
    if (!requestId) return;

    void isUrlPermitted(reqUrl)
      .then((allowed) =>
        allowed
          ? cdp.send("Fetch.continueRequest", { requestId }, 2_500)
          : cdp.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, 2_500)
      )
      .catch(() => {});
  });
}

function formatLocalCdpHtmlResult(
  html: string,
  href: string,
  mode: "markdown" | "links" | "raw" | "structured"
): ScrapeWebUrlResult | null {
  if (mode === "raw") {
    return {
      url: href,
      content: html.length > MAX_SCRAPE_CHARS ? `${html.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)` : html,
      renderedVia: "local-cdp-fast",
    };
  }

  const extracted = htmlToCleanText(html);
  if (mode === "links") {
    if (extracted.links.length === 0) return null;
    const resolvedLinks = extracted.links.map((l) => {
      try {
        return { text: l.text, href: new URL(l.href, href).toString() };
      } catch {
        return l;
      }
    });
    return { url: href, title: extracted.title, links: resolvedLinks, renderedVia: "local-cdp-fast" };
  }

  const quality = assessWebDocumentQuality({
    url: href,
    title: extracted.title,
    text: extracted.text,
    hasStructuredData: extracted.structuredData.length > 0,
    hasTables: extracted.tables.length > 0,
    description: extracted.description,
  });
  if (!quality.acceptable || extracted.text.length < 120) return null;

  if (mode === "structured") {
    return {
      url: href,
      title: extracted.title,
      metadata: extracted.metadata,
      structuredData: extracted.structuredData,
      headings: extracted.headings,
      tables: extracted.tables,
      links: extracted.links.slice(0, 25),
      content: extracted.text.slice(0, MAX_SCRAPE_CHARS),
      renderedVia: "local-cdp-fast",
    };
  }

  const header = formatScrapeMetadataHeader(
    extracted.title,
    extracted.description,
    extracted.metadata,
    extracted.structuredData
  );
  const full = header ? `${header}\n\n${extracted.text}` : extracted.text;
  return {
    url: href,
    title: extracted.title,
    content: full.length > MAX_SCRAPE_CHARS ? `${full.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)` : full,
    renderedVia: "local-cdp-fast",
  };
}

async function waitForPageHydration(cdp: EphemeralCdpClient, deadline: number): Promise<boolean> {
  let completeAt: number | null = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 260));
    const state = await evalCdpJson<{ readyState: string; textLen: number; href: string }>(
      cdp,
      `({ readyState: document.readyState, textLen: (document.body?.innerText || '').trim().length, href: location.href })`,
      2_000
    ).catch(() => null);
    if (!state?.href || state.href === "about:blank") continue;
    if (!isSafeFinalHttpUrl(state.href)) return false;
    if (state.readyState === "complete") {
      if (state.textLen >= 180) return true;
      if (completeAt === null) completeAt = Date.now();
      if (Date.now() - completeAt >= POST_COMPLETE_HYDRATION_MS) return true;
    }
  }
  return true;
}

export async function scrapeWithLocalFastCdp(
  rawUrl: string,
  mode: "markdown" | "links" | "raw" | "structured" = "markdown",
  timeoutMs = 11_000
): Promise<ScrapeWebUrlResult | null> {
  if (!isSafeFinalHttpUrl(rawUrl)) return null;
  const parsed = new URL(rawUrl);
  if (!(await isPublicResolvableHost(parsed.hostname))) return null;

  const exe = findInstalledChromiumBinary();
  if (!exe) return null;

  let warmState: WarmPreviewBrowserState | null = null;
  let tabId: string | null = null;
  let tabOwned = false;
  let cdp: EphemeralCdpClient | null = null;

  try {
    warmState = await acquireWarmChromiumBrowser(exe);
    const tab = await openWarmPreviewTab(warmState.port, { allowExistingFallback: false });
    tabId = tab.id;
    tabOwned = tab.owned;
    cdp = await EphemeralCdpClient.connect(tab.wsUrl, 5_000);

    await cdp.send("Page.enable");
    await cdp.send("Network.enable");
    await cdp.send("Network.setBlockedURLs", { urls: SCRAPE_BLOCKED_RESOURCE_PATTERNS }).catch(() => {});
    attachSsrfRequestInterceptor(cdp);
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });

    const deadline = Date.now() + Math.max(4_000, Math.min(18_000, timeoutMs));
    await cdp.send("Page.navigate", { url: rawUrl }, 6_000);

    const safe = await waitForPageHydration(cdp, deadline);
    if (!safe) return null;

    const snap = await evalCdpJson<{ href: string; html: string }>(
      cdp,
      `({ href: location.href, html: document.documentElement ? document.documentElement.outerHTML : '' })`,
      3_500
    );
    if (!snap?.html || !snap.href || !isSafeFinalHttpUrl(snap.href)) return null;
    return formatLocalCdpHtmlResult(snap.html, snap.href, mode);
  } catch {
    return null;
  } finally {
    if (cdp) cdp.close();
    if (warmState && tabId && tabOwned) {
      await closeWarmPreviewTab(warmState.port, tabId);
    }
    if (warmState) {
      warmState.activeTabs = Math.max(0, warmState.activeTabs - 1);
      scheduleWarmBrowserIdleShutdown(warmState);
    }
  }
}
