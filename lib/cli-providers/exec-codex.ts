import "server-only";

import type OpenAI from "openai";
import {
  buildReusedPromptBlocks,
  buildUpdatedSessionEntry,
  extractSystemFlags,
  resolveAcpSessionReuse,
} from "./acp-session";
import { computeStableMcpToolSig } from "./acp-tools";
import {
  ensureCodexAppServer,
  resolveCodexCliExecutable,
  sendCodexRpc,
  touchCodexIdleTimer,
  type CodexAppServerState,
} from "./codex-app-server";
import { streamCliChunks } from "./exec-cli";
import { collectRecentImageBlocks, computeConversationAnchor } from "./message-utils";
import { formatMessagesToPrompt } from "./prompt-format";
import { getIsolatedAcpSandboxDir, sanitizeCliModelArg } from "./runtime";
import { makeContentChunk, makeFinishChunk, makeReasoningChunk } from "./stream-parsers";
import {
  MAX_WARM_ACP_SESSIONS,
  type AcpPromptBlock,
  type ActiveAcpTurnSession,
  type AgyAcpRunParams,
} from "./types";

const CODEX_BRIDGE_DEVELOPER_INSTRUCTIONS =
  "You are running inside Bitter AI. The Codex sandbox setting only disables native Codex tools; Bitter AI's XML tools (`write_file`, `edit_file`, `run_command`, `read_file`, etc.) have FULL read/write access to the user's workspace. NEVER claim the workspace is read-only and NEVER invoke native Codex shell, file, MCP, or approval tools. Use ONLY Bitter AI XML `<tool_call><function=NAME><parameter=KEY>VALUE</parameter></function></tool_call>` blocks when declared tools are needed; otherwise reply concisely directly.";

function mapEffortToCodex(effort?: string): string | undefined {
  if (!effort) return undefined;
  const e = effort.toLowerCase();
  if (e === "low" || e === "medium" || e === "high") return e;
  if (e === "xhigh" || e === "max") return "high";
  return undefined;
}

function toCodexInputBlocks(blocks: AcpPromptBlock[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const b of blocks) {
    if (b.type === "text" && b.text) {
      out.push({ type: "text", text: b.text });
    } else if (b.type === "image" && b.data) {
      out.push({ type: "image", url: `data:${b.mimeType};base64,${b.data}` });
    }
  }
  return out.length > 0 ? out : [{ type: "text", text: "Continue." }];
}

function evictOldestCodexSessionIfFull(st: CodexAppServerState): void {
  if (st.sessions.size < MAX_WARM_ACP_SESSIONS) return;
  let oldestKey: string | null = null;
  let oldestTime = Number.POSITIVE_INFINITY;
  for (const [k, s] of st.sessions.entries()) {
    if (!s.busy && s.lastUsedAt < oldestTime) {
      oldestTime = s.lastUsedAt;
      oldestKey = k;
    }
  }
  if (oldestKey) st.sessions.delete(oldestKey);
}

