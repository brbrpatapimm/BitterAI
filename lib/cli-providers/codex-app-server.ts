import "server-only";

import { spawn, type ChildProcess } from "node:child_process";
import { resolveCodexDesktopInfo } from "@/lib/providers/codex-desktop";
import { buildCliEnv } from "./runtime";
import { AGY_DAEMON_IDLE_MS, type AcpPendingRpc, type ActiveAcpTurnSession } from "./types";

export interface CodexThreadListener {
  onChunk: (text: string) => void;
  onThought?: (text: string) => void;
  onTurnStarted?: (turnId: string) => void;
  onTurnCompleted?: (status: string, error?: string) => void;
  onAgentMessageCompleted?: (text: string) => void;
  onActivity?: () => void;
}

export interface CodexAppServerState {
  child: ChildProcess | null;
  readyPromise: Promise<void> | null;
  nextId: number;
  stdoutBuf: string;
  stderrTail: string;
  pending: Map<number, AcpPendingRpc>;
  threadListeners: Map<string, CodexThreadListener>;
  sessions: Map<string, ActiveAcpTurnSession>;
  idleTimer: NodeJS.Timeout | null;
  envSignature: string;
}

const gCodex = globalThis as unknown as {
  __bitterCodexAppServer?: CodexAppServerState;
};

export function getCodexServerState(): CodexAppServerState {
  if (!gCodex.__bitterCodexAppServer) {
    gCodex.__bitterCodexAppServer = {
      child: null,
      readyPromise: null,
      nextId: 1,
      stdoutBuf: "",
      stderrTail: "",
      pending: new Map(),
      threadListeners: new Map(),
      sessions: new Map(),
      idleTimer: null,
      envSignature: "",
    };
  }
  return gCodex.__bitterCodexAppServer;
}

export function resetCodexAppServer(): void {
  const st = getCodexServerState();
  if (st.idleTimer) {
    clearTimeout(st.idleTimer);
    st.idleTimer = null;
  }
  for (const [, p] of st.pending) {
    clearTimeout(p.timer);
    p.reject(new Error("Codex app-server reset"));
  }
  st.pending.clear();
  st.threadListeners.clear();
  st.sessions.clear();
  st.readyPromise = null;
  st.stdoutBuf = "";
  st.stderrTail = "";
  st.envSignature = "";
  if (st.child) {
    const ch = st.child;
    st.child = null;
    try {
      ch.stdin?.end();
      ch.kill();
    } catch {
      // Ignore kill error
    }
  }
}

export function invalidateCodexSessionForConversation(conversationId: string): boolean {
  const key = conversationId.trim();
  if (!key) return false;
  const st = getCodexServerState();
  const convKey = `conv:${key}`;
  const deleted = st.sessions.delete(convKey) || st.sessions.delete(key);
  return deleted;
}

export function touchCodexIdleTimer(): void {
  const st = getCodexServerState();
  if (st.idleTimer) clearTimeout(st.idleTimer);
  st.idleTimer = setTimeout(() => {
    if (st.pending.size === 0 && st.threadListeners.size === 0) {
      resetCodexAppServer();
    } else {
      touchCodexIdleTimer();
    }
  }, AGY_DAEMON_IDLE_MS);
  if (typeof st.idleTimer.unref === "function") st.idleTimer.unref();
}

export function sendCodexRpc(
  st: CodexAppServerState,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 120_000
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!st.child || !st.child.stdin?.writable) {
      reject(new Error("Codex app-server is not running"));
      return;
    }
    const id = st.nextId++;
    const timer = setTimeout(() => {
      st.pending.delete(id);
      reject(new Error(`Codex app-server "${method}" timed out`));
    }, timeoutMs);
    st.pending.set(id, { resolve, reject, timer });
    try {
      st.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    } catch (err) {
      clearTimeout(timer);
      st.pending.delete(id);
      reject(err instanceof Error ? err : new Error("Failed writing to Codex app-server stdin"));
    }
  });
}

export function sendCodexNotification(
  st: CodexAppServerState,
  method: string,
  params: Record<string, unknown> = {}
): void {
  if (!st.child || !st.child.stdin?.writable) return;
  try {
    st.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  } catch {
    // Best-effort notification
  }
}

function replyServerRequest(st: CodexAppServerState, id: unknown, result: Record<string, unknown>): void {
  if (!st.child || !st.child.stdin?.writable) return;
  try {
    st.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  } catch {
    // Best-effort reply
  }
}

/**
 * Declines native Codex approvals/tool calls so every side effect stays routed
 * strictly through Bitter AI's guarded XML `<tool_call>` bridge and checkpoints.
 */
