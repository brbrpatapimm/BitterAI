import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import type { SqliteDatabaseLike } from "@/lib/migration/sqlite-backup";
import { scanMemorySafety } from "@/lib/bitter-memory";
import { sanitizeMemoryText } from "@/lib/memory/workspace-identity";
import { buildSessionMemoryScope, scopeMatchesRow } from "./scope";
import {
  finalizeSnapshotCounts,
  getSessionMemoryDbPath,
  makeEmptySnapshot,
  normalizeMode,
  openSessionMemoryDb,
  parseEntriesJson,
  parseProjectionMeta,
  withTransaction,
} from "./store-schema";
import {
  MAX_SESSION_MEMORY_ENTRIES,
  MAX_SESSION_MEMORY_ENTRY_CODE_POINTS,
  MAX_SESSION_MEMORY_TOTAL_CODE_POINTS,
  SESSION_MEMORY_DOC_ID,
  SESSION_MEMORY_SCHEMA_VERSION,
  countCodePoints,
  normalizeTopicKey,
  type SessionMemoryApplyResult,
  type SessionMemoryEntry,
  type SessionMemoryMode,
  type SessionMemoryMutationOp,
  type SessionMemoryProjectionMeta,
  type SessionMemoryReadResult,
  type SessionMemoryScope,
  type SessionMemorySnapshot,
} from "./types";

export interface StoreScopeInput {
  ownerId?: string | null;
  workspaceId?: string | null;
  conversationId?: string | null;
  lineageId?: string | null;
}

export interface ApplySessionMemoryInput {
  scope: StoreScopeInput;
  origin: "manual" | "auto";
  expectedRevision?: number;
  expectedGeneration?: number;
  turnId?: string;
  eventId?: string;
  operations: SessionMemoryMutationOp[];
  baseDataDir?: string;
  nowIso?: string;
}

function makeEntryId(kind: SessionMemoryEntry["kind"], existing: SessionMemoryEntry[]): string {
  const prefix =
    kind === "decision" || kind === "correction" ? "D" : kind === "fact" ? "E" : "P";
  let maxNum = 0;
  for (const e of existing) {
    const m = e.id.match(/^[DEP](\d+)$/);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  return `${prefix}${maxNum + 1}`;
}

function validateAndSanitizeValue(raw: string): {
  ok: true;
  value: string;
} | {
  ok: false;
  code: "validation_error" | "unsafe_content";
  error: string;
} {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return { ok: false, code: "validation_error", error: "Memory entry cannot be empty." };
  }
  if (countCodePoints(trimmed) > MAX_SESSION_MEMORY_ENTRY_CODE_POINTS) {
    return {
      ok: false,
      code: "validation_error",
      error: `Memory entry exceeds ${MAX_SESSION_MEMORY_ENTRY_CODE_POINTS} code points.`,
    };
  }
  const safety = scanMemorySafety(trimmed);
  if (!safety.safe) {
    return {
      ok: false,
      code: "unsafe_content",
      error: "Memory entry rejected by safety policy.",
    };
  }
  const secretCheck = sanitizeMemoryText(trimmed);
  if (secretCheck.redacted) {
    return {
      ok: false,
      code: "unsafe_content",
      error: "Memory entry rejected because it appears to contain sensitive data.",
    };
  }
  return { ok: true, value: trimmed };
}

function loadDocRow(
  db: SqliteDatabaseLike,
  scope: SessionMemoryScope,
  scopeKey: string
): {
  ok: true;
  row: Record<string, unknown> | null;
  tombstoneGen: number;
} | {
  ok: false;
  code: "not_found" | "unavailable";
  error: string;
} {
  const tomb = db
    .prepare("SELECT * FROM session_memory_tombstones WHERE scope_key = ?")
    .get(scopeKey);
  const tombstoneGen =
    tomb && scopeMatchesRow(scope, tomb) ? Number(tomb.generation ?? 0) : 0;

  let row: Record<string, unknown> | undefined;
  try {
    row = db.prepare("SELECT * FROM session_memory_docs WHERE scope_key = ?").get(scopeKey);
  } catch {
    return { ok: false, code: "unavailable", error: "Session memory table unavailable." };
  }
  if (!row) {
    return { ok: true, row: null, tombstoneGen };
  }
  if (!scopeMatchesRow(scope, row)) {
    return { ok: false, code: "not_found", error: "Session memory scope mismatch." };
  }
  if (Number(row.schema_version) !== SESSION_MEMORY_SCHEMA_VERSION) {
    return {
      ok: false,
      code: "unavailable",
      error: `Unsupported document schema version (${String(row.schema_version)}).`,
    };
  }
  if (!parseEntriesJson(row.entries_json)) {
    return { ok: false, code: "unavailable", error: "Session memory entries are corrupted." };
  }
  return { ok: true, row, tombstoneGen };
}

