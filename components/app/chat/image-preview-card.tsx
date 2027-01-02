"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Maximize2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { springs } from "@/lib/motion";
import type { ImagePreviewItem } from "@/lib/types";

function getSafeTitle(item: ImagePreviewItem): string {
  const raw = typeof item.title === "string" ? item.title.trim() : "";
  return raw || "Screenshot";
}

function downloadPreviewImage(item: ImagePreviewItem): void {
  if (!item.dataUrl.startsWith("data:image/")) return;
  const ext = item.dataUrl.startsWith("data:image/png") ? "png" : "jpg";
  const safeName =
    getSafeTitle(item)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "screenshot";
  const a = document.createElement("a");
  a.href = item.dataUrl;
  a.download = `${safeName}.${ext}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

/**
 * Copies any dataUrl screenshot (PNG or JPEG) cleanly into the OS clipboard as image/png
 * so pasting directly into Discord, Docs, or GitHub works on Windows WebView2 & Chromium.
 */
async function copyPreviewImageToClipboard(dataUrl: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    return false;
  }
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = dataUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width || 1;
    canvas.height = img.naturalHeight || img.height || 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0);
    const pngBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/png")
    );
    if (!pngBlob) return false;
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
    return true;
  } catch {
    return false;
  }
}

function ImageLightbox({
  items,
  activeIndex,
  onSelectIndex,
  onClose,
}: {
  items: ImagePreviewItem[];
  activeIndex: number;
  onSelectIndex: (idx: number) => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);
  const activeIndexRef = React.useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const current = items[activeIndex] ?? items[0];
  const hasMultiple = items.length > 1;

  const clearCopyTimer = React.useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  React.useEffect(() => clearCopyTimer, [clearCopyTimer]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (hasMultiple && e.key === "ArrowLeft") {
        e.preventDefault();
        onSelectIndex((activeIndex - 1 + items.length) % items.length);
      } else if (hasMultiple && e.key === "ArrowRight") {
        e.preventDefault();
        onSelectIndex((activeIndex + 1) % items.length);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeIndex, hasMultiple, items.length, onClose, onSelectIndex]);

  React.useEffect(() => {
    clearCopyTimer();
    setCopied(false);
  }, [activeIndex, clearCopyTimer]);

  if (!current) return null;
  const title = getSafeTitle(current);

  const handleCopy = async () => {
    const startedIndex = activeIndex;
    const ok = await copyPreviewImageToClipboard(current.dataUrl);
    if (ok && activeIndexRef.current === startedIndex) {
      clearCopyTimer();
      setCopied(true);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    }
  };

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-bitter-modal-overlay="true"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/82 p-5 backdrop-blur-md"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.97 }}
        transition={springs.snappy}
        onClick={(e) => e.stopPropagation()}
        className="relative flex max-h-[92vh] max-w-[92vw] flex-col overflow-hidden rounded-2xl border border-white/[0.12] bg-[#121216] shadow-2xl"
      >
        <div className="flex items-center justify-between gap-4 border-b border-white/[0.08] px-4 py-2.5 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-medium text-white/95">{title}</span>
            {current.subtitle && (
              <span className="hidden truncate text-[11px] text-white/50 sm:inline">
                · {current.subtitle}
              </span>
            )}
            {current.width && current.height && (
              <span className="hidden font-mono text-[10.5px] tabular-nums text-white/40 md:inline">
                {current.width}×{current.height}
              </span>
            )}
            {hasMultiple && (
              <span className="rounded-full bg-white/[0.07] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-white/65">
                {activeIndex + 1} / {items.length}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.05] px-2.5 text-[11.5px] font-medium text-white/85 transition-colors hover:border-white/[0.2] hover:bg-white/[0.1] hover:text-white"
            >
              {copied ? (
                <Check className="size-3.5 shrink-0 text-emerald-400" strokeWidth={2} />
              ) : (
                <Copy className="size-3.5 shrink-0" strokeWidth={1.75} />
              )}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
            <button
              type="button"
              onClick={() => downloadPreviewImage(current)}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.05] px-2.5 text-[11.5px] font-medium text-white/85 transition-colors hover:border-white/[0.2] hover:bg-white/[0.1] hover:text-white"
            >
              <Download className="size-3.5 shrink-0" strokeWidth={1.75} />
              <span>Download</span>
            </button>
            <button
              type="button"
              aria-label="Close preview"
              title="Close (Esc)"
              onClick={onClose}
              className="inline-flex size-7 items-center justify-center rounded-lg border border-white/[0.1] bg-white/[0.05] text-white/75 transition-colors hover:border-white/[0.2] hover:bg-white/[0.1] hover:text-white"
            >
              <X className="size-3.5 shrink-0" strokeWidth={1.85} />
            </button>
          </div>
        </div>

        <div className="relative flex items-center justify-center overflow-auto bg-[#0a0a0d] p-3">
          {hasMultiple && (
            <button
              type="button"
              aria-label="Previous screenshot"
              onClick={() => onSelectIndex((activeIndex - 1 + items.length) % items.length)}
              className="absolute left-4 z-10 inline-flex size-8 items-center justify-center rounded-full border border-white/[0.14] bg-[#141418]/85 text-white/85 backdrop-blur-md transition-colors hover:border-white/[0.26] hover:bg-[#1c1c22] hover:text-white"
            >
              <ChevronLeft className="size-4" strokeWidth={1.85} />
            </button>
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={current.dataUrl}
            alt={title}
            className="max-h-[80vh] max-w-[88vw] rounded-lg object-contain"
          />
          {hasMultiple && (
            <button
              type="button"
              aria-label="Next screenshot"
              onClick={() => onSelectIndex((activeIndex + 1) % items.length)}
              className="absolute right-4 z-10 inline-flex size-8 items-center justify-center rounded-full border border-white/[0.14] bg-[#141418]/85 text-white/85 backdrop-blur-md transition-colors hover:border-white/[0.26] hover:bg-[#1c1c22] hover:text-white"
            >
              <ChevronRight className="size-4" strokeWidth={1.85} />
            </button>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}

function FramelessShotTile({
  item,
  compact,
  indexLabel,
  onOpen,
}: {
  item: ImagePreviewItem;
  compact: boolean;
  indexLabel?: string;
  onOpen: () => void;
}) {
  const [copied, setCopied] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);
  const mountedRef = React.useRef(true);
  const title = getSafeTitle(item);
  const caption = item.subtitle || title;

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const ok = await copyPreviewImageToClipboard(item.dataUrl);
    if (ok && mountedRef.current) {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      setCopied(true);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopied(false);
      }, 1800);
    }
  };

  const handleDownload = (e: React.MouseEvent) => {
    e.stopPropagation();
    downloadPreviewImage(item);
  };

  return (
    <div className={cn("min-w-0", compact ? "w-full" : "w-full max-w-[440px]")}>
      <div
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpen();
          }
        }}
        title="Click to inspect full screenshot"
        className={cn(
          "group relative w-full cursor-zoom-in overflow-hidden border border-foreground/[0.09] bg-[#121317] transition-colors duration-150 hover:border-foreground/[0.2] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground/25",
          compact ? "h-[136px] rounded-[10px]" : "h-[232px] rounded-xl"
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={item.dataUrl}
          alt={title}
          className="h-full w-full object-cover object-top transition-transform duration-200 ease-out group-hover:scale-[1.012]"
        />

        {/* Hover Glass Actions (Ref 01) — crisp Lucide icons, soft translucent backdrop */}
        <div
          className={cn(
            "absolute top-2.5 right-2.5 flex items-center gap-1 transition-all duration-150",
            "opacity-0 translate-y-[-2px] group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100"
          )}
        >
          <button
            type="button"
            aria-label="Copy screenshot"
            title={copied ? "Copied" : "Copy image"}
            onClick={(e) => void handleCopy(e)}
            className="inline-flex h-[26px] items-center gap-1 rounded-lg border border-white/[0.14] bg-[#0e0e12]/80 px-2 text-[11px] font-medium text-white/90 backdrop-blur-md transition-colors hover:border-white/[0.24] hover:bg-[#1a1a22]/92 hover:text-white"
          >
            {copied ? (
              <Check className="size-3 shrink-0 text-emerald-400" strokeWidth={2} />
            ) : (
              <Copy className="size-3 shrink-0" strokeWidth={1.75} />
            )}
            {!compact && <span>{copied ? "Copied" : "Copy"}</span>}
          </button>

          <button
            type="button"
            aria-label="Download screenshot"
            title="Download image"
            onClick={handleDownload}
            className="inline-flex size-[26px] items-center justify-center rounded-lg border border-white/[0.14] bg-[#0e0e12]/80 text-white/85 backdrop-blur-md transition-colors hover:border-white/[0.24] hover:bg-[#1a1a22]/92 hover:text-white"
          >
            <Download className="size-3 shrink-0" strokeWidth={1.75} />
          </button>

          <button
            type="button"
            aria-label="Expand full view"
            title="Expand full view"
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
            className="inline-flex size-[26px] items-center justify-center rounded-lg border border-white/[0.14] bg-[#0e0e12]/80 text-white/85 backdrop-blur-md transition-colors hover:border-white/[0.24] hover:bg-[#1a1a22]/92 hover:text-white"
          >
            <Maximize2 className="size-3 shrink-0" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5 text-[11.5px] text-muted-foreground">
        <span className="truncate">{caption}</span>
        {indexLabel ? (
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground/70">
            {indexLabel}
          </span>
        ) : item.width && item.height ? (
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground/70">
            {item.width}×{item.height}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Ref 01 — Frameless Soft Card + Hover Glass Actions.
 * Automatically renders a clean single preview (max-w-440px) or a sleek 2-3 column strip
 * when multiple screenshots are captured in the same turn, with an airspace-safe Lightbox.
 */
export function ImagePreviewGallery({ items }: { items: ImagePreviewItem[] }) {
  const [lightboxIndex, setLightboxIndex] = React.useState<number | null>(null);
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  if (!items || items.length === 0) return null;
  const isMulti = items.length > 1;

  return (
    <>
      <div
        className={cn(
          isMulti
            ? items.length === 2
              ? "grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              : "grid grid-cols-2 gap-2.5 sm:grid-cols-3"
            : "flex flex-col"
        )}
      >
        {items.map((item, idx) => (
          <FramelessShotTile
            key={item.id}
            item={item}
            compact={isMulti}
            indexLabel={isMulti ? `${idx + 1}/${items.length}` : undefined}
            onOpen={() => setLightboxIndex(idx)}
          />
        ))}
      </div>

      {mounted &&
        createPortal(
          <AnimatePresence>
            {lightboxIndex !== null && (
              <ImageLightbox
                items={items}
                activeIndex={lightboxIndex}
                onSelectIndex={setLightboxIndex}
                onClose={() => setLightboxIndex(null)}
              />
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
}

export function ImagePreviewCard({ item }: { item: ImagePreviewItem }) {
  return <ImagePreviewGallery items={[item]} />;
}
