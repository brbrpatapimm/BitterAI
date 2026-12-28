import { NextResponse } from "next/server";
import { invalidateMcpToolsCache } from "@/lib/mcp-client";
import { completeUniversalOAuthCallback } from "@/lib/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderCallbackHtml(params: {
  ok: boolean;
  title: string;
  detail: string;
  connectionId?: string;
  brandName?: string;
}): string {
  const accent = params.ok ? "#4cc38a" : "#e5484d";
  const badge = params.ok ? "&#10003;" : "&#10005;";
  const payload = JSON.stringify({
    type: "bitter:oauth_complete",
    ok: params.ok,
    connectionId: params.connectionId ?? null,
    brandName: params.brandName ?? null,
    error: params.ok ? null : params.detail,
  });

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(params.title)} — Bitter AI</title>
  <style>
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center;
      background: #0c0d0e; color: #f0f0f4;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      padding: 24px; box-sizing: border-box;
    }
    .card {
      width: 100%; max-width: 380px; text-align: center;
      background: #16181b; border: 1px solid rgba(255,255,255,0.12);
      border-radius: 16px; padding: 28px 24px;
      box-shadow: 0 24px 60px rgba(0,0,0,0.6);
    }
    .icon {
      width: 48px; height: 48px; border-radius: 99px; margin: 0 auto 14px;
      display: grid; place-items: center; font-size: 22px; font-weight: 700;
      background: ${accent}22; color: ${accent};
    }
    h1 { margin: 0 0 8px; font-size: 16px; font-weight: 500; }
    p { margin: 0; font-size: 12.5px; color: #a1a1aa; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${badge}</div>
    <h1>${escapeHtml(params.title)}</h1>
    <p>${escapeHtml(params.detail)}</p>
  </div>
  <script>
    (function () {
      try {
        if (window.opener && typeof window.opener.postMessage === "function") {
          window.opener.postMessage(${payload}, window.location.origin);
        }
      } catch (_err) {
        /* Ignore cross-origin opener messaging errors */
      }
      setTimeout(function () {
        try {
          window.close();
        } catch (_err) {
          /* Browser may restrict script-initiated window close */
        }
      }, ${params.ok ? 900 : 2500});
    })();
  </script>
</body>
</html>`;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  const errorDescription = url.searchParams.get("error_description");

  const result = await completeUniversalOAuthCallback({
    code,
    state,
    error,
    errorDescription,
  });

  if (result.ok && result.connection?.mcpServerId) {
    invalidateMcpToolsCache(result.connection.mcpServerId);
  }

  const html = result.ok
    ? renderCallbackHtml({
        ok: true,
        title: `${result.connection?.name || "Service"} connected`,
        detail: "Credentials encrypted in your local Bitter AI vault. Closing window...",
        connectionId: result.connection?.id,
        brandName: result.connection?.name,
      })
    : renderCallbackHtml({
        ok: false,
        title: "Sign-in could not be completed",
        detail: result.error || "OAuth authorization failed.",
      });

  return new NextResponse(html, {
    status: result.ok ? 200 : 400,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
