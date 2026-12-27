import { getProviderIdFromModel } from "@/lib/subagents/routing";

export type ExtractorMode = "off" | "session_model" | "allowlist_fast";

export interface LessonExtractorPreferences {
  mode: ExtractorMode;
  allowCrossProvider: boolean;
  allowedModels: string[];
}

export const DEFAULT_LESSON_EXTRACTOR_PREFS: LessonExtractorPreferences = {
  mode: "session_model",
  allowCrossProvider: false,
  allowedModels: [],
};

export interface ExtractorCatalogModel {
  id: string;
  available?: boolean;
  executionStatus?: string | null;
  providerId?: string | null;
  providerTier?: string | null;
}

export interface ExtractorPolicyInput {
  ownerId?: string | null;
  workspaceScope?: string | null;
  autoMemoryEnabled?: boolean;
  allowWrite?: boolean;
  frozen?: boolean;
  aborted?: boolean;
  quotaExhausted?: boolean;
  localOnlyPrivacyMode?: boolean;
  sessionModelId?: string | null;
  pinnedModel?: string | null;
  mode?: ExtractorMode;
  allowCrossProvider?: boolean;
  allowedModels?: string[];
  catalogModels?: ExtractorCatalogModel[];
  /** Untrusted provider claim extracted from model text — NEVER used for authorization. */
  claimedProviderFromModelText?: string | null;
  scopeGeneration?: number;
}

export type ExtractorSkipReason =
  | "missing_session_policy"
  | "aborted"
  | "auto_memory_disabled"
  | "write_disabled"
  | "frozen"
  | "quota_exhausted"
  | "extractor_disabled"
  | "missing_session_model"
  | "pinned_model_unavailable"
  | "local_only_blocked"
  | "no_eligible_model"
  | "stale_generation"
  | "unsafe_input"
  | "policy_revoked_inflight";

export type ExtractorPolicyDecision =
  | {
      allowed: false;
      action: "skip";
      reason: ExtractorSkipReason;
      detail: string;
    }
  | {
      allowed: true;
      action: "use";
      modelId: string;
      providerId: string;
      reason:
        | "pinned_session_model"
        | "session_model"
        | "approved_same_provider_allowlist"
        | "approved_cross_provider_allowlist";
      usedAlternative: boolean;
    };

const FAST_MODEL_HINT_RE = /\b(flash|lite|mini|haiku|small|nano|low|instant)\b/i;
const LOCAL_OFFLINE_MODEL_RE = /^local-(?:ollama|lmstudio|llamacpp|atomic|custom)::.+$/i;
const VIRTUAL_SLOT_IDS = new Set([
  "auto",
  "auto:fast",
  "auto:reliable",
  "openrouter/free",
  "fusion",
  "kilo-auto",
  "free-router",
  "auto-route",
  "bazaarlink-auto",
  "logfare-auto",
]);

export function resolveCanonicalExtractorModelId(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  return trimmed.startsWith("custom:") ? trimmed.slice(7).trim() : trimmed;
}

function isLocalModelId(modelId: string, entry?: ExtractorCatalogModel): boolean {
  return LOCAL_OFFLINE_MODEL_RE.test(modelId) || entry?.providerTier === "local";
}

function resolveCanonicalProviderId(modelId: string, entry?: ExtractorCatalogModel): string {
  const parsed = getProviderIdFromModel(modelId);
  if (parsed !== "gateway" && parsed !== "unknown") return parsed;
  const declared = entry?.providerId?.trim().toLowerCase();
  return declared || parsed;
}

function isCatalogEligible(
  modelId: string,
  catalogMap: Map<string, ExtractorCatalogModel>,
  hasCatalog: boolean
): { eligible: boolean; entry?: ExtractorCatalogModel } {
  const lower = modelId.toLowerCase();
  if (VIRTUAL_SLOT_IDS.has(lower)) {
    return { eligible: false };
  }
  if (!hasCatalog) {
    return { eligible: true };
  }
  const entry = catalogMap.get(lower);
  if (!entry) return { eligible: false };
  if (entry.available === false) return { eligible: false, entry };
  if (entry.executionStatus === "exhausted" || entry.executionStatus === "slot") {
    return { eligible: false, entry };
  }
  return { eligible: true, entry };
}

