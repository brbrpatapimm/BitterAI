import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDynamicSessionDocsBlock,
  getManagedSessionDocPath,
  listManagedDocs,
  readCustomSessionDoc,
  sanitizeCustomSessionDocFileName,
  saveManagedDoc,
  writeCustomSessionDoc,
} from "@/lib/session-docs";
import { handleManageSessionDoc } from "@/lib/chat/tools/workspace-tools";
import { SESSION_MEMORY_DOC_ID, MAX_SESSION_MEMORY_ENTRY_CODE_POINTS } from "@/lib/session-memory/types";

const mockedAuth = vi.hoisted(() => ({ current: null as unknown }));
const ownedRows = vi.hoisted(() => new Map<string, { id: string; user_id: string; workspace_id: string | null }>());

vi.mock("@/lib/auth", () => ({
  resolveAuth: async () => mockedAuth.current,
}));

vi.mock("@/lib/local-fs", () => ({
  isLocalDesktopRuntime: () => true,
}));

import { GET, POST } from "@/app/api/docs/route";

function setAuth(userId: string | null) {
  if (!userId) {
    mockedAuth.current = null;
    return;
  }
  mockedAuth.current = {
    userId,
    email: `${userId}@example.invalid`,
    via: "session",
    db: {
      from: (table: string) => {
        if (table !== "conversations") throw new Error(`unexpected table ${table}`);
        let idFilter = "";
        let userFilter = "";
        const chain = {
          select: () => chain,
          eq: (col: string, val: string) => {
            if (col === "id") idFilter = val;
            if (col === "user_id") userFilter = val;
            return chain;
          },
          maybeSingle: async () => {
            const row = ownedRows.get(idFilter);
            if (!row || row.user_id !== userFilter) return { data: null, error: null };
            return { data: { id: row.id, workspace_id: row.workspace_id }, error: null };
          },
        };
        return chain;
      },
    },
  };
}

