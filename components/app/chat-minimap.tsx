"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/lib/utils";
import { presets } from "@/lib/motion";

export interface MinimapItem {
  id: string;
  role: "user" | "assistant";
  turnLabel: string;
  preview: string;
  hasTools?: boolean;
}

interface ChatMinimapRailProps {
  items: MinimapItem[];
  activeId: string | null;
  onJumpTo: (id: string, immediate?: boolean) => void;
}

const MAX_VISIBLE_DOTS = 26;

/**
 * Downsamples long conversations into at most MAX_VISIBLE_DOTS evenly spaced entries
 * while always preserving the first, last, and currently active message so the left
 * dot column stays soft, calm, and never cramped.
 */
function selectDisplayItems(items: MinimapItem[], activeId: string | null): MinimapItem[] {
  if (items.length <= MAX_VISIBLE_DOTS) return items;
  const picked = new Set<number>([0, items.length - 1]);
  const activeIndex = activeId ? items.findIndex((i) => i.id === activeId) : -1;
  if (activeIndex >= 0) picked.add(activeIndex);

  const slots = MAX_VISIBLE_DOTS - 1;
  for (let s = 1; s < slots && picked.size < MAX_VISIBLE_DOTS; s += 1) {
    const idx = Math.round((s / slots) * (items.length - 1));
    picked.add(idx);
  }
  return Array.from(picked)
    .sort((a, b) => a - b)
    .map((idx) => items[idx]);
}

/**
 * Ref 01 — Soft Morphing Dot-to-Pill Chat Scroll Navigator (Left Side · Soft Gray).
 * Single vertical column of muted 4.5px dots; the active turn smoothly elongates
 * into an 18px soft-gray pill. Click or drag vertically to scrub smoothly.
 */
export function ChatMinimapRail({
  items,
  activeId,
  onJumpTo,
}: ChatMinimapRailProps) {
  const railRef = React.useRef<HTMLDivElement | null>(null);
  const [hoveredIdx, setHoveredIdx] = React.useState<number | null>(null);
  const [scrubbing, setScrubbing] = React.useState(false);
  const [frozenDisplayItems, setFrozenDisplayItems] = React.useState<MinimapItem[] | null>(null);
  const lastScrubIdRef = React.useRef<string | null>(null);

  const computedDisplayItems = React.useMemo(
    () => selectDisplayItems(items, activeId),
    [items, activeId]
  );
  // Freeze downsampled indices during active drag scrubbing so updating activeId never shifts dots mid-drag
  const displayItems = scrubbing && frozenDisplayItems ? frozenDisplayItems : computedDisplayItems;

  const resolveIndexFromClientY = React.useCallback(
    (clientY: number) => {
      const rail = railRef.current;
      if (!rail || displayItems.length === 0) return 0;
      const rect = rail.getBoundingClientRect();
      const ratio = Math.max(
        0,
        Math.min(1, (clientY - rect.top) / Math.max(1, rect.height))
      );
      return Math.min(displayItems.length - 1, Math.floor(ratio * displayItems.length));
    },
    [displayItems.length]
  );

  React.useEffect(() => {
    if (!scrubbing) return;

    const handleMove = (e: PointerEvent) => {
      const idx = resolveIndexFromClientY(e.clientY);
      setHoveredIdx(idx);
      const item = displayItems[idx];
      if (item && item.id !== lastScrubIdRef.current) {
        lastScrubIdRef.current = item.id;
        onJumpTo(item.id, false);
      }
    };

    const handleUp = (e: PointerEvent) => {
      setScrubbing(false);
      setFrozenDisplayItems(null);
      lastScrubIdRef.current = null;
      const rect = railRef.current?.getBoundingClientRect();
      const insideRail =
        rect &&
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!insideRail) {
        setHoveredIdx(null);
      }
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };
  }, [scrubbing, displayItems, resolveIndexFromClientY, onJumpTo]);

  if (displayItems.length < 2) return null;

  const previewItem = hoveredIdx !== null ? displayItems[hoveredIdx] ?? null : null;
  const previewTopPct =
    hoveredIdx !== null && displayItems.length > 0
      ? Math.max(8, Math.min(92, ((hoveredIdx + 0.5) / displayItems.length) * 100))
      : 50;

  return (
    <div
      className="pointer-events-none absolute top-4 bottom-4 left-2 z-20 flex items-center"
      aria-label="Conversation scroll navigation"
    >
      <div
        ref={railRef}
        onPointerMove={(e) => {
          const idx = resolveIndexFromClientY(e.clientY);
          setHoveredIdx(idx);
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          const idx = resolveIndexFromClientY(e.clientY);
          setHoveredIdx(idx);
          setFrozenDisplayItems(computedDisplayItems);
          setScrubbing(true);
          const item = computedDisplayItems[idx];
          if (item) {
            lastScrubIdRef.current = item.id;
            onJumpTo(item.id, false);
          }
        }}
        onPointerLeave={() => {
          if (!scrubbing) {
            setHoveredIdx(null);
          }
        }}
        className={cn(
          "pointer-events-auto relative flex max-h-full w-6 flex-col items-center justify-center gap-[7px] rounded-full py-2 select-none",
          scrubbing ? "cursor-grabbing" : "cursor-pointer"
        )}
      >
        <AnimatePresence>
          {previewItem && (
            <motion.div
              key="minimap-preview"
              {...presets.tooltip}
              style={{ top: `${previewTopPct}%` }}
              className="pointer-events-none absolute left-8 w-[224px] -translate-y-1/2 rounded-xl border border-foreground/[0.1] bg-card/95 px-2.5 py-2 shadow-[var(--elevation-floating)] backdrop-blur-md transition-[top] duration-120 ease-[var(--motion-ease-out)]"
            >
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
                <span>{previewItem.role === "user" ? "You" : "Bitter AI"}</span>
                <span className="tabular-nums">{previewItem.turnLabel}</span>
              </div>
              <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-foreground">
                {previewItem.preview || "(empty)"}
              </p>
            </motion.div>
          )}
        </AnimatePresence>

        {displayItems.map((item, idx) => {
          const isActive = item.id === activeId;
          const isHovered = idx === hoveredIdx;
          return (
            <button
              key={item.id}
              type="button"
              aria-label={`${item.role === "user" ? "You" : "Bitter AI"} ${item.turnLabel}`}
              onPointerEnter={() => setHoveredIdx(idx)}
              onClick={(e) => {
                // Pointer clicks already jump in parent onPointerDown; only handle keyboard activation here
                if (e.detail === 0) {
                  e.stopPropagation();
                  onJumpTo(item.id, false);
                }
              }}
              className="group flex w-full shrink-0 items-center justify-center border-0 bg-transparent py-[1px] focus-visible:outline-none"
            >
              <span
                className={cn(
                  "block w-[4.5px] rounded-full transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
                  isActive
                    ? "h-[18px] bg-neutral-400/75 dark:bg-neutral-400/65"
                    : isHovered
                      ? "h-[7px] bg-neutral-400/50 dark:bg-neutral-400/45"
                      : "h-[4.5px] bg-foreground/[0.16] group-hover:bg-neutral-400/45"
                )}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