function rowToSnapshot(scopeKey: string, row: Record<string, unknown>): SessionMemorySnapshot {
  const entries = parseEntriesJson(row.entries_json) ?? [];
  return finalizeSnapshotCounts({
    docId: SESSION_MEMORY_DOC_ID,
    scopeKey,
    schemaVersion: Number(row.schema_version),
    revision: Number(row.revision),
    generation: Number(row.generation),
    mode: normalizeMode(row.mode),
    entries,
    lastTurnId: typeof row.last_turn_id === "string" ? row.last_turn_id : null,
    lastUpdatedAt: typeof row.last_updated_at === "string" ? row.last_updated_at : null,
    lastProjection: parseProjectionMeta(row.last_projection_json),
    exists: true,
    available: true,
  });
}

function checkTotalCapacity(entries: SessionMemoryEntry[]): boolean {
  let active = 0;
  let total = 0;
  for (const e of entries) {
    if (e.status === "active") {
      active += 1;
      total += countCodePoints(e.value);
    }
  }
  return active <= MAX_SESSION_MEMORY_ENTRIES && total <= MAX_SESSION_MEMORY_TOTAL_CODE_POINTS;
}

/**
 * Reads session memory for a verified scope WITHOUT creating the database or any row.
 */
export function readSessionMemory(
  scopeInput: StoreScopeInput,
  baseDataDir?: string
): SessionMemoryReadResult {
  const resolved = buildSessionMemoryScope(scopeInput);
  if (!resolved.ok) return resolved;

  const dbPath = getSessionMemoryDbPath(baseDataDir);
  if (!fs.existsSync(dbPath)) {
    return { ok: true, snapshot: makeEmptySnapshot(resolved.scopeKey) };
  }

  const opened = openSessionMemoryDb({ baseDataDir, createIfMissing: false });
  if (!opened.ok) return opened;
  try {
    const loaded = loadDocRow(opened.db, resolved.scope, resolved.scopeKey);
    if (!loaded.ok) return loaded;
    if (!loaded.row) {
      const nextGen = loaded.tombstoneGen > 0 ? loaded.tombstoneGen + 1 : 1;
      return { ok: true, snapshot: makeEmptySnapshot(resolved.scopeKey, { generation: nextGen }) };
    }
    return { ok: true, snapshot: rowToSnapshot(resolved.scopeKey, loaded.row) };
  } finally {
    opened.db.close();
  }
}

export function listActiveSessionMemoryEntries(
  scopeInput: StoreScopeInput,
  baseDataDir?: string
): SessionMemoryEntry[] {
  const read = readSessionMemory(scopeInput, baseDataDir);
  if (!read.ok || !read.snapshot || read.snapshot.mode === "off") return [];
  return read.snapshot.entries.filter((e) => e.status === "active");
}

