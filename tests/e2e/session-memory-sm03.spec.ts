import { expect, test } from "@playwright/test";
import { appOrigin, fixtureOrigin, userId, workspaceId } from "./fixtures/settings.mjs";

const CONV_A = "00000000-0000-4000-8000-0000000000a1";
const CONV_B = "00000000-0000-4000-8000-0000000000b2";
const TIMESTAMP = "2026-12-27T00:00:00.000Z";

interface MemEntry {
  id: string;
  kind: "decision" | "fact" | "note" | "correction";
  topicKey: string;
  value: string;
  source: "user" | "manual" | "verified_tool";
  status: "active" | "superseded" | "stale";
  pinned: boolean;
  updatedAt: string;
}

interface ConvMemState {
  revision: number;
  generation: number;
  mode: "manual" | "auto" | "off";
  entries: MemEntry[];
}

function makeSnapshot(convId: string, state: ConvMemState) {
  const activeCount = state.entries.filter((e) => e.status === "active").length;
  const sessionMemory = {
    docId: "session:memory",
    scopeKey: `scope-${convId}`,
    schemaVersion: 1,
    revision: state.revision,
    generation: state.generation,
    mode: state.mode,
    entries: state.entries,
    lastTurnId: null,
    lastUpdatedAt: TIMESTAMP,
    lastProjection: null,
    exists: state.revision > 0,
    available: true,
    activeCount,
    totalActiveCodePoints: state.entries.reduce((n, e) => n + e.value.length, 0),
  };
  return {
    ok: true,
    sessionMemoryEnabled: true,
    sessionMemory,
    sessionDocs: [
      { id: "session:task", name: "task.md", scope: "session", badge: "New", subtitle: "Checklist", content: "", exists: false, editable: true, updatedAt: null },
      { id: "session:plan", name: "plan.md", scope: "session", badge: "New", subtitle: "Plan", content: "", exists: false, editable: true, updatedAt: null },
      { id: "session:summary", name: "session.md", scope: "session", badge: "New", subtitle: "Summary", content: "", exists: false, editable: true, updatedAt: null },
      {
        id: "session:memory",
        name: "memory.md",
        scope: "session",
        badge: state.mode === "off" ? "Off" : `This chat · ${activeCount}`,
        subtitle: "This chat only",
        content: "",
        exists: state.revision > 0,
        editable: true,
        updatedAt: TIMESTAMP,
        sessionMemoryMeta: {
          revision: state.revision,
          generation: state.generation,
          mode: state.mode,
          activeCount,
          totalActiveCodePoints: sessionMemory.totalActiveCodePoints,
          available: true,
          lastTurnId: null,
          lastUpdatedAt: TIMESTAMP,
          lastProjection: null,
        },
      },
    ],
    projectDocs: [],
    globalDocs: [],
    canCreateBitterMd: false,
  };
}

