import { describe, expect, it } from "vitest";
import {
  buildUnifiedInstructionStateFromMessages,
  filterRecalledMemoryBlockByInstructionState,
  isUnifiedInstructionStateEnabled,
  projectBudgetedInstructionBlock,
  projectMandatoryPromptBlock,
  projectToolPolicyRules,
  reduceInstructionEvents,
  type InstructionEvent,
  type InstructionStateScope,
} from "@/lib/instructions/state";
import { reduceActiveContextState } from "@/lib/compactor/context-state";
import { semanticCompactConversationHistory } from "@/lib/compactor/semantic-compact";

const BASE_SCOPE: InstructionStateScope = {
  ownerKey: "owner-1",
  workspaceKey: "repo:ws-alpha",
  conversationId: "conv-1",
  branchId: "main",
};

function makeEvent(overrides: Partial<InstructionEvent> & Pick<InstructionEvent, "id" | "sourceMessageId" | "sequence" | "kind" | "operation">): InstructionEvent {
  return {
    ownerKey: BASE_SCOPE.ownerKey,
    workspaceKey: BASE_SCOPE.workspaceKey,
    conversationId: BASE_SCOPE.conversationId,
    branchId: BASE_SCOPE.branchId,
    clause: 0,
    origin: "user",
    lifetime: "conversation",
    confidence: "explicit",
    version: 1,
    ...overrides,
  };
}