function applySingleOp(params: {
  entries: SessionMemoryEntry[];
  op: SessionMemoryMutationOp;
  origin: "manual" | "auto";
  turnId?: string;
  now: string;
}): {
  ok: true;
  changed: boolean;
  skipped?: { topicKey?: string; reason: "capacity" | "unsafe_content" | "duplicate" | "invalid" };
} | {
  ok: false;
  code: "validation_error" | "unsafe_content" | "capacity";
  error: string;
} {
  const { entries, op, origin, turnId, now } = params;

  if (op.type === "remove") {
    const idx = entries.findIndex((e) => e.id === op.id);
    if (idx < 0) return { ok: true, changed: false };
    entries.splice(idx, 1);
    return { ok: true, changed: true };
  }

  if (op.type === "pin") {
    const target = entries.find((e) => e.id === op.id);
    if (!target || target.pinned === op.pinned) return { ok: true, changed: false };
    target.pinned = op.pinned;
    target.updatedAt = now;
    return { ok: true, changed: true };
  }

  if (op.type === "update") {
    const target = entries.find((e) => e.id === op.id);
    if (!target) {
      return origin === "manual"
        ? { ok: false, code: "validation_error", error: "Memory entry not found." }
        : { ok: true, changed: false, skipped: { reason: "invalid" } };
    }
    if (op.value !== undefined) {
      const checked = validateAndSanitizeValue(op.value);
      if (!checked.ok) {
        return origin === "manual"
          ? checked
          : { ok: true, changed: false, skipped: { topicKey: target.topicKey, reason: "unsafe_content" } };
      }
      target.value = checked.value;
      // Contract: manually editing a verified_tool fact strips verified provenance.
      if (origin === "manual" && target.source === "verified_tool") {
        target.source = "manual";
        delete target.receiptId;
        delete target.snapshotId;
      }
    }
    if (op.kind) target.kind = op.kind;
    if (op.topicKey !== undefined) target.topicKey = normalizeTopicKey(op.topicKey);
    if (op.pinned !== undefined) target.pinned = op.pinned;
    target.updatedAt = now;
    if (!checkTotalCapacity(entries)) {
      return origin === "manual"
        ? { ok: false, code: "capacity", error: "Session memory capacity exceeded." }
        : { ok: true, changed: false, skipped: { topicKey: target.topicKey, reason: "capacity" } };
    }
    return { ok: true, changed: true };
  }

  // op.type === "add"
  const checked = validateAndSanitizeValue(op.value);
  if (!checked.ok) {
    return origin === "manual"
      ? checked
      : { ok: true, changed: false, skipped: { topicKey: op.topicKey, reason: "unsafe_content" } };
  }
  const topicKey = normalizeTopicKey(op.topicKey, op.replacesTopicKey);
  const dupActive = entries.find(
    (e) =>
      e.status === "active" &&
      e.topicKey === topicKey &&
      e.value.toLowerCase() === checked.value.toLowerCase()
  );
  if (dupActive) {
    let supersededAny = false;
    if (Array.isArray(op.alsoSupersedeTopicKeys) && op.alsoSupersedeTopicKeys.length > 0) {
      const extraKeys = new Set(
        op.alsoSupersedeTopicKeys
          .filter((k): k is string => typeof k === "string" && k.trim().length > 0)
          .map((k) => normalizeTopicKey(k))
      );
      extraKeys.delete(topicKey);
      for (const existing of entries) {
        if (existing.status === "active" && extraKeys.has(existing.topicKey)) {
          if (origin === "auto" && existing.pinned && op.kind !== "correction") continue;
          existing.status = "superseded";
          existing.updatedAt = now;
          supersededAny = true;
        }
      }
    }
    if (supersededAny) return { ok: true, changed: true };
    return { ok: true, changed: false, skipped: { topicKey, reason: "duplicate" } };
  }

  // Server controls provenance: manual edits can never claim verified_tool or spoof receipts.
  const effectiveSource =
    origin === "manual"
      ? "manual"
      : op.source === "verified_tool" && op.receiptId
        ? "verified_tool"
        : op.source === "user"
          ? "user"
          : "manual";

  let replacesId: string | undefined;
  const supersedeKeys = new Set<string>();
  if (op.replacesTopicKey || op.kind === "correction") {
    supersedeKeys.add(op.replacesTopicKey ? normalizeTopicKey(op.replacesTopicKey) : topicKey);
  }
  if (Array.isArray(op.alsoSupersedeTopicKeys)) {
    for (const extraKey of op.alsoSupersedeTopicKeys) {
      if (typeof extraKey === "string" && extraKey.trim()) {
        supersedeKeys.add(normalizeTopicKey(extraKey));
      }
    }
  }
  if (supersedeKeys.size > 0) {
    for (const existing of entries) {
      if (existing.status === "active" && supersedeKeys.has(existing.topicKey)) {
        if (origin === "auto" && existing.pinned && op.kind !== "correction") continue;
        existing.status = "superseded";
        existing.updatedAt = now;
        replacesId = existing.id;
      }
    }
  }

  const nextEntry: SessionMemoryEntry = {
    id: makeEntryId(op.kind, entries),
    kind: op.kind,
    topicKey,
    value: checked.value,
    source: effectiveSource,
    ...(origin === "auto" && (op.sourceTurnId || turnId) ? { sourceTurnId: op.sourceTurnId ?? turnId } : {}),
    ...(origin === "auto" && op.sourceMessageId ? { sourceMessageId: op.sourceMessageId } : {}),
    ...(effectiveSource === "verified_tool" && op.receiptId ? { receiptId: op.receiptId } : {}),
    ...(effectiveSource === "verified_tool" && op.snapshotId ? { snapshotId: op.snapshotId } : {}),
    ...(origin === "auto" && Array.isArray(op.trackedPaths) && op.trackedPaths.length > 0
      ? { trackedPaths: op.trackedPaths.slice(0, 200) }
      : {}),
    ...(replacesId ? { replacesId } : {}),
    status: "active",
    pinned: Boolean(op.pinned),
    updatedAt: now,
  };
  entries.push(nextEntry);

  if (!checkTotalCapacity(entries)) {
    entries.pop();
    if (origin === "manual") {
      return {
        ok: false,
        code: "capacity",
        error: `Session memory is full (max ${MAX_SESSION_MEMORY_ENTRIES} active entries / ${MAX_SESSION_MEMORY_TOTAL_CODE_POINTS} code points).`,
      };
    }
    return { ok: true, changed: false, skipped: { topicKey, reason: "capacity" } };
  }
  return { ok: true, changed: true };
}

