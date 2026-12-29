import { randomUUID } from "node:crypto";
import { readAliasedValue, readOptionalString } from "@/lib/chat/tools/arguments";
import type OpenAI from "openai";
import { callMcpServerTool, getCachedMcpStatusMap } from "@/lib/mcp-client";
import { readMcpServers, slugifyMcpId } from "@/lib/mcp-store";
import {
  deriveBrandIconUrl,
  deriveBrandNameFromUrl,
  discoverOAuthMetadata,
  getOAuthConnectionByMcpServerId,
  getOAuthConnectionByResourceUrl,
  normalizeResourceUrlForCompare,
  validateOAuthUrl,
} from "@/lib/oauth";
import { parseLenientJson } from "@/lib/stream-guard/xml-parser";
import { redactSecrets } from "@/lib/secret-mask";
import { resolveLazyMcpToolSchemas } from "@/lib/token-optimizer";
import type { McpToolCallItem, OAuthConnectionCardItem } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export function handleLoadMcpTools(
  context: Pick<
    ToolExecutionContext,
    | "activeMcpBindings" | "args" | "call" | "chatMessages" | "loadedLazyMcpTools"
    | "mcpBindingMap" | "send" | "toolsUsed"
  >,
): ToolExecutionResult {
  const {
    args,
    activeMcpBindings,
    mcpBindingMap,
    loadedLazyMcpTools,
    toolsUsed,
    send,
    chatMessages,
    call,
   } = context;
  const serverFilter = readOptionalString(args.server);
  const queryFilter = readOptionalString(args.query);
  const resolved = resolveLazyMcpToolSchemas(activeMcpBindings, {
    server: serverFilter,
    query: queryFilter,
  });
  for (const t of resolved.tools) {
    const binding = mcpBindingMap.get(t.name);
    if (binding && !loadedLazyMcpTools.has(t.name)) {
      loadedLazyMcpTools.set(t.name, {
        type: "function",
        function: {
          name: binding.functionName,
          description: `[MCP: ${binding.server.name}] ${binding.tool.description}`.slice(0, 260),
          parameters: t.parameters as OpenAI.FunctionParameters,
        },
      });
    }
  }
  toolsUsed.push("load_mcp_tools");
  send("tool_call", {
    name: "load_mcp_tools",
    path: serverFilter || queryFilter || "all",
    count: resolved.tools.length,
  });

  let payload: Record<string, unknown>;
  if (resolved.tools.length > 0) {
    payload = { ...resolved, ok: true, status: "loaded" };
  } else {
    const serverFilterLower = (serverFilter || "").trim().toLowerCase();
    const hasActiveMatch =
      !serverFilterLower
        ? activeMcpBindings.length > 0
        : activeMcpBindings.some(
            (b) =>
              b.server.id.toLowerCase() === serverFilterLower ||
              b.server.name.toLowerCase().includes(serverFilterLower)
          );
    const configuredMatch = serverFilterLower
      ? readMcpServers().find(
          (s) =>
            s.id.toLowerCase() === serverFilterLower ||
            s.name.toLowerCase().includes(serverFilterLower)
        )
      : undefined;
    const cachedStatus = configuredMatch ? getCachedMcpStatusMap()[configuredMatch.id] : undefined;

    if (hasActiveMatch) {
      payload = {
        ...resolved,
        ok: true,
        status: "no_matching_tools",
        hint: "Server is connected, but no tools matched that query filter.",
      };
    } else if (configuredMatch && cachedStatus?.needsOAuth) {
      payload = {
        ...resolved,
        ok: true,
        status: "needs_auth",
        serverUrl: configuredMatch.url,
        hint: "This MCP server is installed but requires OAuth sign-in. Call `propose_connection` with its URL so the user can sign in with 1 click.",
      };
    } else {
      payload = {
        ...resolved,
        ok: true,
        status: "not_installed",
        hint: "No matching connected MCP server is installed yet. Call `propose_connection` with the server URL to show an interactive 1-click Sign-In card directly in chat.",
      };
    }
  }
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(payload),
  });
}

