import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export interface CachedHttpFetchEntry {
  initialUrl: string;
  finalUrl: string;
  statusCode: number;
  contentType: string;
  body: string;
  etag?: string;
  lastModified?: string;
  fetchedAt: number;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 120;
const MAX_PERSISTED_ENTRIES = 50;
const MAX_PERSISTED_BODY_CHARS = 120_000;
const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes fresh; revalidates with ETag/If-Modified-Since after

const GLOBAL_HTTP_CACHE_KEY = "__bitterWebHttpCacheV1__";
const GLOBAL_HTTP_CACHE_HYDRATED_KEY = "__bitterWebHttpCacheHydratedV1__";
const GLOBAL_HTTP_CACHE_SAVE_TIMER_KEY = "__bitterWebHttpCacheSaveTimerV1__";

function resolveCacheDiskPath(customPath?: string): string {
  if (customPath) return customPath;
  const home = process.env.BITTER_DATA_DIR || path.join(os.homedir(), ".bitter-ai");
  return path.join(home, "cache", "http-cache.json");
}

function shouldUseDiskPersistence(): boolean {
  return process.env.VITEST !== "true" && process.env.NODE_ENV !== "test";
}

function hydrateStoreFromDisk(store: Map<string, CachedHttpFetchEntry>, customPath?: string): void {
  const g = globalThis as unknown as Record<string, boolean | undefined>;
  if (!customPath && (g[GLOBAL_HTTP_CACHE_HYDRATED_KEY] || !shouldUseDiskPersistence())) {
    return;
  }
  if (!customPath) g[GLOBAL_HTTP_CACHE_HYDRATED_KEY] = true;
  try {
    const filePath = resolveCacheDiskPath(customPath);
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    // Retain entries up to 24h old for conditional ETag/Last-Modified revalidation
    const maxStaleAgeMs = 24 * 60 * 60 * 1000;
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as CachedHttpFetchEntry;
      if (
        typeof rec.initialUrl === "string" &&
        typeof rec.body === "string" &&
        typeof rec.fetchedAt === "number" &&
        now - rec.fetchedAt <= maxStaleAgeMs
      ) {
        store.set(normalizeHttpCacheKey(rec.initialUrl), rec);
      }
    }
  } catch {
    // Non-fatal cache hydration failure
  }
}

export function flushHttpCacheToDisk(customPath?: string): void {
  if (!customPath && !shouldUseDiskPersistence()) return;
  try {
    const store = getStore(false);
    const filePath = resolveCacheDiskPath(customPath);
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const entries = Array.from(store.values())
      .filter((e) => e.body.length <= MAX_PERSISTED_BODY_CHARS)
      .slice(-MAX_PERSISTED_ENTRIES);
    const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(entries), "utf8");
    fs.renameSync(tmp, filePath);
  } catch {
    // Best-effort disk persistence
  }
}

function scheduleDiskFlush(): void {
  if (!shouldUseDiskPersistence()) return;
  const g = globalThis as unknown as Record<string, ReturnType<typeof setTimeout> | undefined>;
  if (g[GLOBAL_HTTP_CACHE_SAVE_TIMER_KEY]) return;
  const t = setTimeout(() => {
    delete g[GLOBAL_HTTP_CACHE_SAVE_TIMER_KEY];
    flushHttpCacheToDisk();
  }, 1_500);
  if (typeof t.unref === "function") t.unref();
  g[GLOBAL_HTTP_CACHE_SAVE_TIMER_KEY] = t;
}

function getStore(autoHydrate = true): Map<string, CachedHttpFetchEntry> {
  const g = globalThis as unknown as Record<string, Map<string, CachedHttpFetchEntry> | undefined>;
  if (!g[GLOBAL_HTTP_CACHE_KEY]) {
    g[GLOBAL_HTTP_CACHE_KEY] = new Map();
  }
  const store = g[GLOBAL_HTTP_CACHE_KEY]!;
  if (autoHydrate) hydrateStoreFromDisk(store);
  return store;
}

export function hydrateHttpCacheFromDiskForTest(customPath: string): number {
  const store = getStore(false);
  hydrateStoreFromDisk(store, customPath);
  return store.size;
}

export function normalizeHttpCacheKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = "";
    return u.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function getFreshCachedHttpFetch(url: string): CachedHttpFetchEntry | null {
  const key = normalizeHttpCacheKey(url);
  const store = getStore();
  const entry = store.get(key);
  if (!entry) return null;
  if (Date.now() <= entry.expiresAt) {
    return entry;
  }
  return null;
}

export function getStaleCachedHttpFetch(url: string): CachedHttpFetchEntry | null {
  const key = normalizeHttpCacheKey(url);
  return getStore().get(key) ?? null;
}

export function buildConditionalRequestHeaders(
  stale: CachedHttpFetchEntry | null
): Record<string, string> {
  if (!stale) return {};
  const headers: Record<string, string> = {};
  if (stale.etag) headers["If-None-Match"] = stale.etag;
  if (stale.lastModified) headers["If-Modified-Since"] = stale.lastModified;
  return headers;
}

export function parseCacheControlTtlMs(cacheControlHeader: string | null): number | null {
  if (!cacheControlHeader) return DEFAULT_TTL_MS;
  const lower = cacheControlHeader.toLowerCase();
  if (lower.includes("no-store") || lower.includes("private")) {
    return null; // Never cache private or no-store responses
  }
  if (lower.includes("no-cache")) {
    return 0; // Store for ETag conditional revalidation only
  }
  const maxAgeMatch = /max-age=(\d+)/.exec(lower);
  if (maxAgeMatch) {
    const sec = Number.parseInt(maxAgeMatch[1], 10);
    if (Number.isFinite(sec) && sec >= 0) {
      return Math.min(sec * 1000, 15 * 60 * 1000);
    }
  }
  return DEFAULT_TTL_MS;
}

export function storeCachedHttpFetch(
  entry: Omit<CachedHttpFetchEntry, "expiresAt">,
  cacheControlHeader: string | null
): void {
  const ttlMs = parseCacheControlTtlMs(cacheControlHeader);
  if (ttlMs === null) return;
  if (entry.body.length > 600_000) return; // Cap per-entry memory footprint

  const store = getStore();
  const key = normalizeHttpCacheKey(entry.initialUrl);
  if (!store.has(key) && store.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (oldestKey) store.delete(oldestKey);
  }
  store.set(key, {
    ...entry,
    expiresAt: entry.fetchedAt + ttlMs,
  });
  scheduleDiskFlush();
}

export function refreshCachedHttpFetchTtl(url: string, cacheControlHeader: string | null): CachedHttpFetchEntry | null {
  const store = getStore();
  const key = normalizeHttpCacheKey(url);
  const existing = store.get(key);
  if (!existing) return null;
  const ttlMs = parseCacheControlTtlMs(cacheControlHeader);
  if (ttlMs === null) {
    // 304 response transitioned to private/no-store -> evict immediately
    store.delete(key);
    scheduleDiskFlush();
    return null;
  }
  const refreshed: CachedHttpFetchEntry = {
    ...existing,
    fetchedAt: Date.now(),
    expiresAt: Date.now() + ttlMs,
  };
  store.set(key, refreshed);
  scheduleDiskFlush();
  return refreshed;
}

export function clearHttpFetchCache(): void {
  getStore(false).clear();
}