export function applySessionMemoryOps(input: ApplySessionMemoryInput): SessionMemoryApplyResult {
  const resolved = buildSessionMemoryScope(input.scope);
  if (!resolved.ok) return resolved;
  if (!Array.isArray(input.operations) || input.operations.length === 0) {
    return { ok: false, code: "validation_error", error: "At least one memory operation is required." };
  }

  const opened = openSessionMemoryDb({ baseDataDir: input.baseDataDir, createIfMissing: true });
  if (!opened.ok) return opened;
  const now = input.nowIso ?? new Date().toISOString();

  try {
    return withTransaction(opened.db, () => {
      const loaded = loadDocRow(opened.db, resolved.scope, resolved.scopeKey);
      if (!loaded.ok) return loaded;

      const curGen = loaded.row
        ? Number(loaded.row.generation)
        : loaded.tombstoneGen > 0
          ? loaded.tombstoneGen + 1
          : 1;
      const curRev = loaded.row ? Number(loaded.row.revision) : 0;
      const curMode = loaded.row ? normalizeMode(loaded.row.mode) : "auto";
      const entries: SessionMemoryEntry[] = loaded.row
        ? (parseEntriesJson(loaded.row.entries_json) ?? []).map((e) => ({ ...e }))
        : [];

      if (input.expectedGeneration !== undefined && input.expectedGeneration !== curGen) {
        return {
          ok: false,
          code: input.expectedGeneration < curGen ? "stale_generation" : "conflict",
          error: "Session memory generation changed; reload and try again.",
          snapshot: loaded.row
            ? rowToSnapshot(resolved.scopeKey, loaded.row)
            : makeEmptySnapshot(resolved.scopeKey, { generation: curGen, revision: curRev }),
        };
      }
      if (input.expectedRevision !== undefined && input.expectedRevision !== curRev) {
        return {
          ok: false,
          code: "conflict",
          error: "Session memory was updated elsewhere; review latest revision.",
          snapshot: loaded.row
            ? rowToSnapshot(resolved.scopeKey, loaded.row)
            : makeEmptySnapshot(resolved.scopeKey, { generation: curGen, revision: curRev }),
        };
      }

      const dedupeKey =
        input.turnId && input.eventId
          ? crypto
              .createHash("sha256")
              .update(`${resolved.scopeKey}:${curGen}:${input.turnId}:${input.eventId}`)
              .digest("hex")
          : null;
      if (dedupeKey) {
        const seen = opened.db
          .prepare("SELECT applied_revision FROM session_memory_dedupe WHERE dedupe_key = ?")
          .get(dedupeKey);
        if (seen) {
          return {
            ok: true,
            deduped: true,
            changedCount: 0,
            skipped: [],
            snapshot: loaded.row
              ? rowToSnapshot(resolved.scopeKey, loaded.row)
              : makeEmptySnapshot(resolved.scopeKey, { generation: curGen, revision: curRev }),
          };
        }
      }

      const skipped: NonNullable<SessionMemoryApplyResult["skipped"]> = [];
      let changedCount = 0;
      for (const op of input.operations) {
        const res = applySingleOp({ entries, op, origin: input.origin, turnId: input.turnId, now });
        if (!res.ok) return res;
        if (res.changed) changedCount += 1;
        if (res.skipped) skipped.push(res.skipped);
      }

      if (changedCount === 0) {
        return {
          ok: true,
          deduped: false,
          changedCount: 0,
          skipped,
          snapshot: loaded.row
            ? rowToSnapshot(resolved.scopeKey, loaded.row)
            : makeEmptySnapshot(resolved.scopeKey, { generation: curGen, revision: curRev }),
        };
      }

      const nextRev = curRev + 1;
      opened.db
        .prepare(
          `INSERT INTO session_memory_docs (
            scope_key, owner_id, workspace_id, conversation_id, lineage_id,
            schema_version, revision, generation, mode, entries_json,
            last_turn_id, last_event_id, last_updated_at, last_projection_json, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
          ON CONFLICT(scope_key) DO UPDATE SET
            revision = excluded.revision,
            generation = excluded.generation,
            mode = excluded.mode,
            entries_json = excluded.entries_json,
            last_turn_id = excluded.last_turn_id,
            last_event_id = excluded.last_event_id,
            last_updated_at = excluded.last_updated_at,
            deleted_at = NULL`
        )
        .run(
          resolved.scopeKey,
          resolved.scope.ownerId,
          resolved.scope.workspaceId,
          resolved.scope.conversationId,
          resolved.scope.lineageId,
          SESSION_MEMORY_SCHEMA_VERSION,
          nextRev,
          curGen,
          curMode,
          JSON.stringify(entries),
          input.turnId ?? (typeof loaded.row?.last_turn_id === "string" ? loaded.row.last_turn_id : null),
          input.eventId ?? null,
          now,
          typeof loaded.row?.last_projection_json === "string" ? loaded.row.last_projection_json : null
        );

      if (dedupeKey) {
        opened.db
          .prepare(
            "INSERT INTO session_memory_dedupe (dedupe_key, scope_key, generation, applied_revision, created_at) VALUES (?, ?, ?, ?, ?)"
          )
          .run(dedupeKey, resolved.scopeKey, curGen, nextRev, now);
      }

      const updated = opened.db
        .prepare("SELECT * FROM session_memory_docs WHERE scope_key = ?")
        .get(resolved.scopeKey)!;
      return {
        ok: true,
        deduped: false,
        changedCount,
        skipped,
        snapshot: rowToSnapshot(resolved.scopeKey, updated),
      };
    });
  } finally {
    opened.db.close();
  }
}

