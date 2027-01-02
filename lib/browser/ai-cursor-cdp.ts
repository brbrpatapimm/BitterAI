import "server-only";

import type { CdpSession } from "./session";

export interface CdpAiCursorPayload {
  status: "Clicking" | "Typing" | "Scrolling" | "Navigating" | "Analyzing" | "Verified" | "Controlling";
  x?: number;
  y?: number;
  targetLabel?: string;
  ripple?: boolean;
}

/**
 * Directly renders/updates Bitter AI's Shadow DOM AI cursor + blue halo + click ripple
 * inside the active Built-in Browser document over the already-open CDP WebSocket (0ms IPC lag).
 * Uses strictly Trusted Types-safe DOM APIs (zero innerHTML) and shares `#__bitter_ai_overlay_host`
 * with Tauri's `vb_set_ai_overlay` so overlays never duplicate.
 */
export async function pushCdpAiCursor(
  session: CdpSession,
  payload: CdpAiCursorPayload
): Promise<void> {
  const safeX =
    typeof payload.x === "number" && Number.isFinite(payload.x)
      ? Math.max(0, Math.min(10_000, Math.round(payload.x)))
      : null;
  const safeY =
    typeof payload.y === "number" && Number.isFinite(payload.y)
      ? Math.max(0, Math.min(10_000, Math.round(payload.y)))
      : null;
  const statusStr = JSON.stringify(payload.status || "Controlling");
  const labelStr = JSON.stringify((payload.targetLabel || "").slice(0, 28));
  const ripple = Boolean(payload.ripple ?? (payload.status === "Clicking" || payload.status === "Typing"));

  const script = `(() => {
    try {
      const id = '__bitter_ai_overlay_host';
      let host = document.getElementById(id);
      if (!host) {
        host = document.createElement('div');
        host.id = id;
        host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
        const shadow = host.attachShadow({ mode: 'open' });
        const style = document.createElement('style');
        style.textContent =
          '.halo{position:fixed;inset:0;border:2px solid rgba(59,130,246,0.78);box-shadow:inset 0 0 26px rgba(59,130,246,0.22);pointer-events:none;}' +
          '.cur{position:fixed;left:0;top:0;transition:transform 130ms cubic-bezier(0.22,1,0.36,1);pointer-events:none;display:flex;align-items:flex-start;gap:6px;filter:drop-shadow(0 3px 8px rgba(0,0,0,0.45));}' +
          '.pill{background:rgba(15,16,20,0.92);color:#f3f4f6;border:1px solid rgba(255,255,255,0.18);border-radius:999px;padding:3px 9px;font:500 11px/1.3 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,0.45);margin-top:12px;}' +
          '.rip{position:fixed;left:0;top:0;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:999px;border:2px solid rgba(59,130,246,0.95);background:rgba(59,130,246,0.22);pointer-events:none;opacity:0;transform:scale(0.35);transition:transform 260ms ease-out,opacity 260ms ease-out;}';
        const halo = document.createElement('div');
        halo.className = 'halo';
        const rip = document.createElement('div');
        rip.className = 'rip';
        rip.id = 'r';
        const cur = document.createElement('div');
        cur.className = 'cur';
        cur.id = 'c';
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('width', '22');
        svg.setAttribute('height', '22');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', 'M5.5 3.2L18.8 11.1L12.7 12.8L9.6 18.6L5.5 3.2Z');
        path.setAttribute('fill', '#09090b');
        path.setAttribute('stroke', '#ffffff');
        path.setAttribute('stroke-width', '1.75');
        path.setAttribute('stroke-linejoin', 'round');
        svg.appendChild(path);
        const pill = document.createElement('div');
        pill.className = 'pill';
        pill.id = 'p';
        cur.appendChild(svg);
        cur.appendChild(pill);
        shadow.appendChild(style);
        shadow.appendChild(halo);
        shadow.appendChild(rip);
        shadow.appendChild(cur);
        (document.documentElement || document.body).appendChild(host);
      }
      const s = host.shadowRoot;
      if (!s) return;
      const c = s.getElementById('c');
      const p = s.getElementById('p');
      const r = s.getElementById('r');
      const nx = ${safeX === null ? "Math.round((window.innerWidth || 800) * 0.5)" : String(safeX)};
      const ny = ${safeY === null ? "Math.round((window.innerHeight || 600) * 0.38)" : String(safeY)};
      if (c) c.style.transform = 'translate3d(' + nx + 'px,' + ny + 'px,0)';
      const st = ${statusStr};
      const tg = ${labelStr};
      if (p) p.textContent = tg ? (st + ' · ' + tg) : st;
      if (r && ${ripple ? "true" : "false"}) {
        r.style.transition = 'none';
        r.style.left = nx + 'px';
        r.style.top = ny + 'px';
        r.style.opacity = '0.95';
        r.style.transform = 'scale(0.35)';
        void r.offsetWidth;
        r.style.transition = 'transform 260ms ease-out, opacity 260ms ease-out';
        r.style.opacity = '0';
        r.style.transform = 'scale(1.65)';
      }
      if (window.__bitterAiOverlayFadeTimer) clearTimeout(window.__bitterAiOverlayFadeTimer);
      window.__bitterAiOverlayFadeTimer = setTimeout(() => {
        const curHost = document.getElementById(id);
        if (curHost) curHost.remove();
      }, 3600);
    } catch {}
  })()`;

  await session
    .send("Runtime.evaluate", { expression: script, returnByValue: false }, 600)
    .catch(() => {});
}
