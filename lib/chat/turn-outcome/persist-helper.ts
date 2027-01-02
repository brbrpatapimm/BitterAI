import "server-only";

import { randomUUID } from "crypto";
import { evaluateTurnOutcome, type TurnCompletionOutcome } from "@/lib/prompt-queue";
import { classifyTurnTaskKind, validateVerificationEvidenceScope } from "@/lib/chat/turn-outcome/decision";
import { inspectTurnPatchEvidence } from "@/lib/chat/turn-outcome/evidence";
import { analyzeTestIntegrity, classifyVerificationCommand } from "@/lib/chat/turn-outcome/verifier";
import type { TurnEvidenceManifest, TurnPartialDetails, VerificationEvidence } from "@/lib/chat/turn-outcome/types";
import type { AgentToolItem } from "@/lib/types";
import type { ToolTurnState } from "@/lib/chat/tools/context";
import type { TurnRunProgress } from "@/lib/chat/turn-progress";

const ALREADY_SATISFIED_RE =
  /\b(already\s+(?:satisfied|implemented|present|fixed|up\s+to\s+date|matches|meets)|no\s+(?:code\s+|file\s+)?changes?\s+(?:needed|required|necessary)|no\s+(?:failing\s+tests?\s+(?:or\s+)?|code\s+)?(?:fix(?:es)?|edits?|patches?|modifications?)\s+(?:were\s+|are\s+)?(?:needed|required)|sudah\s+(?:sesuai|terpenuhi|benar|ada|diperbaiki)|tidak\s+(?:perlu\s+perubahan|ada\s+(?:perbaikan|bug|error))|semua\s+(?:tes|test)\s+(?:sudah\s+)?lulus)\b/i;

const CONDITIONAL_FIX_PROMPT_RE =
  /\b(fix\s+(?:any|every|all|the)?\s*failing|fix\s+any\b|if\s+(?:any|needed|failing)|until\s+(?:all\s+tests?\s+pass|completely\s+green|green)|perbaiki\s+(?:jika|kalau|yang\s+gagal))\b/i;

const UNVERIFIED_HANDOFF_RE =
  /\b(?:belum\s+(?:terverifikasi|menyala|online|berjalan|selesai(?:\s+dijalankan)?|lengkap|dijalankan|terambil|termuat)|masih\s+tertahan|gagal\s+dimuat|terblokir\s+pada\s+turn\s+ini|perlu\s+diverifikasi\s+ulang|dihentikan\s+secara\s+aman|kill[- ]?switch\s+aktif|sedang\s+proses\s+deploy|masih\s+proses\s+deploy|masih\s+menampilkan\s+versi\s+lama|deployment\s+is\s+(?:still\s+)?(?:pending|building|queued)|still\s+deploying|not\s+yet\s+verified|cannot\s+verify\s+yet|still\s+blocked\s+(?:by|on)|failed\s+to\s+load|incomplete\s+due\s+to|aksi\s+anda\s*:|action\s+required\s*:)\b/i;

function hasPausedVirtualBrowserItem(items: AgentToolItem[]): boolean {
  return items.some((i) => i.kind === "virtual_browser" && i.status === "paused");
}

function hasPendingImplicitAskUser(items: AgentToolItem[]): boolean {
  return items.some(
    (i) => i.kind === "ask_user" && i.id.startsWith("ask_auto_") && i.status === "pending"
  );
}

function hasExecutedActionTool(items: AgentToolItem[], toolTurn?: ToolTurnState): boolean {
  return (
    (toolTurn?.nonEditToolsTotal ?? 0) > 0 ||
    items.some(
      (i) => i.kind === "virtual_browser" || i.kind === "run_command" || i.kind === "mcp_tool"
    )
  );
}

function resolveVerificationEvidence(
  toolTurn: ToolTurnState,
  currentFingerprint: string | null,
  expectedRunId?: string | null
): VerificationEvidence {
  const base = toolTurn.verificationEvidence;
  const fallbackStatus = toolTurn.verification.status;
  const fallbackReason = "reason" in toolTurn.verification ? toolTurn.verification.reason : null;
  if (!base) {
    return {
      status: fallbackStatus, command: null, exitCode: null, ranAt: null,
      kind: null, reason: fallbackReason, currentFingerprint, stale: false,
    };
  }
  const scoped = validateVerificationEvidenceScope(base, {
    runId: expectedRunId ?? null,
    currentFingerprint,
  }) ?? base;
  return {
    ...scoped,
    status: fallbackStatus === "pending" && scoped.status === "passed" ? "pending" : scoped.status,
    currentFingerprint,
    stale: Boolean(scoped.stale),
  };
}

