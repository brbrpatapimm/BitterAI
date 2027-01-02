"use client";

import * as React from "react";
import { BookmarkPlus, ChevronRight, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { CardDescription, CardRow, CardTitle } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DARK_QUICK_TONES,
  LIGHT_QUICK_TONES,
  SURFACE_ZONES,
  applySurfaceOverridesToRoot,
  hexToRgb,
  normalizeHexColor,
  resolveActiveThemePreset,
  resolveSurfaceDefaults,
  rgbToHex,
  rgbToHsv,
  sanitizeSurfaceColors,
  type AppearanceSettings,
  type HsvColor,
  type SurfaceColorOverrides,
  type SurfaceZoneId,
} from "@/lib/appearance-store";
import { SurfaceColorPickerPanel } from "./surface-color-picker";

interface SurfacePalettePopoverProps {
  appearance: AppearanceSettings;
  onUpdateSurfaceColors: (next: SurfaceColorOverrides) => void;
  onSaveAsPreset?: (input: {
    name: string;
    mode: "dark" | "light";
    background: string;
    surface: string;
    sidebar?: string;
    topbar?: string;
    overview?: string;
    accent: string;
    text: string;
  }) => void;
}

const PREVIEW_DOT_ZONES: readonly SurfaceZoneId[] = [
  "topbar",
  "sidebar",
  "workspace",
  "overview",
];

