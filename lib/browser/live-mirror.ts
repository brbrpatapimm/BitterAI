import "server-only";

import { spawnSync, type ChildProcess } from "node:child_process";
import { detectBloodBrowser } from "@/lib/web/blood-scraper";
import {
  getBrowserCdpPort,
  getBrowserSkin,
  getBrowserSpec,
  inferBrowserIdFromBanner,
  ISOLATED_CDP_PORT,
  launchIsolatedVirtualBrowserProcess,
  launchOrRelaunchBrowserForCdp,
  type BrowserId,
} from "./browser-catalog";
import {
  dispatchMirrorInput,
  mirrorHistoryAction,
  navigateMirrorTab,
  normalizeVirtualBrowserUrl,
  resolveActiveMirrorTab,
  type MirrorInputEvent,
} from "./live-mirror-input";
import {
  bumpFrameGeneration,
  getEffectiveAiActivity,
  getLiveMirrorInternalState,
  type MirrorFrameSnapshot,
  type VirtualBrowserSnapshot,
  type VirtualBrowserTabItem,
} from "./live-mirror-state";
import {
  disposeAllCdpPoolSessions,
  getCdpStatus,
  invalidateCdpTabsCache,
  listCdpPageTabs,
} from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT, type CdpTabInfo } from "./types";

const FRAME_CACHE_TTL_MS = 220;
const FRAME_CAPTURE_TIMEOUT_MS = 2_600;