export function buildCodexServerRequestRejection(method: string): Record<string, unknown> {
  if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
    return { decision: "decline" };
  }
  if (method === "execCommandApproval" || method === "applyPatchApproval") {
    return { decision: "denied" };
  }
  if (method === "item/permissions/requestApproval") {
    return { permissions: {}, scope: "turn" };
  }
  if (method === "item/tool/call") {
    return {
      success: false,
      errorMessage: "Native Codex tools are disabled. Emit Bitter AI XML <tool_call> blocks only.",
    };
  }
  if (method === "item/tool/requestUserInput") {
    return { answers: {} };
  }
  return {};
}

export function handleCodexRpcLine(st: CodexAppServerState, rawLine: string): void {
  const line = rawLine.trim();
  if (!line || !line.startsWith("{")) return;
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }

  // Server-initiated request (has both id and method)
  if (msg.id !== undefined && typeof msg.method === "string") {
    replyServerRequest(st, msg.id, buildCodexServerRequestRejection(msg.method));
    return;
  }

  // Response to our RPC request
  if (typeof msg.id === "number" && !msg.method) {
    const pending = st.pending.get(msg.id);
    if (!pending) return;
    st.pending.delete(msg.id);
    clearTimeout(pending.timer);
    if (msg.error && typeof msg.error === "object") {
      const errObj = msg.error as { message?: string };
      pending.reject(new Error(errObj.message || "Codex app-server RPC error"));
    } else {
      pending.resolve(msg.result);
    }
    return;
  }

  if (typeof msg.method !== "string") return;
  const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
  const threadId = typeof params.threadId === "string" ? params.threadId : "";
  const listener = threadId ? st.threadListeners.get(threadId) : undefined;
  if (!listener) return;

  listener.onActivity?.();

  if (msg.method === "turn/started") {
    const turn = params.turn as { id?: string } | undefined;
    if (turn?.id) listener.onTurnStarted?.(turn.id);
    return;
  }
  if (msg.method === "item/agentMessage/delta" && typeof params.delta === "string" && params.delta) {
    listener.onChunk(params.delta);
    return;
  }
  if (
    (msg.method === "item/reasoning/summaryTextDelta" || msg.method === "item/reasoning/textDelta") &&
    typeof params.delta === "string" &&
    params.delta
  ) {
    listener.onThought?.(params.delta);
    return;
  }
  if (msg.method === "item/completed") {
    const item = params.item as { type?: string; text?: string; content?: Array<{ text?: string }> } | undefined;
    if (item?.type === "agentMessage" || item?.type === "agent_message") {
      const txt =
        typeof item.text === "string" && item.text
          ? item.text
          : Array.isArray(item.content)
            ? item.content.map((p) => (typeof p?.text === "string" ? p.text : "")).join("")
            : "";
      if (txt) listener.onAgentMessageCompleted?.(txt);
    }
    return;
  }
  if (msg.method === "turn/completed") {
    const turn = params.turn as { status?: string; error?: { message?: string } } | undefined;
    listener.onTurnCompleted?.(turn?.status || "completed", turn?.error?.message);
    return;
  }
  if (msg.method === "error") {
    const errObj = params.error as { message?: string } | undefined;
    listener.onTurnCompleted?.("failed", errObj?.message || "Codex app-server error");
  }
}

export function resolveCodexCliExecutable(): string | null {
  return resolveCodexDesktopInfo().codexCliPath;
}

export async function ensureCodexAppServer(
  extraEnv?: Record<string, string>
): Promise<CodexAppServerState> {
  const st = getCodexServerState();
  const sig = JSON.stringify(extraEnv ?? {});
  if (
    st.child &&
    st.readyPromise &&
    (st.envSignature === sig || st.threadListeners.size > 0 || st.pending.size > 0)
  ) {
    touchCodexIdleTimer();
    await st.readyPromise;
    return st;
  }

  resetCodexAppServer();
  const codexBin = resolveCodexCliExecutable() || "codex";
  const child = spawn(codexBin, ["app-server", "--stdio"], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: buildCliEnv(extraEnv),
  });

  st.child = child;
  st.envSignature = sig;
  st.stdoutBuf = "";
  st.stderrTail = "";
  touchCodexIdleTimer();

  child.stdout?.on("data", (chunk: Buffer) => {
    st.stdoutBuf += chunk.toString("utf8");
    const lines = st.stdoutBuf.split(/\r?\n/);
    st.stdoutBuf = lines.pop() ?? "";
    for (const line of lines) handleCodexRpcLine(st, line);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    st.stderrTail = (st.stderrTail + chunk.toString("utf8")).slice(-2000);
  });
  child.on("close", () => {
    if (st.child === child) resetCodexAppServer();
  });
  child.on("error", () => {
    if (st.child === child) resetCodexAppServer();
  });

  st.readyPromise = (async () => {
    await sendCodexRpc(
      st,
      "initialize",
      {
        clientInfo: { name: "bitter-ai", title: "Bitter AI", version: "0.16.0" },
        capabilities: { experimentalApi: true },
      },
      15_000
    );
    sendCodexNotification(st, "initialized", {});
  })().catch((err) => {
    resetCodexAppServer();
    throw err;
  });

  await st.readyPromise;
  return st;
}
