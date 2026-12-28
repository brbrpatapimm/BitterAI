import { persistTurnTrace } from "@/lib/chat/turn-state";
import { getBitterDataDir } from "@/lib/mcp-store";
import { getBitterSkillsDir } from "@/lib/skills/types";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import { readAgentPreferences } from "@/lib/agent-context";
import { parseModelSelection } from "@/lib/models";
import { getLearningPolicy } from "@/lib/learning/lesson-candidates-store";
import { getEpisodicScopeGeneration } from "@/lib/memory/episodic";
import {
  buildLearningEvidenceFromTurn,
  evaluateVerifiedFixEligibility,
} from "@/lib/learning/evidence";
import { runPostTurnStructuredLessonExtraction } from "@/lib/learning/small-model-runner";
import { captureSessionMemoryFromTurn } from "@/lib/session-memory/capture";
import { NO_WORKSPACE_NAMESPACE } from "@/lib/session-memory/scope";
import { isSessionMemoryEnabled } from "@/lib/session-memory/types";
import { mapOutcomeToLegacyTrace } from "@/lib/chat/turn-outcome/decision";
import type { TurnCompletionOutcome } from "@/lib/prompt-queue";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface LearnFromChatTurnInput {
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  finalContentText: string;
  turnOutcome?: TurnCompletionOutcome;
  agentPrefs: PreparedChatTurn["agentPrefs"];
  message: PreparedChatTurn["message"];
  historyRows: PreparedChatTurn["historyRows"];
  isLocalMode: PreparedChatTurn["isLocalMode"];
  localCwd: PreparedChatTurn["localCwd"];
  auth?: PreparedChatTurn["auth"];
  liveCatalog?: PreparedChatTurn["liveCatalog"];
  knownSecrets?: PreparedChatTurn["knownSecrets"];
  effectivePreset?: PreparedChatTurn["effectivePreset"];
  signal?: AbortSignal;
}

export interface CaptureTurnSessionMemoryInput {
  auth?: PreparedChatTurn["auth"];
  activeConversationId?: string;
  activeWorkspaceId?: string;
  learningWorkspaceScope?: string;
  turnId: string;
  sourceMessageId?: string;
  message: string;
  agentPrefs: PreparedChatTurn["agentPrefs"];
  verificationEvidence?: import("@/lib/chat/turn-outcome/types").VerificationEvidence | null;
  modifiedFiles?: string[];
  workspaceCwd?: string;
  executedCommands?: Array<{ command: string; exitCode: number }>;
  knownSecrets?: string[];
  aborted?: boolean;
  outcomeStatus?: "success" | "partial" | "error" | "aborted";
  signal?: AbortSignal;
  onUpdated?: (event: {
    conversationId: string;
    revision: number;
    generation: number;
    changedCount: number;
  }) => void;
}

/**
 * Captures explicit session decisions/receipts BEFORE SSE `done` so the UI
 * receives `session_memory_updated` before `terminalEmitted` closes the stream.
 * Always scopes to raw `activeWorkspaceId` (matching `/api/docs`, recall, and undo).
 */
export function captureTurnSessionMemory(input: CaptureTurnSessionMemoryInput): void {
  try {
    const ownerId = input.auth?.userId?.trim() || "";
    const conversationId = input.activeConversationId?.trim() || "";
    if (!isSessionMemoryEnabled() || !ownerId || !conversationId) return;
    const policyScope = input.learningWorkspaceScope?.trim() || "global";
    const smPolicy = getLearningPolicy({ ownerId, workspaceScope: policyScope });
    const rawWorkspaceId = input.activeWorkspaceId?.trim() || NO_WORKSPACE_NAMESPACE;
    captureSessionMemoryFromTurn({
      scope: { ownerId, workspaceId: rawWorkspaceId, conversationId, lineageId: "root" },
      rawUserMessage: input.message,
      turnId: input.turnId,
      sourceMessageId: input.sourceMessageId,
      autoMemoryEnabled:
        input.agentPrefs.autoMemoryEnabled &&
        smPolicy.autoMemoryEnabled &&
        smPolicy.allowWrite &&
        !smPolicy.frozen,
      frozen: smPolicy.frozen,
      allowWrite: smPolicy.allowWrite,
      aborted: Boolean(input.aborted) || Boolean(input.signal?.aborted) || input.outcomeStatus === "aborted",
      outcomeStatus: input.outcomeStatus ?? "success",
      verificationEvidence: input.verificationEvidence ?? null,
      modifiedFiles: input.modifiedFiles,
      workspaceCwd: input.workspaceCwd,
      executedCommands: input.executedCommands,
      knownSecrets: input.knownSecrets,
      isStillAuthorized: () => {
        if (input.signal?.aborted) return false;
        const freshPrefs = readAgentPreferences();
        if (!freshPrefs.autoMemoryEnabled) return false;
        const freshPolicy = getLearningPolicy({ ownerId, workspaceScope: policyScope });
        return freshPolicy.autoMemoryEnabled && freshPolicy.allowWrite && !freshPolicy.frozen;
      },
      onUpdated: input.onUpdated,
    });
  } catch (err) {
    reportSwallowedError("session-memory", "captureTurnSessionMemory", err);
  }
}

