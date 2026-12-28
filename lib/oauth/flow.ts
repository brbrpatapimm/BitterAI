import "server-only";

import crypto from "node:crypto";
import { generatePkcePair } from "@/lib/providers/runtime";
import { registerDynamicOAuthClient } from "./client-registration";
import { discoverOAuthMetadata } from "./discovery";
import {
  deriveBrandIconUrl,
  deriveBrandNameFromUrl,
  redactOAuthErrorText,
  validateLoopbackRedirectUri,
  validateOAuthUrl,
} from "./security";
import {
  toPublicOAuthConnection,
  type OAuthConnectionKind,
  type OAuthMetadata,
  type PendingOAuthSession,
  type PublicOAuthConnection,
  type StoredOAuthConnection,
} from "./types";
import {
  deleteOAuthConnection,
  getOAuthConnection,
  getOAuthConnectionByMcpServerId,
  upsertOAuthConnection,
} from "./vault";

const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING_ENTRIES = 64;
const TOKEN_EXCHANGE_TIMEOUT_MS = 12_000;
const REVOCATION_TIMEOUT_MS = 5_000;

function trimMapToCap<K, V>(map: Map<K, V>, cap: number): void {
  while (map.size >= cap) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

const globalForUniversalOAuth = globalThis as unknown as {
  __bitterUniversalOAuthPending?: Map<string, PendingOAuthSession>;
  __bitterUniversalOAuthCompleted?: Map<
    string,
    { status: "connected" | "error"; connectionId?: string; error?: string; finishedAt: number }
  >;
};

export function getPendingUniversalOAuthMap(): Map<string, PendingOAuthSession> {
  if (!globalForUniversalOAuth.__bitterUniversalOAuthPending) {
    globalForUniversalOAuth.__bitterUniversalOAuthPending = new Map();
  }
  const map = globalForUniversalOAuth.__bitterUniversalOAuthPending;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (now - v.createdAt > PENDING_TTL_MS) map.delete(k);
  }
  return map;
}

export function getCompletedUniversalOAuthMap() {
  if (!globalForUniversalOAuth.__bitterUniversalOAuthCompleted) {
    globalForUniversalOAuth.__bitterUniversalOAuthCompleted = new Map();
  }
  const map = globalForUniversalOAuth.__bitterUniversalOAuthCompleted;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (now - v.finishedAt > PENDING_TTL_MS) map.delete(k);
  }
  return map;
}

export interface StartOAuthFlowInput {
  origin: string;
  resourceUrl: string;
  name?: string;
  kind?: OAuthConnectionKind;
  connectionId?: string;
  mcpServerId?: string;
  clientId?: string;
  clientSecret?: string;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  revocationEndpoint?: string;
  scope?: string;
  brandIconUrl?: string;
  wwwAuthenticate?: string | null;
  baseDataDir?: string;
  fetchImpl?: typeof fetch;
}

export interface StartOAuthFlowResult {
  ok: boolean;
  state?: string;
  connectionId?: string;
  authorizationUrl?: string;
  redirectUri?: string;
  brandName?: string;
  brandIconUrl?: string;
  metadata?: OAuthMetadata;
  needsManualConfig?: boolean;
  error?: string;
}

function makeConnectionId(kind: OAuthConnectionKind, resourceUrl: string, mcpServerId?: string): string {
  if (mcpServerId) return `mcp:${mcpServerId}`;
  const hash = crypto.createHash("sha256").update(`${kind}:${resourceUrl}`).digest("hex").slice(0, 12);
  return `${kind}:${hash}`;
}

