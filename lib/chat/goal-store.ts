import "server-only";

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import {
  GOAL_MAX_HISTORY_ROUNDS,
  GOAL_MAX_TOUCHED_FILES,
  GOAL_SCHEMA_VERSION,
  type GoalOptions,
  type GoalRoundRecord,
  type GoalStatus,
  type GoalVerificationStatus,
  type PersistedGoalState,
} from "@/lib/chat/goal-mode";

const gGoalRuntime = globalThis as unknown as {
  __bitterActiveGoalRuns?: Set<string>;
};
if (!gGoalRuntime.__bitterActiveGoalRuns) {
  gGoalRuntime.__bitterActiveGoalRuns = new Set();
}
const activeGoalRuns = gGoalRuntime.__bitterActiveGoalRuns;

function sanitizeConvId(raw: string): string {
  return (raw || "default").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "default";
}

export function markGoalRunActive(conversationId: string): void {
  if (!conversationId) return;
  activeGoalRuns.add(conversationId);
}

export function markGoalRunInactive(conversationId: string): void {
  if (!conversationId) return;
  activeGoalRuns.delete(conversationId);
}

export function isGoalRunActive(conversationId: string): boolean {
  if (!conversationId) return false;
  return activeGoalRuns.has(conversationId);
}

export function getGoalsDir(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "goals");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function getGoalStatePath(conversationId: string, baseDataDir?: string): string {
  return path.join(getGoalsDir(baseDataDir), `${sanitizeConvId(conversationId)}.goal.json`);
}

function normalizeLoadedGoal(parsed: Partial<PersistedGoalState>, conversationId: string): PersistedGoalState | null {
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.schemaVersion !== GOAL_SCHEMA_VERSION ||
    typeof parsed.goalId !== "string" ||
    typeof parsed.status !== "string"
  ) {
    return null;
  }
  const now = new Date().toISOString();
  return {
    schemaVersion: GOAL_SCHEMA_VERSION,
    goalId: parsed.goalId,
    conversationId: typeof parsed.conversationId === "string" ? parsed.conversationId : conversationId,
    workspaceCwd: typeof parsed.workspaceCwd === "string" ? parsed.workspaceCwd : undefined,
    objective: typeof parsed.objective === "string" ? parsed.objective : "",
    status: parsed.status as GoalStatus,
    round: typeof parsed.round === "number" && parsed.round >= 1 ? Math.round(parsed.round) : 1,
    maxRounds:
      typeof parsed.maxRounds === "number" && parsed.maxRounds >= 1
        ? Math.round(parsed.maxRounds)
        : null,
    stepsPerRound:
      typeof parsed.stepsPerRound === "number" && parsed.stepsPerRound >= 1
        ? Math.round(parsed.stepsPerRound)
        : null,
    roundWallClockMs:
      typeof parsed.roundWallClockMs === "number" && parsed.roundWallClockMs >= 1000
        ? Math.round(parsed.roundWallClockMs)
        : null,
    autoContinue: typeof parsed.autoContinue === "boolean" ? parsed.autoContinue : true,
    totalSteps: typeof parsed.totalSteps === "number" ? Math.max(0, Math.round(parsed.totalSteps)) : 0,
    totalToolCalls:
      typeof parsed.totalToolCalls === "number" ? Math.max(0, Math.round(parsed.totalToolCalls)) : 0,
    totalRoundsCompleted:
      typeof parsed.totalRoundsCompleted === "number"
        ? Math.max(0, Math.round(parsed.totalRoundsCompleted))
        : 0,
    startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : now,
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : now,
    finishedAt: typeof parsed.finishedAt === "string" ? parsed.finishedAt : null,
    lastProgressSummary: typeof parsed.lastProgressSummary === "string" ? parsed.lastProgressSummary : "",
    lastVerificationStatus:
      parsed.lastVerificationStatus === "passed" ||
      parsed.lastVerificationStatus === "failed" ||
      parsed.lastVerificationStatus === "skipped" ||
      parsed.lastVerificationStatus === "unavailable"
        ? parsed.lastVerificationStatus
        : "pending",
    lastCheckpointId: typeof parsed.lastCheckpointId === "string" ? parsed.lastCheckpointId : null,
    lastContinuationReason:
      typeof parsed.lastContinuationReason === "string" ? parsed.lastContinuationReason : null,
    lastOutcomeSignature:
      typeof parsed.lastOutcomeSignature === "string" ? parsed.lastOutcomeSignature : "",
    stallCount: typeof parsed.stallCount === "number" ? Math.max(0, Math.round(parsed.stallCount)) : 0,
    consecutiveLoopBreakers:
      typeof parsed.consecutiveLoopBreakers === "number"
        ? Math.max(0, Math.round(parsed.consecutiveLoopBreakers))
        : 0,
    history: Array.isArray(parsed.history) ? parsed.history.slice(-GOAL_MAX_HISTORY_ROUNDS) : [],
    touchedFiles: Array.isArray(parsed.touchedFiles)
      ? parsed.touchedFiles.filter((f): f is string => typeof f === "string").slice(-GOAL_MAX_TOUCHED_FILES)
      : [],
    limitations: Array.isArray(parsed.limitations)
      ? parsed.limitations.filter((l): l is string => typeof l === "string")
      : [],
  };
}