export function setSessionMemoryMode(params: {
  scope: StoreScopeInput;
  mode: SessionMemoryMode;
  expectedRevision?: number;
  expectedGeneration?: number;
  baseDataDir?: string;
}): SessionMemoryApplyResult {
  const resolved = buildSessionMemoryScope(params.scope);
  if (!resolved.ok) return resolved;
  const opened = openSessionMemoryDb({ baseDataDir: params.baseDataDir, createIfMissing: true });
  if (!opened.ok) return opened;
  const now = new Date().toISOString();
  try {
    return withTransaction(opened.db, () => {
      const loaded = loadDocRow(opened.db, resolved.scope, resolved.scopeKey);
      if (!loaded.ok) return loaded;
      const curGen = loaded.row ? Number(loaded.row.generation) : loaded.tombstoneGen > 0 ? loaded.tombstoneGen + 1 : 1;
      const curRev = loaded.row ? Number(loaded.row.revision) : 0;
      if (params.expectedGeneration !== undefined && params.expectedGeneration !== curGen) {
        return { ok: false, code: "stale_generation", error: "Session memory generation changed." };
      }
      if (params.expectedRevision !== undefined && params.expectedRevision !== curRev) {
        return { ok: false, code: "conflict", error: "Session memory revision conflict." };
      }
      const nextRev = curRev + 1;
      const entriesJson = loaded.row ? String(loaded.row.entries_json) : "[]";
      opened.db
        .prepare(
          `INSERT INTO session_memory_docs (
            scope_key, owner_id, workspace_id, conversation_id, lineage_id,
            schema_version, revision, generation, mode, entries_json,
            last_turn_id, last_event_id, last_updated_at, last_projection_json, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL)
          ON CONFLICT(scope_key) DO UPDATE SET
            revision = excluded.revision,
            mode = excluded.mode,
            last_updated_at = excluded.last_updated_at`
        )
        .run(
          resolved.scopeKey,
          resolved.scope.ownerId,
          resolved.scope.workspaceId,
          resolved.scope.conversationId,
          resolved.scope.lineageId,
          SESSION_MEMORY_SCHEMA_VERSION,
          nextRev,
          curGen,
          params.mode,
          entriesJson,
          now
        );
      const updated = opened.db
        .prepare("SELECT * FROM session_memory_docs WHERE scope_key = ?")
        .get(resolved.scopeKey)!;
      return { ok: true, changedCount: 1, snapshot: rowToSnapshot(resolved.scopeKey, updated) };
    });
  } finally {
    opened.db.close();
  }
}