function skip(reason: ExtractorSkipReason, detail: string): ExtractorPolicyDecision {
  return { allowed: false, action: "skip", reason, detail };
}

function checkGatePreconditions(input: ExtractorPolicyInput | null | undefined): ExtractorPolicyDecision | null {
  if (!input) {
    return skip("missing_session_policy", "No resolved session policy supplied.");
  }
  const ownerId = (input.ownerId ?? "").trim();
  const workspaceScope = (input.workspaceScope ?? "").trim();
  if (!ownerId || !workspaceScope) {
    return skip("missing_session_policy", "Verified owner and workspace scope are required.");
  }
  if (input.aborted) {
    return skip("aborted", "Extraction cancelled because request or turn was aborted.");
  }
  if (input.autoMemoryEnabled !== true) {
    return skip("auto_memory_disabled", "Auto-memory is disabled for this owner or workspace.");
  }
  if (input.allowWrite === false) {
    return skip("write_disabled", "Automatic learning writes are disabled for this workspace.");
  }
  if (input.frozen === true) {
    return skip("frozen", "Lesson extraction is frozen by rollback policy.");
  }
  if (input.quotaExhausted === true) {
    return skip("quota_exhausted", "Extraction skipped because provider quota is exhausted.");
  }
  if (input.mode === "off") {
    return skip("extractor_disabled", "Background lesson extraction is turned off.");
  }
  return null;
}

/**
 * Pure server-side policy resolver controlling which model/provider (if any) may
 * receive sanitized post-turn content for structured lesson extraction.
 *
 * Fail-closed invariants:
 * - Missing owner, workspace, or explicit session policy always skips (0 client calls).
 * - Hard pin never falls back silently to another model or provider.
 * - Cross-provider alternatives require BOTH `allowCrossProvider: true` AND allowlist membership.
 * - Empty allowlist never grants free selection across the catalog.
 * - Sub-agent fallback permissions are never implicitly inherited here.
 */
