import { describe, expect, it } from "vitest";
import { executeStepTools } from "@/lib/chat/execute-step-tools";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { createTurnRunProgress, createTurnStepProgress } from "@/lib/chat/turn-progress";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import { ToolLoopBreaker } from "@/lib/bitter-guards";
import { SemanticStuckDetector, VerifyRetryBudgetTracker } from "@/lib/swe-diagnostics";
import { FileReadDedupCache, SerialToolBatchTracker } from "@/lib/efficiency-engine";
import { buildUnifiedInstructionStateFromMessages } from "@/lib/instructions/state";
import type OpenAI from "openai";

function makeContext(opts: {
  allowedTools: string[];
  instructionState?: ReturnType<typeof buildUnifiedInstructionStateFromMessages>;
}) {
  const emitted: Array<{ event: string; data: Record<string, unknown> }> = [];
  const chatMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: "sys" },
  ];
  const traceRecorder = new TurnTraceRecorder({
    turnId: "t-f13",
    conversationId: "conv-f13",
    workspaceScope: "ws-f13",
    turnMode: "coding",
    userPrompt: "test",
    modelPrimary: "test-model",
  });
  const ctx = {
    request: new AbortController().signal ? { signal: new AbortController().signal } as Request : ({} as Request),
    send: ((event: string, data: Record<string, unknown>) => {
      emitted.push({ event, data });
    }) as Parameters<typeof executeStepTools>[0]["send"],
    chatMessages,
    turnProgress: createTurnRunProgress(null),
    toolStep: createTurnStepProgress(false),
    toolTurn: createToolTurnState("test-model", process.cwd()),
    traceRecorder,
    allowedAgentToolNames: new Set(opts.allowedTools),
    agentPrefs: { localOnlyPrivacyMode: false, autoMemoryEnabled: false } as Parameters<typeof executeStepTools>[0]["agentPrefs"],
    canUseLocalFs: false,
    loopBreaker: new ToolLoopBreaker(),
    instructionState: opts.instructionState,
    mcpBindingMap: new Map(),
    ACTION_GUARD_TOOLS: new Set(["write_file", "edit_file"]),
    stuckDetector: new SemanticStuckDetector(),
    verifyRetryTracker: new VerifyRetryBudgetTracker(2, 6),
    serialBatchTracker: new SerialToolBatchTracker(),
    fileReadDedupCache: new FileReadDedupCache(),
    pendingSystemNudges: [],
    fileMap: new Map([["src/a.js", "export const a = 1;\n"]]),
    toolsUsed: [] as string[],
    collectedToolItems: [],
    cleanPreviewCounts: new Map(),
    writeFileCountByPath: new Map(),
    preExecutedListFiles: new Map(),
    preExecutedReadFiles: new Map(),
    preExecutedSearchCode: new Map(),
  };
  return { ctx, emitted, traceRecorder, chatMessages };
}

