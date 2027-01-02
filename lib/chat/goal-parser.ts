import {
  GOAL_CANCELLED_SENTINEL,
  GOAL_COMPLETE_SENTINEL,
  GOAL_MAX_CONFIGURABLE_STEPS,
  GOAL_MAX_ROUND_TIMEOUT_MS,
  GOAL_MIN_ROUND_TIMEOUT_MS,
  GOAL_MIN_STEPS_PER_ROUND,
  type GoalAction,
  type GoalOptions,
  type GoalStatus,
  type ParsedGoalCommand,
  type PersistedGoalState,
} from "./goal-types";

const GOAL_PREFIX_RE = /^\s*\/goal\b(?:\s+([\s\S]*))?$/i;
const INLINE_GOAL_RE = /(^|\s)\/goal(?=$|\s)/i;

function maskCodeSpans(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, (m) => " ".repeat(m.length))
    .replace(/`[^`\n]+`/g, (m) => " ".repeat(m.length));
}

const SUBCOMMAND_ACTIONS = new Map<string, GoalAction>([
  ["status", "status"],
  ["info", "status"],
  ["pause", "pause"],
  ["stop", "pause"],
  ["cancel", "cancel"],
  ["abort", "cancel"],
  ["clear", "cancel"],
  ["resume", "resume"],
  ["continue", "resume"],
]);

const STATUS_LABELS: Record<GoalStatus, string> = {
  active: "Active",
  paused: "Paused",
  completed: "Completed",
  cancelled: "Cancelled",
  blocked: "Blocked",
  failed: "Failed",
  max_rounds_reached: "Max rounds reached",
};

export function getDefaultGoalOptions(): GoalOptions {
  return {
    maxRounds: null,
    stepsPerRound: null,
    roundWallClockMs: null,
    autoContinue: true,
  };
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function applySingleGoalFlag(token: string, options: GoalOptions): boolean {
  if (/^--unlimited$/i.test(token) || /^--infinite$/i.test(token)) {
    options.maxRounds = null;
    return true;
  }
  if (/^--no-auto-continue$/i.test(token) || /^--single-round$/i.test(token)) {
    options.autoContinue = false;
    options.maxRounds = 1;
    return true;
  }
  const maxRoundsMatch = /^--max-rounds=(\d+)$/i.exec(token);
  if (maxRoundsMatch) {
    const n = Number(maxRoundsMatch[1]);
    options.maxRounds = n === 0 ? null : clampInt(n, 1, 500);
    return true;
  }
  const stepsMatch = /^--steps=(\d+)$/i.exec(token);
  if (stepsMatch) {
    options.stepsPerRound = clampInt(
      Number(stepsMatch[1]),
      GOAL_MIN_STEPS_PER_ROUND,
      GOAL_MAX_CONFIGURABLE_STEPS
    );
    return true;
  }
  const timeoutMatch = /^--timeout=(\d+)(m|min|s)?$/i.exec(token);
  if (timeoutMatch) {
    const raw = Number(timeoutMatch[1]);
    const unit = (timeoutMatch[2] ?? "m").toLowerCase();
    const ms = unit === "s" ? raw * 1000 : raw * 60_000;
    options.roundWallClockMs = clampInt(ms, GOAL_MIN_ROUND_TIMEOUT_MS, GOAL_MAX_ROUND_TIMEOUT_MS);
    return true;
  }
  return false;
}

function parseLeadingFlags(rest: string): {
  options: GoalOptions;
  remaining: string;
  hasExplicitFlags: boolean;
} {
  const options = getDefaultGoalOptions();
  let remaining = rest.trimStart();
  let hasExplicitFlags = false;

  while (remaining.startsWith("--")) {
    const tokenMatch = /^(--[^\s]+)(?:\s+([\s\S]*))?$/.exec(remaining);
    if (!tokenMatch || !applySingleGoalFlag(tokenMatch[1]!, options)) break;
    hasExplicitFlags = true;
    remaining = (tokenMatch[2] ?? "").trimStart();
  }

  return { options, remaining: remaining.trim(), hasExplicitFlags };
}

export function parseGoalCommand(message: string): ParsedGoalCommand {
  const rawMessage = message ?? "";
  const match = GOAL_PREFIX_RE.exec(rawMessage);
  if (match) {
    const { options, remaining, hasExplicitFlags } = parseLeadingFlags((match[1] ?? "").trim());
    const mappedAction = SUBCOMMAND_ACTIONS.get(remaining.toLowerCase());
    if (mappedAction) {
      return {
        invoked: true,
        action: mappedAction,
        objective: "",
        rawMessage,
        options,
        hasExplicitFlags,
      };
    }

    return {
      invoked: true,
      action: "start",
      objective: remaining,
      rawMessage,
      options,
      hasExplicitFlags,
    };
  }

  // Inline `/goal` anywhere in the prompt (outside fenced/inline code blocks and URLs/paths)
  const masked = maskCodeSpans(rawMessage);
  const inlineMatch = INLINE_GOAL_RE.exec(masked);
  if (!inlineMatch) {
    return {
      invoked: false,
      action: "start",
      objective: rawMessage.trim(),
      rawMessage,
      options: getDefaultGoalOptions(),
      hasExplicitFlags: false,
    };
  }

  const slashIdx = inlineMatch.index + (inlineMatch[1]?.length ?? 0);
  const before = rawMessage.slice(0, slashIdx).trim();
  const afterRaw = rawMessage.slice(slashIdx + "/goal".length).trim();
  const { options, remaining: afterClean, hasExplicitFlags } = parseLeadingFlags(afterRaw);
  const combinedObjective = [before, afterClean].filter(Boolean).join("\n").trim();

  return {
    invoked: true,
    action: "start",
    objective: combinedObjective,
    rawMessage,
    options,
    hasExplicitFlags,
  };
}

export function buildGoalExecutionContract(
  objective: string,
  options?: Partial<Pick<GoalOptions, "stepsPerRound" | "maxRounds" | "autoContinue">> & {
    round?: number;
  }
): string {
  const stepsCap = options?.stepsPerRound ?? null;
  const maxRounds = options?.maxRounds ?? null;
  const goalLine = objective
    ? `OBJECTIVE: ${objective.slice(0, 800)}`
    : "OBJECTIVE: Complete the user's request end-to-end across all required steps.";
  const attrs = ['mode="end_to_end"'];
  if (stepsCap !== null) attrs.push(`max_steps="${stepsCap}"`);
  if (maxRounds !== null) attrs.push(`max_rounds="${maxRounds}"`);
  const modeNote =
    options?.autoContinue === false
      ? "- Bounded mode is active; summarize remaining work honestly if anything is unfinished."
      : "- End-to-end autonomous mode is active: keep executing, testing, fixing, and verifying continuously in one uninterrupted flow until the objective is truly complete. Do NOT stop halfway for artificial rounds or routine check-ins.";

  return [
    "",
    `<goal_execution_contract ${attrs.join(" ")}>`,
    goalLine,
    "- The user invoked `/goal` explicitly requesting immediate autonomous end-to-end execution. Start executing with tools right away.",
    "- Work continuously end-to-end until the objective is completely implemented, verified, and free of regressions.",
    "- NEVER pause to offer a numbered menu of choices or ask routine 'what should I do next?' questions when a sensible non-destructive action can be inferred from the conversation and repository context.",
    "- If the user passed a file, archive (`.zip`), path, or artifact under `/goal` without extra prose, inspect it immediately, infer the highest-value sensible action from the active project/PR context (e.g., reconcile/integrate updates, run tests, commit, or open/update a PR), and execute it end-to-end.",
    "- Write at most 2-3 files per step and confirm every write_file/edit_file succeeds before referencing or claiming files exist.",
    "- Never pause mid-task to ask for routine confirmation; use checkpoints and self-recover from errors.",
    modeNote,
    "- Stop immediately ONLY if the user cancels/pauses or if an irreversible/destructive action (e.g., deleting production data or force-pushing) genuinely requires explicit approval.",
    `- Only conclude with ${GOAL_COMPLETE_SENTINEL} once actual tool verification passes; if the user explicitly asked to stop/cancel this goal, emit ${GOAL_CANCELLED_SENTINEL}.`,
    "- Disclose any remaining limits honestly.",
    "</goal_execution_contract>",
  ].join("\n");
}

const GOAL_COMPLETE_SENTINEL_TEST_RE =
  /<!?--\s*GOAL_COMPLETE(?:\s*[:\-][^\r\n<>`]{0,120})?\s*(?:-->|→|$)/i;
