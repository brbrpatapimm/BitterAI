import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { updateLocalSessionTitle } from "@/lib/local-sessions";
import { NO_WORKSPACE_NAMESPACE } from "@/lib/session-memory/scope";
import { purgeSessionMemoryScope } from "@/lib/session-memory/store";
import { isSessionMemoryEnabled } from "@/lib/session-memory/types";

const updateConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  model_preset: z.string().trim().min(1).max(120).optional(),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const { data: conv } = await auth.db
    .from("conversations")
    .select("id, workspace_id, title, model_preset, created_at, updated_at")
    .eq("id", id)
    .eq("user_id", auth.userId)
    .maybeSingle();

  if (!conv) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  const { data: messages, error } = await auth.db
    .from("messages")
    .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
    .eq("conversation_id", id)
    .order("created_at", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ conversation: conv, messages: messages ?? [] });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = updateConversationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
  }

  const { data, error } = await auth.db
    .from("conversations")
    .update({
      ...parsed.data,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("user_id", auth.userId)
    .select("id, workspace_id, title, model_preset, created_at, updated_at")
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  if (typeof data.title === "string" && data.title.trim()) {
    updateLocalSessionTitle(id, data.title);
  }

  return NextResponse.json({ conversation: data });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const { data: existingConv } = isSessionMemoryEnabled()
    ? await auth.db
        .from("conversations")
        .select("id, workspace_id")
        .eq("id", id)
        .eq("user_id", auth.userId)
        .maybeSingle()
    : { data: null };

  const { error } = await auth.db
    .from("conversations")
    .delete()
    .eq("id", id)
    .eq("user_id", auth.userId);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (isSessionMemoryEnabled() && existingConv) {
    purgeSessionMemoryScope({
      scope: {
        ownerId: auth.userId,
        workspaceId:
          typeof existingConv.workspace_id === "string" && existingConv.workspace_id.trim()
            ? existingConv.workspace_id.trim()
            : NO_WORKSPACE_NAMESPACE,
        conversationId: id,
        lineageId: "root",
      },
      reason: "delete_chat",
    });
  }

  return NextResponse.json({ ok: true });
}
