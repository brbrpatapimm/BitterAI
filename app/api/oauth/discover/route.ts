import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { discoverOAuthMetadata, deriveBrandIconUrl, deriveBrandNameFromUrl } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

const discoverSchema = z.object({
  resourceUrl: z.string().trim().min(1).max(2048),
  wwwAuthenticate: z.string().max(1024).optional(),
});

export async function POST(request: Request) {
  const auth = await resolveAuth();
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

  let wwwAuthenticate = parsed.data.wwwAuthenticate;
  if (!wwwAuthenticate) {
    // Lightweight probe: check whether the endpoint emits a 401 WWW-Authenticate challenge
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        const probe = await fetch(parsed.data.resourceUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "bitter-ai", version: "0.1.0" } },
          }),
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

  const result = await discoverOAuthMetadata(parsed.data.resourceUrl, { wwwAuthenticate });
  return NextResponse.json(
    {
      ...result,
      brandName: result.metadata?.brandName ?? deriveBrandNameFromUrl(parsed.data.resourceUrl),
      brandIconUrl: result.metadata?.brandIconUrl ?? deriveBrandIconUrl(parsed.data.resourceUrl),
    },
    { status: 200, headers: NO_STORE }
  );
}
