"use client";

import * as React from "react";
import {
  emitVirtualBrowserBadge,
  type ClientBrowserId,
  type ClientInstalledBrowser,
  type ClientVirtualBrowserSnapshot,
} from "./types";

interface ApiResponse {
  ok: boolean;
  error?: string;
  snapshot?: ClientVirtualBrowserSnapshot;
  installedBrowsers?: ClientInstalledBrowser[];
}

export function useVirtualBrowser(enabled = true) {
  const [snapshot, setSnapshot] = React.useState<ClientVirtualBrowserSnapshot | null>(null);
  const [installedBrowsers, setInstalledBrowsers] = React.useState<ClientInstalledBrowser[]>([]);
  const [loadingBrowsers, setLoadingBrowsers] = React.useState(true);
  const [syncingBrowser, setSyncingBrowser] = React.useState<{
    id: ClientBrowserId | "isolated";
    name: string;
  } | null>(null);
  const [showSyncPicker, setShowSyncPicker] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const frameInFlightRef = React.useRef(false);
  const installedInFlightRef = React.useRef(false);
  const syncInFlightRef = React.useRef(false);
  const epochRef = React.useRef(0);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applySnapshot = React.useCallback((next: ClientVirtualBrowserSnapshot | undefined) => {
    if (!next || !mountedRef.current) return;
    setSnapshot((prev) => {
      const keepFrame =
        !next.frame &&
        next.connected &&
        prev?.connected &&
        prev.activeTabId === next.activeTabId &&
        prev.frame
          ? prev.frame
          : next.frame;
      return keepFrame === next.frame ? next : { ...next, frame: keepFrame };
    });
    emitVirtualBrowserBadge({
      connected: next.connected,
      browserId: next.browserId,
      browserName: next.browserName,
      tabCount: next.tabs.length,
      aiActive: next.aiActivity.active,
    });
  }, []);

  const fetchInstalledBrowsers = React.useCallback(async () => {
    if (!enabled || installedInFlightRef.current) return;
    installedInFlightRef.current = true;
    setLoadingBrowsers(true);
    const reqEpoch = epochRef.current;
    try {
      const res = await fetch("/api/virtual-browser?frame=0&installed=1", { cache: "no-store" });
      if (!res.ok) {
        if (res.status === 403 && mountedRef.current) {
          setError("Virtual Browser is available in Bitter AI desktop mode.");
        }
        return;
      }
      const data = (await res.json()) as ApiResponse;
      if (!mountedRef.current) return;
      if (data.installedBrowsers) setInstalledBrowsers(data.installedBrowsers);
      if (reqEpoch === epochRef.current && data.snapshot) {
        applySnapshot(data.snapshot);
      }
    } catch {
      // Ignore transient errors
    } finally {
      installedInFlightRef.current = false;
      if (mountedRef.current) setLoadingBrowsers(false);
    }
  }, [enabled, applySnapshot]);

  const fetchLiveFrame = React.useCallback(
    async (refresh = false) => {
      if (!enabled || frameInFlightRef.current) return;
      frameInFlightRef.current = true;
      const reqEpoch = epochRef.current;
      try {
        const qs = refresh ? "frame=1&installed=0&refresh=1" : "frame=1&installed=0";
        const res = await fetch(`/api/virtual-browser?${qs}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as ApiResponse;
        if (!mountedRef.current || reqEpoch !== epochRef.current) return;
        applySnapshot(data.snapshot);
      } catch {
        // Ignore transient poll errors
      } finally {
        frameInFlightRef.current = false;
      }
    },
    [enabled, applySnapshot]
  );

  const postAction = React.useCallback(
    async (payload: Record<string, unknown>): Promise<ApiResponse | null> => {
      epochRef.current += 1;
      try {
        const res = await fetch("/api/virtual-browser", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = (await res.json()) as ApiResponse;
        if (!mountedRef.current) return null;
        epochRef.current += 1;
        if (data.snapshot) applySnapshot(data.snapshot);
        if (!data.ok && data.error) setError(data.error);
        else if (data.ok) setError(null);
        return data;
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : "Virtual Browser request failed.");
        }
        return null;
      }
    },
    [applySnapshot]
  );

  React.useEffect(() => {
    if (!enabled) return;
    void fetchInstalledBrowsers();
    void fetchLiveFrame(true);
  }, [enabled, fetchInstalledBrowsers, fetchLiveFrame]);

  const isConnected = Boolean(snapshot?.connected);
  const isAiActive = Boolean(snapshot?.aiActivity.active);

  React.useEffect(() => {
    if (!enabled || !isConnected || showSyncPicker || syncingBrowser) return;

    const intervalMs = isAiActive ? 450 : 1200;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void fetchLiveFrame(false);
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [enabled, isConnected, isAiActive, showSyncPicker, syncingBrowser, fetchLiveFrame]);

  const handleSyncBrowser = React.useCallback(
    async (browser: ClientInstalledBrowser) => {
      if (syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      setError(null);
      setSyncingBrowser({ id: browser.id, name: browser.name });
      try {
        const res = await postAction({ action: "sync", browserId: browser.id });
        if (res?.ok && mountedRef.current) setShowSyncPicker(false);
      } finally {
        syncInFlightRef.current = false;
        if (mountedRef.current) setSyncingBrowser(null);
      }
    },
    [postAction]
  );

  const handleLaunchIsolated = React.useCallback(async () => {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setError(null);
    setSyncingBrowser({ id: "isolated", name: "Bitter Browser" });
    try {
      const res = await postAction({ action: "launch_isolated" });
      if (res?.ok && mountedRef.current) setShowSyncPicker(false);
    } finally {
      syncInFlightRef.current = false;
      if (mountedRef.current) setSyncingBrowser(null);
    }
  }, [postAction]);

  const handleDisconnect = React.useCallback(async () => {
    setError(null);
    await postAction({ action: "disconnect" });
    if (mountedRef.current) {
      setShowSyncPicker(false);
      void fetchInstalledBrowsers();
    }
  }, [postAction, fetchInstalledBrowsers]);

  const handleSwitchBrowser = React.useCallback(() => {
    setError(null);
    setShowSyncPicker(true);
    void fetchInstalledBrowsers();
  }, [fetchInstalledBrowsers]);

  const handleRefreshBrowsers = React.useCallback(() => {
    void fetchInstalledBrowsers();
  }, [fetchInstalledBrowsers]);

  const handleRefreshTabs = React.useCallback(() => {
    void postAction({ action: "refresh_tabs" });
  }, [postAction]);

  const handleSelectTab = React.useCallback(
    (tabId: string) => {
      void postAction({ action: "select_tab", tabId });
    },
    [postAction]
  );

  const handleNewTab = React.useCallback(() => {
    void postAction({ action: "new_tab" });
  }, [postAction]);

  const handleCloseTab = React.useCallback(
    (tabId: string) => {
      void postAction({ action: "close_tab", tabId });
    },
    [postAction]
  );

  const handleNavigate = React.useCallback(
    (url: string) => {
      void postAction({ action: "navigate", url });
    },
    [postAction]
  );

  const handleHistory = React.useCallback(
    (direction: "back" | "forward" | "reload") => {
      void postAction({ action: "history", direction });
    },
    [postAction]
  );

  const handleSetControlMode = React.useCallback(
    (mode: "ai" | "manual") => {
      void postAction({ action: "set_control_mode", mode });
    },
    [postAction]
  );

  const handleStopAi = React.useCallback(() => {
    void postAction({ action: "stop_ai" });
  }, [postAction]);

  const handleSendInput = React.useCallback(
    (
      event:
        | { kind: "click" | "double_click" | "right_click" | "move"; x: number; y: number }
        | { kind: "wheel"; x: number; y: number; deltaX: number; deltaY: number }
        | { kind: "key"; key: string }
        | { kind: "text"; text: string }
    ) => {
      void postAction({ action: "input", event });
    },
    [postAction]
  );

  return {
    snapshot,
    installedBrowsers,
    loadingBrowsers,
    syncingBrowser,
    showSyncPicker,
    setShowSyncPicker,
    error,
    handleSyncBrowser,
    handleLaunchIsolated,
    handleDisconnect,
    handleSwitchBrowser,
    handleRefreshBrowsers,
    handleRefreshTabs,
    handleSelectTab,
    handleNewTab,
    handleCloseTab,
    handleNavigate,
    handleHistory,
    handleSetControlMode,
    handleStopAi,
    handleSendInput,
  };
}
