import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { decryptSecret, encryptSecret } from "@/lib/secret-crypto";
import {
  normalizeResourceUrlForCompare,
  redactOAuthErrorText,
  validateOAuthUrl,
} from "./security";
import {
  toPublicOAuthConnection,
  type PublicOAuthConnection,
  type StoredOAuthConnection,
} from "./types";

interface OAuthVaultFile {
  version: 1;
  connections: StoredOAuthConnection[];
}

const REFRESH_BUFFER_MS = 90_000;
const TOKEN_REFRESH_TIMEOUT_MS = 10_000;

const refreshInFlight = new Map<
  string,
  Promise<{ ok: boolean; accessToken?: string; needsAuth?: boolean; error?: string }>
>();

export function getOAuthVaultPath(baseDataDir?: string): string {
  const dir = baseDataDir?.trim() || getBitterDataDir();
  return path.join(dir, "oauth-connections.json");
}

function decryptConnection(raw: StoredOAuthConnection): StoredOAuthConnection {
  return {
    ...raw,
    clientSecret: raw.clientSecret ? decryptSecret(raw.clientSecret) : undefined,
    accessToken: raw.accessToken ? decryptSecret(raw.accessToken) : undefined,
    refreshToken: raw.refreshToken ? decryptSecret(raw.refreshToken) : undefined,
  };
}

function encryptConnection(conn: StoredOAuthConnection): StoredOAuthConnection {
  return {
    ...conn,
    clientSecret: conn.clientSecret ? encryptSecret(conn.clientSecret) : undefined,
    accessToken: conn.accessToken ? encryptSecret(conn.accessToken) : undefined,
    refreshToken: conn.refreshToken ? encryptSecret(conn.refreshToken) : undefined,
  };
}

export function listOAuthConnections(baseDataDir?: string): StoredOAuthConnection[] {
  const vaultPath = getOAuthVaultPath(baseDataDir);
  if (!fs.existsSync(vaultPath)) return [];
  let parsed: OAuthVaultFile | null = null;
  try {
    parsed = readJsonFileSync<OAuthVaultFile>(vaultPath);
  } catch {
    return [];
  }
  if (!parsed || !Array.isArray(parsed.connections)) return [];
  return parsed.connections
    .filter((c): c is StoredOAuthConnection => Boolean(c && typeof c.id === "string"))
    .map(decryptConnection);
}

export function listPublicOAuthConnections(baseDataDir?: string): PublicOAuthConnection[] {
  const now = Date.now();
  return listOAuthConnections(baseDataDir).map((c) => {
    const expired =
      c.status === "connected" &&
      typeof c.expiresAt === "number" &&
      c.expiresAt <= now &&
      !c.refreshToken;
    return toPublicOAuthConnection(expired ? { ...c, status: "expired" } : c);
  });
}

export function getOAuthConnection(
  id: string,
  baseDataDir?: string
): StoredOAuthConnection | null {
  const clean = (id || "").trim();
  if (!clean) return null;
  return listOAuthConnections(baseDataDir).find((c) => c.id === clean) ?? null;
}

export function getOAuthConnectionByMcpServerId(
  serverId: string,
  baseDataDir?: string
): StoredOAuthConnection | null {
  const clean = (serverId || "").trim();
  if (!clean) return null;
  return listOAuthConnections(baseDataDir).find((c) => c.mcpServerId === clean) ?? null;
}

export function getOAuthConnectionByResourceUrl(
  resourceUrl: string,
  baseDataDir?: string
): StoredOAuthConnection | null {
  const norm = normalizeResourceUrlForCompare(resourceUrl);
  if (!norm) return null;
  return (
    listOAuthConnections(baseDataDir).find(
      (c) => normalizeResourceUrlForCompare(c.resourceUrl) === norm
    ) ?? null
  );
}

function writeVault(connections: StoredOAuthConnection[], baseDataDir?: string): void {
  const payload: OAuthVaultFile = {
    version: 1,
    connections: connections.map(encryptConnection),
  };
  writeFileAtomicSync(getOAuthVaultPath(baseDataDir), JSON.stringify(payload, null, 2));
}

export function upsertOAuthConnection(
  conn: StoredOAuthConnection,
  baseDataDir?: string
): StoredOAuthConnection {
  const existing = listOAuthConnections(baseDataDir);
  const idx = existing.findIndex((c) => c.id === conn.id);
  const next: StoredOAuthConnection = {
    ...conn,
    updatedAt: new Date().toISOString(),
  };
  if (idx >= 0) {
    existing[idx] = next;
  } else {
    existing.push(next);
  }
  writeVault(existing, baseDataDir);
  return next;
}

