import {
  GOAL_COMPLETE_SENTINEL,
  GOAL_MAX_CONSECUTIVE_LOOP_BREAKERS,
  GOAL_MAX_STALL_ROUNDS,
  type GoalRoundDecisionAction,
  type GoalRoundEvaluation,
  type GoalRoundEvaluationInput,
  type GoalStatus,
} from "./goal-types";
import {
  hasGoalCancellationSentinel,
  hasGoalCompletionSentinel,
  stripGoalSentinels,
} from "./goal-parser";

export function computeGoalOutcomeSignature(text: string, toolCallsExecuted: number): string {
  const normalized = stripGoalSentinels(text)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  return `${toolCallsExecuted > 0 ? "tools" : "notools"}:${normalized}`;
}

function makeDecision(
  base: {
    sentinel: "complete" | "cancelled" | "none";
    nextStallCount: number;
    nextLoopBreakerCount: number;
    outcomeSignature: string;
  },
  action: GoalRoundDecisionAction,
  nextStatus: GoalStatus,
  reason: string,
  auditPromptReason = ""
): GoalRoundEvaluation {
  return { action, nextStatus, reason, auditPromptReason, ...base };
}

function resolveImmediateStop(
  input: GoalRoundEvaluationInput,
  sentinel: "complete" | "cancelled" | "none",
  outcomeSignature: string
): GoalRoundEvaluation | null {
  const base = {
    sentinel,
    nextStallCount: input.state.stallCount,
    nextLoopBreakerCount: input.state.consecutiveLoopBreakers,
    outcomeSignature,
  };
  if (input.aborted) {
    return makeDecision(base, "pause", "paused", "Stopped by user.");
  }
  if (input.fatalErrorMessage) {
    return makeDecision(base, "failed", "failed", input.fatalErrorMessage.slice(0, 240));
  }
  if (sentinel === "cancelled") {
    return makeDecision(
      { ...base, nextStallCount: 0, nextLoopBreakerCount: 0 },
      "cancel",
      "cancelled",
      "Goal cancelled via sentinel."
    );
  }
  if (input.emittedInteractiveAskUser || input.emittedInteractivePlan) {
    return makeDecision(
      { ...base, nextStallCount: 0, nextLoopBreakerCount: 0 },
      "pause",
      "paused",
      input.emittedInteractivePlan
        ? "Waiting for plan approval before continuing."
        : "Waiting for user answer before continuing."
    );
  }
  return null;
}

function resolveContinuationAudit(
  verificationBlocksCompletion: boolean,
  verificationMissingBlocksCompletion: boolean,
  exitedByLimit: boolean,
  exitedByLoopBreaker: boolean
): { reason: string; auditPromptReason: string } {
  if (verificationBlocksCompletion) {
    return {
      reason: "Verification failed after edits; continuing end-to-end to fix and re-verify.",
      auditPromptReason: `You emitted completion or paused while project verification is still FAILING. Do NOT emit ${GOAL_COMPLETE_SENTINEL} yet. Inspect the exact failing errors, fix the root cause with edit_file, and re-run run_verification until it passes.`,
    };
  }
  if (verificationMissingBlocksCompletion) {
    return {
      reason: "Edits are unverified (verification pending); running verification before completion.",
      auditPromptReason: `You emitted ${GOAL_COMPLETE_SENTINEL} after editing local files without passing verification yet. Run \`run_verification\` (or targeted tests/typecheck) now to prove your changes pass before emitting ${GOAL_COMPLETE_SENTINEL}.`,
    };
  }
  if (exitedByLimit) {
    return {
      reason: "Configured step/time limit reached; checkpointed and continuing seamlessly.",
      auditPromptReason: `The previous pass reached its configured cap and was checkpointed cleanly. Do NOT repeat completed work. Inspect current workspace progress, execute the remaining steps in small verified batches (<=3 files/step), verify, and conclude with ${GOAL_COMPLETE_SENTINEL} only when fully done.`,
    };
  }
  if (exitedByLoopBreaker) {
    return {
      reason: "Loop breaker triggered; resetting approach to continue.",
      auditPromptReason:
        "The previous pass hit a repeated blocked-tool loop. Change strategy immediately — inspect the real error or file state first, avoid repeating the blocked call, and make concrete verified progress.",
    };
  }
  return {
    reason: "Completion sentinel not emitted yet; continuing end-to-end.",
    auditPromptReason: `You stopped before emitting ${GOAL_COMPLETE_SENTINEL}. Do NOT repeat your previous summary or ask a menu of routine questions — execute the remaining work directly with tools, verify on disk, and only emit ${GOAL_COMPLETE_SENTINEL} once everything passes.`,
  };
}

