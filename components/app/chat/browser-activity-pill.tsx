"use client";

import * as React from "react";
import { AlertCircle, CheckCircle2, ChevronRight, Globe, PauseCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { VirtualBrowserToolItem } from "@/lib/types";

function formatShortHost(url?: string, fallback?: string): string {
  if (url) {
    try {
      const u = new URL(url);
      const pathPart = u.pathname && u.pathname !== "/" ? u.pathname.slice(0, 36) : "";
      return `${u.hostname}${pathPart}`;
    } catch {
      return url.slice(0, 48);
    }
  }
  return (fallback || "").slice(0, 48);
}

/**
 * Whisper-quiet collapsible monochrome timeline pill for Built-in Browser actions.
 * Keeps chat clean while making every autonomous browser step observable after reload.
 */
export function BrowserActivityPill({ items }: { items: VirtualBrowserToolItem[] }) {
  const [expanded, setExpanded] = React.useState(false);

  if (!items || items.length === 0) return null;

  const totalMs = items.reduce((acc, it) => acc + (it.durationMs ?? 0), 0);
  const errorCount = items.filter((it) => it.status === "error").length;
  const pausedCount = items.filter((it) => it.status === "paused").length;

  return (
    <div
      data-browser-timeline="true"
      className="w-full max-w-[460px] overflow-hidden rounded-[10px] border border-foreground/[0.08] bg-foreground/[0.02] dark:border-white/[0.07] dark:bg-white/[0.02]"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary/40 hover:text-foreground"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <Globe className="size-3.5 shrink-0 opacity-75" strokeWidth={1.6} />
          <span className="truncate font-medium text-foreground/85">
            Built-in Browser · {items.length} {items.length === 1 ? "action" : "actions"}
          </span>
          {pausedCount > 0 && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
              paused
            </span>
          )}
          {errorCount > 0 && (
            <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
              {errorCount} err
            </span>
          )}
        </span>

        <span className="flex shrink-0 items-center gap-1.5">
          {totalMs > 0 && (
            <span className="font-mono text-[10.5px] tabular-nums opacity-75">
              {(totalMs / 1000).toFixed(1)}s
            </span>
          )}
          <ChevronRight
            className={cn(
              "size-3 shrink-0 opacity-65 transition-transform duration-150",
              expanded && "rotate-90"
            )}
          />
        </span>
      </button>

      {expanded && (
        <div className="divide-y divide-border/50 border-t border-border/60 px-3 py-1">
          {items.map((it) => {
            const target = formatShortHost(it.url, it.label);
            return (
              <div
                key={it.id}
                className="flex flex-col gap-0.5 py-1.5 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {it.status === "error" ? (
                      <AlertCircle className="size-3 shrink-0 text-destructive" />
                    ) : it.status === "paused" ? (
                      <PauseCircle className="size-3 shrink-0 text-amber-600 dark:text-amber-400" />
                    ) : (
                      <CheckCircle2 className="size-3 shrink-0 text-muted-foreground/75" />
                    )}
                    <span className="shrink-0 font-mono text-[10.5px] text-foreground/85">
                      {it.action}
                    </span>
                    {target && (
                      <span className="truncate text-muted-foreground" title={it.url || it.label}>
                        {target}
                      </span>
                    )}
                  </span>
                  {typeof it.durationMs === "number" && (
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground/70">
                      {it.durationMs >= 1000
                        ? `${(it.durationMs / 1000).toFixed(1)}s`
                        : `${it.durationMs}ms`}
                    </span>
                  )}
                </div>
                {it.status === "error" && it.error && (
                  <p className="truncate pl-[18px] text-[10.5px] text-destructive/85" title={it.error}>
                    {it.error}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
