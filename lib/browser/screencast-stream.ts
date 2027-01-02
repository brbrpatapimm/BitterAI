import "server-only";

import { getLiveMirrorInternalState, updateMirrorViewport } from "./live-mirror-state";
import { CdpSession } from "./session";

const TARGET_FRAME_INTERVAL_MS = 30; // ~33 FPS steady smooth cadence without saturating WebView2
const SCREENCAST_QUALITY = 76;
const SCREENCAST_MAX_WIDTH = 1920;
const SCREENCAST_MAX_HEIGHT = 1200;
const IDLE_FALLBACK_CAPTURE_INTERVAL_MS = 1_100;

interface StreamSubscriber {
  push: (jpeg: Buffer) => void;
  close: () => void;
  lastPushedAt: number;
  trailingTimer: ReturnType<typeof setTimeout> | null;
}

interface ActiveScreencast {
  wsUrl: string;
  session: CdpSession;
  unsubscribeEvent: () => void;
  subscribers: Set<StreamSubscriber>;
  latestJpeg: Buffer | null;
  lastFrameAt: number;
  fallbackInterval: ReturnType<typeof setInterval>;
  fallbackInFlight: boolean;
  stopped: boolean;
}

const GLOBAL_SCREENCAST_KEY = "__bitterActiveScreencasts__";
const GLOBAL_SCREENCAST_INFLIGHT_KEY = "__bitterActiveScreencastsInFlight__";

function getScreencastRegistry(): Map<string, ActiveScreencast> {
  const g = globalThis as unknown as Record<string, Map<string, ActiveScreencast> | undefined>;
  if (!g[GLOBAL_SCREENCAST_KEY]) {
    g[GLOBAL_SCREENCAST_KEY] = new Map();
  }
  return g[GLOBAL_SCREENCAST_KEY]!;
}

function getInFlightScreencasts(): Map<string, Promise<ActiveScreencast>> {
  const g = globalThis as unknown as Record<string, Map<string, Promise<ActiveScreencast>> | undefined>;
  if (!g[GLOBAL_SCREENCAST_INFLIGHT_KEY]) {
    g[GLOBAL_SCREENCAST_INFLIGHT_KEY] = new Map();
  }
  return g[GLOBAL_SCREENCAST_INFLIGHT_KEY]!;
}

function deliverToSubscriber(sub: StreamSubscriber, jpeg: Buffer, active: ActiveScreencast): void {
  const now = Date.now();
  const elapsed = now - sub.lastPushedAt;
  if (elapsed >= TARGET_FRAME_INTERVAL_MS) {
    if (sub.trailingTimer) {
      clearTimeout(sub.trailingTimer);
      sub.trailingTimer = null;
    }
    sub.lastPushedAt = now;
    sub.push(jpeg);
    return;
  }

  // Coalesce burst frames so the subscriber always receives the latest frame at a steady cadence
  if (!sub.trailingTimer) {
    sub.trailingTimer = setTimeout(() => {
      sub.trailingTimer = null;
      if (active.stopped || !active.latestJpeg) return;
      sub.lastPushedAt = Date.now();
      sub.push(active.latestJpeg);
    }, Math.max(4, TARGET_FRAME_INTERVAL_MS - elapsed));
  }
}

function broadcastFrame(active: ActiveScreencast, jpeg: Buffer): void {
  active.latestJpeg = jpeg;
  active.lastFrameAt = Date.now();
  for (const sub of active.subscribers) {
    deliverToSubscriber(sub, jpeg, active);
  }
}

function teardownScreencast(active: ActiveScreencast): void {
  if (active.stopped) return;
  active.stopped = true;
  clearInterval(active.fallbackInterval);
  active.unsubscribeEvent();
  for (const sub of active.subscribers) {
    if (sub.trailingTimer) {
      clearTimeout(sub.trailingTimer);
      sub.trailingTimer = null;
    }
    sub.close();
  }
  active.subscribers.clear();
  const reg = getScreencastRegistry();
  if (reg.get(active.wsUrl) === active) reg.delete(active.wsUrl);
  if (active.session.isOpen()) {
    void active.session.send("Page.stopScreencast", {}, 1_500).catch(() => {});
  }
}

async function captureOneFallbackFrame(active: ActiveScreencast): Promise<void> {
  if (active.stopped || active.fallbackInFlight || !active.session.isOpen()) return;
  active.fallbackInFlight = true;
  try {
    const shot = await active.session.send(
      "Page.captureScreenshot",
      { format: "jpeg", quality: SCREENCAST_QUALITY, fromSurface: true },
      2_000
    );
    const data = typeof shot.data === "string" ? shot.data : "";
    if (data && !active.stopped) {
      broadcastFrame(active, Buffer.from(data, "base64"));
    }
  } catch {
    // Non-fatal fallback miss
  } finally {
    active.fallbackInFlight = false;
  }
}

