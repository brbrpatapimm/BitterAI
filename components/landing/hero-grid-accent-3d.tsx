"use client";

import * as React from "react";

const COLS = 23;
const ROWS = 16;
const SPACING_X = 58;
const SPACING_Z = 48;
const FOV = 540;
const BASE_PITCH = 0.62;
const BASE_YAW = -0.16;

/**
 * Minimal monochrome 3D perspective dot-grid accent rendered on a lightweight
 * canvas with zero external dependencies. Pauses when offscreen/hidden and
 * renders a single static frame when prefers-reduced-motion is enabled.
 */
export function HeroGridAccent3D() {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduceMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId: number | null = null;
    let isVisible = true;
    let isDocVisible = !document.hidden;
    let time = 0;
    let lastTs = performance.now();

    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      width = rect.width;
      height = rect.height;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const drawFrame = (t: number) => {
      if (width <= 0 || height <= 0) return;
      ctx.clearRect(0, 0, width, height);

      const yaw = BASE_YAW + curX * 0.14 + Math.sin(t * 0.18) * 0.03;
      const pitch = BASE_PITCH + curY * 0.08;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);

      const cx = width * 0.52;
      const cy = height * 0.48;
      const halfCols = (COLS - 1) / 2;
      const halfRows = (ROWS - 1) / 2;

      const projected: Array<
        Array<{ x: number; y: number; depth: number; edgeFade: number }>
      > = [];

      for (let r = 0; r < ROWS; r++) {
        const rowPts: Array<{
          x: number;
          y: number;
          depth: number;
          edgeFade: number;
        }> = [];
        const rz = r - halfRows;
        const rowNorm = rz / halfRows;

        for (let c = 0; c < COLS; c++) {
          const rx = c - halfCols;
          const colNorm = rx / halfCols;
          const dist = Math.hypot(colNorm * 0.92, rowNorm);
          const edgeFade = Math.max(0, 1 - dist * dist * 0.88);

          const x0 = rx * SPACING_X;
          const z0 = rz * SPACING_Z;
          const wave =
            Math.sin(rx * 0.42 + t * 0.65) * 7 +
            Math.cos(rz * 0.5 - t * 0.48) * 6;
          const y0 = wave + 24;

          const x1 = x0 * cosY - z0 * sinY;
          const z1 = x0 * sinY + z0 * cosY;

          const y2 = y0 * cosP - z1 * sinP;
          const z2 = y0 * sinP + z1 * cosP + 430;

          if (z2 <= 40) {
            rowPts.push({ x: -100, y: -100, depth: 0, edgeFade: 0 });
            continue;
          }

          const scale = FOV / z2;
          rowPts.push({
            x: cx + x1 * scale,
            y: cy + y2 * scale,
            depth: Math.max(0, Math.min(1, 1 - (z2 - 200) / 560)),
            edgeFade,
          });
        }
        projected.push(rowPts);
      }

      // Faint contour lines on every third row for subtle 3D plane readability.
      ctx.lineWidth = 0.75;
      for (let r = 1; r < ROWS; r += 3) {
        const row = projected[r];
        ctx.beginPath();
        let started = false;
        for (let c = 0; c < COLS; c++) {
          const pt = row[c];
          if (pt.edgeFade <= 0.04) {
            started = false;
            continue;
          }
          if (!started) {
            ctx.moveTo(pt.x, pt.y);
            started = true;
          } else {
            ctx.lineTo(pt.x, pt.y);
          }
        }
        ctx.strokeStyle = "rgba(168, 176, 192, 0.11)";
        ctx.stroke();
      }

      // Subtle depth-scaled monochrome dots.
      for (let r = 0; r < ROWS; r++) {
        const row = projected[r];
        for (let c = 0; c < COLS; c++) {
          const pt = row[c];
          if (pt.edgeFade <= 0.03) continue;
          const alpha = (0.12 + pt.depth * 0.34) * pt.edgeFade;
          const radius = 0.95 + pt.depth * 1.35;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(188, 196, 210, ${alpha.toFixed(3)})`;
          ctx.fill();
        }
      }
    };

    const tick = (now: number) => {
      rafId = null;
      if (!isVisible || !isDocVisible) return;
      const dt = Math.min((now - lastTs) / 1000, 0.05);
      lastTs = now;
      time += dt;
      curX += (targetX - curX) * 0.055;
      curY += (targetY - curY) * 0.055;
      drawFrame(time);
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (reduceMotion || rafId !== null || !isVisible || !isDocVisible) return;
      lastTs = performance.now();
      rafId = requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (reduceMotion) return;
      targetX = (e.clientX / Math.max(window.innerWidth, 1) - 0.5) * 2;
      targetY = (e.clientY / Math.max(window.innerHeight, 1) - 0.5) * 2;
    };

    const onVisibility = () => {
      isDocVisible = !document.hidden;
      if (isDocVisible) startLoop();
      else stopLoop();
    };

    resize();
    drawFrame(0);

    const resizeObserver = new ResizeObserver(() => {
      resize();
      if (reduceMotion) drawFrame(0);
    });
    resizeObserver.observe(canvas);

    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? true;
        if (isVisible) startLoop();
        else stopLoop();
      },
      { threshold: 0.01 }
    );
    intersectionObserver.observe(canvas);

    if (!reduceMotion) {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      document.addEventListener("visibilitychange", onVisibility);
      startLoop();
    }

    return () => {
      stopLoop();
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 -inset-y-10 overflow-hidden [mask-image:radial-gradient(ellipse_78%_74%_at_52%_50%,black_32%,transparent_88%)] lg:-inset-x-16 lg:-inset-y-16"
    >
      <canvas ref={canvasRef} className="h-full w-full" />
    </div>
  );
}