"use client";

import * as React from "react";
import { ArrowLeft, ArrowRight, Globe, Lock, Plus, RotateCw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { VirtualBrowserAiOverlay } from "./ai-overlay";
import { VirtualBrowserSyncPanel } from "./sync-panel";
import { VirtualBrowserSyncPopover } from "./sync-popover";
import { useVirtualBrowser } from "./use-virtual-browser";

interface VirtualBrowserPanelProps {
  isDesktop?: boolean;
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

function formatKeyForCdp(e: React.KeyboardEvent): { kind: "key"; key: string } | { kind: "text"; text: string } | null {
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

export function VirtualBrowserPanel({ isDesktop = true }: VirtualBrowserPanelProps) {
  const vb = useVirtualBrowser(isDesktop);
  const { snapshot } = vb;

  const activeTab = React.useMemo(
    () => snapshot?.tabs.find((t) => t.active) ?? snapshot?.tabs[0] ?? null,
    [snapshot?.tabs]
  );

  const [urlInput, setUrlInput] = React.useState("");
  const [urlFocused, setUrlFocused] = React.useState(false);
  const urlInputRef = React.useRef<HTMLInputElement | null>(null);
  const wheelBufferRef = React.useRef<{ x: number; y: number; dx: number; dy: number; timer: number | null }>({
    x: 0,
    y: 0,
    dx: 0,
    dy: 0,
    timer: null,
  });
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = React.useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  React.useEffect(() => {
    const buf = wheelBufferRef.current;
    return () => {
      if (buf.timer !== null) {
        window.clearTimeout(buf.timer);
      }
    };
  }, []);

  React.useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setStageSize((prev) =>
        prev.width === r.width && prev.height === r.height ? prev : { width: r.width, height: r.height }
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isDesktop, snapshot?.connected, vb.showSyncPicker, vb.syncingBrowser]);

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
            Virtual Browser sync runs locally via DevTools Protocol in the Bitter AI desktop app.
          </p>
        </div>
      </div>
    );
  }

  if (!snapshot?.connected || vb.showSyncPicker || vb.syncingBrowser) {
    return (
      <VirtualBrowserSyncPanel
        installedBrowsers={vb.installedBrowsers}
        loadingBrowsers={vb.loadingBrowsers}
        syncingBrowser={vb.syncingBrowser}
        error={vb.error}
        canReturnToSession={Boolean(snapshot?.connected && vb.showSyncPicker)}
        onRefreshBrowsers={vb.handleRefreshBrowsers}
        onSyncBrowser={(b) => void vb.handleSyncBrowser(b)}
        onLaunchIsolated={() => void vb.handleLaunchIsolated()}
        onReturnToSession={() => vb.setShowSyncPicker(false)}
      />
    );
  }

  const { skin } = snapshot;
  const frame = snapshot.frame;
  const vw = frame?.viewportWidth || 1280;
  const vh = frame?.viewportHeight || 800;
  const imageBox = computeContainedBox(stageSize.width, stageSize.height, vw, vh);
  const isSecureUrl = (activeTab?.url || "").startsWith("https://");

  const handleSubmitUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const next = urlInput.trim();
    if (!next) return;
    urlInputRef.current?.blur();
    setUrlFocused(false);
    vb.handleNavigate(next);
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden select-none">
      {/* Authentic Browser Tab Strip */}
      <div
        className="flex h-9 shrink-0 items-end justify-between gap-2 px-2 pt-1.5"
        style={{
          backgroundColor: skin.tabStripBg,
          borderBottom: `1px solid ${skin.borderColor}`,
        }}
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
                "group flex h-[30px] max-w-[180px] min-w-[92px] shrink-0 cursor-pointer items-center justify-between gap-1.5 rounded-t-lg px-2.5 text-[11.5px] transition-colors",
                tab.active
                  ? "text-white"
                  : "text-white/65 hover:bg-white/[0.06] hover:text-white/90"
              )}
              style={tab.active ? { backgroundColor: skin.activeTabBg } : undefined}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Globe className="size-3 shrink-0 opacity-60" strokeWidth={1.6} />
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

        <div className="mb-1 shrink-0">
          <VirtualBrowserSyncPopover
            browserId={snapshot.browserId}
            browserName={snapshot.browserName}
            tabCount={snapshot.tabs.length}
            controlMode={snapshot.controlMode}
            onRefreshTabs={vb.handleRefreshTabs}
            onSwitchBrowser={vb.handleSwitchBrowser}
            onToggleControlMode={() =>
              vb.handleSetControlMode(snapshot.controlMode === "manual" ? "ai" : "manual")
            }
            onDisconnect={() => void vb.handleDisconnect()}
          />
        </div>
      </div>

      {/* Authentic Browser Navigation & Omnibox Toolbar */}
      <div
        className="flex h-10 shrink-0 items-center gap-1.5 px-2.5"
        style={{
          backgroundColor: skin.toolbarBg,
          borderBottom: `1px solid ${skin.borderColor}`,
        }}
      >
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
          onClick={() => vb.handleHistory("reload")}
          aria-label="Reload"
          title="Reload"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-white/[0.08] hover:text-white"
        >
          <RotateCw className="size-3.5" />
        </button>

        <form onSubmit={handleSubmitUrl} className="min-w-0 flex-1">
          <div
            className="flex h-7 items-center gap-1.5 rounded-full border border-white/[0.08] px-2.5 focus-within:border-white/[0.22]"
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
      </div>

      {/* Live Webpage Viewport + Autonomous AI Overlay */}
      <div
        ref={stageRef}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          const ev = formatKeyForCdp(e);
          if (!ev) return;
          e.preventDefault();
          vb.handleSendInput(ev);
        }}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#111214] outline-none"
      >
        {frame?.dataUrl ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            src={frame.dataUrl}
            alt={activeTab?.title || "Virtual browser viewport"}
            draggable={false}
            onClick={(e) => {
              if (e.detail >= 2) return;
              stageRef.current?.focus();
              const pt = mapPointerToViewport(e, vw, vh);
              if (pt) vb.handleSendInput({ kind: "click", x: pt.x, y: pt.y });
            }}
            onDoubleClick={(e) => {
              stageRef.current?.focus();
              const pt = mapPointerToViewport(e, vw, vh);
              if (pt) vb.handleSendInput({ kind: "double_click", x: pt.x, y: pt.y });
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              stageRef.current?.focus();
              const pt = mapPointerToViewport(e, vw, vh);
              if (pt) vb.handleSendInput({ kind: "right_click", x: pt.x, y: pt.y });
            }}
            onWheel={(e) => {
              const pt = mapPointerToViewport(e, vw, vh);
              if (!pt) return;
              const buf = wheelBufferRef.current;
              buf.x = pt.x;
              buf.y = pt.y;
              buf.dx += Math.round(e.deltaX);
              buf.dy += Math.round(e.deltaY);
              if (buf.timer === null) {
                buf.timer = window.setTimeout(() => {
                  const dx = buf.dx;
                  const dy = buf.dy;
                  const x = buf.x;
                  const y = buf.y;
                  buf.dx = 0;
                  buf.dy = 0;
                  buf.timer = null;
                  if (dx !== 0 || dy !== 0) {
                    vb.handleSendInput({ kind: "wheel", x, y, deltaX: dx, deltaY: dy });
                  }
                }, 80);
              }
            }}
            className="h-full w-full cursor-pointer object-contain"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 text-center text-muted-foreground">
            <Globe className="size-6 opacity-50" strokeWidth={1.5} />
            <span className="text-[12px]">Waiting for live frame...</span>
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
      </div>
    </div>
  );
}
