import "server-only";
import { fetchLiveModels, getClientForModel } from "@/lib/llm";
import {
  extractLessonWithSmallModel,
  sanitizeExtractorText,
  stagePendingLesson,
} from "@/lib/learning/structured-lesson-extractor";
import {
  resolveExtractorPolicy,
  type ExtractorCatalogModel,
  type ExtractorPolicyInput,
  type ExtractorSkipReason,
} from "@/lib/learning/extractor-policy";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";

export interface ExtractorTelemetryEvent {
  status: "skipped" | "staged" | "deduped" | "no_lesson" | "error";
  reason: string;
  modelId: string | null;
  providerId: string | null;
  usedAlternative: boolean;
  durationMs: number;
  promptChars: number;
  completionTokens: number | null;
}

export interface ExtractorRunResult {
  ok: boolean;
  action: "skipped" | "staged" | "deduped" | "rejected" | "no_lesson" | "error";
  reason: ExtractorSkipReason | string;
  modelId?: string;
  providerId?: string;
  usedAlternative?: boolean;
  durationMs: number;
}

/**
 * Runs post-turn small-model structured lesson extraction off the critical response path.
 * Enforces explicit session provider policy, redaction, safety checks, abort, and
 * pre-write authorization rechecks BEFORE dispatching or staging any lesson.
 */