export async function handleProposeConnection(
  context: Pick<
    ToolExecutionContext,
    "args" | "call" | "chatMessages" | "collectedToolItems" | "send" | "toolsUsed"
  >
): Promise<ToolExecutionResult> {
  const { args, call, chatMessages, collectedToolItems, send, toolsUsed } = context;
  const rawUrl =
    readOptionalString(args.resource_url) ||
    readOptionalString(args.url) ||
    readOptionalString(args.endpoint) ||
    "";
  const urlCheck = validateOAuthUrl(rawUrl, { allowLoopbackHttp: true });
  if (!urlCheck.ok || !urlCheck.url) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: urlCheck.error || "Provide a valid HTTPS (or loopback HTTP) resource_url.",
      }),
    });
    return;
  }

  const resourceUrl = urlCheck.url.toString();
  const rawKind = readOptionalString(args.kind);
  const connectionKind: "mcp" | "provider" | "custom" =
    rawKind === "provider" || rawKind === "custom" ? rawKind : "mcp";
  const explicitName = readOptionalString(args.name);
  const reason = readOptionalString(args.reason);
  const rawScopes = Array.isArray(args.scopes)
    ? args.scopes.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    : undefined;

  let wwwAuthenticate: string | undefined;
  if (connectionKind === "mcp") {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4_500);
      try {
        const probe = await fetch(resourceUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "bitter-ai", version: "0.1.0" },
            },
          }),
          redirect: "error",
          signal: controller.signal,
          cache: "no-store",
        });
        if (probe.status === 401) {
          wwwAuthenticate = probe.headers.get("www-authenticate") ?? undefined;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Non-fatal; continue to .well-known discovery
    }
  }

  const disc = await discoverOAuthMetadata(resourceUrl, { wwwAuthenticate });
  const existingMcpByUrl =
    connectionKind === "mcp"
      ? readMcpServers().find(
          (s) =>
            s.transport === "http" &&
            normalizeResourceUrlForCompare(s.url) === normalizeResourceUrlForCompare(resourceUrl)
        )
      : undefined;
  const brandName =
    explicitName ||
    existingMcpByUrl?.name ||
    disc.metadata?.brandName ||
    deriveBrandNameFromUrl(resourceUrl);
  const mcpServerId =
    connectionKind === "mcp" ? existingMcpByUrl?.id || slugifyMcpId(brandName) : undefined;
  const existingConn =
    (mcpServerId ? getOAuthConnectionByMcpServerId(mcpServerId) : null) ??
    getOAuthConnectionByResourceUrl(resourceUrl);
  const scopes = rawScopes ?? disc.metadata?.scopesSupported?.slice(0, 8);
  const protocolLabel = disc.ok
    ? disc.metadata?.registrationEndpoint
      ? "PKCE S256 · DCR"
      : "OAuth 2.0 · PKCE"
    : "OAuth 2.0 · Manual";

  const cardItem: OAuthConnectionCardItem = {
    id: `oauth_${randomUUID().slice(0, 10)}`,
    kind: "oauth_connection",
    mode: existingConn ? "reconnect" : "connect",
    connectionKind,
    name: brandName,
    resourceUrl,
    mcpServerId,
    connectionId: existingConn?.id,
    brandIconUrl:
      existingMcpByUrl?.avatarUrl ??
      disc.metadata?.brandIconUrl ??
      deriveBrandIconUrl(resourceUrl),
    wwwAuthenticate,
    protocolLabel,
    scopes,
    needsManualConfig: !disc.ok,
    reason,
    status: "pending",
  };

  collectedToolItems.push(cardItem);
  toolsUsed.push("propose_connection");
  send("tool_call", {
    name: "propose_connection",
    path: `${brandName} (${resourceUrl})`,
  });
  send("oauth_connection", cardItem);

  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({
      ok: true,
      status: "card_shown",
      brandName,
      resourceUrl,
      protocol: protocolLabel,
      oauthDiscovered: disc.ok,
      message:
        "Interactive Sign-In card is now shown to the user in chat. Briefly tell the user to click Sign in on the card above/below to complete authentication in Bitter's virtual browser.",
    }),
  });
}

