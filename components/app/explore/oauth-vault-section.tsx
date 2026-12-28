"use client";

import * as React from "react";
import { KeyRound, Loader2, Plus, RefreshCw, ShieldCheck, Unlink } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BrandAvatar } from "@/components/ui/tabler-icons";
import { openInAppBrowser } from "@/lib/tauri";

interface PublicOAuthItem {
  id: string;
  name: string;
  kind: "mcp" | "provider" | "custom";
  resourceUrl: string;
  clientId: string;
  scope?: string;
  expiresAt?: number;
  brandIconUrl?: string;
  mcpServerId?: string;
  status: "connected" | "needs_auth" | "expired" | "error";
  lastError?: string;
}

export function OAuthVaultSection() {
  const [connections, setConnections] = React.useState<PublicOAuthItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [showCustomForm, setShowCustomForm] = React.useState(false);

  const [customName, setCustomName] = React.useState("");
  const [customResourceUrl, setCustomResourceUrl] = React.useState("");
  const [customClientId, setCustomClientId] = React.useState("");
  const [customClientSecret, setCustomClientSecret] = React.useState("");
  const [customAuthUrl, setCustomAuthUrl] = React.useState("");
  const [customTokenUrl, setCustomTokenUrl] = React.useState("");
  const [customScope, setCustomScope] = React.useState("");
  const [connectingCustom, setConnectingCustom] = React.useState(false);

  const fetchConnections = React.useCallback(async () => {
    try {
      const res = await fetch("/api/oauth/status", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { connections?: PublicOAuthItem[] };
      if (Array.isArray(data.connections)) {
        setConnections(data.connections);
      }
    } catch {
      // Non-fatal UI load failure
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void fetchConnections();
  }, [fetchConnections]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const onConnected = () => void fetchConnections();
    window.addEventListener("bitter:oauth_connected", onConnected);
    return () => window.removeEventListener("bitter:oauth_connected", onConnected);
  }, [fetchConnections]);

  const pollUntilDone = React.useCallback(
    (state: string, label: string) => {
      const startedAt = Date.now();
      const timer = setInterval(async () => {
        if (Date.now() - startedAt > 180_000) {
          clearInterval(timer);
          setBusyId(null);
          setConnectingCustom(false);
          return;
        }
        try {
          const res = await fetch(`/api/oauth/status?state=${encodeURIComponent(state)}`, {
            cache: "no-store",
          });
          if (!res.ok) return;
          const data = (await res.json()) as {
            flowStatus?: string;
            connections?: PublicOAuthItem[];
            error?: string | null;
          };
          if (data.flowStatus === "connected") {
            clearInterval(timer);
            if (Array.isArray(data.connections)) setConnections(data.connections);
            setBusyId(null);
            setConnectingCustom(false);
            setShowCustomForm(false);
            toast.success(`${label} connected`);
          } else if (data.flowStatus === "error") {
            clearInterval(timer);
            setBusyId(null);
            setConnectingCustom(false);
            toast.error(data.error || `Failed to connect ${label}`);
          }
        } catch {
          // Retry on next poll tick
        }
      }, 1200);
    },
    []
  );

  const handleReconnect = async (conn: PublicOAuthItem) => {
    setBusyId(conn.id);
    try {
      const res = await fetch("/api/oauth/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connectionId: conn.id,
          resourceUrl: conn.resourceUrl,
          name: conn.name,
          kind: conn.kind,
          mcpServerId: conn.mcpServerId,
          brandIconUrl: conn.brandIconUrl,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        state?: string;
        authorizationUrl?: string;
        error?: string;
      };
      if (!data.ok || !data.authorizationUrl || !data.state) {
        toast.error(data.error || "Could not start OAuth reconnect.");
        setBusyId(null);
        return;
      }
      await openInAppBrowser({
        url: data.authorizationUrl,
        title: `Sign in — ${conn.name}`,
        windowKey: `oauth_${conn.id}`,
      });
      pollUntilDone(data.state, conn.name);
    } catch {
      toast.error("Failed to start OAuth reconnect.");
      setBusyId(null);
    }
  };

  const handleDisconnect = async (conn: PublicOAuthItem) => {
    setBusyId(conn.id);
    try {
      const res = await fetch("/api/oauth/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: conn.id }),
      });
      const data = (await res.json()) as { connections?: PublicOAuthItem[] };
      if (Array.isArray(data.connections)) setConnections(data.connections);
      toast.success(`${conn.name} disconnected`);
    } catch {
      toast.error("Failed to disconnect account.");
    } finally {
      setBusyId(null);
    }
  };

  const handleConnectCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customResourceUrl.trim()) {
      toast.error("Enter a service or MCP URL.");
      return;
    }
    setConnectingCustom(true);
    try {
      const res = await fetch("/api/oauth/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: customName.trim() || undefined,
          resourceUrl: customResourceUrl.trim(),
          kind: "custom",
          clientId: customClientId.trim() || undefined,
          clientSecret: customClientSecret.trim() || undefined,
          authorizationEndpoint: customAuthUrl.trim() || undefined,
          tokenEndpoint: customTokenUrl.trim() || undefined,
          scope: customScope.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        state?: string;
        authorizationUrl?: string;
        brandName?: string;
        error?: string;
      };
      if (!data.ok || !data.authorizationUrl || !data.state) {
        toast.error(data.error || "Could not start custom OAuth flow.");
        setConnectingCustom(false);
        return;
      }
      await openInAppBrowser({
        url: data.authorizationUrl,
        title: `Sign in — ${data.brandName || customName || "OAuth"}`,
        windowKey: `oauth_custom_${Date.now()}`,
      });
      pollUntilDone(data.state, data.brandName || customName || "OAuth");
    } catch {
      toast.error("Failed to start custom OAuth connection.");
      setConnectingCustom(false);
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">
            Connected Accounts &amp; OAuth Vault ({connections.length})
          </h2>
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <ShieldCheck className="size-3 text-positive" />
            AES-256-GCM local vault
          </span>
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => setShowCustomForm((prev) => !prev)}
          className="h-7 gap-1 text-xs"
        >
          <Plus className="size-3" />
          <span>Custom OAuth App</span>
        </Button>
      </div>

      {showCustomForm && (
        <form
          onSubmit={handleConnectCustom}
          className="space-y-2.5 rounded-xl border border-border bg-card p-4"
        >
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <KeyRound className="size-3.5 text-muted-foreground" />
            <span>Connect any OAuth 2.0 service</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Input
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="Service name (e.g. Wispbyte, Linear, GitHub)"
              className="h-8 text-xs"
            />
            <Input
              value={customResourceUrl}
              onChange={(e) => setCustomResourceUrl(e.target.value)}
              placeholder="Resource or MCP URL (https://...)"
              className="h-8 font-mono text-xs"
              required
            />
            <Input
              value={customClientId}
              onChange={(e) => setCustomClientId(e.target.value)}
              placeholder="Client ID (optional if server supports DCR)"
              className="h-8 font-mono text-xs"
            />
            <Input
              type="password"
              value={customClientSecret}
              onChange={(e) => setCustomClientSecret(e.target.value)}
              placeholder="Client Secret (optional)"
              className="h-8 font-mono text-xs"
            />
            <Input
              value={customAuthUrl}
              onChange={(e) => setCustomAuthUrl(e.target.value)}
              placeholder="Authorization URL (optional override)"
              className="h-8 font-mono text-xs"
            />
            <Input
              value={customTokenUrl}
              onChange={(e) => setCustomTokenUrl(e.target.value)}
              placeholder="Token URL (optional override)"
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Input
              value={customScope}
              onChange={(e) => setCustomScope(e.target.value)}
              placeholder="Scopes (space-separated, optional)"
              className="h-8 max-w-sm font-mono text-xs"
            />
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setShowCustomForm(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="xs"
                disabled={connectingCustom}
                className="gap-1.5 bg-[var(--action-accent)] text-white hover:bg-[var(--action-accent-hover)]"
              >
                {connectingCustom && <Loader2 className="size-3 animate-spin" />}
                <span>Sign in in Bitter</span>
              </Button>
            </div>
          </div>
        </form>
      )}

      {loading ? (
        <div className="flex items-center justify-center rounded-xl border border-border bg-card py-6 text-xs text-muted-foreground">
          <Loader2 className="mr-2 size-3.5 animate-spin" />
          Loading OAuth connections...
        </div>
      ) : connections.length === 0 ? (
        <div className="rounded-xl border border-border bg-card px-4 py-5 text-xs text-muted-foreground">
          No OAuth accounts connected yet. Paste an MCP URL in chat or click{" "}
          <strong>Custom OAuth App</strong> above to sign in inside Bitter&apos;s built-in browser.
        </div>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {connections.map((conn) => (
            <div
              key={conn.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <BrandAvatar src={conn.brandIconUrl} name={conn.name} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-[13px] font-medium text-foreground">
                      {conn.name}
                    </span>
                    <span className="rounded-full border border-border bg-secondary/60 px-2 py-0.5 font-mono text-[10px] uppercase text-muted-foreground">
                      {conn.kind}
                    </span>
                    <span
                      className={
                        conn.status === "connected"
                          ? "inline-flex items-center gap-1 rounded-full border border-positive/30 bg-positive/10 px-2 py-0.5 text-[10px] text-positive"
                          : "inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-400"
                      }
                    >
                      {conn.status === "connected" ? "Connected" : "Reconnect needed"}
                    </span>
                  </div>
                  <p className="truncate font-mono text-[11px] text-muted-foreground">
                    {conn.scope || conn.resourceUrl}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busyId === conn.id}
                  onClick={() => void handleReconnect(conn)}
                  className="h-7 gap-1 text-xs"
                >
                  {busyId === conn.id ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <RefreshCw className="size-3" />
                  )}
                  <span>Reconnect</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busyId === conn.id}
                  onClick={() => void handleDisconnect(conn)}
                  className="h-7 gap-1 text-xs text-muted-foreground hover:text-destructive"
                >
                  <Unlink className="size-3" />
                  <span>Disconnect</span>
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
