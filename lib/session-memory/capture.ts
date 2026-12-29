import "server-only";

import crypto from "node:crypto";
import { scanMemorySafety } from "@/lib/bitter-memory";
import { sanitizeMemoryText } from "@/lib/memory/workspace-identity";
import type { VerificationEvidence } from "@/lib/chat/turn-outcome/types";
import {
  applySessionMemoryOps,
  readSessionMemory,
  type StoreScopeInput,
} from "./store";
import {
  isSessionMemoryEnabled,
  normalizeTopicKey,
  type SessionMemoryMutationOp,
} from "./types";

export interface CaptureSessionMemoryInput {
  scope: StoreScopeInput;
  rawUserMessage: string;
  turnId: string;
  eventId?: string;
  sourceMessageId?: string;
  autoMemoryEnabled: boolean;
  frozen?: boolean;
  allowWrite?: boolean;
  aborted?: boolean;
  outcomeStatus?: "success" | "partial" | "error" | "aborted";
  verificationEvidence?: VerificationEvidence | null;
  modifiedFiles?: string[];
  workspaceCwd?: string;
  executedCommands?: Array<{ command: string; exitCode: number }>;
  knownSecrets?: string[];
  isStillAuthorized?: () => boolean;
  baseDataDir?: string;
  onUpdated?: (event: {
    conversationId: string;
    revision: number;
    generation: number;
    changedCount: number;
  }) => void;
}

export interface CaptureSessionMemoryResult {
  captured: boolean;
  changedCount: number;
  reason?:
    | "flag_off"
    | "policy_disabled"
    | "mode_not_auto"
    | "aborted_or_failed"
    | "do_not_store"
    | "no_candidates"
    | "revoked_before_commit"
    | "store_error";
}

