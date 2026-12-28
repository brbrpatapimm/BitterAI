import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildGoalContinuationPrompt,
  buildGoalExecutionContract,
  parseGoalCommand,
} from "@/lib/chat/goal-parser";
import { parseControlDeviceCommand } from "@/lib/mouse-control";
import { classifyVaneQuery, isVaneSearchPrompt } from "@/lib/vane-search";
import { isDeepResearchPrompt, stripResearchPrefix } from "@/lib/deep-research/planner";
import { matchAutoTriggeredSkills } from "@/lib/skills/matcher";
import { looksLikeUnfulfilledActionAnnouncement } from "@/lib/stream-guard/turn-detectors";
import { handleAskUser } from "@/lib/chat/tools/interaction-tools";
import { normalizeModelToolName } from "@/lib/chat/execute-step-tools";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import { parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { captureSessionMemoryFromTurn } from "@/lib/session-memory/capture";
import { readSessionMemory } from "@/lib/session-memory/store";

describe("Goal autonomy, tool normalization, telemetry recovery, and session-memory capture", () => {
  it("instructs immediate autonomous execution on /goal including file/archive inputs without routine menus", () => {
    const contract = buildGoalExecutionContract(
      "C:\\Users\\Administrator\\Documents\\Codex\\simply.zip"
    );
    expect(contract).toContain("immediate autonomous end-to-end execution");
    expect(contract).toContain("NEVER pause to offer a numbered menu");
    expect(contract).toContain(".zip");

    const cont = buildGoalContinuationPrompt(
      {
        schemaVersion: 1,
        goalId: "g-1",
        conversationId: "c-goal",
        objective: "C:\\Users\\Administrator\\Documents\\Codex\\simply.zip",
        status: "active",
        round: 2,
        maxRounds: 12,
        stepsPerRound: 24,
        roundWallClockMs: 1_200_000,
        autoContinue: true,
        totalSteps: 3,
        totalToolCalls: 3,
        totalRoundsCompleted: 1,
        stallCount: 0,
        consecutiveLoopBreakers: 0,
        lastVerificationStatus: "pending",
        lastProgressSummary: "",
        lastCheckpointId: null,
        lastContinuationReason: null,
        lastOutcomeSignature: "",
        touchedFiles: [],
        history: [],
        limitations: [],
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        finishedAt: null,
      },
      "Continue executing directly."
    );
    expect(cont).toContain("do NOT repeat your previous summary or option list verbatim");
  });

  it("catches unfulfilled action narration for commit/PR prompts ('Saya mulai menerapkan...')", () => {
    expect(
      looksLikeUnfulfilledActionAnnouncement(
        "Saya mulai menerapkan pengetatan aturan commit dan warning README ke branch baru sebelum verifikasi, commit, dan PR.",
        "langung commit dan pr"
      )
    ).toBe(true);

    expect(
      looksLikeUnfulfilledActionAnnouncement(
        "Sudah selesai, di-commit, di-push, dan PR dibuka di pull/1.",
        "langung commit dan pr"
      )
    ).toBe(false);
  });

  it("normalizes flexible ask_user payloads (top-level prompt/title, pipe options, nested JSON, object keys)", () => {
    const runAsk = (args: Record<string, unknown>) => {
      const collectedToolItems: unknown[] = [];
      const chatMessages: Array<{ role: string; content: string }> = [];
      const send = vi.fn();
      const toolStep = { emittedInteractiveAskUser: false };
      handleAskUser({
        args,
        collectedToolItems: collectedToolItems as never,
        call: { id: "call-1", name: "ask_user", arguments: "{}" },
        send: send as never,
        chatMessages: chatMessages as never,
        toolStep: toolStep as never,
      } as never);
      return { emitted: toolStep.emittedInteractiveAskUser, collectedToolItems };
    };

    expect(
      runAsk({
        prompt: "Mau lanjut yang mana?",
        options: "Gabungkan PR #2 | Buat PR apa adanya | Audit diff",
      }).emitted
    ).toBe(true);

    expect(
      runAsk({
        questions: JSON.stringify({
          items: [{ title: "Pilih aksi", choices: [{ option: "Merge" }, { name: "Audit" }] }],
        }),
      }).emitted
    ).toBe(true);
  });

  it("strips Gemini default_api: namespace prefix when targeting an authorized tool without altering MCP tools", () => {
    const allowed = new Set(["edit_file", "read_file", "mcp__figma__get_design_context"]);
    expect(normalizeModelToolName("default_api:edit_file", allowed)).toBe("edit_file");
    expect(normalizeModelToolName("functions.read_file", allowed)).toBe("read_file");
    expect(normalizeModelToolName("mcp__figma__get_design_context", allowed)).toBe(
      "mcp__figma__get_design_context"
    );
    expect(normalizeModelToolName("default_api:unauthorized_tool", allowed)).toBe(
      "default_api:unauthorized_tool"
    );
  });

  it("counts same-tool/same-target retry successes as recoveredErrors even when turn outcome is partial", () => {
    const rec = new TurnTraceRecorder({
      turnId: "turn-67",
      conversationId: "conv-1",
      workspaceScope: "ws-1",
      turnMode: "coding",
      userPrompt: "oke jadi?",
      modelPrimary: "antigravity::gemini-helium-high",
    });
    rec.recordTool({ name: "edit_file", ok: false, durationMs: 1, error: "empty target", target: "scripts/lint.mjs" });
    rec.recordTool({ name: "edit_file", ok: false, durationMs: 1, error: "empty target", target: "scripts/lint.test.mjs" });
    rec.recordTool({ name: "edit_file", ok: true, durationMs: 50, target: "scripts/lint.mjs" });
    rec.recordTool({ name: "edit_file", ok: true, durationMs: 40, target: "scripts/lint.test.mjs" });
    const trace = rec.finalize({ outcome: "partial", assistantChars: 200 });
    expect(trace.recoveredErrors).toBe(2);
    expect(trace.unrecoveredErrors).toBe(0);
  });

  it("recognizes Windows PowerShell node --test output and captures clean session-memory receipt without setup preamble", () => {
    const winNodeTestOut = [
      "TAP version 13",
      "i tests 11",
      "i suites 0",
      "i pass 11",
      "i fail 0",
      "i skipped 0",
    ].join("\n");
    const parsed = parseVerificationOutput("node --test scripts/lint.test.mjs", winNodeTestOut, 0);
    expect(parsed.effectiveStatus).toBe("passed");
    expect(parsed.testCounts.passed).toBe(11);
    expect(parsed.testCounts.failed).toBe(0);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sm-node-test-"));
    try {
      const scope = { ownerId: "u1", workspaceId: "ws-simply", conversationId: "c-simply", lineageId: "root" };
      const res = captureSessionMemoryFromTurn({
        scope,
        rawUserMessage: "oke jadi?",
        turnId: "turn-simply-68",
        autoMemoryEnabled: true,
        outcomeStatus: "success",
        verificationEvidence: {
          status: "passed",
          command: "$w = 'C:\\Users\\Administrator\\Downloads\\simply\\_pr_work'\nSet-Location $w\nnode --test scripts/lint.test.mjs",
          exitCode: 0,
          ranAt: new Date().toISOString(),
          kind: "test",
          reason: null,
          zeroTestsDetected: false,
          allTestsSkipped: false,
          stale: false,
          modifiedDuringRun: false,
        },
        baseDataDir: tmpDir,
      });
      expect(res.captured).toBe(true);
      const snap = readSessionMemory(scope, tmpDir);
      expect(snap.snapshot?.entries).toHaveLength(1);
      expect(snap.snapshot?.entries[0]?.value).toBe("node --test scripts/lint.test.mjs passed (exit 0)");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("triggers slash commands (/goal, /control-device, /search, /research, /skill) anywhere in the prompt without matching URLs or code spans", () => {
    // Inline /goal at end or middle of prompt
    const gEnd = parseGoalCommand("tesss /goal");
    expect(gEnd.invoked).toBe(true);
    expect(gEnd.action).toBe("start");
    expect(gEnd.objective).toBe("tesss");

    const gMid = parseGoalCommand("fix semua bug /goal --max-rounds=5 lalu verifikasi");
    expect(gMid.invoked).toBe(true);
    expect(gMid.options.maxRounds).toBe(5);
    expect(gMid.objective).toContain("fix semua bug");
    expect(gMid.objective).toContain("lalu verifikasi");

    // Must NOT match inside URLs, paths, or inline/fenced code
    expect(parseGoalCommand("lihat https://example.com/goal sekarang").invoked).toBe(false);
    expect(parseGoalCommand("baca file src/goal/index.ts").invoked).toBe(false);
    expect(parseGoalCommand("jelaskan arti `/goal` di sini").invoked).toBe(false);

    // Inline /control-device
    const cd = parseControlDeviceCommand("buka notepad dan tulis halo /control-device");
    expect(cd.invoked).toBe(true);
    expect(cd.instruction).toBe("buka notepad dan tulis halo");
    expect(parseControlDeviceCommand("buka https://site.test/control-device").invoked).toBe(false);

    // Inline /search and /research
    expect(isVaneSearchPrompt("cari berita AI terbaru /search")).toBe(true);
    expect(classifyVaneQuery("cari berita AI terbaru /search --speed").cleanQuery).toBe("cari berita AI terbaru");
    expect(isDeepResearchPrompt("bandingkan arsitektur database /research")).toBe(true);
    expect(stripResearchPrefix("bandingkan arsitektur database /research")).toBe("arsitektur database");
    expect(isVaneSearchPrompt("cek https://example.com/search")).toBe(false);

    // Inline /skill-slug matching anywhere in prompt
    const skills = [
      {
        id: "sk-1",
        slug: "unslop",
        name: "Unslop",
        description: "Remove AI slop",
        content: "# Unslop",
        enabled: true,
        sourceKind: "workspace" as const,
        sourceLabel: "Workspace",
        removable: true,
        filePath: "unslop/SKILL.md",
      },
    ];
    const matched = matchAutoTriggeredSkills("tolong rapikan landing page ini /unslop", skills, 3);
    expect(matched.some((s) => s.slug === "unslop")).toBe(true);
  });
});
