"use client";

import * as React from "react";
import { Hand, Play, Square } from "lucide-react";
import type { ClientAiActivity } from "./types";

interface AiViewportOverlayProps {
  controlMode: "ai" | "manual";
  aiActivity: ClientAiActivity;
  cursorFrameBox?: { left: number; top: number; width: number; height: number };
  onTakeControl: () => void;
  onResumeAi: () => void;
  onStopAi: () => void;
}

export function VirtualBrowserAiOverlay({
  controlMode,
  aiActivity,
  cursorFrameBox,
  onTakeControl,
  onResumeAi,
  onStopAi,
}: AiViewportOverlayProps) {
  const isManual = controlMode === "manual";
  const isAiRunning = !isManual && aiActivity.active;

  const vw = Math.max(1, aiActivity.viewportWidth || 1280);
  const vh = Math.max(1, aiActivity.viewportHeight || 800);
  const relX = Math.max(0.02, Math.min(0.96, aiActivity.x / vw));
  const relY = Math.max(0.02, Math.min(0.95, aiActivity.y / vh));
  const cursorLeft = cursorFrameBox
    ? `${Math.round(cursorFrameBox.left + relX * cursorFrameBox.width)}px`
    : `${relX * 100}%`;
  const cursorTop = cursorFrameBox
    ? `${Math.round(cursorFrameBox.top + relY * cursorFrameBox.height)}px`
    : `${relY * 100}%`;

  const haloShadow = isManual
    ? "inset 0 0 0 2px rgba(234, 179, 8, 0.65)"
    : isAiRunning
      ? "inset 0 0 0 2px rgba(59, 130, 246, 0.72), inset 0 0 18px rgba(59, 130, 246, 0.14)"
      : "none";

  return (
    <>
      {haloShadow !== "none" && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 transition-shadow duration-200"
          style={{ boxShadow: haloShadow }}
        />
      )}

      {isAiRunning && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute z-20 will-change-transform"
          style={{
            left: cursorLeft,
            top: cursorTop,
            transition: "left 240ms cubic-bezier(0.22, 1, 0.36, 1), top 240ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        >
          <svg
            width="20"
            height="22"
            viewBox="0 0 20 22"
            fill="none"
            className="drop-shadow-[0_2px_6px_rgba(0,0,0,0.45)]"
          >
            <path
              d="M2.5 2L17.5 11.2L10.4 12.6L7.4 19.2L2.5 2Z"
              fill="#111214"
              stroke="#FFFFFF"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          </svg>
          <span className="absolute top-4 left-4 inline-flex items-center whitespace-nowrap rounded-full border border-white/[0.14] bg-[#111214]/92 px-2 py-0.5 text-[10.5px] font-medium tracking-[0.01em] text-white shadow-md backdrop-blur-sm">
            {aiActivity.status}
          </span>
        </div>
      )}

      {(isAiRunning || isManual) && (
        <div className="pointer-events-none absolute right-0 bottom-3 left-0 z-20 flex justify-center px-3">
          <div className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-white/[0.12] bg-[#111214]/90 px-3 py-1.5 text-[11.5px] text-white/90 shadow-xl backdrop-blur-md">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <span
                className={
                  isManual
                    ? "size-1.5 rounded-full bg-amber-400"
                    : "size-1.5 animate-pulse rounded-full bg-blue-400"
                }
              />
              <span>{isManual ? "Manual" : aiActivity.status}</span>
            </span>

            <span className="h-3 w-px bg-white/[0.14]" />

            {isManual ? (
              <button
                type="button"
                onClick={onResumeAi}
                className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium text-white/90 transition-colors hover:bg-white/[0.1]"
              >
                <Play className="size-3" />
                <span>Resume</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onTakeControl}
                  className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium text-white/90 transition-colors hover:bg-white/[0.1]"
                >
                  <Hand className="size-3" />
                  <span>Take control</span>
                </button>
                <button
                  type="button"
                  onClick={onStopAi}
                  aria-label="Stop autonomous control"
                  className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium text-white/75 transition-colors hover:bg-white/[0.1] hover:text-white"
                >
                  <Square className="size-2.5 fill-current" />
                  <span>Stop</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