export function readGoalState(conversationId: string, baseDataDir?: string): PersistedGoalState | null {
  if (!conversationId) return null;
  const filePath = getGoalStatePath(conversationId, baseDataDir);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw) as Partial<PersistedGoalState>;
    return normalizeLoadedGoal(parsed, conversationId);
  } catch {
    return null;
  }
}

export function saveGoalState(state: PersistedGoalState, baseDataDir?: string): PersistedGoalState {
  const next: PersistedGoalState = {
    ...state,
    schemaVersion: GOAL_SCHEMA_VERSION,
    history: state.history.slice(-GOAL_MAX_HISTORY_ROUNDS),
    touchedFiles: Array.from(new Set(state.touchedFiles)).slice(-GOAL_MAX_TOUCHED_FILES),
    updatedAt: new Date().toISOString(),
  };
  writeFileAtomicSync(getGoalStatePath(state.conversationId, baseDataDir), JSON.stringify(next, null, 2));
  return next;
}

export function createGoalState(params: {
  conversationId: string;
  objective: string;
  workspaceCwd?: string;
  options: GoalOptions;
  baseDataDir?: string;
}): PersistedGoalState {
  const now = new Date().toISOString();
  const state: PersistedGoalState = {
    schemaVersion: GOAL_SCHEMA_VERSION,
    goalId: `goal_${randomUUID().slice(0, 12)}`,
    conversationId: params.conversationId,
    workspaceCwd: params.workspaceCwd,
    objective: params.objective.trim() || "Complete the user's request end-to-end.",
    status: "active",
    round: 1,
    maxRounds: params.options.maxRounds,
    stepsPerRound: params.options.stepsPerRound,
    roundWallClockMs: params.options.roundWallClockMs,
    autoContinue: params.options.autoContinue,
    totalSteps: 0,
    totalToolCalls: 0,
    totalRoundsCompleted: 0,
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    lastProgressSummary: "",
    lastVerificationStatus: "pending",
    lastCheckpointId: null,
    lastContinuationReason: null,
    lastOutcomeSignature: "",
    stallCount: 0,
    consecutiveLoopBreakers: 0,
    history: [],
    touchedFiles: [],
    limitations: [],
  };
  return saveGoalState(state, params.baseDataDir);
}