export function clearSessionMemory(params: {
  scope: StoreScopeInput;
  expectedGeneration?: number;
  reason?: string;
  baseDataDir?: string;
}): SessionMemoryApplyResult {
  const resolved = buildSessionMemoryScope(params.scope);
  if (!resolved.ok) return resolved;
  const opened = openSessionMemoryDb({ baseDataDir: params.baseDataDir, createIfMissing: true });
  if (!opened.ok) return opened;
  const now = new Date().toISOString();
  try {
    return withTransaction(opened.db, () => {
      const loaded = loadDocRow(opened.db, resolved.scope, resolved.scopeKey);
      if (!loaded.ok) return loaded;
      const curGen = loaded.row ? Number(loaded.row.generation) : loaded.tombstoneGen > 0 ? loaded.tombstoneGen + 1 : 1;
      if (params.expectedGeneration !== undefined && params.expectedGeneration !== curGen) {
        return { ok: false, code: "stale_generation", error: "Session memory generation changed." };
      }
      const nextGen = curGen + 1;
      const prevMode = loaded.row ? normalizeMode(loaded.row.mode) : "auto";
      opened.db.prepare("DELETE FROM session_memory_dedupe WHERE scope_key = ?").run(resolved.scopeKey);
      opened.db.prepare("DELETE FROM session_memory_docs WHERE scope_key = ?").run(resolved.scopeKey);
      opened.db
        .prepare(
          `INSERT INTO session_memory_tombstones (
            scope_key, owner_id, workspace_id, conversation_id, lineage_id, generation, deleted_at, reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(scope_key) DO UPDATE SET
            generation = excluded.generation,
            deleted_at = excluded.deleted_at,
            reason = excluded.reason`
        )
        .run(
          resolved.scopeKey,
          resolved.scope.ownerId,
          resolved.scope.workspaceId,
          resolved.scope.conversationId,
          resolved.scope.lineageId,
          curGen,
          now,
          params.reason ?? "clear_memory"
        );
      return {
        ok: true,
        changedCount: 1,
        snapshot: makeEmptySnapshot(resolved.scopeKey, { generation: nextGen, revision: 0, mode: prevMode }),
      };
    });
  } finally {
    opened.db.close();
  }
}

export function purgeSessionMemoryScope(params: {
  scope: StoreScopeInput;
  reason?: string;
  simulateFailure?: boolean;
  baseDataDir?: string;
}): { ok: boolean; queued?: boolean; error?: string } {
  const resolved = buildSessionMemoryScope(params.scope);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  const opened = openSessionMemoryDb({ baseDataDir: params.baseDataDir, createIfMissing: true });
  if (!opened.ok) return { ok: false, error: opened.error };
  const now = new Date().toISOString();
  try {
    return withTransaction(opened.db, () => {
      opened.db
        .prepare(
          `INSERT INTO session_memory_cleanup_queue (scope_key, reason, attempts, last_error, created_at, updated_at)
           VALUES (?, ?, 1, NULL, ?, ?)
           ON CONFLICT(scope_key) DO UPDATE SET attempts = attempts + 1, updated_at = excluded.updated_at`
        )
        .run(resolved.scopeKey, params.reason ?? "delete_chat", now, now);

      if (params.simulateFailure) {
        opened.db
          .prepare("UPDATE session_memory_cleanup_queue SET last_error = ? WHERE scope_key = ?")
          .run("simulated_cleanup_failure", resolved.scopeKey);
        return { ok: false, queued: true, error: "Cleanup deferred for retry." };
      }

      const loaded = loadDocRow(opened.db, resolved.scope, resolved.scopeKey);
      const curGen = loaded.ok && loaded.row ? Number(loaded.row.generation) : loaded.ok ? Math.max(loaded.tombstoneGen, 1) : 1;
      opened.db.prepare("DELETE FROM session_memory_dedupe WHERE scope_key = ?").run(resolved.scopeKey);
      opened.db.prepare("DELETE FROM session_memory_docs WHERE scope_key = ?").run(resolved.scopeKey);
      opened.db
        .prepare(
          `INSERT INTO session_memory_tombstones (
            scope_key, owner_id, workspace_id, conversation_id, lineage_id, generation, deleted_at, reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(scope_key) DO UPDATE SET
            generation = MAX(generation, excluded.generation),
            deleted_at = excluded.deleted_at,
            reason = excluded.reason`
        )
        .run(
          resolved.scopeKey,
          resolved.scope.ownerId,
          resolved.scope.workspaceId,
          resolved.scope.conversationId,
          resolved.scope.lineageId,
          curGen + 1,
          now,
          params.reason ?? "delete_chat"
        );
      opened.db.prepare("DELETE FROM session_memory_cleanup_queue WHERE scope_key = ?").run(resolved.scopeKey);
      return { ok: true };
    });
  } finally {
    opened.db.close();
  }
}