export async function startUniversalOAuthFlow(
  input: StartOAuthFlowInput
): Promise<StartOAuthFlowResult> {
  const cleanOrigin = (input.origin || "").replace(/\/+$/, "");
  const redirectUri = `${cleanOrigin}/api/oauth/callback`;
  const redirectCheck = validateLoopbackRedirectUri(redirectUri);
  if (!redirectCheck.ok || !redirectCheck.url) {
    return { ok: false, error: redirectCheck.error || "Invalid OAuth callback origin." };
  }

  const resCheck = validateOAuthUrl(input.resourceUrl, { allowLoopbackHttp: true });
  if (!resCheck.ok || !resCheck.url) {
    return { ok: false, error: resCheck.error || "Invalid resource URL." };
  }

  const kind: OAuthConnectionKind = input.kind ?? (input.mcpServerId ? "mcp" : "custom");
  const existing =
    (input.connectionId ? getOAuthConnection(input.connectionId, input.baseDataDir) : null) ??
    (input.mcpServerId ? getOAuthConnectionByMcpServerId(input.mcpServerId, input.baseDataDir) : null);
  const connectionId =
    input.connectionId?.trim() ||
    existing?.id ||
    makeConnectionId(kind, resCheck.url.toString(), input.mcpServerId);

  let authorizationEndpoint = input.authorizationEndpoint?.trim() || existing?.authorizationEndpoint || "";
  let tokenEndpoint = input.tokenEndpoint?.trim() || existing?.tokenEndpoint || "";
  let revocationEndpoint = input.revocationEndpoint?.trim() || existing?.revocationEndpoint;
  let registrationEndpoint: string | undefined;
  let issuer = existing?.issuer || resCheck.url.origin;
  let discoveredMeta: OAuthMetadata | undefined;
  let brandName = input.name?.trim() || existing?.name || deriveBrandNameFromUrl(resCheck.url.toString());
  let brandIconUrl =
    input.brandIconUrl?.trim() ||
    existing?.brandIconUrl ||
    deriveBrandIconUrl(resCheck.url.toString());
  let scope = input.scope?.trim() || existing?.scope;

  if (!authorizationEndpoint || !tokenEndpoint || (!input.clientId && !existing?.clientId)) {
    const disc = await discoverOAuthMetadata(resCheck.url.toString(), {
      wwwAuthenticate: input.wwwAuthenticate,
      fetchImpl: input.fetchImpl,
    });
    if (disc.ok && disc.metadata) {
      discoveredMeta = disc.metadata;
      authorizationEndpoint = authorizationEndpoint || disc.metadata.authorizationEndpoint;
      tokenEndpoint = tokenEndpoint || disc.metadata.tokenEndpoint;
      revocationEndpoint = revocationEndpoint || disc.metadata.revocationEndpoint;
      registrationEndpoint = disc.metadata.registrationEndpoint;
      issuer = disc.metadata.issuer;
      brandName = input.name?.trim() || disc.metadata.brandName || brandName;
      brandIconUrl = input.brandIconUrl?.trim() || disc.metadata.brandIconUrl || brandIconUrl;
      if (!scope && disc.metadata.scopesSupported?.length) {
        scope = disc.metadata.scopesSupported.slice(0, 8).join(" ");
      }
    } else if (!authorizationEndpoint || !tokenEndpoint) {
      return {
        ok: false,
        needsManualConfig: true,
        error: disc.error || "Could not discover OAuth endpoints.",
      };
    }
  }

  const authCheck = validateOAuthUrl(authorizationEndpoint, { allowLoopbackHttp: true });
  const tokenCheck = validateOAuthUrl(tokenEndpoint, { allowLoopbackHttp: true });
  if (!authCheck.ok || !authCheck.url || !tokenCheck.ok || !tokenCheck.url) {
    return {
      ok: false,
      needsManualConfig: true,
      error: "OAuth endpoints failed URL validation.",
    };
  }
  const revCheck = revocationEndpoint
    ? validateOAuthUrl(revocationEndpoint, { allowLoopbackHttp: true })
    : null;
  const validatedRevocationEndpoint =
    revCheck?.ok && revCheck.url ? revCheck.url.toString() : undefined;

  const sameExistingEndpoint =
    Boolean(existing) &&
    existing!.tokenEndpoint === tokenCheck.url.toString() &&
    existing!.resourceUrl === resCheck.url.toString();

  let clientId = input.clientId?.trim() || (sameExistingEndpoint ? existing?.clientId : "") || "";
  let clientSecret =
    input.clientSecret?.trim() ||
    (sameExistingEndpoint && (!input.clientId?.trim() || input.clientId.trim() === existing?.clientId)
      ? existing?.clientSecret
      : undefined);

  if (!clientId && registrationEndpoint) {
    const reg = await registerDynamicOAuthClient({
      registrationEndpoint,
      redirectUri: redirectCheck.url.toString(),
      clientName: "Bitter AI",
      scope,
      fetchImpl: input.fetchImpl,
    });
    if (!reg.ok || !reg.clientId) {
      return {
        ok: false,
        needsManualConfig: true,
        error: reg.error || "Dynamic client registration failed; enter a Client ID manually.",
      };
    }
    clientId = reg.clientId;
    if (reg.clientSecret) clientSecret = reg.clientSecret;
  }

  if (!clientId) {
    return {
      ok: false,
      needsManualConfig: true,
      error: "This server does not support Dynamic Client Registration. Provide a Client ID.",
    };
  }

  const { codeVerifier, codeChallenge, state } = generatePkcePair();
  const authUrl = new URL(authCheck.url.toString());
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectCheck.url.toString());
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  if (scope) authUrl.searchParams.set("scope", scope);
  if (kind === "mcp") {
    authUrl.searchParams.set("resource", resCheck.url.toString());
  }

  const pendingMap = getPendingUniversalOAuthMap();
  trimMapToCap(pendingMap, MAX_PENDING_ENTRIES);
  pendingMap.set(state, {
    state,
    connectionId,
    name: brandName,
    kind,
    resourceUrl: resCheck.url.toString(),
    issuer,
    authorizationEndpoint: authCheck.url.toString(),
    tokenEndpoint: tokenCheck.url.toString(),
    revocationEndpoint: validatedRevocationEndpoint,
    clientId,
    clientSecret,
    codeVerifier,
    redirectUri: redirectCheck.url.toString(),
    scope,
    brandIconUrl,
    mcpServerId: input.mcpServerId ?? existing?.mcpServerId,
    createdAt: Date.now(),
  });

  return {
    ok: true,
    state,
    connectionId,
    authorizationUrl: authUrl.toString(),
    redirectUri: redirectCheck.url.toString(),
    brandName,
    brandIconUrl,
    metadata: discoveredMeta,
  };
}

