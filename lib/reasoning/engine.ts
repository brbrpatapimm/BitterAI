import type { EffortLevel } from "@/lib/types";
import type { TaskComplexityTier } from "@/lib/complexity-router";

export type ReasoningProtocolMode =
  | "hypothesis_ledger"
  | "repo_grounding"
  | "blast_radius"
  | "scope_boundary"
  | "evidence_grounding"
  | "premise_check";

export interface ReasoningProtocolInput {
  message: string;
  complexityTier: TaskComplexityTier;
  isPlanMode: boolean;
  isDeepCoding: boolean;
  autoDeepResearch: boolean;
  isDesktopControlTurn: boolean;
  canUseLocalFs: boolean;
}

export interface ReasoningProtocolDecision {
  active: boolean;
  modes: ReasoningProtocolMode[];
  promptBlock: string;
}

const DEBUG_OR_FAILURE_RE =
  /\b(?:bug|error|fail(?:ed|ing|ure)?|crash|exception|traceback|stack\s*trace|race\s+condition|deadlock|memory\s+leak|intermittent|flaky|regression|broken|why\s+(?:is|does|did)|kenapa|mengapa|error\s+merah|galat|rusak|analisa\s+log|analisis\s+log|ga\s+play|tidak\s+jalan|macet|stuck)\b/i;

const PERF_OR_OPTIMIZE_RE =
  /\b(?:cpu|ram|memory|memori|lag|ngedet|tersendat|stutter|delay|latency|lambat|slow|spike|melonjak|lonjakan|bottleneck|optimasi|optimize|optimization|efisien|efficient|efficiency|performa|performance|profile|profil(?:ing)?|hang|freeze)\b/i;

const RISKY_CHANGE_RE =
  /\b(?:refactor|rombak|migra(?:te|si|tion)|architect(?:ure)?|arsitektur|security|keamanan|auth|oauth|schema|database|sql|concurrency|thread|lock|delete|hapus\s+fitur|multi-?file)\b/i;

const HOSTING_OR_DEPLOY_RE =
  /\b(?:deploy|hosting|vps|panel|wispbyte|enzonic|pterodactyl|ptero|railway|render|vercel|heroku|fly\.io|remote\s+server|server\s+(?:gratis|free|bot|remote|online)|pindah(?:kan)?\s+(?:hosting|server)|migra(?:si|te)\s+(?:server|hosting|bot)|jalan(?:kan)?\s+(?:di\s+)?(?:server|hosting|cloud))\b/i;