const DO_NOT_STORE_RE =
  /\b(?:jangan\s+(?:simpan|catat|ingat|tulis)|tidak\s+usah\s+(?:simpan|catat)|don['’]?t\s+(?:store|save|remember|record)|do\s+not\s+(?:store|save|remember|record))\b/i;

const CORRECTION_INTENT_RE =
  /(?:^|[.!?\n]\s*)(?:koreksi(?:\s+keputusan(?:\s+(?:tadi|sebelumnya))?)?(?:\s+menjadi|\s+ke|\s*[:,-])|ralat(?:\s+keputusan)?\s*[:,-]?|correction\s*[:,-]|change\s+(?:the\s+)?decision(?:\s+to)?|update\s+(?:the\s+)?decision(?:\s+to)?)\s+(.+)/i;

const DECISION_INTENT_RE =
  /(?:^|[.!?\n]\s*)(?:(?:untuk\s+sesi\s+ini\s+)?ingat(?:\s+untuk\s+sesi\s+ini)?(?:\s+keputusan(?:\s+kita)?|\s+bahwa)?\s*[:,-]?|keputusan\s+(?:kita|sesi(?:\s+ini)?)\s*[:,-]?|(?:for\s+this\s+session\s+)?remember(?:\s+for\s+this\s+session)?(?:\s+that|\s+the\s+decision)?\s*[:,-]?|our\s+decision(?:\s+for\s+this\s+session)?\s*(?:is|:))\s+(.+)/i;

const EXPLICIT_STYLE_PREF_RE =
  /\b(english\s+only|bahasa\s+inggris\s+(?:saja|only)|indonesian\s+only|bahasa\s+indonesia\s+(?:saja|only)|no\s+ai\s+slop|tanpa\s+ai\s+slop|(?:semua\s+(?:dokumentasi|teks|komentar|output)|semuanya|balasan)\s+(?:ke|dalam)\s+bahasa\s+(?:inggris|indonesia)|(?:write|rewrite)\s+(?:all|everything)\s+in\s+(?:english|indonesian))\b/i;

const EXPLICIT_SKILL_PREF_RE =
  /\b(?:pakai|gunakan|use)\s+skill\s+([a-z0-9._-]{2,40})\b/i;

const CHECK_OR_BUILD_CMD_RE =
  /(?:^|&&|;|\n)\s*(?:rtk\s+)?(?:npm\s+run\s+(?:check|lint|build|test|typecheck)|pnpm\s+(?:check|lint|build|test|typecheck)|yarn\s+(?:check|lint|build|test)|npx\s+(?:tsc|eslint|vitest|jest)|vitest|jest|pytest|cargo\s+(?:check|test|build)|gradle(?:w)?|mvn|node\s+[^\n;]*lint\.mjs)\b/i;

const VCS_MILESTONE_CMD_RE =
  /(?:^|&&|;|\n)\s*(?:rtk\s+)?(?:git\s+(?:commit|push|tag\s+(?!-[lL]\b|--list\b))|gh\s+(?:pr\s+create|pr\s+merge|repo\s+create|release\s+create))\b/i;

const DRY_RUN_FLAG_RE = /(?:^|\s)(?:--dry-run|-n)(?:\s|$)/i;

const AMBIGUOUS_VALUE_RE = /^(?:itu|ini|tadi|that|this|it|maybe|mungkin|nanti|later)$/i;

/**
 * Strips quoted lines, fenced code blocks, and XML/attachment wrappers so untrusted
 * external text inside a prompt can never trigger automatic session memory capture.
 */
function stripUntrustedSections(raw: string): string {
  return (raw || "")
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/<(attached_file|tool_result|subagent_result|session_memory_data|context_summary)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n")
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .trim();
}

function containsKnownSecret(text: string, knownSecrets?: string[]): boolean {
  if (!knownSecrets || knownSecrets.length === 0) return false;
  for (const s of knownSecrets) {
    if (s && s.length >= 6 && text.includes(s)) return true;
  }
  return false;
}

function deriveTopicKey(text: string, fallback: string): string {
  const lower = text.toLowerCase();
  const helperMatch = lower.match(/\b(?:helper|fungsi|function|nama)\s+(?:adalah\s+|is\s+)?([a-z][a-z0-9_]{2,32})\b/);
  if (helperMatch) return "helper-name";
  if (/\b(?:roundrow|roundline|pembulatan|rounding)\b/.test(lower)) return "rounding-helper";
  if (/\b(?:dfs|kahn|topolog|priority\s+queue|antrean\s+prioritas)\b/.test(lower)) return "dependency-strategy";
  if (/\b(?:ttl|waktu\s+logis|logical\s+time|system\s+clock|jam\s+sistem)\b/.test(lower)) return "cache-clock";
  if (/\b(?:invoice|integer\s+mikro|micro-?int|sen)\b/.test(lower)) return "invoice-unit";
  if (/\b(?:selectlatest|pickrevision|penamaan)\b/.test(lower)) return "ledger-helper";
  const words = lower
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !["yang", "untuk", "sesi", "dengan", "kita", "pakai", "gunakan", "bahwa", "that", "this", "with", "from", "have", "will", "should"].includes(w))
    .slice(0, 3);
  return normalizeTopicKey(words.join("-") || fallback);
}

function isSafeCandidate(text: string, knownSecrets?: string[]): boolean {
  if (!text || text.length < 6 || AMBIGUOUS_VALUE_RE.test(text.trim())) return false;
  if (DO_NOT_STORE_RE.test(text)) return false;
  if (containsKnownSecret(text, knownSecrets)) return false;
  if (!scanMemorySafety(text).safe) return false;
  if (sanitizeMemoryText(text).redacted) return false;
  return true;
}

const CORE_VERIFICATION_CMD_RE =
  /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?[a-z0-9:_-]+(?:\s+[^\r\n;&|}]+)?|npx\s+(?:vitest|jest|tsc|eslint|playwright|mocha|tsx)\b[^\r\n;&|}]*|node\s+--test\b[^\r\n;&|}]*|pytest\b[^\r\n;&|}]*|python(?:3)?\s+-m\s+(?:pytest|unittest)\b[^\r\n;&|}]*|cargo\s+(?:test|check|clippy|build)\b[^\r\n;&|}]*|go\s+(?:test|vet|build)\b[^\r\n;&|}]*|(?:mvn|gradle|gradlew)\s+[a-z0-9:_-]+[^\r\n;&|}]*)/i;