export async function completeUniversalOAuthCallback(params: {
  code?: string | null;
  state?: string | null;
  error?: string | null;
  errorDescription?: string | null;
  baseDataDir?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  connection?: PublicOAuthConnection;
  error?: string;
}> {
  const state = (params.state || "").trim();
  const pendingMap = getPendingUniversalOAuthMap();
  const completedMap = getCompletedUniversalOAuthMap();

  if (!state) {
    return { ok: false, error: "Missing OAuth state parameter." };
  }
  const session = pendingMap.get(state);
  if (!session) {
    return { ok: false, error: "OAuth session expired or already completed." };
  }
  // Consume state immediately (one-time use prevents replay attacks).
  pendingMap.delete(state);

  if (params.error) {
    const errMsg = redactOAuthErrorText(params.errorDescription || params.error);
    completedMap.set(state, { status: "error", connectionId: session.connectionId, error: errMsg, finishedAt: Date.now() });
    return { ok: false, error: errMsg };
  }

  const code = (params.code || "").trim();
  if (!code) {
    const errMsg = "Missing OAuth authorization code.";
    completedMap.set(state, { status: "error", connectionId: session.connectionId, error: errMsg, finishedAt: Date.now() });
    return { ok: false, error: errMsg };
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOKEN_EXCHANGE_TIMEOUT_MS);
  try {
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: session.redirectUri,
      client_id: session.clientId,
      code_verifier: session.codeVerifier,
    });
    if (session.clientSecret) {
      form.set("client_secret", session.clientSecret);
    }
    if (session.kind === "mcp") {
      form.set("resource", session.resourceUrl);
    }

    const res = await fetchImpl(session.tokenEndpoint, {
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
      const errMsg = `Token exchange failed (${res.status}): ${redactOAuthErrorText(text)}`;
      completedMap.set(state, { status: "error", connectionId: session.connectionId, error: errMsg, finishedAt: Date.now() });
      return { ok: false, error: errMsg };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      const errMsg = "Token endpoint returned invalid JSON.";
      completedMap.set(state, { status: "error", connectionId: session.connectionId, error: errMsg, finishedAt: Date.now() });
      return { ok: false, error: errMsg };
    }

    const accessToken = typeof parsed.access_token === "string" ? parsed.access_token.trim() : "";
    if (!accessToken) {
      const errMsg = "Token response did not contain access_token.";
      completedMap.set(state, { status: "error", connectionId: session.connectionId, error: errMsg, finishedAt: Date.now() });
      return { ok: false, error: errMsg };
    }

    const refreshToken =
      typeof parsed.refresh_token === "string" && parsed.refresh_token.trim()
        ? parsed.refresh_token.trim()
        : undefined;
    const expiresIn = typeof parsed.expires_in === "number" ? parsed.expires_in : Number(parsed.expires_in);
    const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : undefined;
    const scope =
      typeof parsed.scope === "string" && parsed.scope.trim() ? parsed.scope.trim() : session.scope;
    const tokenType =
      typeof parsed.token_type === "string" && parsed.token_type.trim() ? parsed.token_type.trim() : "Bearer";

    const existing = getOAuthConnection(session.connectionId, params.baseDataDir);
    const sameExistingTokenEndpoint =
      Boolean(existing) &&
      existing!.tokenEndpoint === session.tokenEndpoint &&
      existing!.clientId === session.clientId &&
      existing!.resourceUrl === session.resourceUrl;
    const nowIso = new Date().toISOString();
    const stored: StoredOAuthConnection = {
      id: session.connectionId,
      name: session.name,
      kind: session.kind,
      resourceUrl: session.resourceUrl,
      issuer: session.issuer,
      authorizationEndpoint: session.authorizationEndpoint,
      tokenEndpoint: session.tokenEndpoint,
      revocationEndpoint: session.revocationEndpoint,
      clientId: session.clientId,
      clientSecret: session.clientSecret,
      accessToken,
      refreshToken: refreshToken ?? (sameExistingTokenEndpoint ? existing?.refreshToken : undefined),
      tokenType,
      scope,
      expiresAt,
      brandIconUrl: session.brandIconUrl,
      mcpServerId: session.mcpServerId,
      status: "connected",
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    const saved = upsertOAuthConnection(stored, params.baseDataDir);
    trimMapToCap(completedMap, MAX_PENDING_ENTRIES);
    completedMap.set(state, { status: "connected", connectionId: saved.id, finishedAt: Date.now() });
    return { ok: true, connection: toPublicOAuthConnection(saved) };
  } catch (err) {
    const errMsg = redactOAuthErrorText(
      err instanceof Error ? err.message : "OAuth callback exchange failed."
    );
    trimMapToCap(completedMap, MAX_PENDING_ENTRIES);
    completedMap.set(state, { status: "error", connectionId: session.connectionId, error: errMsg, finishedAt: Date.now() });
    return { ok: false, error: errMsg };
  } finally {
    clearTimeout(timer);
  }
}

export async function disconnectOAuthConnection(
  connectionId: string,
  options?: { baseDataDir?: string; fetchImpl?: typeof fetch }
): Promise<{ ok: boolean; deleted: boolean }> {
  const existing = getOAuthConnection(connectionId, options?.baseDataDir);
  if (existing?.revocationEndpoint && (existing.refreshToken || existing.accessToken)) {
    const revCheck = validateOAuthUrl(existing.revocationEndpoint, { allowLoopbackHttp: true });
    if (revCheck.ok && revCheck.url) {
      const fetchImpl = options?.fetchImpl ?? fetch;
      const form = new URLSearchParams({
        token: existing.refreshToken || existing.accessToken || "",
        client_id: existing.clientId,
      });
      if (existing.clientSecret) form.set("client_secret", existing.clientSecret);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REVOCATION_TIMEOUT_MS);
      try {
        await fetchImpl(revCheck.url.toString(), {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: form.toString(),
          redirect: "error",
          signal: controller.signal,
          cache: "no-store",
        }).catch(() => null);
      } finally {
        clearTimeout(timer);
      }
    }
  }
  const deleted = deleteOAuthConnection(connectionId, options?.baseDataDir);
  return { ok: true, deleted };
}