function summarizeToolCounts(
  collectedToolItems: AgentToolItem[],
  failedEditAttempts: number,
  extraToolCounts?: { total: number; failed: number }
): { total: number; succeeded: number; failed: number } {
  let total = extraToolCounts?.total ?? 0;
  let failed = failedEditAttempts + (extraToolCounts?.failed ?? 0);
  for (const item of collectedToolItems) {
    if (item.kind === "write_file") {
      total += 1;
      if (item.status === "rejected" || item.status === "denied") failed += 1;
    } else if (item.kind === "run_command") {
      total += 1;
      if (item.status === "denied" || (typeof item.exitCode === "number" && item.exitCode !== 0)) {
        failed += 1;
      }
    } else if (item.kind === "mcp_tool") {
      total += 1;
      if (item.status === "error") failed += 1;
    }
  }
  return { total: Math.max(total, failed), succeeded: Math.max(0, total - failed), failed };
}

function hasAwaitingApprovalItem(items: AgentToolItem[]): boolean {
  return items.some(
    (i) =>
      (i.kind === "ask_user" && !i.id.startsWith("ask_auto_")) ||
      i.kind === "plan_approval" ||
      (i.kind === "write_file" && i.status === "pending") ||
      (i.kind === "run_command" && i.status === "pending")
  );
}

function buildPartialDetails(
  toolTurn: ToolTurnState,
  turnProgress: TurnRunProgress,
  appliedCount: number
): TurnPartialDetails | null {
  if (!turnProgress.exitedByLimit || appliedCount === 0) return null;
  const remaining = toolTurn.currentPlanSteps
    .filter((s) => s.status !== "done" && s.status !== "skipped")
    .map((s) => s.title);
  return {
    completedCount: toolTurn.currentPlanSteps.filter((s) => s.status === "done").length,
    totalCount: toolTurn.currentPlanSteps.length || undefined,
    remainingItems: remaining.length > 0 ? remaining : ["Step limit reached before completion."],
  };
}

function resolveTurnGuardFlags(
  toolTurn: ToolTurnState,
  turnProgress: TurnRunProgress,
  appliedCount: number,
  collectedToolItems: AgentToolItem[],
  overrides?: {
    hasAwaitingApproval?: boolean;
    effectiveLoopBreakerTriggered?: boolean;
    effectiveStuckDetected?: boolean;
  }
) {
  const hasAnswer = toolTurn.assistantText.trim().length > 0;
  return {
    awaitingApproval: overrides?.hasAwaitingApproval ?? hasAwaitingApprovalItem(collectedToolItems),
    effectiveLoopBreaker:
      overrides?.effectiveLoopBreakerTriggered ??
      (turnProgress.exitedByLoopBreaker || (toolTurn.unrecoveredLoopBreaker && !hasAnswer)),
    effectiveStuck:
      overrides?.effectiveStuckDetected ??
      ((turnProgress.exitedByLimit && !turnProgress.exitedByLoopBreaker && appliedCount === 0) ||
        toolTurn.unrecoveredTestStuckDetector ||
        (toolTurn.unrecoveredStuckDetector && !hasAnswer)),
  };
}

export function isEditAlreadySatisfied(
  taskKind: string,
  appliedCount: number,
  failedEdits: number,
  rejectedCount: number,
  assistantText: string,
  opts?: { message?: string; verification?: VerificationEvidence | null }
): boolean {
  if (taskKind !== "edit" || appliedCount !== 0 || failedEdits !== 0 || rejectedCount !== 0) {
    return false;
  }
  if (ALREADY_SATISFIED_RE.test(assistantText)) return true;
  const v = opts?.verification;
  const verifiedCleanPass =
    Boolean(v) &&
    v!.status === "passed" &&
    v!.exitCode === 0 &&
    !v!.stale &&
    !v!.modifiedDuringRun;
  return verifiedCleanPass && CONDITIONAL_FIX_PROMPT_RE.test(opts?.message || "");
}

const SHELL_VCS_ACTION_RE =
  /\b(?:git\s+(?:add|commit|tag|branch|checkout|switch|merge|rebase|cherry-pick|push|pull|stash|reset|revert|mv|rm|init)|gh\s+(?:pr|release|issue)\s+(?:create|merge|close|edit|comment))\b/i;

function hasSuccessfulShellVcsAction(items: AgentToolItem[]): boolean {
  return items.some(
    (item) =>
      item.kind === "run_command" &&
      item.status === "executed" &&
      item.exitCode === 0 &&
      typeof item.command === "string" &&
      SHELL_VCS_ACTION_RE.test(item.command)
  );
}

