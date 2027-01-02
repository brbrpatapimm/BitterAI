import "server-only";

import { bumpFrameGeneration, getLiveMirrorInternalState } from "./live-mirror-state";
import { invalidateCdpTabsCache, listCdpPageTabs } from "./pool";
import { CdpSession } from "./session";
import type { CdpTabInfo } from "./types";

export type MirrorInputEvent =
  | { kind: "click" | "double_click" | "right_click"; x: number; y: number }
  | { kind: "move"; x: number; y: number; buttons?: number }
  | {
      kind: "mousedown" | "mouseup";
      x: number;
      y: number;
      button?: "left" | "right" | "middle";
      clickCount?: number;
      buttons?: number;
    }
  | { kind: "wheel"; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: "key"; key: string }
  | { kind: "text"; text: string };

const BLOCKED_SCHEME_RE = /^(?:javascript|data|file|vbscript|chrome|edge|brave|devtools|view-source):/i;

function parseValidatedHttpUrl(candidate: string): { ok: true; url: string } | { ok: false; error: string } {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, error: "Only http:// and https:// URLs are allowed." };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: "Invalid URL format." };
  }
}

export function normalizeVirtualBrowserUrl(
  rawInput: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) return { ok: false, error: "URL is required." };
  if (trimmed.toLowerCase() === "about:blank") {
    return { ok: true, url: "about:blank" };
  }
  if (BLOCKED_SCHEME_RE.test(trimmed)) {
    return { ok: false, error: "Unsupported URL scheme in Virtual Browser." };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return parseValidatedHttpUrl(trimmed);
  }

  if (/^(localhost|127\.0\.0\.1)(:\d+)?(?:[/?#].*)?$/i.test(trimmed)) {
    return parseValidatedHttpUrl(`http://${trimmed}`);
  }

  if (!/\s/.test(trimmed) && /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(?:[/?#].*)?$/i.test(trimmed)) {
    return parseValidatedHttpUrl(`https://${trimmed}`);
  }

  return {
    ok: true,
    url: `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`,
  };
}

export function resolveActiveMirrorTab(tabs: CdpTabInfo[], preferredId: string | null): CdpTabInfo | null {
  if (tabs.length === 0) return null;
  if (preferredId) {
    const exact = tabs.find((t) => t.id === preferredId);
    if (exact) return exact;
  }
  return tabs[0]!;
}

async function acquireActiveTabSession(): Promise<CdpSession | null> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") return null;

  // Fast path: reuse cached activeTabWsUrl directly over already-open WebSocket (<3ms)
  if (st.activeTabWsUrl) {
    try {
      return await CdpSession.acquire(st.activeTabWsUrl, 2_000);
    } catch {
      st.activeTabWsUrl = null;
    }
  }

  const tabs = await listCdpPageTabs(st.port, false);
  const tab = resolveActiveMirrorTab(tabs, st.activeTabId);
  if (!tab?.webSocketDebuggerUrl) return null;
  st.activeTabId = tab.id;
  st.activeTabWsUrl = tab.webSocketDebuggerUrl;
  return CdpSession.acquire(tab.webSocketDebuggerUrl, 3_000);
}

export async function navigateMirrorTab(rawUrl: string): Promise<{ ok: boolean; url?: string; error?: string }> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") return { ok: false, error: "Virtual Browser is not connected." };
  const normalized = normalizeVirtualBrowserUrl(rawUrl);
  if (!normalized.ok) return normalized;

  const session = await acquireActiveTabSession();
  if (!session) return { ok: false, error: "No active tab available." };

  try {
    await session.send("Page.enable");
    await session.send("Page.navigate", { url: normalized.url }, 5_000);
    invalidateCdpTabsCache(st.port);
    st.lastInputAt = Date.now();
    bumpFrameGeneration();
    return { ok: true, url: normalized.url };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to navigate." };
  }
}

export async function mirrorHistoryAction(
  action: "back" | "forward" | "reload"
): Promise<{ ok: boolean; error?: string }> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") return { ok: false, error: "Virtual Browser is not connected." };
  const session = await acquireActiveTabSession();
  if (!session) return { ok: false, error: "No active tab available." };

  try {
    if (action === "reload") {
      await session.send("Page.reload", { ignoreCache: false }, 4_000);
    } else {
      const history = (await session.send("Page.getNavigationHistory", {}, 3_000)) as {
        currentIndex?: number;
        entries?: Array<{ id?: number }>;
      };
      const idx = typeof history.currentIndex === "number" ? history.currentIndex : -1;
      const entries = Array.isArray(history.entries) ? history.entries : [];
      const targetEntry = entries[action === "back" ? idx - 1 : idx + 1];
      if (targetEntry && typeof targetEntry.id === "number") {
        await session.send("Page.navigateToHistoryEntry", { entryId: targetEntry.id }, 4_000);
      }
    }
    invalidateCdpTabsCache(st.port);
    st.lastInputAt = Date.now();
    bumpFrameGeneration();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : `Failed to ${action}.` };
  }
}

