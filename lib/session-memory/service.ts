import "server-only";

import type { AuthContext } from "@/lib/auth";
import { NO_WORKSPACE_NAMESPACE } from "./scope";
import type { StoreScopeInput } from "./store";
import type { SessionMemoryErrorCode } from "./types";

export type VerifiedConversationScopeResult =
  | { ok: true; scope: StoreScopeInput; workspaceId: string }
  | { ok: false; status: 404 | 500; error: string };

/**
 * Verifies conversation ownership strictly via server auth and DB row lookup.
 * Never trusts workspaceId supplied by the client and never leaks foreign chat existence.
 */
export async function verifyConversationScopeForSessionMemory(
  auth: AuthContext,
  conversationId: string
): Promise<VerifiedConversationScopeResult> {
  const cleanId = (conversationId || "").trim();
  if (!cleanId) {
    return { ok: false, status: 404, error: "Conversation not found." };
  }
  const { data: conv, error } = await auth.db
    .from("conversations")
    .select("id, workspace_id")
    .eq("id", cleanId)
    .eq("user_id", auth.userId)
    .maybeSingle();

  if (error) {
    return { ok: false, status: 500, error: "Unable to verify conversation ownership." };
  }
  if (!conv || typeof conv.id !== "string") {
    return { ok: false, status: 404, error: "Conversation not found." };
  }
  const workspaceId =
    typeof conv.workspace_id === "string" && conv.workspace_id.trim()
      ? conv.workspace_id.trim()
      : NO_WORKSPACE_NAMESPACE;

  return {
    ok: true,
    workspaceId,
    scope: {
      ownerId: auth.userId,
      workspaceId,
      conversationId: conv.id,
      lineageId: "root",
    },
  };
}

export function mapSessionMemoryErrorStatus(code?: SessionMemoryErrorCode): number {
  switch (code) {
    case "unauthorized":
      return 401;
    case "not_found":
      return 404;
    case "conflict":
    case "stale_generation":
      return 409;
    case "validation_error":
    case "capacity":
    case "unsafe_content":
      return 422;
    case "unavailable":
    case "unsupported_runtime":
      return 503;
    default:
      return 400;
  }
}
