"use client";

import * as React from "react";
import { invokeTauri, isTauriDesktop, listenTauriEvent } from "@/lib/tauri";
import {
  emitVirtualBrowserBadge,
  type ClientAiActivity,
  type ClientBrowserSkin,
  type ClientInstalledBrowser,
  type ClientLastCookieSync,
  type ClientMirrorInputEvent,
  type ClientV20PromptState,
  type ClientVirtualBrowserSnapshot,
} from "./types";

interface ApiResponse {
  ok: boolean;
  error?: string;
  snapshot?: ClientVirtualBrowserSnapshot;
  installedBrowsers?: ClientInstalledBrowser[];
  cookieSync?: {
    browserId: ClientInstalledBrowser["id"];
    browserName: string;
    importedCount: number;
    method?: "cdp-live" | "offline-dpapi" | "cdp-relaunch";
  };
  needsRelaunch?: boolean;
  relaunchReason?: "v20_encrypted" | "file_locked";
  v20BlockedCount?: number;
}

export interface NativeTabInfo {
  id: string;
  title: string;
  url: string;
  active: boolean;
  loading?: boolean;
}

export interface NativeBrowserSnapshot {
  tabs: NativeTabInfo[];
  activeTabId: string | null;
  visible: boolean;
  cdpPort: number;
}

export interface NativeStageBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const NATIVE_DEFAULT_SKIN: ClientBrowserSkin = {
  id: "isolated",
  name: "Bitter Browser",
  tabStripBg: "#18191d",
  toolbarBg: "#202126",
  activeTabBg: "#282a30",
  urlBarBg: "#141519",
  borderColor: "rgba(255,255,255,0.08)",
  accentColor: "#3b82f6",
};

const IDLE_AI_ACTIVITY: ClientAiActivity = {
  active: false,
  status: "Idle",
  x: 0,
  y: 0,
  viewportWidth: 1280,
  viewportHeight: 800,
  updatedAt: 0,
};