const UNFINISHED_WORK_CUE_RE =
  /\b(?:still\s+need|remaining\s+(?:work|steps|tasks|files|items)|todo\b|not\s+(?:yet\s+)?(?:done|complete|finished)|next\s+step|in\s+progress|will\s+(?:now|next)\s+(?:create|edit|fix|run|implement|write)|part\s+\d|belum\s+selesai|masih\s+(?:perlu|kurang|ada)|tahap\s+(?:selanjutnya|berikutnya)|lanjutkan\?)\b/i;

function isVerifiedNaturalCompletion(
  input: GoalRoundEvaluationInput,
  cleanedOutput: string
): boolean {
  if (
    input.exitedByLimit ||
    input.exitedByLoopBreaker ||
    input.hasUnrecoveredTestFailure ||
    !input.hadFileEdits ||
    input.verificationStatus !== "passed" ||
    input.toolCallsExecuted <= 0
  ) {
    return false;
  }
  if (cleanedOutput.length < 40) return false;
  return !UNFINISHED_WORK_CUE_RE.test(cleanedOutput);
}

export function evaluateGoalRoundOutcome(input: GoalRoundEvaluationInput): GoalRoundEvaluation {
  const { state, outputText, toolCallsExecuted, hadFileEdits, canUseLocalFs, verificationStatus } = input;
  const hasComplete = hasGoalCompletionSentinel(outputText);
  const hasCancelled = hasGoalCancellationSentinel(outputText);
  const sentinel: "complete" | "cancelled" | "none" = hasCancelled ? "cancelled" : hasComplete ? "complete" : "none";
  const outcomeSignature = computeGoalOutcomeSignature(outputText, toolCallsExecuted);

  const immediate = resolveImmediateStop(input, sentinel, outcomeSignature);
  if (immediate) return immediate;

  const verificationBlocksCompletion =
    canUseLocalFs &&
    hadFileEdits &&
    verificationStatus !== "passed" &&
    (verificationStatus === "failed" || input.hasUnrecoveredTestFailure);

  // Never allow premature GOAL_COMPLETE after local edits when verification hasn't even run yet.
  const verificationMissingBlocksCompletion =
    hasComplete &&
    canUseLocalFs &&
    hadFileEdits &&
    verificationStatus === "pending";

  const nextLoopBreakerCount = input.exitedByLoopBreaker ? state.consecutiveLoopBreakers + 1 : 0;
  // Also count repeated zero-tool-call passes where verification blocks premature GOAL_COMPLETE
  // so a stubborn model cannot loop indefinitely without running verification.
  const blockedWithoutAction =
    toolCallsExecuted === 0 && (verificationBlocksCompletion || verificationMissingBlocksCompletion);
  const madeNoProgress = (toolCallsExecuted === 0 && !hadFileEdits && !hasComplete) || blockedWithoutAction;
  const nextStallCount = madeNoProgress ? state.stallCount + 1 : 0;
  const counters = { sentinel, nextStallCount, nextLoopBreakerCount, outcomeSignature };

  if (hasComplete && !verificationBlocksCompletion && !verificationMissingBlocksCompletion) {
    return makeDecision(
      { ...counters, nextStallCount: 0, nextLoopBreakerCount: 0 },
      "complete",
      "completed",
      verificationStatus === "passed" ? "Goal completed and verified." : "Goal completed."
    );
  }
  if (!hasComplete && !verificationBlocksCompletion && isVerifiedNaturalCompletion(input, stripGoalSentinels(outputText))) {
    return makeDecision(
      { ...counters, nextStallCount: 0, nextLoopBreakerCount: 0 },
      "complete",
      "completed",
      "Goal completed and verified."
    );
  }
  if (!state.autoContinue) {
    return makeDecision(
      counters,
      "pause",
      "paused",
      verificationBlocksCompletion
        ? "Bounded goal ended with failing verification."
        : verificationMissingBlocksCompletion
          ? "Bounded goal ended with unverified local edits."
          : "Bounded goal ended before completion sentinel."
    );
  }
  if (nextLoopBreakerCount >= GOAL_MAX_CONSECUTIVE_LOOP_BREAKERS) {
    return makeDecision(
      counters,
      "blocked",
      "blocked",
      "Paused after repeated loop-breaker escalations. Review and resume when ready."
    );
  }
  if (nextStallCount >= GOAL_MAX_STALL_ROUNDS) {
    return makeDecision(
      counters,
      "blocked",
      "blocked",
      `Paused after ${nextStallCount} consecutive passes with no tool progress and no completion sentinel.`
    );
  }
  if (state.maxRounds !== null && state.round >= state.maxRounds) {
    return makeDecision(
      counters,
      "max_rounds_reached",
      "max_rounds_reached",
      `Reached configured limit of ${state.maxRounds} pass(es) before completion.`
    );
  }

  const audit = resolveContinuationAudit(
    verificationBlocksCompletion,
    verificationMissingBlocksCompletion,
    input.exitedByLimit,
    input.exitedByLoopBreaker
  );
  return makeDecision(counters, "continue", "active", audit.reason, audit.auditPromptReason);
}