export {
  dispatchMirrorInput,
  mirrorHistoryAction,
  navigateMirrorTab,
  normalizeVirtualBrowserUrl,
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
    controlMode: st.controlMode,
    aiActivity: getEffectiveAiActivity(),
    frame: null,
    bloodAvailable: detectBloodBrowser().available,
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

export function connectSyncedBrowser(browserId: BrowserId): Promise<{
  ok: boolean;
  snapshot?: VirtualBrowserSnapshot;
  error?: string;
}> {
  return runSerializedConnectionOp(async () => {
    const st = getLiveMirrorInternalState();
    const targetPort = getBrowserCdpPort(browserId);
    const spec = getBrowserSpec(browserId);

    const existing = await getCdpStatus(targetPort, true);
    let activeTabs = existing.tabs;
    let connectedOnPort = existing.connected;

    // On port 9222 (Brave default), reject reuse if an explicitly different browser banner holds it
    if (connectedOnPort && targetPort === DEFAULT_CDP_PORT) {
      const detectedBanner = inferBrowserIdFromBanner(existing.browser);
      if (detectedBanner === "edge" || detectedBanner === "opera" || detectedBanner === "vivaldi") {
        connectedOnPort = detectedBanner === browserId;
      }
    }

    if (!connectedOnPort) {
      const launched = await launchOrRelaunchBrowserForCdp(browserId, targetPort);
      if (!launched.ok || !launched.connected) {
        return { ok: false, error: launched.error || `Failed to sync ${spec.name}.` };
      }
      activeTabs = launched.tabs;
    }

    // Tear down previous isolated browser & pooled sessions only AFTER new browser is confirmed connected
    cleanupIsolatedProcess();
    disposeAllCdpPoolSessions();
    st.explicitlyDisconnected = false;
    st.mode = "synced";
    st.port = targetPort;
    st.browserId = browserId;
    st.browserName = spec.name;
    st.activeTabId = activeTabs[0]?.id ?? null;
    st.controlMode = "ai";
    bumpFrameGeneration();

    const snapshot = await getVirtualBrowserSnapshot({ includeFrame: true, forceRefreshTabs: true });
    return { ok: true, snapshot };
  });
}

export function connectIsolatedBrowser(preferredBrowserId?: BrowserId): Promise<{
  ok: boolean;
  snapshot?: VirtualBrowserSnapshot;
  error?: string;
}> {
  return runSerializedConnectionOp(async () => {
    const st = getLiveMirrorInternalState();

    if (st.mode === "isolated" && st.isolatedChild && st.isolatedChild.exitCode === null) {
      const live = await getCdpStatus(ISOLATED_CDP_PORT, true);
      if (live.connected) {
        st.explicitlyDisconnected = false;
        const snapshot = await getVirtualBrowserSnapshot({ includeFrame: true, forceRefreshTabs: true });
        return { ok: true, snapshot };
      }
    }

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
          disposeAllCdpPoolSessions();
          cur.mode = "disconnected";
          cur.port = DEFAULT_CDP_PORT;
          cur.browserId = null;
          cur.browserName = "";
          cur.activeTabId = null;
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

    const snapshot = await getVirtualBrowserSnapshot({ includeFrame: true, forceRefreshTabs: true });
    return { ok: true, snapshot };
  });
}

export function disconnectVirtualBrowser(): VirtualBrowserSnapshot {
  const st = getLiveMirrorInternalState();
  cleanupIsolatedProcess();
  disposeAllCdpPoolSessions();
  st.mode = "disconnected";
  st.explicitlyDisconnected = true;
  st.port = DEFAULT_CDP_PORT;
  st.browserId = null;
  st.browserName = "";
  st.activeTabId = null;
  st.controlMode = "ai";
  st.aiActivity = { ...st.aiActivity, active: false, status: "Idle", updatedAt: Date.now() };
  bumpFrameGeneration();
  return buildDisconnectedSnapshot();
}

export async function getVirtualBrowserSnapshot(opts?: {
  includeFrame?: boolean;
  forceRefreshTabs?: boolean;
}): Promise<VirtualBrowserSnapshot> {
  const st = getLiveMirrorInternalState();

  if (st.mode === "disconnected" && !st.explicitlyDisconnected) {
    const existing = await getCdpStatus(DEFAULT_CDP_PORT, false);
    if (existing.connected) {
      const inferred = inferBrowserIdFromBanner(existing.browser);
      st.mode = "synced";
      st.port = DEFAULT_CDP_PORT;
      st.browserId = inferred;
      st.browserName = getBrowserSpec(inferred).name;
      st.activeTabId = existing.tabs[0]?.id ?? null;
    }
  }

  if (st.mode === "disconnected") return buildDisconnectedSnapshot();

  const status = await getCdpStatus(st.port, Boolean(opts?.forceRefreshTabs));
  if (!status.connected) {
    cleanupIsolatedProcess();
    disposeAllCdpPoolSessions();
    st.mode = "disconnected";
    st.port = DEFAULT_CDP_PORT;
    st.browserId = null;
    st.browserName = "";
    st.activeTabId = null;
    bumpFrameGeneration();
    return buildDisconnectedSnapshot();
  }

  const fullTabs = await listCdpPageTabs(st.port, Boolean(opts?.forceRefreshTabs));
  const activeTab = resolveActiveMirrorTab(fullTabs, st.activeTabId);
  st.activeTabId = activeTab?.id ?? null;

  const tabs: VirtualBrowserTabItem[] = fullTabs.slice(0, 20).map((t) => ({
    id: t.id,
    title: t.title || t.url || "New Tab",
    url: t.url || "about:blank",
    active: t.id === st.activeTabId,
  }));

  const frame = opts?.includeFrame && activeTab ? await captureTabFrame(activeTab) : null;

  return {
    mode: st.mode,
    connected: true,
    port: st.port,
    browserId: st.browserId,
    browserName: st.browserName || (st.mode === "isolated" ? "Bitter Browser" : "Browser"),
    skin: getBrowserSkin(st.browserId),
    tabs,
    activeTabId: st.activeTabId,
    controlMode: st.controlMode,
    aiActivity: getEffectiveAiActivity(),
    frame,
    bloodAvailable: detectBloodBrowser().available,
  };
}

export async function selectMirrorTab(tabId: string): Promise<{ ok: boolean; error?: string }> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") return { ok: false, error: "Virtual Browser is not connected." };
  const tabs = await listCdpPageTabs(st.port, true);
  const found = tabs.find((t) => t.id === tabId);
  if (!found) return { ok: false, error: "Tab not found." };

  st.activeTabId = found.id;
  bumpFrameGeneration();
  try {
    await fetch(`http://127.0.0.1:${st.port}/json/activate/${encodeURIComponent(found.id)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2_000),
    });
  } catch {
    // Non-fatal
  }
  return { ok: true };
}

export async function createMirrorTab(rawUrl?: string): Promise<{ ok: boolean; tabId?: string; error?: string }> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") return { ok: false, error: "Virtual Browser is not connected." };
  const normalized = rawUrl?.trim() ? normalizeVirtualBrowserUrl(rawUrl) : { ok: true as const, url: "about:blank" };
  if (!normalized.ok) return normalized;

  for (const method of ["PUT", "GET"] as const) {
    try {
      const res = await fetch(`http://127.0.0.1:${st.port}/json/new?${encodeURIComponent(normalized.url)}`, {
        method,
        cache: "no-store",
        signal: AbortSignal.timeout(3_000),
      });
      if (res.ok) {
        const created = (await res.json()) as { id?: string };
        invalidateCdpTabsCache(st.port);
        if (created.id) {
          st.activeTabId = created.id;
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
    await fetch(`http://127.0.0.1:${st.port}/json/close/${encodeURIComponent(tabId)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(2_500),
    });
    invalidateCdpTabsCache(st.port);
    if (st.activeTabId === tabId) {
      st.activeTabId = null;
      bumpFrameGeneration();
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to close tab." };
  }
}
