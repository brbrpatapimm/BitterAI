import type OpenAI from "openai";
import { type ChatCompressionMessage } from "@/lib/bitter-guards";
import { computeContextBudgetStats, semanticCompactConversationHistory } from "@/lib/context-compactor";
import { applyIncomingSessionEvent, readSessionRecoverySnapshot } from "@/lib/chat/session-recovery";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface CompactOnRequestInput {
  isManualCompactTurn: PreparedChatTurn["isManualCompactTurn"];
  computeStepBudgetChars: () => 420000 | 96000 | 44000;
  chatMessages: PreparedChatTurn["chatMessages"];
  fastSemanticSummarizer: ((transcriptText: string, deterministicDraft: string) => Promise<string | null>) | undefined;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  manualCompactRestPrompt: PreparedChatTurn["manualCompactRestPrompt"];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  activeConversationId?: string;
  historyRows?: PreparedChatTurn["historyRows"];
  recoveryDataDir?: string;
  isAcpModelWithoutSummarizer?: boolean;
}

const COMPACT_KEEP_TAIL_ROWS = 4;

export async function compactOnRequest({
  isManualCompactTurn,
  computeStepBudgetChars,
  chatMessages,
  fastSemanticSummarizer,
  turnProgress,
  traceRecorder,
  send,
  manualCompactRestPrompt,
  toolTurn,
  activeConversationId,
  historyRows,
  recoveryDataDir,
  isAcpModelWithoutSummarizer,
}: CompactOnRequestInput) {
  if (isManualCompactTurn) {
    const budget = computeStepBudgetChars();
    const compactRes = await semanticCompactConversationHistory(
      chatMessages as unknown as ChatCompressionMessage[],
      {
        maxChars: budget,
        force: true,
        keepRecentGroups: 2,
        llmSummarize: fastSemanticSummarizer,
      }
    );
    const fallbackReason =
      !compactRes.usedLlm && isAcpModelWithoutSummarizer
        ? "deterministic_for_acp_model"
        : compactRes.telemetry?.fallbackReason ?? null;

    if (compactRes.compacted) {
      turnProgress.forceFreshAcpSessionNextStep = true;
      chatMessages.splice(
        0,
        chatMessages.length,
        ...(compactRes.messages as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[])
      );
      traceRecorder.recordGuard(
        `context_compact:manual_${compactRes.usedLlm ? "llm" : "deterministic"}`
      );
      if (activeConversationId && compactRes.summaryBlock?.trim()) {
        try {
          const { snapshot } = readSessionRecoverySnapshot(activeConversationId, recoveryDataDir);
          const chronoWithIds = [...(historyRows ?? [])]
            .reverse()
            .filter(
              (r): r is { id: string; role: string; content: string; tool_calls: unknown } =>
                "id" in r &&
                typeof r.id === "string" &&
                Boolean(r.id.trim()) &&
                (r.role === "user" || r.role === "assistant") &&
                !(r.role === "user" && /^\/compact\b/i.test((r.content || "").trim()))
            );
          const cutoff = Math.max(0, chronoWithIds.length - COMPACT_KEEP_TAIL_ROWS);
          const compactedMessageIds = chronoWithIds.slice(0, cutoff).map((r) => r.id);
          const tailMessageIds = chronoWithIds.slice(cutoff).map((r) => r.id);
          const nextSeq = snapshot.lastCommittedEventSeq + 1;
          applyIncomingSessionEvent({
            conversationId: activeConversationId,
            baseDataDir: recoveryDataDir,
            event: {
              id: `compact_${activeConversationId}_${nextSeq}_${Date.now()}`,
              seq: nextSeq,
              kind: "compaction_committed",
              summaryBlock: compactRes.summaryBlock.trim(),
              compactedMessageIds,
              tailMessageIds,
              coveredCount: compactedMessageIds.length,
              usedLlm: compactRes.usedLlm,
              fallbackReason,
            },
          });
        } catch {
          // Non-fatal compaction persistence error; keep in-turn compaction active
        }
      }
    }
    send("context_compacted", {
      tier: "semantic",
      manual: true,
      usedLlm: compactRes.usedLlm,
      beforeChars: compactRes.beforeChars,
      afterChars: compactRes.afterChars,
      savedPct: compactRes.savedPct,
      deadEndsCount: compactRes.deadEndsCount,
      telemetry: {
        ...compactRes.telemetry,
        fallbackReason,
      },
    });
    send(
      "context_stats",
      computeContextBudgetStats(
        chatMessages as unknown as ChatCompressionMessage[],
        budget
      )
    );
    if (!manualCompactRestPrompt) {
      const summaryPreview = compactRes.summaryBlock
        ? `\n\n${compactRes.summaryBlock}`
        : "";
      const msgOut = compactRes.compacted
        ? `Session context compacted (**-${compactRes.savedPct}%**, \`${Math.round(compactRes.beforeChars / 4).toLocaleString()} -> ${Math.round(compactRes.afterChars / 4).toLocaleString()} est. tokens\`, mode: ${compactRes.usedLlm ? "Semantic LLM" : "Structured Deterministic"}, Dead-End Ledger: ${compactRes.deadEndsCount} item(s)). Ready for the next step.${summaryPreview}`
        : `Session context is already compact (\`${Math.round(compactRes.beforeChars / 4).toLocaleString()} est. tokens\`); no long history needs compaction yet.`;
      toolTurn.assistantText = msgOut;
      send("text", { text: msgOut });
      turnProgress.forceFinalWrapUp = true;
    }
  }
}
