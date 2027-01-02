"use client";

import * as React from "react";
import { ArrowLeft, Hand, Loader2, Play, RefreshCw, RotateCcw, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { BrowserBrandLogo } from "./browser-logos";
import type {
  ClientInstalledBrowser,
  ClientLastCookieSync,
  ClientV20PromptState,
} from "./types";

interface SyncButtonProps {
  open: boolean;
  syncingBrowser: ClientInstalledBrowser | null;
  lastCookieSync: ClientLastCookieSync | null;
  onToggle: () => void;
}

export function VirtualBrowserSyncButton({
  open,
  syncingBrowser,
  lastCookieSync,
  onToggle,
}: SyncButtonProps) {
  const isSyncing = Boolean(syncingBrowser);
  const isSynced = Boolean(lastCookieSync && !isSyncing);

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      title={
        lastCookieSync
          ? `Cookies synced from ${lastCookieSync.browserName} (${lastCookieSync.count})`
          : "Sync login cookies from a local browser"
      }
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-medium transition-colors focus-visible:outline-none",
        isSynced
          ? "border-[#4cc38a]/35 bg-[#4cc38a]/12 text-[#d1fae5] hover:bg-[#4cc38a]/18"
          : open
            ? "border-white/[0.22] bg-white/[0.12] text-white"
            : "border-white/[0.12] bg-white/[0.06] text-white/90 hover:border-white/[0.2] hover:bg-white/[0.11]"
      )}
    >
      {isSyncing ? (
        <>
          <Loader2 className="size-3 shrink-0 animate-spin" />
          <span>Syncing...</span>
        </>
      ) : isSynced && lastCookieSync ? (
        <>
          <BrowserBrandLogo browserId={lastCookieSync.browserId} size={13} className="shrink-0" />
          <span>Synced</span>
        </>
      ) : (
        <>
          <RefreshCw className="size-3 shrink-0 stroke-[1.8]" />
          <span>Sync</span>
        </>
      )}
    </button>
  );
}

interface SyncCookiesTrayProps {
  installedBrowsers: ClientInstalledBrowser[];
  loadingBrowsers: boolean;
  syncingBrowser: ClientInstalledBrowser | null;
  lastCookieSync: ClientLastCookieSync | null;
  v20Prompt: ClientV20PromptState | null;
  syncError: string | null;
  controlMode: "ai" | "manual";
  onClose: () => void;
  onRefreshBrowsers: () => void;
  onSyncCookies: (browser: ClientInstalledBrowser, allowRelaunch: boolean) => void;
  onDismissV20: () => void;
  onSignInDirectly: () => void;
  onClearCookies: () => void;
  onToggleControlMode: () => void;
  onRestartBrowser: () => void;
}

/**
 * Airspace-safe inline Sync Cookies tray rendered directly below the browser toolbar.
 * Pushing the browser stage down prevents native WebView2 HWND overlap on Windows.
 */
