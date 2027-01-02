import "server-only";

import {
  DEFAULT_CDP_PORT,
  type CdpPoolSession,
  type CdpStatusResult,
  type CdpTabInfo,
} from "./types";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const UNSAFE_NAV_SCHEME_RE = /^(?:file|javascript|data|vbscript|chrome|edge|brave|devtools|view-source):/i;

export function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || UNSAFE_NAV_SCHEME_RE.test(trimmed)) return "";
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
    } catch {
      return "";
    }
  }
  if (/^(localhost|127\.0\.0\.1)(:\d+)?(?:[/?#].*)?$/i.test(trimmed)) {
    try {
      return new URL(`http://${trimmed}`).toString();
    } catch {
      return "";
    }
  }
  if (/^[a-zA-Z0-9-]+\.[a-zA-Z]{2,}/.test(trimmed)) {
    try {
      return new URL(`https://${trimmed}`).toString();
    } catch {
      return "";
    }
  }
  return "";
}

export async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs = 1800
): Promise<T | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal, cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const EXPANDED_IPV6_LOOPBACK_RE = /\[(?:0{1,4}:){7}0{0,3}1\]/gi;

/**
 * Normalizes verbose Chromium/EdgeWebView2 IPv6 loopback debugger URLs
 * (e.g. `ws://[0000:0000:0000:0000:0000:0000:0000:0001]:9229/...`) to canonical `[::1]`.
 */
export function normalizeCdpWsUrl(wsUrl: string): string {
  const trimmed = (wsUrl || "").trim();
  if (!trimmed) return "";
  return trimmed.replace(EXPANDED_IPV6_LOOPBACK_RE, "[::1]");
}

const globalForCdp = globalThis as unknown as {
  __bitterCdpPool?: Map<string, { session: CdpPoolSession; idleTimer: ReturnType<typeof setTimeout> }>;
  __bitterCdpTabsCache?: Map<number, { fetchedAt: number; tabs: CdpTabInfo[]; browser?: string }>;
  __bitterCdpBaseCache?: Map<number, string>;
};

export function getCdpPool() {
  if (!globalForCdp.__bitterCdpPool) {
    globalForCdp.__bitterCdpPool = new Map();
  }
  return globalForCdp.__bitterCdpPool;
}

export function getCdpTabsCache() {
  if (!globalForCdp.__bitterCdpTabsCache) {
    globalForCdp.__bitterCdpTabsCache = new Map();
  }
  return globalForCdp.__bitterCdpTabsCache;
}

function getCdpBaseCache() {
  if (!globalForCdp.__bitterCdpBaseCache) {
    globalForCdp.__bitterCdpBaseCache = new Map();
  }
  return globalForCdp.__bitterCdpBaseCache;
}

export function invalidateCdpTabsCache(port = DEFAULT_CDP_PORT): void {
  getCdpTabsCache().delete(port);
}

export function getCdpCandidateBases(port = DEFAULT_CDP_PORT): string[] {
  const cached = getCdpBaseCache().get(port);
  const defaults = [`http://127.0.0.1:${port}`, `http://[::1]:${port}`];
  if (!cached) return defaults;
  return [cached, ...defaults.filter((b) => b !== cached)];
}

/**
 * Resolves the live loopback base URL (`http://127.0.0.1:<port>` or `http://[::1]:<port>`)
 * for a Chromium/WebView2 CDP port by probing IPv4 and IPv6 in parallel.
 */
export async function resolveCdpHttpBase(
  port = DEFAULT_CDP_PORT,
  forceRefresh = false,
  timeoutMs = 900
): Promise<{ base: string; version: { Browser?: string } } | null> {
  const cached = !forceRefresh ? getCdpBaseCache().get(port) : undefined;
  if (cached) {
    const v = await fetchJsonWithTimeout<{ Browser?: string }>(`${cached}/json/version`, timeoutMs);
    if (v) return { base: cached, version: v };
    getCdpBaseCache().delete(port);
  }

  const candidates = [`http://127.0.0.1:${port}`, `http://[::1]:${port}`];
  const probes = candidates.map(async (base) => {
    const version = await fetchJsonWithTimeout<{ Browser?: string }>(`${base}/json/version`, timeoutMs);
    if (!version) throw new Error("unreachable");
    return { base, version };
  });

  try {
    const winner = await Promise.any(probes);
    getCdpBaseCache().set(port, winner.base);
    return winner;
  } catch {
    getCdpBaseCache().delete(port);
    return null;
  }
}

