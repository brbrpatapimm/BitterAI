"use client";

import * as React from "react";
import { ArrowLeftRight, ChevronDown, Hand, Play, RefreshCw, Unlink2 } from "lucide-react";
import { BrowserBrandLogo } from "./browser-logos";
import type { ClientBrowserId } from "./types";

interface SyncPopoverProps {
  browserId: ClientBrowserId | "isolated" | null;
  browserName: string;
  tabCount: number;
  controlMode: "ai" | "manual";
  onRefreshTabs: () => void;
  onSwitchBrowser: () => void;
  onToggleControlMode: () => void;
  onDisconnect: () => void;
}

export function VirtualBrowserSyncPopover({
  browserId,
  browserName,
  tabCount,
  controlMode,
  onRefreshTabs,
  onSwitchBrowser,
  onToggleControlMode,
  onDisconnect,
}: SyncPopoverProps) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const tabLabel = tabCount === 1 ? "1 tab" : `${tabCount} tabs`;

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="inline-flex h-6 items-center gap-1.5 rounded-md border border-white/[0.1] bg-white/[0.06] px-2 text-[11.5px] font-medium text-white/90 transition-colors hover:bg-white/[0.11] focus-visible:outline-none"
      >
        <BrowserBrandLogo browserId={browserId} size={13} className="shrink-0" />
        <span className="max-w-[96px] truncate">{browserName || "Browser"}</span>
        <ChevronDown className="size-3 text-white/60" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute top-full right-0 z-40 mt-1.5 w-[212px] rounded-xl border border-foreground/[0.1] bg-[var(--popover)] p-1.5 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2 px-2.5 py-2">
            <span className="flex min-w-0 items-center gap-2">
              <BrowserBrandLogo browserId={browserId} size={14} className="shrink-0" />
              <span className="truncate text-[12px] font-medium text-foreground">
                {browserName || "Browser"}
              </span>
            </span>
            <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground">
              {tabLabel}
            </span>
          </div>

          <div className="my-1 h-px bg-foreground/[0.07]" />

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onRefreshTabs();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-foreground/85 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <RefreshCw className="size-3.5 stroke-[1.6] text-muted-foreground" />
            <span>Refresh tabs</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onSwitchBrowser();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-foreground/85 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            <ArrowLeftRight className="size-3.5 stroke-[1.6] text-muted-foreground" />
            <span>Switch browser</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onToggleControlMode();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-foreground/85 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
          >
            {controlMode === "manual" ? (
              <>
                <Play className="size-3.5 stroke-[1.6] text-muted-foreground" />
                <span>Resume AI</span>
              </>
            ) : (
              <>
                <Hand className="size-3.5 stroke-[1.6] text-muted-foreground" />
                <span>Take control</span>
              </>
            )}
          </button>

          <div className="my-1 h-px bg-foreground/[0.07]" />

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onDisconnect();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-muted-foreground transition-colors hover:bg-[#e5484d]/12 hover:text-[#f87171]"
          >
            <Unlink2 className="size-3.5 stroke-[1.6]" />
            <span>Disconnect</span>
          </button>
        </div>
      )}
    </div>
  );
}
