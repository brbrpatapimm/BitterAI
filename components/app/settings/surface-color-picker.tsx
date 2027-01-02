"use client";

import * as React from "react";
import { RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  hsvToRgb,
  rgbToHex,
  type HsvColor,
  type SurfaceZoneId,
} from "@/lib/appearance-store";

const RANGE_COMMIT_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function clampUnit(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function trySetPointerCapture(target: HTMLElement, pointerId: number): void {
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // Non-fatal in synthetic environments
  }
}

function tryReleasePointerCapture(target: HTMLElement, pointerId: number): void {
  try {
    if (target.hasPointerCapture(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
  } catch {
    // Non-fatal in synthetic environments
  }
}

export interface SurfaceColorPickerPanelProps {
  activeZone: SurfaceZoneId;
  activeZoneLabel: string;
  activeHex: string;
  activeRgb: { r: number; g: number; b: number };
  hexDraft: string;
  hsvState: HsvColor;
  hsvRef: React.MutableRefObject<HsvColor>;
  isDraggingRef: React.MutableRefObject<boolean>;
  isActiveZoneCustomized: boolean;
  quickTones: readonly string[];
  onResetZone: (zone: SurfaceZoneId) => void;
  onHexInputChange: (raw: string) => void;
  onHexBlur: () => void;
  onSyncHsv: (next: HsvColor) => void;
  onPreviewZoneColor: (zone: SurfaceZoneId, hex: string, commit: boolean) => void;
  onChannelChange: (channel: "r" | "g" | "b", value: number, commit: boolean) => void;
  onFinishDrag: () => void;
  onCommitCurrentDraft: () => void;
}

export function SurfaceColorPickerPanel({
  activeZone,
  activeZoneLabel,
  activeHex,
  activeRgb,
  hexDraft,
  hsvState,
  hsvRef,
  isDraggingRef,
  isActiveZoneCustomized,
  quickTones,
  onResetZone,
  onHexInputChange,
  onHexBlur,
  onSyncHsv,
  onPreviewZoneColor,
  onChannelChange,
  onFinishDrag,
  onCommitCurrentDraft,
}: SurfaceColorPickerPanelProps) {
  const spectrumRef = React.useRef<HTMLDivElement | null>(null);
  const hueRef = React.useRef<HTMLDivElement | null>(null);

  const updateSpectrumFromPointer = React.useCallback(
    (clientX: number, clientY: number, commit: boolean) => {
      const el = spectrumRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const s = clampUnit((clientX - rect.left) / rect.width);
      const v = clampUnit(1 - (clientY - rect.top) / rect.height);
      const next: HsvColor = { h: hsvRef.current.h, s, v };
      onSyncHsv(next);
      const rgb = hsvToRgb(next.h, next.s, next.v);
      onPreviewZoneColor(activeZone, rgbToHex(rgb.r, rgb.g, rgb.b), commit);
    },
    [activeZone, hsvRef, onPreviewZoneColor, onSyncHsv]
  );

  const updateHueFromPointer = React.useCallback(
    (clientX: number, commit: boolean) => {
      const el = hueRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const h = Math.round(clampUnit((clientX - rect.left) / rect.width) * 359);
      const cur = hsvRef.current;
      const next: HsvColor = {
        h,
        s: cur.s < 0.04 ? 0.14 : cur.s,
        v: cur.v < 0.08 ? 0.14 : cur.v,
      };
      onSyncHsv(next);
      const rgb = hsvToRgb(next.h, next.s, next.v);
      onPreviewZoneColor(activeZone, rgbToHex(rgb.r, rgb.g, rgb.b), commit);
    },
    [activeZone, hsvRef, onPreviewZoneColor, onSyncHsv]
  );

  return (
    <div
      id="surface-editor-panel"
      role="tabpanel"
      aria-labelledby={`surface-tab-${activeZone}`}
      className="space-y-3 p-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            style={{ backgroundColor: activeHex }}
            className="size-3.5 shrink-0 rounded-[4px] border border-foreground/15"
          />
          <span className="truncate text-[12.5px] font-medium text-foreground">
            {activeZoneLabel}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isActiveZoneCustomized && (
            <button
              type="button"
              onClick={() => onResetZone(activeZone)}
              title={`Reset ${activeZoneLabel}`}
              aria-label={`Reset ${activeZoneLabel}`}
              className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
            >
              <RotateCcw className="size-3" />
            </button>
          )}
          <input
            type="text"
            aria-label={`${activeZoneLabel} hex color`}
            value={hexDraft}
            maxLength={7}
            spellCheck={false}
            onChange={(e) => onHexInputChange(e.target.value)}
            onBlur={onHexBlur}
            className="h-6 w-[76px] rounded-[6px] border border-border/80 bg-secondary/40 px-2 text-center font-mono text-[11px] text-foreground transition-colors outline-none focus:border-control-border-hover"
          />
        </div>
      </div>

      <div
        ref={spectrumRef}
        role="slider"
        aria-label={`${activeZoneLabel} color spectrum`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(hsvState.v * 100)}
        aria-valuetext={activeHex}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          isDraggingRef.current = true;
          trySetPointerCapture(e.currentTarget, e.pointerId);
          updateSpectrumFromPointer(e.clientX, e.clientY, false);
        }}
        onPointerMove={(e) => {
          if (!isDraggingRef.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          updateSpectrumFromPointer(e.clientX, e.clientY, false);
        }}
        onPointerUp={(e) => {
          if (!isDraggingRef.current) return;
          isDraggingRef.current = false;
          tryReleasePointerCapture(e.currentTarget, e.pointerId);
          updateSpectrumFromPointer(e.clientX, e.clientY, true);
        }}
        onPointerCancel={(e) => {
          tryReleasePointerCapture(e.currentTarget, e.pointerId);
          onFinishDrag();
        }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 0.1 : 0.04;
          let ds = 0;
          let dv = 0;
          if (e.key === "ArrowRight") ds = step;
          else if (e.key === "ArrowLeft") ds = -step;
          else if (e.key === "ArrowUp") dv = step;
          else if (e.key === "ArrowDown") dv = -step;
          else return;
          e.preventDefault();
          const cur = hsvRef.current;
          const next: HsvColor = {
            h: cur.h,
            s: clampUnit(cur.s + ds),
            v: clampUnit(cur.v + dv),
          };
          onSyncHsv(next);
          const rgb = hsvToRgb(next.h, next.s, next.v);
          onPreviewZoneColor(activeZone, rgbToHex(rgb.r, rgb.g, rgb.b), true);
        }}
        style={{ backgroundColor: `hsl(${hsvState.h}, 100%, 50%)` }}
        className="relative h-[104px] w-full cursor-crosshair touch-none overflow-hidden rounded-[9px] border border-foreground/10 select-none"
      >
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-white to-transparent" />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black to-transparent" />
        <span
          style={{
            left: `${hsvState.s * 100}%`,
            top: `${(1 - hsvState.v) * 100}%`,
            backgroundColor: activeHex,
          }}
          className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_1px_4px_rgba(0,0,0,0.6)]"
        />
      </div>

      <div
        ref={hueRef}
        role="slider"
        aria-label="Hue"
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={hsvState.h}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          isDraggingRef.current = true;
          trySetPointerCapture(e.currentTarget, e.pointerId);
          updateHueFromPointer(e.clientX, false);
        }}
        onPointerMove={(e) => {
          if (!isDraggingRef.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          updateHueFromPointer(e.clientX, false);
        }}
        onPointerUp={(e) => {
          if (!isDraggingRef.current) return;
          isDraggingRef.current = false;
          tryReleasePointerCapture(e.currentTarget, e.pointerId);
          updateHueFromPointer(e.clientX, true);
        }}
        onPointerCancel={(e) => {
          tryReleasePointerCapture(e.currentTarget, e.pointerId);
          onFinishDrag();
        }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 15 : 5;
          let dh = 0;
          if (e.key === "ArrowRight" || e.key === "ArrowUp") dh = step;
          else if (e.key === "ArrowLeft" || e.key === "ArrowDown") dh = -step;
          else return;
          e.preventDefault();
          const cur = hsvRef.current;
          const next: HsvColor = {
            h: (cur.h + dh + 360) % 360,
            s: cur.s < 0.04 ? 0.14 : cur.s,
            v: cur.v < 0.08 ? 0.14 : cur.v,
          };
          onSyncHsv(next);
          const rgb = hsvToRgb(next.h, next.s, next.v);
          onPreviewZoneColor(activeZone, rgbToHex(rgb.r, rgb.g, rgb.b), true);
        }}
        style={{
          background:
            "linear-gradient(to right, #ef4444 0%, #eab308 17%, #22c55e 33%, #06b6d4 50%, #3b82f6 67%, #a855f7 83%, #ef4444 100%)",
        }}
        className="relative h-[9px] w-full cursor-pointer touch-none rounded-full border border-foreground/10 select-none"
      >
        <span
          style={{ left: `${(hsvState.h / 359) * 100}%` }}
          className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.55)]"
        />
      </div>

      <div className="space-y-1.5">
        {(["r", "g", "b"] as const).map((ch) => (
          <div key={ch} className="grid grid-cols-[14px_1fr_28px] items-center gap-2.5">
            <span className="font-mono text-[10.5px] font-medium uppercase text-muted-foreground">
              {ch}
            </span>
            <input
              type="range"
              min={0}
              max={255}
              aria-label={`${activeZoneLabel} ${ch.toUpperCase()} channel`}
              value={activeRgb[ch]}
              onPointerDown={() => {
                isDraggingRef.current = true;
              }}
              onChange={(e) =>
                onChannelChange(ch, Number(e.target.value), !isDraggingRef.current)
              }
              onPointerUp={onFinishDrag}
              onPointerCancel={onFinishDrag}
              onBlur={onFinishDrag}
              onKeyUp={(e) => {
                if (RANGE_COMMIT_KEYS.has(e.key)) onCommitCurrentDraft();
              }}
              className="bitter-rgb-slider"
            />
            <span className="text-right font-mono text-[11px] tabular-nums text-text-secondary">
              {activeRgb[ch]}
            </span>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-1.5 pt-0.5">
        <span className="mr-1 text-[10.5px] text-muted-foreground">Tones</span>
        {quickTones.map((tone) => (
          <button
            key={tone}
            type="button"
            title={tone}
            aria-label={`Apply ${tone}`}
            onClick={() => onPreviewZoneColor(activeZone, tone, true)}
            style={{ backgroundColor: tone }}
            className={cn(
              "size-4 rounded-[5px] border transition-transform duration-150 hover:scale-110",
              activeHex === tone
                ? "border-foreground/70 ring-1 ring-foreground/25"
                : "border-foreground/15"
            )}
          />
        ))}
      </div>
    </div>
  );
}