export function retryPendingSessionMemoryCleanups(baseDataDir?: string): {
  processed: number;
  remaining: number;
} {
  const dbPath = getSessionMemoryDbPath(baseDataDir);
  if (!fs.existsSync(dbPath)) return { processed: 0, remaining: 0 };
  const opened = openSessionMemoryDb({ baseDataDir, createIfMissing: true });
  if (!opened.ok) return { processed: 0, remaining: 0 };
  try {
    return withTransaction(opened.db, () => {
      const pending = opened.db
        .prepare("SELECT scope_key, reason FROM session_memory_cleanup_queue")
        .all();
      let processed = 0;
      const now = new Date().toISOString();
      for (const item of pending) {
        const key = String(item.scope_key);
        const existing = opened.db
          .prepare("SELECT owner_id, workspace_id, conversation_id, lineage_id, generation FROM session_memory_docs WHERE scope_key = ?")
          .get(key);
        opened.db.prepare("DELETE FROM session_memory_dedupe WHERE scope_key = ?").run(key);
        opened.db.prepare("DELETE FROM session_memory_docs WHERE scope_key = ?").run(key);
        if (existing) {
          opened.db
            .prepare(
              `INSERT INTO session_memory_tombstones (
                scope_key, owner_id, workspace_id, conversation_id, lineage_id, generation, deleted_at, reason
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(scope_key) DO UPDATE SET generation = MAX(generation, excluded.generation), deleted_at = excluded.deleted_at`
            )
            .run(
              key,
              String(existing.owner_id),
              String(existing.workspace_id),
              String(existing.conversation_id),
              String(existing.lineage_id),
              Number(existing.generation) + 1,
              now,
              String(item.reason ?? "retry_cleanup")
            );
        }
        opened.db.prepare("DELETE FROM session_memory_cleanup_queue WHERE scope_key = ?").run(key);
        processed += 1;
      }
      const left = opened.db
        .prepare("SELECT COUNT(*) AS cnt FROM session_memory_cleanup_queue")
        .get();
      return { processed, remaining: Number(left?.cnt ?? 0) };
    });
  } finally {
    opened.db.close();
  }
}

export function invalidateSessionMemoryEvidence(params: {
  scope: StoreScopeInput;
  snapshotId?: string;
  baseDataDir?: string;
}): SessionMemoryApplyResult {
  const resolved = buildSessionMemoryScope(params.scope);
  if (!resolved.ok) return resolved;
  const dbPath = getSessionMemoryDbPath(params.baseDataDir);
  if (!fs.existsSync(dbPath)) return { ok: true, changedCount: 0, snapshot: makeEmptySnapshot(resolved.scopeKey) };
  const opened = openSessionMemoryDb({ baseDataDir: params.baseDataDir, createIfMissing: true });
  if (!opened.ok) return opened;
  const now = new Date().toISOString();
  try {
    return withTransaction(opened.db, () => {
      const loaded = loadDocRow(opened.db, resolved.scope, resolved.scopeKey);
      if (!loaded.ok) return loaded;
      if (!loaded.row) return { ok: true, changedCount: 0, snapshot: makeEmptySnapshot(resolved.scopeKey) };
      const entries = parseEntriesJson(loaded.row.entries_json) ?? [];
      let changed = 0;
      for (const e of entries) {
        if (
          e.status === "active" &&
          e.source === "verified_tool" &&
          (!params.snapshotId || e.snapshotId === params.snapshotId)
        ) {
          e.status = "stale";
          e.updatedAt = now;
          changed += 1;
        }
      }
      if (changed === 0) {
        return { ok: true, changedCount: 0, snapshot: rowToSnapshot(resolved.scopeKey, loaded.row) };
      }
      const nextRev = Number(loaded.row.revision) + 1;
      opened.db
        .prepare("UPDATE session_memory_docs SET revision = ?, entries_json = ?, last_updated_at = ? WHERE scope_key = ?")
        .run(nextRev, JSON.stringify(entries), now, resolved.scopeKey);
      const updated = opened.db
        .prepare("SELECT * FROM session_memory_docs WHERE scope_key = ?")
        .get(resolved.scopeKey)!;
      return { ok: true, changedCount: changed, snapshot: rowToSnapshot(resolved.scopeKey, updated) };
    });
  } finally {
    opened.db.close();
  }
}

