import "server-only";

import { spawnSync, type ChildProcess } from "node:child_process";
import { detectBloodBrowser } from "@/lib/web/blood-scraper";
import {
  DEFAULT_VIRTUAL_BROWSER_HOME_URL,
  getBrowserSkin,
  getBrowserSpec,
  ISOLATED_CDP_PORT,
  launchIsolatedVirtualBrowserProcess,
  type BrowserId,
} from "./browser-catalog";
import {
  clearBuiltInBrowserCookies,
  syncCookiesFromLocalBrowser,
  type CookieSyncResult,
} from "./cookie-sync";
import { stopAllScreencasts } from "./screencast-stream";
import {
  clearResizedViewportCache,
  dispatchMirrorInput,
  mirrorHistoryAction,
  navigateMirrorTab,
  normalizeVirtualBrowserUrl,
  resizeMirrorViewport,
  resolveActiveMirrorTab,
  type MirrorInputEvent,
} from "./live-mirror-input";
import {
  bumpFrameGeneration,
  clearLastCookieSync,
  getEffectiveAiActivity,
  getLiveMirrorInternalState,
  recordLastCookieSync,
  type MirrorFrameSnapshot,
  type VirtualBrowserSnapshot,
  type VirtualBrowserTabItem,
} from "./live-mirror-state";
import {
  disposeAllCdpPoolSessions,
  fetchCdpHttp,
  getCdpStatus,
  invalidateCdpTabsCache,
  listCdpPageTabs,
  normalizeCdpWsUrl,
} from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT, type CdpTabInfo } from "./types";

const FRAME_CACHE_TTL_MS = 220;
const FRAME_CAPTURE_TIMEOUT_MS = 2_600;

function isNativeBrowserHosted(): boolean {
  return process.env.BITTER_NATIVE_BROWSER === "1";
}

async function tryAdoptLiveNativeBrowser(forceRefresh = false): Promise<boolean> {
  const st = getLiveMirrorInternalState();
  const status = await getCdpStatus(ISOLATED_CDP_PORT, forceRefresh);
  if (!status.connected) return false;
  st.explicitlyDisconnected = false;
  st.mode = "isolated";
  st.port = ISOLATED_CDP_PORT;
  st.browserId = "isolated";
  st.browserName = "Bitter Browser";
  const liveTabs = await listCdpPageTabs(ISOLATED_CDP_PORT, forceRefresh);
  if (!st.activeTabId || !liveTabs.some((t) => t.id === st.activeTabId)) {
    st.activeTabId = liveTabs[0]?.id ?? null;
    st.activeTabWsUrl = liveTabs[0]?.webSocketDebuggerUrl ?? null;
  }
  return true;
}

export {
  dispatchMirrorInput,
  mirrorHistoryAction,
  navigateMirrorTab,
  normalizeVirtualBrowserUrl,
  resizeMirrorViewport,
  type CookieSyncResult,
  type MirrorInputEvent,
};

function killIsolatedChild(child: ChildProcess | null): void {
  if (!child) return;
  if (process.platform === "win32" && typeof child.pid === "number" && child.pid > 0) {
    try {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 3_000 });
    } catch {
      // Fallback below
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Ignore
  }
}

function cleanupIsolatedProcess(): void {
  const st = getLiveMirrorInternalState();
  if (st.isolatedExitHandler) {
    process.off("exit", st.isolatedExitHandler);
    st.isolatedExitHandler = null;
  }
  if (st.isolatedChild) {
    killIsolatedChild(st.isolatedChild);
    st.isolatedChild = null;
  }
}

function runSerializedConnectionOp<T>(fn: () => Promise<T>): Promise<T> {
  const st = getLiveMirrorInternalState();
  const prev = st.connectionOpPromise ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tracked = next.finally(() => {
    if (st.connectionOpPromise === tracked) st.connectionOpPromise = null;
  });
  st.connectionOpPromise = tracked;
  return tracked;
}