describe("SLC-02 (P1): unified deterministic instruction state", () => {
  it("replays idempotently across duplicate events and out-of-order async arrival", () => {
    const e1 = makeEvent({
      id: "c1",
      sourceMessageId: "m1",
      sequence: 1,
      kind: "constraint",
      operation: "add",
      action: "edit",
      target: { type: "file", key: "src/billing.ts" },
      effect: "deny",
      safeValue: "Jangan edit src/billing.ts.",
    });
    const e2 = makeEvent({
      id: "p1",
      sourceMessageId: "m2",
      sequence: 2,
      kind: "preference",
      operation: "replace",
      topic: "tooling.package_manager",
      effect: "prefer",
      safeValue: "npm",
    });
    const e3 = makeEvent({
      id: "p2",
      sourceMessageId: "m3",
      sequence: 3,
      kind: "preference",
      operation: "replace",
      topic: "tooling.package_manager",
      effect: "prefer",
      safeValue: "pnpm",
    });

    const ordered = reduceInstructionEvents([e1, e2, e3], BASE_SCOPE);
    const reversedAndDuped = reduceInstructionEvents([e3, e1, e2, e3, e1], BASE_SCOPE);

    expect(reversedAndDuped.activeConstraints).toEqual(ordered.activeConstraints);
    expect(reversedAndDuped.activePreferences).toEqual(ordered.activePreferences);
    expect(reversedAndDuped.activePreferences).toHaveLength(1);
    expect(reversedAndDuped.activePreferences[0]?.safeValue).toBe("pnpm");
    expect(reversedAndDuped.trace.dedupedCount).toBe(2);
    expect(reversedAndDuped.trace.conflictsCount).toBe(1);
  });

  it("isolates two workspaces with identical filenames and respects forkSequence", () => {
    const wsAConstraint = makeEvent({
      id: "wsA-c",
      workspaceKey: "repo:ws-alpha",
      sourceMessageId: "m1",
      sequence: 1,
      kind: "constraint",
      operation: "add",
      action: "edit",
      target: { type: "file", key: "src/a.ts" },
      effect: "deny",
      safeValue: "Protect ws-alpha src/a.ts",
    });
    const wsBRevoke = makeEvent({
      id: "wsB-r",
      workspaceKey: "repo:ws-beta",
      sourceMessageId: "m2",
      sequence: 2,
      kind: "constraint",
      operation: "revoke",
      action: "edit",
      target: { type: "file", key: "src/a.ts" },
    });
    const wsAAfterFork = makeEvent({
      id: "wsA-after",
      workspaceKey: "repo:ws-alpha",
      sourceMessageId: "m5",
      sequence: 5,
      kind: "constraint",
      operation: "revoke",
      action: "edit",
      target: { type: "file", key: "src/a.ts" },
    });

    const beforeFork = reduceInstructionEvents([wsAConstraint, wsBRevoke, wsAAfterFork], {
      ...BASE_SCOPE,
      forkSequence: 3,
    });
    expect(beforeFork.activeConstraints).toHaveLength(1);
    expect(beforeFork.activeConstraints[0]?.target?.key).toBe("src/a.ts");

    const afterFork = reduceInstructionEvents([wsAConstraint, wsBRevoke, wsAAfterFork], {
      ...BASE_SCOPE,
      forkSequence: 6,
    });
    expect(afterFork.activeConstraints).toHaveLength(0);
    expect(afterFork.revokedIds).toContain("wsA-c");
  });

  it("preserves durable defaults beneath temporary overrides and blocks inferred_candidate revocations", () => {
    const events: InstructionEvent[] = [
      makeEvent({
        id: "dur-pm",
        sourceMessageId: "m1",
        sequence: 1,
        kind: "preference",
        operation: "add",
        topic: "tooling.package_manager",
        lifetime: "workspace",
        effect: "prefer",
        safeValue: "pnpm",
      }),
      makeEvent({
        id: "temp-pm",
        sourceMessageId: "m2",
        sequence: 2,
        kind: "preference",
        operation: "replace",
        topic: "tooling.package_manager",
        lifetime: "turn",
        effect: "prefer",
        safeValue: "npm",
      }),
      makeEvent({
        id: "lock-a",
        sourceMessageId: "m3",
        sequence: 3,
        kind: "constraint",
        operation: "add",
        action: "edit",
        target: { type: "file", key: "src/a.ts" },
        effect: "deny",
        safeValue: "Jangan edit src/a.ts.",
      }),
      makeEvent({
        id: "bad-revoke",
        sourceMessageId: "m4",
        sequence: 4,
        origin: "inferred_candidate",
        kind: "constraint",
        operation: "revoke",
        action: "edit",
        target: { type: "file", key: "src/a.ts" },
      }),
      makeEvent({
        id: "ambig-q",
        sourceMessageId: "m5",
        sequence: 5,
        kind: "constraint",
        operation: "clarify",
        confidence: "ambiguous",
        action: "edit",
        target: { type: "file", key: "src/a.ts" },
        safeValue: "Gimana kalau larangannya dihapus?",
      }),
    ];

    const state = reduceInstructionEvents(events, BASE_SCOPE);
    expect(state.activePreferences[0]?.safeValue).toBe("npm");
    expect(state.activePreferences[0]?.lifetime).toBe("turn");
    expect(state.shadowedDefaults[0]?.safeValue).toBe("pnpm");
    expect(state.activeConstraints).toHaveLength(1);
    expect(state.trace.ignoredInferredCount).toBe(1);
    expect(state.pendingClarifications).toHaveLength(1);
    expect(projectToolPolicyRules(state)).toHaveLength(1);
  });

  it("handles 3 stacked user messages, filters conflicting recalled memory, flags tiny budget, and survives dual compaction", async () => {
    const stacked = [
      { role: "user" as const, content: "Jangan edit src/a.ts." },
      { role: "user" as const, content: "Gunakan npm untuk proyek ini." },
      { role: "user" as const, content: "Koreksi, mulai sekarang gunakan pnpm." },
    ];
    const state = buildUnifiedInstructionStateFromMessages(stacked, BASE_SCOPE);
    expect(state.activeConstraints.some((c) => c.target?.key === "src/a.ts")).toBe(true);
    expect(state.activePreferences.some((p) => p.safeValue === "pnpm")).toBe(true);

    const recallBlock = [
      "<recalled_episodic_memory>",
      "- [preference] Old PM: Use npm for installing packages",
      "- [fact] Keep TypeScript strict mode enabled",
      "</recalled_episodic_memory>",
    ].join("\n");
    const filtered = filterRecalledMemoryBlockByInstructionState(recallBlock, state);
    expect(filtered.filteredCount).toBe(1);
    expect(filtered.block).not.toContain("Use npm");
    expect(filtered.block).toContain("TypeScript strict mode");

    const tiny = projectBudgetedInstructionBlock(state, 15);
    expect(tiny.insufficientBudget).toBe(true);
    expect(tiny.block).toContain("src/a.ts");

    const filler = () =>
      Array.from({ length: 14 }, (_, i) => [
        { role: "user" as const, content: `Periksa modul ${i}` },
        { role: "assistant" as const, content: "Hasil " + "detail ".repeat(140) },
      ]).flat();
    const first = await semanticCompactConversationHistory([...stacked, ...filler()], {
      force: true,
      maxChars: 5200,
      keepRecentGroups: 2,
    });
    const second = await semanticCompactConversationHistory([...first.messages, ...filler()], {
      force: true,
      maxChars: 5200,
      keepRecentGroups: 2,
    });
    const reduced = reduceActiveContextState(second.messages, BASE_SCOPE);
    expect(reduced.instructionState?.activeConstraints.some((c) => c.target?.key === "src/a.ts")).toBe(true);
    const block = projectMandatoryPromptBlock(reduced.instructionState!);
    expect(block).toContain("src/a.ts");
    expect(block).toContain("pnpm");

    const prevFlag = process.env.BITTER_UNIFIED_INSTRUCTION_STATE;
    process.env.BITTER_UNIFIED_INSTRUCTION_STATE = "0";
    expect(isUnifiedInstructionStateEnabled()).toBe(false);
    if (prevFlag === undefined) delete process.env.BITTER_UNIFIED_INSTRUCTION_STATE;
    else process.env.BITTER_UNIFIED_INSTRUCTION_STATE = prevFlag;
  });
});
