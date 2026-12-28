import "server-only";

import { spawn } from "node:child_process";
import type OpenAI from "openai";
import {
  buildReusedPromptBlocks,
  buildUpdatedSessionEntry,
  extractSystemFlags,
  resolveAcpSessionReuse,
} from "./acp-session";
import { computeStableMcpToolSig } from "./acp-tools";
import { computeConversationAnchor } from "./message-utils";
import { formatMessagesToPrompt } from "./prompt-format";
import {
  buildCliEnv,
  getIsolatedAcpSandboxDir,
  normalizeCliError,
  sanitizeCliModelArg,
} from "./runtime";
import { makeContentChunk, makeFinishChunk } from "./stream-parsers";
import type { ActiveAcpTurnSession, AgyAcpRunParams } from "./types";

const CLAUDE_DISALLOWED_NATIVE_TOOLS =
  "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Read,Glob,Grep";

const gClaude = globalThis as unknown as {
  __bitterClaudeSessions?: Map<string, ActiveAcpTurnSession>;
};

function getClaudeSessions() {
  if (!gClaude.__bitterClaudeSessions) {
    gClaude.__bitterClaudeSessions = new Map();
  }
  return gClaude.__bitterClaudeSessions;
}

export function invalidateClaudeSessionForConversation(conversationId: string): boolean {
  const key = conversationId.trim();
  if (!key) return false;
  const sessions = getClaudeSessions();
  return sessions.delete(`conv:${key}`) || sessions.delete(key);
}

export interface ParsedClaudeStreamEvent {
  sessionId?: string;
  delta?: string;
  finalResponse?: string;
  error?: string;
}

export function parseClaudeStreamJsonLine(line: string): ParsedClaudeStreamEvent | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return null;
  try {
    const obj = JSON.parse(trimmed) as {
      type?: string;
      subtype?: string;
      session_id?: string;
      is_error?: boolean;
      result?: string;
      error?: string;
      event?: {
        type?: string;
        delta?: { type?: string; text?: string };
      };
      message?: {
        content?: Array<{ type?: string; text?: string }>;
      };
    };
    const out: ParsedClaudeStreamEvent = {};
    if (typeof obj.session_id === "string" && obj.session_id) out.sessionId = obj.session_id;
    if (obj.type === "stream_event" && obj.event?.delta?.type === "text_delta" && obj.event.delta.text) {
      out.delta = obj.event.delta.text;
      return out;
    }
    if (obj.type === "assistant" && Array.isArray(obj.message?.content)) {
      const text = obj.message.content
        .filter((p) => p?.type === "text" && typeof p.text === "string")
        .map((p) => p.text)
        .join("");
      if (text) out.finalResponse = text;
      return out;
    }
    if (obj.type === "result") {
      if (obj.is_error) {
        out.error = obj.error || obj.result || "Claude CLI execution failed";
      } else if (typeof obj.result === "string" && obj.result) {
        out.finalResponse = obj.result;
      }
      return out;
    }
    return out.sessionId ? out : null;
  } catch {
    return null;
  }
}

