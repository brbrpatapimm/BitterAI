import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildPersistedTurnOutcome } from "@/lib/chat/turn-outcome/persist-helper";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { createTurnRunProgress } from "@/lib/chat/turn-progress";

describe("beta.34 Cycle 2 smoke hardening fixes", () => {
  it("C2-BUG-1: pure Git commit + tag workflows resolve cleanly instead of 'No patch was applied'", () => {
    const toolTurn = createToolTurnState("antigravity::gemini-helium-high", process.cwd());
    toolTurn.assistantText = "Committed all files on main and created annotated tag v1.0.0.";
    const turnProgress = createTurnRunProgress(null);

    const outcome = buildPersistedTurnOutcome({
      aborted: false,
      message: "Stage and commit all workspace files cleanly on main and create annotated git tag v1.0.0.",
      isPlanMode: false,
      turnMode: "general",
      userMessageId: "u1",
      turnCheckpointId: "cp1",
      canUseLocalFs: true,
      toolTurn,
      turnProgress,
      collectedToolItems: [
        {
          id: "cmd-1",
          kind: "run_command",
          command: 'git add -A; git commit -m "feat: scheduler"; git tag -a v1.0.0 -m "v1.0.0"',
          allowed: true,
          status: "executed",
          exitCode: 0,
          output: "[main abc1234] feat: scheduler",
        },
      ],
    });

    expect(outcome.normal).toBe(true);
    expect(outcome.pauseReason).toBeNull();
  });

  it("C2-BUG-2: warm-browser uses >=15s cold CDP startup budget and exits early on crash", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "lib/web-preview/warm-browser.ts"), "utf8");
    expect(src).toContain("attempt < 100");
    expect(src).toContain("child.exitCode !== null");
  });

  it("C2-BUG-3: edit-file-tool reports receivedKeys diagnostic when target is missing", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "lib/chat/tools/edit-file-tool.ts"), "utf8");
    expect(src).toContain("received keys:");
    expect(src).toContain("rec.StartAnchor");
  });
});
