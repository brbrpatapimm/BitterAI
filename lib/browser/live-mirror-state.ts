import "server-only";

import type { ChildProcess } from "node:child_process";
import type { BrowserId, BrowserSkin } from "./browser-catalog";
import { DEFAULT_CDP_PORT } from "./types";

export type AiCursorStatus =
  | "Idle"
  | "Thinking"
  | "Analyzing"
  | "Controlling"
  | "Clicking"
  | "Typing"
  | "Scrolling"
  | "Verified";

export type VirtualBrowserMode = "disconnected" | "synced" | "isolated";
export type VirtualBrowserControlMode = "ai" | "manual";

export interface AiBrowserActivity {
  active: boolean;
  status: AiCursorStatus;
  x: number;
  y: number;
  viewportWidth: number;
  viewportHeight: number;
  targetLabel?: string;
  updatedAt: number;
}

export interface MirrorFrameSnapshot {
  tabId: string;
  dataUrl: string;
  viewportWidth: number;
  viewportHeight: number;
  capturedAt: number;
}

export interface VirtualBrowserTabItem {
  id: string;
  title: string;
  url: string;
  active: boolean;
}

export interface LastCookieSyncInfo {
  browserId: BrowserId;
  browserName: string;
  count: number;
  syncedAt: number;
  method: "cdp-live" | "offline-dpapi" | "cdp-relaunch";
}

export interface VirtualBrowserSnapshot {
  mode: VirtualBrowserMode;
  connected: boolean;
  port: number;
  browserId: BrowserId | "isolated" | null;
  browserName: string;
  skin: BrowserSkin;
  tabs: VirtualBrowserTabItem[];
  activeTabId: string | null;
  viewportWidth: number;
  viewportHeight: number;
  controlMode: VirtualBrowserControlMode;
  aiActivity: AiBrowserActivity;
  frame: MirrorFrameSnapshot | null;
  bloodAvailable: boolean;
  lastCookieSync: LastCookieSyncInfo | null;
}

export interface InflightMirrorFrame {
  tabId: string;
  generation: number;
  promise: Promise<MirrorFrameSnapshot | null>;
}

export interface LiveMirrorInternalState {
  mode: VirtualBrowserMode;
  explicitlyDisconnected: boolean;
  port: number;
  browserId: BrowserId | "isolated" | null;
  browserName: string;
  activeTabId: string | null;
  activeTabWsUrl: string | null;
  viewportWidth: number;
  viewportHeight: number;
  lastInputAt: number;
  controlMode: VirtualBrowserControlMode;
  aiActivity: AiBrowserActivity;
  isolatedChild: ChildProcess | null;
  isolatedExitHandler: (() => void) | null;
  connectionOpPromise: Promise<unknown> | null;
  frameGeneration: number;
  inflightFrame: InflightMirrorFrame | null;
  lastFrame: MirrorFrameSnapshot | null;
  lastCookieSync: LastCookieSyncInfo | null;
}

const GLOBAL_MIRROR_KEY = "__bitterLiveMirrorState__";
const GLOBAL_ACTIVITY_LISTENERS_KEY = "__bitterLiveMirrorActivityListeners__";
const AI_ACTIVITY_STALE_MS = 12_000;

export type AiBrowserActivityListener = (
  activity: AiBrowserActivity,
  controlMode: VirtualBrowserControlMode
) => void;

function getActivityListeners(): Set<AiBrowserActivityListener> {
  const g = globalThis as unknown as Record<
    string,
    Set<AiBrowserActivityListener> | undefined
  >;
  if (!g[GLOBAL_ACTIVITY_LISTENERS_KEY]) {
    g[GLOBAL_ACTIVITY_LISTENERS_KEY] = new Set();
  }
  return g[GLOBAL_ACTIVITY_LISTENERS_KEY]!;
}