export async function* streamClaudeCliChunks(
  params: AgyAcpRunParams
): AsyncGenerator<OpenAI.Chat.Completions.ChatCompletionChunk> {
  const meta = {
    id: `chatcmpl-claude-cli-${Date.now()}`,
    created: Math.floor(Date.now() / 1000),
    model: params.model,
  };
  const safeModel = sanitizeCliModelArg(params.model);
  const convId = params.sessionMeta?.conversationId?.trim() || "";
  const conversationKey = convId ? `conv:${convId}` : `anchor:${computeConversationAnchor(params.messages)}`;
  const activeTurnId = params.sessionMeta?.turnId?.trim() || "";
  const mcpToolSig = computeStableMcpToolSig(params.tools);
  const { planMode, responseControls } = extractSystemFlags(params.messages);
  const sessions = getClaudeSessions();
  const prev = sessions.get(conversationKey) ?? null;
  const reuse = resolveAcpSessionReuse(prev, {
    messages: params.messages,
    modelId: safeModel || "default",
    conversationKey,
    planMode,
    mcpToolSig,
    turnId: activeTurnId,
    forceFreshSession: params.sessionMeta?.forceFreshSession,
  });
  const canResume = Boolean(reuse.reuse && prev?.sessionId);
  const prompt = canResume && prev
    ? buildReusedPromptBlocks({
        prev,
        deltaMessages: reuse.deltaMessages,
        messages: params.messages,
        tools: params.tools,
        responseControls,
      })
        .filter((b): b is { type: "text"; text: string } => b.type === "text" && Boolean(b.text))
        .map((b) => b.text)
        .join("\n\n") || formatMessagesToPrompt(params.messages, params.tools, 96_000)
    : formatMessagesToPrompt(params.messages, params.tools, 96_000);

  const args = [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--disallowedTools",
    CLAUDE_DISALLOWED_NATIVE_TOOLS,
    ...(safeModel && safeModel !== "auto" ? ["--model", safeModel] : []),
    ...(canResume && prev ? ["--resume", prev.sessionId] : []),
  ];

  const env = buildCliEnv(params.extraEnv);
  const spawnCmd = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "claude";
  const spawnArgs =
    process.platform === "win32"
      ? ["/d", "/s", "/c", `claude ${args.map((a) => (/\s|,/.test(a) ? `"${a}"` : a)).join(" ")}`]
      : args;

  const child = spawn(spawnCmd, spawnArgs, {
    cwd: getIsolatedAcpSandboxDir(),
    env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const queue: string[] = [];
  let stdoutBuf = "";
  let stderrBuf = "";
  let fallbackFinal = "";
  let streamError = "";
  let capturedSessionId = canResume && prev ? prev.sessionId : "";
  let done = false;
  let exitCode = 0;
  let spawnedErr: Error | null = null;
  let emittedAny = false;
  let wake: (() => void) | null = null;

  const notify = () => {
    if (!wake) return;
    const fn = wake;
    wake = null;
    fn();
  };

  let idleWatchdog: ReturnType<typeof setTimeout> | null = null;
  const armIdleWatchdog = (ms: number) => {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    idleWatchdog = setTimeout(() => {
      if (done) return;
      try {
        child.kill();
      } catch {
        // Ignore
      }
      spawnedErr = new Error(`claude-cli timed out after ${Math.round(ms / 1000)}s without output`);
      done = true;
      notify();
    }, ms);
  };
  armIdleWatchdog(95_000);

  const onAbort = () => {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    try {
      child.kill();
    } catch {
      // Ignore
    }
    spawnedErr = new Error("Request aborted");
    done = true;
    notify();
  };
  if (params.signal) {
    if (params.signal.aborted) onAbort();
    else params.signal.addEventListener("abort", onAbort, { once: true });
  }

  const consumeLine = (line: string) => {
    const ev = parseClaudeStreamJsonLine(line);
    if (!ev) return;
    if (ev.sessionId) capturedSessionId = ev.sessionId;
    if (ev.delta) {
      armIdleWatchdog(75_000);
      queue.push(ev.delta);
      notify();
    }
    if (ev.finalResponse) {
      armIdleWatchdog(75_000);
      fallbackFinal = ev.finalResponse;
    }
    if (ev.error) streamError = ev.error;
  };

  child.stdout?.on("data", (chunk: Buffer) => {
    armIdleWatchdog(75_000);
    stdoutBuf += chunk.toString("utf8");
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? "";
    for (const line of lines) consumeLine(line);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });
  child.on("error", (err) => {
    spawnedErr = err;
    done = true;
    notify();
  });
  child.on("close", (code) => {
    exitCode = code ?? 0;
    if (stdoutBuf.trim()) consumeLine(stdoutBuf);
    if (!emittedAny && queue.length === 0 && fallbackFinal) queue.push(fallbackFinal);
    done = true;
    notify();
  });

  child.stdin?.write(prompt);
  child.stdin?.end();

  try {
    while (!done || queue.length > 0) {
      while (queue.length > 0) {
        const text = queue.shift()!;
        emittedAny = true;
        yield makeContentChunk(meta, text);
      }
      if (!done) {
        await new Promise<void>((r) => {
          wake = r;
        });
      }
    }
    if (spawnedErr) throw spawnedErr;
    if (streamError && !emittedAny) throw new Error(streamError);
    if (!emittedAny) throw new Error(normalizeCliError("claude-cli", stderrBuf, exitCode));
    if (capturedSessionId) {
      sessions.set(
        conversationKey,
        buildUpdatedSessionEntry({
          sessionId: capturedSessionId,
          modelId: safeModel || "default",
          conversationKey,
          planMode,
          currentMcpToolSig: mcpToolSig,
          turnId: activeTurnId,
          reusedSession: canResume,
          prev: canResume ? prev : null,
          messages: params.messages,
          responseControls,
        })
      );
    }
    yield makeFinishChunk(meta, "stop");
  } finally {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    params.signal?.removeEventListener("abort", onAbort);
  }
}

export async function runClaudeCliText(params: AgyAcpRunParams): Promise<string> {
  const parts: string[] = [];
  for await (const chunk of streamClaudeCliChunks(params)) {
    const delta = chunk.choices?.[0]?.delta?.content;
    if (typeof delta === "string" && delta) parts.push(delta);
  }
  return parts.join("").trim();
}