function makePost(body: Record<string, unknown>) {
  return new Request("http://127.0.0.1:3000/api/docs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("SM02: Artifacts integration, legacy custom memory.md, and /api/docs security (T07-T12)", () => {
  let tmpRoot = "";
  let dataDir = "";

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sm02-"));
    dataDir = path.join(tmpRoot, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    process.env.BITTER_DATA_DIR = dataDir;
    process.env.BITTER_SESSION_MEMORY = "1";
    ownedRows.clear();
    ownedRows.set("conv-a", { id: "conv-a", user_id: "owner-a", workspace_id: "ws-1" });
    ownedRows.set("conv-b", { id: "conv-b", user_id: "owner-b", workspace_id: "ws-1" });
    setAuth("owner-a");
  });

  afterEach(() => {
    delete process.env.BITTER_DATA_DIR;
    delete process.env.BITTER_SESSION_MEMORY;
    setAuth(null);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("T07: rejects unauthenticated, foreign chat, and omits session memory when conversationId is absent", async () => {
    setAuth(null);
    const r401 = await GET(new Request("http://127.0.0.1:3000/api/docs?conversationId=conv-a"));
    expect(r401.status).toBe(401);
    expect(r401.headers.get("cache-control")).toBe("no-store");

    setAuth("owner-a");
    const rForeign = await GET(new Request("http://127.0.0.1:3000/api/docs?conversationId=conv-b"));
    expect(rForeign.status).toBe(404);

    const rEmpty = await GET(new Request("http://127.0.0.1:3000/api/docs"));
    expect(rEmpty.status).toBe(200);
    const emptyJson = (await rEmpty.json()) as { sessionDocs: unknown[]; sessionMemory?: unknown };
    expect(emptyJson.sessionDocs).toEqual([]);
    expect(emptyJson.sessionMemory).toBeNull();
  });

  it("T08: blocks foreign owner edit, clear, mode, and toggle_task mutations without leaking scope data", async () => {
    const createRes = await POST(
      makePost({
        action: "session_memory_edit",
        conversationId: "conv-a",
        expectedRevision: 0,
        expectedGeneration: 1,
        operations: [{ type: "add", kind: "decision", topicKey: "helper", value: "Private A decision" }],
      })
    );
    expect(createRes.status).toBe(200);

    setAuth("owner-b");
    for (const payload of [
      { action: "session_memory_edit", conversationId: "conv-a", expectedRevision: 1, expectedGeneration: 1, operations: [{ type: "add", kind: "note", value: "Intrusion" }] },
      { action: "session_memory_clear", conversationId: "conv-a", expectedGeneration: 1 },
      { action: "session_memory_mode", conversationId: "conv-a", mode: "off", expectedRevision: 1, expectedGeneration: 1 },
      { action: "toggle_task", conversationId: "conv-a", taskIndex: 0 },
    ]) {
      const r = await POST(makePost(payload));
      expect(r.status).toBe(404);
      expect(await r.text()).not.toContain("Private A decision");
    }
  });

  it("T09: isolates session:memory mutations from task.md, plan.md, session.md, and global:memory", async () => {
    const globalMemPath = path.join(dataDir, "memory", "curated", "MEMORY.md");
    fs.mkdirSync(path.dirname(globalMemPath), { recursive: true });
    fs.writeFileSync(globalMemPath, "Global durable rule\n", "utf8");
    fs.writeFileSync(getManagedSessionDocPath("conv-a", "task", dataDir), "- [ ] Keep task\n", "utf8");
    fs.writeFileSync(getManagedSessionDocPath("conv-a", "plan", dataDir), "# Keep plan\n", "utf8");
    fs.writeFileSync(getManagedSessionDocPath("conv-a", "session", dataDir), "Keep summary\n", "utf8");

    const editRes = await POST(
      makePost({
        action: "session_memory_edit",
        conversationId: "conv-a",
        expectedRevision: 0,
        expectedGeneration: 1,
        operations: [{ type: "add", kind: "note", value: "Session-only note" }],
      })
    );
    expect(editRes.status).toBe(200);
    const snap = (await editRes.json()) as { sessionDocs: Array<{ id: string; name: string }> };
    expect(snap.sessionDocs.slice(0, 4).map((d) => d.id)).toEqual([
      "session:task",
      "session:plan",
      "session:summary",
      SESSION_MEMORY_DOC_ID,
    ]);
    expect(fs.readFileSync(globalMemPath, "utf8")).toBe("Global durable rule\n");
    expect(fs.readFileSync(getManagedSessionDocPath("conv-a", "task", dataDir), "utf8")).toBe("- [ ] Keep task\n");
    expect(fs.readFileSync(getManagedSessionDocPath("conv-a", "plan", dataDir), "utf8")).toBe("# Keep plan\n");
    expect(fs.readFileSync(getManagedSessionDocPath("conv-a", "session", dataDir), "utf8")).toBe("Keep summary\n");
  });

  it("T10: preserves legacy custom memory.md/MEMORY.md as read/export/rename only and excludes from prompt index", async () => {
    const convDir = path.join(dataDir, "sessions", "conv-a");
    fs.mkdirSync(convDir, { recursive: true });
    fs.writeFileSync(path.join(convDir, "MEMORY.md"), "# Old Custom Memory\nKeep me safe.\n", "utf8");

    expect(sanitizeCustomSessionDocFileName("memory.md")).toBeNull();
    expect(sanitizeCustomSessionDocFileName("MEMORY.md")).toBeNull();
    expect(writeCustomSessionDoc("conv-a", "memory.md", "overwrite", dataDir).ok).toBe(false);

    const listed = listManagedDocs({
      conversationId: "conv-a",
      baseDataDir: dataDir,
      sessionMemoryScope: { ownerId: "owner-a", workspaceId: "ws-1", conversationId: "conv-a" },
    });
    const legacy = listed.sessionDocs.find((d) => d.legacyCustom);
    expect(legacy).toBeDefined();
    expect(legacy?.name).toBe("MEMORY.md · Legacy custom");
    expect(legacy?.editable).toBe(false);
    expect(legacy?.content).toContain("Keep me safe.");
    expect(listed.sessionMemory?.entries).toEqual([]);

    const dynBlock = buildDynamicSessionDocsBlock("conv-a", dataDir);
    expect(dynBlock).not.toContain("Old Custom Memory");
    expect(dynBlock).not.toContain("MEMORY.md");

    const overwriteViaSave = saveManagedDoc({
      docId: "session:custom:memory.md",
      content: "nope",
      conversationId: "conv-a",
      baseDataDir: dataDir,
    });
    expect(overwriteViaSave.ok).toBe(false);

    const readLegacy = readCustomSessionDoc("conv-a", "MEMORY.md", dataDir);
    expect(readLegacy.ok).toBe(true);
    expect(readLegacy.legacyCustom).toBe(true);

    const renameRes = await POST(
      makePost({
        action: "rename_legacy_memory",
        conversationId: "conv-a",
        newName: "legacy-notes.md",
      })
    );
    expect(renameRes.status).toBe(200);
    expect(fs.existsSync(path.join(convDir, "legacy-notes.md"))).toBe(true);
    expect(fs.existsSync(path.join(convDir, "MEMORY.md"))).toBe(false);
  });

  it("T11: rejects generic save, manage_session_doc writes, and client-spoofed verified provenance", async () => {
    const genericSave = await POST(
      makePost({
        action: "save",
        docId: SESSION_MEMORY_DOC_ID,
        content: "bypass",
        conversationId: "conv-a",
      })
    );
    expect(genericSave.status).toBe(400);

    const spoofed = await POST(
      makePost({
        action: "session_memory_edit",
        conversationId: "conv-a",
        expectedRevision: 0,
        expectedGeneration: 1,
        operations: [{ type: "add", kind: "fact", value: "Fake verified", source: "verified_tool", receiptId: "fake" }],
      })
    );
    expect(spoofed.status).toBe(400);

    const chatMessages: Array<{ role: string; content: string; tool_call_id: string }> = [];
    handleManageSessionDoc({
      args: { action: "write", name: "memory.md", content: "illegal" },
      activeConversationId: "conv-a",
      send: (() => {}) as never,
      chatMessages: chatMessages as never,
      call: { id: "c1", name: "manage_session_doc", arguments: "{}" },
      toolTurn: { hadSessionDocWrite: false } as never,
    } as never);
    const toolPayload = JSON.parse(chatMessages[0]!.content) as { ok: boolean; error?: string };
    expect(toolPayload.ok).toBe(false);
    expect(toolPayload.error).toMatch(/cannot be modified/i);
  });

  it("T12: returns 409 on stale revision and 422 on overlong entry without losing pinned entries", async () => {
    const r1 = await POST(
      makePost({
        action: "session_memory_edit",
        conversationId: "conv-a",
        expectedRevision: 0,
        expectedGeneration: 1,
        operations: [{ type: "add", kind: "note", value: "Keep pin", pinned: true }],
      })
    );
    expect(r1.status).toBe(200);

    const stale = await POST(
      makePost({
        action: "session_memory_edit",
        conversationId: "conv-a",
        expectedRevision: 0,
        expectedGeneration: 1,
        operations: [{ type: "add", kind: "note", value: "Stale edit" }],
      })
    );
    expect(stale.status).toBe(409);

    const tooLong = await POST(
      makePost({
        action: "session_memory_edit",
        conversationId: "conv-a",
        expectedRevision: 1,
        expectedGeneration: 1,
        operations: [{ type: "add", kind: "note", value: "z".repeat(MAX_SESSION_MEMORY_ENTRY_CODE_POINTS + 10) }],
      })
    );
    expect(tooLong.status).toBe(422);

    const after = await GET(new Request("http://127.0.0.1:3000/api/docs?conversationId=conv-a"));
    const afterJson = (await after.json()) as { sessionMemory: { entries: Array<{ value: string; pinned: boolean }> } };
    expect(afterJson.sessionMemory.entries).toHaveLength(1);
    expect(afterJson.sessionMemory.entries[0]?.value).toBe("Keep pin");
    expect(afterJson.sessionMemory.entries[0]?.pinned).toBe(true);
  });
});
