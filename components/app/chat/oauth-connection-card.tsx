"use client";

import * as React from "react";
import { Check, ExternalLink, KeyRound, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BrandAvatar } from "@/components/ui/tabler-icons";
import { openExternalUrl, openInAppBrowser } from "@/lib/tauri";
import type { OAuthConnectionCardItem } from "@/lib/types";

type CardPhase = "idle" | "starting" | "waiting" | "manual" | "connected" | "error";

interface ActiveCardFlow {
  state: string;
  authUrl: string;
  startedAt: number;
  resolvedServerId?: string;
}

const activeCardFlows = new Map<string, ActiveCardFlow>();

function normalizeUrlForMatch(raw?: string | null): string {
  if (!raw) return "";
  try {
    const u = new URL(raw.trim());
    return `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/, "") || "/"}`;
  } catch {
    return raw.trim().replace(/\/+$/, "").toLowerCase();
  }
}

interface OAuthConnectionCardProps {
  item: OAuthConnectionCardItem;
  onConnected?: (connectionId: string, name: string) => void;
}

export function OAuthConnectionCard({ item, onConnected }: OAuthConnectionCardProps) {
  const restoredFlow = activeCardFlows.get(item.id);
  const [phase, setPhase] = React.useState<CardPhase>(() => {
    if (item.status === "connected") return "connected";
    if (restoredFlow) return "waiting";
    if (item.needsManualConfig) return "manual";
    return "idle";
  });
  const [errorText, setErrorText] = React.useState<string | null>(null);
  const [activeAuthUrl, setActiveAuthUrl] = React.useState<string | null>(
    restoredFlow?.authUrl ?? null
  );
  const [dismissed, setDismissed] = React.useState(item.status === "dismissed");
  const [needsManualEndpoints, setNeedsManualEndpoints] = React.useState(
    Boolean(item.needsManualConfig)
  );
  const [resolvedServerId, setResolvedServerId] = React.useState<string | undefined>(
    restoredFlow?.resolvedServerId ?? item.mcpServerId
  );

  const [clientId, setClientId] = React.useState("");
  const [clientSecret, setClientSecret] = React.useState("");
  const [authEndpoint, setAuthEndpoint] = React.useState("");
  const [tokenEndpoint, setTokenEndpoint] = React.useState("");

  const mountedRef = React.useRef(true);
  const pollTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const pollInFlightRef = React.useRef(false);
  const activeStateRef = React.useRef<string | null>(restoredFlow?.state ?? null);
  const finishedStateRef = React.useRef<string | null>(null);

  const stopPolling = React.useCallback((clearActiveMap = true) => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    pollInFlightRef.current = false;
    activeStateRef.current = null;
    if (clearActiveMap) activeCardFlows.delete(item.id);
  }, [item.id]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Stop local interval on unmount; keep activeCardFlows entry so live-to-persisted remount resumes cleanly
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      pollInFlightRef.current = false;
    };
  }, []);

  const finishSuccess = React.useCallback(
    async (connectionId: string, completedState?: string, mcpIdOverride?: string) => {
      if (completedState && finishedStateRef.current === completedState) return;
      if (completedState) finishedStateRef.current = completedState;
      stopPolling(true);
      if (mountedRef.current) {
        setPhase("connected");
        setErrorText(null);
      }
      const targetServerId = mcpIdOverride || resolvedServerId || item.mcpServerId;
      if (item.connectionKind === "mcp" && targetServerId) {
        await fetch("/api/customizations/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "test", id: targetServerId }),
        }).catch(() => null);
      }
      if (typeof window !== "undefined") {
        const detail = { connectionId, name: item.name, mcpServerId: targetServerId };
        window.dispatchEvent(new CustomEvent("bitter:oauth_connected", { detail }));
        window.dispatchEvent(new CustomEvent("bitter:oauth_changed", { detail }));
      }
      toast.success(`${item.name} connected`);
      onConnected?.(connectionId, item.name);
    },
    [item.connectionKind, item.mcpServerId, item.name, onConnected, resolvedServerId, stopPolling]
  );

  // Sync persisted status on mount and when another view completes OAuth for the same service
  React.useEffect(() => {
    let cancelled = false;
    const targetNorm = normalizeUrlForMatch(item.resourceUrl);

    const syncFromVault = async () => {
      try {
        const res = await fetch("/api/oauth/status", { cache: "no-store" });
        if (!res.ok || cancelled || !mountedRef.current) return;
        const data = (await res.json()) as {
          connections?: Array<{
            id: string;
            status: string;
            mcpServerId?: string;
            resourceUrl?: string;
          }>;
        };
        const matched = (data.connections ?? []).find(
          (c) =>
            (item.connectionId && c.id === item.connectionId) ||
            (item.mcpServerId && c.mcpServerId === item.mcpServerId) ||
            (targetNorm && normalizeUrlForMatch(c.resourceUrl) === targetNorm)
        );
        if (matched?.status === "connected" && !activeStateRef.current) {
          setPhase("connected");
        }
      } catch {
        // Non-fatal initial sync
      }
    };

    void syncFromVault();
    const onVaultEvent = () => void syncFromVault();
    window.addEventListener("bitter:oauth_connected", onVaultEvent);
    window.addEventListener("bitter:oauth_changed", onVaultEvent);
    return () => {
      cancelled = true;
      window.removeEventListener("bitter:oauth_connected", onVaultEvent);
      window.removeEventListener("bitter:oauth_changed", onVaultEvent);
    };
  }, [item.connectionId, item.mcpServerId, item.resourceUrl]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const data = ev.data as {
        type?: string;
        ok?: boolean;
        state?: string | null;
        connectionId?: string | null;
        error?: string | null;
      } | null;
      if (data?.type !== "bitter:oauth_complete" || !activeStateRef.current) return;
      if (!data.state || data.state !== activeStateRef.current) return;
      if (data.ok && data.connectionId) {
        void finishSuccess(data.connectionId, data.state);
      } else if (!data.ok) {
        stopPolling(true);
        if (mountedRef.current) {
          setPhase("error");
          setErrorText(data.error || "Sign-in was cancelled or failed.");
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [finishSuccess, stopPolling]);

  const startPollingState = React.useCallback(
    (state: string, startedAt = Date.now(), mcpIdOverride?: string) => {
      stopPolling(false);
      if (!mountedRef.current) return;
      activeStateRef.current = state;
      pollTimerRef.current = setInterval(async () => {
        if (!mountedRef.current || activeStateRef.current !== state) {
          stopPolling(false);
          return;
        }
        if (Date.now() - startedAt > 180_000) {
          stopPolling(true);
          setPhase("error");
          setErrorText("Sign-in timed out. Click retry to open the browser again.");
          return;
        }
        if (pollInFlightRef.current) return;
        pollInFlightRef.current = true;
        try {
          const res = await fetch(
            `/api/oauth/status?state=${encodeURIComponent(state)}`,
            { cache: "no-store" }
          );
          if (!res.ok || !mountedRef.current || activeStateRef.current !== state) return;
          const data = (await res.json()) as {
            flowStatus?: string;
            connection?: { id: string } | null;
            error?: string | null;
          };
          if (!mountedRef.current || activeStateRef.current !== state) return;
          if (data.flowStatus === "connected" && data.connection?.id) {
            await finishSuccess(data.connection.id, state, mcpIdOverride);
          } else if (data.flowStatus === "error" || data.flowStatus === "unknown") {
            stopPolling(true);
            setPhase("error");
            setErrorText(
              data.error ||
                (data.flowStatus === "unknown"
                  ? "OAuth session expired. Click Sign in to try again."
                  : "OAuth sign-in failed.")
            );
          }
        } catch {
          // Transient polling error; retry on next tick
        } finally {
          pollInFlightRef.current = false;
        }
      }, 1200);
    },
    [finishSuccess, stopPolling]
  );

  // Resume active polling automatically after live-to-persisted remount
  React.useEffect(() => {
    const flow = activeCardFlows.get(item.id);
    if (flow && !pollTimerRef.current) {
      startPollingState(flow.state, flow.startedAt, flow.resolvedServerId);
    }
  }, [item.id, startPollingState]);

  const handleStartSignIn = async (useManualInputs = false) => {
    if (useManualInputs && !clientId.trim()) {
      setErrorText("Client ID is required for manual OAuth sign-in.");
      return;
    }
    setPhase("starting");
    setErrorText(null);
    try {
      let effectiveMcpServerId = resolvedServerId || item.mcpServerId;

      if (item.connectionKind === "mcp" && item.mode !== "reconnect") {
        const upsertRes = await fetch("/api/customizations/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "upsert",
            id: effectiveMcpServerId,
            name: item.name,
            transport: "http",
            url: item.resourceUrl,
            avatarUrl: item.brandIconUrl,
            enabled: true,
          }),
        });
        if (upsertRes.ok) {
          const upsertData = (await upsertRes.json().catch(() => null)) as {
            servers?: Array<{ id: string; url?: string }>;
          } | null;
          const targetNorm = normalizeUrlForMatch(item.resourceUrl);
          const savedSrv = upsertData?.servers?.find(
            (s) =>
              (effectiveMcpServerId && s.id === effectiveMcpServerId) ||
              normalizeUrlForMatch(s.url) === targetNorm
          );
          if (savedSrv?.id) {
            effectiveMcpServerId = savedSrv.id;
            if (mountedRef.current) setResolvedServerId(savedSrv.id);
          }
        }
      }

      const startRes = await fetch("/api/oauth/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resourceUrl: item.resourceUrl,
          name: item.name,
          kind: item.connectionKind,
          connectionId: item.connectionId,
          mcpServerId: effectiveMcpServerId,
          scope: item.scopes?.join(" "),
          brandIconUrl: item.brandIconUrl,
          wwwAuthenticate: item.wwwAuthenticate,
          ...(useManualInputs && clientId.trim() ? { clientId: clientId.trim() } : {}),
          ...(useManualInputs && clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
          ...(useManualInputs && authEndpoint.trim()
            ? { authorizationEndpoint: authEndpoint.trim() }
            : {}),
          ...(useManualInputs && tokenEndpoint.trim()
            ? { tokenEndpoint: tokenEndpoint.trim() }
            : {}),
        }),
      });

      const data = (await startRes.json()) as {
        ok?: boolean;
        state?: string;
        authorizationUrl?: string;
        needsManualConfig?: boolean;
        error?: string;
      };

      if (!mountedRef.current) return;

      if (!data.ok || !data.authorizationUrl || !data.state) {
        if (data.needsManualConfig || useManualInputs) {
          if (data.error && /discover|endpoint/i.test(data.error)) {
            setNeedsManualEndpoints(true);
          }
          setPhase("manual");
          setErrorText(data.error || "Enter OAuth Client ID to continue.");
          return;
        }
        setPhase("error");
        setErrorText(data.error || "Could not start OAuth sign-in.");
        return;
      }

      const startedAt = Date.now();
      activeCardFlows.set(item.id, {
        state: data.state,
        authUrl: data.authorizationUrl,
        startedAt,
        resolvedServerId: effectiveMcpServerId,
      });
      setActiveAuthUrl(data.authorizationUrl);
      setPhase("waiting");
      startPollingState(data.state, startedAt, effectiveMcpServerId);

      const opened = await openInAppBrowser({
        url: data.authorizationUrl,
        title: `Sign in — ${item.name}`,
        windowKey: `oauth_${effectiveMcpServerId || item.id}`,
      });
      if (!opened.ok && mountedRef.current) {
        setErrorText("Browser popup was blocked. Click Open in system browser below.");
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setPhase(useManualInputs ? "manual" : "error");
      setErrorText(err instanceof Error ? err.message : "Failed to initiate sign-in.");
    }
  };

  if (dismissed) return null;

  const isConnected = phase === "connected";
  const isBusy = phase === "starting" || phase === "waiting";

  return (
    <div className="my-2.5 overflow-hidden rounded-2xl border border-border bg-card/90 shadow-lg backdrop-blur-md">
      <div className="space-y-3.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative flex items-center gap-2">
              <div className="flex size-9 items-center justify-center rounded-xl bg-foreground text-xs font-bold text-background shadow-sm">
                B
              </div>
              <div className="relative h-0.5 w-8 overflow-hidden rounded-full bg-border">
                <div
                  className={
                    isConnected
                      ? "h-full w-full bg-positive transition-all duration-300"
                      : isBusy
                        ? "h-full w-1/2 animate-pulse bg-[var(--action-accent)]"
                        : "h-full w-0"
                  }
                />
              </div>
              <BrandAvatar src={item.brandIconUrl} name={item.name} size="md" />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-[13.5px] font-medium text-foreground">
                  {item.name}
                </span>
                <span className="rounded-full border border-border bg-secondary/70 px-2 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">
                  {item.connectionKind}
                </span>
                {isConnected ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-positive/30 bg-positive/10 px-2 py-0.5 text-[10.5px] font-medium text-positive">
                    <Check className="size-3" />
                    Connected
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/60 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {item.protocolLabel || "OAuth 2.0 · PKCE"}
                  </span>
                )}
              </div>
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {item.resourceUrl}
              </p>
            </div>
          </div>
        </div>

        {item.reason && (
          <p className="text-xs text-text-secondary">{item.reason}</p>
        )}

        {item.scopes && item.scopes.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {item.scopes.map((scope) => (
              <span
                key={scope}
                className="rounded-md border border-border bg-background/70 px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground"
              >
                {scope}
              </span>
            ))}
          </div>
        )}

        {phase === "manual" && (
          <div className="space-y-2 rounded-xl border border-border bg-background/60 p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <KeyRound className="size-3.5 text-muted-foreground" />
              <span>Manual OAuth credentials</span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="Client ID (required)"
                className="h-8 font-mono text-xs"
              />
              <Input
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder="Client Secret (optional)"
                className="h-8 font-mono text-xs"
              />
              {needsManualEndpoints && (
                <>
                  <Input
                    value={authEndpoint}
                    onChange={(e) => setAuthEndpoint(e.target.value)}
                    placeholder="Authorization URL (https://...)"
                    className="h-8 font-mono text-xs"
                  />
                  <Input
                    value={tokenEndpoint}
                    onChange={(e) => setTokenEndpoint(e.target.value)}
                    placeholder="Token URL (https://...)"
                    className="h-8 font-mono text-xs"
                  />
                </>
              )}
            </div>
          </div>
        )}

        {errorText && (
          <p className="text-[11.5px] text-destructive">{errorText}</p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <ShieldCheck className="size-3.5 text-positive" />
            Encrypted locally with AES-256-GCM
          </span>

          <div className="flex flex-wrap items-center gap-2">
            {phase === "waiting" && activeAuthUrl && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => void openExternalUrl(activeAuthUrl)}
                className="h-7 gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <ExternalLink className="size-3" />
                <span>Open in system browser</span>
              </Button>
            )}

            {!isConnected && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  stopPolling(true);
                  setDismissed(true);
                }}
                className="h-7 text-xs text-muted-foreground"
              >
                Cancel
              </Button>
            )}

            {isConnected ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void handleStartSignIn(false)}
                className="h-7 text-xs"
              >
                Reconnect
              </Button>
            ) : (
              <Button
                type="button"
                size="xs"
                disabled={isBusy}
                onClick={() => void handleStartSignIn(phase === "manual")}
                className="h-7 gap-1.5 bg-[var(--action-accent)] px-3 text-xs text-white hover:bg-[var(--action-accent-hover)]"
              >
                {isBusy && <Loader2 className="size-3 animate-spin" />}
                <span>
                  {phase === "waiting"
                    ? "Waiting for approval..."
                    : item.mode === "reconnect"
                      ? `Reconnect ${item.name}`
                      : `Sign in with ${item.name}`}
                </span>
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
