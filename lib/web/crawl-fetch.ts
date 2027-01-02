import "server-only";

import { fetchPublicWithSafeRedirects } from "./net";
import {
  buildConditionalRequestHeaders,
  getFreshCachedHttpFetch,
  getStaleCachedHttpFetch,
  refreshCachedHttpFetchTtl,
  storeCachedHttpFetch,
} from "./http-cache";

export interface CrawlFetchResponse {
  ok: boolean;
  status: number;
  finalUrl: string;
  contentType: string;
  body: string;
  retryAfterSec?: number;
  cacheHit?: boolean;
}

const GLOBAL_HOST_COOLDOWN_KEY = "__bitterCrawlHostCooldownsV1__";
const MAX_HOST_COOLDOWN_MS = 120_000;
const MAX_HOST_COOLDOWN_ENTRIES = 500;

function getHostCooldownMap(): Map<string, number> {
  const g = globalThis as unknown as Record<string, Map<string, number> | undefined>;
  if (!g[GLOBAL_HOST_COOLDOWN_KEY]) g[GLOBAL_HOST_COOLDOWN_KEY] = new Map();
  return g[GLOBAL_HOST_COOLDOWN_KEY]!;
}

export function parseRetryAfterSeconds(rawHeader: string | null): number | undefined {
  if (!rawHeader) return undefined;
  const trimmed = rawHeader.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const sec = Number.parseInt(trimmed, 10);
    return Number.isFinite(sec) && sec > 0 ? sec : undefined;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const deltaSec = Math.ceil((dateMs - Date.now()) / 1_000);
    return deltaSec > 0 ? deltaSec : undefined;
  }
  return undefined;
}

export function recordHostRateLimitCooldown(host: string, retryAfterSec?: number): number {
  const key = host.trim().toLowerCase();
  if (!key) return 0;
  const map = getHostCooldownMap();
  const now = Date.now();
  if (map.size > 200) {
    for (const [h, exp] of map.entries()) {
      if (exp <= now) map.delete(h);
    }
  }
  while (map.size >= MAX_HOST_COOLDOWN_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  const sec = typeof retryAfterSec === "number" && Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec : 15;
  const durationMs = Math.min(MAX_HOST_COOLDOWN_MS, Math.max(2_000, Math.round(sec * 1_000)));
  map.set(key, now + durationMs);
  return durationMs;
}

export function getHostRateLimitRemainingMs(host: string): number {
  const key = host.trim().toLowerCase();
  const map = getHostCooldownMap();
  const until = map.get(key);
  if (!until) return 0;
  const rem = until - Date.now();
  if (rem <= 0) {
    map.delete(key);
    return 0;
  }
  return rem;
}

export function clearHostRateLimitCooldowns(): void {
  getHostCooldownMap().clear();
}

export function normalizeCrawlPathPrefix(rawPrefix?: string): string {
  const trimmed = (rawPrefix || "").trim();
  if (!trimmed || trimmed === "/") return "";
  const withLead = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const stripped = withLead.replace(/\/+$/, "");
  return stripped === "/" ? "" : stripped;
}

export function sameCrawlOriginAndPrefix(
  candidateUrl: string,
  expectedOrigin: string,
  pathPrefix: string
): boolean {
  try {
    const u = new URL(candidateUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    if (u.origin.toLowerCase() !== expectedOrigin.toLowerCase()) return false;
    if (pathPrefix) {
      if (u.pathname !== pathPrefix && !u.pathname.startsWith(`${pathPrefix}/`)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * HTTP fetcher for `crawl_site` with SSRF hop-by-hop DNS validation AND persisted
 * conditional HTTP caching (`If-None-Match` / `If-Modified-Since` -> `304 Not Modified`).
 */
export async function defaultCrawlHttpFetcher(url: string): Promise<CrawlFetchResponse> {
  const fresh = getFreshCachedHttpFetch(url);
  if (fresh) {
    return {
      ok: fresh.statusCode >= 200 && fresh.statusCode < 300,
      status: fresh.statusCode,
      finalUrl: fresh.finalUrl,
      contentType: fresh.contentType,
      body: fresh.body,
      cacheHit: true,
    };
  }

  let targetHost = "";
  try {
    targetHost = new URL(url).hostname.toLowerCase();
  } catch {
    targetHost = "";
  }
  if (targetHost) {
    const cooldownMs = getHostRateLimitRemainingMs(targetHost);
    if (cooldownMs > 0) {
      return {
        ok: false,
        status: 429,
        finalUrl: url,
        contentType: "",
        body: `Host ${targetHost} is cooling down after rate limiting (${Math.ceil(cooldownMs / 1000)}s remaining).`,
        retryAfterSec: Math.ceil(cooldownMs / 1000),
      };
    }
  }

  const stale = getStaleCachedHttpFetch(url);
  const condHeaders = buildConditionalRequestHeaders(stale);
  const { res, finalUrl, blockedRedirect } = await fetchPublicWithSafeRedirects(url, 10_000, {
    Accept: "text/html,application/xhtml+xml,application/xml,text/plain;q=0.9,*/*;q=0.8",
    "User-Agent": "BitterAI-Crawler/1.0 (+https://bitter.ai)",
    ...condHeaders,
  });

  if (blockedRedirect) {
    return { ok: false, status: 403, finalUrl: url, contentType: "", body: blockedRedirect };
  }

  if (res.status === 304 && stale) {
    const refreshed = refreshCachedHttpFetchTtl(url, res.headers.get("cache-control")) ?? stale;
    return {
      ok: true,
      status: refreshed.statusCode,
      finalUrl: refreshed.finalUrl,
      contentType: refreshed.contentType,
      body: refreshed.body,
      cacheHit: true,
    };
  }

  const retryAfterSec = parseRetryAfterSeconds(res.headers.get("retry-after"));
  if (targetHost && (res.status === 429 || res.status === 503)) {
    recordHostRateLimitCooldown(targetHost, retryAfterSec);
  }
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  const resolvedFinalUrl = finalUrl || res.url || url;
  const body =
    res.ok || res.status === 429 || res.status === 403 || res.status === 401 ? await res.text() : "";

  if (res.ok && body.length > 0 && !/\/robots\.txt$/i.test(url)) {
    storeCachedHttpFetch(
      {
        initialUrl: url,
        finalUrl: resolvedFinalUrl,
        statusCode: res.status,
        contentType,
        body,
        etag: res.headers.get("etag") ?? undefined,
        lastModified: res.headers.get("last-modified") ?? undefined,
        fetchedAt: Date.now(),
      },
      res.headers.get("cache-control")
    );
  }

  return {
    ok: res.ok,
    status: res.status,
    finalUrl: resolvedFinalUrl,
    contentType,
    body,
    retryAfterSec: Number.isFinite(retryAfterSec) ? retryAfterSec : undefined,
  };
}