export function VirtualBrowserSyncTray({
  installedBrowsers,
  loadingBrowsers,
  syncingBrowser,
  lastCookieSync,
  v20Prompt,
  syncError,
  controlMode,
  onClose,
  onRefreshBrowsers,
  onSyncCookies,
  onDismissV20,
  onSignInDirectly,
  onClearCookies,
  onToggleControlMode,
  onRestartBrowser,
}: SyncCookiesTrayProps) {
  const isSyncing = Boolean(syncingBrowser);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      role="region"
      aria-label="Sync browser cookies"
      className="shrink-0 border-b border-white/[0.08] bg-[#18191d] px-3 py-2.5 text-white"
    >
      {v20Prompt ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <button
                type="button"
                onClick={onDismissV20}
                aria-label="Back to browsers"
                className="inline-flex size-5 items-center justify-center rounded text-white/60 hover:bg-white/[0.08] hover:text-white"
              >
                <ArrowLeft className="size-3" />
              </button>
              <span className="truncate text-[12px] font-semibold text-white">
                Sync cookies · {v20Prompt.browser.name}
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close sync panel"
              className="inline-flex size-5 items-center justify-center rounded text-white/55 hover:bg-white/[0.08] hover:text-white"
            >
              <X className="size-3" />
            </button>
          </div>

          <div className="rounded-lg border border-amber-400/25 bg-amber-400/[0.07] px-2.5 py-2 text-[11.5px] leading-relaxed text-white/85">
            {v20Prompt.reason === "file_locked"
              ? `${v20Prompt.browser.name} is locking its cookies database. Relaunch it briefly (tabs restored) to import login cookies, or sign in directly here.`
              : `${v20Prompt.browser.name} protects cookies with Windows v20 encryption. Relaunch it briefly (tabs restored) to import login cookies, or sign in directly here.`}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={isSyncing}
              onClick={() => onSyncCookies(v20Prompt.browser, true)}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-white px-3 text-[11.5px] font-medium text-[#111214] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {isSyncing ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <BrowserBrandLogo browserId={v20Prompt.browser.id} size={14} className="shrink-0" />
              )}
              <span className="truncate">Relaunch {v20Prompt.browser.name} &amp; sync</span>
            </button>
            <button
              type="button"
              disabled={isSyncing}
              onClick={() => {
                onDismissV20();
                onClose();
                onSignInDirectly();
              }}
              className="inline-flex h-8 items-center justify-center rounded-lg border border-white/[0.12] bg-white/[0.04] px-2.5 text-[11px] font-medium text-white/80 transition-colors hover:bg-white/[0.08] hover:text-white"
            >
              Sign in directly in Virtual Browser
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-semibold text-white">Sync cookies</span>
                {lastCookieSync && (
                  <span className="truncate text-[10.5px] text-[#86efac]">
                    {lastCookieSync.count} from {lastCookieSync.browserName}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-white/55">
                1-click import login sessions into Bitter Browser.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={onRefreshBrowsers}
                disabled={loadingBrowsers}
                aria-label="Refresh installed browsers"
                title="Refresh installed browsers"
                className="inline-flex size-6 items-center justify-center rounded-md text-white/60 transition-colors hover:bg-white/[0.08] hover:text-white disabled:opacity-50"
              >
                <RefreshCw className={cn("size-3", loadingBrowsers && "animate-spin")} />
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close sync panel"
                title="Close"
                className="inline-flex size-6 items-center justify-center rounded-md text-white/60 transition-colors hover:bg-white/[0.08] hover:text-white"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {loadingBrowsers && installedBrowsers.length === 0 ? (
              <div className="col-span-full rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-2.5 text-center text-[11.5px] text-white/60">
                Detecting local browsers...
              </div>
            ) : installedBrowsers.length === 0 ? (
              <div className="col-span-full rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-2.5 text-center text-[11.5px] text-white/60">
                No local Chromium browsers found.
              </div>
            ) : (
              installedBrowsers.map((browser) => {
                const rowSyncing = syncingBrowser?.id === browser.id;
                return (
                  <button
                    key={browser.id}
                    type="button"
                    disabled={isSyncing}
                    onClick={() => onSyncCookies(browser, false)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-2 text-left transition-colors hover:border-white/[0.18] hover:bg-white/[0.07] disabled:opacity-60"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {rowSyncing ? (
                        <Loader2 className="size-4 shrink-0 animate-spin text-white/65" />
                      ) : (
                        <BrowserBrandLogo browserId={browser.id} size={16} className="shrink-0" />
                      )}
                      <span className="truncate text-[12px] font-medium text-white">
                        {browser.name}
                      </span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1.5 text-[10.5px] text-white/60">
                      <span
                        className={cn(
                          "size-1.5 rounded-full",
                          browser.running ? "bg-[#4cc38a]" : "bg-[#e5484d]"
                        )}
                      />
                      <span>{browser.running ? "Online" : "Installed"}</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {syncError && (
            <div className="rounded-lg border border-[#e5484d]/30 bg-[#e5484d]/10 px-2.5 py-1.5 text-[11px] leading-snug text-[#f87171]">
              {syncError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-white/[0.08] pt-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onClearCookies();
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-white/65 transition-colors hover:bg-white/[0.08] hover:text-white"
            >
              <Trash2 className="size-3" />
              <span>Clear cookies</span>
            </button>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onToggleControlMode();
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-white/65 transition-colors hover:bg-white/[0.08] hover:text-white"
              >
                {controlMode === "manual" ? (
                  <>
                    <Play className="size-3" />
                    <span>Resume AI</span>
                  </>
                ) : (
                  <>
                    <Hand className="size-3" />
                    <span>Take control</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRestartBrowser();
                }}
                title="Reset Browser tabs"
                aria-label="Reset Browser tabs"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-white/65 transition-colors hover:bg-white/[0.08] hover:text-white"
              >
                <RotateCcw className="size-3" />
                <span>Reset</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