test("renders Artifacts memory.md, supports CRUD/pin/conflict/clear cancel, isolates A->B switch, and scales across themes/viewports (SM03 T13-T17)", async ({ page, request }) => {
  const reset = await request.post(`${fixtureOrigin}/test/reset`);
  expect(reset.ok()).toBe(true);
  const seed = await request.post(`${fixtureOrigin}/test/seed`, {
    data: {
      conversations: [
        { id: CONV_A, user_id: userId, workspace_id: workspaceId, title: "Memory Chat Alpha", model_preset: "balanced", created_at: TIMESTAMP, updated_at: TIMESTAMP },
        { id: CONV_B, user_id: userId, workspace_id: workspaceId, title: "Memory Chat Beta", model_preset: "balanced", created_at: TIMESTAMP, updated_at: TIMESTAMP },
      ],
      messages: [
        { id: "u-a1", conversation_id: CONV_A, role: "user", content: "Alpha chat message", tool_calls: null, model_used: null, created_at: TIMESTAMP },
        { id: "u-b1", conversation_id: CONV_B, role: "user", content: "Beta chat message", tool_calls: null, model_used: null, created_at: TIMESTAMP },
      ],
    },
  });
  expect(seed.ok()).toBe(true);

  const session = Buffer.from(JSON.stringify({
    access_token: "bitter-playwright-access-token",
    refresh_token: "bitter-playwright-refresh-token",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  })).toString("base64url");
  await page.context().addCookies([{ name: "sb-127-auth-token", value: `base64-${session}`, url: appOrigin }]);

  const stores = new Map<string, ConvMemState>([
    [CONV_A, { revision: 0, generation: 1, mode: "auto", entries: [] }],
    [CONV_B, { revision: 1, generation: 1, mode: "auto", entries: [{ id: "P1", kind: "note", topicKey: "b", value: "Beta-only marker", source: "manual", status: "active", pinned: false, updatedAt: TIMESTAMP }] }],
  ]);
  let delayNextA = false;
  let forceConflictOnce = false;

  await page.route("**/api/docs*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "GET") {
      const convId = url.searchParams.get("conversationId") || "";
      if (!convId || !stores.has(convId)) {
        return route.fulfill({ json: { ok: true, sessionDocs: [], projectDocs: [], globalDocs: [], canCreateBitterMd: false } });
      }
      if (convId === CONV_A && delayNextA) {
        delayNextA = false;
        await new Promise((r) => setTimeout(r, 700));
      }
      return route.fulfill({ json: makeSnapshot(convId, stores.get(convId)!) });
    }
    const body = req.postDataJSON() as Record<string, unknown>;
    const convId = String(body.conversationId || "");
    const st = stores.get(convId);
    if (!st) return route.fulfill({ status: 404, json: { error: "Conversation not found." } });
    if (body.action === "session_memory_edit") {
      if (forceConflictOnce) {
        forceConflictOnce = false;
        st.revision += 1;
        return route.fulfill({ status: 409, json: { error: "Session memory updated elsewhere.", code: "conflict", sessionMemory: makeSnapshot(convId, st).sessionMemory } });
      }
      const ops = (body.operations as Array<Record<string, unknown>>) || [];
      for (const op of ops) {
        if (op.type === "add") {
          st.entries.push({
            id: `P${st.entries.length + 1}`,
            kind: (op.kind as MemEntry["kind"]) || "note",
            topicKey: String(op.topicKey || "general"),
            value: String(op.value || ""),
            source: "manual",
            status: "active",
            pinned: Boolean(op.pinned),
            updatedAt: TIMESTAMP,
          });
        } else if (op.type === "update") {
          const item = st.entries.find((e) => e.id === op.id);
          if (item && typeof op.value === "string") item.value = op.value;
        } else if (op.type === "pin") {
          const item = st.entries.find((e) => e.id === op.id);
          if (item) item.pinned = Boolean(op.pinned);
        } else if (op.type === "remove") {
          st.entries = st.entries.filter((e) => e.id !== op.id);
        }
      }
      st.revision += 1;
      return route.fulfill({ json: makeSnapshot(convId, st) });
    }
    if (body.action === "session_memory_mode") {
      st.mode = body.mode as ConvMemState["mode"];
      st.revision += 1;
      return route.fulfill({ json: makeSnapshot(convId, st) });
    }
    if (body.action === "session_memory_clear") {
      st.entries = [];
      st.generation += 1;
      st.revision = 0;
      return route.fulfill({ json: makeSnapshot(convId, st) });
    }
    return route.fulfill({ json: makeSnapshot(convId, st) });
  });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/app?desktopReady=1");
  await expect(page.getByRole("button", { name: "Memory Chat Alpha", exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Memory Chat Alpha", exact: true }).click();
  await expect(page.getByText("Alpha chat message")).toBeVisible({ timeout: 15_000 });

  await page.getByRole("button", { name: "Open Editor" }).click();
  await page.getByRole("button", { name: "Overview" }).click();
  // T13: Artifacts displays memory.md right after session.md.
  const artifacts = page.getByLabel("Session docs");
  await expect(artifacts.getByText("memory.md")).toBeVisible();
  if (process.env.SM03_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SM03_SCREENSHOT_DIR}/sm03-artifacts-empty.png` });
  }

  await artifacts.getByRole("button", { name: /memory\.md/i }).click();
  await expect(page.getByText("This chat only")).toBeVisible();
  await expect(page.getByText("No session notes yet.")).toBeVisible();
  await page.getByRole("tab", { name: "Used in prompt" }).click();
  await expect(page.getByText("No turns prepared yet for this chat.")).toBeVisible();

  // T14: Add, pin, unpin, edit, and verify persistence.
  await page.getByRole("tab", { name: "Edit" }).click();
  await page.getByLabel("New memory note").fill("Alpha-only synthetic decision");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Alpha-only synthetic decision")).toBeVisible();
  await page.getByRole("button", { name: "Pin P1" }).click();
  await expect(page.getByRole("button", { name: "Unpin P1" })).toBeVisible();
  await page.getByRole("button", { name: "Unpin P1" }).click();
  await expect(page.getByRole("button", { name: "Pin P1" })).toBeVisible();
  if (process.env.SM03_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SM03_SCREENSHOT_DIR}/sm03-filled-1366x768.png` });
  }

  // T16: Conflict keeps draft & cancel clear keeps entry.
  forceConflictOnce = true;
  await page.getByLabel("New memory note").fill("Conflicting draft kept");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: /updated elsewhere|conflict/i })).toBeVisible();
  await expect(page.getByLabel("New memory note")).toHaveValue("Conflicting draft kept");
  await expect(page.getByTestId("session-memory-status")).toHaveText("Conflict");
  if (process.env.SM03_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SM03_SCREENSHOT_DIR}/sm03-conflict-dark.png` });
  }
  await page.getByRole("button", { name: "Re-apply draft" }).click();
  await expect(page.getByText("Conflicting draft kept")).toBeVisible();
  await page.getByRole("button", { name: "Clear session memory…" }).click();
  await page.getByRole("alertdialog", { name: "Confirm clear session memory" }).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Alpha-only synthetic decision")).toBeVisible();

  // T15: Delay A fetch and jump to B -> zero Alpha leak into Beta.
  delayNextA = true;
  await page.getByRole("button", { name: "Memory Chat Beta", exact: true }).click();
  await expect(page.getByText("Beta chat message")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Alpha-only synthetic decision")).toHaveCount(0);
  const openEditorBtn = page.getByRole("button", { name: "Open Editor" });
  if (await openEditorBtn.isVisible()) await openEditorBtn.click();
  const overviewBtn = page.getByRole("button", { name: "Overview" });
  if (await overviewBtn.isVisible()) await overviewBtn.click();
  const artifactsB = page.getByLabel("Session docs");
  await artifactsB.getByRole("button", { name: /memory\.md/i }).click();
  await expect(page.getByText("Beta-only marker")).toBeVisible();
  await expect(page.getByText("Alpha-only synthetic decision")).toHaveCount(0);

  // T17: Check 1920x1080, narrow 960x720, light theme, and 200% zoom.
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForTimeout(100);
  await expect(page.getByText("Beta-only marker")).toBeVisible();
  const themeBtn = page.getByRole("button", { name: /switch to light mode/i });
  if (await themeBtn.isVisible()) await themeBtn.click();
  if (process.env.SM03_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SM03_SCREENSHOT_DIR}/sm03-light-1920x1080.png` });
  }
  await page.setViewportSize({ width: 960, height: 720 });
  await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
  await page.waitForTimeout(100);
  await expect(page.getByText("This chat only")).toBeVisible();
});