export async function fetchCdpHttp(
  port: number,
  endpointPath: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<Response | null> {
  const timeoutMs = init?.timeoutMs ?? 2_500;
  const reqInit: RequestInit = { ...init, cache: "no-store" };
  delete (reqInit as { timeoutMs?: number }).timeoutMs;

  const bases = getCdpCandidateBases(port);
  for (const base of bases) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(`${base}${endpointPath}`, {
        ...reqInit,
        signal: ac.signal,
      });
      if (res.ok) {
        getCdpBaseCache().set(port, base);
        return res;
      }
      // Endpoint reached the server (e.g. 405/404/500) — don't mistake for dead host
      if (res.status >= 400 && res.status < 500) {
        getCdpBaseCache().set(port, base);
        return res;
      }
    } catch {
      // Try alternate loopback family (IPv4 <-> IPv6)
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export function disposeCdpPoolSession(key: string): boolean {
  const pool = getCdpPool();
  const entry = pool.get(key);
  if (!entry) return false;
  clearTimeout(entry.idleTimer);
  try {
    entry.session.forceClose();
  } catch {
    // Non-fatal socket close error
  }
  pool.delete(key);
  return true;
}

export function disposeAllCdpPoolSessions(): number {
  const pool = getCdpPool();
  let disposed = 0;
  for (const key of Array.from(pool.keys())) {
    if (disposeCdpPoolSession(key)) disposed += 1;
  }
  getCdpTabsCache().clear();
  getCdpBaseCache().clear();
  return disposed;
}

function normalizePageTabs(rawTabs: CdpTabInfo[] | null): CdpTabInfo[] {
  return (rawTabs ?? [])
    .filter(
      (t) =>
        t.type === "page" &&
        Boolean(t.webSocketDebuggerUrl) &&
        !t.url?.startsWith("devtools://") &&
        !t.url?.startsWith("chrome-extension://")
    )
    .map((t) => ({
      ...t,
      webSocketDebuggerUrl: normalizeCdpWsUrl(t.webSocketDebuggerUrl!),
    }));
}

export async function getCdpStatus(
  port = DEFAULT_CDP_PORT,
  forceRefresh = false
): Promise<CdpStatusResult> {
  const cached = getCdpTabsCache().get(port);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 1200) {
    return {
      connected: true,
      port,
      browser: cached.browser || "Chromium",
      tabCount: cached.tabs.length,
      tabs: cached.tabs.slice(0, 25).map((t) => ({
        id: t.id,
        title: t.title || "(untitled)",
        url: t.url,
      })),
    };
  }

  const resolved = await resolveCdpHttpBase(port, forceRefresh, 900);
  if (!resolved) {
    getCdpTabsCache().delete(port);
    return { connected: false, port, tabCount: 0, tabs: [] };
  }

  const rawTabsRes = await fetchJsonWithTimeout<CdpTabInfo[]>(`${resolved.base}/json/list`, 1200);
  const pageTabs = normalizePageTabs(rawTabsRes).filter((t) => Boolean(t.url));

  getCdpTabsCache().set(port, {
    fetchedAt: Date.now(),
    tabs: pageTabs,
    browser: resolved.version.Browser || "Chromium",
  });

  return {
    connected: true,
    port,
    browser: resolved.version.Browser || "Chromium",
    tabCount: pageTabs.length,
    tabs: pageTabs.slice(0, 25).map((t) => ({
      id: t.id,
      title: t.title || "(untitled)",
      url: t.url,
    })),
  };
}

export async function listCdpPageTabs(
  port = DEFAULT_CDP_PORT,
  forceRefresh = false
): Promise<CdpTabInfo[]> {
  const cached = getCdpTabsCache().get(port);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 1200) {
    return cached.tabs;
  }
  const bases = getCdpCandidateBases(port);
  let rawTabs: CdpTabInfo[] | null = null;
  for (const base of bases) {
    rawTabs = await fetchJsonWithTimeout<CdpTabInfo[]>(`${base}/json/list`, 1500);
    if (rawTabs) {
      getCdpBaseCache().set(port, base);
      break;
    }
  }
  const pageTabs = normalizePageTabs(rawTabs);
  if (pageTabs.length > 0) {
    getCdpTabsCache().set(port, {
      fetchedAt: Date.now(),
      tabs: pageTabs,
      browser: cached?.browser || "Chromium",
    });
  }
  return pageTabs;
}

export function pickBestTab(
  tabs: CdpTabInfo[],
  tabMatch?: string,
  preferredTabId?: string | null
): CdpTabInfo | null {
  if (tabs.length === 0) return null;
  const q = (tabMatch || "").trim().toLowerCase();
  if (q && q !== "brave" && q !== "chrome" && q !== "edge" && q !== "msedge" && q !== "browser") {
    const matched = tabs.find(
      (t) => t.url.toLowerCase().includes(q) || t.title.toLowerCase().includes(q)
    );
    if (matched) return matched;
  }
  if (preferredTabId) {
    const preferred = tabs.find((t) => t.id === preferredTabId);
    if (preferred) return preferred;
  }
  return tabs[0];
}
