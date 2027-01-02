import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import {
  detectInstalledBrowsers,
  SUPPORTED_BROWSER_IDS,
  type BrowserId,
} from "@/lib/browser/browser-catalog";
import {
  clearVirtualBrowserCookies,
  closeMirrorTab,
  connectIsolatedBrowser,
  createMirrorTab,
  disconnectVirtualBrowser,
  dispatchMirrorInput,
  getVirtualBrowserSnapshot,
  mirrorHistoryAction,
  navigateMirrorTab,
  resizeMirrorViewport,
  selectMirrorTab,
  syncCookiesIntoVirtualBrowser,
  syncNativeActiveTabByUrl,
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
  z.object({
    action: z.literal("start"),
    preferredBrowserId: browserIdSchema.optional(),
  }),
  z.object({
    action: z.literal("launch_isolated"),
    preferredBrowserId: browserIdSchema.optional(),
  }),
  z.object({
    action: z.literal("sync_cookies"),
    browserId: browserIdSchema,
    allowRelaunch: z.boolean().optional(),
  }),
  z.object({ action: z.literal("clear_cookies") }),
  z.object({
    action: z.literal("resize"),
    width: z.number().finite().min(320).max(2_560),
    height: z.number().finite().min(240).max(1_600),
  }),
  z.object({ action: z.literal("disconnect") }),
  z.object({ action: z.literal("refresh_tabs") }),
  z.object({ action: z.literal("select_tab"), tabId: z.string().min(1).max(200) }),
  z.object({ action: z.literal("sync_active_url"), url: z.string().min(1).max(2048) }),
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
        kind: z.enum(["click", "double_click", "right_click"]),
        x: z.number().finite().min(0).max(10_000),
        y: z.number().finite().min(0).max(10_000),
      }),
      z.object({
        kind: z.literal("move"),
        x: z.number().finite().min(0).max(10_000),
        y: z.number().finite().min(0).max(10_000),
        buttons: z.number().int().min(0).max(31).optional(),
      }),
      z.object({
        kind: z.enum(["mousedown", "mouseup"]),
        x: z.number().finite().min(0).max(10_000),
        y: z.number().finite().min(0).max(10_000),
        button: z.enum(["left", "right", "middle"]).optional(),
        clickCount: z.number().int().min(1).max(3).optional(),
        buttons: z.number().int().min(0).max(31).optional(),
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
  const autoStart = searchParams.get("autoStart") === "1";

  const [snapshot, installedBrowsers] = await Promise.all([
    getVirtualBrowserSnapshot({ includeFrame, forceRefreshTabs, autoStart }),
    includeInstalled ? detectInstalledBrowsers(forceRefreshTabs) : Promise.resolve(undefined),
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
): Promise<{
  ok: boolean;
  error?: string;
  snapshot?: unknown;
  tabId?: string;
  cookieSync?: unknown;
  needsRelaunch?: boolean;
  relaunchReason?: string;
  v20BlockedCount?: number;
  browserId?: string;
  browserName?: string;
  width?: number;
  height?: number;
}> {
  switch (parsed.action) {
    case "start":
    case "launch_isolated": {
      const res = await connectIsolatedBrowser(parsed.preferredBrowserId as BrowserId | undefined);
      return res.ok ? { ok: true, snapshot: res.snapshot } : { ok: false, error: res.error };
    }
    case "sync_cookies": {
      const res = await syncCookiesIntoVirtualBrowser(
        parsed.browserId as BrowserId,
        Boolean(parsed.allowRelaunch)
      );
      if (res.ok) {
        return { ok: true, cookieSync: res.result, snapshot: res.snapshot };
      }
      return {
        ok: false,
        error: res.result.error,
        needsRelaunch: res.result.needsRelaunch,
        relaunchReason: res.result.relaunchReason,
        v20BlockedCount: res.result.v20BlockedCount,
        browserId: res.result.browserId,
        browserName: res.result.browserName,
      };
    }
    case "clear_cookies": {
      const res = await clearVirtualBrowserCookies();
      return res.ok ? { ok: true, snapshot: res.snapshot } : { ok: false, error: res.error };
    }
    case "resize": {
      return resizeMirrorViewport(parsed.width, parsed.height);
    }
    case "disconnect": {
      const snapshot = disconnectVirtualBrowser();
      return { ok: true, snapshot };
    }
    case "refresh_tabs": {
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
      return { ok: true, snapshot };
    }
    case "select_tab": {
      const res = await selectMirrorTab(parsed.tabId);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: false });
      return { ok: true, snapshot };
    }
    case "sync_active_url": {
      return syncNativeActiveTabByUrl(parsed.url);
    }
    case "new_tab": {
      const res = await createMirrorTab(parsed.url);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
      return { ok: true, tabId: res.tabId, snapshot };
    }
    case "close_tab": {
      const res = await closeMirrorTab(parsed.tabId);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
      return { ok: true, snapshot };
    }
    case "navigate": {
      const res = await navigateMirrorTab(parsed.url);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
      return { ok: true, snapshot };
    }
    case "history": {
      const res = await mirrorHistoryAction(parsed.direction);
      if (!res.ok) return res;
      const snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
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
      // Fast-path: dispatch directly over pooled CDP WebSocket (<8ms); MJPEG screencast pushes updated frame!
      const res = await dispatchMirrorInput(parsed.event);
      return res.ok ? { ok: true } : res;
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
    // Return 200 for expected interactive confirmation prompts (e.g. v20 cookie relaunch choice)
    return NextResponse.json(result, { status: result.needsRelaunch ? 200 : 400 });
  }
  return NextResponse.json(result);
}
