import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  classifyClauseSpeechAct,
  isInformalProhibitionClause,
} from "@/lib/instructions/normalizer";
import { buildUnifiedInstructionStateFromMessages } from "@/lib/instructions/state";
import { evaluateToolCallAgainstInstructions } from "@/lib/instructions/enforcement";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { buildPersistedTurnOutcome } from "@/lib/chat/turn-outcome/persist-helper";
import { middleware } from "@/middleware";

vi.mock("server-only", () => ({}));

const mockGetUser = vi.fn();
vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      getUser: mockGetUser,
    },
  })),
}));

const SCOPE = {
  ownerKey: "owner-superbot",
  workspaceKey: "ws-superbot",
  conversationId: "conv-superbot",
  branchId: "main",
};

describe("Double-negative positive reminders, shell target parsing, and blocked outcome reporting", () => {
  it("allows edits after 'dan jangan lupa pakai skill ini untuk write <url>'", () => {
    const prompt =
      "dan jangan lupa pakai skill ini untuk write https://github.com/brbrpatapimm/simply";
    expect(classifyClauseSpeechAct(prompt)).toBe("double_negative_positive");
    expect(isInformalProhibitionClause(prompt)).toBe(false);

    const state = buildUnifiedInstructionStateFromMessages(
      [
        { role: "user", content: "bikin repo kosong saja dulu di github saya" },
        { role: "user", content: prompt },
        { role: "user", content: "lanjut" },
        { role: "user", content: "rewrite readme nya" },
      ],
      SCOPE
    );
    expect(state.activeConstraints).toHaveLength(0);
    expect(
      evaluateToolCallAgainstInstructions({
        toolName: "write_file",
        args: { path: "README.md", content: "# SuperBot" },
        state,
      }).allowed
    ).toBe(true);
    expect(
      evaluateToolCallAgainstInstructions({
        toolName: "edit_file",
        args: { path: "package.json" },
        state,
      }).allowed
    ).toBe(true);
  });

  it("handles English and Indonesian reminder phrasings with intervening words", () => {
    const positiveReminders = [
      "don't forget to use this skill to write README.md",
      "never forget using the template buat update docs",
      "jgn lupa pake skill simply utk edit deskripsi",
      "jangan pernah lupa gunakan formatter untuk perbaiki src/index.ts",
    ];
    for (const text of positiveReminders) {
      expect(classifyClauseSpeechAct(text)).toBe("double_negative_positive");
      expect(isInformalProhibitionClause(text)).toBe(false);
    }
  });

  it("keeps explicit prohibitions enforced even alongside double-negative reminders", () => {
    const compound = "Jangan lupa perbaiki src/a.ts dan jangan ubah src/b.ts.";
    const state = buildUnifiedInstructionStateFromMessages(
      [{ role: "user", content: compound }],
      SCOPE
    );
    expect(
      evaluateToolCallAgainstInstructions({
        toolName: "edit_file",
        args: { path: "src/a.ts" },
        state,
      }).allowed
    ).toBe(true);
    expect(
      evaluateToolCallAgainstInstructions({
        toolName: "edit_file",
        args: { path: "src/b.ts" },
        state,
      }).allowed
    ).toBe(false);

    const negatedReminders = [
      "Jangan lupa untuk tidak ubah src/secret.ts.",
      "Jangan lupa, jangan sentuh .env.",
      "Jangan lupa review tanpa edit.",
      "don't forget not to edit src/secret.ts",
    ];
    for (const text of negatedReminders) {
      expect(classifyClauseSpeechAct(text)).toBe("directive");
      expect(isInformalProhibitionClause(text)).toBe(true);
    }
  });

  it("never reports a stray PowerShell backtick as a blocked target path", () => {
    const state = buildUnifiedInstructionStateFromMessages(
      [{ role: "user", content: "Jangan edit dulu." }],
      SCOPE
    );
    const unquoted = evaluateToolCallAgainstInstructions({
      toolName: "run_command",
      args: { command: "Write-Output 'hi' > `\n" },
      state,
    });
    expect(unquoted.allowed).toBe(true);
    expect(unquoted.target).not.toBe("`");

    const quoted = evaluateToolCallAgainstInstructions({
      toolName: "run_command",
      args: { command: 'Write-Output "hi" > "`"' },
      state,
    });
    expect(quoted.allowed).toBe(false);
    expect(quoted.target).not.toBe("`");
    expect(quoted.reason || "").not.toContain('"`"');

    const realWrite = evaluateToolCallAgainstInstructions({
      toolName: "run_command",
      args: { command: "Set-Content -Path README.md -Value 'updated'" },
      state,
    });
    expect(realWrite.allowed).toBe(false);
    expect(realWrite.target).toBe("readme.md");
  });

  it("reports blocked status instead of verified when policy guard blocks all edits on a continuation turn", () => {
    const toolTurn = createToolTurnState("test-model", "C:/repo");
    toolTurn.blockedByPolicyCount = 3;
    toolTurn.lastPolicyBlockReason = 'Blocked edit on "readme.md" by active user instruction.';
    toolTurn.hadEditAttempt = true;
    toolTurn.failedEditAttempts = 2;

    const outcome = buildPersistedTurnOutcome({
      aborted: false,
      message: "lanjut",
      userMessageId: "u-1",
      turnCheckpointId: "cp-1",
      canUseLocalFs: true,
      toolTurn,
      turnProgress: {
        exitedByLimit: false,
        exitedByLoopBreaker: false,
      } as Parameters<typeof buildPersistedTurnOutcome>[0]["turnProgress"],
      collectedToolItems: [],
    });

    expect(outcome.status).toBe("blocked");
    expect(outcome.normal).toBe(false);
    expect(outcome.summary).toContain("Blocked edit");
  });

  it("does not override status to blocked when an allowed file edit succeeded", () => {
    const toolTurn = createToolTurnState("test-model", "C:/repo");
    toolTurn.blockedByPolicyCount = 1;
    toolTurn.lastPolicyBlockReason = 'Blocked edit on "src/locked.ts" by active user instruction.';
    toolTurn.hadFileEdits = true;

    const outcome = buildPersistedTurnOutcome({
      aborted: false,
      message: "fix src/allowed.ts",
      userMessageId: "u-2",
      turnCheckpointId: "cp-2",
      canUseLocalFs: true,
      toolTurn,
      turnProgress: {
        exitedByLimit: false,
        exitedByLoopBreaker: false,
      } as Parameters<typeof buildPersistedTurnOutcome>[0]["turnProgress"],
      collectedToolItems: [
        {
          id: "w-1",
          kind: "write_file",
          path: "src/allowed.ts",
          originalContent: "export const ok = false;\n",
          proposedContent: "export const ok = true;\n",
          status: "applied",
        },
      ],
    });

    expect(outcome.status).not.toBe("blocked");
  });
});

describe("Desktop 500 hardening in middleware", () => {
  const origUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const origKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  afterEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = origUrl;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = origKey;
    mockGetUser.mockReset();
  });

  it("redirects /app to /login instead of throwing 500 when Supabase env is missing", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const req = new NextRequest("http://localhost:3000/app?desktopReady=1");
    const res = await middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
    expect(res.headers.get("location")).toContain("authError=1");
  });

  it("allows /login to render when Supabase env is missing", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const req = new NextRequest("http://localhost:3000/login");
    const res = await middleware(req);
    expect(res.status).toBe(200);
  });

  it("redirects /app to /login instead of throwing 500 when auth.getUser throws", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_test";
    mockGetUser.mockRejectedValueOnce(new TypeError("fetch failed"));
    const req = new NextRequest("http://localhost:3000/app?desktopReady=1");
    const res = await middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
  });
});
