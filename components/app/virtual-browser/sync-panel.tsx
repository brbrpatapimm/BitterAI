"use client";

import * as React from "react";
import { ArrowLeft, Check, Globe, RefreshCw, Shield } from "lucide-react";
import { cn } from "@/lib/utils";
import { BrowserBrandLogo } from "./browser-logos";
import type { ClientBrowserId, ClientInstalledBrowser } from "./types";

interface SyncPanelProps {
  installedBrowsers: ClientInstalledBrowser[];
  loadingBrowsers: boolean;
  syncingBrowser: { id: ClientBrowserId | "isolated"; name: string } | null;
  error: string | null;
  canReturnToSession: boolean;
  onRefreshBrowsers: () => void;
  onSyncBrowser: (browser: ClientInstalledBrowser) => void;
  onLaunchIsolated: () => void;
  onReturnToSession: () => void;
}

export function VirtualBrowserSyncPanel({
  installedBrowsers,
  loadingBrowsers,
  syncingBrowser,
  error,
  canReturnToSession,
  onRefreshBrowsers,
  onSyncBrowser,
  onLaunchIsolated,
  onReturnToSession,
}: SyncPanelProps) {
  const [selectedId, setSelectedId] = React.useState<ClientBrowserId | null>(null);
  const [confirmRestartBrowser, setConfirmRestartBrowser] =
    React.useState<ClientInstalledBrowser | null>(null);

  React.useEffect(() => {
    if (installedBrowsers.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !installedBrowsers.some((b) => b.id === selectedId)) {
      setSelectedId(installedBrowsers[0]!.id);
    }
  }, [installedBrowsers, selectedId]);

  const selectedBrowser =
    installedBrowsers.find((b) => b.id === selectedId) ?? installedBrowsers[0] ?? null;

  const handlePrimaryClick = () => {
    if (!selectedBrowser) return;
    if (selectedBrowser.running) {
      setConfirmRestartBrowser(selectedBrowser);
      return;
    }
    onSyncBrowser(selectedBrowser);
  };

  if (syncingBrowser) {
    return (
      <div className="flex h-full flex-1 items-center justify-center bg-[var(--background)] p-6">
        <div className="w-full max-w-[340px] rounded-xl border border-foreground/[0.08] bg-[var(--card)] p-5 shadow-lg">
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-foreground/[0.08] bg-[var(--secondary)]">
              <BrowserBrandLogo browserId={syncingBrowser.id} size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium text-foreground">
                Syncing {syncingBrowser.name}...
              </div>
              <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                Connecting live two-way mirror
              </div>
            </div>
          </div>
          <div className="mt-4 h-1 w-full overflow-hidden rounded-full bg-foreground/[0.07]">
            <div className="h-full w-2/5 animate-pulse rounded-full bg-foreground/75" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full flex-1 flex-col items-center justify-center overflow-y-auto bg-[var(--background)] p-5">
      <div className="w-full max-w-[380px] rounded-xl border border-foreground/[0.08] bg-[var(--card)] p-5 shadow-sm">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-foreground">
              Sync browser
            </h2>
            <p className="mt-1 text-[12px] text-muted-foreground">
              Mirror an installed browser with non-disruptive live control.
            </p>
          </div>
          <div className="flex items-center gap-1">
            {canReturnToSession && (
              <button
                type="button"
                onClick={onReturnToSession}
                title="Back to active session"
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
              >
                <ArrowLeft className="size-3.5" />
                <span>Back</span>
              </button>
            )}
            <button
              type="button"
              onClick={onRefreshBrowsers}
              disabled={loadingBrowsers}
              aria-label="Refresh detected browsers"
              title="Refresh detected browsers"
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw className={cn("size-3.5", loadingBrowsers && "animate-spin")} />
            </button>
          </div>
        </div>

        <div className="mt-4 space-y-1.5">
          {loadingBrowsers && installedBrowsers.length === 0 ? (
            <div className="rounded-lg border border-foreground/[0.06] bg-[var(--secondary)]/60 px-3 py-5 text-center text-[12px] text-muted-foreground">
              Detecting installed browsers...
            </div>
          ) : installedBrowsers.length === 0 ? (
            <div className="rounded-lg border border-foreground/[0.06] bg-[var(--secondary)]/60 px-3 py-5 text-center text-[12px] text-muted-foreground">
              No supported Chromium browsers detected on this device.
            </div>
          ) : (
            installedBrowsers.map((browser) => {
              const isSelected = selectedBrowser?.id === browser.id;
              return (
                <button
                  key={browser.id}
                  type="button"
                  onClick={() => setSelectedId(browser.id)}
                  className={cn(
                    "flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none",
                    isSelected
                      ? "border-foreground/[0.18] bg-[var(--secondary)] text-foreground"
                      : "border-foreground/[0.06] bg-transparent text-foreground/85 hover:border-foreground/[0.12] hover:bg-foreground/[0.03]"
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <BrowserBrandLogo browserId={browser.id} size={18} className="shrink-0" />
                    <span className="truncate text-[12.5px] font-medium">{browser.name}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span
                        className={cn(
                          "size-1.5 rounded-full",
                          browser.running ? "bg-[#4cc38a]" : "bg-[#e5484d]"
                        )}
                      />
                      <span>{browser.running ? "Online" : "Installed"}</span>
                    </span>
                    {isSelected && <Check className="size-3.5 text-foreground/80" />}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-[#e5484d]/30 bg-[#e5484d]/10 px-3 py-2 text-[11.5px] leading-relaxed text-[#f87171]">
            {error}
          </div>
        )}

        <div className="mt-4 space-y-2">
          {selectedBrowser && (
            <button
              type="button"
              onClick={handlePrimaryClick}
              className="flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-primary px-3.5 text-[12.5px] font-medium text-primary-foreground transition-opacity hover:opacity-90 active:opacity-85"
            >
              <BrowserBrandLogo browserId={selectedBrowser.id} size={15} />
              <span>
                {selectedBrowser.running
                  ? `Sync ${selectedBrowser.name}`
                  : `Launch & Sync ${selectedBrowser.name}`}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={onLaunchIsolated}
            className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-foreground/[0.09] bg-transparent px-3 text-[12px] font-medium text-foreground/80 transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <Globe className="size-3.5 stroke-[1.6]" />
            <span>Open isolated browser</span>
          </button>
        </div>

        <div className="mt-3 flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
          <Shield className="size-3 shrink-0 stroke-[1.6]" />
          <span>Runs locally via DevTools Protocol without moving your OS cursor.</span>
        </div>
      </div>

      {confirmRestartBrowser && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Restart ${confirmRestartBrowser.name} to sync`}
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-[330px] rounded-xl border border-foreground/[0.1] bg-[var(--popover)] p-4 shadow-2xl">
            <div className="flex items-center gap-2.5">
              <BrowserBrandLogo browserId={confirmRestartBrowser.id} size={18} />
              <h3 className="text-[13px] font-semibold text-foreground">
                Restart {confirmRestartBrowser.name} to sync
              </h3>
            </div>
            <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
              {confirmRestartBrowser.name} will reopen once with your current tabs restored.
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmRestartBrowser(null)}
                className="inline-flex h-8 items-center rounded-lg border border-foreground/[0.09] px-3 text-[12px] font-medium text-foreground/80 transition-colors hover:bg-foreground/[0.06]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = confirmRestartBrowser;
                  setConfirmRestartBrowser(null);
                  onSyncBrowser(target);
                }}
                className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                Restart &amp; Sync
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
