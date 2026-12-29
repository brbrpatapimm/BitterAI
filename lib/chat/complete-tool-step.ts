import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface CompleteToolStepInput {
  preserveFinalWithPlanOnly: boolean;
  calls: import("@/lib/stream-guard").ParsedToolCall[];
  toolStep: import("@/lib/chat/tools/context").ToolStepState;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  message: PreparedChatTurn["message"];
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  turnDirectVisionImages: { label: string; dataUrl: string; }[];
  chatMessages: PreparedChatTurn["chatMessages"];
  collectedToolItems?: import("@/lib/types").AgentToolItem[];
}

function buildAskUserFallbackSummary(
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress,
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState,
  collectedToolItems?: import("@/lib/types").AgentToolItem[]
): string {
  const parts: string[] = [];
  const lastProse = turnProgress.lastStepText.trim();
  if (lastProse) {
    parts.push(lastProse);
  }
  const appliedFiles = Array.from(
    new Set(
      (collectedToolItems ?? [])
        .filter(
          (i): i is import("@/lib/types").FileProposal =>
            i.kind === "write_file" && i.status === "applied" && Boolean(i.path)
        )
        .map((i) => i.path)
    )
  );
  if (appliedFiles.length > 0 && !appliedFiles.some((f) => lastProse.includes(f))) {
    const shown = appliedFiles.slice(-6).join(", ");
    const extra = appliedFiles.length > 6 ? ` (+${appliedFiles.length - 6} more)` : "";
    parts.push(`Progress saved across ${appliedFiles.length} file(s): ${shown}${extra}.`);
  }
  const askItem = [...(collectedToolItems ?? [])]
    .reverse()
    .find((i): i is import("@/lib/types").UserQuestionItem => i.kind === "ask_user");
  if (askItem && askItem.questions.length > 0) {
    const qLines = askItem.questions.map((q) => `- ${q.question}`).join("\n");
    if (!parts.some((p) => p.includes(askItem.questions[0].question))) {
      parts.push(`Waiting for your choice to continue:\n${qLines}`);
    }
  }
  if (parts.length === 0 && toolTurn.hadFileEdits) {
    parts.push("Progress has been saved. Please select an option above to continue.");
  }
  return parts.join("\n\n") || "Please select your preferred options above to continue.";
}

export function completeToolStep({
  preserveFinalWithPlanOnly,
  calls,
  toolStep,
  turnProgress,
  toolTurn,
  send,
  turnDirectVisionImages,
  chatMessages,
  collectedToolItems,
}: CompleteToolStepInput) {
  if (preserveFinalWithPlanOnly) {
    return "break" as const;
  }

  // Hard loop-breaker escalation: if every tool call in this step was blocked repeatedly,
  // force an immediate tool-free final wrap-up instead of looping forever.
  if (calls.length > 0 && toolStep.blockedCallsInStep === calls.length) {
    turnProgress.consecutiveBlockedSteps += 1;
    turnProgress.totalBlockedSteps += 1;
    if (turnProgress.consecutiveBlockedSteps >= 4 || turnProgress.totalBlockedSteps >= 8) {
      turnProgress.exitedByLoopBreaker = true;
      if (toolTurn.assistantText.trim().length >= 80) {
        return "break" as const;
      }
      turnProgress.forceFinalWrapUp = true;
    }
  } else {
    turnProgress.consecutiveBlockedSteps = 0;
  }

  // Stop immediately once an interactive ask_user dock has been shown — avoids wasting an extra
  // 15-25s LLM round-trip & quota just to emit a filler line above the clickable options.
  if (toolStep.emittedInteractiveAskUser) {
    turnProgress.emittedInteractiveAskUser = true;
    if (!toolTurn.assistantText.trim()) {
      const askCaption = buildAskUserFallbackSummary(turnProgress, toolTurn, collectedToolItems);
      toolTurn.assistantText = askCaption;
      send("delta", { text: askCaption });
    }
    return "break" as const;
  }

  if (toolStep.emittedInteractivePlan) {
    turnProgress.emittedInteractivePlan = true;
    return "break" as const;
  }

  if (turnDirectVisionImages.length > 0) {
    chatMessages.push({
      role: "user",
      content: [
        {
          type: "text",
          text: `[Attached live screenshot(s): ${turnDirectVisionImages.map((i) => i.label).join(", ")}]`,
        },
        ...turnDirectVisionImages.slice(-2).map((img) => ({
          type: "image_url" as const,
          image_url: { url: img.dataUrl },
        })),
      ],
    });
  }
}
