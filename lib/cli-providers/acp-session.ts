import "server-only";

import type OpenAI from "openai";
import {
  buildToolCallNameMap,
  computeMessageSignature,
  extractText,
} from "./message-utils";
import { formatDeltaMessagesForReuse } from "./prompt-format";
import {
  ACP_SESSION_IDLE_MS,
  type AcpPromptBlock,
  type ActiveAcpTurnSession,
} from "./types";

export interface AcpReuseDecision {
  reuse: boolean;
  mode: "in-turn" | "cross-turn" | "fresh";
  deltaMessages: unknown[];
}

export interface AcpReuseCheckParams {
  messages: unknown[];
  modelId: string;
  conversationKey: string;
  planMode: boolean;
  mcpToolSig: string | null;
  turnId: string;
  forceFreshSession?: boolean;
  now?: number;
}

function extractCrossTurnSystemDeltas(messages: unknown[]): string[] {
  const firstSys = messages.find(
    (m) => m && typeof m === "object" && (m as { role?: string }).role === "system"
  ) as { content?: unknown } | undefined;
  const sysText = firstSys ? extractText(firstSys.content) : "";
  if (!sysText) return [];
  const deltas: string[] = [];
  for (const tag of ["active_skill", "resume_checkpoint", "no_second_interview"]) {
    const re = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "i");
    const match = re.exec(sysText);
    if (match?.[0]) deltas.push(match[0]);
  }
  return deltas;
}

function tryInTurnReuse(
  prev: ActiveAcpTurnSession,
  messages: unknown[],
  sameTurn: boolean
): AcpReuseDecision | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (computeMessageSignature(messages[i]) === prev.lastSentMsgSig) {
      if (i < messages.length - 1) {
        return { reuse: true, mode: "in-turn", deltaMessages: messages.slice(i + 1) };
      }
      break;
    }
  }
  if (sameTurn && messages.length > prev.sentCount) {
    return { reuse: true, mode: "in-turn", deltaMessages: messages.slice(prev.sentCount) };
  }
  return null;
}

/**
 * Bounds warm CLI thread reuse across user turns so long-running sessions automatically
 * rotate to a clean, freshly compacted context before upstream KV/thread degradation or
 * autoregressive degeneracy loops occur (in-turn tool loops remain seamlessly reused).
 */
export const MAX_ACP_CROSS_TURN_REUSES = 6;
export const MAX_ACP_CUMULATIVE_STEPS_BEFORE_ROTATE = 40;

function tryCrossTurnReuse(
  prev: ActiveAcpTurnSession,
  messages: unknown[],
  turnId: string
): AcpReuseDecision | null {
  if (
    (prev.crossTurnReuseCount ?? 0) >= MAX_ACP_CROSS_TURN_REUSES ||
    (prev.cumulativeStepsCount ?? 0) >= MAX_ACP_CUMULATIVE_STEPS_BEFORE_ROTATE
  ) {
    return null;
  }
  const lastMsg = messages[messages.length - 1] as { role?: string; content?: unknown } | undefined;
  if (lastMsg?.role !== "user") return null;

  let userTurnCount = 0;
  for (const m of messages) {
    if (m && typeof m === "object" && (m as { role?: string }).role === "user") {
      userTurnCount += 1;
    }
  }
  const lastUserSig = computeMessageSignature(lastMsg);
  const isNewTurn =
    (Boolean(turnId && prev.turnId) && turnId !== prev.turnId) ||
    (!turnId &&
      (userTurnCount > prev.userTurnCount ||
        (lastUserSig !== "" && lastUserSig !== prev.lastUserMsgSig)));

  if (!isNewTurn) return null;
  const sysDeltas = extractCrossTurnSystemDeltas(messages).map((text) => ({
    role: "system",
    content: text,
  }));
  // Preserve ALL trailing stacked consecutive user messages (e.g. when a user fires 2-3
  // rapid follow-ups in a row without an assistant reply in between) so no earlier
  // constraint is silently dropped during warm ACP session reuse.
  const trailingUserMsgs: unknown[] = [];
  for (let i = messages.length - 1; i >= 0 && trailingUserMsgs.length < 6; i--) {
    const m = messages[i] as { role?: string } | undefined;
    if (m?.role === "user") trailingUserMsgs.unshift(m);
    else break;
  }
  const newUserCount =
    userTurnCount > prev.userTurnCount
      ? Math.min(trailingUserMsgs.length, userTurnCount - prev.userTurnCount)
      : 1;
  const forwardedUsers =
    trailingUserMsgs.length > 0 ? trailingUserMsgs.slice(-Math.max(1, newUserCount)) : [lastMsg];
  return { reuse: true, mode: "cross-turn", deltaMessages: [...sysDeltas, ...forwardedUsers] };
}

