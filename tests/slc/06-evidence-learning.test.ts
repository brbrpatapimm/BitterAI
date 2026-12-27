import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildLearningEvidenceFromTurn,
  evaluateVerifiedFixEligibility,
  type LearningEvidence,
} from "@/lib/learning/evidence";
import {
  exportLessonCandidates,
  setLearningPolicy,
} from "@/lib/learning/lesson-candidates";
import { getSkillLifecycleRecord } from "@/lib/skills/lifecycle";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import { closeMemoryIndexDb, listScopedEpisodicMemories } from "@/lib/memory-index";
import type { TurnTraceRecord } from "@/lib/chat/turn-state";

function makeRecoveredTrace(ws: string, turnId = "turn-ok"): TurnTraceRecord {
  return {
    turnId,
    conversationId: "conv-slc06",
    workspaceScope: ws,
    turnMode: "coding",
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 4200,
    userPrompt: "Fix cart rounding bug in src/cart.ts",
    modelPrimary: "provider-a::main",
    modelUsed: "provider-a::main",
    phaseReached: "done",
    outcome: "success",
    stepsCount: 4,
    assistantChars: 520,
    skillsActivated: [],
    memoriesRecalled: 0,
    guardsTriggered: [],
    failovers: [],
    tools: [
      { name: "run_command", ok: false, durationMs: 800, target: "vitest run cart.test.ts", error: "AssertionError: expected 10.01 to be 10.00" },
      { name: "read_file", ok: true, durationMs: 40, target: "src/cart.ts" },
      { name: "edit_file", ok: true, durationMs: 55, target: "src/cart.ts" },
      { name: "run_command", ok: true, durationMs: 900, target: "vitest run cart.test.ts" },
    ],
    recoveredErrors: 1,
    unrecoveredErrors: 0,
  };
}

