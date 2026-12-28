import "server-only";

import { redactOAuthErrorText, validateLoopbackRedirectUri, validateOAuthUrl } from "./security";

const DCR_TIMEOUT_MS = 10_000;

export interface DynamicClientRegistrationResult {
  ok: boolean;
  clientId?: string;
  clientSecret?: string;
  error?: string;
}

/**
 * Performs RFC 7591 OAuth 2.0 Dynamic Client Registration against an MCP or
 * third-party authorization server so users never need to manually create OAuth apps.
 */
export async function registerDynamicOAuthClient(params: {
  registrationEndpoint: string;
  redirectUri: string;
  clientName?: string;
  scope?: string;
  fetchImpl?: typeof fetch;
}): Promise<DynamicClientRegistrationResult> {
  const endpointCheck = validateOAuthUrl(params.registrationEndpoint, { allowLoopbackHttp: true });
  if (!endpointCheck.ok || !endpointCheck.url) {
    return { ok: false, error: endpointCheck.error || "Invalid registration endpoint." };
  }
  const redirectCheck = validateLoopbackRedirectUri(params.redirectUri);
  if (!redirectCheck.ok || !redirectCheck.url) {
    return { ok: false, error: redirectCheck.error || "Invalid loopback redirect URI." };
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DCR_TIMEOUT_MS);
  try {
    const res = await fetchImpl(endpointCheck.url.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        client_name: params.clientName?.trim() || "Bitter AI",
        redirect_uris: [redirectCheck.url.toString()],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...(params.scope?.trim() ? { scope: params.scope.trim() } : {}),
      }),
      redirect: "error",
      signal: controller.signal,
      cache: "no-store",
    });

    const text = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        error: `Dynamic client registration failed (${res.status}): ${redactOAuthErrorText(text)}`,
      };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { ok: false, error: "Dynamic client registration returned invalid JSON." };
    }

    const clientId = typeof parsed.client_id === "string" ? parsed.client_id.trim() : "";
    if (!clientId) {
      return { ok: false, error: "Dynamic client registration response missing client_id." };
    }
    const clientSecret =
      typeof parsed.client_secret === "string" && parsed.client_secret.trim()
        ? parsed.client_secret.trim()
        : undefined;

    return { ok: true, clientId, clientSecret };
  } catch (err) {
    return {
      ok: false,
      error: redactOAuthErrorText(
        err instanceof Error ? err.message : "Dynamic client registration failed."
      ),
    };
  } finally {
    clearTimeout(timer);
  }
}
