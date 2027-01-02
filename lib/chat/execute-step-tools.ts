import { resolveToolHandler } from "@/lib/chat/tools/registry";
import { withToolRecovery } from "@/lib/harness-iq";
import { budgetToolResultOutput } from "@/lib/efficiency/tool-result-budgeter";
import { classifyToolRiskTier } from "@/lib/permissions/policy";
import {
  evaluateWebTaintGuard,
  hasExplicitUserPushIntent,
  isWebTaintSourceTool,
} from "@/lib/security/web-taint-guard";
import { resolveSkillToolAlias } from "@/lib/skills/runtime-bridge";
import { isToolAllowedForTurn } from "./tool-access";
import { resolveLocalPath } from "@/lib/local-fs";
import { parseLenientJson } from "@/lib/stream-guard";
import { evaluateToolCallAgainstInstructions } from "@/lib/instructions/enforcement";
import type { UnifiedInstructionState } from "@/lib/instructions/state";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

function resolveToolTraceTarget(args: Record<string, unknown>) {
  return ["path", "symbol", "focus_query", "url", "query"]
    .map((key) => args[key])
    .find((value): value is string => typeof value === "string") ??
    (typeof args.command === "string" ? args.command.slice(0, 240) : undefined);
}

interface ExecuteStepToolsInput {
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  calls: import("@/lib/stream-guard").ParsedToolCall[];
  request: Request;
  allowedAgentToolNames: PreparedChatTurn["allowedAgentToolNames"];
  agentPrefs: PreparedChatTurn["agentPrefs"];
  toolStep: import("@/lib/chat/tools/context").ToolStepState;
  chatMessages: PreparedChatTurn["chatMessages"];
  ACTION_GUARD_TOOLS: Set<string>;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  loopBreaker: import("@/lib/bitter-guards").ToolLoopBreaker;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  mcpBindingMap: PreparedChatTurn["mcpBindingMap"];
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  toolsUsed: string[];
  message: PreparedChatTurn["message"];
  syncPlanToClient: (persist?: boolean, allowEmpty?: boolean) => void;
  planTrigger: PreparedChatTurn["planTrigger"];
  isPlanMode: PreparedChatTurn["isPlanMode"];
  preExecutedWebSearch: Map<string, { query: string; results: import("@/lib/web-tools").WebSearchResult[]; error?: string | undefined; }>;
  preExecutedScrapeUrl: Map<string, import("@/lib/web/scrape").ScrapeWebUrlResult>;
  attachments: PreparedChatTurn["attachments"];
  effectivePreset: PreparedChatTurn["effectivePreset"];
  liveIds: PreparedChatTurn["liveIds"];
  turnDirectVisionImages: { label: string; dataUrl: string; }[];
  cleanPreviewCounts: Map<string, number>;
  preExecutedGenerateImage: Map<string, import("@/lib/web-preview").GenerateVisualAssetResult>;
  preExecutedListFiles: Map<string, { resolvedDir: string; entries: string[]; error?: string | undefined; }>;
  fileMap: PreparedChatTurn["fileMap"];
  preExecutedReadFile: Map<string, { resolvedPath: string; content?: string | undefined; error?: string | undefined; }>;
  fileTimeTracker: import("@/lib/code-intel").FileTimeTracker;
  fileReadDedupCache: import("@/lib/efficiency-engine").FileReadDedupCache;
  step: number;
  preExecutedSearchCode: Map<string, { root: string; query: string; matches: import("@/lib/code-intel").CodeSearchMatch[]; filesScanned: number; truncated: boolean; error?: string | undefined; }>;
  preExecutedFindSymbol: Map<string, { symbol: string; definitions: import("@/lib/code-intel").SymbolLocation[]; references: import("@/lib/code-intel").SymbolLocation[]; filesScanned: number; error?: string | undefined; }>;
  preExecutedRepoMap: Map<string, import("@/lib/code-graph/types").RepoMapResult>;
  preExecutedFindCallers: Map<string, import("@/lib/code-graph/types").FindCallersResult>;
  preExecutedReadSymbol: Map<string, import("@/lib/code-graph/types").ReadSymbolResult>;
  preExecutedLspQuery: Map<string, import("@/lib/lsp-engine").LspQueryResult>;
  preExecutedSemanticSearch: Map<string, import("@/lib/semantic-code-search").SemanticCodeSearchResult>;
  preExecutedDepGraph: Map<string, { root: string; totalFiles: number; totalEdges: number; focus?: { file: string; imports: string[]; importedBy: string[]; } | undefined; topHubs: { file: string; importedByCount: number; importsCount: number; }[]; circularDeps: [string, string][]; }>;
  preExecutedGitInspect: Map<string, { ok: boolean; command: string; output: string; exitCode: number; }>;
  turnCheckpointId: string;
  checkpointOwner: PreparedChatTurn["checkpointOwner"];
  strategyTracker: import("@/lib/agent-brain").AdaptiveStrategyTracker;
  writeFileCountByPath: Map<string, number>;
  auth: PreparedChatTurn["auth"];
  activeWorkspaceId: PreparedChatTurn["activeWorkspaceId"];
  knownSecrets: PreparedChatTurn["knownSecrets"];
  isLocalMode: PreparedChatTurn["isLocalMode"];
  workspaceName: PreparedChatTurn["workspaceName"];
  stuckDetector: import("@/lib/swe-diagnostics").SemanticStuckDetector;
  isDesktopControlTurn: PreparedChatTurn["isDesktopControlTurn"];
  controlDeviceAuthorized: PreparedChatTurn["controlDeviceAuthorized"];
  isActiveDesktopContext: PreparedChatTurn["isActiveDesktopContext"];
  computerUseGuard: import("@/lib/mouse-control").ComputerUseActionGuard;
  historyRows: PreparedChatTurn["historyRows"];
  subagentModelChain: string[];
  modelChain: PreparedChatTurn["modelChain"];
  liveCatalog: PreparedChatTurn["liveCatalog"];
  activeConversationId: PreparedChatTurn["activeConversationId"];
  workspaceId: PreparedChatTurn["workspaceId"];
  localCwd: PreparedChatTurn["localCwd"];
  preExecutedLspDiag: Map<string, import("@/lib/lsp-types").FileDiagnosticsResult>;
  enabledSkills: PreparedChatTurn["enabledSkills"];
  loadedSkillSlugs: Set<string>;
  usedSkillsMap: Map<string, import("@/lib/types").SkillUsedEntry>;
  syncSkillsUsed: () => void;
  activeMcpBindings: PreparedChatTurn["activeMcpBindings"];
  loadedLazyMcpTools: Map<string, import("openai/resources/chat/completions/completions").ChatCompletionTool>;
  preExecutedMcp: Map<string, Awaited<ReturnType<typeof import("@/lib/mcp-client").callMcpServerTool>>>;
  autoDeepResearch: PreparedChatTurn["autoDeepResearch"];
  instructionState?: UnifiedInstructionState;
}

