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
  /\b(english\s+only|bahasa\s+inggris\s+(?:saja|only)|indonesian\s+only|bahasa\s+indonesia\s+(?:saja|only)|no\s+ai\s+slop|tanpa\s+ai\s+slop)\b/i;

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

function summarizeVerificationCommand(raw: string): string {
  // Strip PowerShell directory/variable setup preambles and exit-code guards so
  // verified_tool facts stay compact, readable, and focused on the test/build command.
  const withoutSetup = raw
    .split(/\r?\n|;\s*/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !/^\$[a-z_][a-z0-9_]*\s*=/i.test(line) &&
        !/^(?:set-location|cd|push-location)\b/i.test(line) &&
        !/^if\s*\(\s*\$LASTEXITCODE/i.test(line)
    )
    .join("; ");
  const cleaned = (withoutSetup || raw)
    .replace(/;\s*if\s*\(\s*\$LASTEXITCODE[^)]*\)\s*\{[^}]*\}/gi, "")
    .replace(/\s+/g, " ")
    .trim();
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
  return {
    type: "add",
    kind: "fact",
    topicKey: normalizeTopicKey(`verify:${evidence.kind || "command"}`),
    value: summaryRaw,
    source: "verified_tool",
    sourceTurnId: turnId,
    receiptId,
    snapshotId,
  };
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
            value: val,
            source: "user",
            sourceTurnId: input.turnId,
            sourceMessageId: input.sourceMessageId,
          });
        }
      }
    }
  }

  const receiptOp = buildVerifiedReceiptOp(input.verificationEvidence, input.turnId, input.knownSecrets);
  if (receiptOp) ops.push(receiptOp);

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