function buildDisconnectedSnapshot(): VirtualBrowserSnapshot {
  const st = getLiveMirrorInternalState();
  return {
    mode: "disconnected",
    connected: false,
    port: DEFAULT_CDP_PORT,
    browserId: null,
    browserName: "",
    skin: getBrowserSkin(null),
    tabs: [],
    activeTabId: null,
    viewportWidth: st.viewportWidth,
    viewportHeight: st.viewportHeight,
    controlMode: st.controlMode,
    aiActivity: getEffectiveAiActivity(),
    frame: null,
    bloodAvailable: detectBloodBrowser().available,
    lastCookieSync: st.lastCookieSync,
  };
}

async function captureTabFrame(tab: CdpTabInfo): Promise<MirrorFrameSnapshot | null> {
  if (!tab.webSocketDebuggerUrl) return null;
  const st = getLiveMirrorInternalState();
  const gen = st.frameGeneration;
  if (st.lastFrame && st.lastFrame.tabId === tab.id && Date.now() - st.lastFrame.capturedAt < FRAME_CACHE_TTL_MS) {
    return st.lastFrame;
  }
  if (st.inflightFrame && st.inflightFrame.tabId === tab.id && st.inflightFrame.generation === gen) {
    return st.inflightFrame.promise;
  }

  let captureTask: Promise<MirrorFrameSnapshot | null> | null = null;
  captureTask = (async (): Promise<MirrorFrameSnapshot | null> => {
    try {
      const session = await CdpSession.acquire(tab.webSocketDebuggerUrl!, 2_500);
      const [metrics, shot] = await Promise.all([
        session
          .evalJson<{ w: number; h: number }>(
            `({ w: Math.max(320, Math.round(window.innerWidth || 1280)), h: Math.max(240, Math.round(window.innerHeight || 800)) })`,
            1_500
          )
          .catch(() => null),
        session.send(
          "Page.captureScreenshot",
          { format: "jpeg", quality: 72, fromSurface: true },
          FRAME_CAPTURE_TIMEOUT_MS
        ),
      ]);
      const data = typeof shot.data === "string" ? shot.data : "";
      if (!data) return st.lastFrame?.tabId === tab.id ? st.lastFrame : null;

      const frame: MirrorFrameSnapshot = {
        tabId: tab.id,
        dataUrl: `data:image/jpeg;base64,${data}`,
        viewportWidth: metrics?.w || 1280,
        viewportHeight: metrics?.h || 800,
        capturedAt: Date.now(),
      };
      if (st.frameGeneration === gen && st.mode !== "disconnected" && st.activeTabId === tab.id) {
        st.lastFrame = frame;
      }
      return frame;
    } catch {
      return st.lastFrame?.tabId === tab.id ? st.lastFrame : null;
    } finally {
      if (captureTask && st.inflightFrame?.promise === captureTask) st.inflightFrame = null;
    }
  })();

  st.inflightFrame = { tabId: tab.id, generation: gen, promise: captureTask };
  return captureTask;
}

