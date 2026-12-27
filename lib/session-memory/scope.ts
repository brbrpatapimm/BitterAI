import crypto from "node:crypto";
import type { SessionMemoryErrorCode, SessionMemoryScope } from "./types";

export const NO_WORKSPACE_NAMESPACE = "no-workspace";
export const DEFAULT_LINEAGE_ID = "root";

const DISALLOWED_SHARED_OWNERS = new Set(["local", "anonymous", "default", "global", "system"]);

export type ResolvedSessionMemoryScopeResult =
  | { ok: true; scope: SessionMemoryScope; scopeKey: string }
  | { ok: false; code: SessionMemoryErrorCode; error: string };

/**
 * Validates and derives a collision-free scope key strictly from server-verified identity.
 * Shared fallback owners such as "local" are intentionally rejected.
 */
export function buildSessionMemoryScope(input: {
  ownerId?: string | null;
  workspaceId?: string | null;
  conversationId?: string | null;
  lineageId?: string | null;
}): ResolvedSessionMemoryScopeResult {
  const ownerId = typeof input.ownerId === "string" ? input.ownerId.trim() : "";
  const conversationId =
    typeof input.conversationId === "string" ? input.conversationId.trim() : "";
  const rawWorkspace =
    typeof input.workspaceId === "string" ? input.workspaceId.trim() : "";
  const rawLineage =
    typeof input.lineageId === "string" ? input.lineageId.trim() : "";

  if (!ownerId || DISALLOWED_SHARED_OWNERS.has(ownerId.toLowerCase())) {
    return {
      ok: false,
      code: "unauthorized",
      error: "Verified owner identity is required for session memory.",
    };
  }
  if (!conversationId) {
    return {
      ok: false,
      code: "validation_error",
      error: "Conversation ID is required for session memory.",
    };
  }

  const scope: SessionMemoryScope = {
    ownerId,
    workspaceId: rawWorkspace || NO_WORKSPACE_NAMESPACE,
    conversationId,
    lineageId: rawLineage || DEFAULT_LINEAGE_ID,
  };

  // Length-framed tuple hash prevents prefix/truncation collisions across arbitrary IDs.
  const payload = JSON.stringify([
    scope.ownerId.length,
    scope.ownerId,
    scope.workspaceId.length,
    scope.workspaceId,
    scope.conversationId.length,
    scope.conversationId,
    scope.lineageId.length,
    scope.lineageId,
  ]);
  const scopeKey = crypto.createHash("sha256").update(payload, "utf8").digest("hex");

  return { ok: true, scope, scopeKey };
}

export function scopeMatchesRow(
  scope: SessionMemoryScope,
  row: Record<string, unknown>
): boolean {
  return (
    row.owner_id === scope.ownerId &&
    row.workspace_id === scope.workspaceId &&
    row.conversation_id === scope.conversationId &&
    row.lineage_id === scope.lineageId
  );
}
