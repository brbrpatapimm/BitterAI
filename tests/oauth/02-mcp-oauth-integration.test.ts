import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleLoadMcpTools, handleMcpTool, handleProposeConnection } from "@/lib/chat/tools/mcp-tools";
import { runHttpMcpSequence } from "@/lib/mcp/http-transport";
import { McpAuthRequiredError } from "@/lib/mcp/types";
import { upsertOAuthConnection } from "@/lib/oauth";
import type { AgentToolItem } from "@/lib/types";

vi.mock("server-only", () => ({}));

describe("MCP OAuth integration, 401 refresh retry, and propose_connection chat card", () => {
  let tmpDir = "";
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-mcp-oauth-"));
    process.env.BITTER_DATA_DIR = tmpDir;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    delete process.env.BITTER_DATA_DIR;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("injects Bearer token from OAuth vault, refreshes once on 401, and retries cleanly", async () => {
    const nowIso = new Date().toISOString();
    upsertOAuthConnection(
      {
        id: "mcp:wispbyte",
        name: "Wispbyte",
        kind: "mcp",
        resourceUrl: "https://wispbyte.com/mcp",
        authorizationEndpoint: "https://wispbyte.com/oauth/authorize",
        tokenEndpoint: "https://wispbyte.com/oauth/token",
        clientId: "cid-wisp",
        accessToken: "stale-access-token",
        refreshToken: "valid-refresh-token",
        expiresAt: Date.now() + 600_000,
        mcpServerId: "wispbyte",
        status: "connected",
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      tmpDir
    );

    let mcpCalls = 0;
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://wispbyte.com/oauth/token") {
        return new Response(
          JSON.stringify({ access_token: "fresh-access-token", expires_in: 3600 }),
          { status: 200 }
        );
      }
      if (url === "https://wispbyte.com/mcp") {
        mcpCalls += 1;
        const authHeader = (init?.headers as Record<string, string>)?.Authorization;
        if (authHeader === "Bearer stale-access-token") {
          return new Response("Unauthorized", {
            status: 401,
            headers: { "WWW-Authenticate": 'Bearer resource_metadata="https://wispbyte.com/.well-known/oauth-protected-resource"' },
          });
        }
        const body = JSON.parse(String(init?.body || "{}")) as { id?: number; method?: string };
        if (body.method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocolVersion: "2024-11-05",
                serverInfo: {
                  name: "Wispbyte MCP",
                  icons: [{ src: "https://wispbyte.com/icon.png" }],
                },
              },
            }),
            { status: 200 }
          );
        }
        if (body.method === "tools/list") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { tools: [{ name: "deploy_bot", description: "Deploy bot" }] },
            }),
            { status: 200 }
          );
        }
        return new Response("", { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const result = await runHttpMcpSequence(
      {
        id: "wispbyte",
        name: "Wispbyte",
        transport: "http",
        url: "https://wispbyte.com/mcp",
        enabled: true,
        source: "bitter",
      },
      async (call, meta) => {
        const list = (await call("tools/list", {})) as { tools: Array<{ name: string }> };
        return { tools: list.tools, icon: meta.brandIconUrl };
      }
    );

    expect(mcpCalls).toBeGreaterThanOrEqual(3);
    expect(result.tools).toHaveLength(1);
    expect(result.icon).toBe("https://wispbyte.com/icon.png");
  });

  it("throws McpAuthRequiredError when server returns 401 with no OAuth connection", async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response("Unauthorized", {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer realm="mcp"' },
      });
    }) as unknown as typeof fetch;

    await expect(
      runHttpMcpSequence(
        {
          id: "unauthed",
          name: "Unauthed",
          transport: "http",
          url: "https://unauthed.example.com/mcp",
          enabled: true,
          source: "bitter",
        },
        async (call) => call("tools/list", {})
      )
    ).rejects.toBeInstanceOf(McpAuthRequiredError);
  });

  it("reports not_installed on load_mcp_tools when server is missing and emits brand-aware Sign-In card via propose_connection", async () => {
    const chatMessages: Array<{ role: string; tool_call_id?: string; content: string }> = [];
    const sent: Array<{ event: string; data: unknown }> = [];
    const send = ((event: string, data: unknown) => {
      sent.push({ event, data });
    }) as never;

    handleLoadMcpTools({
      activeMcpBindings: [],
      args: { server: "wispbyte" },
      call: { id: "c1", name: "load_mcp_tools", arguments: "{}" },
      chatMessages: chatMessages as never,
      loadedLazyMcpTools: new Map(),
      mcpBindingMap: new Map(),
      send,
      toolsUsed: [],
    });

    const loadPayload = JSON.parse(chatMessages[0]!.content) as { ok: boolean; status: string };
    expect(loadPayload.ok).toBe(true);
    expect(loadPayload.status).toBe("not_installed");

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://wispbyte.com/mcp") {
        return new Response("Unauthorized", {
          status: 401,
          headers: { "WWW-Authenticate": 'Bearer resource_metadata="https://wispbyte.com/.well-known/oauth-protected-resource"' },
        });
      }
      if (url === "https://wispbyte.com/.well-known/oauth-protected-resource") {
        return new Response(
          JSON.stringify({
            resource: "https://wispbyte.com/mcp",
            resource_name: "Wispbyte",
            authorization_servers: ["https://wispbyte.com"],
            scopes_supported: ["servers:read", "servers:deploy"],
          }),
          { status: 200 }
        );
      }
      if (url === "https://wispbyte.com/.well-known/oauth-authorization-server") {
        return new Response(
          JSON.stringify({
            issuer: "https://wispbyte.com",
            authorization_endpoint: "https://wispbyte.com/oauth/authorize",
            token_endpoint: "https://wispbyte.com/oauth/token",
            registration_endpoint: "https://wispbyte.com/oauth/register",
          }),
          { status: 200 }
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const collectedToolItems: AgentToolItem[] = [];
    const toolsUsed: string[] = [];
    await handleProposeConnection({
      args: { resource_url: "https://wispbyte.com/mcp", name: "Wispbyte" },
      call: { id: "c2", name: "propose_connection", arguments: "{}" },
      chatMessages: chatMessages as never,
      collectedToolItems,
      send,
      toolsUsed,
    });

    expect(toolsUsed).toContain("propose_connection");
    expect(collectedToolItems).toHaveLength(1);
    const card = collectedToolItems[0];
    expect(card?.kind).toBe("oauth_connection");
    if (card?.kind === "oauth_connection") {
      expect(card.name).toBe("Wispbyte");
      expect(card.protocolLabel).toBe("PKCE S256 · DCR");
      expect(card.brandIconUrl).toContain("wispbyte.com");
      expect(card.scopes).toEqual(["servers:read", "servers:deploy"]);
    }
    expect(sent.some((s) => s.event === "oauth_connection")).toBe(true);
  });

  it("emits an automatic reconnect card in chat when an MCP tool returns 401", async () => {
    globalThis.fetch = vi.fn(async () => new Response("Unauthorized", { status: 401 })) as unknown as typeof fetch;

    const collectedToolItems: AgentToolItem[] = [];
    const sent: Array<{ event: string; data: unknown }> = [];
    const binding = {
      functionName: "mcp__wispbyte__deploy",
      server: {
        id: "wispbyte",
        name: "Wispbyte",
        transport: "http" as const,
        url: "https://wispbyte.com/mcp",
        enabled: true,
        source: "bitter" as const,
      },
      tool: {
        name: "deploy",
        description: "Deploy bot",
        inputSchema: { type: "object", properties: {} },
      },
    };

    await handleMcpTool({
      args: {},
      call: { id: "c3", name: "mcp__wispbyte__deploy", arguments: "{}" },
      chatMessages: [] as never,
      collectedToolItems,
      mcpBindingMap: new Map([["mcp__wispbyte__deploy", binding]]),
      preExecutedMcp: new Map(),
      send: ((event: string, data: unknown) => sent.push({ event, data })) as never,
    });

    expect(collectedToolItems.some((i) => i.kind === "oauth_connection" && i.mode === "reconnect")).toBe(true);
    expect(sent.some((s) => s.event === "oauth_connection")).toBe(true);
  });
});
