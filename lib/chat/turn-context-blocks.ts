import { buildBitterMemoryPromptBlock } from "@/lib/bitter-memory";
import { buildPlanModeDirective } from "@/lib/plan-mode";
import { buildEpisodicMemoryPromptBlock } from "@/lib/memory-index";
import { canonicalWorkspaceEpisodicScope, resolveMemoryWorkspaceKey } from "@/lib/memory/workspace-identity";
import { buildAutoMemoryPromptBlock, buildEffortAndStylePromptBlock, loadProjectInstructions } from "@/lib/agent-context";
import { buildRelevantHabitsPromptBlock } from "@/lib/habits-engine";
import { buildTieredProjectDocsContext } from "@/lib/project-docs-index";
import { buildDynamicSessionDocsBlock, MAX_DYNAMIC_DOCS_CONTEXT_CHARS } from "@/lib/session-docs";
import { projectSessionMemoryForTurn } from "@/lib/session-memory/projector";
import { readSessionMemory } from "@/lib/session-memory/store";
import { NO_WORKSPACE_NAMESPACE } from "@/lib/session-memory/scope";
import { isSessionMemoryEnabled, MAX_SESSION_MEMORY_PROJECTION_CHARS } from "@/lib/session-memory/types";
import {
  buildUnifiedInstructionStateFromMessages,
  isUnifiedInstructionStateEnabled,
  projectMandatoryPromptBlock,
} from "@/lib/instructions/state";
import { resolveAllMemoryBlocksAgainstInstructions } from "@/lib/memory/conflict-resolver";

interface LoadTurnContextBlocksInput {
  liveCatalog: { models: import("@/lib/models").AvailableModel[]; live: boolean; };
  isLocalMode: boolean;
  localCwd: string;
  message: string;
  historyRows?: Array<{ role?: string | null; content?: string | null }>;
  classifiedToolProfile: import("@/lib/token-optimizer").AgentToolProfile;
  agentPrefs: import("@/lib/agent-context").AgentPreferences;
  conversationId: string | undefined;
  workspaceId: string | undefined;
  ownerId?: string | undefined;
  effectiveEffort: import("@/lib/types").EffortLevel;
  isPlanMode: boolean;
  planTrigger: "auto" | "manual" | null;
  planLang: import("@/lib/plan-mode").PlanCardLang;
}