function summarizeVerificationCommand(raw: string): string {
  // Strip PowerShell directory/variable setup preambles, try/catch/if wrappers, and exit-code guards
  // so verified_tool facts stay compact, readable, and focused on the test/build command.
  const withoutSetup = raw
    .split(/\r?\n|;\s*/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        line !== "{" &&
        line !== "}" &&
        !/^}?\s*(?:try|catch|finally)\b/i.test(line) &&
        !/^\$[a-z_][a-z0-9_]*\s*=/i.test(line) &&
        !/^(?:set-location|cd|push-location|pop-location)\b/i.test(line) &&
        !/^if\s*\(\s*\$LASTEXITCODE/i.test(line) &&
        !/^(?:throw|write-error|exit\s+\d+)\b/i.test(line)
    )
    .join("; ");
  let cleaned = (withoutSetup || raw)
    .replace(/;\s*if\s*\(\s*\$LASTEXITCODE[^)]*\)\s*\{[^}]*\}/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (
    /^(?:try|if|for|foreach|while)\b|^\$|@['"]|\}\s*(?:catch|finally)\b/i.test(cleaned) ||
    cleaned.length > 140
  ) {
    const coreMatch = CORE_VERIFICATION_CMD_RE.exec(raw);
    if (coreMatch?.[0]) {
      cleaned = coreMatch[0].replace(/\s+/g, " ").trim();
    }
  }
  const maxLen = 140;
  if (cleaned.length <= maxLen) return cleaned;
  const cut = cleaned.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 60 ? cut.slice(0, lastSpace) : cut).trimEnd()}...`;
}

function buildVerifiedReceiptOp(
  evidence: VerificationEvidence | null | undefined,
  turnId: string,
  knownSecrets?: string[]
): SessionMemoryMutationOp | null {
  if (!evidence) return null;
  if (evidence.status !== "passed") return null;
  if (typeof evidence.exitCode === "number" && evidence.exitCode !== 0) return null;
  if (
    evidence.zeroTestsDetected ||
    evidence.allTestsSkipped ||
    evidence.stale ||
    evidence.modifiedDuringRun
  ) {
    return null;
  }
  // Require real test execution signal, never empty/no-test/skipped prose.
  const rawCmd = (evidence.command || evidence.kind || "").trim();
  if (!rawCmd) return null;
  const cmd = summarizeVerificationCommand(rawCmd);
  const summaryRaw = `${cmd} passed (exit 0)`;
  if (!isSafeCandidate(summaryRaw, knownSecrets)) return null;
  const receiptId = crypto
    .createHash("sha256")
    .update(`${turnId}:${rawCmd}:${evidence.exitCode ?? 0}:${evidence.runId ?? ""}:${evidence.ranAt ?? ""}`)
    .digest("hex")
    .slice(0, 16);
  const snapshotId = evidence.verifiedFingerprint || `S-${turnId}`;
  const topicKey = normalizeTopicKey(`verify:${evidence.kind || "command"}`);
  return {
    type: "add",
    kind: "fact",
    topicKey,
    replacesTopicKey: topicKey,
    ...(topicKey !== "verify:command" ? { alsoSupersedeTopicKeys: ["verify:command"] } : {}),
    value: summaryRaw,
    source: "verified_tool",
    sourceTurnId: turnId,
    receiptId,
    snapshotId,
  };
}

function normalizeModifiedFilePath(raw: string, workspaceCwd?: string): string {
  let clean = raw.trim().replace(/\\/g, "/");
  if (workspaceCwd) {
    const base = workspaceCwd.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (base) {
      const prefix = `${base}/`;
      if (clean.toLowerCase().startsWith(prefix.toLowerCase())) {
        clean = clean.slice(prefix.length);
      }
    }
  }
  return clean.replace(/^\.\/+/, "");
}

function parseModifiedFilesValue(
  value: string,
  workspaceCwd?: string
): { paths: string[]; explicitTotal: number; hiddenCount: number } {
  const colonIdx = value.indexOf(":");
  if (colonIdx < 0) return { paths: [], explicitTotal: 0, hiddenCount: 0 };
  const head = value.slice(0, colonIdx);
  const countMatch = head.match(/\((\d+)\)/);
  const rawList = value.slice(colonIdx + 1);
  const moreMatch = rawList.match(/\(\+(\d+)\s+more\)\s*$/i);
  const hiddenCount = moreMatch ? Number(moreMatch[1]) || 0 : 0;
  const paths = rawList
    .replace(/\s*\(\+\d+\s+more\)\s*$/i, "")
    .split(",")
    .map((p) => normalizeModifiedFilePath(p, workspaceCwd))
    .filter(Boolean);
  const explicitTotal = countMatch ? Number(countMatch[1]) || paths.length + hiddenCount : paths.length + hiddenCount;
  return { paths, explicitTotal, hiddenCount };
}

function extractExistingModifiedFiles(
  entries: Array<{ status: string; topicKey: string; value: string; trackedPaths?: string[] }>,
  workspaceCwd?: string
): {
  activePaths: string[];
  allKnownPaths: Set<string>;
  untrackedFloor: number;
  activeRawValue: string | null;
  hasTrackedPaths: boolean;
} {
  const allKnownPaths = new Set<string>();
  let activePaths: string[] = [];
  let activeRawValue: string | null = null;
  let maxLegacyExplicitTotal = 0;
  let hasTrackedPaths = false;

  for (const entry of entries) {
    if (entry.topicKey !== "session:files-modified") continue;
    const parsed = parseModifiedFilesValue(entry.value, workspaceCwd);
    if (Array.isArray(entry.trackedPaths) && entry.trackedPaths.length > 0) {
      hasTrackedPaths = true;
      for (const tp of entry.trackedPaths) {
        const norm = normalizeModifiedFilePath(String(tp ?? ""), workspaceCwd);
        if (norm) allKnownPaths.add(norm);
      }
    } else {
      for (const p of parsed.paths) allKnownPaths.add(p);
      if (parsed.explicitTotal > maxLegacyExplicitTotal) {
        maxLegacyExplicitTotal = parsed.explicitTotal;
      }
    }
    if (entry.status === "active") {
      activePaths =
        Array.isArray(entry.trackedPaths) && entry.trackedPaths.length > 0
          ? entry.trackedPaths
              .map((tp) => normalizeModifiedFilePath(String(tp ?? ""), workspaceCwd))
              .filter(Boolean)
          : parsed.paths;
      activeRawValue = entry.value;
    }
  }

  // Only apply legacy floor when no exact `trackedPaths` list exists on the entry
  const untrackedFloor = hasTrackedPaths
    ? 0
    : Math.max(0, maxLegacyExplicitTotal - allKnownPaths.size);
  return { activePaths, allKnownPaths, untrackedFloor, activeRawValue, hasTrackedPaths };
}

function buildModifiedFilesOp(
  modifiedFiles: string[] | undefined,
  existingEntries: Array<{ status: string; topicKey: string; value: string; trackedPaths?: string[] }>,
  turnId: string,
  knownSecrets?: string[],
  workspaceCwd?: string
): SessionMemoryMutationOp | null {
  if (!Array.isArray(modifiedFiles) || modifiedFiles.length === 0) return null;
  const prev = extractExistingModifiedFiles(existingEntries, workspaceCwd);
  const newest: string[] = [];
  let addedTrulyNew = false;
  let needsPathNormalization = false;
  for (const raw of modifiedFiles) {
    const clean = normalizeModifiedFilePath(String(raw ?? ""), workspaceCwd);
    if (!clean || clean.length > 140) continue;
    if (
      containsKnownSecret(clean, knownSecrets) ||
      !scanMemorySafety(clean).safe ||
      sanitizeMemoryText(clean).redacted
    ) {
      continue;
    }
    if (!prev.allKnownPaths.has(clean)) addedTrulyNew = true;
    if (!newest.includes(clean)) newest.push(clean);
  }
  if (prev.activeRawValue && workspaceCwd) {
    const baseNorm = workspaceCwd.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    if (baseNorm && prev.activeRawValue.replace(/\\/g, "/").toLowerCase().includes(`${baseNorm}/`)) {
      needsPathNormalization = true;
    }
  }
  const ordered = [
    ...newest,
    ...prev.activePaths.filter((p) => !newest.includes(p)),
    ...Array.from(prev.allKnownPaths).filter((p) => !newest.includes(p) && !prev.activePaths.includes(p)),
  ];
  const hasActive = existingEntries.some(
    (e) => e.status === "active" && e.topicKey === "session:files-modified"
  );
  if (ordered.length === 0 || (!addedTrulyNew && !needsPathNormalization && hasActive)) {
    return null;
  }
  const shown: string[] = [];
  let charBudget = 240;
  for (const p of ordered) {
    const extra = (shown.length > 0 ? 2 : 0) + p.length;
    if (shown.length >= 10 || charBudget - extra < 24) break;
    shown.push(p);
    charBudget -= extra;
  }
  const trackedPaths = ordered.slice(0, 200);
  const uniqueKnownCount = ordered.length;
  const totalCount = uniqueKnownCount + prev.untrackedFloor;
  const remaining = Math.max(0, totalCount - shown.length);
  const suffix = remaining > 0 ? ` (+${remaining} more)` : "";
  const summaryRaw = `Modified files (${totalCount}): ${shown.join(", ")}${suffix}`;
  if (!isSafeCandidate(summaryRaw, knownSecrets)) return null;
  const receiptId = crypto
    .createHash("sha256")
    .update(`files:${turnId}:${totalCount}:${shown.join("|")}`)
    .digest("hex")
    .slice(0, 16);
  return {
    type: "add",
    kind: "fact",
    topicKey: "session:files-modified",
    replacesTopicKey: "session:files-modified",
    value: summaryRaw,
    source: "verified_tool",
    sourceTurnId: turnId,
    receiptId,
    snapshotId: `F-${turnId}`,
    trackedPaths,
  };
}

function stripQuotedArgs(rawCmd: string): string {
  return rawCmd.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
}

function buildExecutedCommandOps(
  executedCommands: Array<{ command: string; exitCode: number }> | undefined,
  suppressCheckFallback: boolean,
  turnId: string,
  knownSecrets?: string[]
): SessionMemoryMutationOp[] {
  if (!Array.isArray(executedCommands) || executedCommands.length === 0) return [];
  const ops: SessionMemoryMutationOp[] = [];
  let lastCheckCmd: string | null = null;
  let lastVcsCmd: string | null = null;
  for (const entry of executedCommands) {
    if (entry.exitCode !== 0) continue;
    const rawCmd = (entry.command || "").trim();
    if (!rawCmd) continue;
    const cmdForMatch = stripQuotedArgs(rawCmd);
    if (!suppressCheckFallback && CHECK_OR_BUILD_CMD_RE.test(cmdForMatch)) {
      lastCheckCmd = rawCmd;
    }
    if (VCS_MILESTONE_CMD_RE.test(cmdForMatch) && !DRY_RUN_FLAG_RE.test(cmdForMatch)) {
      lastVcsCmd = rawCmd;
    }
  }
  if (lastCheckCmd) {
    const cmd = summarizeVerificationCommand(lastCheckCmd);
    const summaryRaw = `${cmd} passed (exit 0)`;
    if (isSafeCandidate(summaryRaw, knownSecrets)) {
      const receiptId = crypto
        .createHash("sha256")
        .update(`check:${turnId}:${lastCheckCmd}`)
        .digest("hex")
        .slice(0, 16);
      ops.push({
        type: "add",
        kind: "fact",
        topicKey: "verify:command",
        replacesTopicKey: "verify:command",
        value: summaryRaw,
        source: "verified_tool",
        sourceTurnId: turnId,
        receiptId,
        snapshotId: `C-${turnId}`,
      });
    }
  }
  if (lastVcsCmd) {
    const cmd = summarizeVerificationCommand(lastVcsCmd);
    const summaryRaw = `VCS completed: ${cmd} (exit 0)`;
    if (isSafeCandidate(summaryRaw, knownSecrets)) {
      const receiptId = crypto
        .createHash("sha256")
        .update(`vcs:${turnId}:${lastVcsCmd}`)
        .digest("hex")
        .slice(0, 16);
      ops.push({
        type: "add",
        kind: "fact",
        topicKey: "session:vcs",
        replacesTopicKey: "session:vcs",
        value: summaryRaw,
        source: "verified_tool",
        sourceTurnId: turnId,
        receiptId,
        snapshotId: `V-${turnId}`,
      });
    }
  }
  return ops;
}

/**
 * Deterministic, zero-LLM session memory extractor.
 * Never promotes entries to global memory, skills, habits, or repo learning.
 */
export function captureSessionMemoryFromTurn(
  input: CaptureSessionMemoryInput
): CaptureSessionMemoryResult {
  if (!isSessionMemoryEnabled()) {
    return { captured: false, changedCount: 0, reason: "flag_off" };
  }
  if (!input.autoMemoryEnabled || input.frozen === true || input.allowWrite === false) {
    return { captured: false, changedCount: 0, reason: "policy_disabled" };
  }
  if (input.aborted || input.outcomeStatus === "aborted" || input.outcomeStatus === "error") {
    return { captured: false, changedCount: 0, reason: "aborted_or_failed" };
  }

  const current = readSessionMemory(input.scope, input.baseDataDir);
  if (!current.ok || !current.snapshot) {
    return { captured: false, changedCount: 0, reason: "store_error" };
  }
  if (current.snapshot.mode !== "auto") {
    return { captured: false, changedCount: 0, reason: "mode_not_auto" };
  }

  const cleanedUser = stripUntrustedSections(input.rawUserMessage);
  if (DO_NOT_STORE_RE.test(cleanedUser)) {
    return { captured: false, changedCount: 0, reason: "do_not_store" };
  }

  const ops: SessionMemoryMutationOp[] = [];
  const corrMatch = cleanedUser.match(CORRECTION_INTENT_RE);
  if (corrMatch?.[1]) {
    const val = corrMatch[1].split(/[.!?\n]/)[0]?.trim() ?? "";
    if (isSafeCandidate(val, input.knownSecrets)) {
      const existingActive = current.snapshot.entries.find(
        (e) => e.status === "active" && (e.kind === "decision" || e.kind === "correction")
      );
      const topicKey = existingActive?.topicKey ?? deriveTopicKey(val, "session-decision");
      ops.push({
        type: "add",
        kind: "correction",
        topicKey,
        replacesTopicKey: topicKey,
        value: val,
        source: "user",
        sourceTurnId: input.turnId,
        sourceMessageId: input.sourceMessageId,
      });
    }
  } else {
    const decMatch = cleanedUser.match(DECISION_INTENT_RE);
    if (decMatch?.[1]) {
      const val = decMatch[1].split(/[.!?\n]/)[0]?.trim() ?? "";
      if (isSafeCandidate(val, input.knownSecrets)) {
        const topicKey = deriveTopicKey(val, "session-decision");
        ops.push({
          type: "add",
          kind: "decision",
          topicKey,
          value: val,
          source: "user",
          sourceTurnId: input.turnId,
          sourceMessageId: input.sourceMessageId,
        });
      }
    } else {
      const styleMatch = cleanedUser.match(EXPLICIT_STYLE_PREF_RE);
      if (styleMatch?.[1]) {
        const label = styleMatch[1].trim();
        const topicKey = /english|inggris|indonesia/i.test(label) ? "output-language" : "writing-style";
        const val =
          topicKey === "output-language"
            ? `Language preference: ${label}`
            : `Writing style preference: ${label}`;
        if (isSafeCandidate(val, input.knownSecrets)) {
          ops.push({
            type: "add",
            kind: "decision",
            topicKey,
            replacesTopicKey: topicKey,
            value: val,
            source: "user",
            sourceTurnId: input.turnId,
            sourceMessageId: input.sourceMessageId,
          });
        }
      }
    }
  }

  const skillMatch = cleanedUser.match(EXPLICIT_SKILL_PREF_RE);
  if (skillMatch?.[1]) {
    const skillName = skillMatch[1].trim();
    const val = `Active skill preference: ${skillName}`;
    if (isSafeCandidate(val, input.knownSecrets)) {
      ops.push({
        type: "add",
        kind: "decision",
        topicKey: "session:skill",
        replacesTopicKey: "session:skill",
        value: val,
        source: "user",
        sourceTurnId: input.turnId,
        sourceMessageId: input.sourceMessageId,
      });
    }
  }

  const receiptOp = buildVerifiedReceiptOp(input.verificationEvidence, input.turnId, input.knownSecrets);
  if (receiptOp) ops.push(receiptOp);

  const filesOp = buildModifiedFilesOp(
    input.modifiedFiles,
    current.snapshot.entries,
    input.turnId,
    input.knownSecrets,
    input.workspaceCwd
  );
  if (filesOp) ops.push(filesOp);

  // Never fall back to raw executedCommands check capture when formal verificationEvidence
  // was evaluated (e.g. rejected for zeroTestsDetected, allTestsSkipped, stale, or failed).
  const suppressCheckFallback = Boolean(receiptOp) || Boolean(input.verificationEvidence);
  const cmdOps = buildExecutedCommandOps(
    input.executedCommands,
    suppressCheckFallback,
    input.turnId,
    input.knownSecrets
  );
  ops.push(...cmdOps);

  if (ops.length === 0) {
    return { captured: false, changedCount: 0, reason: "no_candidates" };
  }

  // Final authorization re-check right before commit (handles async toggles/freezes).
  if (input.isStillAuthorized && !input.isStillAuthorized()) {
    return { captured: false, changedCount: 0, reason: "revoked_before_commit" };
  }

  try {
    const applied = applySessionMemoryOps({
      scope: input.scope,
      origin: "auto",
      expectedRevision: current.snapshot.revision,
      expectedGeneration: current.snapshot.generation,
      turnId: input.turnId,
      eventId: input.eventId ?? `capture:${input.turnId}`,
      operations: ops,
      baseDataDir: input.baseDataDir,
    });
    if (!applied.ok || !applied.snapshot) {
      return { captured: false, changedCount: 0, reason: "store_error" };
    }
    const changedCount = applied.changedCount ?? 0;
    if (changedCount > 0 && input.scope.conversationId) {
      input.onUpdated?.({
        conversationId: input.scope.conversationId,
        revision: applied.snapshot.revision,
        generation: applied.snapshot.generation,
        changedCount,
      });
    }
    return { captured: changedCount > 0, changedCount };
  } catch {
    return { captured: false, changedCount: 0, reason: "store_error" };
  }
}
