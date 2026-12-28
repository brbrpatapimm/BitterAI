import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  deriveBrandIconUrl,
  deriveBrandNameFromUrl,
  discoverOAuthMetadata,
  validateOAuthUrl,
} from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

const discoverSchema = z.object({
  resourceUrl: z.string().trim().min(1).max(2048),
  wwwAuthenticate: z.string().max(1024).optional(),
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

  const parsed = discoverSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "Provide a valid resourceUrl." },
      { status: 400, headers: NO_STORE }
    );
  }

  const urlCheck = validateOAuthUrl(parsed.data.resourceUrl, { allowLoopbackHttp: true });
  if (!urlCheck.ok || !urlCheck.url) {
    return NextResponse.json(
      { ok: false, error: urlCheck.error || "Invalid resourceUrl." },
      { status: 400, headers: NO_STORE }
    );
  }

  const safeResourceUrl = urlCheck.url.toString();
  let wwwAuthenticate = parsed.data.wwwAuthenticate;
  if (!wwwAuthenticate) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        const probe = await fetch(safeResourceUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "bitter-ai", version: "0.1.0" } },
          }),
          redirect: "error",
          signal: controller.signal,
          cache: "no-store",
        });
        if (probe.status === 401) {
          wwwAuthenticate = probe.headers.get("www-authenticate") ?? undefined;
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Non-fatal; proceed directly to .well-known discovery
    }
  }

  const result = await discoverOAuthMetadata(safeResourceUrl, { wwwAuthenticate });
  return NextResponse.json(
    {
      ...result,
      brandName: result.metadata?.brandName ?? deriveBrandNameFromUrl(safeResourceUrl),
      brandIconUrl: result.metadata?.brandIconUrl ?? deriveBrandIconUrl(safeResourceUrl),
    },
    { status: 200, headers: NO_STORE }
  );
}
