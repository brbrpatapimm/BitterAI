import "server-only";
import { fetchPublicWithSafeRedirects, fetchWithTimeout, isBlockedPrivateHost } from "./net";
import { tryExtractRemotePdf } from "./pdf-scrape";
import { formatScrapeMetadataHeader, htmlToCleanText } from "./html-extract";
import { tryExtractSocialPublicContent, tryScrapeFromOpenBrowserTab } from "./scrape-social";
import { scrapeWithBloodBrowser } from "./blood-scraper";
import {
  buildConditionalRequestHeaders,
  getFreshCachedHttpFetch,
  getStaleCachedHttpFetch,
  refreshCachedHttpFetchTtl,
  storeCachedHttpFetch,
} from "./http-cache";
import { scrapeWithLocalFastCdp } from "./local-cdp-scraper";
import {
  assessWebDocumentQuality,
  type WebFailureCategory,
  type WebQualityStatus,
} from "./quality-gate";

export interface ScrapeWebUrlResult {
  url: string;
  initialUrl?: string;
  finalUrl?: string;
  statusCode?: number;
  fetchedAt?: string;
  title?: string;
  content?: string;
  links?: Array<{ text: string; href: string }>;
  metadata?: Record<string, string>;
  structuredData?: Array<Record<string, unknown>>;
  headings?: string[];
  tables?: string[];
  renderedVia?:
    | "direct"
    | "blood-browser"
    | "local-cdp-fast"
    | "jina-reader"
    | "live-browser-cdp"
    | "social-api"
    | "pdf-extract";
  qualityStatus?: WebQualityStatus;
  failureCategory?: WebFailureCategory;
  escalationTrace?: string[];
  cacheHit?: boolean;
  error?: string;
}

const MAX_SCRAPE_CHARS = 18_000;

const EXPLICIT_URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const BARE_HOST_PORT_RE = /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+:\d+(?:[/?#]|$)/;

export function parseAndValidateScrapeUrl(rawUrl: string): { parsed?: URL; error?: string } {
  let targetUrl = rawUrl.trim();
  if (!targetUrl) {
    return { error: "Invalid URL." };
  }
  if (/^https?:\/\//i.test(targetUrl)) {
    // Explicit http(s) URL
  } else if (EXPLICIT_URL_SCHEME_RE.test(targetUrl) && !BARE_HOST_PORT_RE.test(targetUrl)) {
    return { error: "Only http:// and https:// URLs are allowed." };
  } else {
    targetUrl = `https://${targetUrl}`;
  }
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { error: "Only http:// and https:// URLs are allowed." };
    }
    if (isBlockedPrivateHost(parsed.hostname)) {
      return { error: "Blocked private, loopback, or internal network URL for security." };
    }
    return { parsed };
  } catch {
    return { error: "Invalid URL." };
  }
}