async function openOrReuseCodexThread(params: {
  st: CodexAppServerState;
  model: string;
  messages: unknown[];
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined;
  conversationId?: string;
  turnId?: string;
  forceFreshSession?: boolean;
}): Promise<{
  threadId: string;
  reused: boolean;
  promptBlocks: AcpPromptBlock[];
  conversationKey: string;
  mcpToolSig: string | null;
  planMode: boolean;
  responseControls: string;
  turnId: string;
  prev: ActiveAcpTurnSession | null;
  safeModel: string;
}> {
  const { st, model, messages, tools, conversationId, turnId, forceFreshSession } = params;
  const safeModel = sanitizeCliModelArg(model);
  const mcpToolSig = computeStableMcpToolSig(tools);
  const { planMode, responseControls } = extractSystemFlags(messages);
  const conversationKey = conversationId?.trim()
    ? `conv:${conversationId.trim()}`
    : `anchor:${computeConversationAnchor(messages)}`;
  const activeTurnId = turnId?.trim() || "";

  const prev = st.sessions.get(conversationKey) ?? null;
  const reuse = resolveAcpSessionReuse(prev, {
    messages,
    modelId: safeModel || "default",
    conversationKey,
    planMode,
    mcpToolSig,
    turnId: activeTurnId,
    forceFreshSession,
  });

  if (reuse.reuse && prev) {
    prev.busy = true;
    prev.lastUsedAt = Date.now();
    const promptBlocks = buildReusedPromptBlocks({
      prev,
      deltaMessages: reuse.deltaMessages,
      messages,
      tools,
      responseControls,
    });
    return {
      threadId: prev.sessionId,
      reused: true,
      promptBlocks,
      conversationKey,
      mcpToolSig,
      planMode,
      responseControls,
      turnId: activeTurnId,
      prev,
      safeModel,
    };
  }

  if (prev && !prev.busy) st.sessions.delete(conversationKey);
  evictOldestCodexSessionIfFull(st);

  const threadRes = (await sendCodexRpc(
    st,
    "thread/start",
    {
      cwd: getIsolatedAcpSandboxDir(),
      ...(safeModel && safeModel !== "auto" ? { model: safeModel } : {}),
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
      developerInstructions: CODEX_BRIDGE_DEVELOPER_INSTRUCTIONS,
    },
    15_000
  )) as { thread?: { id?: string } };
  const threadId = threadRes?.thread?.id;
  if (!threadId) {
    throw new Error("Codex app-server did not return a thread id");
  }

  const fullText = formatMessagesToPrompt(messages, tools, 120_000);
  const images = collectRecentImageBlocks(messages, 2);
  const promptBlocks: AcpPromptBlock[] = [{ type: "text", text: fullText }, ...images];

  return {
    threadId,
    reused: false,
    promptBlocks,
    conversationKey,
    mcpToolSig,
    planMode,
    responseControls,
    turnId: activeTurnId,
    prev: null,
    safeModel,
  };
}