export function recordGoalRound(params: {
  state: PersistedGoalState;
  record: GoalRoundRecord;
  nextStatus: GoalStatus;
  nextReason: string | null;
  nextStallCount: number;
  nextLoopBreakerCount: number;
  outcomeSignature: string;
  touchedFiles?: string[];
  checkpointId?: string | null;
  verificationStatus?: GoalVerificationStatus;
  alreadySyncedSteps?: number;
  alreadySyncedTools?: number;
  incrementRound?: boolean;
  baseDataDir?: string;
}): PersistedGoalState {
  const latestOnDisk = readGoalState(params.state.conversationId, params.baseDataDir);
  const base = latestOnDisk && latestOnDisk.goalId === params.state.goalId ? latestOnDisk : params.state;
  const preserveTerminal = base.status === "cancelled" || base.status === "completed";
  const effectiveStatus = preserveTerminal ? base.status : params.nextStatus;
  const isTerminal =
    effectiveStatus === "completed" ||
    effectiveStatus === "cancelled" ||
    effectiveStatus === "failed";
  const unsyncedSteps = Math.max(0, params.record.steps - Math.max(0, params.alreadySyncedSteps ?? 0));
  const unsyncedTools = Math.max(0, params.record.toolCalls - Math.max(0, params.alreadySyncedTools ?? 0));
  const next: PersistedGoalState = {
    ...base,
    status: effectiveStatus,
    round: !preserveTerminal && params.incrementRound ? base.round + 1 : base.round,
    totalSteps: base.totalSteps + unsyncedSteps,
    totalToolCalls: base.totalToolCalls + unsyncedTools,
    totalRoundsCompleted: base.totalRoundsCompleted + 1,
    lastProgressSummary: params.record.summary.slice(0, 600),
    lastVerificationStatus: params.verificationStatus ?? params.record.verificationStatus,
    lastCheckpointId: params.checkpointId ?? base.lastCheckpointId,
    lastContinuationReason: preserveTerminal ? base.lastContinuationReason : params.nextReason,
    lastOutcomeSignature: params.outcomeSignature,
    stallCount: params.nextStallCount,
    consecutiveLoopBreakers: params.nextLoopBreakerCount,
    history: [...base.history, params.record].slice(-GOAL_MAX_HISTORY_ROUNDS),
    touchedFiles: Array.from(
      new Set([...base.touchedFiles, ...(params.touchedFiles ?? [])])
    ).slice(-GOAL_MAX_TOUCHED_FILES),
    finishedAt: isTerminal ? base.finishedAt ?? new Date().toISOString() : null,
  };
  return saveGoalState(next, params.baseDataDir);
}

export function syncGoalLiveProgress(params: {
  state: PersistedGoalState;
  stepsDelta: number;
  toolsDelta: number;
  touchedFiles?: string[];
  verificationStatus?: GoalVerificationStatus;
  baseDataDir?: string;
}): PersistedGoalState {
  const latestOnDisk = readGoalState(params.state.conversationId, params.baseDataDir);
  const base = latestOnDisk && latestOnDisk.goalId === params.state.goalId ? latestOnDisk : params.state;
  const next: PersistedGoalState = {
    ...base,
    totalSteps: base.totalSteps + Math.max(0, params.stepsDelta),
    totalToolCalls: base.totalToolCalls + Math.max(0, params.toolsDelta),
    lastVerificationStatus: params.verificationStatus ?? base.lastVerificationStatus,
    touchedFiles: Array.from(
      new Set([...base.touchedFiles, ...(params.touchedFiles ?? [])])
    ).slice(-GOAL_MAX_TOUCHED_FILES),
  };
  return saveGoalState(next, params.baseDataDir);
}

export function pauseGoal(
  conversationId: string,
  reason = "Paused by user.",
  baseDataDir?: string
): PersistedGoalState | null {
  const existing = readGoalState(conversationId, baseDataDir);
  if (!existing) return null;
  if (existing.status === "completed" || existing.status === "cancelled") {
    return existing;
  }
  return saveGoalState(
    {
      ...existing,
      status: "paused",
      lastContinuationReason: reason,
      finishedAt: null,
    },
    baseDataDir
  );
}

export function resumeGoal(
  conversationId: string,
  optionsOverride?: Partial<GoalOptions>,
  baseDataDir?: string
): PersistedGoalState | null {
  const existing = readGoalState(conversationId, baseDataDir);
  if (!existing) return null;
  if (existing.status === "completed" || existing.status === "cancelled") {
    return existing;
  }
  const hasExplicitOverride = Boolean(
    optionsOverride && Object.values(optionsOverride).some((v) => v !== undefined)
  );
  const isLegacyDefaultCaps =
    !hasExplicitOverride &&
    existing.maxRounds === 12 &&
    existing.stepsPerRound === 24 &&
    existing.roundWallClockMs === 20 * 60_000;

  const bumpedMaxRounds =
    optionsOverride?.maxRounds !== undefined
      ? optionsOverride.maxRounds
      : isLegacyDefaultCaps
        ? null
        : existing.status === "max_rounds_reached" && existing.maxRounds !== null
          ? existing.maxRounds + 12
          : existing.maxRounds;

  return saveGoalState(
    {
      ...existing,
      status: "active",
      round: existing.totalRoundsCompleted >= existing.round ? existing.round + 1 : existing.round,
      maxRounds: bumpedMaxRounds,
      stepsPerRound:
        optionsOverride?.stepsPerRound !== undefined
          ? optionsOverride.stepsPerRound
          : isLegacyDefaultCaps
            ? null
            : existing.stepsPerRound,
      roundWallClockMs:
        optionsOverride?.roundWallClockMs !== undefined
          ? optionsOverride.roundWallClockMs
          : isLegacyDefaultCaps
            ? null
            : existing.roundWallClockMs,
      autoContinue: optionsOverride?.autoContinue ?? true,
      stallCount: 0,
      consecutiveLoopBreakers: 0,
      lastContinuationReason: "Resumed from checkpoint.",
      finishedAt: null,
    },
    baseDataDir
  );
}

