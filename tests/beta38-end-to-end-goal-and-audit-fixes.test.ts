import { afterAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { classifyTurnTaskKind } from "@/lib/chat/turn-outcome/decision";
import { completeToolStep } from "@/lib/chat/complete-tool-step";
import { prepareToolStep } from "@/lib/chat/prepare-tool-step";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { createTurnRunProgress } from "@/lib/chat/turn-progress";
import { handleUpdatePlan } from "@/lib/chat/tools/plan-tools";
import { isSubstantiveReplyWithPlanOnly } from "@/lib/guards/overwrite-guards";
import { classifyToolRiskTier } from "@/lib/permissions/policy";
import { SemanticStuckDetector } from "@/lib/swe-diagnostics/stuck-and-retry";
import { extractFallbackToolCalls } from "@/lib/stream-guard/xml-parser";
import { budgetToolResultOutput } from "@/lib/efficiency/tool-result-budgeter";
import { captureSessionMemoryFromTurn } from "@/lib/session-memory/capture";
import { readSessionMemory } from "@/lib/session-memory/store";
import { handleMcpTool } from "@/lib/chat/tools/mcp-tools";
import {
  cancelGoal,
  createGoalState,
  readGoalState,
  recordGoalRound,
  resumeGoal,
  syncGoalLiveProgress,
} from "@/lib/chat/goal-store";
import { pruneOldLocalSessions } from "@/lib/local-sessions";
import { escapeWindowsCmdArg, escapeWindowsCmdCommand } from "@/lib/mcp/stdio-transport";
import { prepareStepContext } from "@/lib/chat/step-compaction";
import { readSessionRecoverySnapshot } from "@/lib/chat/session-recovery";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-beta38-fixes-"));

afterAll(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows temp cleanup tolerance
  }
});