export async function runPostTurnStructuredLessonExtraction(params: {
  userMessage: string;
  assistantReply: string;
  workspaceScope: string;
  verificationPassed: boolean;
  verificationSummary?: string;
  baseDataDir?: string;
  timeoutMs?: number;
  sessionPolicy?: ExtractorPolicyInput;
  catalogSnapshot?: ExtractorCatalogModel[];
  knownSecrets?: string[];
  signal?: AbortSignal;
  isStillAuthorized?: () => boolean;
  onTelemetry?: (event: ExtractorTelemetryEvent) => void;
}): Promise<ExtractorRunResult> {
  const startedAt = Date.now();
  const finish = (
    result: Omit<ExtractorRunResult, "durationMs">,
    telemetry?: { promptChars?: number; completionTokens?: number | null }
  ): ExtractorRunResult => {
    const durationMs = Date.now() - startedAt;
    const statusMap: Record<ExtractorRunResult["action"], ExtractorTelemetryEvent["status"]> = {
      skipped: "skipped",
      rejected: "skipped",
      staged: "staged",
      deduped: "deduped",
      no_lesson: "no_lesson",
      error: "error",
    };
    params.onTelemetry?.({
      status: statusMap[result.action],
      reason: String(result.reason),
      modelId: result.modelId ?? null,
      providerId: result.providerId ?? null,
      usedAlternative: Boolean(result.usedAlternative),
      durationMs,
      promptChars: telemetry?.promptChars ?? 0,
      completionTokens: telemetry?.completionTokens ?? null,
    });
    return { ...result, durationMs };
  };

  if (!params.userMessage.trim() || !params.assistantReply.trim()) {
    return finish({ ok: false, action: "skipped", reason: "empty_turn_content" });
  }

  // Fail closed when session policy is absent (never fall back to free catalog ranking).
  const initialDecision = resolveExtractorPolicy({
    ...params.sessionPolicy,
    aborted: Boolean(params.signal?.aborted || params.sessionPolicy?.aborted),
    catalogModels: params.catalogSnapshot ?? params.sessionPolicy?.catalogModels,
  });
  if (!initialDecision.allowed) {
    return finish({ ok: false, action: "skipped", reason: initialDecision.reason });
  }

  if (params.isStillAuthorized && !params.isStillAuthorized()) {
    return finish({ ok: false, action: "skipped", reason: "policy_revoked_inflight" });
  }

  // Sanitize & safety-check content BEFORE fetching catalog or creating any provider client.
  const userCheck = sanitizeExtractorText(params.userMessage, 600, params.knownSecrets);
  const replyCheck = sanitizeExtractorText(params.assistantReply, 600, params.knownSecrets);
  const verCheck = params.verificationSummary
    ? sanitizeExtractorText(params.verificationSummary, 240, params.knownSecrets)
    : { text: "", hadSecrets: false, safe: true };
  if (!userCheck.safe || !replyCheck.safe || !verCheck.safe) {
    return finish({ ok: false, action: "skipped", reason: "unsafe_input" });
  }

  try {
    const providedCatalog = params.catalogSnapshot ?? params.sessionPolicy?.catalogModels;
    const liveCatalog =
      providedCatalog && providedCatalog.length > 0
        ? providedCatalog
        : (await fetchLiveModels()).models;

    if (params.signal?.aborted) {
      return finish({ ok: false, action: "skipped", reason: "aborted" });
    }
    if (params.isStillAuthorized && !params.isStillAuthorized()) {
      return finish({ ok: false, action: "skipped", reason: "policy_revoked_inflight" });
    }

    const decision = resolveExtractorPolicy({
      ...params.sessionPolicy,
      aborted: Boolean(params.signal?.aborted || params.sessionPolicy?.aborted),
      catalogModels: liveCatalog,
    });
    if (!decision.allowed) {
      return finish({ ok: false, action: "skipped", reason: decision.reason });
    }

    let promptChars = 0;
    let completionTokens: number | null = null;
    const extracted = await extractLessonWithSmallModel({
      userMessage: userCheck.text,
      assistantReply: replyCheck.text,
      verificationPassed: params.verificationPassed,
      verificationSummary: verCheck.text || undefined,
      knownSecrets: params.knownSecrets,
      completer: async (prompt) => {
        if (params.signal?.aborted) return null;
        if (params.isStillAuthorized && !params.isStillAuthorized()) return null;
        promptChars = prompt.length;
        const clientInfo = getClientForModel(decision.modelId);
        if (!clientInfo?.client) return null;
        const controller = new AbortController();
        const onParentAbort = () => controller.abort();
        params.signal?.addEventListener("abort", onParentAbort, { once: true });
        const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 8000);
        try {
          const resp = await clientInfo.client.chat.completions.create(
            {
              model: clientInfo.upstreamModel,
              temperature: 0,
              max_tokens: 260,
              messages: [
                {
                  role: "system",
                  content:
                    "You extract at most one durable lesson as strict JSON matching the requested schema, or return null.",
                },
                { role: "user", content: prompt },
              ],
            },
            { signal: controller.signal }
          );
          completionTokens =
            typeof resp.usage?.completion_tokens === "number"
              ? resp.usage.completion_tokens
              : null;
          return resp.choices?.[0]?.message?.content ?? null;
        } finally {
          clearTimeout(timer);
          params.signal?.removeEventListener("abort", onParentAbort);
        }
      },
    });

    // Re-check authorization & abort AFTER inference returns, BEFORE writing anything.
    if (params.signal?.aborted) {
      return finish(
        {
          ok: false,
          action: "skipped",
          reason: "aborted",
          modelId: decision.modelId,
          providerId: decision.providerId,
          usedAlternative: decision.usedAlternative,
        },
        { promptChars, completionTokens }
      );
    }
    if (params.isStillAuthorized && !params.isStillAuthorized()) {
      return finish(
        {
          ok: false,
          action: "skipped",
          reason: "policy_revoked_inflight",
          modelId: decision.modelId,
          providerId: decision.providerId,
          usedAlternative: decision.usedAlternative,
        },
        { promptChars, completionTokens }
      );
    }

    if (!extracted.ok) {
      return finish(
        {
          ok: false,
          action: "rejected",
          reason: extracted.reason,
          modelId: decision.modelId,
          providerId: decision.providerId,
          usedAlternative: decision.usedAlternative,
        },
        { promptChars, completionTokens }
      );
    }
    if (!extracted.lesson) {
      return finish(
        {
          ok: true,
          action: "no_lesson",
          reason: "no_durable_lesson",
          modelId: decision.modelId,
          providerId: decision.providerId,
          usedAlternative: decision.usedAlternative,
        },
        { promptChars, completionTokens }
      );
    }

    const staged = stagePendingLesson({
      lesson: extracted.lesson,
      workspaceScope: params.workspaceScope,
      ownerId: params.sessionPolicy?.ownerId ?? undefined,
      scopeGeneration: params.sessionPolicy?.scopeGeneration,
      verificationPassed: params.verificationPassed,
      baseDataDir: params.baseDataDir,
    });
    return finish(
      {
        ok: staged.ok,
        action: staged.action === "staged" ? "staged" : staged.action === "deduped" ? "deduped" : "rejected",
        reason: staged.reason ?? decision.reason,
        modelId: decision.modelId,
        providerId: decision.providerId,
        usedAlternative: decision.usedAlternative,
      },
      { promptChars, completionTokens }
    );
  } catch (err) {
    reportSwallowedError("self-learning", "runPostTurnStructuredLessonExtraction", err);
    return finish({
      ok: false,
      action: "error",
      reason: err instanceof Error ? err.message : "extractor_error",
    });
  }
}
