import {
  conflictsWithInstructionState,
  type UnifiedInstructionState,
} from "@/lib/instructions/state";

export interface MemoryConflictDecision {
  source: "episodic" | "habits" | "auto_memory" | "repo_brief" | "session_docs";
  action: "kept" | "filtered_conflict";
  reason: string;
}

export interface MemoryBlockFilterResult {
  block: string;
  filteredCount: number;
  decisions: MemoryConflictDecision[];
}

export function isMemoryConflictResolverEnabled(): boolean {
  return process.env.BITTER_MEMORY_CONFLICT_RESOLVER !== "0";
}

/**
 * Filters any prompt-bound memory block (episodic, habits, markdown notes, repo brief,
 * or session docs) against the authoritative active `UnifiedInstructionState`.
 *
 * Ensures stale/obsolete values from secondary stores (e.g., recalled `npm` habit or
 * old Markdown note) never contradict a newer active explicit user instruction (`pnpm`).
 * Emits anonymized decisions (never raw private content).
 */
export function filterMemoryBlockByInstructionState(
  source: MemoryConflictDecision["source"],
  block: string,
  state: UnifiedInstructionState | undefined
): MemoryBlockFilterResult {
  if (!isMemoryConflictResolverEnabled() || !block || !block.trim() || !state) {
    return { block: block || "", filteredCount: 0, decisions: [] };
  }
  if (state.activePreferences.length === 0 && state.activeCorrections.length === 0) {
    return { block, filteredCount: 0, decisions: [] };
  }

  const lines = block.split(/\r?\n/);
  const kept: string[] = [];
  const decisions: MemoryConflictDecision[] = [];
  let filteredCount = 0;
  let itemCount = 0;

  for (const line of lines) {
    const isBullet = /^\s*[-*]\s+/.test(line);
    if (isBullet && conflictsWithInstructionState(state, line)) {
      filteredCount += 1;
      decisions.push({
        source,
        action: "filtered_conflict",
        reason: "superseded_by_active_instruction",
      });
      continue;
    }
    if (isBullet) itemCount += 1;
    kept.push(line);
  }

  if (itemCount === 0 && filteredCount > 0) {
    return { block: "", filteredCount, decisions };
  }
  return { block: kept.join("\n"), filteredCount, decisions };
}

/**
 * Resolves conflicts across all prompt-bound memory sources in one consistent pass.
 */
export function resolveAllMemoryBlocksAgainstInstructions(params: {
  state: UnifiedInstructionState | undefined;
  episodicBlock: string;
  habitsBlock: string;
  autoMemoryBlock: string;
  repoBriefBlock: string;
  sessionDocsBlock: string;
}): {
  episodicBlock: string;
  habitsBlock: string;
  autoMemoryBlock: string;
  repoBriefBlock: string;
  sessionDocsBlock: string;
  totalFiltered: number;
  decisions: MemoryConflictDecision[];
} {
  const ep = filterMemoryBlockByInstructionState("episodic", params.episodicBlock, params.state);
  const hb = filterMemoryBlockByInstructionState("habits", params.habitsBlock, params.state);
  const am = filterMemoryBlockByInstructionState("auto_memory", params.autoMemoryBlock, params.state);
  const rb = filterMemoryBlockByInstructionState("repo_brief", params.repoBriefBlock, params.state);
  const sd = filterMemoryBlockByInstructionState("session_docs", params.sessionDocsBlock, params.state);
  return {
    episodicBlock: ep.block,
    habitsBlock: hb.block,
    autoMemoryBlock: am.block,
    repoBriefBlock: rb.block,
    sessionDocsBlock: sd.block,
    totalFiltered:
      ep.filteredCount + hb.filteredCount + am.filteredCount + rb.filteredCount + sd.filteredCount,
    decisions: [...ep.decisions, ...hb.decisions, ...am.decisions, ...rb.decisions, ...sd.decisions],
  };
}