export function SurfacePalettePopover({
  appearance,
  onUpdateSurfaceColors,
  onSaveAsPreset,
}: SurfacePalettePopoverProps) {
  const [open, setOpen] = React.useState(false);
  const [activeZone, setActiveZone] = React.useState<SurfaceZoneId>("sidebar");
  const [savingPreset, setSavingPreset] = React.useState(false);
  const [presetName, setPresetName] = React.useState("");

  const activePreset = React.useMemo(
    () => resolveActiveThemePreset(appearance),
    [appearance]
  );
  const defaults = React.useMemo(
    () => resolveSurfaceDefaults(activePreset),
    [activePreset]
  );

  // Local draft overrides allow 144Hz zero-jank pointer dragging before committing to localStorage
  const [draftOverrides, setDraftOverrides] = React.useState<SurfaceColorOverrides>(() =>
    sanitizeSurfaceColors(appearance.surfaceColors)
  );
  const draftRef = React.useRef<SurfaceColorOverrides>(draftOverrides);
  const isDraggingRef = React.useRef(false);

  React.useEffect(() => {
    if (isDraggingRef.current) return;
    const synced = sanitizeSurfaceColors(appearance.surfaceColors);
    draftRef.current = synced;
    setDraftOverrides(synced);
  }, [appearance.surfaceColors, appearance.themeId]);

  const effectiveColors = React.useMemo<Record<SurfaceZoneId, string>>(
    () => ({
      topbar: draftOverrides.topbar ?? defaults.topbar,
      sidebar: draftOverrides.sidebar ?? defaults.sidebar,
      workspace: draftOverrides.workspace ?? defaults.workspace,
      overview: draftOverrides.overview ?? defaults.overview,
      composer: draftOverrides.composer ?? defaults.composer,
      accent: draftOverrides.accent ?? defaults.accent,
    }),
    [draftOverrides, defaults]
  );

  const activeHex = effectiveColors[activeZone];
  const activeRgb = React.useMemo(() => hexToRgb(activeHex), [activeHex]);
  const [hsvState, setHsvState] = React.useState<HsvColor>(() =>
    rgbToHsv(activeRgb.r, activeRgb.g, activeRgb.b)
  );
  const hsvRef = React.useRef<HsvColor>(hsvState);
  const [hexDraft, setHexDraft] = React.useState(activeHex);

  const syncHsvState = React.useCallback((next: HsvColor) => {
    hsvRef.current = next;
    setHsvState(next);
  }, []);

  React.useEffect(() => {
    if (isDraggingRef.current) return;
    const nextHsv = rgbToHsv(activeRgb.r, activeRgb.g, activeRgb.b);
    const merged: HsvColor = {
      h: nextHsv.s === 0 ? hsvRef.current.h : nextHsv.h,
      s: nextHsv.s,
      v: nextHsv.v,
    };
    hsvRef.current = merged;
    setHsvState(merged);
    setHexDraft(activeHex);
  }, [activeZone, activeHex, activeRgb.r, activeRgb.g, activeRgb.b]);

  const customCount = Object.keys(draftOverrides).length;
  const activeZoneMeta =
    SURFACE_ZONES.find((z) => z.id === activeZone) ?? SURFACE_ZONES[1];
  const isActiveZoneCustomized = Boolean(draftOverrides[activeZone]);
  const quickTones =
    activePreset.mode === "dark" ? DARK_QUICK_TONES : LIGHT_QUICK_TONES;

  const previewZoneColor = React.useCallback(
    (zone: SurfaceZoneId, hex: string, commit: boolean) => {
      const normalized = normalizeHexColor(hex);
      if (!normalized) return;
      const next: SurfaceColorOverrides = { ...draftRef.current, [zone]: normalized };
      draftRef.current = next;
      setDraftOverrides(next);
      setHexDraft(normalized);
      if (typeof document !== "undefined") {
        applySurfaceOverridesToRoot(document.documentElement, next, activePreset);
      }
      if (commit) {
        onUpdateSurfaceColors(next);
      }
    },
    [activePreset, onUpdateSurfaceColors]
  );

  const commitCurrentDraft = React.useCallback(() => {
    onUpdateSurfaceColors({ ...draftRef.current });
  }, [onUpdateSurfaceColors]);

  const finishDragIfActive = React.useCallback(() => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    commitCurrentDraft();
  }, [commitCurrentDraft]);

  const closePopover = React.useCallback(() => {
    finishDragIfActive();
    setSavingPreset(false);
    setOpen(false);
  }, [finishDragIfActive]);

  const handleConfirmSavePreset = React.useCallback(() => {
    if (!onSaveAsPreset) return;
    const trimmed = presetName.trim() || "Custom Surfaces";
    onSaveAsPreset({
      name: trimmed,
      mode: activePreset.mode,
      background: effectiveColors.workspace,
      surface: effectiveColors.composer,
      sidebar: effectiveColors.sidebar,
      topbar: effectiveColors.topbar,
      overview: effectiveColors.overview,
      accent: effectiveColors.accent,
      text: activePreset.vars.foreground,
    });
    setPresetName("");
    setSavingPreset(false);
  }, [onSaveAsPreset, presetName, activePreset.mode, activePreset.vars.foreground, effectiveColors]);

  // Safety net: if a slider drag releases outside the window/element, never leave isDraggingRef stuck
  React.useEffect(() => {
    if (!open) return;
    const onGlobalPointerEnd = () => finishDragIfActive();
    window.addEventListener("pointerup", onGlobalPointerEnd);
    window.addEventListener("pointercancel", onGlobalPointerEnd);
    return () => {
      window.removeEventListener("pointerup", onGlobalPointerEnd);
      window.removeEventListener("pointercancel", onGlobalPointerEnd);
    };
  }, [open, finishDragIfActive]);

  const handleResetZone = React.useCallback(
    (zone: SurfaceZoneId) => {
      const next: SurfaceColorOverrides = { ...draftRef.current };
      delete next[zone];
      draftRef.current = next;
      setDraftOverrides(next);
      onUpdateSurfaceColors(next);
    },
    [onUpdateSurfaceColors]
  );

  const handleResetAll = React.useCallback(() => {
    draftRef.current = {};
    setDraftOverrides({});
    onUpdateSurfaceColors({});
  }, [onUpdateSurfaceColors]);

  const handleChannelChange = (channel: "r" | "g" | "b", value: number, commit: boolean) => {
    const nextRgb = { ...activeRgb, [channel]: value };
    const nextHex = rgbToHex(nextRgb.r, nextRgb.g, nextRgb.b);
    const nextHsv = rgbToHsv(nextRgb.r, nextRgb.g, nextRgb.b);
    syncHsvState({
      h: nextHsv.s === 0 ? hsvRef.current.h : nextHsv.h,
      s: nextHsv.s,
      v: nextHsv.v,
    });
    previewZoneColor(activeZone, nextHex, commit);
  };

  const handleHexInputChange = (raw: string) => {
    setHexDraft(raw);
    const normalized = normalizeHexColor(raw);
    if (!normalized) return;
    const rgb = hexToRgb(normalized);
    const nextHsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    syncHsvState({
      h: nextHsv.s === 0 ? hsvRef.current.h : nextHsv.h,
      s: nextHsv.s,
      v: nextHsv.v,
    });
    previewZoneColor(activeZone, normalized, true);
  };

  return (
    <CardRow>
      <div className="flex items-start gap-3">
        <SlidersHorizontal className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="space-y-0.5">
          <CardTitle>Custom surfaces</CardTitle>
          <CardDescription>
            {customCount > 0
              ? `${customCount} custom ${customCount === 1 ? "surface" : "surfaces"} active · live RGB palette.`
              : "Fine-tune RGB colors for top bar, sidebar, workspace, and overview."}
          </CardDescription>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        <div aria-hidden="true" className="hidden items-center -space-x-1 sm:flex">
          {PREVIEW_DOT_ZONES.map((zoneId) => (
            <span
              key={zoneId}
              style={{ backgroundColor: effectiveColors[zoneId] }}
              className="size-3.5 rounded-full border border-foreground/15 ring-2 ring-card transition-colors duration-150"
            />
          ))}
        </div>

        <Popover
          open={open}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              closePopover();
            } else {
              setOpen(true);
            }
          }}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              data-surface-palette-trigger="true"
              className={cn(
                "group inline-flex h-8 items-center gap-1.5 rounded-[9px] border px-2.5 text-xs font-medium transition-[background-color,border-color,color] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                open
                  ? "border-control-border-hover bg-secondary text-foreground"
                  : "border-transparent bg-transparent text-text-secondary hover:border-border hover:bg-secondary/60 hover:text-foreground"
              )}
            >
              <span>Edit palette</span>
              <ChevronRight
                className={cn(
                  "size-3.5 text-muted-foreground/75 transition-transform duration-150",
                  open && "rotate-90 text-foreground"
                )}
              />
            </button>
          </PopoverTrigger>

          <PopoverContent
            align="end"
            side="bottom"
            sideOffset={8}
            collisionPadding={16}
            className="w-[456px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-[14px] border-border/80 bg-popover/95 p-0 backdrop-blur-xl shadow-[0_24px_64px_-12px_rgba(0,0,0,0.45)]"
          >
            <div className="flex items-center justify-between border-b border-border/60 px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-[12.5px] font-medium tracking-[-0.01em] text-foreground">
                  Custom surfaces
                </span>
                {customCount > 0 && (
                  <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {customCount} edited
                  </span>
                )}
              </div>
              <button
                type="button"
                aria-label="Close surface palette"
                onClick={closePopover}
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-secondary/80 hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-[152px_1fr]">
              <div
                role="tablist"
                aria-label="Workspace surfaces"
                aria-orientation="vertical"
                className="flex flex-row gap-1 overflow-x-auto border-b border-border/60 bg-secondary/[0.18] p-2 sm:flex-col sm:overflow-visible sm:border-r sm:border-b-0"
              >
                {SURFACE_ZONES.map((zone) => {
                  const isSelected = zone.id === activeZone;
                  const isCustomized = Boolean(draftOverrides[zone.id]);
                  return (
                    <button
                      key={zone.id}
                      type="button"
                      role="tab"
                      id={`surface-tab-${zone.id}`}
                      aria-selected={isSelected}
                      aria-controls="surface-editor-panel"
                      onClick={() => setActiveZone(zone.id)}
                      className={cn(
                        "flex shrink-0 items-center justify-between gap-2 rounded-[8px] px-2.5 py-[7px] text-left text-[12px] transition-colors duration-150 sm:w-full",
                        isSelected
                          ? "bg-secondary font-medium text-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
                          : "text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
                      )}
                    >
                      <span className="truncate">{zone.shortLabel}</span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {isCustomized && (
                          <span aria-hidden="true" className="size-1 rounded-full bg-foreground/45" />
                        )}
                        <span
                          style={{ backgroundColor: effectiveColors[zone.id] }}
                          className="size-3.5 rounded-[4px] border border-foreground/15"
                        />
                      </span>
                    </button>
                  );
                })}
              </div>

              <SurfaceColorPickerPanel
                activeZone={activeZone}
                activeZoneLabel={activeZoneMeta.label}
                activeHex={activeHex}
                activeRgb={activeRgb}
                hexDraft={hexDraft}
                hsvState={hsvState}
                hsvRef={hsvRef}
                isDraggingRef={isDraggingRef}
                isActiveZoneCustomized={isActiveZoneCustomized}
                quickTones={quickTones}
                onResetZone={handleResetZone}
                onHexInputChange={handleHexInputChange}
                onHexBlur={() => setHexDraft(activeHex)}
                onSyncHsv={syncHsvState}
                onPreviewZoneColor={previewZoneColor}
                onChannelChange={handleChannelChange}
                onFinishDrag={finishDragIfActive}
                onCommitCurrentDraft={commitCurrentDraft}
              />
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-secondary/[0.12] px-3.5 py-2.5">
              {savingPreset && onSaveAsPreset ? (
                <div className="flex w-full items-center gap-1.5">
                  <input
                    type="text"
                    autoFocus
                    value={presetName}
                    maxLength={28}
                    placeholder="Preset name..."
                    aria-label="Custom preset name"
                    onChange={(e) => setPresetName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleConfirmSavePreset();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setSavingPreset(false);
                      }
                    }}
                    className="h-7 min-w-0 flex-1 rounded-[7px] border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-control-border-hover"
                  />
                  <button
                    type="button"
                    onClick={() => setSavingPreset(false)}
                    className="rounded-md px-2 py-1 text-[11.5px] text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmSavePreset}
                    className="rounded-[7px] bg-foreground px-2.5 py-1 text-[11.5px] font-medium text-background hover:opacity-90"
                  >
                    Save
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={customCount === 0}
                      onClick={handleResetAll}
                      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-secondary/70 hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                    >
                      <RotateCcw className="size-3" />
                      <span>Reset all</span>
                    </button>
                    {onSaveAsPreset && customCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setSavingPreset(true)}
                        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-secondary/70 hover:text-foreground"
                      >
                        <BookmarkPlus className="size-3" />
                        <span>Save preset</span>
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={closePopover}
                    className="rounded-[7px] bg-foreground px-3 py-1 text-[11.5px] font-medium text-background transition-opacity hover:opacity-90"
                  >
                    Done
                  </button>
                </>
              )}
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </CardRow>
  );
}