export function connectIsolatedBrowser(preferredBrowserId?: BrowserId): Promise<{
  ok: boolean;
  snapshot?: VirtualBrowserSnapshot;
  error?: string;
}> {
  return runSerializedConnectionOp(async () => {
    const st = getLiveMirrorInternalState();

    // Reuse already-running isolated/native built-in browser on port 9229 (even across server restarts)
    if (await tryAdoptLiveNativeBrowser(true)) {
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
      return { ok: true, snapshot };
    }

    // In Tauri Native Embedded Browser mode, Tauri WebView2 owns CDP port 9229.
    // Wait briefly for WebView2 cold boot to bind port 9229 and never spawn a conflicting headless Chrome.
    if (isNativeBrowserHosted()) {
      for (let attempt = 0; attempt < 25; attempt += 1) {
        await new Promise((r) => setTimeout(r, 200));
        if (await tryAdoptLiveNativeBrowser(true)) {
          const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
          return { ok: true, snapshot };
        }
      }
      return {
        ok: false,
        error:
          "Built-in Chromium debug port (9229) is not ready yet. Open the Browser panel first and try again.",
      };
    }

    stopAllScreencasts();
    cleanupIsolatedProcess();
    disposeAllCdpPoolSessions();

    const res = await launchIsolatedVirtualBrowserProcess(ISOLATED_CDP_PORT, preferredBrowserId);
    if (!res.ok) return { ok: false, error: res.error };

    const child = res.child;
    const onExit = () => killIsolatedChild(child);
    st.isolatedChild = child;
    st.isolatedExitHandler = onExit;
    process.once("exit", onExit);
    child.once("exit", () => {
      const cur = getLiveMirrorInternalState();
      if (cur.isolatedChild === child) {
        if (cur.isolatedExitHandler) {
          process.off("exit", cur.isolatedExitHandler);
          cur.isolatedExitHandler = null;
        }
        cur.isolatedChild = null;
        if (cur.mode === "isolated") {
          stopAllScreencasts();
          disposeAllCdpPoolSessions();
          cur.mode = "disconnected";
          cur.port = DEFAULT_CDP_PORT;
          cur.browserId = null;
          cur.browserName = "";
          cur.activeTabId = null;
          cur.activeTabWsUrl = null;
          bumpFrameGeneration();
        }
      }
    });

    st.explicitlyDisconnected = false;
    st.mode = "isolated";
    st.port = res.port;
    st.browserId = "isolated";
    st.browserName = "Bitter Browser";
    st.controlMode = "ai";
    bumpFrameGeneration();

    const tabs = await listCdpPageTabs(res.port, true);
    st.activeTabId = tabs[0]?.id ?? null;
    st.activeTabWsUrl = tabs[0]?.webSocketDebuggerUrl ?? null;

    // Ensure a fresh built-in browser opens Google instead of an empty about:blank page
    const firstUrl = tabs[0]?.url || "";
    if (tabs.length === 1 && (!firstUrl || firstUrl === "about:blank" || firstUrl === "chrome://newtab/")) {
      await navigateMirrorTab(DEFAULT_VIRTUAL_BROWSER_HOME_URL).catch(() => {});
    }

    const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
    return { ok: true, snapshot };
  });
}

export async function syncCookiesIntoVirtualBrowser(
  browserId: BrowserId,
  allowRelaunch = false
): Promise<{
  ok: boolean;
  result: CookieSyncResult;
  snapshot?: VirtualBrowserSnapshot;
}> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") {
    const started = await connectIsolatedBrowser();
    if (!started.ok) {
      const spec = getBrowserSpec(browserId);
      return {
        ok: false,
        result: {
          ok: false,
          browserId,
          browserName: spec.name,
          importedCount: 0,
          skippedCount: 0,
          error: started.error || "Failed to start Virtual Browser.",
        },
      };
    }
  }

  const targetPort = getLiveMirrorInternalState().port;
  const result = await syncCookiesFromLocalBrowser(browserId, { allowRelaunch, targetPort });
  if (!result.ok) {
    return { ok: false, result };
  }

  recordLastCookieSync({
    browserId: result.browserId,
    browserName: result.browserName,
    count: result.importedCount,
    syncedAt: Date.now(),
    method: result.method ?? "offline-dpapi",
  });
  // Reload active tab so synced login sessions (e.g. Google avatar) appear immediately.
  // In Native WebView2 mode, the frontend reloads the active native tab directly (avoid double reload).
  if (!isNativeBrowserHosted()) {
    await mirrorHistoryAction("reload").catch(() => {});
  }
  const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
  return { ok: true, result, snapshot };
}