function clampCoord(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(10_000, Math.round(val)));
}

function clampDelta(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(-5_000, Math.min(5_000, Math.round(val)));
}

const lastResizedByTab = new Map<string, { w: number; h: number }>();

export function clearResizedViewportCache(): void {
  lastResizedByTab.clear();
}

export async function resizeMirrorViewport(
  width: number,
  height: number
): Promise<{ ok: boolean; width?: number; height?: number; error?: string }> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") return { ok: false, error: "Virtual Browser is not connected." };
  const safeW = Math.max(320, Math.min(2_560, Math.round(width)));
  const safeH = Math.max(240, Math.min(1_600, Math.round(height)));
  const tabKey = st.activeTabId || "__default__";
  const prev = lastResizedByTab.get(tabKey);
  if (prev && Math.abs(prev.w - safeW) <= 2 && Math.abs(prev.h - safeH) <= 2) {
    return { ok: true, width: prev.w, height: prev.h };
  }
  const session = await acquireActiveTabSession();
  if (!session) return { ok: false, error: "No active tab available." };
  try {
    await session.send(
      "Emulation.setDeviceMetricsOverride",
      {
        width: safeW,
        height: safeH,
        deviceScaleFactor: 1,
        mobile: false,
      },
      2_500
    );
    lastResizedByTab.set(tabKey, { w: safeW, h: safeH });
    if (lastResizedByTab.size > 32) {
      const oldest = lastResizedByTab.keys().next().value;
      if (oldest) lastResizedByTab.delete(oldest);
    }
    st.viewportWidth = safeW;
    st.viewportHeight = safeH;
    st.lastInputAt = Date.now();
    return { ok: true, width: safeW, height: safeH };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to resize viewport." };
  }
}

export async function dispatchMirrorInput(event: MirrorInputEvent): Promise<{ ok: boolean; error?: string }> {
  const st = getLiveMirrorInternalState();
  if (st.mode === "disconnected") return { ok: false, error: "Virtual Browser is not connected." };

  try {
    const session = await acquireActiveTabSession();
    if (!session) return { ok: false, error: "No active tab available." };

    if (event.kind === "mousedown" || event.kind === "mouseup") {
      const phase = event.kind === "mousedown" ? "mousePressed" : "mouseReleased";
      await session.dispatchMouseButton(
        phase,
        clampCoord(event.x),
        clampCoord(event.y),
        event.button ?? "left",
        event.clickCount ?? 1,
        event.buttons ?? (event.kind === "mousedown" ? 1 : 0)
      );
    } else if (event.kind === "click" || event.kind === "double_click" || event.kind === "right_click") {
      const button = event.kind === "double_click" ? "double" : event.kind === "right_click" ? "right" : "left";
      await session.dispatchMouseClick(clampCoord(event.x), clampCoord(event.y), button);
    } else if (event.kind === "move") {
      await session.dispatchMouseMove(clampCoord(event.x), clampCoord(event.y), event.buttons ?? 0);
    } else if (event.kind === "wheel") {
      await session.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: clampCoord(event.x),
        y: clampCoord(event.y),
        deltaX: clampDelta(event.deltaX),
        deltaY: clampDelta(event.deltaY),
      });
    } else if (event.kind === "key") {
      const safeKey = event.key.trim().slice(0, 40);
      if (safeKey) await session.dispatchKeyCombo(safeKey);
    } else if (event.kind === "text") {
      const safeText = event.text.slice(0, 2_000);
      if (safeText) await session.send("Input.insertText", { text: safeText });
    }
    st.lastInputAt = Date.now();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to dispatch browser input." };
  }
}
