import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { MAX_SESSION_MEMORY_ENTRIES, MAX_SESSION_MEMORY_ENTRY_CODE_POINTS } from "@/lib/session-memory/types";

describe("SM01: transactional session memory store (T01-T06)", () => {
  let tmpRoot = "";
  let dataDir = "";
  let fakeHome = "";

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sm01-"));
    dataDir = path.join(tmpRoot, "data");
    fakeHome = path.join(tmpRoot, "home");
    fs.mkdirSync(fakeHome, { recursive: true });
    vi.spyOn(os, "homedir").mockReturnValue(fakeHome);
    process.env.BITTER_DATA_DIR = dataDir;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.BITTER_DATA_DIR;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("T01: isolates two owners with identical workspace and conversation IDs and rejects shared 'local' owner", () => {
    const scopeA = { ownerId: "owner-alpha", workspaceId: "ws-shared", conversationId: "conv-1" };
    const scopeB = { ownerId: "owner-beta", workspaceId: "ws-shared", conversationId: "conv-1" };

    const bad = applySessionMemoryOps({
      scope: { ownerId: "local", workspaceId: "ws-shared", conversationId: "conv-1" },
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: "Should never succeed" }],
      baseDataDir: dataDir,
    });
    expect(bad.ok).toBe(false);
    expect(bad.code).toBe("unauthorized");

    const writeA = applySessionMemoryOps({
      scope: scopeA,
      origin: "manual",
      operations: [{ type: "add", kind: "decision", topicKey: "rounding", value: "Use roundLine helper." }],
      baseDataDir: dataDir,
    });
    expect(writeA.ok).toBe(true);
    expect(writeA.snapshot?.entries[0]?.value).toBe("Use roundLine helper.");

    const readB = readSessionMemory(scopeB, dataDir);
    expect(readB.ok).toBe(true);
    expect(readB.snapshot?.exists).toBe(false);
    expect(readB.snapshot?.entries).toEqual([]);
  });

  it("T02: keeps distinct scopes across workspace, conversation, lineage, and long shared-prefix IDs", () => {
    const longPrefix = "conv-" + "a".repeat(120);
    const s1 = { ownerId: "owner-1", workspaceId: "ws-1", conversationId: `${longPrefix}-1`, lineageId: "root" };
    const s2 = { ownerId: "owner-1", workspaceId: "ws-1", conversationId: `${longPrefix}-2`, lineageId: "root" };
    const s3 = { ownerId: "owner-1", workspaceId: "ws-1", conversationId: `${longPrefix}-1`, lineageId: "fork-1" };
    const s4 = { ownerId: "owner-1", workspaceId: "ws-2", conversationId: `${longPrefix}-1`, lineageId: "root" };

    for (const [scope, label] of [
      [s1, "one"],
      [s2, "two"],
      [s3, "three"],
      [s4, "four"],
    ] as const) {
      const r = applySessionMemoryOps({
        scope,
        origin: "manual",
        operations: [{ type: "add", kind: "note", value: `marker-${label}` }],
        baseDataDir: dataDir,
      });
      expect(r.ok).toBe(true);
    }

    expect(readSessionMemory(s1, dataDir).snapshot?.entries[0]?.value).toBe("marker-one");
    expect(readSessionMemory(s2, dataDir).snapshot?.entries[0]?.value).toBe("marker-two");
    expect(readSessionMemory(s3, dataDir).snapshot?.entries[0]?.value).toBe("marker-three");
    expect(readSessionMemory(s4, dataDir).snapshot?.entries[0]?.value).toBe("marker-four");
  });

  it("T03: enforces CAS revision check so exactly one writer commits and stale writer receives conflict", () => {
    const scope = { ownerId: "owner-cas", workspaceId: "ws-cas", conversationId: "conv-cas" };
    const init = applySessionMemoryOps({
      scope,
      origin: "manual",
      operations: [{ type: "add", kind: "decision", topicKey: "db", value: "Initial decision." }],
      baseDataDir: dataDir,
    });
    expect(init.ok).toBe(true);
    const rev = init.snapshot!.revision;
    const gen = init.snapshot!.generation;

    const first = applySessionMemoryOps({
      scope,
      origin: "manual",
      expectedRevision: rev,
      expectedGeneration: gen,
      operations: [{ type: "add", kind: "note", value: "Writer A wins." }],
      baseDataDir: dataDir,
    });
    const stale = applySessionMemoryOps({
      scope,
      origin: "manual",
      expectedRevision: rev,
      expectedGeneration: gen,
      operations: [{ type: "add", kind: "note", value: "Writer B stale." }],
      baseDataDir: dataDir,
    });

    expect(first.ok).toBe(true);
    expect(first.snapshot?.revision).toBe(rev + 1);
    expect(stale.ok).toBe(false);
    expect(stale.code).toBe("conflict");
    expect(readSessionMemory(scope, dataDir).snapshot?.entries.map((e) => e.value)).toEqual([
      "Initial decision.",
      "Writer A wins.",
    ]);
  });

  it("T04: deduplicates replayed turn events and persists cleanly across a fresh Node process", () => {
    const scope = { ownerId: "owner-replay", workspaceId: "ws-r", conversationId: "conv-r" };
    for (let i = 0; i < 3; i += 1) {
      const res = applySessionMemoryOps({
        scope,
        origin: "auto",
        turnId: "T07",
        eventId: "evt-same-1",
        operations: [
          {
            type: "add",
            kind: "decision",
            topicKey: "invoice-unit",
            value: "Use micro-integers for invoice totals.",
            source: "user",
          },
        ],
        baseDataDir: dataDir,
      });
      expect(res.ok).toBe(true);
      if (i > 0) expect(res.deduped).toBe(true);
    }

    const childOut = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import { DatabaseSync } from "node:sqlite";
        const db = new DatabaseSync(${JSON.stringify(getSessionMemoryDbPath(dataDir))}, { readOnly: true });
        const row = db.prepare("SELECT revision, entries_json FROM session_memory_docs LIMIT 1").get();
        db.close();
        console.log(JSON.stringify(row));
        `,
      ],
      { encoding: "utf8" }
    ).trim();
    const parsed = JSON.parse(childOut) as { revision: number; entries_json: string };
    expect(parsed.revision).toBe(1);
    const entries = JSON.parse(parsed.entries_json) as Array<{ value: string }>;
    expect(entries).toHaveLength(1);
    expect(entries[0]?.value).toBe("Use micro-integers for invoice totals.");
  });

  it("T05: returns unavailable on corrupt file or unknown future schemaVersion without overwriting", () => {
    const scope = { ownerId: "owner-corrupt", workspaceId: "ws-c", conversationId: "conv-c" };
    const dbPath = getSessionMemoryDbPath(dataDir);
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.writeFileSync(dbPath, "NOT_A_VALID_SQLITE_FILE", "utf8");

    const readCorrupt = readSessionMemory(scope, dataDir);
    expect(readCorrupt.ok).toBe(false);
    expect(readCorrupt.code).toBe("unavailable");
    expect(fs.readFileSync(dbPath, "utf8")).toBe("NOT_A_VALID_SQLITE_FILE");

    const writeCorrupt = applySessionMemoryOps({
      scope,
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: "Must not overwrite corrupt DB" }],
      baseDataDir: dataDir,
    });
    expect(writeCorrupt.ok).toBe(false);
    expect(writeCorrupt.code).toBe("unavailable");
    expect(fs.readFileSync(dbPath, "utf8")).toBe("NOT_A_VALID_SQLITE_FILE");

    // Unknown future PRAGMA user_version must also return unavailable without downgrading.
    const futureDir = path.join(tmpRoot, "future");
    const futureDbPath = getSessionMemoryDbPath(futureDir);
    fs.mkdirSync(path.dirname(futureDbPath), { recursive: true });
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(${JSON.stringify(futureDbPath)}); db.exec("PRAGMA user_version = 99;"); db.close();`,
      ],
      { encoding: "utf8" }
    );
    const readFuture = readSessionMemory(scope, futureDir);
    expect(readFuture.ok).toBe(false);
    expect(readFuture.code).toBe("unavailable");
    const verAfter = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(${JSON.stringify(futureDbPath)}, { readOnly: true }); console.log(db.prepare("PRAGMA user_version").get().user_version); db.close();`,
      ],
      { encoding: "utf8" }
    ).trim();
    expect(verAfter).toBe("99");
  });

  it("T06: reads do not create files, writes stay strictly inside BITTER_DATA_DIR, and safety/capacity/clear/undo work", () => {
    const scope = { ownerId: "owner-iso", workspaceId: "ws-iso", conversationId: "conv-iso" };
    const emptyRead = readSessionMemory(scope, dataDir);
    expect(emptyRead.ok).toBe(true);
    expect(fs.existsSync(getSessionMemoryDbPath(dataDir))).toBe(false);

    // Reject secret without echoing it.
    const secret = "sk-" + "1234567890abcdefghijklmnop";
    const secretRes = applySessionMemoryOps({
      scope,
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: `API key is ${secret}` }],
      baseDataDir: dataDir,
    });
    expect(secretRes.ok).toBe(false);
    expect(secretRes.code).toBe("unsafe_content");
    expect(secretRes.error ?? "").not.toContain(secret);

    // Reject overlong manual entry.
    const longRes = applySessionMemoryOps({
      scope,
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: "x".repeat(MAX_SESSION_MEMORY_ENTRY_CODE_POINTS + 1) }],
      baseDataDir: dataDir,
    });
    expect(longRes.ok).toBe(false);
    expect(longRes.code).toBe("validation_error");

    // Fill to MAX_SESSION_MEMORY_ENTRIES and verify auto skips with capacity reason without evicting pins.
    const pinWrite = applySessionMemoryOps({
      scope,
      origin: "manual",
      operations: [{ type: "add", kind: "note", topicKey: "pin-1", value: "Manual pin survives.", pinned: true }],
      baseDataDir: dataDir,
    });
    expect(pinWrite.ok).toBe(true);
    const fillOps = Array.from({ length: MAX_SESSION_MEMORY_ENTRIES }, (_, i) => ({
      type: "add" as const,
      kind: "note" as const,
      topicKey: `t-${i}`,
      value: `Entry number ${i}`,
    }));
    const fillRes = applySessionMemoryOps({
      scope,
      origin: "auto",
      operations: fillOps,
      baseDataDir: dataDir,
    });
    expect(fillRes.ok).toBe(true);
    expect(fillRes.snapshot?.activeCount).toBe(MAX_SESSION_MEMORY_ENTRIES);
    expect(fillRes.skipped?.some((s) => s.reason === "capacity")).toBe(true);
    expect(fillRes.snapshot?.entries.some((e) => e.value === "Manual pin survives." && e.pinned)).toBe(true);

    // Fake daily home must remain completely untouched.
    expect(fs.readdirSync(fakeHome)).toEqual([]);

    // Clear bumps generation and rejects late writes targeting old generation.
    const oldGen = fillRes.snapshot!.generation;
    const cleared = clearSessionMemory({ scope, expectedGeneration: oldGen, baseDataDir: dataDir });
    expect(cleared.ok).toBe(true);
    expect(cleared.snapshot?.generation).toBe(oldGen + 1);
    const late = applySessionMemoryOps({
      scope,
      origin: "auto",
      expectedGeneration: oldGen,
      operations: [{ type: "add", kind: "note", value: "Late write after clear" }],
      baseDataDir: dataDir,
    });
    expect(late.ok).toBe(false);
    expect(late.code).toBe("stale_generation");

    // Undo/evidence invalidation and queued cleanup retry.
    const v1 = applySessionMemoryOps({
      scope,
      origin: "auto",
      turnId: "T1",
      operations: [{ type: "add", kind: "fact", topicKey: "tests", value: "12/12 passed", source: "verified_tool", receiptId: "rcpt-1", snapshotId: "S1" }],
      baseDataDir: dataDir,
    });
    expect(v1.ok).toBe(true);
    const staleEv = invalidateSessionMemoryEvidence({ scope, snapshotId: "S1", baseDataDir: dataDir });
    expect(staleEv.snapshot?.entries[0]?.status).toBe("stale");
    const undone = invalidateSessionMemoryByTurnIds({ scope, removedTurnIds: ["T1"], baseDataDir: dataDir });
    expect(undone.ok).toBe(true);

    const failPurge = purgeSessionMemoryScope({ scope, simulateFailure: true, baseDataDir: dataDir });
    expect(failPurge.ok).toBe(false);
    expect(failPurge.queued).toBe(true);
    const retried = retryPendingSessionMemoryCleanups(dataDir);
    expect(retried.processed).toBe(1);
    expect(retried.remaining).toBe(0);
    expect(readSessionMemory(scope, dataDir).snapshot?.exists).toBe(false);
  });
});