function normalizeAndValidateMcpArgs(
  toolName: string,
  rawArgs: Record<string, unknown>,
  inputSchema: Record<string, unknown> | undefined
): { args: Record<string, unknown>; error?: string } {
  const normalized: Record<string, unknown> = { ...rawArgs };
  const props =
    inputSchema && typeof inputSchema.properties === "object" && inputSchema.properties
      ? (inputSchema.properties as Record<string, { type?: string }>)
      : {};
  const required = Array.isArray(inputSchema?.required)
    ? inputSchema.required.filter((k): k is string => typeof k === "string")
    : [];

  // Map common XML/LLM aliases for script/code & batch array parameters
  if ("code" in props && (!normalized.code || !String(normalized.code).trim())) {
    const alias = readAliasedValue(normalized, ["Code", "script", "Script", "js", "source"]);
    if (typeof alias === "string" && alias.trim()) normalized.code = alias;
  }
  if ("calls" in props && !Array.isArray(normalized.calls)) {
    const alias = readAliasedValue(normalized, ["calls", "Calls", "requests", "operations"]);
    if (Array.isArray(alias)) {
      normalized.calls = alias;
    } else if (typeof alias === "string" && alias.trim()) {
      const parsed = parseLenientJson(alias.trim());
      if (parsed.ok && Array.isArray(parsed.value)) normalized.calls = parsed.value;
    }
  }

  // Coerce stringified JSON arrays/objects declared in MCP inputSchema
  for (const [key, propSchema] of Object.entries(props)) {
    const val = normalized[key];
    if (typeof val !== "string" || !val.trim()) continue;
    if (propSchema?.type === "array" || propSchema?.type === "object") {
      const parsed = parseLenientJson(val.trim());
      if (
        parsed.ok &&
        ((propSchema.type === "array" && Array.isArray(parsed.value)) ||
          (propSchema.type === "object" && parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value)))
      ) {
        normalized[key] = parsed.value;
      }
    }
  }

  const missing: string[] = [];
  for (const reqKey of required) {
    const v = normalized[reqKey];
    const expectedType = props[reqKey]?.type;
    const isMissing =
      v === undefined ||
      v === null ||
      (typeof v === "string" && v.trim().length === 0) ||
      (expectedType === "array" && (!Array.isArray(v) || v.length === 0));
    if (isMissing) missing.push(reqKey);
  }
  if (missing.length > 0) {
    return {
      args: normalized,
      error: `Missing or empty required parameter(s) [${missing.join(", ")}] for MCP tool "${toolName}". Provide concrete non-empty values matching the tool schema.`,
    };
  }
  return { args: normalized };
}