export function resolveExtractorPolicy(
  input: ExtractorPolicyInput | null | undefined
): ExtractorPolicyDecision {
  const blocked = checkGatePreconditions(input);
  if (blocked) return blocked;
  const policy = input!;

  const mode: ExtractorMode = policy.mode ?? "session_model";
  const localOnly = policy.localOnlyPrivacyMode === true;
  const catalogList = Array.isArray(policy.catalogModels) ? policy.catalogModels : [];
  const hasCatalog = catalogList.length > 0;
  const catalogMap = new Map<string, ExtractorCatalogModel>();
  for (const m of catalogList) {
    const cid = resolveCanonicalExtractorModelId(m.id);
    if (cid) catalogMap.set(cid.toLowerCase(), { ...m, id: cid });
  }

  const pinnedId = resolveCanonicalExtractorModelId(policy.pinnedModel);
  const sessionId = resolveCanonicalExtractorModelId(policy.sessionModelId);

  // 1. Explicit hard pin wins unconditionally and never falls back to another model.
  if (pinnedId) {
    const check = isCatalogEligible(pinnedId, catalogMap, hasCatalog);
    if (!check.eligible) {
      return skip(
        "pinned_model_unavailable",
        `Pinned model "${pinnedId}" is unavailable; silent fallback is disabled.`
      );
    }
    const resolvedId = check.entry?.id ?? pinnedId;
    if (localOnly && !isLocalModelId(resolvedId, check.entry)) {
      return skip(
        "local_only_blocked",
        `Pinned model "${resolvedId}" is blocked in local-only privacy mode.`
      );
    }
    return {
      allowed: true,
      action: "use",
      modelId: resolvedId,
      providerId: resolveCanonicalProviderId(resolvedId, check.entry),
      reason: "pinned_session_model",
      usedAlternative: false,
    };
  }

  if (!sessionId) {
    return skip("missing_session_model", "No verified session model was resolved for this turn.");
  }

  const sessionCheck = isCatalogEligible(sessionId, catalogMap, hasCatalog);
  const sessionCanonical = sessionCheck.entry?.id ?? sessionId;
  const sessionProvider = resolveCanonicalProviderId(sessionCanonical, sessionCheck.entry);
  const sessionAllowed =
    sessionCheck.eligible && (!localOnly || isLocalModelId(sessionCanonical, sessionCheck.entry));

  // 2. Approved allowlist alternative (only when explicitly enabled and non-empty).
  if (mode === "allowlist_fast" && Array.isArray(policy.allowedModels) && policy.allowedModels.length > 0) {
    const allowCross = policy.allowCrossProvider === true;
    const seen = new Set<string>();
    const eligibleAlts: Array<{
      id: string;
      providerId: string;
      crossProvider: boolean;
      isFast: boolean;
    }> = [];

    for (const raw of policy.allowedModels) {
      const candId = resolveCanonicalExtractorModelId(raw);
      if (!candId) continue;
      const lower = candId.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);

      const check = isCatalogEligible(candId, catalogMap, hasCatalog);
      if (!check.eligible) continue;
      const resolvedId = check.entry?.id ?? candId;
      if (localOnly && !isLocalModelId(resolvedId, check.entry)) continue;

      const candProvider = resolveCanonicalProviderId(resolvedId, check.entry);
      const crossProvider = candProvider !== sessionProvider;
      if (crossProvider && !allowCross) continue;

      eligibleAlts.push({
        id: resolvedId,
        providerId: candProvider,
        crossProvider,
        isFast: FAST_MODEL_HINT_RE.test(resolvedId),
      });
    }

    if (eligibleAlts.length > 0) {
      eligibleAlts.sort((a, b) => {
        if (a.crossProvider !== b.crossProvider) return a.crossProvider ? 1 : -1;
        if (a.isFast !== b.isFast) return a.isFast ? -1 : 1;
        return 0;
      });
      const chosen = eligibleAlts[0];
      return {
        allowed: true,
        action: "use",
        modelId: chosen.id,
        providerId: chosen.providerId,
        reason: chosen.crossProvider
          ? "approved_cross_provider_allowlist"
          : "approved_same_provider_allowlist",
        usedAlternative: chosen.id.toLowerCase() !== sessionCanonical.toLowerCase(),
      };
    }
  }

  // 3. Default: session model only (never invent an unapproved fallback).
  if (sessionAllowed) {
    return {
      allowed: true,
      action: "use",
      modelId: sessionCanonical,
      providerId: sessionProvider,
      reason: "session_model",
      usedAlternative: false,
    };
  }

  if (localOnly && !isLocalModelId(sessionCanonical, sessionCheck.entry)) {
    return skip(
      "local_only_blocked",
      `Session model "${sessionCanonical}" is blocked in local-only privacy mode.`
    );
  }
  return skip(
    "no_eligible_model",
    `Session model "${sessionCanonical}" is unavailable and no approved extractor alternative qualifies.`
  );
}

export function normalizeLessonExtractorPreferences(raw: unknown): LessonExtractorPreferences {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mode: ExtractorMode =
    rec.mode === "off" || rec.mode === "allowlist_fast" || rec.mode === "session_model"
      ? rec.mode
      : DEFAULT_LESSON_EXTRACTOR_PREFS.mode;
  const allowCrossProvider = rec.allowCrossProvider === true;
  const allowedModels = Array.isArray(rec.allowedModels)
    ? [...new Set(rec.allowedModels.map((v) => resolveCanonicalExtractorModelId(String(v ?? ""))).filter(Boolean))].slice(0, 12)
    : [];
  return { mode, allowCrossProvider, allowedModels };
}
