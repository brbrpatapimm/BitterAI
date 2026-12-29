import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import {
  detectInstalledBrowsers,
  SUPPORTED_BROWSER_IDS,
  type BrowserId,
} from "@/lib/browser/browser-catalog";
import {
  closeMirrorTab,
  connectIsolatedBrowser,
  connectSyncedBrowser,
  createMirrorTab,
  disconnectVirtualBrowser,
  dispatchMirrorInput,
  getVirtualBrowserSnapshot,
  mirrorHistoryAction,
  navigateMirrorTab,
  selectMirrorTab,
} from "@/lib/browser/live-mirror";
import {
  setMirrorControlMode,
  stopAiBrowserControl,
} from "@/lib/browser/live-mirror-state";
import { isLocalDesktopRuntime } from "@/lib/local-fs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const browserIdSchema = z.enum(SUPPORTED_BROWSER_IDS);

const postActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sync"), browserId: browserIdSchema }),
  z.object({
    action: z.literal("launch_isolated"),
    preferredBrowserId: browserIdSchema.optional(),
  }),
  z.object({ action: z.literal("disconnect") }),
  z.object({ action: z.literal("refresh_tabs") }),
  z.object({ action: z.literal("select_tab"), tabId: z.string().min(1).max(200) }),
  z.object({ action: z.literal("new_tab"), url: z.string().max(2048).optional() }),
  z.object({ action: z.literal("close_tab"), tabId: z.string().min(1).max(200) }),
  z.object({ action: z.literal("navigate"), url: z.string().min(1).max(2048) }),
  z.object({ action: z.literal("history"), direction: z.enum(["back", "forward", "reload"]) }),
  z.object({
    action: z.literal("set_control_mode"),
    mode: z.enum(["ai", "manual"]),
  }),
  z.object({ action: z.literal("stop_ai") }),
  z.object({
    action: z.literal("input"),
    event: z.discriminatedUnion("kind", [
      z.object({
        kind: z.enum(["click", "double_click", "right_click", "move"]),
        x: z.number().finite().min(0).max(10_000),
        y: z.number().finite().min(0).max(10_000),
      }),
      z.object({
        kind: z.literal("wheel"),
        x: z.number().finite().min(0).max(10_000),
        y: z.number().finite().min(0).max(10_000),
        deltaX: z.number().finite().min(-5_000).max(5_000),
        deltaY: z.number().finite().min(-5_000).max(5_000),
      }),
      z.object({
        kind: z.literal("key"),
        key: z.string().min(1).max(40),
      }),
      z.object({
        kind: z.literal("text"),
        text: z.string().min(1).max(2_000),
      }),
    ]),
  }),
]);

async function authorizeDesktop(request: Request): Promise<NextResponse | null> {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json(
      { error: "Virtual Browser requires local desktop mode." },
      { status: 403 }
    );
  }
  return null;
}

export async function GET(request: Request) {
  const denied = await authorizeDesktop(request);
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const includeFrame = searchParams.get("frame") === "1";
  const includeInstalled = searchParams.get("installed") !== "0";
  const forceRefreshTabs = searchParams.get("refresh") === "1";

  const [snapshot, installedBrowsers] = await Promise.all([
    getVirtualBrowserSnapshot({ includeFrame, forceRefreshTabs }),
    includeInstalled ? detectInstalledBrowsers() : Promise.resolve(undefined),
  ]);

  return NextResponse.json({
    ok: true,
    snapshot,
    ...(installedBrowsers !== undefined
      ? {
          installedBrowsers: installedBrowsers.map((b) => ({
            id: b.id,
            name: b.name,
            running: b.running,
            status: b.status,
          })),
        }
      : {}),
  });
}

async function handleAction(
  parsed: z.infer<typeof postActionSchema>
): Promise<{ ok: boolean; error?: string; snapshot?: unknown; tabId?: string }> {
  switch (parsed.action) {
    case "sync": {
      const res = await connectSyncedBrowser(parsed.browserId as BrowserId);
      return res.ok ? { ok: true, snapshot: res.snapshot } : { ok: false, error: res.error };
    }
    case "launch_isolated": {
      const res = await connectIsolatedBrowser(parsed.preferredBrowserId as BrowserId | undefined);
      return res.ok ? { ok: true, snapshot: res.snapshot } : { ok: false, error: res.error };
    }
    case "disconnect": {
      const snapshot = disconnectVirtualBrowser();
      return { ok: true, snapshot };
    }
    case "refresh_tabs": {
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: true, forceRefreshTabs: true });
      return { ok: true, snapshot };
    }
    case "select_tab": {
      const res = await selectMirrorTab(parsed.tabId);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: true, forceRefreshTabs: false });
      return { ok: true, snapshot };
    }
    case "new_tab": {
      const res = await createMirrorTab(parsed.url);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: true, forceRefreshTabs: true });
      return { ok: true, tabId: res.tabId, snapshot };
    }
    case "close_tab": {
      const res = await closeMirrorTab(parsed.tabId);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: true, forceRefreshTabs: true });
      return { ok: true, snapshot };
    }
    case "navigate": {
      const res = await navigateMirrorTab(parsed.url);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: true, forceRefreshTabs: true });
      return { ok: true, snapshot };
    }
    case "history": {
      const res = await mirrorHistoryAction(parsed.direction);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: true, forceRefreshTabs: true });
      return { ok: true, snapshot };
    }
    case "set_control_mode": {
      setMirrorControlMode(parsed.mode);
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false });
      return { ok: true, snapshot };
    }
    case "stop_ai": {
      stopAiBrowserControl();
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false });
      return { ok: true, snapshot };
    }
    case "input": {
      const res = await dispatchMirrorInput(parsed.event);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: true, forceRefreshTabs: false });
      return { ok: true, snapshot };
    }
  }
}

export async function POST(request: Request) {
  const denied = await authorizeDesktop(request);
  if (denied) return denied;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = postActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message || "Invalid request payload." },
      { status: 400 }
    );
  }

  const result = await handleAction(parsed.data);
  if (!result.ok) {
    return NextResponse.json(result, { status: 400 });
  }
  return NextResponse.json(result);
}
