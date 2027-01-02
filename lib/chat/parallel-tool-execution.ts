import { createParallelToolResults } from "./parallel-tool-results";
import type { ParallelToolHandler } from "./parallel-tool-input";
import { scheduleWebSearch, scheduleScrapeUrl, scheduleGenerateImage, scheduleMcp } from "./parallel-web-tasks";
import { scheduleReadFile, scheduleListFiles, scheduleSearchCode, scheduleFindSymbol, scheduleGetDependencyGraph } from "./parallel-file-tasks";
import { scheduleRepoMap, scheduleFindCallers, scheduleReadSymbol, scheduleLspQuery, scheduleSemanticCodeSearch, scheduleGitInspect, scheduleLspDiagnostics } from "./parallel-intel-tasks";
import { collectSafeLeadingParallelCalls, runBoundedParallel } from "@/lib/chat/parallel-tools";
import { isReadOnlyMcpToolName } from "@/lib/chat/tools/mcp-tools";
import { parseLenientJson } from "@/lib/stream-guard/xml-parser";
import { isToolAllowedForTurn } from "./tool-access";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

const parallelHandlers = new Map<string, { local: boolean; run: ParallelToolHandler }>([
  ["web_search", { local: false, run: scheduleWebSearch }],
  ["scrape_url", { local: false, run: scheduleScrapeUrl }],
  ["generate_image", { local: true, run: scheduleGenerateImage }],
  ["read_file", { local: true, run: scheduleReadFile }],
  ["list_files", { local: true, run: scheduleListFiles }],
  ["search_code", { local: true, run: scheduleSearchCode }],
  ["find_symbol", { local: true, run: scheduleFindSymbol }],
  ["get_dependency_graph", { local: true, run: scheduleGetDependencyGraph }],
  ["repo_map", { local: true, run: scheduleRepoMap }],
  ["find_callers", { local: true, run: scheduleFindCallers }],
  ["read_symbol", { local: true, run: scheduleReadSymbol }],
  ["lsp_query", { local: true, run: scheduleLspQuery }],
  ["semantic_code_search", { local: true, run: scheduleSemanticCodeSearch }],
  ["git_inspect", { local: true, run: scheduleGitInspect }],
  ["lsp_diagnostics", { local: true, run: scheduleLspDiagnostics }],
]);

interface PreExecuteParallelToolsInput {
  calls: import("@/lib/stream-guard").ParsedToolCall[];
  allowedAgentToolNames: PreparedChatTurn["allowedAgentToolNames"];
  agentPrefs: PreparedChatTurn["agentPrefs"];
  mcpBindingMap: PreparedChatTurn["mcpBindingMap"];
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  request: Request;
}

export async function preExecuteParallelTools({
  calls,
  allowedAgentToolNames,
  agentPrefs,
  mcpBindingMap,
  canUseLocalFs,
  toolTurn,
  request,
}: PreExecuteParallelToolsInput) {
  const isBindingReadOnlyMcp = (name: string): boolean => {
    const binding = mcpBindingMap.get(name);
    return Boolean(binding && isReadOnlyMcpToolName(binding.tool.name));
  };
  const results = createParallelToolResults();

  const safeParallelCalls = collectSafeLeadingParallelCalls(
    calls.filter((call) => isToolAllowedForTurn(call.name, allowedAgentToolNames, agentPrefs.localOnlyPrivacyMode)),
    {
      isReadOnlyMcpTool: isBindingReadOnlyMcp,
    }
  );
  if (safeParallelCalls.length >= 2) {
    const seenImageSavePaths = new Set<string>();
    const seenMcpKeys = new Set<string>();
    const parallelTasks: Array<() => Promise<void>> = [];
    for (const c of safeParallelCalls) {
      const parsed = c.arguments ? parseLenientJson(c.arguments) : { ok: true, value: {} };
      if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
        continue;
      }
      const cArgs = parsed.value as Record<string, unknown>;
      const handler = parallelHandlers.get(c.name);
      const input = { ...results, c, cArgs, parallelTasks, seenImageSavePaths, toolTurn, mcpBindingMap };
      if (handler && (!handler.local || canUseLocalFs)) {
        handler.run(input);
      } else if (isBindingReadOnlyMcp(c.name)) {
        scheduleMcp({ ...input, seenMcpKeys });
      }
    }
    if (parallelTasks.length >= 2) {
      await runBoundedParallel(parallelTasks, 6, request.signal);
    }
  }

  return results;
}
