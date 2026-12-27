import { readAliasedValue, readOptionalString } from "@/lib/chat/tools/arguments";
import type OpenAI from "openai";
import { callMcpServerTool } from "@/lib/mcp-client";
import { parseLenientJson } from "@/lib/stream-guard/xml-parser";
import { resolveLazyMcpToolSchemas } from "@/lib/token-optimizer";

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
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(resolved),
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
  >,
): Promise<ToolExecutionResult> {
  const {
    mcpBindingMap,
    call,
    preExecutedMcp,
    args,
    send,
    chatMessages,
   } = context;
  const binding = mcpBindingMap.get(call.name)!;
  const checked = normalizeAndValidateMcpArgs(
    binding.tool.name,
    args,
    binding.tool.inputSchema as Record<string, unknown> | undefined
  );
  if (checked.error) {
    send("tool_call", {
      name: "mcp_tool",
      path: `${binding.server.name} / ${binding.tool.name}`,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        invalidArguments: true,
        error: checked.error,
      }),
    });
    return;
  }
  const mcpRes =
    preExecutedMcp.get(call.id) ??
    (await callMcpServerTool(
      binding.server,
      binding.tool.name,
      checked.args,
      binding.tool.inputSchema
    ));
  send("tool_call", {
    name: "mcp_tool",
    path: `${binding.server.name} / ${binding.tool.name}`,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: mcpRes.ok
      ? mcpRes.output
      : JSON.stringify({
          error: mcpRes.error || "MCP tool execution failed",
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