export async function handleMcpTool(
  context: Pick<
    ToolExecutionContext,
    "args" | "call" | "chatMessages" | "mcpBindingMap" | "preExecutedMcp" | "send"
  > & {
    collectedToolItems?: ToolExecutionContext["collectedToolItems"];
    knownSecrets?: ToolExecutionContext["knownSecrets"];
  },
): Promise<ToolExecutionResult> {
  const {
    mcpBindingMap,
    call,
    preExecutedMcp,
    args,
    send,
    chatMessages,
    collectedToolItems,
    knownSecrets,
   } = context;
  const binding = mcpBindingMap.get(call.name)!;
  const checked = normalizeAndValidateMcpArgs(
    binding.tool.name,
    args,
    binding.tool.inputSchema as Record<string, unknown> | undefined
  );
  if (checked.error) {
    const siblingListTools = Array.from(mcpBindingMap.values())
      .filter(
        (b) =>
          b.server.id === binding.server.id &&
          b.functionName !== binding.functionName &&
          /^(?:list_|get_servers|search_|find_)/i.test(b.tool.name)
      )
      .map((b) => b.functionName)
      .slice(0, 3);
    const discoveryHint =
      siblingListTools.length > 0
        ? `Call ${siblingListTools.join(" or ")} first to discover valid parameter values, then retry ${binding.functionName}.`
        : undefined;
    const safeError = redactSecrets(checked.error, knownSecrets).slice(0, 240);
    const errItem: McpToolCallItem = {
      id: call.id || `mcp_${randomUUID().slice(0, 8)}`,
      kind: "mcp_tool",
      serverId: binding.server.id,
      serverName: binding.server.name,
      toolName: binding.tool.name,
      status: "error",
      error: safeError,
    };
    collectedToolItems?.push(errItem);
    send("tool_call", {
      id: errItem.id,
      name: "mcp_tool",
      path: `${binding.server.name} / ${binding.tool.name}`,
      status: "error",
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        invalidArguments: true,
        error: checked.error,
        ...(discoveryHint ? { hint: discoveryHint } : {}),
      }),
    });
    return;
  }
  const startedAt = Date.now();
  const wasPreExecuted = preExecutedMcp.has(call.id);
  const mcpRes =
    preExecutedMcp.get(call.id) ??
    (await callMcpServerTool(
      binding.server,
      binding.tool.name,
      checked.args,
      binding.tool.inputSchema
    ));
  const durationMs = wasPreExecuted ? undefined : Math.max(0, Date.now() - startedAt);
  const rawPreview = typeof mcpRes.output === "string"
    ? redactSecrets(mcpRes.output, knownSecrets).replace(/\s+/g, " ").trim().slice(0, 300)
    : "";
  const safeErr = !mcpRes.ok
    ? redactSecrets(mcpRes.error || "MCP tool execution failed", knownSecrets).slice(0, 240)
    : undefined;
  const mcpItem: McpToolCallItem = {
    id: call.id || `mcp_${randomUUID().slice(0, 8)}`,
    kind: "mcp_tool",
    serverId: binding.server.id,
    serverName: binding.server.name,
    toolName: binding.tool.name,
    status: mcpRes.ok ? "executed" : "error",
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(safeErr ? { error: safeErr } : {}),
    ...(rawPreview ? { outputPreview: rawPreview } : {}),
  };
  collectedToolItems?.push(mcpItem);
  send("tool_call", {
    id: mcpItem.id,
    name: "mcp_tool",
    path: `${binding.server.name} / ${binding.tool.name}`,
    status: mcpRes.ok ? "done" : "error",
  });

  if (!mcpRes.ok && mcpRes.needsOAuth && binding.server.url) {
    const alreadyEmitted = collectedToolItems?.some(
      (i) =>
        i.kind === "oauth_connection" &&
        (i.mcpServerId === binding.server.id ||
          normalizeResourceUrlForCompare(i.resourceUrl) ===
            normalizeResourceUrlForCompare(binding.server.url))
    );
    if (!alreadyEmitted) {
      const reconnectCard: OAuthConnectionCardItem = {
        id: `oauth_re_${randomUUID().slice(0, 10)}`,
        kind: "oauth_connection",
        mode: "reconnect",
        connectionKind: "mcp",
        name: binding.server.name,
        resourceUrl: binding.server.url,
        mcpServerId: binding.server.id,
        connectionId: mcpRes.oauthConnectionId,
        brandIconUrl: binding.server.avatarUrl || deriveBrandIconUrl(binding.server.url),
        wwwAuthenticate: mcpRes.wwwAuthenticate,
        protocolLabel: "OAuth 2.0 · PKCE",
        reason: `Authentication required before running ${binding.tool.name}.`,
        status: "pending",
      };
      collectedToolItems?.push(reconnectCard);
      send("oauth_connection", reconnectCard);
    }
  }

  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: mcpRes.ok
      ? mcpRes.output
      : JSON.stringify({
          error: mcpRes.error || "MCP tool execution failed",
          ...(mcpRes.needsOAuth ? { needsOAuth: true } : {}),
          output: mcpRes.output,
        }),
  });
}

export function handleUnknownTool(context: Pick<ToolExecutionContext, "call" | "chatMessages">): ToolExecutionResult {
  const { chatMessages, call } = context;
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: `Unknown tool: ${call.name}`,
  });
}