describe("beta.38 — end-to-end /goal & 12 verified deep-audit fixes", () => {
  it("G1+G2: syncs live /goal progress without double-counting and upgrades legacy default caps on resume", () => {
    const dir = path.join(tmpRoot, "goals-live");
    const convId = "conv-goal-live-1";
    const created = createGoalState({
      conversationId: convId,
      objective: "Ship continuous end-to-end feature",
      options: { maxRounds: null, stepsPerRound: null, roundWallClockMs: null, autoContinue: true },
      baseDataDir: dir,
    });
    const synced1 = syncGoalLiveProgress({
      state: created,
      stepsDelta: 1,
      toolsDelta: 3,
      touchedFiles: ["src/a.ts"],
      verificationStatus: "pending",
      baseDataDir: dir,
    });
    const synced2 = syncGoalLiveProgress({
      state: synced1,
      stepsDelta: 1,
      toolsDelta: 2,
      touchedFiles: ["src/b.ts"],
      verificationStatus: "passed",
      baseDataDir: dir,
    });
    expect(synced2.totalSteps).toBe(2);
    expect(synced2.totalToolCalls).toBe(5);
    expect(readGoalState(convId, dir)?.totalSteps).toBe(2);

    const finalized = recordGoalRound({
      state: synced2,
      record: {
        round: 1,
        startedAt: created.startedAt,
        finishedAt: new Date().toISOString(),
        steps: 2,
        toolCalls: 5,
        verificationStatus: "passed",
        sentinel: "complete",
        decision: "complete",
        reason: "Goal completed and verified.",
        summary: "Done.",
      },
      nextStatus: "completed",
      nextReason: "Goal completed and verified.",
      nextStallCount: 0,
      nextLoopBreakerCount: 0,
      outcomeSignature: "tools:done",
      alreadySyncedSteps: 2,
      alreadySyncedTools: 5,
      baseDataDir: dir,
    });
    expect(finalized.totalSteps).toBe(2);
    expect(finalized.totalToolCalls).toBe(5);

    // Legacy goal with default 12/24/20m caps upgrades to end-to-end nulls on resume (even with empty `{}`)
    const legacyId = "conv-goal-legacy-1";
    createGoalState({
      conversationId: legacyId,
      objective: "Legacy goal",
      options: { maxRounds: 12, stepsPerRound: 24, roundWallClockMs: 20 * 60_000, autoContinue: true },
      baseDataDir: dir,
    });
    const resumedLegacy = resumeGoal(legacyId, {}, dir);
    expect(resumedLegacy?.maxRounds).toBeNull();
    expect(resumedLegacy?.stepsPerRound).toBeNull();
    expect(resumedLegacy?.roundWallClockMs).toBeNull();

    // Concurrent external cancel MUST NOT be overwritten back to active/paused by live sync or round record
    const raceId = "conv-goal-race-1";
    const running = createGoalState({
      conversationId: raceId,
      objective: "Race safety test",
      options: { maxRounds: null, stepsPerRound: null, roundWallClockMs: null, autoContinue: true },
      baseDataDir: dir,
    });
    cancelGoal(raceId, "Cancelled by user.", dir);
    const afterSync = syncGoalLiveProgress({
      state: running,
      stepsDelta: 1,
      toolsDelta: 1,
      baseDataDir: dir,
    });
    expect(afterSync.status).toBe("cancelled");
    const afterRecord = recordGoalRound({
      state: running,
      record: {
        round: 1,
        startedAt: running.startedAt,
        finishedAt: new Date().toISOString(),
        steps: 1,
        toolCalls: 1,
        verificationStatus: "pending",
        sentinel: "none",
        decision: "pause",
        reason: "Stopped by user.",
        summary: "Stopped.",
      },
      nextStatus: "paused",
      nextReason: "Stopped by user.",
      nextStallCount: 0,
      nextLoopBreakerCount: 0,
      outcomeSignature: "tools:stopped",
      alreadySyncedSteps: 1,
      alreadySyncedTools: 1,
      baseDataDir: dir,
    });
    expect(afterRecord.status).toBe("cancelled");
  });

  it("Bug #1: classifies conversational Indonesian & English questions containing 'fix' as question/analysis, never edit", () => {
    expect(
      classifyTurnTaskKind({ message: "oke berarti tinggal yang mana kita fix? dan benahi?" })
    ).toBe("question");
    expect(
      classifyTurnTaskKind({ message: "jadi file mana yang harus kita edit sekarang?" })
    ).toBe("question");
    expect(
      classifyTurnTaskKind({ message: "so which bugs should we fix first?" })
    ).toBe("question");
    // Explicit imperative edit requests MUST still classify as edit
    expect(
      classifyTurnTaskKind({ message: "oke langsung fix semua nya, apakah anda paham?" })
    ).toBe("edit");
    expect(
      classifyTurnTaskKind({ message: "please fix the timeout bug in src/player.js" })
    ).toBe("edit");
    expect(
      classifyTurnTaskKind({ message: "Fix the crash in src/auth.ts. Why did it happen?" })
    ).toBe("edit");
    expect(
      classifyTurnTaskKind({ message: "Update https://api.example.com/items?where=active to add pagination" })
    ).toBe("edit");
  });

  it("Bug #2: preserves progress summary instead of wiping to generic 55c ask_user caption", () => {
    const toolTurn = createToolTurnState("C:\\repo", "codex-cli::gpt-6.3-astra");
    toolTurn.hadFileEdits = true;
    const turnProgress = createTurnRunProgress(null);
    turnProgress.lastStepText = "Updated audio pipeline and verified 14 unit tests.";
    const sent: Array<{ ev: string; data: unknown }> = [];
    const send = (ev: string, data: unknown) => {
      sent.push({ ev, data });
    };
    const chatMessages: import("openai/resources/chat/completions/completions").ChatCompletionMessageParam[] = [];

    // Mixed batch containing ask_user must NOT strip assistant prose in prepareToolStep
    toolTurn.assistantText = "Completed audit & patch; need deploy confirmation.";
    prepareToolStep({
      calls: [
        { id: "c1", name: "read_file", arguments: '{"path":"src/index.js"}' },
        { id: "c2", name: "ask_user", arguments: '{"questions":[{"question":"Deploy now?","options":["Yes","No"]}]}' },
      ],
      stepProgress: {
        stepText: "Completed audit & patch; need deploy confirmation.",
        completionOk: true,
        lastErr: null,
        hadTextDelta: true,
        hadReasoningDelta: false,
        sawToolDelta: true,
        streamedModelId: "codex-cli::gpt-6.3-astra",
        nativeToolIntercepted: false,
        isFinalWrapUpStep: false,
      } as never,
      turnProgress,
      toolTurn,
      send: send as never,
      assistantTextBeforeStep: "",
      chatMessages,
    });
    expect(toolTurn.assistantText).toContain("Completed audit & patch");

    // Even when assistantText is empty, completeToolStep preserves lastStepText + ask_user question
    toolTurn.assistantText = "";
    const res = completeToolStep({
      preserveFinalWithPlanOnly: false,
      calls: [{ id: "c2", name: "ask_user", arguments: "{}" }],
      toolStep: { emittedInteractiveAskUser: true, emittedInteractivePlan: false, blockedCallsInStep: 0 },
      turnProgress,
      toolTurn,
      message: "/goal resume",
      send: send as never,
      turnDirectVisionImages: [],
      chatMessages,
      collectedToolItems: [
        {
          id: "q1",
          kind: "ask_user",
          questions: [{ question: "Push to production?", options: ["Yes", "No"] }],
          status: "pending",
        },
      ],
    });
    expect(res).toBe("break");
    expect(toolTurn.assistantText).toContain("Updated audio pipeline");
    expect(toolTurn.assistantText).toContain("Push to production?");
    expect(toolTurn.assistantText).not.toBe("Please select your preferred options above to continue.");
  });

  it("Bug #3: clarifies full XML read/write access in Codex developer instructions", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "lib/cli-providers/exec-codex.ts"),
      "utf8"
    );
    expect(src).toContain("FULL read/write access");
    expect(src).toContain("NEVER claim the workspace is read-only");
  });

  it("Bug #4: classifies ask_user, load_mcp_tools, and read-only MCP tools as T1 (not T3)", () => {
    expect(classifyToolRiskTier("ask_user")).toBe("T1");
    expect(classifyToolRiskTier("load_mcp_tools")).toBe("T1");
    expect(classifyToolRiskTier("present_plan")).toBe("T1");
    expect(classifyToolRiskTier("propose_connection")).toBe("T1");
    expect(classifyToolRiskTier("mcp__wispbyte__get_console_output")).toBe("T1");
    expect(classifyToolRiskTier("mcp__wispbyte__list_files")).toBe("T1");
    expect(classifyToolRiskTier("mcp__wispbyte__read_file")).toBe("T1");
    expect(classifyToolRiskTier("mcp__wispbyte__wispbyte_help")).toBe("T1");
    expect(classifyToolRiskTier("mcp__supabase_mcp__list_tables")).toBe("T1");
    // Mutating MCP tools & shell commands remain T3/T4
    expect(classifyToolRiskTier("mcp__wispbyte__restart_server")).toBe("T3");
    expect(classifyToolRiskTier("mcp__wispbyte__write_file")).toBe("T3");
    expect(classifyToolRiskTier("run_command", { command: "npm test" })).toBe("T3");
  });

  it("Bug #5: recovers unclosed <parameter=...> tags before subsequent closed parameters in XML parser", () => {
    const malformedXml = [
      "<tool_call><function=edit_file>",
      "<parameter=path>src/player.js</parameter>",
      "<parameter=target>const oldVal = 1;",
      "<parameter=replacement>const oldVal = 2;</parameter>",
      "<parameter=replace_all>false</parameter>",
      "</function></tool_call>",
    ].join("\n");
    const calls = extractFallbackToolCalls(malformedXml);
    expect(calls).toHaveLength(1);
    const parsed = JSON.parse(calls[0].arguments) as Record<string, unknown>;
    expect(parsed.path).toBe("src/player.js");
    expect(parsed.target).toBe("const oldVal = 1;");
    expect(parsed.replacement).toBe("const oldVal = 2;");
    expect(parsed.replace_all).toBe(false);

    // Properly closed XML containing inline `<parameter=...>` code literal must NOT corrupt path/content
    const balancedWithLiteral = [
      "<tool_call><function=write_file>",
      "<parameter=path>lib/cli-providers/exec-codex.ts</parameter>",
      "<parameter=content>const guide = 'Start with <parameter=path>foo.ts inside XML';</parameter>",
      "</function></tool_call>",
    ].join("\n");
    const balancedCalls = extractFallbackToolCalls(balancedWithLiteral);
    expect(balancedCalls).toHaveLength(1);
    const bArgs = JSON.parse(balancedCalls[0].arguments) as Record<string, unknown>;
    expect(bArgs.path).toBe("lib/cli-providers/exec-codex.ts");
    expect(bArgs.content).toBe("const guide = 'Start with <parameter=path>foo.ts inside XML';");

    // Unclosed earlier parameter + explicit empty deletion `<parameter=replacement></parameter>` preserves empty string
    const deletionMalformed = [
      "<tool_call><function=edit_file>",
      "<parameter=path>src/a.ts</parameter>",
      "<parameter=target>removeMe();",
      "<parameter=replacement></parameter>",
      "</function></tool_call>",
    ].join("\n");
    const delCalls = extractFallbackToolCalls(deletionMalformed);
    expect(delCalls).toHaveLength(1);
    const dArgs = JSON.parse(delCalls[0].arguments) as Record<string, unknown>;
    expect(dArgs.path).toBe("src/a.ts");
    expect(dArgs.target).toBe("removeMe();");
    expect(dArgs.replacement).toBe("");
  });

  it("Bug #6: rejects empty/malformed update_plan and refuses preserveFinalWithPlanOnly early exit", () => {
    const chatMessages: Array<{ role: string; content: string; tool_call_id?: string }> = [];
    const toolTurn = createToolTurnState("C:\\repo", "antigravity::gemini-helium-high");
    handleUpdatePlan({
      args: { command: "Get-Content src/player.js" },
      isPlanMode: false,
      syncPlanToClient: vi.fn(),
      chatMessages: chatMessages as never,
      call: { id: "up1", name: "update_plan", arguments: '{"command":"Get-Content src/player.js"}' },
      toolTurn,
    } as never);
    const reply = JSON.parse(chatMessages[0].content) as { ok: boolean; count: number; error?: string };
    expect(reply.ok).toBe(false);
    expect(reply.count).toBe(0);
    expect(reply.error).toContain("non-empty `steps`");

    expect(
      isSubstantiveReplyWithPlanOnly(
        [{ name: "update_plan", arguments: '{"command":"Get-Content src/player.js"}' }],
        "A long lead-in sentence that is definitely over eighty characters long so it used to prematurely exit."
      )
    ).toBe(false);
    expect(
      isSubstantiveReplyWithPlanOnly(
        [{ name: "update_plan", arguments: '{"steps":[{"title":"Done","status":"done"}]}' }],
        "A long final audit summary that is definitely over eighty characters long and legitimately finished."
      )
    ).toBe(true);
  });

  it("Bug #7: does not flag 2-cycle GUI control_app <-> capture_screenshot loop as stuck oscillation", () => {
    const detector = new SemanticStuckDetector();
    detector.recordAction("control_app", "click_btn");
    detector.recordAction("capture_screenshot", "screen");
    detector.recordAction("control_app", "click_btn");
    detector.recordAction("capture_screenshot", "screen");
    expect(detector.checkOscillationOrReadLoop().stuck).toBe(false);

    // 3rd identical cycle DOES trigger safety pivot
    detector.recordAction("control_app", "click_btn");
    detector.recordAction("capture_screenshot", "screen");
    expect(detector.checkOscillationOrReadLoop().stuck).toBe(true);
  });

  it("Bug #8: prunes flat tool-result spill logs and orphaned session artifacts without deleting active .session.md or .recovery.json", () => {
    const spillDir = path.join(tmpRoot, "flat-spill");
    fs.mkdirSync(spillDir, { recursive: true });
    for (let i = 0; i < 65; i++) {
      const f = path.join(spillDir, `old-${i}.log`);
      fs.writeFileSync(f, "log", "utf8");
      const ts = new Date(Date.now() - (65 - i) * 1000);
      fs.utimesSync(f, ts, ts);
    }
    const big = "x".repeat(20_000);
    const out = budgetToolResultOutput("run_command", big, { spillDir });
    expect(out.truncated).toBe(true);
    const remaining = fs.readdirSync(spillDir).filter((f) => f.endsWith(".log"));
    expect(remaining.length).toBeLessThanOrEqual(60);

    // Local sessions pruning preserves active `<id>.session.md`, `<id>.recovery.json`, fresh `<id>/`,
    // and non-session dirs while removing stale (>24h) orphaned session artifacts.
    const sessBase = path.join(tmpRoot, "sess-prune-base");
    const sessDir = path.join(sessBase, "sessions");
    fs.mkdirSync(sessDir, { recursive: true });
    const activeId = "830c22cd-48a8-4453-8a33-bb64edd1a004";
    const staleOrphanId = "11111111-2222-3333-4444-555555555555";
    const freshOrphanId = "99999999-8888-7777-6666-555555555555";
    fs.writeFileSync(path.join(sessDir, `${activeId}.json`), "{}", "utf8");
    fs.writeFileSync(path.join(sessDir, `${activeId}.session.md`), "# active", "utf8");
    fs.writeFileSync(path.join(sessDir, `${activeId}.recovery.json`), "{}", "utf8");
    fs.mkdirSync(path.join(sessDir, activeId), { recursive: true });
    // Fresh orphan dir (created just now before json exists) must be kept
    fs.mkdirSync(path.join(sessDir, freshOrphanId), { recursive: true });
    // Stale (>24h) orphan files & dir must be removed
    const oldDate = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const staleMd = path.join(sessDir, `${staleOrphanId}.session.md`);
    const staleDir = path.join(sessDir, staleOrphanId);
    fs.writeFileSync(staleMd, "# stale", "utf8");
    fs.mkdirSync(staleDir, { recursive: true });
    fs.utimesSync(staleMd, oldDate, oldDate);
    fs.utimesSync(staleDir, oldDate, oldDate);

    pruneOldLocalSessions(sessBase);
    expect(fs.existsSync(path.join(sessDir, `${activeId}.session.md`))).toBe(true);
    expect(fs.existsSync(path.join(sessDir, `${activeId}.recovery.json`))).toBe(true);
    expect(fs.existsSync(path.join(sessDir, activeId))).toBe(true);
    expect(fs.existsSync(path.join(sessDir, freshOrphanId))).toBe(true);
    expect(fs.existsSync(staleMd)).toBe(false);
    expect(fs.existsSync(staleDir)).toBe(false);
  });

  it("Bug #9: extracts core verification command from PowerShell try/catch wrappers in memory.md", () => {
    const dir = path.join(tmpRoot, "mem-capture");
    const scope = { ownerId: "u1", workspaceId: "ws-ps", conversationId: "conv-ps", lineageId: "root" };
    captureSessionMemoryFromTurn({
      scope,
      turnId: "t-ps-1",
      rawUserMessage: "run tests",
      autoMemoryEnabled: true,
      outcomeStatus: "success",
      verificationEvidence: {
        status: "passed",
        command: "Set-Location 'C:\\repo'; try { npm test } catch { throw $_ }; if ($LASTEXITCODE -ne 0) { exit 1 }",
        exitCode: 0,
        ranAt: new Date().toISOString(),
        kind: "test",
        reason: null,
        zeroTestsDetected: false,
        allTestsSkipped: false,
        stale: false,
        modifiedDuringRun: false,
      },
      baseDataDir: dir,
    });
    const snap = readSessionMemory(scope, dir);
    const fact = snap.snapshot?.entries[0]?.value ?? "";
    expect(fact).toBe("npm test passed (exit 0)");
    expect(fact).not.toContain("try {");

    // Multiline `} catch {` PowerShell wrapper must also strip cleanly
    const scope2 = { ownerId: "u1", workspaceId: "ws-ps2", conversationId: "conv-ps2", lineageId: "root" };
    captureSessionMemoryFromTurn({
      scope: scope2,
      turnId: "t-ps-2",
      rawUserMessage: "run unit tests",
      autoMemoryEnabled: true,
      outcomeStatus: "success",
      verificationEvidence: {
        status: "passed",
        command: "try {\n  npm run test:unit\n} catch {\n  Write-Error $_\n  exit 1\n}",
        exitCode: 0,
        ranAt: new Date().toISOString(),
        kind: "test",
        reason: null,
        zeroTestsDetected: false,
        allTestsSkipped: false,
        stale: false,
        modifiedDuringRun: false,
      },
      baseDataDir: dir,
    });
    const fact2 = readSessionMemory(scope2, dir).snapshot?.entries[0]?.value ?? "";
    expect(fact2).toBe("npm run test:unit passed (exit 0)");
  });

  it("Bug #10: attaches sibling list_* discovery hint when MCP required parameter is missing", async () => {
    const chatMessages: Array<{ role: string; content: string }> = [];
    const server = { id: "wispbyte", name: "Wispbyte", transport: "http" as const, enabled: true };
    const bindingMap = new Map([
      [
        "mcp__wispbyte__list_servers",
        {
          functionName: "mcp__wispbyte__list_servers",
          server,
          tool: { name: "list_servers", description: "List servers", inputSchema: { type: "object", properties: {} } },
        },
      ],
      [
        "mcp__wispbyte__get_console_output",
        {
          functionName: "mcp__wispbyte__get_console_output",
          server,
          tool: {
            name: "get_console_output",
            description: "Get console output",
            inputSchema: { type: "object", properties: { server: { type: "string" } }, required: ["server"] },
          },
        },
      ],
    ]);
    await handleMcpTool({
      args: {},
      call: { id: "m1", name: "mcp__wispbyte__get_console_output", arguments: "{}" },
      chatMessages: chatMessages as never,
      mcpBindingMap: bindingMap as never,
      preExecutedMcp: new Map(),
      send: vi.fn() as never,
    });
    const payload = JSON.parse(chatMessages[0].content) as { ok: boolean; hint?: string };
    expect(payload.ok).toBe(false);
    expect(payload.hint).toContain("mcp__wispbyte__list_servers");
  });

  it("Bug #11: persists compactionBoundary to recovery.json during Tier-2 auto-compaction", async () => {
    const dir = path.join(tmpRoot, "auto-compact-recovery");
    const convId = "conv-auto-compact-1";
    const bigBlock = "Detailed code investigation output. ".repeat(1200);
    const chatMessages: import("openai/resources/chat/completions/completions").ChatCompletionMessageParam[] = [
      { role: "system", content: "You are Bitter AI." },
      { role: "user", content: "Investigate module A." },
      { role: "assistant", content: bigBlock },
      { role: "user", content: "Investigate module B." },
      { role: "assistant", content: bigBlock },
      { role: "user", content: "Investigate module C." },
      { role: "assistant", content: bigBlock },
      { role: "user", content: "Investigate module D." },
      { role: "assistant", content: bigBlock },
      { role: "user", content: "Now apply fix." },
    ];
    const historyRows = [
      { id: "m6", role: "user", content: "Now apply fix.", tool_calls: null },
      { id: "m5", role: "assistant", content: "Done C", tool_calls: null },
      { id: "m4", role: "user", content: "Investigate module C.", tool_calls: null },
      { id: "m3", role: "assistant", content: "Done B", tool_calls: null },
      { id: "m2", role: "user", content: "Investigate module B.", tool_calls: null },
      { id: "m1", role: "user", content: "Investigate module A.", tool_calls: null },
    ];
    const turnProgress = createTurnRunProgress(null);
    const traceRecorder = new TurnTraceRecorder({
      turnId: "t-auto-compact-1",
      conversationId: convId,
      workspaceScope: "ws-auto-compact",
      userPrompt: "Now apply fix.",
      modelPrimary: "mock",
      turnMode: "general",
    });
    await prepareStepContext({
      computeStepBudgetChars: () => 44000,
      step: 10,
      send: vi.fn() as never,
      chatMessages,
      turnProgress,
      fastSemanticSummarizer: undefined,
      fileReadDedupCache: { invalidateAll: vi.fn() } as never,
      modelChain: ["mock"],
      traceRecorder,
      activeConversationId: convId,
      historyRows: historyRows as never,
      recoveryDataDir: dir,
    });
    const { snapshot } = readSessionRecoverySnapshot(convId, dir);
    expect(snapshot.compactionBoundary).not.toBeNull();
    expect(snapshot.compactionBoundary?.summaryBlock?.length ?? 0).toBeGreaterThan(20);
    expect(snapshot.compactionBoundary?.coveredCount).toBe(2);

    // Must NOT persist an empty boundary when history has <= 4 messages (0 compactedMessageIds)
    const convShort = "conv-auto-compact-short";
    await prepareStepContext({
      computeStepBudgetChars: () => 44000,
      step: 10,
      send: vi.fn() as never,
      chatMessages: [
        { role: "system", content: "You are Bitter AI." },
        { role: "user", content: "Investigate." },
        { role: "assistant", content: bigBlock },
        { role: "user", content: "Continue." },
        { role: "assistant", content: bigBlock },
        { role: "user", content: "Finish." },
      ],
      turnProgress: createTurnRunProgress(null),
      fastSemanticSummarizer: undefined,
      fileReadDedupCache: { invalidateAll: vi.fn() } as never,
      modelChain: ["mock"],
      traceRecorder,
      activeConversationId: convShort,
      historyRows: [
        { id: "s2", role: "assistant", content: "Ok", tool_calls: null },
        { id: "s1", role: "user", content: "Investigate.", tool_calls: null },
      ] as never,
      recoveryDataDir: dir,
    });
    expect(readSessionRecoverySnapshot(convShort, dir).snapshot.compactionBoundary).toBeNull();
  });

  it("Bug #12: avoids DEP0190 and uses cross-spawn cmd.exe escaping for commands with spaces and double-escaped args", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "lib/mcp/stdio-transport.ts"),
      "utf8"
    );
    expect(src).not.toContain("shell: true");
    expect(escapeWindowsCmdCommand("C:\\Program Files\\nodejs\\npx.cmd")).toBe(
      "C:\\Program^ Files\\nodejs\\npx.cmd"
    );
    expect(escapeWindowsCmdCommand("npx")).toBe("npx");
    expect(escapeWindowsCmdArg('foo"&calc&"')).toContain("^^^&");
    expect(escapeWindowsCmdArg("%SECRET%")).toContain("^^^%");
    expect(() => escapeWindowsCmdCommand("bad\ncmd")).toThrow(/Unsafe control character/);
    expect(() => escapeWindowsCmdArg("bad\ncmd")).toThrow(/Unsafe control character/);
  });
});
