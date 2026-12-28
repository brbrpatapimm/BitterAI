import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { invalidateMcpToolsCache } from "@/lib/mcp-client";
import { readMcpServers } from "@/lib/mcp-store";
import {
  disconnectOAuthConnection,
  getOAuthConnection,
  listPublicOAuthConnections,
  normalizeResourceUrlForCompare,
} from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

const disconnectSchema = z.object({
  connectionId: z.string().trim().min(1).max(160),
});

export async function POST(request: Request) {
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

  const parsed = disconnectSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "connectionId is required." },
      { status: 400, headers: NO_STORE }
    );
  }

  const existing = getOAuthConnection(parsed.data.connectionId);
  const res = await disconnectOAuthConnection(parsed.data.connectionId);
  if (existing?.mcpServerId) {
    invalidateMcpToolsCache(existing.mcpServerId);
  }
  if (existing?.resourceUrl) {
    const targetNorm = normalizeResourceUrlForCompare(existing.resourceUrl);
    for (const srv of readMcpServers()) {
      if (srv.transport === "http" && normalizeResourceUrlForCompare(srv.url) === targetNorm) {
        invalidateMcpToolsCache(srv.id);
      }
    }
  }

  return NextResponse.json(
    {
      ok: true,
      deleted: res.deleted,
      connections: listPublicOAuthConnections(),
    },
    { status: 200, headers: NO_STORE }
  );
}