/** Strips model-injected API namespace prefixes (e.g. `default_api:edit_file`). */
export function normalizeModelToolName(rawName: string, allowedToolNames: ReadonlySet<string>): string {
  const direct = resolveSkillToolAlias(rawName);
  if (allowedToolNames.has(direct)) return direct;
  const stripped = rawName.replace(/^(?:default_api|functions|tools)[:.]/i, "").trim();
  if (stripped && stripped !== rawName) {
    const strippedCanonical = resolveSkillToolAlias(stripped);
    if (allowedToolNames.has(strippedCanonical)) return strippedCanonical;
  }
  return direct;
}

export async function executeStepTools(context: ExecuteStepToolsInput) {
  const { traceRecorder, calls, request, allowedAgentToolNames, agentPrefs, toolStep, chatMessages, ACTION_GUARD_TOOLS, turnProgress, canUseLocalFs, toolTurn, loopBreaker, send, mcpBindingMap, stuckDetector, autoDeepResearch } = context;
  traceRecorder.stepsCount += 1;
  traceRecorder.transition("execute_tools");
  const stepToolStartIdx = traceRecorder.getToolCount();
  const pendingSystemNudges: string[] = [];
  for (const rawCall of calls) {
    if (request.signal.aborted) break;
    const canonicalToolName = normalizeModelToolName(rawCall.name, allowedAgentToolNames);
    const call =
      canonicalToolName !== rawCall.name
        ? { ...rawCall, name: canonicalToolName }
        : rawCall;
    if (!isToolAllowedForTurn(call.name, allowedAgentToolNames, agentPrefs.localOnlyPrivacyMode)) {
      const errorMsg = `Tool "${call.name}" is not authorized in this turn.`;
      toolStep.blockedCallsInStep += 1;
      traceRecorder.recordTool({
        name: call.name,
        ok: false,
        durationMs: 0,
        error: errorMsg,
      });
      send("tool_call", {
        id: call.id,
        name: call.name,
        path: "blocked: unauthorized tool",
        status: "blocked",
        blocked: true,
        error: errorMsg,
      });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          blocked: true,
          error: errorMsg,
        }),
      });
      continue;
    }
    const prepareToolCall = () => {
      const toolStartedAt = Date.now();
      if (ACTION_GUARD_TOOLS.has(call.name)) {
        turnProgress.hadActionToolCall = true;
      }
      let args: Record<string, unknown> = {};
      if (call.arguments && call.arguments.trim()) {
        const parsedRes = parseLenientJson(call.arguments);
        if (
          parsedRes.ok &&
          parsedRes.value &&
          typeof parsedRes.value === "object" &&
          !Array.isArray(parsedRes.value)
        ) {
          args = parsedRes.value as Record<string, unknown>;
        } else {
          const errorMsg = `Malformed or truncated JSON arguments for "${call.name}". Retry with valid JSON or smaller parameter chunks.`;
          toolStep.blockedCallsInStep += 1;
          traceRecorder.recordTool({
            name: call.name,
            ok: false,
            durationMs: Date.now() - toolStartedAt,
            error: errorMsg,
          });
          send("tool_call", {
            id: call.id,
            name: call.name,
            path: "malformed tool arguments",
            status: "error",
            blocked: false,
            error: errorMsg,
          });
          chatMessages.push({
            role: "tool",
            tool_call_id: call.id,
            content: JSON.stringify({
              ok: false,
              error: errorMsg,
            }),
          });
          return { action: "continue" as const };
        }
      }

      const hasEditPayload =
        call.name !== "edit_file" ||
        Boolean(
          args.target ??
            args.Target ??
            args.target_content ??
            args.targetContent ??
            args.TargetContent ??
            args.old_string ??
            args.oldString ??
            args.old_text ??
            args.oldText ??
            args.old_str ??
            args.oldStr ??
            args.old ??
            args.find ??
            args.search ??
            args.before ??
            args.original ??
            args.edits ??
            args.Edits ??
            args.ReplacementChunks ??
            args.replacement_chunks ??
            args.chunks ??
            args.hunks ??
            args.start_anchor ??
            args.startAnchor ??
            args.StartAnchor ??
            args.insert_after ??
            args.insertAfter ??
            args.InsertAfter
        );
      const resolvedLoopPath =
        !hasEditPayload
          ? undefined
          : canUseLocalFs && typeof args.path === "string" && args.path.trim()
            ? resolveLocalPath(args.path, toolTurn.currentLocalCwd)
            : typeof args.path === "string"
              ? args.path
              : undefined;
      const loopCheck = loopBreaker.checkAndRecord(
        call.name,
        call.arguments || "{}",
        resolvedLoopPath
      );
      if (!loopCheck.allowed) {
        const isSoftContextDedupe = Boolean(
          loopCheck.message?.startsWith("ALREADY_IN_CONTEXT:")
        );
        const isSoftPacingBudget =
          loopCheck.reason === "exploration_budget" ||
          loopCheck.reason === "web_budget";
        if (!isSoftContextDedupe && !isSoftPacingBudget) {
          toolTurn.unrecoveredLoopBreaker = true;
        }
        toolStep.blockedCallsInStep += 1;
        traceRecorder.recordTool({
          name: call.name,
          ok: false,
          durationMs: Date.now() - toolStartedAt,
          error: loopCheck.message || loopCheck.reason,
          target: resolvedLoopPath,
        });
        send("tool_call", {
          id: call.id,
          name: call.name,
          path: typeof args.path === "string" ? args.path : "blocked by loop breaker",
          status: "blocked",
          blocked: true,
          reason: loopCheck.reason,
          error: loopCheck.message,
        });
        chatMessages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({
            blocked: true,
            reason: loopCheck.reason,
            error: loopCheck.message,
          }),
        });
        return { action: "continue" as const };
      }
      return { action: "proceed" as const, args, toolStartedAt };
    };
    const prepareToolCallResult = prepareToolCall();
    if (prepareToolCallResult?.action === "continue") continue;
    const { args, toolStartedAt } = prepareToolCallResult;
    const policyCheck = evaluateToolCallAgainstInstructions({
      toolName: call.name,
      args,
      cwd: canUseLocalFs ? toolTurn.currentLocalCwd : undefined,
      state: context.instructionState,
    });
    if (!policyCheck.allowed) {
      toolStep.blockedCallsInStep += 1;
      toolTurn.blockedByPolicyCount = (toolTurn.blockedByPolicyCount ?? 0) + 1;
      toolTurn.lastPolicyBlockReason = policyCheck.reason ?? "Blocked by active user instruction.";
      if (
        call.name === "write_file" ||
        call.name === "edit_file" ||
        call.name === "delete_file" ||
        call.name === "batch_edit_files"
      ) {
        toolTurn.hadEditAttempt = true;
        toolTurn.failedEditAttempts = (toolTurn.failedEditAttempts ?? 0) + 1;
      }
      traceRecorder.recordGuard(`instruction_blocked:${call.name}`);
      traceRecorder.recordTool({
        name: call.name,
        ok: false,
        durationMs: Date.now() - toolStartedAt,
        error: policyCheck.reason,
        target: policyCheck.target,
      });
      send("tool_call", {
        id: call.id,
        name: call.name,
        path: policyCheck.target || "blocked by user instruction",
        status: "blocked",
        blocked: true,
        policy: "instruction_constraint",
        ...(policyCheck.policyEventId ? { policyEventId: policyCheck.policyEventId } : {}),
        error: policyCheck.reason,
      });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          blocked: true,
          policy: "instruction_constraint",
          policyEventId: policyCheck.policyEventId,
          error: policyCheck.reason,
        }),
      });
      continue;
    }
    // Pre-Execution Web Taint Policy Gate (shared with sub-agents)
    const taintCheck = evaluateWebTaintGuard({
      toolName: call.name,
      args,
      taintSources: toolTurn.taintSources,
      actor: "parent",
      explicitUserPushIntent: hasExplicitUserPushIntent(context.message),
    });
    if (taintCheck.blocked && taintCheck.reason) {
      toolStep.blockedCallsInStep += 1;
      traceRecorder.recordGuard(`taint_blocked:${call.name}`);
      traceRecorder.recordTool({
        name: call.name,
        ok: false,
        durationMs: Date.now() - toolStartedAt,
        error: taintCheck.reason,
        target: taintCheck.target,
      });
      send("tool_call", {
        id: call.id,
        name: call.name,
        path: taintCheck.target || "blocked by web taint guard",
        status: "blocked",
        blocked: true,
        policy: "web_taint_guard",
        error: taintCheck.reason,
      });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          blocked: true,
          policy: "web_taint_guard",
          taintSources: toolTurn.taintSources,
          error: taintCheck.reason,
        }),
      });
      continue;
    }

    let capturedToolCallMeta: Record<string, unknown> | null = null;
    let emittedTerminalToolCall = false;
    const emitToolCallOnce = (payload: Record<string, unknown>) => {
      if (emittedTerminalToolCall) return;
      emittedTerminalToolCall = true;
      const resolvedPath =
        typeof payload.path === "string" && payload.path
          ? payload.path
          : typeof capturedToolCallMeta?.path === "string" && capturedToolCallMeta.path
            ? capturedToolCallMeta.path
            : undefined;
      send("tool_call", {
        ...(capturedToolCallMeta ?? {}),
        ...payload,
        id: call.id,
        name: call.name,
        ...(resolvedPath !== undefined ? { path: resolvedPath } : {}),
      });
    };
    const toolSend: typeof send = (event, data) => {
      if (event === "tool_call") {
        capturedToolCallMeta = {
          ...(capturedToolCallMeta ?? {}),
          ...(data as Record<string, unknown>),
        };
        return;
      }
      send(event, data);
    };
    const execution = resolveToolHandler(call.name, mcpBindingMap.has(call.name))({
      ...context,
      send: toolSend,
      args,
      call,
      pendingSystemNudges,
    });
    const toolResult = execution instanceof Promise ? await execution : execution;
    const flushCapturedOnEarlyExit = () => {
      if (!capturedToolCallMeta) return;
      const metaBlocked = Boolean(capturedToolCallMeta.blocked);
      const metaStatus =
        capturedToolCallMeta.status === "ok" ||
        capturedToolCallMeta.status === "error" ||
        capturedToolCallMeta.status === "blocked"
          ? capturedToolCallMeta.status
          : metaBlocked
            ? "blocked"
            : "ok";
      emitToolCallOnce({
        status: metaStatus,
        blocked: metaBlocked,
      });
    };
    if (toolResult === "continue") {
      flushCapturedOnEarlyExit();
      continue;
    }
    if (toolResult === "break") {
      flushCapturedOnEarlyExit();
      break;
    }
    if (toolResult === "return") {
      flushCapturedOnEarlyExit();
      return { action: "return" as const };
    }

    // PostToolUse Self-Healing Hook: attach deterministic `suggestedRecovery` pivot hints
    // whenever a tool fails or hits a known Windows/tray/CDP/search/editor snag.
    const recordToolResult = () => {
      const targetHint = resolveToolTraceTarget(args);
      const lastToolMsg = chatMessages[chatMessages.length - 1];
      if (
        lastToolMsg &&
        lastToolMsg.role === "tool" &&
        lastToolMsg.tool_call_id === call.id &&
        typeof lastToolMsg.content === "string"
      ) {
        const budgeted = budgetToolResultOutput(call.name, lastToolMsg.content);
        if (budgeted.truncated) {
          lastToolMsg.content = budgeted.content;
        }
      }
      if (
        lastToolMsg &&
        lastToolMsg.role === "tool" &&
        lastToolMsg.tool_call_id === call.id &&
        typeof lastToolMsg.content === "string" &&
        lastToolMsg.content.startsWith("{")
      ) {
        try {
          const parsedToolObj = JSON.parse(lastToolMsg.content) as Record<string, unknown>;
          if (parsedToolObj && typeof parsedToolObj === "object" && !Array.isArray(parsedToolObj)) {
            const enriched = withToolRecovery(call.name, args, parsedToolObj);
            if (enriched !== parsedToolObj) {
              lastToolMsg.content = JSON.stringify(enriched);
            }
            const exitCode =
              typeof parsedToolObj.exitCode === "number" ? parsedToolObj.exitCode : undefined;
            const isBlocked = Boolean(parsedToolObj.blocked);
            const toolOk =
              parsedToolObj.ok !== false &&
              parsedToolObj.applied !== false &&
              !parsedToolObj.error &&
              !isBlocked &&
              (exitCode === undefined || exitCode === 0);
            const errorText = !toolOk
              ? String(parsedToolObj.error || (exitCode !== undefined ? `exitCode=${exitCode}` : "failed"))
              : undefined;
            const resolvedRollbackPath =
              canUseLocalFs && typeof args.path === "string" && args.path.trim()
                ? resolveLocalPath(args.path, toolTurn.currentLocalCwd)
                : typeof args.path === "string"
                  ? args.path
                  : undefined;
            if (toolOk) {
              loopBreaker.recordSuccessfulWebCall(call.name, resolvedRollbackPath);
            } else if (!isBlocked) {
              loopBreaker.rollbackFailedCall(
                call.name,
                call.arguments || "{}",
                resolvedRollbackPath
              );
            }
            if (
              call.name === "web_search" ||
              call.name === "scrape_url" ||
              call.name === "crawl_site" ||
              call.name === "deep_research" ||
              call.name === "virtual_browser" ||
              call.name === "open_virtual_browser" ||
              call.name === "control_app" ||
              call.name === "inspect_image"
            ) {
              toolTurn.nonEditToolsTotal = (toolTurn.nonEditToolsTotal ?? 0) + 1;
              if (!toolOk) {
                toolTurn.nonEditToolsFailed = (toolTurn.nonEditToolsFailed ?? 0) + 1;
              }
            }
            if (
              errorText &&
              /kill-switch|manual_mouse_override/i.test(errorText)
            ) {
              toolTurn.hadDesktopKillSwitch = true;
            }
            const policyEventId =
              typeof parsedToolObj.policyEventId === "string"
                ? parsedToolObj.policyEventId
                : undefined;
            traceRecorder.recordTool({
              name: call.name,
              ok: toolOk,
              durationMs: Date.now() - toolStartedAt,
              error: errorText,
              target: targetHint,
            });
            emitToolCallOnce({
              path:
                typeof capturedToolCallMeta?.path === "string" && capturedToolCallMeta.path
                  ? capturedToolCallMeta.path
                  : targetHint,
              status: toolOk ? "ok" : isBlocked ? "blocked" : "error",
              blocked: isBlocked,
              ...(policyEventId ? { policyEventId } : {}),
              ...(errorText ? { error: errorText } : {}),
            });
          }
        } catch {
          traceRecorder.recordTool({
            name: call.name,
            ok: true,
            durationMs: Date.now() - toolStartedAt,
            target: targetHint,
          });
          emitToolCallOnce({
            path:
              typeof capturedToolCallMeta?.path === "string" && capturedToolCallMeta.path
                ? capturedToolCallMeta.path
                : targetHint,
            status: "ok",
            blocked: false,
          });
        }
      } else {
        traceRecorder.recordTool({
          name: call.name,
          ok: true,
          durationMs: Date.now() - toolStartedAt,
          target: targetHint,
        });
        emitToolCallOnce({
          path:
            typeof capturedToolCallMeta?.path === "string" && capturedToolCallMeta.path
              ? capturedToolCallMeta.path
              : targetHint,
          status: "ok",
          blocked: false,
        });
      }
      return { targetHint };
    };
    const { targetHint } = recordToolResult();
    if (isWebTaintSourceTool(call.name, args)) {
      toolTurn.taintSources = toolTurn.taintSources ?? [];
      if (!toolTurn.taintSources.includes(call.name)) {
        toolTurn.taintSources.push(call.name);
      }
    } else if (
      toolTurn.taintSources?.length &&
      (classifyToolRiskTier(call.name, args) === "T3" || classifyToolRiskTier(call.name, args) === "T4")
    ) {
      toolTurn.taintLoggedTools = toolTurn.taintLoggedTools ?? new Set<string>();
      if (!toolTurn.taintLoggedTools.has(call.name)) {
        toolTurn.taintLoggedTools.add(call.name);
        traceRecorder.recordGuard(`taint_active:${call.name}`);
      }
    }
    const trackExplorationBeforeEdit = () => {
      stuckDetector.recordAction(call.name, targetHint || "");
      if (
        !toolTurn.hadFileEdits &&
        (call.name === "read_file" ||
          call.name === "search_code" ||
          call.name === "find_symbol" ||
          call.name === "list_files" ||
          call.name === "repo_map" ||
          call.name === "find_callers" ||
          call.name === "read_symbol" ||
          call.name === "semantic_code_search" ||
          call.name === "lsp_query")
      ) {
        turnProgress.explorationCallsBeforeEdit += 1;
      }
    };
    trackExplorationBeforeEdit();
  }

  // Flush deferred system nudges AFTER all tool responses in this batch so
  // assistant(tool_calls) -> tool[] pairing is never split by a mid-batch system message.
  for (const nudge of pendingSystemNudges) {
    chatMessages.push({ role: "system", content: nudge });
  }

  // Soft Web Research Pacing Nudge (prevents 40-call over-research on normal Q&A turns)
  if (
    !autoDeepResearch &&
    !turnProgress.webPacingNudged &&
    loopBreaker.getWebCallCount() >= 8
  ) {
    turnProgress.webPacingNudged = true;
    traceRecorder.recordGuard("web_pacing:synthesize_nudge");
    chatMessages.push({
      role: "system",
      content:
        "<web_pacing_nudge>\nYou have already executed 8+ web_search/scrape_url calls in this turn. Synthesize your verified findings into a concise, well-cited answer NOW unless one critical concrete fact is still missing (hard budget caps at 12 calls).\n</web_pacing_nudge>",
    });
  }

  return { action: "proceed" as const, stepToolStartIdx };
}
