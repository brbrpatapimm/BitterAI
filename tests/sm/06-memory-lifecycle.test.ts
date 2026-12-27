import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compactOnRequest } from "@/lib/chat/manual-compaction";
import { prepareChatHistory } from "@/lib/chat/turn-history";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { createTurnRunProgress } from "@/lib/chat/turn-progress";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import { readSessionRecoverySnapshot } from "@/lib/chat/session-recovery";
import { captureSessionMemoryFromTurn } from "@/lib/session-memory/capture";
import { projectSessionMemoryForTurn } from "@/lib/session-memory/projector";
import {
  applySessionMemoryOps,
  clearSessionMemory,
  invalidateSessionMemoryByTurnIds,
  invalidateSessionMemoryEvidence,
  purgeSessionMemoryScope,
  readSessionMemory,
  retryPendingSessionMemoryCleanups,
} from "@/lib/session-memory/store";
import { getSessionMemoryDbPath } from "@/lib/session-memory/store-schema";
import { getManagedSessionDocPath } from "@/lib/session-docs";

describe("SM06: compaction, restart, fork, undo, clear, and delete lifecycle (T30-T36)", () => {
  let tmpRoot = "";
  let dataDir = "";
  const scopeA = { ownerId: "owner-sm06", workspaceId: "ws-sm06", conversationId: "conv-a" };
  const scopeB = { ownerId: "owner-sm06", workspaceId: "ws-sm06", conversationId: "conv-b" };
  const scopeFork = { ownerId: "owner-sm06", workspaceId: "ws-sm06", conversationId: "conv-fork" };

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sm06-"));
    dataDir = path.join(tmpRoot, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    process.env.BITTER_DATA_DIR = dataDir;
    process.env.BITTER_SESSION_MEMORY = "1";
  });

  afterEach(() => {
    delete process.env.BITTER_DATA_DIR;
    delete process.env.BITTER_SESSION_MEMORY;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("T30 & T31: keeps latest memory revision across two real compactions without sentinel rebound", async () => {
    captureSessionMemoryFromTurn({
      scope: scopeA,
      rawUserMessage: "Untuk sesi ini ingat keputusan memakai roundRow.",
      turnId: "T1",
      autoMemoryEnabled: true,
      baseDataDir: dataDir,
    });

    const historyRows = [
      { id: "m1", role: "user" as const, content: "OLD_SENTINEL_1 " + "a".repeat(800), tool_calls: null, created_at: "2026-01-01T00:00:01Z" },
      { id: "m2", role: "assistant" as const, content: "Reply 1 " + "b".repeat(800), tool_calls: null, created_at: "2026-01-01T00:00:02Z" },
      { id: "m3", role: "user" as const, content: "OLD_SENTINEL_2 " + "c".repeat(800), tool_calls: null, created_at: "2026-01-01T00:00:03Z" },
      { id: "m4", role: "assistant" as const, content: "Reply 2 " + "d".repeat(800), tool_calls: null, created_at: "2026-01-01T00:00:04Z" },
      { id: "m5", role: "user" as const, content: "Recent question", tool_calls: null, created_at: "2026-01-01T00:00:05Z" },
      { id: "m6", role: "assistant" as const, content: "Recent answer", tool_calls: null, created_at: "2026-01-01T00:00:06Z" },
    ];
    const runCompact = async (rows: typeof historyRows) => {
      const chatMessages = [
        { role: "system" as const, content: "sys" },
        ...rows.map((r) => ({ role: r.role, content: r.content })),
      ];
      await compactOnRequest({
        isManualCompactTurn: true,
        computeStepBudgetChars: () => 44000,
        chatMessages,
        fastSemanticSummarizer: undefined,
        turnProgress: createTurnRunProgress(null),
        traceRecorder: new TurnTraceRecorder({
          turnId: "compact-t",
          conversationId: "conv-a",
          workspaceScope: "ws-sm06",
          turnMode: "coding",
          userPrompt: "/compact",
          modelPrimary: "m",
        }),
        send: (() => {}) as never,
        manualCompactRestPrompt: "",
        toolTurn: createToolTurnState("m", process.cwd()),
        activeConversationId: "conv-a",
        historyRows: [...rows].reverse(),
        recoveryDataDir: dataDir,
        isAcpModelWithoutSummarizer: true,
      });
    };

    await runCompact(historyRows);
    captureSessionMemoryFromTurn({
      scope: scopeA,
      rawUserMessage: "Koreksi keputusan tadi: pakai helper roundLine.",
      turnId: "T3",
      autoMemoryEnabled: true,
      baseDataDir: dataDir,
    });
    const rows2 = [
      ...historyRows,
      { id: "m7", role: "user" as const, content: "Next step " + "e".repeat(700), tool_calls: null, created_at: "2026-01-01T00:00:07Z" },
      { id: "m8", role: "assistant" as const, content: "Done " + "f".repeat(700), tool_calls: null, created_at: "2026-01-01T00:00:08Z" },
    ];
    await runCompact(rows2);

    const { snapshot } = readSessionRecoverySnapshot("conv-a", dataDir);
    expect(snapshot.compactionBoundary?.compactedMessageIds?.length).toBeGreaterThanOrEqual(2);
    const { chatMessages: nextMsgs } = prepareChatHistory({
      systemPrompt: "sys",
      historyRows: [...rows2].reverse(),
      message: "Check latest helper",
      isLocalMode: false,
      conversationId: "conv-a",
      recoveryDataDir: dataDir,
    });
    const serialized = JSON.stringify(nextMsgs);
    expect(serialized).not.toContain("OLD_SENTINEL_1");

    const proj = projectSessionMemoryForTurn({ scope: scopeA, turnId: "T7", baseDataDir: dataDir });
    expect(proj.block).toContain("roundLine");
    expect(proj.block).not.toContain("roundRow");
  });

  it("T32: persists across a real server process restart (new PID) and isolates chat B", () => {
    applySessionMemoryOps({
      scope: scopeA,
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: "PID-restart-sentinel-A", pinned: true }],
      baseDataDir: dataDir,
    });
    const parentPid = process.pid;
    const raw = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import { DatabaseSync } from "node:sqlite";
        const db = new DatabaseSync(${JSON.stringify(getSessionMemoryDbPath(dataDir))}, { readOnly: true });
        const rows = db.prepare("SELECT conversation_id, entries_json FROM session_memory_docs").all();
        db.close();
        console.log(JSON.stringify({ pid: process.pid, rows }));
        `,
      ],
      { encoding: "utf8" }
    ).trim();
    const out = JSON.parse(raw) as { pid: number; rows: Array<{ conversation_id: string; entries_json: string }> };
    expect(out.pid).not.toBe(parentPid);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]?.conversation_id).toBe("conv-a");
    expect(out.rows[0]?.entries_json).toContain("PID-restart-sentinel-A");

    expect(readSessionMemory(scopeB, dataDir).snapshot?.entries).toEqual([]);
  });

  it("T33: fork receives an empty store and editing fork never mutates parent", () => {
    applySessionMemoryOps({
      scope: scopeA,
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: "Parent-private-pin-X", pinned: true }],
      baseDataDir: dataDir,
    });
    expect(readSessionMemory(scopeFork, dataDir).snapshot?.entries).toEqual([]);
    applySessionMemoryOps({
      scope: scopeFork,
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: "Fork-only-note" }],
      baseDataDir: dataDir,
    });
    expect(readSessionMemory(scopeA, dataDir).snapshot?.entries.map((e) => e.value)).toEqual(["Parent-private-pin-X"]);
    expect(readSessionMemory(scopeFork, dataDir).snapshot?.entries.map((e) => e.value)).toEqual(["Fork-only-note"]);
  });

  it("T34: undo invalidates removed turn/message auto entries, restores earlier valid decision, keeps manual pins, and marks rolled-back evidence stale", () => {
    applySessionMemoryOps({
      scope: scopeA,
      origin: "manual",
      operations: [{ type: "add", kind: "note", topicKey: "pin", value: "Independent pin", pinned: true }],
      baseDataDir: dataDir,
    });
    applySessionMemoryOps({
      scope: scopeA,
      origin: "auto",
      turnId: "T1",
      operations: [{ type: "add", kind: "decision", topicKey: "helper", value: "selectLatest", source: "user", sourceMessageId: "msg-1" }],
      baseDataDir: dataDir,
    });
    applySessionMemoryOps({
      scope: scopeA,
      origin: "auto",
      turnId: "T2",
      operations: [
        { type: "add", kind: "fact", topicKey: "tests", value: "ledger.test.ts passed", source: "verified_tool", receiptId: "r-1", snapshotId: "S1", sourceMessageId: "msg-2" },
      ],
      baseDataDir: dataDir,
    });
    applySessionMemoryOps({
      scope: scopeA,
      origin: "auto",
      turnId: "T3",
      operations: [
        { type: "add", kind: "correction", topicKey: "helper", value: "pickRevision", source: "user", sourceMessageId: "msg-3" },
      ],
      baseDataDir: dataDir,
    });

    const undone = invalidateSessionMemoryByTurnIds({
      scope: scopeA,
      removedTurnIds: ["T3"],
      removedMessageIds: ["msg-3"],
      baseDataDir: dataDir,
    });
    expect(undone.ok).toBe(true);
    const activeAfterUndo = undone.snapshot!.entries.filter((e) => e.status === "active");
    expect(activeAfterUndo.some((e) => e.value === "Independent pin")).toBe(true);
    expect(activeAfterUndo.some((e) => e.value === "selectLatest")).toBe(true);
    expect(activeAfterUndo.some((e) => e.value === "pickRevision")).toBe(false);

    const staled = invalidateSessionMemoryEvidence({ scope: scopeA, baseDataDir: dataDir });
    expect(staled.snapshot?.entries.some((e) => e.value === "ledger.test.ts passed" && e.status === "stale")).toBe(true);
  });

  it("T35: clear memory bumps generation, rejects late write, and leaves task/plan untouched", () => {
    const taskPath = getManagedSessionDocPath("conv-a", "task", dataDir);
    fs.writeFileSync(taskPath, "- [x] Keep task\n", "utf8");
    const init = applySessionMemoryOps({
      scope: scopeA,
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: "To be cleared" }],
      baseDataDir: dataDir,
    });
    const oldGen = init.snapshot!.generation;
    const cleared = clearSessionMemory({ scope: scopeA, expectedGeneration: oldGen, baseDataDir: dataDir });
    expect(cleared.ok).toBe(true);
    const late = applySessionMemoryOps({
      scope: scopeA,
      origin: "auto",
      expectedGeneration: oldGen,
      operations: [{ type: "add", kind: "note", value: "Zombie late write" }],
      baseDataDir: dataDir,
    });
    expect(late.ok).toBe(false);
    expect(late.code).toBe("stale_generation");
    expect(fs.readFileSync(taskPath, "utf8")).toBe("- [x] Keep task\n");
  });

  it("T36: clear/delete cleanup queue retries idempotently after simulated failure without touching neighbor chat", () => {
    applySessionMemoryOps({
      scope: scopeA,
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: "Delete target" }],
      baseDataDir: dataDir,
    });
    applySessionMemoryOps({
      scope: scopeB,
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: "Neighbor safe" }],
      baseDataDir: dataDir,
    });

    const failed = purgeSessionMemoryScope({ scope: scopeA, simulateFailure: true, baseDataDir: dataDir });
    expect(failed.ok).toBe(false);
    expect(failed.queued).toBe(true);

    const retry1 = retryPendingSessionMemoryCleanups(dataDir);
    expect(retry1.processed).toBe(1);
    expect(retry1.remaining).toBe(0);
    expect(retryPendingSessionMemoryCleanups(dataDir).processed).toBe(0);

    expect(readSessionMemory(scopeA, dataDir).snapshot?.exists).toBe(false);
    expect(readSessionMemory(scopeB, dataDir).snapshot?.entries.map((e) => e.value)).toEqual(["Neighbor safe"]);
  });
});
