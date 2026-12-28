import "server-only";

import {
  deriveBrandIconUrl,
  deriveBrandNameFromUrl,
  validateOAuthUrl,
} from "./security";
import type { OAuthDiscoveryResult, OAuthMetadata } from "./types";

const DISCOVERY_TIMEOUT_MS = 8_000;

export interface ParsedWwwAuthenticate {
  scheme?: string;
  resourceMetadata?: string;
  scope?: string;
  error?: string;
}

export function parseWwwAuthenticateHeader(header: string | null | undefined): ParsedWwwAuthenticate {
  const raw = (header || "").trim();
  if (!raw) return {};
  const schemeMatch = raw.match(/^([A-Za-z0-9_-]+)\s+/);
  const out: ParsedWwwAuthenticate = {
    ...(schemeMatch ? { scheme: schemeMatch[1] } : {}),
  };
  const paramRe = /([a-zA-Z0-9_]+)\s*=\s*(?:"([^"]*)"|([^\s,]+))/g;
  for (const m of raw.matchAll(paramRe)) {
    const key = (m[1] || "").toLowerCase();
    const val = (m[2] ?? m[3] ?? "").trim();
    if (key === "resource_metadata" && val) out.resourceMetadata = val;
    if (key === "scope" && val) out.scope = val;
    if (key === "error" && val) out.error = val;
  }
  return out;
}

async function fetchJsonSafe(
  url: string,
  fetchImpl: typeof fetch
): Promise<Record<string, unknown> | null> {
  const checked = validateOAuthUrl(url, { allowLoopbackHttp: true });
  if (!checked.ok || !checked.url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS);
  try {
    const res = await fetchImpl(checked.url.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    return data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildWellKnownUrls(baseUrl: URL, suffix: string): string[] {
  const cleanPath = baseUrl.pathname.replace(/\/+$/, "");
  const candidates: string[] = [];
  if (cleanPath && cleanPath !== "/") {
    candidates.push(`${baseUrl.origin}/.well-known/${suffix}${cleanPath}`);
  }
  candidates.push(`${baseUrl.origin}/.well-known/${suffix}`);
  return Array.from(new Set(candidates));
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const clean = value.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  return clean.length > 0 ? clean : undefined;
}

/**
 * Discovers OAuth 2.0 metadata using RFC 9728 (Protected Resource Metadata)
 * followed by RFC 8414 (Authorization Server Metadata) and OpenID Connect fallback.
 */
export async function discoverOAuthMetadata(
  resourceUrl: string,
  options?: {
    wwwAuthenticate?: string | null;
    fetchImpl?: typeof fetch;
  }
): Promise<OAuthDiscoveryResult> {
  const checked = validateOAuthUrl(resourceUrl, { allowLoopbackHttp: true });
  if (!checked.ok || !checked.url) {
    return { ok: false, error: checked.error || "Invalid resource URL." };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const parsedChallenge = parseWwwAuthenticateHeader(options?.wwwAuthenticate);

  // Step 1: Discover Protected Resource Metadata (RFC 9728)
  const prmCandidates: string[] = [];
  if (parsedChallenge.resourceMetadata) {
    prmCandidates.push(parsedChallenge.resourceMetadata);
  }
  prmCandidates.push(...buildWellKnownUrls(checked.url, "oauth-protected-resource"));

  let prm: Record<string, unknown> | null = null;
  for (const candidate of prmCandidates) {
    prm = await fetchJsonSafe(candidate, fetchImpl);
    if (prm) break;
  }

  // Step 2: Determine Authorization Server origin(s)
  const authServerCandidates: string[] = [];
  const prmServers = asStringArray(prm?.authorization_servers);
  if (prmServers) {
    authServerCandidates.push(...prmServers);
  }
  authServerCandidates.push(checked.url.origin);

  let asMeta: Record<string, unknown> | null = null;
  let resolvedIssuer = checked.url.origin;

  for (const serverRaw of Array.from(new Set(authServerCandidates))) {
    const srvCheck = validateOAuthUrl(serverRaw, { allowLoopbackHttp: true });
    if (!srvCheck.ok || !srvCheck.url) continue;
    const metaUrls = [
      ...buildWellKnownUrls(srvCheck.url, "oauth-authorization-server"),
      ...buildWellKnownUrls(srvCheck.url, "openid-configuration"),
    ];
    for (const metaUrl of metaUrls) {
      const found = await fetchJsonSafe(metaUrl, fetchImpl);
      if (
        found &&
        typeof found.authorization_endpoint === "string" &&
        typeof found.token_endpoint === "string"
      ) {
        asMeta = found;
        resolvedIssuer =
          typeof found.issuer === "string" && found.issuer.trim()
            ? found.issuer.trim()
            : srvCheck.url.origin;
        break;
      }
    }
    if (asMeta) break;
  }

  if (!asMeta) {
    return {
      ok: false,
      needsManualConfig: true,
      error: "No OAuth discovery metadata found; manual OAuth endpoints can still be configured.",
    };
  }

  const authCheck = validateOAuthUrl(String(asMeta.authorization_endpoint || ""), {
    allowLoopbackHttp: true,
  });
  const tokenCheck = validateOAuthUrl(String(asMeta.token_endpoint || ""), {
    allowLoopbackHttp: true,
  });
  if (!authCheck.ok || !authCheck.url || !tokenCheck.ok || !tokenCheck.url) {
    return {
      ok: false,
      needsManualConfig: true,
      error: "Discovered OAuth endpoints failed security validation.",
    };
  }

  const regRaw = typeof asMeta.registration_endpoint === "string" ? asMeta.registration_endpoint : undefined;
  const regCheck = regRaw ? validateOAuthUrl(regRaw, { allowLoopbackHttp: true }) : null;
  const revRaw = typeof asMeta.revocation_endpoint === "string" ? asMeta.revocation_endpoint : undefined;
  const revCheck = revRaw ? validateOAuthUrl(revRaw, { allowLoopbackHttp: true }) : null;

  const prmScopes = asStringArray(prm?.scopes_supported);
  const asScopes = asStringArray(asMeta.scopes_supported);
  const challengeScopes = parsedChallenge.scope
    ? parsedChallenge.scope.split(/\s+/).filter(Boolean)
    : undefined;
  const scopesSupported = challengeScopes ?? prmScopes ?? asScopes;

  const explicitLogo =
    typeof prm?.logo_uri === "string"
      ? prm.logo_uri
      : typeof asMeta.logo_uri === "string"
        ? asMeta.logo_uri
        : undefined;
  const brandName =
    typeof prm?.resource_name === "string" && prm.resource_name.trim()
      ? prm.resource_name.trim()
      : deriveBrandNameFromUrl(resourceUrl);

  const metadata: OAuthMetadata = {
    resourceUrl: checked.url.toString(),
    issuer: resolvedIssuer,
    authorizationEndpoint: authCheck.url.toString(),
    tokenEndpoint: tokenCheck.url.toString(),
    ...(regCheck?.ok && regCheck.url ? { registrationEndpoint: regCheck.url.toString() } : {}),
    ...(revCheck?.ok && revCheck.url ? { revocationEndpoint: revCheck.url.toString() } : {}),
    ...(scopesSupported ? { scopesSupported } : {}),
    ...(asStringArray(asMeta.code_challenge_methods_supported)
      ? { codeChallengeMethodsSupported: asStringArray(asMeta.code_challenge_methods_supported) }
      : {}),
    brandName,
    brandIconUrl: deriveBrandIconUrl(resourceUrl, explicitLogo),
  };

  return { ok: true, metadata };
}
