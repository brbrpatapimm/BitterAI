import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { startUniversalOAuthFlow } from "@/lib/oauth";
import { getTrustedOrigin } from "@/lib/request-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

const startSchema = z.object({
  resourceUrl: z.string().trim().min(1).max(2048),
  name: z.string().trim().max(120).optional(),
  kind: z.enum(["mcp", "provider", "custom"]).optional(),
  connectionId: z.string().trim().max(120).optional(),
  mcpServerId: z.string().trim().max(120).optional(),
  clientId: z.string().trim().max(512).optional(),
  clientSecret: z.string().trim().max(512).optional(),
  authorizationEndpoint: z.string().trim().max(2048).optional(),
  tokenEndpoint: z.string().trim().max(2048).optional(),
  revocationEndpoint: z.string().trim().max(2048).optional(),
  scope: z.string().trim().max(512).optional(),
  brandIconUrl: z.string().trim().max(2048).optional(),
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

  const parsed = startSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "Invalid OAuth start parameters." },
      { status: 400, headers: NO_STORE }
    );
  }

  const origin = getTrustedOrigin(request);
  const result = await startUniversalOAuthFlow({
    origin,
    ...parsed.data,
  });

  return NextResponse.json(result, {
    status: result.ok ? 200 : 400,
    headers: NO_STORE,
  });
}