export function cancelGoal(
  conversationId: string,
  reason = "Cancelled by user.",
  baseDataDir?: string
): PersistedGoalState | null {
  const existing = readGoalState(conversationId, baseDataDir);
  if (!existing) return null;
  if (existing.status === "completed") {
    return existing;
  }
  return saveGoalState(
    {
      ...existing,
      status: "cancelled",
      lastContinuationReason: reason,
      finishedAt: new Date().toISOString(),
    },
    baseDataDir
  );
}

export function updateGoalConfig(
  conversationId: string,
  patch: Partial<Pick<PersistedGoalState, "maxRounds" | "stepsPerRound" | "roundWallClockMs" | "autoContinue" | "objective">>,
  baseDataDir?: string
): PersistedGoalState | null {
  const existing = readGoalState(conversationId, baseDataDir);
  if (!existing) return null;
  return saveGoalState(
    {
      ...existing,
      ...(patch.maxRounds !== undefined ? { maxRounds: patch.maxRounds } : {}),
      ...(patch.stepsPerRound !== undefined ? { stepsPerRound: patch.stepsPerRound } : {}),
      ...(patch.roundWallClockMs !== undefined ? { roundWallClockMs: patch.roundWallClockMs } : {}),
      ...(patch.autoContinue !== undefined ? { autoContinue: patch.autoContinue } : {}),
      ...(patch.objective !== undefined && patch.objective.trim()
        ? { objective: patch.objective.trim() }
        : {}),
    },
    baseDataDir
  );
}

export function clearGoalState(conversationId: string, baseDataDir?: string): boolean {
  if (!conversationId) return false;
  const filePath = getGoalStatePath(conversationId, baseDataDir);
  if (!fs.existsSync(filePath)) return false;
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

export function listGoalStates(baseDataDir?: string): PersistedGoalState[] {
  const dir = getGoalsDir(baseDataDir);
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir).filter((f) => f.endsWith(".goal.json"));
  } catch {
    return [];
  }
  const results: PersistedGoalState[] = [];
  for (const name of entries) {
    try {
      const raw = fs.readFileSync(path.join(dir, name), "utf8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(raw) as Partial<PersistedGoalState>;
      const convFallback = name.replace(/\.goal\.json$/, "");
      const norm = normalizeLoadedGoal(parsed, convFallback);
      if (norm) results.push(norm);
    } catch {
      // Skip unreadable files
    }
  }
  return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Reconciles a persisted goal after process restart or page reload.
 * If the goal is marked `"active"` on disk but no in-process run owns it,
 * transition cleanly to `"paused"` so the user can inspect and resume safely.
 */
export function reconcileGoalAfterRestart(
  conversationId: string,
  baseDataDir?: string,
  isLiveOverride?: boolean
): PersistedGoalState | null {
  const existing = readGoalState(conversationId, baseDataDir);
  if (!existing) return null;
  const isLive = isLiveOverride ?? isGoalRunActive(conversationId);
  if (existing.status === "active" && !isLive) {
    const note = "Interrupted before completion (app restart or disconnected stream). Resume to continue from checkpoint.";
    const limitations = existing.limitations.includes(note)
      ? existing.limitations
      : [...existing.limitations, note];
    return saveGoalState(
      {
        ...existing,
        status: "paused",
        lastContinuationReason: "Interrupted — ready to resume.",
        limitations,
        finishedAt: null,
      },
      baseDataDir
    );
  }
  return existing;
}