export function learnFromChatTurn({
    turnProgress,
    toolTurn,
    traceRecorder,
    finalContentText,
    turnOutcome,
    agentPrefs,
    message,
    historyRows,
    isLocalMode,
    localCwd,
    auth,
    liveCatalog,
    knownSecrets,
    effectivePreset,
    signal,
   }: LearnFromChatTurnInput) {
  try {
    if (turnProgress.fallbackFrom && turnProgress.fallbackFrom !== toolTurn.modelUsed) {
      traceRecorder.recordFailover(turnProgress.fallbackFrom, toolTurn.modelUsed, "runtime_failover");
    }
    const legacyOutcome = turnOutcome
      ? mapOutcomeToLegacyTrace(turnOutcome.status, turnOutcome.noChangesReason)
      : "success";
    traceRecorder.transition(
      legacyOutcome === "aborted" ? "aborted" : legacyOutcome === "error" ? "failed" : "done"
    );
    const finalTrace = traceRecorder.finalize({
      outcome: legacyOutcome,
      assistantChars: finalContentText.length,
      modelUsed: toolTurn.modelUsed,
      ...(turnOutcome && !turnOutcome.normal ? { errorSummary: turnOutcome.summary } : {}),
    });
    persistTurnTrace(finalTrace);
    if (agentPrefs.autoMemoryEnabled && legacyOutcome !== "aborted" && !signal?.aborted && message.trim()) {
      const prevSkillsUsed = (historyRows ?? [])
        .slice(1)
        .find((r) => r.role === "assistant");
      const prevToolsArr = Array.isArray(prevSkillsUsed?.tool_calls)
        ? (prevSkillsUsed.tool_calls as Array<{ kind?: string; skills?: Array<{ slug?: string; name?: string }> }>)
        : [];
      const prevSkillNames = prevToolsArr
        .filter((t) => t?.kind === "skills_used" && Array.isArray(t.skills))
        .flatMap((t) => (t.skills ?? []).map((s) => s.slug || s.name || "").filter(Boolean));

      const workspaceScope = finalTrace.workspaceScope || "global";
      const ownerId = auth?.userId?.trim() || "";
      const learningPolicy = ownerId
        ? getLearningPolicy({ ownerId, workspaceScope })
        : null;
      const episodicScopeGeneration = getEpisodicScopeGeneration(workspaceScope);
      const learningEvidence = buildLearningEvidenceFromTurn({
        traceId: finalTrace.turnId,
        ownerId,
        workspaceScope,
        sourceTurnId: finalTrace.turnId,
        turnOutcome,
        verificationEvidence: toolTurn.verificationEvidence ?? null,
        hadPreEditFailure: toolTurn.hadPreEditVerificationFailure,
      });
      const verifiedEligibility = evaluateVerifiedFixEligibility(learningEvidence);

      reflectAndLearnFromTurn(finalTrace, {
        userMessage: message,
        assistantReply: finalContentText,
        previousTurnSkills: prevSkillNames,
        cwd: isLocalMode ? localCwd : undefined,
        baseDataDir: getBitterDataDir(),
        skillsDir: getBitterSkillsDir(),
        ownerId: ownerId || undefined,
        receiptId: learningEvidence.receiptId ?? undefined,
        learningEvidence,
        expectedScopeGeneration: episodicScopeGeneration,
        autoMemoryEnabled:
          agentPrefs.autoMemoryEnabled &&
          (learningPolicy ? learningPolicy.autoMemoryEnabled && learningPolicy.allowWrite && !learningPolicy.frozen : true),
      });

      // Strictly derive extractor authorization from verified owner, workspace policy,
      // and session model — NEVER inherit sub-agent cross-provider permissions.
      if (ownerId && learningPolicy) {
        const parsedPreset = parseModelSelection(effectivePreset);
        const pinnedModel =
          parsedPreset.preset === "custom" ? parsedPreset.customModel : null;
        const extractorPrefs = agentPrefs.lessonExtractor;
        const snapshotGeneration = learningPolicy.scopeGeneration;
        const verificationPassed = verifiedEligibility.eligible;
        const verificationSummary = toolTurn.verificationEvidence
          ? `category=${toolTurn.verificationEvidence.kind ?? "command"} status=${toolTurn.verificationEvidence.status} exit=${toolTurn.verificationEvidence.exitCode ?? "?"}`
          : undefined;
        void runPostTurnStructuredLessonExtraction({
          userMessage: message,
          assistantReply: finalContentText,
          workspaceScope,
          verificationPassed,
          verificationSummary,
          knownSecrets,
          signal,
          catalogSnapshot: liveCatalog?.models,
          sessionPolicy: {
            ownerId,
            workspaceScope,
            autoMemoryEnabled: agentPrefs.autoMemoryEnabled && learningPolicy.autoMemoryEnabled,
            allowWrite: learningPolicy.allowWrite,
            frozen: learningPolicy.frozen,
            aborted: Boolean(signal?.aborted),
            localOnlyPrivacyMode: agentPrefs.localOnlyPrivacyMode,
            sessionModelId: toolTurn.modelUsed,
            pinnedModel,
            mode: extractorPrefs?.mode ?? "session_model",
            allowCrossProvider: extractorPrefs?.allowCrossProvider === true,
            allowedModels: extractorPrefs?.allowedModels ?? [],
            scopeGeneration: snapshotGeneration,
          },
          isStillAuthorized: () => {
            if (signal?.aborted) return false;
            const freshPrefs = readAgentPreferences();
            if (!freshPrefs.autoMemoryEnabled) return false;
            if (freshPrefs.lessonExtractor?.mode === "off") return false;
            const freshPolicy = getLearningPolicy({ ownerId, workspaceScope });
            return (
              freshPolicy.autoMemoryEnabled &&
              freshPolicy.allowWrite &&
              !freshPolicy.frozen &&
              freshPolicy.scopeGeneration === snapshotGeneration
            );
          },
        });
      }
    }
  } catch (err) {
    reportSwallowedError("self-learning", "learnFromChatTurn", err);
  }
}