export function useVirtualBrowser(enabled = true) {
  // Synchronous check is safe because VirtualBrowserPanel is loaded with { ssr: false }.
  // Checking synchronously prevents starting a competing headless Chrome on port 9229 in Tauri desktop!
  const isNativeMode = enabled && isTauriDesktop();

  const [snapshot, setSnapshot] = React.useState<ClientVirtualBrowserSnapshot | null>(null);
  const [nativeState, setNativeState] = React.useState<NativeBrowserSnapshot | null>(null);
  const [nativeReady, setNativeReady] = React.useState(false);
  const [installedBrowsers, setInstalledBrowsers] = React.useState<ClientInstalledBrowser[]>([]);
  const [loadingBrowsers, setLoadingBrowsers] = React.useState(false);
  const [starting, setStarting] = React.useState(!isNativeMode);
  const [syncingCookiesBrowser, setSyncingCookiesBrowser] =
    React.useState<ClientInstalledBrowser | null>(null);
  const [v20Prompt, setV20Prompt] = React.useState<ClientV20PromptState | null>(null);
  const [cookieSyncNotice, setCookieSyncNotice] = React.useState<ClientLastCookieSync | null>(null);
  const [streamNonce, setStreamNonce] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [syncError, setSyncError] = React.useState<string | null>(null);

  const metaInFlightRef = React.useRef(false);
  const installedInFlightRef = React.useRef(false);
  const startInFlightRef = React.useRef(false);
  const syncInFlightRef = React.useRef(false);
  const noticeTimerRef = React.useRef<number | null>(null);
  const epochRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const lastOverlayKeyRef = React.useRef<string>("");

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const applyNativeState = React.useCallback((next: NativeBrowserSnapshot | null | undefined) => {
    if (!next || !mountedRef.current) return;
    setNativeState(next);
    if (next.tabs.length > 0) {
      setNativeReady(true);
      setError(null);
    }
  }, []);

  const applySnapshot = React.useCallback(
    (next: ClientVirtualBrowserSnapshot | undefined) => {
      if (!next || !mountedRef.current) return;
      setSnapshot(next);
      if (!isNativeMode) {
        emitVirtualBrowserBadge({
          connected: next.connected,
          browserId: next.browserId,
          browserName: next.browserName,
          tabCount: next.tabs.length,
          aiActive: next.aiActivity.active,
        });
      }
    },
    [isNativeMode]
  );

  // Unified snapshot merging Native WebView2 tab state + backend AI/cookie metadata
  const effectiveSnapshot = React.useMemo<ClientVirtualBrowserSnapshot | null>(() => {
    if (!isNativeMode) return snapshot;
    const tabs = nativeState?.tabs ?? [];
    return {
      mode: "isolated",
      connected: true,
      port: nativeState?.cdpPort ?? 9229,
      browserId: "isolated",
      browserName: "Bitter Browser",
      skin: NATIVE_DEFAULT_SKIN,
      tabs,
      activeTabId: nativeState?.activeTabId ?? tabs.find((t) => t.active)?.id ?? tabs[0]?.id ?? null,
      viewportWidth: snapshot?.viewportWidth ?? 1280,
      viewportHeight: snapshot?.viewportHeight ?? 800,
      controlMode: snapshot?.controlMode ?? "ai",
      aiActivity: snapshot?.aiActivity ?? IDLE_AI_ACTIVITY,
      frame: null,
      bloodAvailable: snapshot?.bloodAvailable ?? false,
      lastCookieSync: snapshot?.lastCookieSync ?? null,
    };
  }, [isNativeMode, nativeState, snapshot]);

  // Keep titlebar badge synced in Native Mode
  React.useEffect(() => {
    if (!isNativeMode || !effectiveSnapshot) return;
    emitVirtualBrowserBadge({
      connected: effectiveSnapshot.tabs.length > 0 || nativeReady,
      browserId: "isolated",
      browserName: "Bitter Browser",
      tabCount: effectiveSnapshot.tabs.length,
      aiActive: effectiveSnapshot.aiActivity.active,
    });
  }, [isNativeMode, effectiveSnapshot, nativeReady]);

  // Push autonomous AI overlay (120 FPS Shadow DOM halo + black cursor) into the active Native WebView2
  React.useEffect(() => {
    if (!isNativeMode || !nativeReady) return;
    const ai = effectiveSnapshot?.aiActivity ?? IDLE_AI_ACTIVITY;
    const isManual = effectiveSnapshot?.controlMode === "manual";
    const active = !isManual && ai.active;
    const activeTabId = effectiveSnapshot?.activeTabId ?? "";
    const key = active
      ? `1:${activeTabId}:${ai.status}:${Math.round(ai.x)}:${Math.round(ai.y)}:${ai.targetLabel ?? ""}`
      : `0:${activeTabId}`;
    if (key === lastOverlayKeyRef.current) return;
    lastOverlayKeyRef.current = key;
    void invokeTauri("vb_set_ai_overlay", {
      active,
      status: ai.status || "Controlling",
      x: ai.x || 320,
      y: ai.y || 220,
      targetLabel: ai.targetLabel ?? null,
    }).catch(() => {});
  }, [
    isNativeMode,
    nativeReady,
    effectiveSnapshot?.activeTabId,
    effectiveSnapshot?.controlMode,
    effectiveSnapshot?.aiActivity,
  ]);

  const fetchInstalledBrowsers = React.useCallback(
    async (forceRefresh = false) => {
      if (!enabled || installedInFlightRef.current) return;
      installedInFlightRef.current = true;
      setLoadingBrowsers(true);
      try {
        const qs = forceRefresh ? "frame=0&installed=1&refresh=1" : "frame=0&installed=1";
        const res = await fetch(`/api/virtual-browser?${qs}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as ApiResponse;
        if (!mountedRef.current) return;
        if (data.installedBrowsers) setInstalledBrowsers(data.installedBrowsers);
      } catch {
        // Non-fatal
      } finally {
        installedInFlightRef.current = false;
        if (mountedRef.current) setLoadingBrowsers(false);
      }
    },
    [enabled]
  );

  const fetchMetadata = React.useCallback(
    async (refresh = false) => {
      if (!enabled || metaInFlightRef.current) return;
      metaInFlightRef.current = true;
      const reqEpoch = epochRef.current;
      try {
        const qs = refresh ? "frame=0&installed=0&refresh=1" : "frame=0&installed=0";
        const res = await fetch(`/api/virtual-browser?${qs}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as ApiResponse;
        if (!mountedRef.current || reqEpoch !== epochRef.current) return;
        applySnapshot(data.snapshot);
      } catch {
        // Ignore transient poll errors
      } finally {
        metaInFlightRef.current = false;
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

  const startBuiltInBrowser = React.useCallback(async () => {
    if (!enabled || isNativeMode || startInFlightRef.current) return;
    startInFlightRef.current = true;
    setStarting(true);
    setError(null);
    try {
      const res = await postAction({ action: "start" });
      if (!mountedRef.current) return;
      if (res?.ok) {
        setStreamNonce((n) => n + 1);
      } else if (res?.error) {
        setError(res.error);
      }
    } finally {
      startInFlightRef.current = false;
      if (mountedRef.current) setStarting(false);
    }
  }, [enabled, isNativeMode, postAction]);

  // Native WebView2 lifecycle: subscribe to Tauri state events & restore existing tabs immediately
  React.useEffect(() => {
    if (!isNativeMode) return;
    let active = true;
    let unlisten: (() => void) | null = null;

    void invokeTauri<NativeBrowserSnapshot>("vb_get_state")
      .then((st) => {
        if (active && st) applyNativeState(st);
      })
      .catch(() => {});

    void listenTauriEvent<NativeBrowserSnapshot>("bitter://vb-state", (payload) => {
      if (active) applyNativeState(payload);
    }).then((fn) => {
      if (!active) {
        fn?.();
      } else {
        unlisten = fn;
      }
    });

    void fetchInstalledBrowsers(false);
    void fetchMetadata(false);

    // 0ms real-time AI cursor & blue-halo SSE push (eliminates 1.8s polling latency!)
    const onRealtimeAiActivity = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          activity?: ClientAiActivity;
          controlMode?: "ai" | "manual";
        }>
      ).detail;
      if (!active || !detail) return;
      setSnapshot((prev) => {
        const base: ClientVirtualBrowserSnapshot = prev ?? {
          mode: "isolated",
          connected: true,
          port: 9229,
          browserId: "isolated",
          browserName: "Bitter Browser",
          skin: NATIVE_DEFAULT_SKIN,
          tabs: [],
          activeTabId: null,
          viewportWidth: 1280,
          viewportHeight: 800,
          controlMode: "ai",
          aiActivity: IDLE_AI_ACTIVITY,
          frame: null,
          bloodAvailable: false,
          lastCookieSync: null,
        };
        return {
          ...base,
          ...(detail.controlMode ? { controlMode: detail.controlMode } : {}),
          ...(detail.activity ? { aiActivity: detail.activity } : {}),
        };
      });
    };

    // Instant AI-driven navigation / new-tab commands from SSE `virtual_browser_open`
    const onVbCommand = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ url?: string; openNewTab?: boolean; at?: number }>
      ).detail;
      const url = typeof detail?.url === "string" ? detail.url.trim() : "";
      if (!active || !url) return;
      (window as unknown as Record<string, unknown>).__bitterPendingVbCommand = null;
      const cmd = detail.openNewTab ? "vb_create_tab" : "vb_navigate";
      void invokeTauri<NativeBrowserSnapshot>(cmd, { url })
        .then((st) => {
          if (active && st) applyNativeState(st);
        })
        .catch(() => {});
    };

    window.addEventListener("bitter:vb-ai-activity", onRealtimeAiActivity);
    window.addEventListener("bitter:vb-command", onVbCommand);

    return () => {
      active = false;
      unlisten?.();
      window.removeEventListener("bitter:vb-ai-activity", onRealtimeAiActivity);
      window.removeEventListener("bitter:vb-command", onVbCommand);
    };
  }, [isNativeMode, applyNativeState, fetchInstalledBrowsers, fetchMetadata]);

  // Non-Tauri fallback startup
  React.useEffect(() => {
    if (!enabled || isNativeMode) return;
    void startBuiltInBrowser();
    void fetchInstalledBrowsers(false);
  }, [enabled, isNativeMode, startBuiltInBrowser, fetchInstalledBrowsers]);

  // Lightweight metadata polling (~300B JSON, zero screenshots!).
  // In Native Mode, this syncs AI cursor status & cookie sync status; tabs come natively from Tauri.
  const isConnected = Boolean(effectiveSnapshot?.connected);
  const isAiActive = Boolean(effectiveSnapshot?.aiActivity.active);

  React.useEffect(() => {
    if (!enabled || !isConnected || (!isNativeMode && starting)) return;

    const intervalMs = isAiActive ? 350 : 1800;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void fetchMetadata(false);
      if (isNativeMode) {
        void invokeTauri<NativeBrowserSnapshot>("vb_get_state")
          .then((st) => {
            if (st) applyNativeState(st);
          })
          .catch(() => {});
      }
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [enabled, isConnected, isAiActive, isNativeMode, starting, fetchMetadata, applyNativeState]);

  const ensureNativeTab = React.useCallback(
    async (bounds: NativeStageBounds, visible: boolean): Promise<boolean> => {
      if (!isNativeMode) return false;
      try {
        const pending = (
          window as unknown as {
            __bitterPendingVbCommand?: { url?: string; openNewTab?: boolean; at?: number } | null;
          }
        ).__bitterPendingVbCommand;
        const freshPending =
          pending && typeof pending.url === "string" && Date.now() - (pending.at ?? 0) < 10_000
            ? pending
            : null;
        if (freshPending) {
          (window as unknown as Record<string, unknown>).__bitterPendingVbCommand = null;
        }
        const next = await invokeTauri<NativeBrowserSnapshot>("vb_ensure_tab", {
          url: freshPending?.url || "https://www.google.com",
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          visible,
        });
        if (next) {
          applyNativeState(next);
          if (freshPending?.url && next.tabs.length > 0) {
            const active = next.tabs.find((t) => t.active);
            const targetHost = (() => {
              try {
                return new URL(freshPending.url).hostname;
              } catch {
                return "";
              }
            })();
            if (freshPending.openNewTab) {
              void invokeTauri<NativeBrowserSnapshot>("vb_create_tab", { url: freshPending.url })
                .then((st) => st && applyNativeState(st))
                .catch(() => {});
            } else if (targetHost && active && !active.url.includes(targetHost)) {
              void invokeTauri<NativeBrowserSnapshot>("vb_navigate", { url: freshPending.url })
                .then((st) => st && applyNativeState(st))
                .catch(() => {});
            }
          }
          return true;
        }
        return false;
      } catch (err) {
        if (mountedRef.current) {
          setError(err instanceof Error ? err.message : "Failed to start native browser.");
        }
        return false;
      }
    },
    [isNativeMode, applyNativeState]
  );

  const setNativeBounds = React.useCallback(
    (bounds: NativeStageBounds) => {
      if (!isNativeMode) return;
      void invokeTauri("vb_set_bounds", {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      }).catch(() => {});
    },
    [isNativeMode]
  );

  const setNativeVisible = React.useCallback(
    (visible: boolean) => {
      if (!isNativeMode) return;
      void invokeTauri("vb_set_visible", { visible }).catch(() => {});
    },
    [isNativeMode]
  );

  const handleSyncCookies = React.useCallback(
    async (browser: ClientInstalledBrowser, allowRelaunch: boolean) => {
      if (syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      setSyncError(null);
      setSyncingCookiesBrowser(browser);
      try {
        const res = await postAction({
          action: "sync_cookies",
          browserId: browser.id,
          allowRelaunch,
        });
        if (!mountedRef.current) return;
        if (res?.ok && res.cookieSync) {
          setV20Prompt(null);
          if (isNativeMode) {
            void invokeTauri("vb_history", { direction: "reload" }).catch(() => {});
          } else {
            setStreamNonce((n) => n + 1);
          }
          const notice: ClientLastCookieSync = {
            browserId: res.cookieSync.browserId,
            browserName: res.cookieSync.browserName,
            count: res.cookieSync.importedCount,
            syncedAt: Date.now(),
            method: res.cookieSync.method ?? "offline-dpapi",
          };
          setCookieSyncNotice(notice);
          if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
          noticeTimerRef.current = window.setTimeout(() => {
            if (mountedRef.current) setCookieSyncNotice(null);
          }, 4_200);
        } else if (res?.needsRelaunch) {
          setV20Prompt({
            browser,
            reason: res.relaunchReason,
            v20BlockedCount: res.v20BlockedCount,
            error: res.error,
          });
        } else {
          setSyncError(res?.error || `Failed to sync cookies from ${browser.name}.`);
        }
      } finally {
        syncInFlightRef.current = false;
        if (mountedRef.current) setSyncingCookiesBrowser(null);
      }
    },
    [isNativeMode, postAction]
  );

  const handleClearCookies = React.useCallback(async () => {
    setSyncError(null);
    setV20Prompt(null);
    const res = await postAction({ action: "clear_cookies" });
    if (res?.ok && mountedRef.current) {
      setCookieSyncNotice(null);
      if (isNativeMode) {
        void invokeTauri("vb_history", { direction: "reload" }).catch(() => {});
      } else {
        setStreamNonce((n) => n + 1);
      }
    }
  }, [isNativeMode, postAction]);

  const handleRestartBrowser = React.useCallback(async () => {
    setSyncError(null);
    setV20Prompt(null);
    if (isNativeMode) {
      const next = await invokeTauri<NativeBrowserSnapshot>("vb_reset_all").catch(() => null);
      if (next) applyNativeState(next);
      return;
    }
    await postAction({ action: "disconnect" });
    await startBuiltInBrowser();
  }, [isNativeMode, applyNativeState, postAction, startBuiltInBrowser]);

  const handleRefreshBrowsers = React.useCallback(() => {
    void fetchInstalledBrowsers(true);
  }, [fetchInstalledBrowsers]);

  const handleSelectTab = React.useCallback(
    (tabId: string) => {
      if (isNativeMode) {
        void invokeTauri<NativeBrowserSnapshot>("vb_select_tab", { tabId })
          .then((st) => {
            if (!st) return;
            applyNativeState(st);
            const active = st.tabs.find((t) => t.active);
            if (active?.url) {
              void fetch("/api/virtual-browser", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "sync_active_url", url: active.url }),
              }).catch(() => {});
            }
          })
          .catch(() => {});
        return;
      }
      void postAction({ action: "select_tab", tabId });
    },
    [isNativeMode, applyNativeState, postAction]
  );

  const handleNewTab = React.useCallback(() => {
    if (isNativeMode) {
      void invokeTauri<NativeBrowserSnapshot>("vb_create_tab", {
        url: "https://www.google.com",
      })
        .then((st) => {
          if (st) applyNativeState(st);
        })
        .catch(() => {});
      return;
    }
    void postAction({ action: "new_tab", url: "https://www.google.com" });
  }, [isNativeMode, applyNativeState, postAction]);

  const handleCloseTab = React.useCallback(
    (tabId: string) => {
      if (isNativeMode) {
        void invokeTauri<NativeBrowserSnapshot>("vb_close_tab", { tabId })
          .then((st) => {
            if (st) applyNativeState(st);
          })
          .catch(() => {});
        return;
      }
      void postAction({ action: "close_tab", tabId });
    },
    [isNativeMode, applyNativeState, postAction]
  );

  const handleNavigate = React.useCallback(
    (url: string) => {
      if (isNativeMode) {
        void invokeTauri<NativeBrowserSnapshot>("vb_navigate", { url })
          .then((st) => {
            if (st) applyNativeState(st);
          })
          .catch((err) => {
            if (mountedRef.current) {
              setError(err instanceof Error ? err.message : "Navigation failed.");
            }
          });
        return;
      }
      void postAction({ action: "navigate", url });
    },
    [isNativeMode, applyNativeState, postAction]
  );

  const handleSignInDirectly = React.useCallback(() => {
    handleNavigate("https://accounts.google.com");
  }, [handleNavigate]);

  const handleHistory = React.useCallback(
    (direction: "back" | "forward" | "reload" | "stop") => {
      if (isNativeMode) {
        void invokeTauri("vb_history", { direction }).catch(() => {});
        return;
      }
      if (direction === "stop") return;
      void postAction({ action: "history", direction });
    },
    [isNativeMode, postAction]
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

  const handleResizeViewport = React.useCallback(
    (width: number, height: number) => {
      if (isNativeMode || width < 280 || height < 200) return;
      void fetch("/api/virtual-browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "resize",
          width: Math.round(width),
          height: Math.round(height),
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { ok?: boolean; width?: number; height?: number } | null) => {
          if (!mountedRef.current || !data?.ok || !data.width || !data.height) return;
          setSnapshot((prev) =>
            prev && (prev.viewportWidth !== data.width || prev.viewportHeight !== data.height)
              ? { ...prev, viewportWidth: data.width!, viewportHeight: data.height! }
              : prev
          );
        })
        .catch(() => {});
    },
    [isNativeMode]
  );

  const handleSendInput = React.useCallback(
    (event: ClientMirrorInputEvent) => {
      if (isNativeMode) return;
      void fetch("/api/virtual-browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "input", event }),
      }).catch(() => {});
    },
    [isNativeMode]
  );

  const handleReconnectStream = React.useCallback(() => {
    setStreamNonce((n) => n + 1);
  }, []);

  const streamUrl =
    !isNativeMode && isConnected && effectiveSnapshot?.activeTabId && !starting
      ? `/api/virtual-browser/stream?tabId=${encodeURIComponent(effectiveSnapshot.activeTabId)}&n=${streamNonce}`
      : null;

  return {
    isNativeMode,
    nativeReady,
    snapshot: effectiveSnapshot,
    installedBrowsers,
    loadingBrowsers,
    starting: isNativeMode ? false : starting,
    syncingCookiesBrowser,
    v20Prompt,
    cookieSyncNotice,
    streamUrl,
    error,
    syncError,
    ensureNativeTab,
    setNativeBounds,
    setNativeVisible,
    startBuiltInBrowser,
    handleSyncCookies,
    handleDismissV20: () => setV20Prompt(null),
    handleSignInDirectly,
    handleClearCookies,
    handleRestartBrowser,
    handleRefreshBrowsers,
    handleSelectTab,
    handleNewTab,
    handleCloseTab,
    handleNavigate,
    handleHistory,
    handleSetControlMode,
    handleStopAi,
    handleResizeViewport,
    handleSendInput,
    handleReconnectStream,
  };
}