export const SHELL_FILE_MUTATION_RE =
  /\b(?:Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|Remove-Item)\b|\[(?:System\.)?IO\.File\]::Write(?:AllText|AllLines|AllBytes)|\b(?:fs\.)?(?:writeFile|appendFile)(?:Sync)?\s*\(|\bwrite_(?:text|bytes)\s*\(|\bopen\s*\([^)]*['"][wa]\+?['"]|\bsed\s+-i\b/i;

const EXPLICIT_VERIFY_ALIAS_RE = /^(?:verify:(?:test|lint|typecheck|build|auto)|npm\s+run\s+check|pnpm\s+check|yarn\s+check)\b/i;

/**
 * Splits a shell command line on unquoted separators (`&&`, `||`, `;`, newline)
 * so chained commands like `npm test && sed -i ...` preserve exact execution order.
 */
export function splitShellCommandSegments(rawCmd: string): string[] {
  const segments: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let i = 0; i < rawCmd.length; i++) {
    const ch = rawCmd[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      cur += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    const next = rawCmd[i + 1];
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      i += 1;
      continue;
    }
    if (ch === ";" || ch === "\n" || ch === "\r") {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

export function isVerificationCommandSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return false;
  return classifyVerificationCommand(trimmed) !== "shell" || EXPLICIT_VERIFY_ALIAS_RE.test(trimmed);
}

export function analyzeShellMutationVsVerification(command: string): {
  hasMutation: boolean;
  hasVerify: boolean;
  mutationAfterVerify: boolean;
} {
  const segments = splitShellCommandSegments(command);
  let lastMutIdx = -1;
  let lastVerIdx = -1;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const isMut = SHELL_FILE_MUTATION_RE.test(seg);
    const isVer = isVerificationCommandSegment(seg);
    if (isMut) lastMutIdx = i;
    if (isVer && !isMut) lastVerIdx = i;
  }
  return {
    hasMutation: lastMutIdx >= 0,
    hasVerify: lastVerIdx >= 0,
    mutationAfterVerify: lastMutIdx >= 0 && lastMutIdx > lastVerIdx,
  };
}

function hasSuccessfulShellFileMutation(items: AgentToolItem[]): boolean {
  return items.some(
    (item) =>
      item.kind === "run_command" &&
      item.status === "executed" &&
      item.exitCode === 0 &&
      typeof item.command === "string" &&
      SHELL_FILE_MUTATION_RE.test(item.command)
  );
}

function hasShellMutationAfterLastPassingVerify(items: AgentToolItem[]): boolean {
  let lastVerifyOrder = -1;
  let lastMutationOrder = -1;
  let order = 0;
  for (const item of items) {
    if (item.kind !== "run_command" || item.status !== "executed" || item.exitCode !== 0 || typeof item.command !== "string") {
      continue;
    }
    for (const seg of splitShellCommandSegments(item.command)) {
      order += 1;
      const isMut = SHELL_FILE_MUTATION_RE.test(seg);
      const isVer = isVerificationCommandSegment(seg);
      if (isMut) lastMutationOrder = order;
      if (isVer && !isMut) lastVerifyOrder = order;
    }
  }
  return lastMutationOrder > 0 && lastVerifyOrder > 0 && lastMutationOrder > lastVerifyOrder;
}

export function buildPersistedTurnOutcome(params: {
  aborted: boolean;
  message?: string;
  isPlanMode?: boolean;
  turnMode?: string;
  traceTurnId?: string;
  userMessageId: string | null;
  turnCheckpointId: string;
  canUseLocalFs: boolean;
  toolTurn: ToolTurnState;
  turnProgress: TurnRunProgress;
  collectedToolItems: AgentToolItem[];
  guardOverrides?: {
    hasAwaitingApproval?: boolean;
    effectiveLoopBreakerTriggered?: boolean;
    effectiveStuckDetected?: boolean;
  };
}): TurnCompletionOutcome {
  const {
    aborted, message, isPlanMode, turnMode, traceTurnId, userMessageId,
    turnCheckpointId, canUseLocalFs, toolTurn, turnProgress, collectedToolItems, guardOverrides,
  } = params;
  const patchInspect = inspectTurnPatchEvidence(collectedToolItems, toolTurn.currentLocalCwd, canUseLocalFs);
  const testIntegrity = analyzeTestIntegrity(patchInspect.effectiveDiffs);
  const rawVerification = resolveVerificationEvidence(toolTurn, patchInspect.manifest.contentFingerprint, traceTurnId ?? null);
  const verification: VerificationEvidence =
    rawVerification.status === "passed" &&
    !rawVerification.stale &&
    hasShellMutationAfterLastPassingVerify(collectedToolItems)
      ? {
          ...rawVerification,
          stale: true,
          reason: "Files changed via shell command after verification.",
        }
      : rawVerification;
  const appliedCount = patchInspect.manifest.effectiveAppliedPaths.length;
  const failedEdits = toolTurn.failedEditAttempts ?? 0;
  const { awaitingApproval, effectiveLoopBreaker, effectiveStuck } = resolveTurnGuardFlags(
    toolTurn, turnProgress, appliedCount, collectedToolItems, guardOverrides
  );

  const hadUiReferences = collectedToolItems.some((i) => i.kind === "ui_references");
  const hadVirtualBrowserAction =
    (toolTurn.virtualBrowserTotal ?? 0) > 0 ||
    collectedToolItems.some((i) => i.kind === "virtual_browser");
  const shellFileMutation = hasSuccessfulShellFileMutation(collectedToolItems);
  const taskKind = classifyTurnTaskKind({
    message,
    isPlanMode,
    turnMode,
    hadFileEdits: toolTurn.hadFileEdits || appliedCount > 0,
    hadEditAttempt: Boolean(toolTurn.hadEditAttempt) || patchInspect.manifest.proposedPaths.length > 0,
    hadShellFileMutation: shellFileMutation,
    hadVerification: verification.ranAt !== null,
    hadUiReferences,
    hadVirtualBrowserAction,
  });
  const partialDetails = buildPartialDetails(toolTurn, turnProgress, appliedCount);

  const evidence: TurnEvidenceManifest = {
    runId: traceTurnId ?? `run_${randomUUID().slice(0, 12)}`,
    turnId: userMessageId ?? traceTurnId ?? turnCheckpointId,
    taskKind,
    checkpointId: turnCheckpointId,
    patches: patchInspect.manifest,
    verification,
    testIntegrity,
    toolSummary: summarizeToolCounts(collectedToolItems, failedEdits, {
      total: toolTurn.virtualBrowserTotal ?? 0,
      failed: toolTurn.virtualBrowserFailed ?? 0,
    }),
    partialDetails,
    terminalLockedAt: new Date().toISOString(),
  };

  const evaluated = evaluateTurnOutcome({
    aborted,
    errored: false,
    awaitingApproval,
    stuckDetected: effectiveStuck,
    loopBreakerTriggered: effectiveLoopBreaker,
    verificationFailed: toolTurn.verification.status === "failed",
    exitedByLimit: turnProgress.exitedByLimit,
    taskKind,
    effectiveAppliedCount: appliedCount,
    shellFileMutation,
    failedEditAttempts: failedEdits,
    rejectedProposalsCount: patchInspect.manifest.rejectedPaths.length,
    alreadySatisfied:
      Boolean(toolTurn.hadSessionDocWrite) ||
      (appliedCount === 0 && failedEdits === 0 && hasSuccessfulShellVcsAction(collectedToolItems)) ||
      isEditAlreadySatisfied(
        taskKind,
        appliedCount,
        failedEdits,
        patchInspect.manifest.rejectedPaths.length,
        toolTurn.assistantText,
        { message, verification }
      ),
    hasConflict: Boolean(toolTurn.hadCheckpointConflict),
    conflictDetail: toolTurn.lastConflictDetail ?? null,
    blockedReason:
      hasPausedVirtualBrowserItem(collectedToolItems)
        ? "Built-in Browser paused awaiting user action."
        : appliedCount === 0 && (toolTurn.blockedByPolicyCount ?? 0) > 0
          ? toolTurn.lastPolicyBlockReason || "Blocked by active user instruction."
          : null,
    partial: Boolean(toolTurn.hadDesktopKillSwitch),
    unverifiedReason:
      appliedCount === 0 && verification.status !== "passed"
        ? toolTurn.hadDesktopKillSwitch
          ? "Desktop control halted by kill-switch before completion."
          : (toolTurn.nonEditToolsTotal ?? 0) > 0 &&
              (toolTurn.nonEditToolsFailed ?? 0) >= (toolTurn.nonEditToolsTotal ?? 0)
            ? "All web/browser verification tools failed on this turn."
            : toolTurn.unrecoveredLoopBreaker
              ? "Loop breaker intervened before all steps could be verified."
              : hasExecutedActionTool(collectedToolItems, toolTurn) &&
                  UNVERIFIED_HANDOFF_RE.test(toolTurn.assistantText)
                ? "Browser/research flow is incomplete or not yet verified."
                : hasExecutedActionTool(collectedToolItems, toolTurn) &&
                    hasPendingImplicitAskUser(collectedToolItems)
                  ? "Waiting on user confirmation before completing the next step."
                  : null
        : null,
    partialDetails,
    verification,
    testIntegrity,
    checkpointId: turnCheckpointId,
    evidence,
  });
  if (evaluated.evidence) evaluated.evidence.noChangesReason = evaluated.noChangesReason ?? null;
  return evaluated;
}