function makeEvidence(ws: string, overrides?: Partial<LearningEvidence>): LearningEvidence {
  return {
    traceId: "turn-ok",
    ownerId: "owner-1",
    workspaceScope: ws,
    sourceTurnId: "turn-ok",
    canonicalOutcome: "verified",
    verificationStatus: "passed",
    verificationKind: "test",
    exitCode: 0,
    testPassedCount: 4,
    testTotalCount: 4,
    zeroTestsDetected: false,
    allTestsSkipped: false,
    modifiedDuringRun: false,
    stale: false,
    contentFingerprint: "abc123def456",
    receiptId: "rcpt_turn-ok_abc123def456",
    reproductionCommand: "vitest run cart.test.ts",
    hadPreEditFailure: true,
    checkedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("SLC-06 (P6): evidence-backed learning and approval gates", () => {
  it("rejects completed_unverified, stale, zero-test, skipped, cancelled, and missing owner/receipt", () => {
    const ws = "ws:ev-reject";
    const rejects: Array<[string, Partial<LearningEvidence>]> = [
      ["completed_unverified", { canonicalOutcome: "completed_unverified" }],
      ["stale", { stale: true }],
      ["modifiedDuringRun", { modifiedDuringRun: true }],
      ["zeroTests", { zeroTestsDetected: true }],
      ["allSkipped", { allTestsSkipped: true }],
      ["zeroPassCount", { verificationKind: "test", testPassedCount: 0 }],
      ["nonzeroExit", { exitCode: 1 }],
      ["cancelled", { canonicalOutcome: "cancelled" }],
      ["failed", { canonicalOutcome: "failed" }],
      ["missingOwner", { ownerId: "" }],
      ["missingReceipt", { receiptId: null }],
    ];
    for (const [label, patch] of rejects) {
      const verdict = evaluateVerifiedFixEligibility(makeEvidence(ws, patch));
      expect(verdict.eligible, label).toBe(false);
    }
    expect(evaluateVerifiedFixEligibility(makeEvidence(ws)).eligible).toBe(true);

    const unverifiedBuilt = buildLearningEvidenceFromTurn({
      traceId: "t1",
      ownerId: "",
      workspaceScope: ws,
      sourceTurnId: "t1",
      turnOutcome: { status: "completed_unverified", normal: true, pauseReason: null, summary: "No tests ran" } as never,
      verificationEvidence: null,
    });
    expect(unverifiedBuilt.ownerId).toBe("");
    expect(unverifiedBuilt.receiptId).toBeNull();
    expect(evaluateVerifiedFixEligibility(unverifiedBuilt).eligible).toBe(false);
  });

  it("blocks skill distillation on completed_unverified, deduplicates verified candidates, and respects frozen/OFF policies", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-slc06-"));
    const skillsDir = path.join(tmpDir, "skills");
    try {
      const ws = "ws:slc06-valid-1111111111111111";

      // 1) completed_unverified trace -> ZERO distilled skills, ZERO verified candidates
      const unv = reflectAndLearnFromTurn(makeRecoveredTrace(ws, "t-unv"), {
        userMessage: "Fix cart rounding bug in src/cart.ts",
        assistantReply: "Updated src/cart.ts rounding logic.",
        baseDataDir: tmpDir,
        skillsDir,
        ownerId: "owner-1",
        learningEvidence: makeEvidence(ws, { canonicalOutcome: "completed_unverified", receiptId: null }),
        autoMemoryEnabled: true,
      });
      expect(unv.distilledSkillName).toBeNull();
      expect(exportLessonCandidates({ ownerId: "owner-1", workspaceScope: ws, baseDataDir: tmpDir })).toHaveLength(0);

      // 2) Valid verified fix replayed twice -> stored once in lesson_candidates, skill candidate stays unapproved
      const first = reflectAndLearnFromTurn(makeRecoveredTrace(ws, "t-ver-1"), {
        userMessage: "Fix cart rounding bug in src/cart.ts",
        assistantReply: "Fixed src/cart.ts and verified with vitest (4 passed).",
        baseDataDir: tmpDir,
        skillsDir,
        ownerId: "owner-1",
        learningEvidence: makeEvidence(ws),
        autoMemoryEnabled: true,
      });
      expect(first.distilledSkillName).toBeTruthy();

      reflectAndLearnFromTurn(makeRecoveredTrace(ws, "t-ver-2"), {
        userMessage: "Fix cart rounding bug in src/cart.ts",
        assistantReply: "Fixed src/cart.ts and verified with vitest (4 passed).",
        baseDataDir: tmpDir,
        skillsDir,
        ownerId: "owner-1",
        learningEvidence: makeEvidence(ws),
        autoMemoryEnabled: true,
      });

      const candidates = exportLessonCandidates({
        ownerId: "owner-1",
        workspaceScope: ws,
        baseDataDir: tmpDir,
      });
      expect(candidates).toHaveLength(1);
      expect(candidates[0]?.verified).toBe(true);
      expect(candidates[0]?.receiptId).toBe("rcpt_turn-ok_abc123def456");

      const rec = getSkillLifecycleRecord(first.distilledSkillName!, tmpDir);
      expect(rec).toBeTruthy();
      expect(rec?.status).not.toBe("enabled");

      // 3) Frozen policy / autoMemoryEnabled=false blocks ALL automatic stores cleanly
      const wsFrozen = "ws:slc06-frozen-2222222222222222";
      setLearningPolicy({
        ownerId: "owner-1",
        workspaceScope: wsFrozen,
        frozen: true,
        baseDataDir: tmpDir,
      });
      const frozenRes = reflectAndLearnFromTurn(makeRecoveredTrace(wsFrozen, "t-frozen"), {
        userMessage: "Fix cart rounding bug in src/cart.ts",
        assistantReply: "Fixed src/cart.ts.",
        baseDataDir: tmpDir,
        skillsDir,
        ownerId: "owner-1",
        learningEvidence: makeEvidence(wsFrozen, { workspaceScope: wsFrozen }),
        autoMemoryEnabled: true,
      });
      expect(frozenRes.distilledSkillName).toBeNull();
      expect(frozenRes.repoRulesSaved).toBe(0);
      expect(listScopedEpisodicMemories(wsFrozen, { baseDataDir: tmpDir })).toHaveLength(0);
      expect(exportLessonCandidates({ ownerId: "owner-1", workspaceScope: wsFrozen, baseDataDir: tmpDir })).toHaveLength(0);
    } finally {
      closeMemoryIndexDb(tmpDir);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows WAL */ }
    }
  });
});
