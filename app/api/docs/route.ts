import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  createStarterBitterMd,
  CUSTOM_SESSION_DOC_PREFIX,
  deleteCustomSessionDoc,
  listManagedDocs,
  MAX_MANAGED_DOC_CHARS,
  renameLegacyCustomMemoryDoc,
  saveManagedDoc,
  toggleSessionTaskItem,
} from "@/lib/session-docs";
import {
  mapSessionMemoryErrorStatus,
  verifyConversationScopeForSessionMemory,
} from "@/lib/session-memory/service";
import { applySessionMemoryOps, clearSessionMemory, setSessionMemoryMode } from "@/lib/session-memory/store";
import { isSessionMemoryEnabled, SESSION_MEMORY_DOC_ID } from "@/lib/session-memory/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

const sessionMemoryOpSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("add"),
      kind: z.enum(["decision", "fact", "note", "correction"]),
      topicKey: z.string().trim().max(80).optional(),
      value: z.string().max(2000),
      pinned: z.boolean().optional(),
      replacesTopicKey: z.string().trim().max(80).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("update"),
      id: z.string().trim().min(1).max(40),
      value: z.string().max(2000).optional(),
      kind: z.enum(["decision", "fact", "note", "correction"]).optional(),
      topicKey: z.string().trim().max(80).optional(),
      pinned: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("pin"),
      id: z.string().trim().min(1).max(40),
      pinned: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("remove"),
      id: z.string().trim().min(1).max(40),
    })
    .strict(),
]);

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    docId: z.string().trim().min(1).max(80),
    content: z.string().max(MAX_MANAGED_DOC_CHARS),
    conversationId: z.string().trim().max(128).optional(),
    cwd: z.string().trim().max(512).optional(),
  }),
  z.object({
    action: z.literal("delete_session_doc"),
    docId: z.string().trim().min(1).max(80),
    conversationId: z.string().trim().min(1).max(128),
    cwd: z.string().trim().max(512).optional(),
  }),
  z.object({
    action: z.literal("toggle_task"),
    conversationId: z.string().trim().min(1).max(128),
    taskIndex: z.number().int().min(0).max(200),
    cwd: z.string().trim().max(512).optional(),
  }),
  z.object({
    action: z.literal("create_project_bitter_md"),
    conversationId: z.string().trim().max(128).optional(),
    cwd: z.string().trim().min(1).max(512),
  }),
  z
    .object({
      action: z.literal("session_memory_edit"),
      conversationId: z.string().trim().min(1).max(128),
      expectedRevision: z.number().int().min(0),
      expectedGeneration: z.number().int().min(1),
      operations: z.array(sessionMemoryOpSchema).min(1).max(32),
      cwd: z.string().trim().max(512).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("session_memory_clear"),
      conversationId: z.string().trim().min(1).max(128),
      expectedGeneration: z.number().int().min(1),
      cwd: z.string().trim().max(512).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("session_memory_mode"),
      conversationId: z.string().trim().min(1).max(128),
      mode: z.enum(["manual", "auto", "off"]),
      expectedRevision: z.number().int().min(0),
      expectedGeneration: z.number().int().min(1),
      cwd: z.string().trim().max(512).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("rename_legacy_memory"),
      conversationId: z.string().trim().min(1).max(128),
      newName: z.string().trim().min(1).max(80),
      cwd: z.string().trim().max(512).optional(),
    })
    .strict(),
]);

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return jsonNoStore({ error: "Unauthorized" }, 401);
  }

  const { searchParams } = new URL(request.url);
  const conversationId = searchParams.get("conversationId")?.trim() || undefined;
  const rawCwd = searchParams.get("cwd")?.trim() || undefined;
  const cwd = isLocalDesktopRuntime() ? rawCwd : undefined;

  if (conversationId && isSessionMemoryEnabled()) {
    const verified = await verifyConversationScopeForSessionMemory(auth, conversationId);
    if (!verified.ok) {
      return jsonNoStore({ error: verified.error }, verified.status);
    }
    return jsonNoStore(
      listManagedDocs({
        conversationId,
        cwd,
        sessionMemoryScope: verified.scope,
      })
    );
  }

  return jsonNoStore(listManagedDocs({ conversationId, cwd }));
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return jsonNoStore({ error: "Unauthorized" }, 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonNoStore({ error: "Invalid JSON body." }, 400);
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid docs action payload." }, 400);
  }

  const data = parsed.data;
  const safeCwd = isLocalDesktopRuntime() ? data.cwd : undefined;

  if (
    data.action === "session_memory_edit" ||
    data.action === "session_memory_clear" ||
    data.action === "session_memory_mode"
  ) {
    if (!isSessionMemoryEnabled()) {
      return jsonNoStore({ error: "Session memory feature is disabled." }, 404);
    }
    const verified = await verifyConversationScopeForSessionMemory(auth, data.conversationId);
    if (!verified.ok) {
      return jsonNoStore({ error: verified.error }, verified.status);
    }
    const res =
      data.action === "session_memory_edit"
        ? applySessionMemoryOps({
            scope: verified.scope,
            origin: "manual",
            expectedRevision: data.expectedRevision,
            expectedGeneration: data.expectedGeneration,
            operations: data.operations,
          })
        : data.action === "session_memory_clear"
          ? clearSessionMemory({
              scope: verified.scope,
              expectedGeneration: data.expectedGeneration,
            })
          : setSessionMemoryMode({
              scope: verified.scope,
              mode: data.mode,
              expectedRevision: data.expectedRevision,
              expectedGeneration: data.expectedGeneration,
            });
    if (!res.ok) {
      return jsonNoStore(
        {
          error: res.error || "Session memory mutation rejected.",
          code: res.code,
          ...(res.snapshot ? { sessionMemory: res.snapshot } : {}),
        },
        mapSessionMemoryErrorStatus(res.code)
      );
    }
    const snapshot = listManagedDocs({
      conversationId: data.conversationId,
      cwd: safeCwd,
      sessionMemoryScope: verified.scope,
    });
    return jsonNoStore({ ...snapshot, sessionMemory: res.snapshot });
  }

  if (data.action === "rename_legacy_memory") {
    const verified = await verifyConversationScopeForSessionMemory(auth, data.conversationId);
    if (!verified.ok) {
      return jsonNoStore({ error: verified.error }, verified.status);
    }
    const renamed = renameLegacyCustomMemoryDoc(data.conversationId, data.newName);
    if (!renamed.ok) {
      return jsonNoStore({ error: renamed.error || "Failed to rename legacy memory.md." }, 400);
    }
    const snapshot = listManagedDocs({
      conversationId: data.conversationId,
      cwd: safeCwd,
      ...(isSessionMemoryEnabled() ? { sessionMemoryScope: verified.scope } : {}),
    });
    return jsonNoStore({ ...snapshot, renamedDocId: renamed.docId });
  }

  if (data.action === "toggle_task") {
    let sessionMemoryScope = undefined;
    if (isSessionMemoryEnabled()) {
      const verified = await verifyConversationScopeForSessionMemory(auth, data.conversationId);
      if (!verified.ok) {
        return jsonNoStore({ error: verified.error }, verified.status);
      }
      sessionMemoryScope = verified.scope;
    }
    const res = toggleSessionTaskItem(data.conversationId, data.taskIndex);
    if (!res.ok) {
      return jsonNoStore({ error: res.error || "Failed to toggle task." }, 400);
    }
    const snapshot = listManagedDocs({
      conversationId: data.conversationId,
      cwd: safeCwd,
      sessionMemoryScope,
    });
    return jsonNoStore({ ...snapshot, updatedContent: res.content });
  }

  if (data.action === "create_project_bitter_md") {
    if (!safeCwd) {
      return jsonNoStore({ error: "Local workspace access required." }, 403);
    }
    const created = createStarterBitterMd(safeCwd);
    if (!created.ok) {
      return jsonNoStore({ error: created.error || "Failed to create BITTER.md." }, 400);
    }
    let sessionMemoryScope = undefined;
    if (data.conversationId && isSessionMemoryEnabled()) {
      const verified = await verifyConversationScopeForSessionMemory(auth, data.conversationId);
      if (verified.ok) sessionMemoryScope = verified.scope;
    }
    const snapshot = listManagedDocs({
      conversationId: data.conversationId,
      cwd: safeCwd,
      sessionMemoryScope,
    });
    return jsonNoStore({ ...snapshot, createdDocId: created.docId });
  }

  if (data.action === "delete_session_doc") {
    if (!data.docId.startsWith(CUSTOM_SESSION_DOC_PREFIX)) {
      return jsonNoStore({ error: "Only custom session docs can be deleted." }, 400);
    }
    let sessionMemoryScope = undefined;
    if (isSessionMemoryEnabled()) {
      const verified = await verifyConversationScopeForSessionMemory(auth, data.conversationId);
      if (!verified.ok) {
        return jsonNoStore({ error: verified.error }, verified.status);
      }
      sessionMemoryScope = verified.scope;
    }
    const deleted = deleteCustomSessionDoc(
      data.conversationId,
      data.docId.slice(CUSTOM_SESSION_DOC_PREFIX.length)
    );
    if (!deleted.ok) {
      return jsonNoStore({ error: deleted.error || "Failed to delete document." }, 400);
    }
    const snapshot = listManagedDocs({
      conversationId: data.conversationId,
      cwd: safeCwd,
      sessionMemoryScope,
    });
    return jsonNoStore(snapshot);
  }

  // action === "save"
  if (data.docId === SESSION_MEMORY_DOC_ID) {
    return jsonNoStore(
      { error: "Use session_memory_edit to modify session:memory." },
      400
    );
  }
  if (data.docId.startsWith("project:") && !safeCwd) {
    return jsonNoStore({ error: "Local workspace access required." }, 403);
  }
  if (data.docId.startsWith("global:") && !isLocalDesktopRuntime()) {
    return jsonNoStore({ error: "Local desktop runtime required." }, 403);
  }
  let sessionMemoryScope = undefined;
  if (data.conversationId && isSessionMemoryEnabled()) {
    const verified = await verifyConversationScopeForSessionMemory(auth, data.conversationId);
    if (!verified.ok) {
      return jsonNoStore({ error: verified.error }, verified.status);
    }
    sessionMemoryScope = verified.scope;
  }

  const saved = saveManagedDoc({
    docId: data.docId,
    content: data.content,
    conversationId: data.conversationId,
    cwd: safeCwd,
  });
  if (!saved.ok) {
    return jsonNoStore({ error: saved.error || "Failed to save document." }, 400);
  }

  const snapshot = listManagedDocs({
    conversationId: data.conversationId,
    cwd: safeCwd,
    sessionMemoryScope,
  });
  return jsonNoStore({ ...snapshot, updatedContent: saved.content });
}