export async function* streamCodexAppServerChunks(
  params: AgyAcpRunParams
): AsyncGenerator<OpenAI.Chat.Completions.ChatCompletionChunk> {
  if (!resolveCodexCliExecutable()) {
    const prompt = formatMessagesToPrompt(params.messages, params.tools, 64_000);
    yield* streamCliChunks("codex-cli", params.model, prompt, params.extraEnv, params.signal);
    return;
  }

  const meta = {
    id: `chatcmpl-codex-${Date.now()}`,
    created: Math.floor(Date.now() / 1000),
    model: params.model,
  };

  let st: CodexAppServerState;
  try {
    st = await ensureCodexAppServer(params.extraEnv);
  } catch {
    const prompt = formatMessagesToPrompt(params.messages, params.tools, 64_000);
    yield* streamCliChunks("codex-cli", params.model, prompt, params.extraEnv, params.signal);
    return;
  }
  touchCodexIdleTimer();

  const opened = await openOrReuseCodexThread({
    st,
    model: params.model,
    messages: params.messages,
    tools: params.tools,
    conversationId: params.sessionMeta?.conversationId,
    turnId: params.sessionMeta?.turnId,
    forceFreshSession: params.sessionMeta?.forceFreshSession,
  });
  const { threadId } = opened;

  const queue: Array<{ kind: "content" | "thought"; text: string }> = [];
  let done = false;
  let activeCodexTurnId: string | null = null;
  let fallbackFinal = "";
  let turnError: Error | null = null;
  let emittedAny = false;
  let wake: (() => void) | null = null;

  const notify = () => {
    if (!wake) return;
    const fn = wake;
    wake = null;
    fn();
  };

  let idleWatchdog: ReturnType<typeof setTimeout> | null = null;
  const interruptActiveTurn = () => {
    if (activeCodexTurnId) {
      void sendCodexRpc(st, "turn/interrupt", { threadId, turnId: activeCodexTurnId }, 3_000).catch(
        () => {}
      );
    }
  };
  const armIdleWatchdog = (ms: number) => {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    idleWatchdog = setTimeout(() => {
      if (done) return;
      interruptActiveTurn();
      turnError = new Error(`Codex app-server timed out after ${Math.round(ms / 1000)}s without response`);
      done = true;
      notify();
    }, ms);
  };
  armIdleWatchdog(95_000);

  st.threadListeners.set(threadId, {
    onTurnStarted: (tid) => {
      activeCodexTurnId = tid;
      armIdleWatchdog(75_000);
    },
    onChunk: (text) => {
      armIdleWatchdog(75_000);
      queue.push({ kind: "content", text });
      notify();
    },
    onThought: (text) => {
      armIdleWatchdog(75_000);
      queue.push({ kind: "thought", text });
      notify();
    },
    onActivity: () => armIdleWatchdog(75_000),
    onAgentMessageCompleted: (text) => {
      fallbackFinal = text;
    },
    onTurnCompleted: (status, errMsg) => {
      if (status === "failed" && !turnError) {
        turnError = new Error(errMsg || "Codex turn failed");
      }
      if (!emittedAny && queue.length === 0 && fallbackFinal) {
        queue.push({ kind: "content", text: fallbackFinal });
      }
      done = true;
      notify();
    },
  });

  const onAbort = () => {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    interruptActiveTurn();
    turnError = new Error("Request aborted");
    done = true;
    notify();
  };
  if (params.signal) {
    if (params.signal.aborted) onAbort();
    else params.signal.addEventListener("abort", onAbort, { once: true });
  }

  let succeeded = false;
  try {
    const mappedEffort = mapEffortToCodex(params.reasoningEffort);
    await sendCodexRpc(
      st,
      "turn/start",
      {
        threadId,
        cwd: getIsolatedAcpSandboxDir(),
        ...(opened.safeModel && opened.safeModel !== "auto" ? { model: opened.safeModel } : {}),
        ...(mappedEffort ? { effort: mappedEffort } : {}),
        input: toCodexInputBlocks(opened.promptBlocks),
      },
      20_000
    );

    while (!done || queue.length > 0) {
      while (queue.length > 0) {
        const item = queue.shift()!;
        if (item.kind === "thought") {
          yield makeReasoningChunk(meta, item.text);
        } else {
          emittedAny = true;
          yield makeContentChunk(meta, item.text);
        }
      }
      if (!done) {
        await new Promise<void>((r) => {
          wake = r;
        });
      }
    }

    if (turnError && !emittedAny) throw turnError;
    if (!emittedAny) throw new Error("Codex app-server returned an empty response");
    succeeded = true;
    yield makeFinishChunk(meta, "stop");
  } finally {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    params.signal?.removeEventListener("abort", onAbort);
    st.threadListeners.delete(threadId);
    if (succeeded) {
      st.sessions.set(
        opened.conversationKey,
        buildUpdatedSessionEntry({
          sessionId: threadId,
          modelId: opened.safeModel || "default",
          conversationKey: opened.conversationKey,
          planMode: opened.planMode,
          currentMcpToolSig: opened.mcpToolSig,
          turnId: opened.turnId,
          reusedSession: opened.reused,
          prev: opened.prev,
          messages: params.messages,
          responseControls: opened.responseControls,
        })
      );
    } else {
      st.sessions.delete(opened.conversationKey);
    }
  }
}

export async function runCodexAppServerText(params: AgyAcpRunParams): Promise<string> {
  const parts: string[] = [];
  for await (const chunk of streamCodexAppServerChunks(params)) {
    const delta = chunk.choices?.[0]?.delta?.content;
    if (typeof delta === "string" && delta) parts.push(delta);
  }
  return parts.join("").trim();
}
