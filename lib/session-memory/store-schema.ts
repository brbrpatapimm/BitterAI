import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  isSqliteFileHeader,
  loadNodeSqliteBuiltin,
  readSqliteUserVersion,
  type SqliteDatabaseLike,
} from "@/lib/migration/sqlite-backup";
import {
  SESSION_MEMORY_DOC_ID,
  SESSION_MEMORY_SCHEMA_VERSION,
  countCodePoints,
  type SessionMemoryEntry,
  type SessionMemoryMode,
  type SessionMemoryProjectionMeta,
  type SessionMemorySnapshot,
} from "./types";

const DB_FILENAME = "session-memory.db";
const DB_SUBDIR = "session-memory";

export function getSessionMemoryDbPath(baseDataDir?: string): string {
  return path.join(baseDataDir ?? getBitterDataDir(), DB_SUBDIR, DB_FILENAME);
}

export function makeEmptySnapshot(
  scopeKey: string,
  overrides?: Partial<Pick<SessionMemorySnapshot, "generation" | "revision" | "mode" | "lastUpdatedAt">>
): SessionMemorySnapshot {
  return {
    docId: SESSION_MEMORY_DOC_ID,
    scopeKey,
    schemaVersion: SESSION_MEMORY_SCHEMA_VERSION,
    revision: overrides?.revision ?? 0,
    generation: overrides?.generation ?? 1,
    mode: overrides?.mode ?? "auto",
    entries: [],
    lastTurnId: null,
    lastUpdatedAt: overrides?.lastUpdatedAt ?? null,
    lastProjection: null,
    exists: false,
    available: true,
    activeCount: 0,
    totalActiveCodePoints: 0,
  };
}

export function finalizeSnapshotCounts(
  snapshot: Omit<SessionMemorySnapshot, "activeCount" | "totalActiveCodePoints">
): SessionMemorySnapshot {
  let activeCount = 0;
  let totalActiveCodePoints = 0;
  for (const entry of snapshot.entries) {
    if (entry.status === "active") {
      activeCount += 1;
      totalActiveCodePoints += countCodePoints(entry.value);
    }
  }
  return { ...snapshot, activeCount, totalActiveCodePoints };
}

export function parseEntriesJson(raw: unknown): SessionMemoryEntry[] | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    for (const item of parsed) {
      if (!item || typeof item !== "object") return null;
      const rec = item as Record<string, unknown>;
      if (typeof rec.id !== "string" || typeof rec.value !== "string" || typeof rec.status !== "string") {
        return null;
      }
    }
    return parsed as SessionMemoryEntry[];
  } catch {
    return null;
  }
}

export function parseProjectionMeta(raw: unknown): SessionMemoryProjectionMeta | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as SessionMemoryProjectionMeta;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function normalizeMode(raw: unknown): SessionMemoryMode {
  return raw === "manual" || raw === "off" || raw === "auto" ? raw : "auto";
}

function initSchema(db: SqliteDatabaseLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_memory_docs (
      scope_key TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      schema_version INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      generation INTEGER NOT NULL,
      mode TEXT NOT NULL,
      entries_json TEXT NOT NULL,
      last_turn_id TEXT,
      last_event_id TEXT,
      last_updated_at TEXT NOT NULL,
      last_projection_json TEXT,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS session_memory_dedupe (
      dedupe_key TEXT PRIMARY KEY,
      scope_key TEXT NOT NULL,
      generation INTEGER NOT NULL,
      applied_revision INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_memory_tombstones (
      scope_key TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      deleted_at TEXT NOT NULL,
      reason TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_memory_cleanup_queue (
      scope_key TEXT PRIMARY KEY,
      reason TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const version = readSqliteUserVersion(db);
  if (version === 0) {
    db.exec(`PRAGMA user_version = ${SESSION_MEMORY_SCHEMA_VERSION};`);
  }
}

export type OpenDbResult =
  | { ok: true; db: SqliteDatabaseLike }
  | { ok: false; code: "unavailable" | "unsupported_runtime"; error: string };

/**
 * Opens the session memory SQLite store safely.
 * Refuses to overwrite corrupt files or downgrade unknown future schemas.
 */
export function openSessionMemoryDb(params: {
  baseDataDir?: string;
  createIfMissing: boolean;
}): OpenDbResult {
  const dbPath = getSessionMemoryDbPath(params.baseDataDir);
  const exists = fs.existsSync(dbPath);
  if (!exists && !params.createIfMissing) {
    return { ok: false, code: "unavailable", error: "Session memory store does not exist." };
  }

  const sqlite = loadNodeSqliteBuiltin();
  if (!sqlite) {
    return {
      ok: false,
      code: "unsupported_runtime",
      error: "SQLite runtime is unavailable for session memory.",
    };
  }

  if (exists && !isSqliteFileHeader(dbPath)) {
    return {
      ok: false,
      code: "unavailable",
      error: "Session memory database header is invalid.",
    };
  }

  if (!exists) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  let db: SqliteDatabaseLike | null = null;
  try {
    db = params.createIfMissing
      ? new sqlite.DatabaseSync(dbPath)
      : new sqlite.DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 5000;");
    if (params.createIfMissing) {
      db.exec("PRAGMA journal_mode = WAL;");
    }
    const version = readSqliteUserVersion(db);
    if (version > SESSION_MEMORY_SCHEMA_VERSION) {
      db.close();
      return {
        ok: false,
        code: "unavailable",
        error: `Unsupported session memory schema version (${version}).`,
      };
    }
    if (exists) {
      const check = db.prepare("PRAGMA quick_check").get();
      const val = check ? String(Object.values(check)[0] ?? "") : "";
      if (val.toLowerCase() !== "ok") {
        db.close();
        return {
          ok: false,
          code: "unavailable",
          error: "Session memory database integrity check failed.",
        };
      }
    }
    if (params.createIfMissing) {
      initSchema(db);
    }
    return { ok: true, db };
  } catch {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
    return {
      ok: false,
      code: "unavailable",
      error: "Session memory database could not be opened.",
    };
  }
}

export function withTransaction<T>(db: SqliteDatabaseLike, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const out = fn();
    db.exec("COMMIT;");
    return out;
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}
