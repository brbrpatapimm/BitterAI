import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { resolveMirrorTabWsUrl } from "@/lib/browser/live-mirror";
import { createMjpegStreamForTab } from "@/lib/browser/screencast-stream";
import { isLocalDesktopRuntime } from "@/lib/local-fs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json(
      { error: "Virtual Browser stream requires local desktop mode." },
      { status: 403 }
    );
  }

  const { searchParams } = new URL(request.url);
  const requestedTabId = searchParams.get("tabId") || undefined;
  const wsUrl = await resolveMirrorTabWsUrl(requestedTabId);
  if (!wsUrl) {
    return NextResponse.json({ error: "No active browser tab available for streaming." }, { status: 404 });
  }

  const stream = createMjpegStreamForTab(wsUrl, request.signal);
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "multipart/x-mixed-replace; boundary=bitterframe",
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      Pragma: "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