export function subscribeAiBrowserActivity(
  listener: AiBrowserActivityListener
): () => void {
  const listeners = getActivityListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyAiBrowserActivity(st: LiveMirrorInternalState): void {
  const listeners = getActivityListeners();
  if (listeners.size === 0) return;
  const snap = { ...st.aiActivity };
  for (const fn of listeners) {
    try {
      fn(snap, st.controlMode);
    } catch {
      // Ignore individual subscriber errors
    }
  }
}

function createInitialAiActivity(): AiBrowserActivity {
  return {
    active: false,
    status: "Idle",
    x: 640,
    y: 360,
    viewportWidth: 1280,
    viewportHeight: 800,
    updatedAt: 0,
  };
}

function createInitialState(): LiveMirrorInternalState {
  return {
    mode: "disconnected",
    explicitlyDisconnected: false,
    port: DEFAULT_CDP_PORT,
    browserId: null,
    browserName: "",
    activeTabId: null,
    activeTabWsUrl: null,
    viewportWidth: 1280,
    viewportHeight: 800,
    lastInputAt: 0,
    controlMode: "ai",
    aiActivity: createInitialAiActivity(),
    isolatedChild: null,
    isolatedExitHandler: null,
    connectionOpPromise: null,
    frameGeneration: 0,
    inflightFrame: null,
    lastFrame: null,
    lastCookieSync: null,
  };
}

export function getLiveMirrorInternalState(): LiveMirrorInternalState {
  const g = globalThis as unknown as Record<string, LiveMirrorInternalState | undefined>;
  if (!g[GLOBAL_MIRROR_KEY]) {
    g[GLOBAL_MIRROR_KEY] = createInitialState();
  }
  return g[GLOBAL_MIRROR_KEY]!;
}

export function resetLiveMirrorStateForTests(): void {
  const g = globalThis as unknown as Record<string, LiveMirrorInternalState | undefined>;
  const existing = g[GLOBAL_MIRROR_KEY];
  if (existing?.isolatedExitHandler) {
    process.off("exit", existing.isolatedExitHandler);
  }
  g[GLOBAL_MIRROR_KEY] = createInitialState();
}

export function bumpFrameGeneration(): number {
  const st = getLiveMirrorInternalState();
  st.frameGeneration += 1;
  st.lastFrame = null;
  st.inflightFrame = null;
  return st.frameGeneration;
}

export function updateMirrorViewport(width?: number, height?: number): void {
  if (typeof width !== "number" || typeof height !== "number") return;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 100 || height < 100) return;
  const st = getLiveMirrorInternalState();
  st.viewportWidth = Math.round(width);
  st.viewportHeight = Math.round(height);
}

export function recordLastCookieSync(info: LastCookieSyncInfo): void {
  const st = getLiveMirrorInternalState();
  st.lastCookieSync = info;
}

export function clearLastCookieSync(): void {
  const st = getLiveMirrorInternalState();
  st.lastCookieSync = null;
}

export function getActiveBrowserCdpPort(): number {
  const st = getLiveMirrorInternalState();
  return st.mode !== "disconnected" ? st.port : DEFAULT_CDP_PORT;
}

export function isManualControlPaused(): boolean {
  const st = getLiveMirrorInternalState();
  return st.mode !== "disconnected" && st.controlMode === "manual";
}

export function getEffectiveAiActivity(): AiBrowserActivity {
  const st = getLiveMirrorInternalState();
  const a = st.aiActivity;
  if (!a.active) return a;
  if (Date.now() - a.updatedAt > AI_ACTIVITY_STALE_MS) {
    st.aiActivity = { ...a, active: false, status: "Idle" };
  }
  return st.aiActivity;
}

export function reportAiBrowserActivity(update: {
  active?: boolean;
  status: AiCursorStatus;
  x?: number;
  y?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  targetLabel?: string;
}): void {
  if (isManualControlPaused()) return;
  const st = getLiveMirrorInternalState();
  const prev = st.aiActivity;
  const vw =
    typeof update.viewportWidth === "number" && Number.isFinite(update.viewportWidth) && update.viewportWidth > 0
      ? Math.round(update.viewportWidth)
      : prev.viewportWidth;
  const vh =
    typeof update.viewportHeight === "number" && Number.isFinite(update.viewportHeight) && update.viewportHeight > 0
      ? Math.round(update.viewportHeight)
      : prev.viewportHeight;
  const nextX =
    typeof update.x === "number" && Number.isFinite(update.x)
      ? Math.max(0, Math.min(vw, Math.round(update.x)))
      : prev.x;
  const nextY =
    typeof update.y === "number" && Number.isFinite(update.y)
      ? Math.max(0, Math.min(vh, Math.round(update.y)))
      : prev.y;

  st.aiActivity = {
    active: update.active ?? update.status !== "Idle",
    status: update.status,
    x: nextX,
    y: nextY,
    viewportWidth: vw,
    viewportHeight: vh,
    targetLabel: update.targetLabel,
    updatedAt: Date.now(),
  };
  notifyAiBrowserActivity(st);
}

export function setMirrorControlMode(mode: VirtualBrowserControlMode): VirtualBrowserControlMode {
  const st = getLiveMirrorInternalState();
  st.controlMode = mode;
  if (mode === "manual") {
    st.aiActivity = { ...st.aiActivity, active: false, status: "Idle", updatedAt: Date.now() };
  }
  notifyAiBrowserActivity(st);
  return st.controlMode;
}

export function stopAiBrowserControl(): void {
  const st = getLiveMirrorInternalState();
  st.controlMode = "manual";
  st.aiActivity = {
    ...st.aiActivity,
    active: false,
    status: "Idle",
    updatedAt: Date.now(),
  };
  notifyAiBrowserActivity(st);
}
