import type { TurnCompletionOutcome } from "@/lib/prompt-queue";
import type { VerificationEvidence } from "@/lib/chat/turn-outcome/types";

export interface LearningEvidence {
  traceId: string;
  ownerId: string;
  workspaceScope: string;
  sourceTurnId: string;
  canonicalOutcome:
    | "verified"
    | "completed_unverified"
    | "partial"
    | "blocked"
    | "failed"
    | "cancelled"
    | "no_changes";
  verificationStatus: "passed" | "failed" | "skipped" | "unavailable" | "pending";
  verificationKind: VerificationEvidence["kind"];
  exitCode: number | null;
  testPassedCount: number | null;
  testTotalCount: number | null;
  zeroTestsDetected: boolean;
  allTestsSkipped: boolean;
  modifiedDuringRun: boolean;
  stale: boolean;
  contentFingerprint: string | null;
  receiptId: string | null;
  reproductionCommand: string | null;
  hadPreEditFailure: boolean;
  checkedAt: string;
}

export interface VerifiedFixEligibilityResult {
  eligible: boolean;
  reason: string;
}

/**
 * Evaluates whether server-observed turn evidence strictly proves a verified fix.
 * Rejects completed_unverified, stale evidence, zero/skipped tests, non-zero exits,
 * provider/cancel outcomes, and missing owner/workspace/receipt identities.
 */
export function evaluateVerifiedFixEligibility(
  evidence: LearningEvidence | null | undefined
): VerifiedFixEligibilityResult {
  if (!evidence) {
    return { eligible: false, reason: "missing_learning_evidence" };
  }
  if (!evidence.ownerId.trim() || !evidence.workspaceScope.trim()) {
    return { eligible: false, reason: "missing_owner_or_scope" };
  }
  if (evidence.canonicalOutcome !== "verified") {
    return { eligible: false, reason: `outcome_${evidence.canonicalOutcome}_not_verified` };
  }
  if (evidence.verificationStatus !== "passed") {
    return { eligible: false, reason: `verification_${evidence.verificationStatus}` };
  }
  if (evidence.exitCode !== 0) {
    return { eligible: false, reason: "nonzero_or_missing_exit_code" };
  }
  if (evidence.stale) {
    return { eligible: false, reason: "stale_verification_evidence" };
  }
  if (evidence.modifiedDuringRun) {
    return { eligible: false, reason: "modified_during_verification" };
  }
  if (evidence.zeroTestsDetected) {
    return { eligible: false, reason: "zero_tests_executed" };
  }
  if (evidence.allTestsSkipped) {
    return { eligible: false, reason: "all_tests_skipped" };
  }
  if (evidence.verificationKind === "test" && (evidence.testPassedCount ?? 0) <= 0) {
    return { eligible: false, reason: "no_passing_test_count" };
  }
  if (!evidence.receiptId || !evidence.receiptId.trim()) {
    return { eligible: false, reason: "missing_verification_receipt" };
  }
  return { eligible: true, reason: "verified_evidence_confirmed" };
}

/**
 * Builds canonical `LearningEvidence` directly from server turn outcome and
 * verification evidence without ever fabricating missing owner or receipt IDs.
 */
export function buildLearningEvidenceFromTurn(params: {
  traceId: string;
  ownerId?: string | null;
  workspaceScope: string;
  sourceTurnId: string;
  turnOutcome?: TurnCompletionOutcome;
  verificationEvidence?: VerificationEvidence | null;
  hadPreEditFailure?: boolean;
}): LearningEvidence {
  const ev = params.verificationEvidence ?? null;
  const rawStatus = params.turnOutcome?.status;
  const canonicalOutcome: LearningEvidence["canonicalOutcome"] =
    rawStatus === "verified" ||
    rawStatus === "completed_unverified" ||
    rawStatus === "partial" ||
    rawStatus === "blocked" ||
    rawStatus === "failed" ||
    rawStatus === "cancelled" ||
    rawStatus === "no_changes"
      ? rawStatus
      : "completed_unverified";

  const rawReceipt =
    ev?.verifiedFingerprint && ev.ranAt
      ? `rcpt_${params.traceId}_${ev.verifiedFingerprint.slice(0, 12)}`
      : null;

  return {
    traceId: params.traceId,
    ownerId: (params.ownerId ?? "").trim(),
    workspaceScope: params.workspaceScope.trim(),
    sourceTurnId: params.sourceTurnId,
    canonicalOutcome,
    verificationStatus: ev?.status ?? "pending",
    verificationKind: ev?.kind ?? null,
    exitCode: typeof ev?.exitCode === "number" ? ev.exitCode : null,
    testPassedCount: ev?.testCounts?.passed ?? null,
    testTotalCount: ev?.testCounts?.total ?? null,
    zeroTestsDetected: Boolean(ev?.zeroTestsDetected),
    allTestsSkipped: Boolean(ev?.allTestsSkipped),
    modifiedDuringRun: Boolean(ev?.modifiedDuringRun),
    stale: Boolean(ev?.stale),
    contentFingerprint: ev?.verifiedFingerprint ?? ev?.currentFingerprint ?? null,
    receiptId: rawReceipt,
    reproductionCommand: ev?.command ?? null,
    hadPreEditFailure: Boolean(params.hadPreEditFailure ?? ev?.reproductionVerified),
    checkedAt: ev?.ranAt ?? new Date().toISOString(),
  };
}