export function loadTurnContextBlocks({
  liveCatalog,
  isLocalMode,
  localCwd,
  message,
  historyRows,
  classifiedToolProfile,
  agentPrefs,
  conversationId,
  workspaceId,
  ownerId,
  effectiveEffort,
  isPlanMode,
  planTrigger,
  planLang,
}: LoadTurnContextBlocksInput) {
  const liveCatalogById = new Map(liveCatalog.models.map((m) => [m.id, m]));
  const projectInstructions = isLocalMode
    ? loadProjectInstructions(localCwd, { excludeManagedAgentsDoc: true })
    : { files: [], promptBlock: "" };
  const tieredProjectDocs = isLocalMode
    ? buildTieredProjectDocsContext({
      cwd: localCwd,
      userMessage: message,
      toolProfile: classifiedToolProfile,
    })
    : {
      docs: [],
      staticPrefixBlock: "",
      lazyDynamicBlock: "",
      loadedLazyKinds: [],
      savedCharsEstimate: 0,
    };
  const rawWorkspaceScope = resolveMemoryWorkspaceKey({ workspaceId, localCwd, isLocalMode });
  const workspaceMemoryScope = rawWorkspaceScope
    ? canonicalWorkspaceEpisodicScope(rawWorkspaceScope)
    : "global";
  const rawRelevantHabits =
    isLocalMode && agentPrefs.autoMemoryEnabled
      ? buildRelevantHabitsPromptBlock({
        cwd: localCwd,
        workspaceScope: workspaceMemoryScope,
        userMessage: message,
        toolProfile: classifiedToolProfile,
      })
      : { promptBlock: "", activeCount: 0, candidateCount: 0, ambiguousLegacyHabits: [] };
  const sessionMemoryScope =
    isSessionMemoryEnabled() && ownerId && conversationId
      ? {
          ownerId,
          workspaceId: workspaceId || NO_WORKSPACE_NAMESPACE,
          conversationId,
          lineageId: "root",
        }
      : null;
  const hasActiveSessionMemory = Boolean(
    sessionMemoryScope &&
      (() => {
        const snap = readSessionMemory(sessionMemoryScope).snapshot;
        return snap?.available && snap.mode !== "off" && snap.activeCount > 0;
      })()
  );
  const dynamicDocsCap = hasActiveSessionMemory
    ? MAX_DYNAMIC_DOCS_CONTEXT_CHARS - MAX_SESSION_MEMORY_PROJECTION_CHARS - 2
    : MAX_DYNAMIC_DOCS_CONTEXT_CHARS;
  const rawDynamicSessionStateBlock =
    isLocalMode && conversationId
      ? buildDynamicSessionDocsBlock(conversationId, undefined, dynamicDocsCap)
      : "";
  const rawAutoMemoryBlock = buildAutoMemoryPromptBlock(rawWorkspaceScope || undefined);
  const bitterMemoryBlock = buildBitterMemoryPromptBlock();
  const rawEpisodicMemoryRecall =
    agentPrefs.autoMemoryEnabled && message.trim()
      ? buildEpisodicMemoryPromptBlock(message, workspaceMemoryScope, undefined, isLocalMode ? localCwd : undefined)
      : { block: "", count: 0 };

  const orderedHistory = Array.isArray(historyRows) && historyRows.length > 0
    ? [...historyRows]
        .reverse()
        .filter((r) => (r.role === "user" || r.role === "assistant") && String(r.content || "").trim())
        .map((r) => ({ role: r.role as "user" | "assistant", content: String(r.content || "") }))
    : [{ role: "user" as const, content: message }];
  const instructionState = isUnifiedInstructionStateEnabled()
    ? buildUnifiedInstructionStateFromMessages(orderedHistory, {
        ownerKey: workspaceId || "local",
        workspaceKey: workspaceMemoryScope,
        conversationId: conversationId || "default",
        branchId: "main",
      })
    : undefined;
  const resolvedBlocks = resolveAllMemoryBlocksAgainstInstructions({
    state: instructionState,
    episodicBlock: rawEpisodicMemoryRecall.block,
    habitsBlock: rawRelevantHabits.promptBlock,
    autoMemoryBlock: rawAutoMemoryBlock,
    repoBriefBlock: "",
    sessionDocsBlock: rawDynamicSessionStateBlock,
  });
  const episodicMemoryRecall = {
    block: resolvedBlocks.episodicBlock,
    count: resolvedBlocks.episodicBlock ? rawEpisodicMemoryRecall.count : 0,
  };
  const relevantHabits = {
    ...rawRelevantHabits,
    promptBlock: resolvedBlocks.habitsBlock,
  };
  const autoMemoryBlock = resolvedBlocks.autoMemoryBlock;
  const dynamicSessionStateBlock = resolvedBlocks.sessionDocsBlock;
  const sessionMemoryProjection =
    sessionMemoryScope
      ? projectSessionMemoryForTurn({
          scope: sessionMemoryScope,
          turnId: `turn-${Date.now()}`,
          instructionState,
          existingDynamicDocsBlock: dynamicSessionStateBlock,
          maxDynamicBudgetChars: MAX_DYNAMIC_DOCS_CONTEXT_CHARS,
        })
      : { block: "", meta: null };
  const instructionStateBlock = instructionState
    ? projectMandatoryPromptBlock(instructionState)
    : "";
  const effortAndStyleBlock = buildEffortAndStylePromptBlock(effectiveEffort, agentPrefs);
  const planModeBlock = isPlanMode
    ? buildPlanModeDirective(planTrigger ?? "manual", planLang)
    : "";

  // Unified MCP Exposure + Lazy MCP Catalog (v0.9.0):
  // Keep all user-enabled MCP servers consistently visible with zero language-regex hiding.
  // When >25 MCP tools are connected (e.g. 6 servers / 130+ tools), use Antigravity-style
  // Lazy MCP Directory + `load_mcp_tools` to save ~85% upfront schema tokens while keeping
  // every MCP tool callable on demand across both ACP XML and native JSON APIs.

  return {
    workspaceMemoryScope,
    projectInstructions,
    tieredProjectDocs,
    autoMemoryBlock,
    bitterMemoryBlock,
    episodicMemoryRecall,
    effortAndStyleBlock,
    planModeBlock,
    relevantHabits,
    dynamicSessionStateBlock,
    sessionMemoryBlock: sessionMemoryProjection.block,
    sessionMemoryProjectionMeta: sessionMemoryProjection.meta,
    liveCatalogById,
    instructionState,
    instructionStateBlock,
  };
}
