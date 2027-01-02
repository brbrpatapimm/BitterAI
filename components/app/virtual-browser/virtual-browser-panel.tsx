"use client";

import * as React from "react";
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Hand,
  Loader2,
  Lock,
  Play,
  Plus,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import { invokeTauri } from "@/lib/tauri";
import { cn } from "@/lib/utils";
import { VirtualBrowserAiOverlay } from "./ai-overlay";
import { BrowserBrandLogo } from "./browser-logos";
import { VirtualBrowserSyncButton, VirtualBrowserSyncTray } from "./sync-popover";
import { useVirtualBrowser } from "./use-virtual-browser";

interface VirtualBrowserPanelProps {
  isDesktop?: boolean;
  obstructed?: boolean;
}

function getFaviconUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || host === "localhost" || host === "127.0.0.1" || host.endsWith(".local")) {
      return null;
    }
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=32`;
  } catch {
    return null;
  }
}

function TabFavicon({ url, loading }: { url: string; loading?: boolean }) {
  const [failed, setFailed] = React.useState(false);
  const src = React.useMemo(() => getFaviconUrl(url), [url]);

  React.useEffect(() => {
    setFailed(false);
  }, [src]);

  if (loading) {
    return <Loader2 className="size-3 shrink-0 animate-spin text-white/70" />;
  }
  if (!src || failed) {
    return <Globe className="size-3 shrink-0 opacity-60" strokeWidth={1.6} />;
  }
  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src={src}
      alt=""
      width={12}
      height={12}
      onError={() => setFailed(true)}
      className="size-3 shrink-0 rounded-[2px] object-contain"
    />
  );
}

interface RenderedBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

function computeContainedBox(
  containerW: number,
  containerH: number,
  contentW: number,
  contentH: number
): RenderedBox {
  if (containerW <= 0 || containerH <= 0 || contentW <= 0 || contentH <= 0) {
    return { left: 0, top: 0, width: Math.max(0, containerW), height: Math.max(0, containerH) };
  }
  const scale = Math.min(containerW / contentW, containerH / contentH);
  const width = contentW * scale;
  const height = contentH * scale;
  return {
    left: (containerW - width) / 2,
    top: (containerH - height) / 2,
    width,
    height,
  };
}

function mapPointerToViewport(
  ev: React.MouseEvent<HTMLImageElement>,
  viewportWidth: number,
  viewportHeight: number
): { x: number; y: number } | null {
  const rect = ev.currentTarget.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const box = computeContainedBox(rect.width, rect.height, viewportWidth, viewportHeight);
  if (box.width <= 0 || box.height <= 0) return null;
  const localX = ev.clientX - rect.left - box.left;
  const localY = ev.clientY - rect.top - box.top;
  if (localX < 0 || localX > box.width || localY < 0 || localY > box.height) return null;
  return {
    x: Math.round((localX / box.width) * viewportWidth),
    y: Math.round((localY / box.height) * viewportHeight),
  };
}

function mapMouseButton(button: number): "left" | "right" | "middle" {
  if (button === 2) return "right";
  if (button === 1) return "middle";
  return "left";
}

function formatKeyForCdp(
  e: React.KeyboardEvent
): { kind: "key"; key: string } | { kind: "text"; text: string } | null {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("ctrl");
  if (e.altKey) mods.push("alt");
  if (e.metaKey) mods.push("meta");
  if (e.shiftKey && (mods.length > 0 || e.key.length > 1)) mods.push("shift");

  if (e.key === " " && mods.length === 0) {
    return { kind: "key", key: "Space" };
  }
  if (mods.length > 0 && e.key.length === 1) {
    return { kind: "key", key: [...mods, e.key.toLowerCase()].join("+") };
  }
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    return { kind: "text", text: e.key };
  }
  const allowedSpecial = new Set([
    "Enter",
    "Backspace",
    "Delete",
    "Tab",
    "Escape",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
  ]);
  if (allowedSpecial.has(e.key)) {
    return { kind: "key", key: mods.length > 0 ? [...mods, e.key].join("+") : e.key };
  }
  return null;
}

/**
 * Checks whether any open floating modal/dialog/popover portal overlaps the native browser stage.
 * Used to avoid Windows HWND airspace bleed-through on top of React overlays.
 */
function hasOverlappingFloatingPortal(stageRect: DOMRect): boolean {
  if (typeof document === "undefined" || stageRect.width <= 0 || stageRect.height <= 0) {
    return false;
  }
  const overlays = document.querySelectorAll<HTMLElement>(
    '[role="dialog"], [data-radix-popper-content-wrapper], [data-bitter-modal-overlay]'
  );
  for (let i = 0; i < overlays.length; i += 1) {
    const node = overlays[i];
    if (!node || node.offsetParent === null) {
      // offsetParent is null for position:fixed too; check computed visibility instead
      const style = window.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        continue;
      }
    }
    const r = node.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) continue;
    const intersects =
      r.left < stageRect.right &&
      r.right > stageRect.left &&
      r.top < stageRect.bottom &&
      r.bottom > stageRect.top;
    if (intersects) return true;
  }
  return false;
}

export function VirtualBrowserPanel({
  isDesktop = true,
  obstructed = false,
}: VirtualBrowserPanelProps) {
  const vb = useVirtualBrowser(isDesktop);
  const {
    isNativeMode,
    snapshot,
    streamUrl,
    ensureNativeTab,
    setNativeBounds,
    setNativeVisible,
    handleResizeViewport,
  } = vb;

  const activeTab = React.useMemo(
    () => snapshot?.tabs.find((t) => t.active) ?? snapshot?.tabs[0] ?? null,
    [snapshot?.tabs]
  );

  const [urlInput, setUrlInput] = React.useState("");
  const [urlFocused, setUrlFocused] = React.useState(false);
  const [syncTrayOpen, setSyncTrayOpen] = React.useState(false);
  const [streamReady, setStreamReady] = React.useState(false);

  const urlInputRef = React.useRef<HTMLInputElement | null>(null);
  const reconnectTimerRef = React.useRef<number | null>(null);
  const resizeTimerRef = React.useRef<number | null>(null);
  const lastSentSizeRef = React.useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const lastMoveTsRef = React.useRef(0);
  const pressedStateRef = React.useRef<{
    button: "left" | "right" | "middle";
    x: number;
    y: number;
    cleanupWindowListener?: () => void;
  } | null>(null);
  const wheelBufRef = React.useRef<{ x: number; y: number; dx: number; dy: number; raf: number | null }>({
    x: 0,
    y: 0,
    dx: 0,
    dy: 0,
    raf: null,
  });
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = React.useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  // Native WebView2 bounds & visibility tracking refs
  const nativeEnsuredRef = React.useRef(false);
  const lastNativeRectRef = React.useRef<{ x: number; y: number; width: number; height: number }>({
    x: -1,
    y: -1,
    width: -1,
    height: -1,
  });
  const lastNativeVisibleRef = React.useRef<boolean | null>(null);

  // Auto-open inline Sync tray if a v20 / file_locked prompt arrives
  React.useEffect(() => {
    if (vb.v20Prompt) setSyncTrayOpen(true);
  }, [vb.v20Prompt]);

  React.useEffect(() => {
    setStreamReady(false);
    lastSentSizeRef.current = { w: 0, h: 0 };
  }, [snapshot?.activeTabId]);

  React.useEffect(() => {
    const buf = wheelBufRef.current;
    return () => {
      if (buf.raf !== null) window.cancelAnimationFrame(buf.raf);
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
      if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current);
      pressedStateRef.current?.cleanupWindowListener?.();
      pressedStateRef.current = null;
    };
  }, []);

  // Hide native child WebView2 immediately when this panel unmounts (e.g. switching to Overview/Files)
  React.useEffect(() => {
    if (!isNativeMode) return;
    return () => {
      void invokeTauri("vb_set_visible", { visible: false }).catch(() => {});
    };
  }, [isNativeMode]);

  // Continuous bounds + portal airspace sync for Native WebView2 (60-120 FPS native Chromium inside panel)
  const syncNativeStage = React.useCallback(
    (forceVisibilitySync = false) => {
      if (!isNativeMode) return;
      const el = stageRef.current;
      if (!el) return;

      const rect = el.getBoundingClientRect();
      const x = Math.round(rect.left);
      const y = Math.round(rect.top);
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);

      const portalOverlaps = hasOverlappingFloatingPortal(rect);
      const canShow =
        !obstructed &&
        !portalOverlaps &&
        document.visibilityState === "visible" &&
        width >= 120 &&
        height >= 120;

      if (!nativeEnsuredRef.current) {
        if (width >= 120 && height >= 120) {
          nativeEnsuredRef.current = true;
          lastNativeRectRef.current = { x, y, width, height };
          lastNativeVisibleRef.current = canShow;
          void ensureNativeTab({ x, y, width, height }, canShow).then((ok) => {
            if (!ok) {
              nativeEnsuredRef.current = false;
            }
          });
        }
        return;
      }

      const prev = lastNativeRectRef.current;
      if (
        width >= 120 &&
        height >= 120 &&
        (prev.x !== x || prev.y !== y || prev.width !== width || prev.height !== height)
      ) {
        lastNativeRectRef.current = { x, y, width, height };
        setNativeBounds({ x, y, width, height });
      }

      if (forceVisibilitySync || lastNativeVisibleRef.current !== canShow) {
        lastNativeVisibleRef.current = canShow;
        setNativeVisible(canShow);
      }
    },
    [isNativeMode, obstructed, ensureNativeTab, setNativeBounds, setNativeVisible]
  );

  React.useEffect(() => {
    if (!isNativeMode) return;
    const el = stageRef.current;
    if (!el) return;

    let rafId: number | null = null;
    let pendingForceVis = false;
    const scheduleSync = (forceVis = false) => {
      pendingForceVis = pendingForceVis || forceVis;
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        const shouldForce = pendingForceVis;
        pendingForceVis = false;
        rafId = null;
        syncNativeStage(shouldForce);
      });
    };

    // Initial sync + settle syncs after layout/flex transitions complete
    scheduleSync(true);
    const t1 = window.setTimeout(() => syncNativeStage(true), 120);
    const t2 = window.setTimeout(() => syncNativeStage(true), 300);

    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => scheduleSync(false))
        : null;
    ro?.observe(el);
    ro?.observe(document.documentElement);

    // Watch direct children of document.body (Radix portals & modal dialogs mount directly on body)
    // Using subtree: false prevents layout reflow thrashing on every streaming chat token!
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => scheduleSync(false))
        : null;
    mo?.observe(document.body, {
      childList: true,
      subtree: false,
    });

    const onResize = () => scheduleSync(false);
    const onFocusOrVisibility = () => scheduleSync(true);
    window.addEventListener("resize", onResize);
    window.addEventListener("focus", onFocusOrVisibility);
    document.addEventListener("visibilitychange", onFocusOrVisibility);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("focus", onFocusOrVisibility);
      document.removeEventListener("visibilitychange", onFocusOrVisibility);
    };
  }, [
    isNativeMode,
    obstructed,
    syncTrayOpen,
    vb.cookieSyncNotice,
    snapshot?.aiActivity.active,
    snapshot?.controlMode,
    syncNativeStage,
  ]);

  // Non-native MJPEG fallback ResizeObserver
  React.useEffect(() => {
    if (isNativeMode) return;
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setStageSize((prev) =>
        Math.abs(prev.width - r.width) < 1 && Math.abs(prev.height - r.height) < 1
          ? prev
          : { width: r.width, height: r.height }
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isNativeMode, isDesktop, snapshot?.connected, vb.starting]);

  // Auto-fit MJPEG fallback viewport to exact stage dimensions
  React.useEffect(() => {
    if (isNativeMode || !snapshot?.connected || !snapshot.activeTabId || vb.starting) return;
    const w = Math.round(stageSize.width);
    const h = Math.round(stageSize.height);
    if (w < 280 || h < 200) return;
    if (Math.abs(lastSentSizeRef.current.w - w) < 4 && Math.abs(lastSentSizeRef.current.h - h) < 4) {
      return;
    }
    if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current);
    resizeTimerRef.current = window.setTimeout(() => {
      resizeTimerRef.current = null;
      lastSentSizeRef.current = { w, h };
      handleResizeViewport(w, h);
    }, 120);
  }, [
    isNativeMode,
    snapshot?.connected,
    snapshot?.activeTabId,
    vb.starting,
    stageSize.width,
    stageSize.height,
    handleResizeViewport,
  ]);

  React.useEffect(() => {
    if (!urlFocused && activeTab?.url) {
      setUrlInput(activeTab.url);
    }
  }, [activeTab?.url, urlFocused]);

  if (!isDesktop) {
    return (
      <div className="flex h-full flex-1 items-center justify-center bg-[var(--background)] p-6 text-center">
        <div className="max-w-[300px] space-y-2">
          <Globe className="mx-auto size-6 text-muted-foreground/70" strokeWidth={1.5} />
          <div className="text-[13px] font-medium text-foreground">Desktop mode required</div>
          <p className="text-[12px] text-muted-foreground">
            Virtual Browser runs locally in the Bitter AI desktop app.
          </p>
        </div>
      </div>
    );
  }

  if (!isNativeMode && (vb.starting || !snapshot?.connected)) {
    return (
      <div className="flex h-full flex-1 items-center justify-center bg-[#141519] p-6 text-center">
        <div className="max-w-[290px] space-y-3">
          {vb.error && !vb.starting ? (
            <>
              <Globe className="mx-auto size-6 text-muted-foreground/70" strokeWidth={1.5} />
              <div className="text-[13px] font-medium text-foreground">Virtual Browser unavailable</div>
              <p className="text-[11.5px] leading-relaxed text-muted-foreground">{vb.error}</p>
              <button
                type="button"
                onClick={() => void vb.startBuiltInBrowser()}
                className="inline-flex h-8 items-center justify-center rounded-lg bg-primary px-3.5 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                Retry
              </button>
            </>
          ) : (
            <>
              <Loader2 className="size-5 mx-auto animate-spin text-muted-foreground" />
              <div className="text-[12.5px] font-medium text-foreground/90">Starting Virtual Browser...</div>
              <p className="text-[11px] text-muted-foreground">
                Isolated persistent profile · zero impact on your local browser
              </p>
            </>
          )}
        </div>
      </div>
    );
  }

  if (!snapshot) return null;

  const { skin } = snapshot;
  const vw = snapshot.viewportWidth || Math.max(320, Math.round(stageSize.width)) || 1280;
  const vh = snapshot.viewportHeight || Math.max(240, Math.round(stageSize.height)) || 800;
  const imageBox = computeContainedBox(stageSize.width, stageSize.height, vw, vh);
  const isSecureUrl = (activeTab?.url || "").startsWith("https://");
  const isManual = snapshot.controlMode === "manual";
  const isAiRunning = !isManual && snapshot.aiActivity.active;
  const showSyncTray = syncTrayOpen || Boolean(vb.v20Prompt);

  const handleSubmitUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const next = urlInput.trim();
    if (!next) return;
    urlInputRef.current?.blur();
    setUrlFocused(false);
    vb.handleNavigate(next);
  };

  const handlePanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "l") {
      e.preventDefault();
      urlInputRef.current?.focus();
      urlInputRef.current?.select();
    } else if (mod && e.key.toLowerCase() === "t") {
      e.preventDefault();
      vb.handleNewTab();
    } else if (mod && e.key.toLowerCase() === "w" && activeTab) {
      e.preventDefault();
      vb.handleCloseTab(activeTab.id);
    } else if ((mod && e.key.toLowerCase() === "r") || e.key === "F5") {
      e.preventDefault();
      vb.handleHistory("reload");
    }
  };

  return (
    <div
      onKeyDown={handlePanelKeyDown}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden select-none"
    >
      {/* Ref 1 — Clean Antigravity-Style Browser Tab Strip */}
      <div
        className="flex h-9 shrink-0 items-end gap-1 px-2 pt-1.5"
        style={{ backgroundColor: skin.tabStripBg, borderBottom: `1px solid ${skin.borderColor}` }}
      >
        <div className="flex min-w-0 flex-1 items-end gap-1 overflow-x-auto no-scrollbar">
          {snapshot.tabs.map((tab) => (
            <div
              key={tab.id}
              onClick={() => vb.handleSelectTab(tab.id)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  vb.handleCloseTab(tab.id);
                }
              }}
              role="tab"
              aria-selected={tab.active}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  vb.handleSelectTab(tab.id);
                }
              }}
              title={tab.title || tab.url}
              className={cn(
                "group flex h-[30px] max-w-[172px] min-w-[84px] shrink-0 cursor-pointer items-center justify-between gap-1.5 rounded-t-lg px-2.5 text-[11.5px] transition-colors",
                tab.active ? "text-white" : "text-white/65 hover:bg-white/[0.06] hover:text-white/90"
              )}
              style={tab.active ? { backgroundColor: skin.activeTabBg } : undefined}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <TabFavicon url={tab.url} loading={tab.loading} />
                <span className="truncate">{tab.title || "New Tab"}</span>
              </span>
              <button
                type="button"
                aria-label={`Close ${tab.title || "tab"}`}
                onClick={(e) => {
                  e.stopPropagation();
                  vb.handleCloseTab(tab.id);
                }}
                className="inline-flex size-4 shrink-0 items-center justify-center rounded text-white/45 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-white/[0.12] hover:text-white"
              >
                <X className="size-2.5" />
              </button>
            </div>
          ))}

          <button
            type="button"
            onClick={vb.handleNewTab}
            aria-label="New tab"
            title="New tab"
            className="mb-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-white/65 transition-colors hover:bg-white/[0.08] hover:text-white"
          >
            <Plus className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Ref 1 — Navigation Toolbar + Omnibox + Compact Sync Pill */}
      <div
        className="relative flex h-10 min-w-0 shrink-0 items-center gap-1.5 px-2"
        style={{ backgroundColor: skin.toolbarBg, borderBottom: `1px solid ${skin.borderColor}` }}
      >
        {activeTab?.loading && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] overflow-hidden bg-white/[0.06]"
          >
            <div className="h-full w-2/5 animate-pulse rounded-full bg-blue-400/80" />
          </div>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => vb.handleHistory("back")}
            aria-label="Back"
            title="Back"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-white/[0.08] hover:text-white"
          >
            <ArrowLeft className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => vb.handleHistory("forward")}
            aria-label="Forward"
            title="Forward"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-white/[0.08] hover:text-white"
          >
            <ArrowRight className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => vb.handleHistory(activeTab?.loading ? "stop" : "reload")}
            aria-label={activeTab?.loading ? "Stop loading" : "Reload"}
            title={activeTab?.loading ? "Stop loading" : "Reload"}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-white/[0.08] hover:text-white"
          >
            {activeTab?.loading ? <X className="size-3.5" /> : <RotateCw className="size-3.5" />}
          </button>
        </div>

        <form onSubmit={handleSubmitUrl} className="min-w-0 flex-1">
          <div
            className="flex h-7 min-w-0 items-center gap-1.5 rounded-full border border-white/[0.08] px-2.5 focus-within:border-white/[0.22]"
            style={{ backgroundColor: skin.urlBarBg }}
          >
            {isSecureUrl ? (
              <Lock className="size-3 shrink-0 text-white/55" strokeWidth={1.6} />
            ) : (
              <Globe className="size-3 shrink-0 text-white/45" strokeWidth={1.6} />
            )}
            <input
              ref={urlInputRef}
              type="text"
              value={urlInput}
              onFocus={(e) => {
                setUrlFocused(true);
                e.currentTarget.select();
              }}
              onBlur={() => setUrlFocused(false)}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Search or enter URL"
              aria-label="Address bar"
              className="w-full min-w-0 bg-transparent text-[12px] text-white/90 outline-none placeholder:text-white/40"
            />
          </div>
        </form>

        <VirtualBrowserSyncButton
          open={showSyncTray}
          syncingBrowser={vb.syncingCookiesBrowser}
          lastCookieSync={snapshot.lastCookieSync}
          onToggle={() => {
            const next = !showSyncTray;
            setSyncTrayOpen(next);
            if (next) vb.handleRefreshBrowsers();
          }}
        />
      </div>

      {/* Airspace-Safe Inline Sync Cookies Tray (pushes stageRef down so WebView2 never overlaps it) */}
      {showSyncTray && (
        <VirtualBrowserSyncTray
          installedBrowsers={vb.installedBrowsers}
          loadingBrowsers={vb.loadingBrowsers}
          syncingBrowser={vb.syncingCookiesBrowser}
          lastCookieSync={snapshot.lastCookieSync}
          v20Prompt={vb.v20Prompt}
          syncError={vb.syncError}
          controlMode={snapshot.controlMode}
          onClose={() => {
            setSyncTrayOpen(false);
            vb.handleDismissV20();
          }}
          onRefreshBrowsers={vb.handleRefreshBrowsers}
          onSyncCookies={(browser, allowRelaunch) => void vb.handleSyncCookies(browser, allowRelaunch)}
          onDismissV20={vb.handleDismissV20}
          onSignInDirectly={vb.handleSignInDirectly}
          onClearCookies={() => void vb.handleClearCookies()}
          onToggleControlMode={() =>
            vb.handleSetControlMode(snapshot.controlMode === "manual" ? "ai" : "manual")
          }
          onRestartBrowser={() => void vb.handleRestartBrowser()}
        />
      )}

      {/* Airspace-Safe Inline Cookie Sync Success Banner (Native Mode) */}
      {isNativeMode && vb.cookieSyncNotice && (
        <div className="flex shrink-0 items-center justify-center gap-2 border-b border-[#4cc38a]/25 bg-[#122019] px-3 py-1.5 text-[11.5px] font-medium text-[#d1fae5]">
          <BrowserBrandLogo browserId={vb.cookieSyncNotice.browserId} size={13} className="shrink-0" />
          <span>
            Synced {vb.cookieSyncNotice.count} cookies from {vb.cookieSyncNotice.browserName}
          </span>
        </div>
      )}

      {/* Airspace-Safe Inline AI Autonomous Control Strip (Native Mode) */}
      {isNativeMode && (isAiRunning || isManual) && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#14171f] px-3 py-1.5 text-[11.5px] text-white/90">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
            <span
              className={
                isManual
                  ? "size-1.5 shrink-0 rounded-full bg-amber-400"
                  : "size-1.5 shrink-0 animate-pulse rounded-full bg-blue-400"
              }
            />
            <span className="truncate">
              {isManual
                ? "Manual control"
                : snapshot.aiActivity.targetLabel
                  ? `${snapshot.aiActivity.status} · ${snapshot.aiActivity.targetLabel}`
                  : snapshot.aiActivity.status}
            </span>
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {isManual ? (
              <button
                type="button"
                onClick={() => vb.handleSetControlMode("ai")}
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.12] bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-white/[0.12]"
              >
                <Play className="size-3" />
                <span>Resume AI</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => vb.handleSetControlMode("manual")}
                  className="inline-flex items-center gap-1 rounded-md border border-white/[0.12] bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-white/[0.12]"
                >
                  <Hand className="size-3" />
                  <span>Take control</span>
                </button>
                <button
                  type="button"
                  onClick={vb.handleStopAi}
                  aria-label="Stop autonomous control"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-white/70 hover:bg-white/[0.08] hover:text-white"
                >
                  <Square className="size-2.5 fill-current" />
                  <span>Stop</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Viewport Stage: TRUE Native Embedded Chromium WebView2 in Tauri Desktop (60-120 FPS), MJPEG fallback in web */}
      <div
        ref={stageRef}
        tabIndex={isNativeMode ? undefined : 0}
        onKeyDown={
          isNativeMode
            ? undefined
            : (e) => {
                if (e.target !== e.currentTarget) return;
                const ev = formatKeyForCdp(e);
                if (!ev) return;
                e.preventDefault();
                vb.handleSendInput(ev);
              }
        }
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#141519] outline-none"
      >
        {isNativeMode ? (
          !vb.nativeReady ? (
            <div className="flex flex-col items-center gap-2 px-4 text-center text-white/65">
              {vb.error ? (
                <>
                  <Globe className="size-5 opacity-70" strokeWidth={1.5} />
                  <div className="text-[12px] font-medium text-white/90">Built-in Browser error</div>
                  <p className="max-w-[260px] text-[11px] leading-relaxed text-white/60">{vb.error}</p>
                </>
              ) : (
                <>
                  <Loader2 className="size-4 animate-spin opacity-65" />
                  <span className="text-[11.5px]">Starting built-in Chromium...</span>
                </>
              )}
            </div>
          ) : null
        ) : (
          <>
            {streamUrl ? (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  key={streamUrl}
                  src={streamUrl}
                  alt={activeTab?.title || "Virtual browser viewport"}
                  draggable={false}
                  onLoad={() => setStreamReady(true)}
                  onError={() => {
                    if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
                    reconnectTimerRef.current = window.setTimeout(() => {
                      reconnectTimerRef.current = null;
                      vb.handleReconnectStream();
                    }, 650);
                  }}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    stageRef.current?.focus();
                    const pt = mapPointerToViewport(e, vw, vh);
                    if (!pt) return;
                    const btn = mapMouseButton(e.button);
                    pressedStateRef.current?.cleanupWindowListener?.();
                    const handleWindowMouseUp = () => {
                      const cur = pressedStateRef.current;
                      if (!cur) return;
                      pressedStateRef.current = null;
                      vb.handleSendInput({
                        kind: "mouseup",
                        x: cur.x,
                        y: cur.y,
                        button: cur.button,
                        clickCount: 1,
                        buttons: 0,
                      });
                    };
                    window.addEventListener("mouseup", handleWindowMouseUp, { once: true });
                    pressedStateRef.current = {
                      button: btn,
                      x: pt.x,
                      y: pt.y,
                      cleanupWindowListener: () =>
                        window.removeEventListener("mouseup", handleWindowMouseUp),
                    };
                    vb.handleSendInput({
                      kind: "mousedown",
                      x: pt.x,
                      y: pt.y,
                      button: btn,
                      clickCount: Math.min(3, Math.max(1, e.detail || 1)),
                      buttons: e.buttons,
                    });
                  }}
                  onMouseUp={(e) => {
                    pressedStateRef.current?.cleanupWindowListener?.();
                    pressedStateRef.current = null;
                    const pt = mapPointerToViewport(e, vw, vh);
                    if (!pt) return;
                    vb.handleSendInput({
                      kind: "mouseup",
                      x: pt.x,
                      y: pt.y,
                      button: mapMouseButton(e.button),
                      clickCount: Math.min(3, Math.max(1, e.detail || 1)),
                      buttons: e.buttons,
                    });
                  }}
                  onMouseMove={(e) => {
                    const isDragging = e.buttons !== 0;
                    const minGap = isDragging ? 32 : 75;
                    const now = performance.now();
                    if (now - lastMoveTsRef.current < minGap) return;
                    const pt = mapPointerToViewport(e, vw, vh);
                    if (!pt) return;
                    lastMoveTsRef.current = now;
                    if (pressedStateRef.current) {
                      pressedStateRef.current.x = pt.x;
                      pressedStateRef.current.y = pt.y;
                    }
                    vb.handleSendInput({ kind: "move", x: pt.x, y: pt.y, buttons: e.buttons });
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    stageRef.current?.focus();
                  }}
                  onWheel={(e) => {
                    const pt = mapPointerToViewport(e, vw, vh);
                    if (!pt) return;
                    const buf = wheelBufRef.current;
                    buf.x = pt.x;
                    buf.y = pt.y;
                    buf.dx += Math.round(e.deltaX);
                    buf.dy += Math.round(e.deltaY);
                    if (buf.raf === null) {
                      buf.raf = window.requestAnimationFrame(() => {
                        const { x, y, dx, dy } = buf;
                        buf.dx = 0;
                        buf.dy = 0;
                        buf.raf = null;
                        if (dx !== 0 || dy !== 0) {
                          vb.handleSendInput({ kind: "wheel", x, y, deltaX: dx, deltaY: dy });
                        }
                      });
                    }
                  }}
                  className={cn(
                    "h-full w-full cursor-pointer object-contain transition-opacity duration-150",
                    streamReady ? "opacity-100" : "opacity-0"
                  )}
                />
                {!streamReady && (
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-center text-muted-foreground">
                    <Loader2 className="size-4 animate-spin opacity-60" />
                    <span className="text-[11.5px]">Connecting live stream...</span>
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-col items-center gap-2 text-center text-muted-foreground">
                <Loader2 className="size-4 animate-spin opacity-60" />
                <span className="text-[11.5px]">Loading page...</span>
              </div>
            )}

            {vb.cookieSyncNotice && (
              <div className="pointer-events-none absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[#4cc38a]/35 bg-[#16181d]/95 px-3 py-1.5 text-[11.5px] font-medium text-[#d1fae5] shadow-xl">
                <BrowserBrandLogo browserId={vb.cookieSyncNotice.browserId} size={14} className="shrink-0" />
                <span>
                  Synced {vb.cookieSyncNotice.count} cookies from {vb.cookieSyncNotice.browserName}
                </span>
              </div>
            )}

            <VirtualBrowserAiOverlay
              controlMode={snapshot.controlMode}
              aiActivity={snapshot.aiActivity}
              cursorFrameBox={stageSize.width > 0 && stageSize.height > 0 ? imageBox : undefined}
              onTakeControl={() => vb.handleSetControlMode("manual")}
              onResumeAi={() => vb.handleSetControlMode("ai")}
              onStopAi={vb.handleStopAi}
            />
          </>
        )}
      </div>
    </div>
  );
}