async function startScreencastSession(wsUrl: string): Promise<ActiveScreencast> {
  const reg = getScreencastRegistry();
  const session = await CdpSession.acquire(wsUrl, 3_000);
  const active: ActiveScreencast = {
    wsUrl,
    session,
    unsubscribeEvent: () => {},
    subscribers: new Set(),
    latestJpeg: null,
    lastFrameAt: 0,
    fallbackInterval: setInterval(() => {
      if (active.stopped || !active.session.isOpen()) {
        teardownScreencast(active);
        return;
      }
      const st = getLiveMirrorInternalState();
      const recentInput = Date.now() - st.lastInputAt < 2_400;
      const stale = Date.now() - active.lastFrameAt > IDLE_FALLBACK_CAPTURE_INTERVAL_MS;
      if (stale && (recentInput || !active.latestJpeg)) {
        void captureOneFallbackFrame(active);
      }
    }, 650),
    fallbackInFlight: false,
    stopped: false,
  };
  active.fallbackInterval.unref?.();

  active.unsubscribeEvent = session.onEvent((method, params) => {
    if (active.stopped) return;
    if (method === "__session_closed__") {
      teardownScreencast(active);
      return;
    }
    if (method !== "Page.screencastFrame") return;
    const sessionId = params.sessionId;
    if (typeof sessionId === "number") {
      void session.send("Page.screencastFrameAck", { sessionId }, 1_500).catch(() => {});
    }
    const meta = params.metadata as { deviceWidth?: number; deviceHeight?: number } | undefined;
    if (meta) {
      updateMirrorViewport(meta.deviceWidth, meta.deviceHeight);
    }
    const data = typeof params.data === "string" ? params.data : "";
    if (!data) return;
    broadcastFrame(active, Buffer.from(data, "base64"));
  });

  reg.set(wsUrl, active);
  try {
    await session.send("Page.enable", {}, 2_500).catch(() => {});
    await session.send(
      "Page.startScreencast",
      {
        format: "jpeg",
        quality: SCREENCAST_QUALITY,
        maxWidth: SCREENCAST_MAX_WIDTH,
        maxHeight: SCREENCAST_MAX_HEIGHT,
        everyNthFrame: 1,
      },
      3_000
    );
  } catch (err) {
    teardownScreencast(active);
    throw err;
  }

  // Trigger an immediate initial frame if screencast hasn't emitted one within 90ms (static page)
  setTimeout(() => {
    if (!active.stopped && !active.latestJpeg) {
      void captureOneFallbackFrame(active);
    }
  }, 90).unref?.();

  return active;
}

async function acquireScreencast(wsUrl: string): Promise<ActiveScreencast> {
  const reg = getScreencastRegistry();
  const existing = reg.get(wsUrl);
  if (existing && !existing.stopped && existing.session.isOpen()) {
    return existing;
  }
  if (existing) teardownScreencast(existing);

  const inFlight = getInFlightScreencasts();
  const pending = inFlight.get(wsUrl);
  if (pending) return pending;

  const task = startScreencastSession(wsUrl).finally(() => {
    if (inFlight.get(wsUrl) === task) inFlight.delete(wsUrl);
  });
  inFlight.set(wsUrl, task);
  return task;
}

export function stopAllScreencasts(): void {
  const reg = getScreencastRegistry();
  for (const active of Array.from(reg.values())) {
    teardownScreencast(active);
  }
}

export function createMjpegStreamForTab(
  wsUrl: string,
  signal: AbortSignal
): ReadableStream<Uint8Array> {
  const crlfBuf = Buffer.from("\r\n", "ascii");
  let closed = false;
  let activeRef: ActiveScreencast | null = null;
  let subscriberRef: StreamSubscriber | null = null;
  let abortHandler: (() => void) | null = null;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (abortHandler) {
      signal.removeEventListener("abort", abortHandler);
      abortHandler = null;
    }
    if (subscriberRef?.trailingTimer) {
      clearTimeout(subscriberRef.trailingTimer);
      subscriberRef.trailingTimer = null;
    }
    if (activeRef && subscriberRef) {
      activeRef.subscribers.delete(subscriberRef);
      if (activeRef.subscribers.size === 0) {
        teardownScreencast(activeRef);
      }
    }
    activeRef = null;
    subscriberRef = null;
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      if (signal.aborted) {
        try {
          controller.close();
        } catch {
          // Ignore
        }
        return;
      }

      const sub: StreamSubscriber = {
        lastPushedAt: 0,
        trailingTimer: null,
        push(jpeg: Buffer) {
          if (closed) return;
          // Drop intermediate frame if downstream socket is backpressured -> always zero frame lag
          if (controller.desiredSize !== null && controller.desiredSize <= 0) return;
          try {
            const headerBuf = Buffer.from(
              `--bitterframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.byteLength}\r\n\r\n`,
              "ascii"
            );
            const packet = Buffer.concat([headerBuf, jpeg, crlfBuf]);
            controller.enqueue(new Uint8Array(packet.buffer, packet.byteOffset, packet.byteLength));
          } catch {
            cleanup();
          }
        },
        close() {
          if (closed) return;
          cleanup();
          try {
            controller.close();
          } catch {
            // Ignore already closed
          }
        },
      };

      subscriberRef = sub;
      abortHandler = () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // Ignore
        }
      };
      signal.addEventListener("abort", abortHandler, { once: true });

      try {
        const active = await acquireScreencast(wsUrl);
        if (closed || signal.aborted) {
          if (active.subscribers.size === 0) teardownScreencast(active);
          return;
        }
        activeRef = active;
        active.subscribers.add(sub);
        if (active.latestJpeg) {
          sub.lastPushedAt = Date.now();
          sub.push(active.latestJpeg);
        }
      } catch {
        cleanup();
        try {
          controller.close();
        } catch {
          // Ignore
        }
      }
    },
    cancel() {
      cleanup();
    },
  });
}