function formatDirectHtmlResponse(
  rawBody: string,
  baseUrl: string,
  mode: "markdown" | "links" | "raw" | "structured",
  meta: { initialUrl: string; statusCode: number; fetchedAt: string; cacheHit?: boolean }
): { result: ScrapeWebUrlResult | null; stopEscalation?: ScrapeWebUrlResult } {
  const extracted = htmlToCleanText(rawBody);
  const quality = assessWebDocumentQuality({
    url: baseUrl,
    statusCode: meta.statusCode,
    title: extracted.title,
    text: extracted.text,
    hasStructuredData: extracted.structuredData.length > 0,
    hasTables: extracted.tables.length > 0,
    description: extracted.description,
  });

  if (!quality.acceptable && !quality.shouldEscalateEngine) {
    return {
      result: null,
      stopEscalation: {
        url: baseUrl,
        initialUrl: meta.initialUrl,
        finalUrl: baseUrl,
        statusCode: meta.statusCode,
        fetchedAt: meta.fetchedAt,
        title: extracted.title,
        renderedVia: "direct",
        qualityStatus: quality.status,
        failureCategory: quality.failureCategory,
        error: quality.reason || `Blocked by web quality gate (${quality.status}).`,
      },
    };
  }

  if (mode === "links") {
    if (extracted.links.length === 0 && !quality.acceptable && quality.shouldEscalateEngine) {
      return { result: null };
    }
    const resolvedLinks = extracted.links.map((l) => {
      try {
        return { text: l.text, href: new URL(l.href, baseUrl).toString() };
      } catch {
        return l;
      }
    });
    return {
      result: {
        url: baseUrl,
        initialUrl: meta.initialUrl,
        finalUrl: baseUrl,
        statusCode: meta.statusCode,
        fetchedAt: meta.fetchedAt,
        title: extracted.title,
        links: resolvedLinks,
        renderedVia: "direct",
        qualityStatus: quality.status,
        cacheHit: meta.cacheHit,
      },
    };
  }

  if (!quality.acceptable) {
    return { result: null };
  }

  if (mode === "structured") {
    return {
      result: {
        url: baseUrl,
        initialUrl: meta.initialUrl,
        finalUrl: baseUrl,
        statusCode: meta.statusCode,
        fetchedAt: meta.fetchedAt,
        title: extracted.title,
        metadata: extracted.metadata,
        structuredData: extracted.structuredData,
        headings: extracted.headings,
        tables: extracted.tables,
        content: extracted.text.slice(0, MAX_SCRAPE_CHARS),
        links: extracted.links.slice(0, 25),
        renderedVia: "direct",
        qualityStatus: "ok",
        cacheHit: meta.cacheHit,
      },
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
    result: {
      url: baseUrl,
      initialUrl: meta.initialUrl,
      finalUrl: baseUrl,
      statusCode: meta.statusCode,
      fetchedAt: meta.fetchedAt,
      title: extracted.title,
      content: full.length > MAX_SCRAPE_CHARS ? `${full.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)` : full,
      renderedVia: "direct",
      qualityStatus: "ok",
      cacheHit: meta.cacheHit,
    },
  };
}

async function tryDirectHttpScrape(
  parsed: URL,
  rawUrl: string,
  mode: "markdown" | "links" | "raw" | "structured"
): Promise<{ result: ScrapeWebUrlResult | null; stopEscalation?: ScrapeWebUrlResult }> {
  const initialUrl = parsed.toString();

  // Fetch-once / extract-many: serve from fresh HTTP cache without re-downloading
  const freshCached = getFreshCachedHttpFetch(initialUrl);
  if (freshCached) {
    const meta = {
      initialUrl,
      statusCode: freshCached.statusCode,
      fetchedAt: new Date(freshCached.fetchedAt).toISOString(),
      cacheHit: true,
    };
    if (
      mode === "raw" ||
      freshCached.contentType.includes("application/json") ||
      freshCached.contentType.startsWith("text/plain")
    ) {
      const clipped =
        freshCached.body.length > MAX_SCRAPE_CHARS
          ? `${freshCached.body.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)`
          : freshCached.body;
      return {
        result: {
          url: freshCached.finalUrl,
          initialUrl,
          finalUrl: freshCached.finalUrl,
          statusCode: freshCached.statusCode,
          fetchedAt: meta.fetchedAt,
          content: clipped,
          renderedVia: "direct",
          qualityStatus: "ok",
          cacheHit: true,
        },
      };
    }
    return formatDirectHtmlResponse(freshCached.body, freshCached.finalUrl, mode, meta);
  }

  try {
    const stale = getStaleCachedHttpFetch(initialUrl);
    const condHeaders = buildConditionalRequestHeaders(stale);
    const { res, finalUrl: resolvedFinalUrl, blockedRedirect } = await fetchPublicWithSafeRedirects(
      initialUrl,
      12_000,
      {
        Accept: "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8",
        ...condHeaders,
      }
    );
    if (blockedRedirect) {
      return {
        result: null,
        stopEscalation: {
          url: rawUrl,
          initialUrl,
          qualityStatus: "access_denied",
          failureCategory: "ssrf_blocked",
          error: blockedRedirect,
        },
      };
    }

    // 304 Not Modified: reuse cached body with refreshed TTL (0 download bytes!)
    if (res.status === 304 && stale) {
      const refreshed = refreshCachedHttpFetchTtl(initialUrl, res.headers.get("cache-control")) ?? stale;
      const meta = {
        initialUrl,
        statusCode: refreshed.statusCode,
        fetchedAt: new Date(refreshed.fetchedAt).toISOString(),
        cacheHit: true,
      };
      if (
        mode === "raw" ||
        refreshed.contentType.includes("application/json") ||
        refreshed.contentType.startsWith("text/plain")
      ) {
        return {
          result: {
            url: refreshed.finalUrl,
            initialUrl,
            finalUrl: refreshed.finalUrl,
            statusCode: refreshed.statusCode,
            fetchedAt: meta.fetchedAt,
            content: refreshed.body.slice(0, MAX_SCRAPE_CHARS),
            renderedVia: "direct",
            qualityStatus: "ok",
            cacheHit: true,
          },
        };
      }
      return formatDirectHtmlResponse(refreshed.body, refreshed.finalUrl, mode, meta);
    }

    const fetchedAt = new Date().toISOString();
    const finalUrl = resolvedFinalUrl || res.url || initialUrl;

    if (!res.ok) {
      const hardStopStatuses = new Set([401, 404, 410, 429]);
      if (hardStopStatuses.has(res.status)) {
        const q = assessWebDocumentQuality({
          url: finalUrl,
          statusCode: res.status,
          text: "",
        });
        return {
          result: null,
          stopEscalation: {
            url: finalUrl,
            initialUrl,
            finalUrl,
            statusCode: res.status,
            fetchedAt,
            renderedVia: "direct",
            qualityStatus: q.status,
            failureCategory: q.failureCategory,
            error: q.reason || `HTTP ${res.status}`,
          },
        };
      }
      return { result: null };
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    const looksLikePdf =
      contentType.includes("application/pdf") || /\.pdf(?:$|\?|#)/i.test(finalUrl);
    if (looksLikePdf) {
      const pdfResult = await tryExtractRemotePdf(res, finalUrl, contentType);
      if (pdfResult) {
        return {
          result: {
            ...pdfResult,
            initialUrl,
            finalUrl,
            statusCode: res.status,
            fetchedAt,
            qualityStatus: pdfResult.error ? "error" : "ok",
          },
        };
      }
    }

    const rawBody = await res.text();
    const cacheEntry = {
      initialUrl,
      finalUrl,
      statusCode: res.status,
      contentType,
      body: rawBody,
      etag: res.headers.get("etag") ?? undefined,
      lastModified: res.headers.get("last-modified") ?? undefined,
      fetchedAt: Date.now(),
    };
    const cacheControl = res.headers.get("cache-control");

    if (mode === "raw" || contentType.includes("application/json") || contentType.startsWith("text/plain")) {
      storeCachedHttpFetch(cacheEntry, cacheControl);
      const clipped =
        rawBody.length > MAX_SCRAPE_CHARS ? `${rawBody.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)` : rawBody;
      return {
        result: {
          url: finalUrl,
          initialUrl,
          finalUrl,
          statusCode: res.status,
          fetchedAt,
          content: clipped,
          renderedVia: "direct",
          qualityStatus: "ok",
        },
      };
    }

    const formatted = formatDirectHtmlResponse(rawBody, finalUrl, mode, {
      initialUrl,
      statusCode: res.status,
      fetchedAt,
    });
    if (formatted.result && formatted.result.qualityStatus === "ok") {
      storeCachedHttpFetch(cacheEntry, cacheControl);
    }
    return formatted;
  } catch {
    return { result: null };
  }
}

export async function scrapeWebUrl(
  rawUrl: string,
  mode: "markdown" | "links" | "raw" | "structured" = "markdown"
): Promise<ScrapeWebUrlResult> {
  const { parsed, error } = parseAndValidateScrapeUrl(rawUrl);
  if (!parsed) {
    const isSsrfError = Boolean(error && /private|loopback|internal/i.test(error));
    return {
      url: rawUrl,
      initialUrl: rawUrl,
      qualityStatus: "error",
      failureCategory: isSsrfError ? "ssrf_blocked" : "invalid_url",
      error: error || "Invalid URL.",
    };
  }
  const initialUrl = parsed.toString();
  const escalationTrace: string[] = [];

  // 0. Official Public Social Media API / oEmbed extraction
  if (mode === "markdown" || mode === "structured") {
    const socialRes = await tryExtractSocialPublicContent(parsed);
    if (socialRes && socialRes.content.length >= 40) {
      return {
        url: socialRes.url,
        initialUrl,
        finalUrl: socialRes.url,
        fetchedAt: new Date().toISOString(),
        title: socialRes.title,
        content: socialRes.content.slice(0, MAX_SCRAPE_CHARS),
        renderedVia: "social-api",
        qualityStatus: "ok",
        escalationTrace: ["social-api:ok"],
      };
    }
  }

  // 1. Direct HTTP fetch with pre-redirect SSRF validation, conditional cache, and Quality Gate
  const direct = await tryDirectHttpScrape(parsed, rawUrl, mode);
  if (direct.result) {
    return { ...direct.result, escalationTrace: ["direct:ok"] };
  }
  if (direct.stopEscalation) {
    // Allow live-browser-cdp ONLY when the user already has this authenticated page open in Virtual Browser
    if (direct.stopEscalation.qualityStatus === "login_wall") {
      const liveTabRes = await tryScrapeFromOpenBrowserTab(initialUrl);
      if (liveTabRes) {
        return {
          ...liveTabRes,
          initialUrl,
          finalUrl: liveTabRes.url,
          fetchedAt: new Date().toISOString(),
          renderedVia: "live-browser-cdp",
          qualityStatus: "ok",
          escalationTrace: ["direct:login_wall", "live-browser-cdp:ok"],
        };
      }
    }
    return {
      ...direct.stopEscalation,
      escalationTrace: [`direct:stop(${direct.stopEscalation.qualityStatus})`],
    };
  }
  escalationTrace.push("direct:escalate(js_render_needed)");

  // 2a. Fallback: Check if URL is already open in a live synced/isolated browser tab
  const liveTabRes = await tryScrapeFromOpenBrowserTab(initialUrl);
  if (liveTabRes) {
    return {
      ...liveTabRes,
      initialUrl,
      finalUrl: liveTabRes.url,
      fetchedAt: new Date().toISOString(),
      renderedVia: "live-browser-cdp",
      qualityStatus: "ok",
      escalationTrace: [...escalationTrace, "live-browser-cdp:ok"],
    };
  }

  // 2b. Fallback: Blood Browser standalone headless engine (isolated minimal env)
  const bloodRes = await scrapeWithBloodBrowser(initialUrl, mode, 10_000);
  if (bloodRes) {
    return {
      ...bloodRes,
      initialUrl,
      escalationTrace: [...escalationTrace, "blood-browser:ok"],
    };
  }
  escalationTrace.push("blood-browser:skip_or_empty");

  // 2c. Fallback: Local warm Chromium CDP with images/fonts/trackers blocked
  if (process.env.VITEST !== "true") {
    const localCdpRes = await scrapeWithLocalFastCdp(initialUrl, mode, 11_000);
    if (localCdpRes) {
      return {
        ...localCdpRes,
        initialUrl,
        finalUrl: localCdpRes.url,
        fetchedAt: new Date().toISOString(),
        qualityStatus: "ok",
        escalationTrace: [...escalationTrace, "local-cdp-fast:ok"],
      };
    }
    escalationTrace.push("local-cdp-fast:empty");
  }

  // 3. Fallback: Jina Reader (renders JS SPAs into clean Markdown)
  try {
    const res = await fetchWithTimeout(`https://r.jina.ai/${initialUrl}`, 16_000, {
      Accept: "text/plain, text/markdown",
    });
    if (res.ok) {
      const md = (await res.text()).trim();
      const q = assessWebDocumentQuality({ url: initialUrl, statusCode: res.status, text: md });
      if (md.length > 0 && q.acceptable) {
        return {
          url: initialUrl,
          initialUrl,
          finalUrl: initialUrl,
          statusCode: res.status,
          fetchedAt: new Date().toISOString(),
          content: md.length > MAX_SCRAPE_CHARS ? `${md.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)` : md,
          renderedVia: "jina-reader",
          qualityStatus: "ok",
          escalationTrace: [...escalationTrace, "jina-reader:ok"],
        };
      }
      if (!q.acceptable) {
        return {
          url: initialUrl,
          initialUrl,
          statusCode: res.status,
          qualityStatus: q.status,
          failureCategory: q.failureCategory,
          escalationTrace: [...escalationTrace, `jina-reader:rejected(${q.status})`],
          error: q.reason || `Page failed quality gate (${q.status}).`,
        };
      }
    }
    return {
      url: initialUrl,
      initialUrl,
      statusCode: res.status,
      qualityStatus: res.status === 429 ? "rate_limited" : "error",
      failureCategory: res.status === 429 ? "rate_limited" : "extraction_failed",
      escalationTrace: [...escalationTrace, `jina-reader:http_${res.status}`],
      error: `Failed to fetch URL (HTTP ${res.status}).`,
    };
  } catch (err) {
    return {
      url: initialUrl,
      initialUrl,
      qualityStatus: "error",
      failureCategory: "timeout",
      escalationTrace: [...escalationTrace, "jina-reader:error"],
      error: err instanceof Error ? err.message : "Failed to scrape webpage.",
    };
  }
}