export async function clearVirtualBrowserCookies(): Promise<{
  ok: boolean;
  snapshot?: VirtualBrowserSnapshot;
  error?: string;
}> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") {
    await tryAdoptLiveNativeBrowser(true);
  }
  if (st.mode === "disconnected") {
    clearLastCookieSync();
    return { ok: true, snapshot: buildDisconnectedSnapshot() };
  }
  const cleared = await clearBuiltInBrowserCookies(st.port);
  if (!cleared.ok) return cleared;
  clearLastCookieSync();
  if (!isNativeBrowserHosted()) {
    await mirrorHistoryAction("reload").catch(() => {});
  }
  const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
  return { ok: true, snapshot };
}

export function disconnectVirtualBrowser(): VirtualBrowserSnapshot {
  const st = getLiveMirrorInternalState();
  stopAllScreencasts();
  clearResizedViewportCache();
  cleanupIsolatedProcess();
  disposeAllCdpPoolSessions();
  st.mode = "disconnected";
  st.explicitlyDisconnected = true;
  st.port = DEFAULT_CDP_PORT;
  st.browserId = null;
  st.browserName = "";
  st.activeTabId = null;
  st.activeTabWsUrl = null;
  st.controlMode = "ai";
  st.aiActivity = { ...st.aiActivity, active: false, status: "Idle", updatedAt: Date.now() };
  bumpFrameGeneration();
  return buildDisconnectedSnapshot();
}

export async function resolveMirrorTabWsUrl(requestedTabId?: string): Promise<string | null> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected" && !st.explicitlyDisconnected) {
    await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: false });
  }
  if (st.mode === "disconnected") return null;

  const tabs = await listCdpPageTabs(st.port, false);
  const tab = resolveActiveMirrorTab(tabs, requestedTabId || st.activeTabId);
  if (!tab?.webSocketDebuggerUrl) return null;
  if (!requestedTabId || requestedTabId === st.activeTabId) {
    st.activeTabId = tab.id;
    st.activeTabWsUrl = tab.webSocketDebuggerUrl;
  }
  return tab.webSocketDebuggerUrl;
}

export async function getVirtualBrowserSnapshot(opts?: {
  includeFrame?: boolean;
  forceRefreshTabs?: boolean;
  autoStart?: boolean;
}): Promise<VirtualBrowserSnapshot> {
  const st = getLiveMirrorInternalState();

  // Automatically adopt Tauri's Native Embedded Chromium on port 9229 whenever it is alive
  // (never hijacks user's local browser on port 9222).
  if (st.mode === "disconnected") {
    await tryAdoptLiveNativeBrowser(Boolean(opts?.forceRefreshTabs));
  }

  // Never auto-hijack the user's running local browser on port 9222.
  // Only start headless fallback Virtual Browser when explicitly requested outside Native WebView2 mode.
  if (st.mode === "disconnected" && opts?.autoStart && !isNativeBrowserHosted()) {
    const started = await connectIsolatedBrowser();
    if (started.ok && started.snapshot) return started.snapshot;
    return buildDisconnectedSnapshot();
  }

  if (st.mode === "disconnected") return buildDisconnectedSnapshot();

  const status = await getCdpStatus(st.port, Boolean(opts?.forceRefreshTabs));
  if (!status.connected) {
    stopAllScreencasts();
    cleanupIsolatedProcess();
    disposeAllCdpPoolSessions();
    st.mode = "disconnected";
    st.port = DEFAULT_CDP_PORT;
    st.browserId = null;
    st.browserName = "";
    st.activeTabId = null;
    st.activeTabWsUrl = null;
    bumpFrameGeneration();
    return buildDisconnectedSnapshot();
  }

  const fullTabs = await listCdpPageTabs(st.port, Boolean(opts?.forceRefreshTabs));
  const activeTab = resolveActiveMirrorTab(fullTabs, st.activeTabId);
  st.activeTabId = activeTab?.id ?? null;
  st.activeTabWsUrl = activeTab?.webSocketDebuggerUrl ?? null;

  const tabs: VirtualBrowserTabItem[] = fullTabs.slice(0, 20).map((t) => ({
    id: t.id,
    title: t.title || t.url || "New Tab",
    url: t.url || "about:blank",
    active: t.id === st.activeTabId,
  }));

  const frame = opts?.includeFrame && activeTab ? await captureTabFrame(activeTab) : null;
  if (frame) {
    st.viewportWidth = frame.viewportWidth;
    st.viewportHeight = frame.viewportHeight;
  }

  return {
    mode: st.mode,
    connected: true,
    port: st.port,
    browserId: st.browserId,
    browserName: st.browserName || (st.mode === "isolated" ? "Bitter Browser" : "Browser"),
    skin: getBrowserSkin(st.browserId),
    tabs,
    activeTabId: st.activeTabId,
    viewportWidth: st.viewportWidth,
    viewportHeight: st.viewportHeight,
    controlMode: st.controlMode,
    aiActivity: getEffectiveAiActivity(),
    frame,
    bloodAvailable: detectBloodBrowser().available,
    lastCookieSync: st.lastCookieSync,
  };
}