export function invalidateSessionMemoryByTurnIds(params: {
  scope: StoreScopeInput;
  removedTurnIds: string[];
  removedMessageIds?: string[];
  baseDataDir?: string;
}): SessionMemoryApplyResult {
  const resolved = buildSessionMemoryScope(params.scope);
  if (!resolved.ok) return resolved;
  const removedTurnSet = new Set(params.removedTurnIds.filter(Boolean));
  const removedMsgSet = new Set((params.removedMessageIds ?? []).filter(Boolean));
  if (removedTurnSet.size === 0 && removedMsgSet.size === 0) {
    return readSessionMemory(params.scope, params.baseDataDir);
  }
  const dbPath = getSessionMemoryDbPath(params.baseDataDir);
  if (!fs.existsSync(dbPath)) return { ok: true, changedCount: 0, snapshot: makeEmptySnapshot(resolved.scopeKey) };
  const opened = openSessionMemoryDb({ baseDataDir: params.baseDataDir, createIfMissing: true });
  if (!opened.ok) return opened;
  const now = new Date().toISOString();
  const isRemovedEntry = (e: SessionMemoryEntry): boolean =>
    Boolean(
      (e.sourceTurnId && removedTurnSet.has(e.sourceTurnId)) ||
        (e.sourceMessageId && removedMsgSet.has(e.sourceMessageId))
    );
  try {
    return withTransaction(opened.db, () => {
      const loaded = loadDocRow(opened.db, resolved.scope, resolved.scopeKey);
      if (!loaded.ok) return loaded;
      if (!loaded.row) return { ok: true, changedCount: 0, snapshot: makeEmptySnapshot(resolved.scopeKey) };
      const entries = parseEntriesJson(loaded.row.entries_json) ?? [];
      let changed = 0;
      const restoredIds = new Set<string>();
      for (const e of entries) {
        // Keep independent manual pins intact even across undo.
        if (e.source === "manual" && e.pinned) continue;
        if (e.status === "active" && isRemovedEntry(e)) {
          e.status = "superseded";
          e.updatedAt = now;
          changed += 1;
          if (e.replacesId) restoredIds.add(e.replacesId);
        }
      }
      for (const e of entries) {
        if (restoredIds.has(e.id) && e.status === "superseded" && !isRemovedEntry(e)) {
          e.status = "active";
          e.updatedAt = now;
        }
      }
      if (changed === 0) {
        return { ok: true, changedCount: 0, snapshot: rowToSnapshot(resolved.scopeKey, loaded.row) };
      }
      const nextRev = Number(loaded.row.revision) + 1;
      const nextGen = Number(loaded.row.generation) + 1;
      opened.db
        .prepare(
          "UPDATE session_memory_docs SET revision = ?, generation = ?, entries_json = ?, last_updated_at = ? WHERE scope_key = ?"
        )
        .run(nextRev, nextGen, JSON.stringify(entries), now, resolved.scopeKey);
      const updated = opened.db
        .prepare("SELECT * FROM session_memory_docs WHERE scope_key = ?")
        .get(resolved.scopeKey)!;
      return { ok: true, changedCount: changed, snapshot: rowToSnapshot(resolved.scopeKey, updated) };
    });
  } finally {
    opened.db.close();
  }
}

export function recordSessionMemoryProjectionMeta(params: {
  scope: StoreScopeInput;
  meta: SessionMemoryProjectionMeta;
  baseDataDir?: string;
}): void {
  const resolved = buildSessionMemoryScope(params.scope);
  if (!resolved.ok) return;
  const dbPath = getSessionMemoryDbPath(params.baseDataDir);
  if (!fs.existsSync(dbPath)) return;
  const opened = openSessionMemoryDb({ baseDataDir: params.baseDataDir, createIfMissing: true });
  if (!opened.ok) return;
  try {
    withTransaction(opened.db, () => {
      const loaded = loadDocRow(opened.db, resolved.scope, resolved.scopeKey);
      if (!loaded.ok || !loaded.row) return;
      opened.db
        .prepare("UPDATE session_memory_docs SET last_projection_json = ? WHERE scope_key = ?")
        .run(JSON.stringify(params.meta), resolved.scopeKey);
    });
  } finally {
    opened.db.close();
  }
}