const PREMISE_TRAP_RE =
  /\b(?:apakah\s+benar|is\s+it\s+true|bukankah|isn['’]t\s+it|bandingkan|compare|vs\.?|versus|trade-?off|sebaiknya|which\s+is\s+better|mana\s+yang\s+lebih|apakah\s+ada\s+solusi|apakah\s+bisa)\b/i;

/**
 * Builds a compact, high-signal reasoning protocol strictly for complex / ambiguous /
 * high-stakes turns (`deep` tier, debugging, performance diagnosis, architecture, `/plan`, or deep research).
 * Returns empty on routine/instant/desktop turns so simple chat stays zero-overhead.
 */
export function buildReasoningProtocolDirective(
  input: ReasoningProtocolInput
): ReasoningProtocolDecision {
  if (input.isDesktopControlTurn) {
    return { active: false, modes: [], promptBlock: "" };
  }

  const msg = (input.message || "").trim();
  const isDebug = DEBUG_OR_FAILURE_RE.test(msg);
  const isPerf = PERF_OR_OPTIMIZE_RE.test(msg);
  const isRisky = RISKY_CHANGE_RE.test(msg);
  const isHostingOrDeploy = HOSTING_OR_DEPLOY_RE.test(msg);
  const isPremiseOrCompare = PREMISE_TRAP_RE.test(msg);
  const qualifies =
    input.complexityTier === "deep" ||
    input.isPlanMode ||
    input.autoDeepResearch ||
    (input.canUseLocalFs && (isDebug || isPerf || isHostingOrDeploy)) ||
    (input.isDeepCoding && isRisky);

  if (!qualifies) {
    return { active: false, modes: [], promptBlock: "" };
  }

  const modes: ReasoningProtocolMode[] = [];
  const rules: string[] = [];

  if (isDebug || isPerf || input.complexityTier === "deep") {
    modes.push("hypothesis_ledger");
    rules.push(
      "HYPOTHESIS LEDGER & ANTI-RECENCY-BIAS: Before editing or declaring root cause on any non-trivial bug or CPU/latency spike, rank 2-3 plausible root-cause hypotheses—explicitly testing at least one pre-existing cause unrelated to your most recent edit—and run the single fastest discriminating check first; edit only after evidence confirms the culprit."
    );
  }
  if (input.canUseLocalFs && (isDebug || isPerf || isRisky || input.isPlanMode || input.complexityTier === "deep")) {
    modes.push("repo_grounding");
    rules.push(
      "VERIFY-BEFORE-PROPOSING (NO REPO AMNESIA): Inspect recent `git log -n 8 --oneline` and the actual hot-path source files or live logs BEFORE recommending fixes or optimizations. NEVER propose an optimization already implemented in the repository. Read complete relevant code sections in one call instead of 4-5 tiny slices, and prefer `virtual_browser(action='wait_for')` over repeated tab-polling."
    );
  }
  if (input.canUseLocalFs && (isRisky || input.isPlanMode || input.complexityTier === "deep")) {
    modes.push("blast_radius");
    rules.push(
      "BLAST-RADIUS PRE-CHECK: Before altering shared contracts, concurrency, auth, or schemas, check callers (`find_callers`/`get_dependency_graph`), boundary edge cases (null/0/abort/retry), and safe rollback."
    );
  }
  if (input.canUseLocalFs && (isHostingOrDeploy || isRisky || input.isPlanMode || input.complexityTier === "deep")) {
    modes.push("scope_boundary");
    rules.push(
      "SCOPE BOUNDARY & TRANSPARENCY: Never silently substitute local PC processes/hosting for a remote hosting or deploy task, never create unrequested recurring automations (`schedule_automation`), and explicitly report every file you edited (including temporary local workarounds) before finishing."
    );
  }
  if (input.autoDeepResearch || isPremiseOrCompare || input.complexityTier === "deep") {
    modes.push("evidence_grounding");
    rules.push(
      "EVIDENCE GROUNDING: Separate verified full-read/code facts from assumptions; if sources conflict on versions or dates, surface the contradiction explicitly with exact dates."
    );
  }
  if (isPremiseOrCompare || input.isPlanMode) {
    modes.push("premise_check");
    rules.push(
      "PREMISE CHECK: Test hidden assumptions in the prompt before committing — if a premise is false or outdated, correct it concisely with evidence instead of validating it."
    );
  }

  if (modes.length === 0) {
    return { active: false, modes: [], promptBlock: "" };
  }

  const promptBlock = [
    `<reasoning_protocol modes="${modes.join(",")}">`,
    ...rules.map((r) => `- ${r}`),
    "</reasoning_protocol>",
  ].join("\n");

  return { active: true, modes, promptBlock };
}

export interface MidTurnEscalationInput {
  baseEffort: EffortLevel;
  stepIndex: number;
  hadRecentError: boolean;
  verificationPassedCleanly: boolean;
  isActiveDesktopContext: boolean;
  consecutiveVerifyFailures?: number;
  unrecoveredStuckDetector?: boolean;
  unrecoveredLoopBreaker?: boolean;
  failedEditAttempts?: number;
}

export interface MidTurnEscalationDecision {
  effort: EffortLevel;
  escalated: boolean;
  reason: string;
}

/**
 * Dynamically escalates mid-turn reasoning effort when a turn hits concrete trouble
 * (verification failure, stuck oscillation, repeated edit failures, or loop breaker),
 * while dialing down cleanly to `medium` on routine post-verification summary steps.
 */
export function resolveMidTurnReasoningEscalation(
  input: MidTurnEscalationInput
): MidTurnEscalationDecision {
  if (input.isActiveDesktopContext) {
    return { effort: "low", escalated: false, reason: "desktop_fast_mode" };
  }

  const hasConcreteTrouble =
    (input.consecutiveVerifyFailures ?? 0) >= 1 ||
    Boolean(input.unrecoveredStuckDetector) ||
    Boolean(input.unrecoveredLoopBreaker) ||
    (!input.verificationPassedCleanly && (input.failedEditAttempts ?? 0) >= 2);

  if (hasConcreteTrouble) {
    const escalatedEffort: EffortLevel =
      input.baseEffort === "max"
        ? "max"
        : input.baseEffort === "low"
          ? "medium"
          : "high";
    return {
      effort: escalatedEffort,
      escalated: escalatedEffort !== input.baseEffort,
      reason:
        (input.consecutiveVerifyFailures ?? 0) >= 1
          ? "verify_failure_escalation"
          : input.unrecoveredStuckDetector
            ? "stuck_detector_escalation"
            : input.unrecoveredLoopBreaker
              ? "loop_breaker_escalation"
              : "edit_failure_escalation",
    };
  }

  if (input.baseEffort === "low" || input.baseEffort === "medium") {
    return { effort: input.baseEffort, escalated: false, reason: "preserve_base_effort" };
  }
  if (input.stepIndex < 2 || input.hadRecentError) {
    return { effort: input.baseEffort, escalated: false, reason: "initial_or_error_recovery" };
  }
  if (input.verificationPassedCleanly) {
    return { effort: "medium", escalated: false, reason: "post_verification_summary" };
  }
  return { effort: input.baseEffort, escalated: false, reason: "default_base_effort" };
}

export interface GroundableResearchSource {
  index: number;
  domain: string;
  url: string;
  readDepth?: "full_read" | "snippet_only" | "local";
  isPrimarySource?: boolean;
  excerpt?: string;
}

export interface ResearchClaimGroundingReport {
  groundingConfidence: "high" | "medium" | "low";
  fullReadCount: number;
  snippetOnlyCount: number;
  primaryCount: number;
  versionConflicts: Array<{ productOrScope: string; versions: string[]; sources: number[] }>;
  yearSpread: { minYear: number; maxYear: number } | null;
  promptBlock: string;
}

const VERSION_MENTION_RE = /\b([A-Za-z][A-Za-z0-9.+-]{1,18})\s+v?(\d+\.\d+(?:\.\d+)?)\b/g;
const YEAR_RE = /\b(202[0-9])\b/g;

/**
 * Deterministic claim-to-evidence grounding & cross-source contradiction analyzer
 * for Deep Research synthesis. Surfaces full-read vs snippet-only confidence and
 * flags conflicting product version numbers or multi-year date drift across sources.
 */
export function analyzeResearchClaimGrounding(
  sources: GroundableResearchSource[]
): ResearchClaimGroundingReport {
  let fullReadCount = 0;
  let snippetOnlyCount = 0;
  let primaryCount = 0;

  const versionsByProduct = new Map<string, { versions: Set<string>; sources: Set<number> }>();
  let minYear = Infinity;
  let maxYear = -Infinity;

  for (const s of sources) {
    if (s.readDepth === "full_read" || s.readDepth === "local") fullReadCount += 1;
    else snippetOnlyCount += 1;
    if (s.isPrimarySource) primaryCount += 1;

    const text = (s.excerpt || "").slice(0, 6_000);
    if (!text) continue;

    VERSION_MENTION_RE.lastIndex = 0;
    let vm: RegExpExecArray | null;
    while ((vm = VERSION_MENTION_RE.exec(text)) !== null) {
      const prod = vm[1].toLowerCase();
      if (/^(?:version|release|http|tls|rfc|es|v|step|page|section|chapter|part|fig|table)$/i.test(prod)) {
        continue;
      }
      const ver = vm[2];
      const bucket = versionsByProduct.get(prod) ?? { versions: new Set(), sources: new Set() };
      bucket.versions.add(ver);
      bucket.sources.add(s.index);
      versionsByProduct.set(prod, bucket);
    }

    YEAR_RE.lastIndex = 0;
    let ym: RegExpExecArray | null;
    while ((ym = YEAR_RE.exec(text)) !== null) {
      const yr = Number(ym[1]);
      if (yr < minYear) minYear = yr;
      if (yr > maxYear) maxYear = yr;
    }
  }

  const versionConflicts: Array<{ productOrScope: string; versions: string[]; sources: number[] }> = [];
  for (const [prod, bucket] of versionsByProduct.entries()) {
    if (bucket.versions.size >= 2 && bucket.sources.size >= 2) {
      versionConflicts.push({
        productOrScope: prod,
        versions: Array.from(bucket.versions).sort(),
        sources: Array.from(bucket.sources).sort((a, b) => a - b),
      });
    }
  }

  const yearSpread =
    Number.isFinite(minYear) && Number.isFinite(maxYear) && maxYear > minYear
      ? { minYear, maxYear }
      : null;

  const groundingConfidence: "high" | "medium" | "low" =
    fullReadCount >= 2 && primaryCount >= 1
      ? "high"
      : fullReadCount >= 1
        ? "medium"
        : "low";

  const lines: string[] = [
    `<claim_grounding_audit confidence="${groundingConfidence}" full_read="${fullReadCount}" snippet_only="${snippetOnlyCount}" primary="${primaryCount}">`,
    "- Anchor every concrete statistic, date, and version claim strictly to `[full_read]` sources; qualify any `[snippet_only]` claim explicitly.",
  ];
  if (versionConflicts.length > 0) {
    lines.push(
      `- CROSS-SOURCE VERSION CONFLICTS DETECTED: ${versionConflicts
        .slice(0, 4)
        .map((c) => `${c.productOrScope} (${c.versions.join(" vs ")} across sources [${c.sources.join(",")}])`)
        .join("; ")}. Reconcile by citing exact release dates and prioritizing the latest primary source.`
    );
  }
  if (yearSpread && yearSpread.maxYear - yearSpread.minYear >= 2) {
    lines.push(
      `- TEMPORAL SPREAD: Sources span ${yearSpread.minYear}-${yearSpread.maxYear}. Prefer ${yearSpread.maxYear} facts for current status and explicitly date older figures.`
    );
  }
  lines.push("</claim_grounding_audit>");

  return {
    groundingConfidence,
    fullReadCount,
    snippetOnlyCount,
    primaryCount,
    versionConflicts,
    yearSpread,
    promptBlock: lines.join("\n"),
  };
}