export async function selectMirrorTab(tabId: string): Promise<{ ok: boolean; error?: string }> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") return { ok: false, error: "Virtual Browser is not connected." };
  const tabs = await listCdpPageTabs(st.port, true);
  const found = tabs.find((t) => t.id === tabId);
  if (!found) return { ok: false, error: "Tab not found." };

  st.activeTabId = found.id;
  st.activeTabWsUrl = found.webSocketDebuggerUrl ?? null;
  bumpFrameGeneration();
  try {
    await fetchCdpHttp(st.port, `/json/activate/${encodeURIComponent(found.id)}`, {
      timeoutMs: 2_000,
    });
  } catch {
    // Non-fatal
  }
  return { ok: true };
}

export async function syncNativeActiveTabByUrl(url: string): Promise<{ ok: boolean }> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") {
    await tryAdoptLiveNativeBrowser(true);
  }
  if (st.mode === "disconnected") return { ok: false };
  const tabs = await listCdpPageTabs(st.port, true);
  const clean = url.trim();
  const matched =
    tabs.find((t) => t.url === clean) ??
    tabs.find((t) => clean && t.url.startsWith(clean.split("#")[0] || "")) ??
    null;
  if (matched) {
    st.activeTabId = matched.id;
    st.activeTabWsUrl = matched.webSocketDebuggerUrl ?? null;
    return { ok: true };
  }
  return { ok: false };
}

export async function createMirrorTab(rawUrl?: string): Promise<{ ok: boolean; tabId?: string; error?: string }> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") return { ok: false, error: "Virtual Browser is not connected." };
  const normalized = rawUrl?.trim() ? normalizeVirtualBrowserUrl(rawUrl) : { ok: true as const, url: "about:blank" };
  if (!normalized.ok) return normalized;

  for (const method of ["PUT", "GET"] as const) {
    try {
      const res = await fetchCdpHttp(st.port, `/json/new?${encodeURIComponent(normalized.url)}`, {
        method,
        timeoutMs: 3_000,
      });
      if (res && res.ok) {
        const created = (await res.json()) as { id?: string; webSocketDebuggerUrl?: string };
        invalidateCdpTabsCache(st.port);
        if (created.id) {
          st.activeTabId = created.id;
          st.activeTabWsUrl = created.webSocketDebuggerUrl
            ? normalizeCdpWsUrl(created.webSocketDebuggerUrl)
            : null;
          bumpFrameGeneration();
        }
        return { ok: true, tabId: created.id };
      }
    } catch {
      // Try next method
    }
  }
  return { ok: false, error: "Failed to open new tab." };
}

export async function closeMirrorTab(tabId: string): Promise<{ ok: boolean; error?: string }> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") return { ok: false, error: "Virtual Browser is not connected." };
  try {
    await fetchCdpHttp(st.port, `/json/close/${encodeURIComponent(tabId)}`, {
      timeoutMs: 2_500,
    });
    invalidateCdpTabsCache(st.port);
    if (st.activeTabId === tabId) {
      st.activeTabId = null;
      st.activeTabWsUrl = null;
      bumpFrameGeneration();
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to close tab." };
  }
}
