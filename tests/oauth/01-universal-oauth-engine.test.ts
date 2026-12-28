import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  completeUniversalOAuthCallback,
  disconnectOAuthConnection,
  discoverOAuthMetadata,
  getOAuthVaultPath,
  getValidOAuthAccessToken,
  listPublicOAuthConnections,
  parseWwwAuthenticateHeader,
  startUniversalOAuthFlow,
  upsertOAuthConnection,
  validateLoopbackRedirectUri,
  validateOAuthUrl,
} from "@/lib/oauth";

vi.mock("server-only", () => ({}));

describe("Universal OAuth 2.0 Engine & Encrypted Vault", () => {
  let tmpDir = "";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-oauth-"));
    process.env.BITTER_DATA_DIR = tmpDir;
  });

  afterEach(() => {
    delete process.env.BITTER_DATA_DIR;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces strict HTTPS / loopback URL security, blocks SSRF targets, locks redirect_uri, and redacts secrets", async () => {
    const { redactOAuthErrorText } = await import("@/lib/oauth");
    expect(validateOAuthUrl("https://wispbyte.com/mcp").ok).toBe(true);
    expect(validateOAuthUrl("http://127.0.0.1:4123/mcp").ok).toBe(true);
    expect(validateOAuthUrl("http://evil.example.com/mcp").ok).toBe(false);
    expect(validateOAuthUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateOAuthUrl("https://user:pass@wispbyte.com/mcp").ok).toBe(false);
    // Block SSRF private/metadata targets even over HTTPS
    expect(validateOAuthUrl("https://169.254.169.254/latest/meta-data").ok).toBe(false);
    expect(validateOAuthUrl("https://metadata.google.internal/computeMetadata/v1").ok).toBe(false);
    expect(validateOAuthUrl("https://10.0.0.1/mcp").ok).toBe(false);
    expect(validateOAuthUrl("https://192.168.1.10/mcp").ok).toBe(false);
    expect(validateOAuthUrl("https://[::ffff:169.254.169.254]/mcp").ok).toBe(false);

    expect(validateLoopbackRedirectUri("http://127.0.0.1:3000/api/oauth/callback").ok).toBe(true);
    expect(validateLoopbackRedirectUri("http://localhost:3000/api/oauth/callback").ok).toBe(true);
    expect(validateLoopbackRedirectUri("https://evil.example.com/api/oauth/callback").ok).toBe(false);
    expect(validateLoopbackRedirectUri("http://127.0.0.1:3000/other").ok).toBe(false);
    expect(validateLoopbackRedirectUri("http://127.0.0.1:3000/api/oauth/callback?extra=1").ok).toBe(false);
    expect(validateLoopbackRedirectUri("http://127.0.0.1:3000/api/oauth/callback#frag").ok).toBe(false);

    const redacted = redactOAuthErrorText(
      "access_token=abc123secret code_verifier=ver999secret Basic dXNlcjpwYXNzMTIzNA=="
    );
    expect(redacted).toContain("access_token=[REDACTED]");
    expect(redacted).toContain("code_verifier=[REDACTED]");
    expect(redacted).toContain("Basic [REDACTED]");
    expect(redacted).not.toContain("$1");
    expect(redacted).not.toContain("abc123secret");
  });

  it("parses WWW-Authenticate challenges and discovers RFC 9728 + RFC 8414 metadata", async () => {
    const parsed = parseWwwAuthenticateHeader(
      'Bearer realm="mcp", resource_metadata="https://wispbyte.com/.well-known/oauth-protected-resource", scope="servers:read servers:deploy"'
    );
    expect(parsed.resourceMetadata).toBe("https://wispbyte.com/.well-known/oauth-protected-resource");
    expect(parsed.scope).toBe("servers:read servers:deploy");

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://wispbyte.com/.well-known/oauth-protected-resource") {
        return new Response(
          JSON.stringify({
            resource: "https://wispbyte.com/mcp",
            resource_name: "Wispbyte MCP",
            authorization_servers: ["https://auth.wispbyte.com"],
            scopes_supported: ["servers:read", "servers:deploy"],
          }),
          { status: 200 }
        );
      }
      if (url === "https://auth.wispbyte.com/.well-known/oauth-authorization-server") {
        return new Response(
          JSON.stringify({
            issuer: "https://auth.wispbyte.com",
            authorization_endpoint: "https://auth.wispbyte.com/oauth/authorize",
            token_endpoint: "https://auth.wispbyte.com/oauth/token",
            registration_endpoint: "https://auth.wispbyte.com/oauth/register",
            revocation_endpoint: "https://auth.wispbyte.com/oauth/revoke",
            code_challenge_methods_supported: ["S256"],
          }),
          { status: 200 }
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const disc = await discoverOAuthMetadata("https://wispbyte.com/mcp", {
      wwwAuthenticate: 'Bearer resource_metadata="https://wispbyte.com/.well-known/oauth-protected-resource"',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(disc.ok).toBe(true);
    expect(disc.metadata?.brandName).toBe("Wispbyte MCP");
    expect(disc.metadata?.authorizationEndpoint).toBe("https://auth.wispbyte.com/oauth/authorize");
    expect(disc.metadata?.registrationEndpoint).toBe("https://auth.wispbyte.com/oauth/register");
    expect(disc.metadata?.brandIconUrl).toContain("wispbyte.com");
  });

  it("completes full DCR + PKCE start, callback exchange, encrypted storage, and replay rejection", async () => {
    const plainAccess = "access_tok_super_secret_123456";
    const plainRefresh = "refresh_tok_super_secret_987654";
    const plainSecret = "client_sec_super_secret_abcdef";

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-protected-resource")) {
        return new Response(
          JSON.stringify({
            resource: "https://demo.mcp.dev/mcp",
            authorization_servers: ["https://demo.mcp.dev"],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return new Response(
          JSON.stringify({
            issuer: "https://demo.mcp.dev",
            authorization_endpoint: "https://demo.mcp.dev/authorize",
            token_endpoint: "https://demo.mcp.dev/token",
            registration_endpoint: "https://demo.mcp.dev/register",
            revocation_endpoint: "https://demo.mcp.dev/revoke",
          }),
          { status: 200 }
        );
      }
      if (url === "https://demo.mcp.dev/register") {
        return new Response(
          JSON.stringify({ client_id: "dcr-client-42", client_secret: plainSecret }),
          { status: 201 }
        );
      }
      if (url === "https://demo.mcp.dev/token") {
        const body = String(init?.body || "");
        expect(body).toContain("code_verifier=");
        expect(body).toContain("code=auth-code-99");
        return new Response(
          JSON.stringify({
            access_token: plainAccess,
            refresh_token: plainRefresh,
            expires_in: 3600,
            token_type: "Bearer",
            scope: "read write",
          }),
          { status: 200 }
        );
      }
      if (url === "https://demo.mcp.dev/revoke") {
        return new Response("", { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const started = await startUniversalOAuthFlow({
      origin: "http://127.0.0.1:3000",
      resourceUrl: "https://demo.mcp.dev/mcp",
      kind: "mcp",
      mcpServerId: "demo-mcp",
      baseDataDir: tmpDir,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(started.ok).toBe(true);
    expect(started.authorizationUrl).toContain("code_challenge_method=S256");
    expect(started.authorizationUrl).toContain("client_id=dcr-client-42");

    const finished = await completeUniversalOAuthCallback({
      code: "auth-code-99",
      state: started.state,
      baseDataDir: tmpDir,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(finished.ok).toBe(true);
    expect(finished.connection?.status).toBe("connected");
    expect(finished.connection?.hasAccessToken).toBe(true);
    expect(finished.connection?.hasRefreshToken).toBe(true);

    // State replay must be rejected
    const replay = await completeUniversalOAuthCallback({
      code: "auth-code-99",
      state: started.state,
      baseDataDir: tmpDir,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(replay.ok).toBe(false);

    // Raw vault file on disk must NEVER store plaintext tokens or secrets
    const rawDisk = fs.readFileSync(getOAuthVaultPath(tmpDir), "utf8");
    expect(rawDisk).not.toContain(plainAccess);
    expect(rawDisk).not.toContain(plainRefresh);
    expect(rawDisk).not.toContain(plainSecret);

    // Public list exposes metadata without raw tokens
    const pubList = listPublicOAuthConnections(tmpDir);
    expect(pubList).toHaveLength(1);
    expect(JSON.stringify(pubList)).not.toContain(plainAccess);

    // Disconnect revokes and deletes cleanly
    const discRes = await disconnectOAuthConnection(finished.connection!.id, {
      baseDataDir: tmpDir,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(discRes.deleted).toBe(true);
    expect(listPublicOAuthConnections(tmpDir)).toHaveLength(0);
  });

  it("deduplicates concurrent token refreshes with a single-flight lock", async () => {
    const nowIso = new Date().toISOString();
    upsertOAuthConnection(
      {
        id: "mcp:refresh-test",
        name: "Refresh Test",
        kind: "mcp",
        resourceUrl: "https://refresh.example.com/mcp",
        authorizationEndpoint: "https://refresh.example.com/auth",
        tokenEndpoint: "https://refresh.example.com/token",
        clientId: "cid-1",
        accessToken: "old-token",
        refreshToken: "ref-token-1",
        expiresAt: Date.now() - 5_000,
        status: "connected",
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      tmpDir
    );

    let tokenCalls = 0;
    const mockFetch = vi.fn(async () => {
      tokenCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(
        JSON.stringify({
          access_token: "fresh-token-2",
          refresh_token: "ref-token-2",
          expires_in: 3600,
        }),
        { status: 200 }
      );
    });

    const [r1, r2, r3] = await Promise.all([
      getValidOAuthAccessToken("mcp:refresh-test", { baseDataDir: tmpDir, fetchImpl: mockFetch as unknown as typeof fetch }),
      getValidOAuthAccessToken("mcp:refresh-test", { baseDataDir: tmpDir, fetchImpl: mockFetch as unknown as typeof fetch }),
      getValidOAuthAccessToken("mcp:refresh-test", { baseDataDir: tmpDir, fetchImpl: mockFetch as unknown as typeof fetch }),
    ]);

    expect(tokenCalls).toBe(1);
    expect(r1.accessToken).toBe("fresh-token-2");
    expect(r2.accessToken).toBe("fresh-token-2");
    expect(r3.accessToken).toBe("fresh-token-2");
  });
});
