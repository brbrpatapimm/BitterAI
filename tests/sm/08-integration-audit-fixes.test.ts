import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { persistFinalReply } from "@/lib/chat/persist-final-turn";
import { createChatSseEmitter } from "@/lib/chat/sse-emitter";
import { learnFromChatTurn } from "@/lib/chat/turn-learning";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import { closeMemoryIndexDb } from "@/lib/memory-index";
import { listManagedDocs } from "@/lib/session-docs";
import { projectSessionMemoryForTurn } from "@/lib/session-memory/projector";
import {
  invalidateSessionMemoryByTurnIds,
  readSessionMemory,
} from "@/lib/session-memory/store";
import { getSessionMemoryDbPath } from "@/lib/session-memory/store-schema";

function makeFakeAuth(userId: string) {
  const row = {
    id: "asst-msg-1",
    conversation_id: "conv-sm09",
    role: "assistant",
    content: "Understood, I will use micro-integers.",
    tool_calls: null,
    model_used: "mock::model",
    created_at: new Date().toISOString(),
  };
  const chain: Record<string, unknown> = {};
  chain.insert = () => chain;
  chain.update = () => chain;
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.single = async () => ({ data: row, error: null });
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null });
  return {
    userId,
    db: { from: () => chain },
  };
}

describe("SM09: audit findings SM-F01, SM-F02, SM-F03 integration", () => {
  let tmpRoot = "";
  let dataDir = "";

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sm09-"));
    dataDir = path.join(tmpRoot, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    process.env.BITTER_DATA_DIR = dataDir;
    process.env.BITTER_SESSION_MEMORY = "1";
  });

  afterEach(() => {
    closeMemoryIndexDb();
    delete process.env.BITTER_DATA_DIR;
    delete process.env.BITTER_SESSION_MEMORY;
    vi.restoreAllMocks();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("SM-F01/F02/F03: persists under raw workspaceId, emits session_memory_updated before done, and records sourceMessageId for undo", async () => {
    const ownerId = "owner-sm09";
    const rawWorkspaceId = "ws-supabase-123";
    const mismatchedCanonicalScope = "ws:my-local-app-abcdef1234567890";
    const conversationId = "conv-sm09";
    const userMsgUuid = "11111111-2222-4333-8444-555555555555";
    const traceTurnId = "trace-uuid-999";

    const emitted: Array<{ event: string; data: unknown }> = [];
    const controller = new ReadableStream<Uint8Array>({
      start(ctrl) {
        const sse = createChatSseEmitter(ctrl, new AbortController().signal);
        (globalThis as unknown as { __sm09Sse?: typeof sse }).__sm09Sse = sse;
      },
    });
    const rawSse = (globalThis as unknown as { __sm09Sse: ReturnType<typeof createChatSseEmitter> }).__sm09Sse;
    const send = ((event: Parameters<typeof rawSse>[0], data: unknown) => {
      emitted.push({ event, data });
      rawSse(event, data);
    }) as typeof rawSse;
    void controller;

    const traceRecorder = new TurnTraceRecorder({
      turnId: traceTurnId,
      conversationId,
      workspaceScope: mismatchedCanonicalScope,
      turnMode: "coding",
      userPrompt: "Ingat untuk sesi ini: gunakan integer mikro untuk total invoice.",
      modelPrimary: "mock::model",
    });

    const toolTurn = {
      modelUsed: "mock::model",
      currentLocalCwd: path.join(tmpRoot, "my-local-app"),
      assistantText: "Baik, gunakan integer mikro.",
      hadFileEdits: false,
      hadPreEditVerificationFailure: false,
      turnEmittedInteractivePlan: true,
      unrecoveredLoopBreaker: false,
      unrecoveredTestStuckDetector: false,
      unrecoveredStuckDetector: false,
      verification: { status: "not_run" },
      verificationEvidence: null,
      editedFiles: [],
      editedFileSnapshots: new Map(),
      testRuns: [],
      failedCommands: [],
      commandOutputs: [],
      modifiedFiles: [],
    } as never;

    const turnProgress = {
      pendingUserInsert: null,
      savedMsg: null,
      fallbackFrom: null,
      exitedByLoopBreaker: false,
      exitedByLimit: false,
    } as never;

    const auth = makeFakeAuth(ownerId) as never;
    const userMessage = "Ingat untuk sesi ini: gunakan integer mikro untuk total invoice.";
    const agentPrefs = {
      autoMemoryEnabled: true,
      autoSubagentsEnabled: false,
      localOnlyPrivacyMode: true,
    } as never;

    const { finalContentText, turnOutcome } = await persistFinalReply({
      message: userMessage,
      isPlanMode: false,
      turnMode: "coding",
      traceRecorder,
      toolTurn,
      agentPrefs,
      send,
      collectedToolItems: [],
      turnProgress,
      auth,
      activeConversationId: conversationId,
      activeWorkspaceId: rawWorkspaceId,
      canUseLocalFs: false,
      turnCheckpointId: "cp-1",
      fromQueue: false,
      queueItemId: undefined,
      getPersistedUserMessageId: () => userMsgUuid,
    } as never);

    learnFromChatTurn({
      turnProgress,
      toolTurn,
      traceRecorder,
      finalContentText,
      turnOutcome,
      agentPrefs,
      message: userMessage,
      historyRows: [],
      isLocalMode: true,
      localCwd: path.join(tmpRoot, "my-local-app"),
      auth,
      activeWorkspaceId: rawWorkspaceId,
      sourceMessageId: userMsgUuid,
    } as never);

    // SM-F01: UI /api/docs and recall projector read raw workspaceId, NOT canonical ws:slug-hash.
    const docs = listManagedDocs({
      conversationId,
      baseDataDir: dataDir,
      sessionMemoryScope: { ownerId, workspaceId: rawWorkspaceId, conversationId, lineageId: "root" },
    });
    expect(docs.sessionMemory?.activeCount).toBe(1);
    expect(docs.sessionMemory?.entries[0]?.value).toContain("integer mikro");

    const wrongScope = readSessionMemory(
      { ownerId, workspaceId: mismatchedCanonicalScope, conversationId, lineageId: "root" },
      dataDir
    );
    expect(wrongScope.snapshot?.exists).toBe(false);

    const projected = projectSessionMemoryForTurn({
      scope: { ownerId, workspaceId: rawWorkspaceId, conversationId, lineageId: "root" },
      turnId: "next-turn",
      baseDataDir: dataDir,
    });
    expect(projected.block).toContain("integer mikro");

    // SM-F02: session_memory_updated emitted BEFORE done with metadata only (no raw text).
    const smIdx = emitted.findIndex((e) => e.event === "session_memory_updated");
    const doneIdx = emitted.findIndex((e) => e.event === "done");
    expect(smIdx).toBeGreaterThanOrEqual(0);
    expect(smIdx).toBeLessThan(doneIdx);
    const smPayload = emitted[smIdx]?.data as Record<string, unknown>;
    expect(smPayload.conversationId).toBe(conversationId);
    expect(smPayload.changedCount).toBe(1);
    expect(JSON.stringify(smPayload)).not.toContain("integer mikro");

    // SM-F03: undo_to_point invalidates live-captured entry using persisted user message UUID.
    expect(docs.sessionMemory?.entries[0]?.sourceMessageId).toBe(userMsgUuid);
    const undone = invalidateSessionMemoryByTurnIds({
      scope: { ownerId, workspaceId: rawWorkspaceId, conversationId, lineageId: "root" },
      removedTurnIds: [userMsgUuid],
      removedMessageIds: [userMsgUuid],
      baseDataDir: dataDir,
    });
    expect(undone.changedCount).toBe(1);
    const afterUndo = readSessionMemory(
      { ownerId, workspaceId: rawWorkspaceId, conversationId, lineageId: "root" },
      dataDir
    );
    expect(afterUndo.snapshot?.activeCount).toBe(0);
  });

  it("emits no session_memory_updated and creates no DB when BITTER_SESSION_MEMORY is OFF", async () => {
    delete process.env.BITTER_SESSION_MEMORY;
    const emitted: Array<{ event: string; data: unknown }> = [];
    const send = ((event: string, data: unknown) => {
      emitted.push({ event, data });
    }) as ReturnType<typeof createChatSseEmitter>;

    await persistFinalReply({
      message: "Ingat untuk sesi ini: jangan tulis db.",
      isPlanMode: false,
      turnMode: "coding",
      toolTurn: {
        modelUsed: "mock::model",
        currentLocalCwd: tmpRoot,
        assistantText: "OK",
        hadFileEdits: false,
        hadPreEditVerificationFailure: false,
        turnEmittedInteractivePlan: true,
        unrecoveredLoopBreaker: false,
        unrecoveredTestStuckDetector: false,
        unrecoveredStuckDetector: false,
        verification: { status: "not_run" },
        verificationEvidence: null,
        editedFiles: [],
        editedFileSnapshots: new Map(),
        testRuns: [],
        failedCommands: [],
        commandOutputs: [],
        modifiedFiles: [],
      },
      agentPrefs: { autoMemoryEnabled: true, localOnlyPrivacyMode: true },
      send,
      collectedToolItems: [],
      turnProgress: {
        pendingUserInsert: null,
        savedMsg: null,
        fallbackFrom: null,
        exitedByLoopBreaker: false,
        exitedByLimit: false,
      },
      auth: makeFakeAuth("owner-off"),
      activeConversationId: "conv-off",
      activeWorkspaceId: "ws-off",
      canUseLocalFs: false,
      turnCheckpointId: "cp-off",
      fromQueue: false,
      getPersistedUserMessageId: () => "msg-off",
    } as never);

    expect(emitted.some((e) => e.event === "session_memory_updated")).toBe(false);
    expect(fs.existsSync(getSessionMemoryDbPath(dataDir))).toBe(false);
  });

  it("SM-F02 client: chat-stream-tools dispatches metadata-only bitter:session_memory_updated event", async () => {
    const { createToolEvents } = await import("@/components/app/shell/chat-stream-tools");
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const origWindow = (globalThis as unknown as { window?: unknown }).window;
    const origCustomEvent = (globalThis as unknown as { CustomEvent?: unknown }).CustomEvent;
    class FakeCustomEvent {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    }
    (globalThis as unknown as { CustomEvent: unknown }).CustomEvent = FakeCustomEvent;
    (globalThis as unknown as { window: unknown }).window = {
      dispatchEvent: (ev: { type: string; detail: unknown }) => {
        dispatched.push({ type: ev.type, detail: ev.detail });
        return true;
      },
    };
    try {
      const handlers = createToolEvents(
        {
          presentation: {},
          stream: { updateConvStream: () => {} },
          workspace: { loadWorkspaceFiles: async () => {} },
          desktop: { setLocalCwd: () => {} },
          terminal: { setTerminalEntries: () => {} },
        } as never,
        { targetWorkspaceId: "ws-1", isViewingThisStream: () => true, streamKey: "k" } as never
      );
      handlers.session_memory_updated({
        conversationId: "conv-a",
        revision: 3,
        generation: 1,
        changedCount: 2,
        secretLeak: "should-be-dropped",
      });
      expect(dispatched).toEqual([
        {
          type: "bitter:session_memory_updated",
          detail: { conversationId: "conv-a", revision: 3, generation: 1, changedCount: 2 },
        },
      ]);
    } finally {
      (globalThis as unknown as { window: unknown }).window = origWindow;
      (globalThis as unknown as { CustomEvent: unknown }).CustomEvent = origCustomEvent;
    }
  });
});
