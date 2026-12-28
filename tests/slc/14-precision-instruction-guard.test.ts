import { describe, expect, it } from "vitest";
import {
  buildUnifiedInstructionStateFromMessages,
  projectMandatoryPromptBlock,
  projectToolPolicyRules,
} from "@/lib/instructions/state";
import {
  evaluateToolCallAgainstInstructions,
  isReadOnlyInstructionState,
} from "@/lib/instructions/enforcement";

const SCOPE = {
  ownerKey: "owner-precision",
  workspaceKey: "ws-precision",
  conversationId: "conv-precision",
  branchId: "main",
};

function evalPrompt(
  msgs: Array<{ role: "user" | "assistant"; content: string }>,
  toolName: "edit_file" | "write_file" | "delete_file" | "run_command" = "edit_file",
  target = "scripts/lint.mjs"
) {
  const state = buildUnifiedInstructionStateFromMessages(msgs, SCOPE);
  const args = toolName === "run_command" ? { command: target } : { path: target };
  return {
    state,
    decision: evaluateToolCallAgainstInstructions({ toolName, args, state }),
  };
}

describe("Precision Instruction Guard: free conversational prompting without weakening explicit safety locks", () => {
  it("reproduces the real 'simply' bug: commit ellipsis style rule never blocks edit_file or git push", () => {
    const msgs = [
      {
        role: "user" as const,
        content: "pokok nya jangan sampai kebanyakan kata di commit massage dan jangan sampai ada ...",
      },
      { role: "user" as const, content: "langsung saja commit dan pr" },
    ];
    const { state, decision } = evalPrompt(msgs, "edit_file", "rules/banned-terms.json");
    expect(decision.allowed).toBe(true);
    expect(isReadOnlyInstructionState(state)).toBe(false);
    expect(projectToolPolicyRules(state)).toHaveLength(0);
    expect(evalPrompt(msgs, "run_command", "git push origin main").decision.allowed).toBe(true);

    // Still preserved as soft prompt guidance (not a hard constraint:other:* block)
    const promptBlock = projectMandatoryPromptBlock(state);
    expect(promptBlock).toContain("[guideline]");
    expect(promptBlock).not.toContain("[constraint:other:*]");
  });

  it("never hard-blocks edits for general style, tone, format, or conversational prohibitions", () => {
    const stylePrompts = [
      "jangan pakai emoji ya",
      "jangan jawab pakai tabel, biasa aja",
      "jangan terlalu panjang dan jangan bertele-tele",
      "jangan bikin teks AI slop dan jangan pakai buzzword",
      "never sound robotic and do not use filler phrases",
      "jangan yang ini deh, ini ga masuk konteks nya",
      "jangan sampai ada typo atau penjelasan melenceng",
    ];
    for (const content of stylePrompts) {
      const { state, decision } = evalPrompt([{ role: "user", content }], "edit_file", "src/app.ts");
      expect(decision.allowed, `should allow edit_file for "${content}"`).toBe(true);
      expect(isReadOnlyInstructionState(state), `should not be read-only for "${content}"`).toBe(false);
      expect(
        evalPrompt([{ role: "user", content }], "write_file", "README.md").decision.allowed,
        `should allow write_file for "${content}"`
      ).toBe(true);
      expect(
        evalPrompt([{ role: "user", content }], "run_command", "git push origin main").decision.allowed,
        `should allow git push for "${content}"`
      ).toBe(true);
    }
  });

  it("lifts temporary pre-implementation edit holds on natural go-ahead commands while keeping scoped and push bans intact", () => {
    const msgs = [
      {
        role: "user" as const,
        content: "Belum boleh edit dulu. Jangan edit src/locked.ts. Jangan push dulu.",
      },
      { role: "user" as const, content: "langsung saja kerjakan perbaikannya" },
    ];
    expect(evalPrompt(msgs, "edit_file", "src/app.ts").decision.allowed).toBe(true);
    expect(evalPrompt(msgs, "edit_file", "src/locked.ts").decision.allowed).toBe(false);
    expect(evalPrompt(msgs, "run_command", "git push origin main").decision.allowed).toBe(false);

    // Natural commit & PR go-ahead also lifts temporary pre-implementation edit hold
    const msgsCommit = [
      { role: "user" as const, content: "Jangan edit dulu." },
      { role: "user" as const, content: "langsung saja commit dan pr" },
    ];
    expect(evalPrompt(msgsCommit, "edit_file", "src/app.ts").decision.allowed).toBe(true);

    // Bare continuations ("lanjut", "gas", "ok") still NEVER lift explicit edit locks
    for (const bare of ["lanjut", "gas", "ok"]) {
      const locked = [
        { role: "user" as const, content: "Jangan edit file dulu." },
        { role: "user" as const, content: bare },
      ];
      expect(evalPrompt(locked, "edit_file", "src/app.ts").decision.allowed, `bare "${bare}" must keep lock`).toBe(false);
    }
  });

  it("continues strictly enforcing explicit read-only, file, folder, delete, push, and permanent locks", () => {
    expect(evalPrompt([{ role: "user", content: "Jangan edit." }], "edit_file", "src/a.ts").decision.allowed).toBe(false);
    expect(evalPrompt([{ role: "user", content: "Belum boleh edit file." }], "edit_file", "src/a.ts").decision.allowed).toBe(false);
    expect(evalPrompt([{ role: "user", content: "Review only, jangan write apa pun." }], "write_file", "src/a.ts").decision.allowed).toBe(false);
    expect(evalPrompt([{ role: "user", content: "biarkan src/theme.css apa adanya dulu" }], "edit_file", "src/theme.css").decision.allowed).toBe(false);
    expect(evalPrompt([{ role: "user", content: "biarkan src/theme.css apa adanya dulu" }], "edit_file", "src/other.css").decision.allowed).toBe(true);
    expect(evalPrompt([{ role: "user", content: "Jangan hapus data/prod.db." }], "delete_file", "data/prod.db").decision.allowed).toBe(false);
    expect(evalPrompt([{ role: "user", content: "Jangan push dulu." }], "run_command", "git push origin main").decision.allowed).toBe(false);
    expect(evalPrompt([{ role: "user", content: "Jangan push dulu." }], "edit_file", "src/a.ts").decision.allowed).toBe(true);
    expect(
      evalPrompt(
        [
          { role: "user", content: "Jangan edit file apa pun secara permanen." },
          { role: "user", content: "langsung saja kerjakan" },
        ],
        "edit_file",
        "src/a.ts"
      ).decision.allowed
    ).toBe(false);
  });
});