export function deleteOAuthConnection(id: string, baseDataDir?: string): boolean {
  const existing = listOAuthConnections(baseDataDir);
  const filtered = existing.filter((c) => c.id !== id);
  if (filtered.length === existing.length) return false;
  writeVault(filtered, baseDataDir);
  return true;
}

async function performRefresh(
  conn: StoredOAuthConnection,
  options?: { baseDataDir?: string; fetchImpl?: typeof fetch }
): Promise<{ ok: boolean; accessToken?: string; needsAuth?: boolean; error?: string }> {
  if (!conn.refreshToken) {
    const latest = getOAuthConnection(conn.id, options?.baseDataDir);
    if (latest) {
      upsertOAuthConnection(
        { ...latest, status: "expired", lastError: "Token expired and no refresh token is stored." },
        options?.baseDataDir
      );
    }
    return { ok: false, needsAuth: true, error: "Token expired; sign in again." };
  }
  const tokenCheck = validateOAuthUrl(conn.tokenEndpoint, { allowLoopbackHttp: true });
  if (!tokenCheck.ok || !tokenCheck.url) {
    return { ok: false, needsAuth: true, error: tokenCheck.error || "Invalid token endpoint." };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOKEN_REFRESH_TIMEOUT_MS);
  try {
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: conn.refreshToken,
      client_id: conn.clientId,
    });
    if (conn.clientSecret) {
      form.set("client_secret", conn.clientSecret);
    }

    const res = await fetchImpl(tokenCheck.url.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
      redirect: "error",
      signal: controller.signal,
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) {
      const errMsg = `Token refresh failed (${res.status}): ${redactOAuthErrorText(text)}`;
      const latest = getOAuthConnection(conn.id, options?.baseDataDir);
      if (latest) {
        upsertOAuthConnection(
          { ...latest, status: "expired", lastError: errMsg },
          options?.baseDataDir
        );
      }
      return { ok: false, needsAuth: true, error: errMsg };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { ok: false, needsAuth: true, error: "Token refresh returned invalid JSON." };
    }
    const nextAccess = typeof parsed.access_token === "string" ? parsed.access_token.trim() : "";
    if (!nextAccess) {
      return { ok: false, needsAuth: true, error: "Token refresh response missing access_token." };
    }
    const latest = getOAuthConnection(conn.id, options?.baseDataDir);
    if (!latest) {
      return { ok: false, needsAuth: true, error: "Connection was disconnected." };
    }
    const nextRefresh =
      typeof parsed.refresh_token === "string" && parsed.refresh_token.trim()
        ? parsed.refresh_token.trim()
        : latest.refreshToken;
    const expiresIn = typeof parsed.expires_in === "number" ? parsed.expires_in : Number(parsed.expires_in);
    const expiresAt =
      Number.isFinite(expiresIn) && expiresIn > 0
        ? Date.now() + expiresIn * 1000
        : undefined;
    const nextScope =
      typeof parsed.scope === "string" && parsed.scope.trim() ? parsed.scope.trim() : latest.scope;

    upsertOAuthConnection(
      {
        ...latest,
        accessToken: nextAccess,
        refreshToken: nextRefresh,
        expiresAt,
        scope: nextScope,
        status: "connected",
        lastError: undefined,
      },
      options?.baseDataDir
    );
    return { ok: true, accessToken: nextAccess };
  } catch (err) {
    const errMsg = redactOAuthErrorText(
      err instanceof Error ? err.message : "Token refresh failed."
    );
    return { ok: false, needsAuth: true, error: errMsg };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Returns a fresh OAuth access token for a stored connection, deduplicating
 * concurrent refresh calls with a single-flight lock per connectionId.
 */
export async function getValidOAuthAccessToken(
  connectionId: string,
  options?: { forceRefresh?: boolean; baseDataDir?: string; fetchImpl?: typeof fetch }
): Promise<{ ok: boolean; accessToken?: string; needsAuth?: boolean; error?: string }> {
  const conn = getOAuthConnection(connectionId, options?.baseDataDir);
  if (!conn) return { ok: false, needsAuth: true, error: "OAuth connection not found." };
  if (!conn.accessToken) return { ok: false, needsAuth: true, error: "Sign in required." };

  const needsRefresh =
    options?.forceRefresh === true ||
    (typeof conn.expiresAt === "number" && conn.expiresAt - Date.now() <= REFRESH_BUFFER_MS);
  if (!needsRefresh) {
    return { ok: true, accessToken: conn.accessToken };
  }

  const key = `${options?.baseDataDir || "default"}:${conn.id}`;
  const existing = refreshInFlight.get(key);
  if (existing) return existing;

  const task = performRefresh(conn, options).finally(() => {
    if (refreshInFlight.get(key) === task) refreshInFlight.delete(key);
  });
  refreshInFlight.set(key, task);
  return await task;
}
