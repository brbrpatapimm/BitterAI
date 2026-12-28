import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  getCompletedUniversalOAuthMap,
  getPendingUniversalOAuthMap,
  listPublicOAuthConnections,
} from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request) {
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json(
      { ok: false, error: "Local desktop mode required." },
      { status: 403, headers: NO_STORE }
    );
  }
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  }

  const url = new URL(request.url);
  const state = url.searchParams.get("state")?.trim();
  const connections = listPublicOAuthConnections();

  if (state) {
    const completed = getCompletedUniversalOAuthMap().get(state);
    if (completed) {
      const matched = completed.connectionId
        ? connections.find((c) => c.id === completed.connectionId) ?? null
        : null;
      return NextResponse.json(
        {
          ok: true,
          flowStatus: completed.status,
          connection: matched,
          error: completed.error ?? null,
          connections,
        },
        { status: 200, headers: NO_STORE }
      );
    }
    const pending = getPendingUniversalOAuthMap().has(state);
    return NextResponse.json(
      {
        ok: true,
        flowStatus: pending ? "pending" : "unknown",
        connection: null,
        error: null,
        connections,
      },
      { status: 200, headers: NO_STORE }
    );
  }

  return NextResponse.json(
    { ok: true, connections },
    { status: 200, headers: NO_STORE }
  );
}
