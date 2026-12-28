export const SESSION_MEMORY_DOC_ID = "session:memory" as const;
export const SESSION_MEMORY_DOC_NAME = "memory.md" as const;
export const SESSION_MEMORY_SCHEMA_VERSION = 1 as const;

export const MAX_SESSION_MEMORY_ENTRIES = 32;
export const MAX_SESSION_MEMORY_ENTRY_CODE_POINTS = 320;
export const MAX_SESSION_MEMORY_TOTAL_CODE_POINTS = 8_000;
export const MAX_SESSION_MEMORY_PROJECTION_CHARS = 600;
export const MAX_SESSION_MEMORY_TOPIC_KEY_LEN = 80;

export type SessionMemoryEntryKind = "decision" | "fact" | "note" | "correction";
export type SessionMemoryEntrySource = "user" | "manual" | "verified_tool";
export type SessionMemoryEntryStatus = "active" | "superseded" | "stale";
export type SessionMemoryMode = "manual" | "auto" | "off";

export type SessionMemoryErrorCode =
  | "unauthorized"
  | "not_found"
  | "conflict"
  | "validation_error"
  | "capacity"
  | "unavailable"
  | "unsafe_content"
  | "stale_generation"
  | "unsupported_runtime";

export interface SessionMemoryScope {
  ownerId: string;
  workspaceId: string;
  conversationId: string;
  lineageId: string;
}

export interface SessionMemoryEntry {
  id: string;
  kind: SessionMemoryEntryKind;
  topicKey: string;
  value: string;
  source: SessionMemoryEntrySource;
  sourceTurnId?: string;
  sourceMessageId?: string;
  receiptId?: string;
  snapshotId?: string;
  replacesId?: string;
  trackedPaths?: string[];
  status: SessionMemoryEntryStatus;
  pinned: boolean;
  updatedAt: string;
}

export interface SessionMemoryProjectionOmission {
  id: string;
  reason: string;
}

export interface SessionMemoryProjectionMeta {
  turnId: string;
  revision: number;
  generation: number;
  preparedAt: string;
  status: "prepared" | "not_measured";
  includedIds: string[];
  omitted: SessionMemoryProjectionOmission[];
  projectedChars: number;
}

export interface SessionMemoryDocument {
  schemaVersion: number;
  revision: number;
  generation: number;
  mode: SessionMemoryMode;
  entries: SessionMemoryEntry[];
  lastTurnId: string | null;
  lastUpdatedAt: string | null;
  lastProjection: SessionMemoryProjectionMeta | null;
}

export interface SessionMemorySnapshot extends SessionMemoryDocument {
  docId: typeof SESSION_MEMORY_DOC_ID;
  scopeKey: string;
  exists: boolean;
  available: boolean;
  activeCount: number;
  totalActiveCodePoints: number;
  unavailableReason?: string;
}

export type SessionMemoryMutationOp =
  | {
      type: "add";
      kind: SessionMemoryEntryKind;
      topicKey?: string;
      value: string;
      pinned?: boolean;
      replacesTopicKey?: string;
      alsoSupersedeTopicKeys?: string[];
      source?: SessionMemoryEntrySource;
      sourceTurnId?: string;
      sourceMessageId?: string;
      receiptId?: string;
      snapshotId?: string;
      trackedPaths?: string[];
    }
  | {
      type: "update";
      id: string;
      value?: string;
      kind?: SessionMemoryEntryKind;
      topicKey?: string;
      pinned?: boolean;
    }
  | {
      type: "pin";
      id: string;
      pinned: boolean;
    }
  | {
      type: "remove";
      id: string;
    };

export interface SessionMemoryApplyResult {
  ok: boolean;
  snapshot?: SessionMemorySnapshot;
  deduped?: boolean;
  changedCount?: number;
  skipped?: Array<{ topicKey?: string; reason: "capacity" | "unsafe_content" | "duplicate" | "invalid" }>;
  code?: SessionMemoryErrorCode;
  error?: string;
}

export interface SessionMemoryReadResult {
  ok: boolean;
  snapshot?: SessionMemorySnapshot;
  code?: SessionMemoryErrorCode;
  error?: string;
}

export function isSessionMemoryEnabled(): boolean {
  return process.env.BITTER_SESSION_MEMORY !== "0";
}

export function countCodePoints(text: string): number {
  return Array.from(text || "").length;
}

export function normalizeTopicKey(raw?: string, fallback?: string): string {
  const source = (raw || fallback || "general").trim().toLowerCase();
  const cleaned = source
    .replace(/[^a-z0-9:._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SESSION_MEMORY_TOPIC_KEY_LEN);
  return cleaned || "general";
}

export function formatSessionMemoryMarkdown(doc: Pick<SessionMemoryDocument, "entries" | "mode">): string {
  const active = doc.entries.filter((e) => e.status === "active");
  const decisions = active.filter((e) => e.kind === "decision" || e.kind === "correction");
  const evidence = active.filter((e) => e.kind === "fact" && e.source === "verified_tool");
  const notes = active.filter(
    (e) => e.kind === "note" || (e.kind === "fact" && e.source !== "verified_tool")
  );

  const lines: string[] = ["# Memory · This chat only"];
  if (doc.mode === "off") {
    lines.push("", "_Session memory is turned off for this chat._");
    return lines.join("\n");
  }
  if (active.length === 0) {
    lines.push("", "_No session memories recorded yet._");
    return lines.join("\n");
  }

  const pushSection = (title: string, items: SessionMemoryEntry[]) => {
    if (items.length === 0) return;
    lines.push("", `## ${title}`);
    for (const item of items) {
      const tags: string[] = [item.id];
      if (item.source === "verified_tool") tags.push("verified");
      else if (item.source === "user") tags.push("user");
      else tags.push("manual");
      if (item.pinned) tags.push("pinned");
      if (item.sourceTurnId) tags.push(item.sourceTurnId);
      lines.push(`- [${tags.join(" · ")}] ${item.value}`);
    }
  };

  pushSection("Active decisions", decisions);
  pushSection("Verified evidence", evidence);
  pushSection("Pinned & notes", notes);
  return lines.join("\n");
}
