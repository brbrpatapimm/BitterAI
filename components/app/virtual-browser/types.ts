"use client";

import * as React from "react";

export type ClientBrowserId =
  | "brave"
  | "chrome"
  | "edge"
  | "opera"
  | "opera-gx"
  | "vivaldi"
  | "arc"
  | "chromium";

export type ClientAiCursorStatus =
  | "Idle"
  | "Thinking"
  | "Analyzing"
  | "Controlling"
  | "Clicking"
  | "Typing"
  | "Scrolling"
  | "Verified";

export interface ClientBrowserSkin {
  id: ClientBrowserId | "isolated";
  name: string;
  tabStripBg: string;
  toolbarBg: string;
  activeTabBg: string;
  urlBarBg: string;
  borderColor: string;
  accentColor: string;
}

export interface ClientInstalledBrowser {
  id: ClientBrowserId;
  name: string;
  running: boolean;
  status: "online" | "installed";
}

export interface ClientMirrorTab {
  id: string;
  title: string;
  url: string;
  active: boolean;
  loading?: boolean;
}

export interface ClientAiActivity {
  active: boolean;
  status: ClientAiCursorStatus;
  x: number;
  y: number;
  viewportWidth: number;
  viewportHeight: number;
  targetLabel?: string;
  updatedAt: number;
}

export interface ClientMirrorFrame {
  tabId: string;
  dataUrl: string;
  viewportWidth: number;
  viewportHeight: number;
  capturedAt: number;
}

export interface ClientLastCookieSync {
  browserId: ClientBrowserId;
  browserName: string;
  count: number;
  syncedAt: number;
  method: "cdp-live" | "offline-dpapi" | "cdp-relaunch";
}

export interface ClientV20PromptState {
  browser: ClientInstalledBrowser;
  reason?: "v20_encrypted" | "file_locked";
  v20BlockedCount?: number;
  error?: string;
}

export interface ClientVirtualBrowserSnapshot {
  mode: "disconnected" | "synced" | "isolated";
  connected: boolean;
  port: number;
  browserId: ClientBrowserId | "isolated" | null;
  browserName: string;
  skin: ClientBrowserSkin;
  tabs: ClientMirrorTab[];
  activeTabId: string | null;
  viewportWidth: number;
  viewportHeight: number;
  controlMode: "ai" | "manual";
  aiActivity: ClientAiActivity;
  frame: ClientMirrorFrame | null;
  bloodAvailable: boolean;
  lastCookieSync: ClientLastCookieSync | null;
}

export type ClientMirrorInputEvent =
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

export interface VirtualBrowserBadgeState {
  connected: boolean;
  browserId: ClientBrowserId | "isolated" | null;
  browserName: string;
  tabCount: number;
  aiActive: boolean;
}

const STATUS_EVENT_NAME = "bitter:virtual-browser-status";

let lastBadgeState: VirtualBrowserBadgeState = {
  connected: false,
  browserId: null,
  browserName: "",
  tabCount: 0,
  aiActive: false,
};

export function emitVirtualBrowserBadge(next: VirtualBrowserBadgeState): void {
  if (
    lastBadgeState.connected === next.connected &&
    lastBadgeState.browserId === next.browserId &&
    lastBadgeState.browserName === next.browserName &&
    lastBadgeState.tabCount === next.tabCount &&
    lastBadgeState.aiActive === next.aiActive
  ) {
    return;
  }
  lastBadgeState = next;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent<VirtualBrowserBadgeState>(STATUS_EVENT_NAME, { detail: next }));
  }
}

export function useVirtualBrowserBadge(enabled = true): VirtualBrowserBadgeState {
  const [badge, setBadge] = React.useState<VirtualBrowserBadgeState>(lastBadgeState);

  React.useEffect(() => {
    const onStatus = (ev: Event) => {
      const detail = (ev as CustomEvent<VirtualBrowserBadgeState>).detail;
      if (detail) setBadge(detail);
    };
    window.addEventListener(STATUS_EVENT_NAME, onStatus);
    return () => window.removeEventListener(STATUS_EVENT_NAME, onStatus);
  }, []);

  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void fetch("/api/virtual-browser?frame=0&installed=0", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { ok?: boolean; snapshot?: ClientVirtualBrowserSnapshot } | null) => {
        if (cancelled || !data?.ok || !data.snapshot) return;
        const s = data.snapshot;
        emitVirtualBrowserBadge({
          connected: s.connected,
          browserId: s.browserId,
          browserName: s.browserName,
          tabCount: s.tabs.length,
          aiActive: s.aiActivity.active,
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return badge;
}