export function resolveAcpSessionReuse(
  prev: ActiveAcpTurnSession | null,
  params: AcpReuseCheckParams
): AcpReuseDecision {
  const fresh: AcpReuseDecision = { reuse: false, mode: "fresh", deltaMessages: [] };
  const now = params.now ?? Date.now();
  if (
    params.forceFreshSession ||
    !prev ||
    prev.busy ||
    prev.modelId !== params.modelId ||
    prev.conversationKey !== params.conversationKey ||
    prev.planMode !== params.planMode ||
    now - prev.lastUsedAt >= ACP_SESSION_IDLE_MS
  ) {
    return fresh;
  }

  if (params.mcpToolSig !== null && prev.mcpToolSig !== params.mcpToolSig) {
    return fresh;
  }

  const { messages } = params;
  if (messages.length === 0) return fresh;

  const sameTurn = Boolean(params.turnId && prev.turnId && params.turnId === prev.turnId);
  const hasToolMessages = messages.some(
    (m) => m && typeof m === "object" && (m as { role?: string }).role === "tool"
  );

  if (prev.lastSentMsgSig && (sameTurn || hasToolMessages)) {
    const inTurn = tryInTurnReuse(prev, messages, sameTurn);
    if (inTurn) return inTurn;
  }

  if (!hasToolMessages) {
    const crossTurn = tryCrossTurnReuse(prev, messages, params.turnId);
    if (crossTurn) return crossTurn;
  }

  return fresh;
}

export function extractSystemFlags(messages: unknown[]): {
  planMode: boolean;
  responseControls: string;
} {
  const firstSysMsg = messages.find(
    (m) => m && typeof m === "object" && (m as { role?: string }).role === "system"
  ) as { content?: unknown } | undefined;
  const sysContent = typeof firstSysMsg?.content === "string" ? firstSysMsg.content : "";
  return {
    planMode: sysContent.includes("<plan_mode>"),
    responseControls:
      sysContent.match(/<response_controls>[\s\S]*?<\/response_controls>/)?.[0] ?? "",
  };
}

export function buildReusedPromptBlocks(params: {
  prev: ActiveAcpTurnSession;
  deltaMessages: unknown[];
  messages: unknown[];
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] | undefined;
  responseControls: string;
}): AcpPromptBlock[] {
  const { prev, deltaMessages, messages, tools, responseControls } = params;
  const toolCallNameById = buildToolCallNameMap(messages);
  const delta = formatDeltaMessagesForReuse(deltaMessages, toolCallNameById, {
    omitToolReminder: !tools || tools.length === 0,
  });
  const styleChanged =
    Boolean(responseControls) && responseControls !== (prev.lastResponseControls ?? "");
  const hasNewUserDelta = deltaMessages.some(
    (m) => m && typeof m === "object" && (m as { role?: string }).role === "user"
  );
  const noTablesActive = responseControls.includes("NO MARKDOWN TABLES");
  const stylePrefix = styleChanged
    ? `[Updated User Personalization — apply strictly from this turn onward]\n${responseControls}\n\n`
    : hasNewUserDelta && noTablesActive && prev.userTurnCount >= 2
      ? `[Style reminder: NO Markdown tables unless the user explicitly asks for one. Use short prose or bullets.]\n\n`
      : "";
  return [{ type: "text", text: `${stylePrefix}${delta.text}` }, ...delta.images];
}

export function buildUpdatedSessionEntry(params: {
  sessionId: string;
  modelId: string;
  conversationKey: string;
  planMode: boolean;
  currentMcpToolSig: string | null;
  turnId: string;
  messages: unknown[];
  reusedSession: boolean;
  prev: ActiveAcpTurnSession | null;
  responseControls: string;
}): ActiveAcpTurnSession {
  const { messages, prev, reusedSession, currentMcpToolSig } = params;
  const lastUserMsg = [...messages]
    .reverse()
    .find((m) => m && typeof m === "object" && (m as { role?: string }).role === "user");
  const currentLastUserSig = lastUserMsg
    ? computeMessageSignature(lastUserMsg)
    : (prev?.lastUserMsgSig ?? "");
  const currentUserCount = messages.filter(
    (m) => m && typeof m === "object" && (m as { role?: string }).role === "user"
  ).length;
  const lastMsg = messages[messages.length - 1];
  const currentLastSentSig = lastMsg ? computeMessageSignature(lastMsg) : "";
  const effectiveMcpToolSig =
    currentMcpToolSig ?? (reusedSession && prev ? prev.mcpToolSig : "none");

  const isCrossTurnIncrement =
    reusedSession &&
    prev !== null &&
    Boolean(params.turnId ? params.turnId !== prev.turnId : currentUserCount > prev.userTurnCount);

  return {
    sessionId: params.sessionId,
    modelId: params.modelId,
    conversationKey: params.conversationKey,
    planMode: params.planMode,
    mcpToolSig: effectiveMcpToolSig,
    turnId: params.turnId,
    sentCount: messages.length,
    lastSentMsgSig: currentLastSentSig,
    lastUserMsgSig: currentLastUserSig,
    userTurnCount: currentUserCount,
    lastUsedAt: Date.now(),
    busy: false,
    lastResponseControls: params.responseControls,
    crossTurnReuseCount: reusedSession && prev
      ? (prev.crossTurnReuseCount ?? 0) + (isCrossTurnIncrement ? 1 : 0)
      : 0,
    cumulativeStepsCount: reusedSession && prev
      ? (prev.cumulativeStepsCount ?? 0) + 1
      : 1,
  };
}