describe("SLC-F13: structured tool_call SSE telemetry for blocked, malformed, failed, and ok tool calls", () => {
  it("emits id, status='blocked', blocked=true, policyEventId, and error when instruction policy blocks a call", async () => {
    const state = buildUnifiedInstructionStateFromMessages(
      [{ role: "user", content: "Jangan edit src/locked.js." }],
      { ownerKey: "o", workspaceKey: "w", conversationId: "c", branchId: "m" }
    );
    const { ctx, emitted, traceRecorder } = makeContext({
      allowedTools: ["edit_file", "write_file"],
      instructionState: state,
    });
    await executeStepTools({
      ...(ctx as unknown as Parameters<typeof executeStepTools>[0]),
      calls: [
        {
          id: "call_blocked_1",
          name: "edit_file",
          arguments: JSON.stringify({ path: "src/locked.js", target: "a", replacement: "b" }),
        },
      ],
    });
    const evt = emitted.find((e) => e.event === "tool_call" && e.data.id === "call_blocked_1")?.data;
    expect(evt).toBeTruthy();
    expect(evt?.status).toBe("blocked");
    expect(evt?.blocked).toBe(true);
    expect(evt?.policyEventId).toContain("src/locked.js");
    expect(String(evt?.error || "")).toMatch(/Blocked edit/i);
    const trace = traceRecorder.finalize({ outcome: "partial", assistantChars: 10, modelUsed: "test-model" });
    expect(trace.tools.some((t) => t.name === "edit_file" && t.ok === false)).toBe(true);
  });

  it("emits id, status='error', blocked=false, and error on malformed/truncated JSON arguments", async () => {
    const { ctx, emitted, traceRecorder } = makeContext({ allowedTools: ["write_file"] });
    await executeStepTools({
      ...(ctx as unknown as Parameters<typeof executeStepTools>[0]),
      calls: [{ id: "call_bad_json", name: "write_file", arguments: '{"path":"src/a.js","content":"trun' }],
    });
    const evt = emitted.find((e) => e.event === "tool_call" && e.data.id === "call_bad_json")?.data;
    expect(evt).toBeTruthy();
    expect(evt?.status).toBe("error");
    expect(evt?.blocked).toBe(false);
    expect(String(evt?.error || "")).toMatch(/Malformed|truncated/i);
    const trace = traceRecorder.finalize({ outcome: "partial", assistantChars: 10, modelUsed: "test-model" });
    expect(trace.tools.some((t) => t.name === "write_file" && t.ok === false)).toBe(true);
  });

  it("emits id, status='blocked', blocked=true when tool is not authorized in this turn", async () => {
    const { ctx, emitted } = makeContext({ allowedTools: ["read_file"] });
    await executeStepTools({
      ...(ctx as unknown as Parameters<typeof executeStepTools>[0]),
      calls: [{ id: "call_unauth", name: "run_command", arguments: '{"command":"echo hi"}' }],
    });
    const evt = emitted.find((e) => e.event === "tool_call" && e.data.id === "call_unauth")?.data;
    expect(evt).toBeTruthy();
    expect(evt?.status).toBe("blocked");
    expect(evt?.blocked).toBe(true);
    expect(String(evt?.error || "")).toMatch(/not authorized/i);
  });

  it("emits exactly one structured tool_call event with id and status='ok' on successful tool call", async () => {
    const { ctx, emitted } = makeContext({ allowedTools: ["list_files"] });
    await executeStepTools({
      ...(ctx as unknown as Parameters<typeof executeStepTools>[0]),
      calls: [{ id: "call_ok_1", name: "list_files", arguments: "{}" }],
    });
    const toolEvents = emitted.filter((e) => e.event === "tool_call");
    expect(toolEvents).toHaveLength(1);
    const terminal = toolEvents[0]?.data;
    expect(terminal?.id).toBe("call_ok_1");
    expect(terminal?.name).toBe("list_files");
    expect(terminal?.status).toBe("ok");
    expect(terminal?.blocked).toBe(false);
    expect(terminal?.count).toBe(1);
  });

  it("records failed edit_file as status='error' with a single tool_call SSE event", async () => {
    const { ctx, emitted, traceRecorder } = makeContext({ allowedTools: ["edit_file"] });
    await executeStepTools({
      ...(ctx as unknown as Parameters<typeof executeStepTools>[0]),
      calls: [
        {
          id: "call_edit_fail_1",
          name: "edit_file",
          arguments: JSON.stringify({ path: "src/a.js", target: "DOES_NOT_EXIST", replacement: "x" }),
        },
      ],
    });
    const toolEvents = emitted.filter((e) => e.event === "tool_call");
    expect(toolEvents).toHaveLength(1);
    const terminal = toolEvents[0]?.data;
    expect(terminal?.id).toBe("call_edit_fail_1");
    expect(terminal?.status).toBe("error");
    expect(terminal?.blocked).toBe(false);
    expect(String(terminal?.error || "")).toBeTruthy();
    const trace = traceRecorder.finalize({ outcome: "partial", assistantChars: 10, modelUsed: "test-model" });
    expect(trace.tools.some((t) => t.name === "edit_file" && t.ok === false)).toBe(true);
  });
});