const GOAL_CANCELLED_SENTINEL_TEST_RE =
  /<!?--\s*GOAL_CANCELLED(?:\s*[:\-][^\r\n<>`]{0,120})?\s*(?:-->|→|$)/i;
const ANY_GOAL_SENTINEL_REPLACE_RE =
  /`?<!?--\s*GOAL(?:_[A-Z0-9_]+)?(?:\s*:(?:[^\r\n<>`-]|-(?!-?>)){0,160})?\s*(?:-->|→)?`?/gi;

export function hasGoalCompletionSentinel(text: string): boolean {
  const input = text ?? "";
  return input.includes(GOAL_COMPLETE_SENTINEL) || GOAL_COMPLETE_SENTINEL_TEST_RE.test(input);
}

export function hasGoalCancellationSentinel(text: string): boolean {
  const input = text ?? "";
  return input.includes(GOAL_CANCELLED_SENTINEL) || GOAL_CANCELLED_SENTINEL_TEST_RE.test(input);
}

export function stripGoalSentinels(text: string): string {
  return (text ?? "")
    .replace(ANY_GOAL_SENTINEL_REPLACE_RE, "")
    .replaceAll(GOAL_COMPLETE_SENTINEL, "")
    .replaceAll(GOAL_CANCELLED_SENTINEL, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function buildGoalContinuationPrompt(
  state: PersistedGoalState,
  auditReason: string
): string {
  const recentFiles = state.touchedFiles.slice(-12);
  const attrs = [
    'mode="end_to_end"',
    `total_steps="${state.totalSteps}"`,
    `total_tools="${state.totalToolCalls}"`,
    `verification="${state.lastVerificationStatus}"`,
  ];
  const lines = [
    `<goal_continuation ${attrs.join(" ")}>`,
    `OBJECTIVE: ${state.objective.slice(0, 800)}`,
    `STATUS: ${auditReason}`,
  ];
  if (recentFiles.length > 0) {
    lines.push(`TOUCHED FILES (${state.touchedFiles.length}): ${recentFiles.join(", ")}`);
  }
  if (state.lastCheckpointId) {
    lines.push(`LATEST CHECKPOINT: ${state.lastCheckpointId}`);
  }
  lines.push(
    "- Continue directly from current disk/tool state; do NOT restart finished work and do NOT repeat your previous summary or option list verbatim.",
    "- Keep executing concrete tool calls end-to-end until every requirement is complete and verified.",
    "- Keep batches small (<=3 files/step) and confirm tool success.",
    `- Only emit ${GOAL_COMPLETE_SENTINEL} once the objective is truly complete and verified.`,
    `- If the user explicitly asked to stop or cancel, emit ${GOAL_CANCELLED_SENTINEL}.`,
    "</goal_continuation>"
  );
  return lines.join("\n");
}

export function formatGoalRoundLabel(
  state: Pick<PersistedGoalState, "round" | "maxRounds">
): string {
  return `Round ${state.round}/${state.maxRounds === null ? "∞" : state.maxRounds}`;
}

export function formatGoalStatusMarkdown(state: PersistedGoalState): string {
  const lines = [
    `**Goal Status:** ${STATUS_LABELS[state.status]}`,
    `- **Objective:** ${state.objective || "(unspecified)"}`,
    `- **Progress:** ${state.totalSteps} step(s) · ${state.totalToolCalls} tool call(s)`,
    `- **Verification:** ${state.lastVerificationStatus}`,
  ];
  if (state.touchedFiles.length > 0) {
    lines.push(
      `- **Touched files (${state.touchedFiles.length}):** ${state.touchedFiles.slice(-10).join(", ")}`
    );
  }
  if (state.lastContinuationReason) {
    lines.push(`- **Note:** ${state.lastContinuationReason}`);
  }
  if (state.status === "paused" || state.status === "blocked" || state.status === "max_rounds_reached") {
    lines.push("", "Run `/goal resume` to continue from this checkpoint, or `/goal cancel` to abort.");
  }
  return lines.join("\n");
}
