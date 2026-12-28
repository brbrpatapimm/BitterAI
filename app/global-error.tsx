"use client";

import * as React from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#0a0a0b",
          color: "#f4f4f5",
          fontFamily: "system-ui, -apple-system, sans-serif",
          padding: "24px",
          boxSizing: "border-box",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: "460px",
            borderRadius: "12px",
            border: "1px solid #27272a",
            backgroundColor: "#111113",
            padding: "24px",
            textAlign: "center",
          }}
        >
          <h1 style={{ margin: "0 0 8px", fontSize: "16px", fontWeight: 600 }}>
            Bitter AI encountered an unexpected error
          </h1>
          <p
            style={{
              margin: "0 0 12px",
              fontSize: "12px",
              lineHeight: 1.5,
              color: "#a1a1aa",
              fontFamily: "ui-monospace, SFMono-Regular, monospace",
              wordBreak: "break-word",
            }}
          >
            {error.message || "Unhandled server or client exception"}
            {error.digest ? ` (digest: ${error.digest})` : ""}
          </p>
          <p style={{ margin: "0 0 16px", fontSize: "12px", color: "#71717a" }}>
            Desktop logs are written to{" "}
            <code style={{ color: "#d4d4d8" }}>~/.bitter-ai/logs/server.log</code>.
          </p>
          <div style={{ display: "flex", justifyContent: "center", gap: "8px" }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                padding: "8px 14px",
                borderRadius: "8px",
                border: "none",
                backgroundColor: "#f4f4f5",
                color: "#09090b",
                fontSize: "12px",
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: "8px 14px",
                borderRadius: "8px",
                border: "1px solid #3f3f46",
                backgroundColor: "transparent",
                color: "#f4f4f5",
                fontSize: "12px",
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Reload window
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
