import { extractMustKeepFacts, type MustKeepFact } from "@/lib/compactor/must-keep";
import { isTemporaryOverrideClause } from "@/lib/instructions/normalizer";
import { normalizeWorkspaceRelativePath } from "@/lib/compactor/constraint-targets";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";

export type InstructionOrigin = "user" | "trusted_replay" | "inferred_candidate";
export type InstructionKind = "constraint" | "correction" | "decision" | "task" | "preference";
export type InstructionOperation = "add" | "replace" | "revoke" | "complete" | "clarify";
export type InstructionAction = "read" | "edit" | "delete" | "execute" | "push" | "deploy" | "other";
export type InstructionLifetime = "turn" | "task" | "conversation" | "workspace" | "global";
export type InstructionEffect = "deny" | "prefer" | "limit" | "require";
export type InstructionConfidence = "explicit" | "ambiguous" | "inferred";

export interface InstructionTarget {
  type: "workspace" | "folder" | "file" | "topic";
  key: string;
}

export interface InstructionEvent {
  id: string;
  ownerKey: string;
  workspaceKey: string;
  conversationId: string;
  branchId: string;
  sourceMessageId: string;
  sequence: number;
  clause: number;
  origin: InstructionOrigin;
  kind: InstructionKind;
  operation: InstructionOperation;
  action?: InstructionAction;
  target?: InstructionTarget;
  lifetime: InstructionLifetime;
  topic?: string;
  effect?: InstructionEffect;
  safeValue?: string;
  confidence: InstructionConfidence;
  supersedes?: string[];
  version: number;
}

export interface InstructionStateScope {
  ownerKey: string;
  workspaceKey: string;
  conversationId: string;
  branchId: string;
  forkSequence?: number;
  activeTurnId?: string;
  includeScopedDefaults?: boolean;
}

export interface InstructionStateTrace {
  sourceEventCount: number;
  dedupedCount: number;
  activeConstraints: number;
  activePreferences: number;
  activeCorrections: number;
  openTasks: number;
  resolvedTasks: number;
  pendingClarifications: number;
  revokedCount: number;
  supersededCount: number;
  conflictsCount: number;
  ignoredInferredCount: number;
}

export interface UnifiedInstructionState {
  ownerKey: string;
  workspaceKey: string;
  conversationId: string;
  branchId: string;
  upToSequence: number;
  activeConstraints: InstructionEvent[];
  activePreferences: InstructionEvent[];
  /** Underlying durable defaults preserved underneath active temporary turn/task overrides. */
  shadowedDefaults: InstructionEvent[];
  activeCorrections: InstructionEvent[];
  openTasks: InstructionEvent[];
  resolvedTaskIds: string[];
  pendingClarifications: InstructionEvent[];
  revokedIds: string[];
  supersededIds: string[];
  trace: InstructionStateTrace;
}

export interface ToolPolicyRule {
  eventId: string;
  action: InstructionAction;
  targetType: InstructionTarget["type"];
  targetKey: string;
  effect: InstructionEffect;
  workspaceKey: string;
  lifetime: InstructionLifetime;
  reason: string;
}

export function isUnifiedInstructionStateEnabled(): boolean {
  return process.env.BITTER_UNIFIED_INSTRUCTION_STATE !== "0";
}

const ORIGIN_PRIORITY: Record<InstructionOrigin, number> = {
  inferred_candidate: 0,
  trusted_replay: 1,
  user: 2,
};

const LIFETIME_RANK: Record<InstructionLifetime, number> = {
  turn: 1,
  task: 2,
  conversation: 3,
  workspace: 4,
  global: 5,
};

function normalizeTargetKey(target: InstructionTarget): string {
  if (target.type === "file") return normalizeWorkspaceRelativePath(target.key);
  if (target.type === "folder") {
    const norm = normalizeWorkspaceRelativePath(target.key).replace(/\/+$/, "");
    return norm ? `${norm}/` : "";
  }
  return target.key.trim().toLowerCase().replace(/\s+/g, " ");
}

function sameTarget(a?: InstructionTarget, b?: InstructionTarget): boolean {
  if (!a || !b) return !a && !b;
  if (a.type !== b.type) return false;
  return normalizeTargetKey(a) === normalizeTargetKey(b);
}

function sameAction(a?: InstructionAction, b?: InstructionAction): boolean {
  const aa = a ?? "other";
  const bb = b ?? "other";
  if (aa === "other" || bb === "other") return true;
  return aa === bb;
}

function sortEventsDeterministically(events: InstructionEvent[]): InstructionEvent[] {
  return [...events].sort((a, b) => {
    if (a.sequence !== b.sequence) return a.sequence - b.sequence;
    if (a.clause !== b.clause) return a.clause - b.clause;
    const oDiff = ORIGIN_PRIORITY[a.origin] - ORIGIN_PRIORITY[b.origin];
    if (oDiff !== 0) return oDiff;
    return a.id.localeCompare(b.id);
  });
}

function isTemporaryLifetime(lt: InstructionLifetime): boolean {
  return lt === "turn" || lt === "task";
}

function eventMatchesScope(ev: InstructionEvent, scope: InstructionStateScope): boolean {
  if (ev.ownerKey !== scope.ownerKey) return false;
  if (ev.workspaceKey !== scope.workspaceKey) return false;
  if (ev.conversationId !== scope.conversationId) return false;
  if (ev.branchId !== scope.branchId) return false;
  if (typeof scope.forkSequence === "number" && ev.sequence > scope.forkSequence) return false;
  return true;
}

function normalizeEvent(ev: InstructionEvent): InstructionEvent {
  return {
    ...ev,
    target: ev.target ? { type: ev.target.type, key: normalizeTargetKey(ev.target) } : undefined,
    topic: ev.topic?.trim().toLowerCase(),
  };
}

/**
 * Pure deterministic reducer converting InstructionEvents into one authoritative state.
 * - Sorted strictly by (sequence, clause, origin) — never wall-clock or async arrival time.
 * - Deduplicates by (sourceMessageId, clause) so double replay is byte-for-byte identical.
 * - Strictly isolates owner, workspace, conversation, branch, and forkSequence.
 * - Never allows inferred_candidate events to revoke/override explicit user rules.
 */
export function reduceInstructionEvents(
  rawEvents: InstructionEvent[],
  scope: InstructionStateScope
): UnifiedInstructionState {
  const scoped = rawEvents.filter((ev) => eventMatchesScope(ev, scope));
  const sorted = sortEventsDeterministically(scoped.map(normalizeEvent));

  const seenKeys = new Set<string>();
  const deduped: InstructionEvent[] = [];
  let dedupedCount = 0;
  for (const ev of sorted) {
    const key = `${ev.sourceMessageId}:${ev.clause}:${ev.kind}:${ev.operation}:${ev.target?.type ?? ""}:${ev.target?.key ?? ""}:${ev.topic ?? ""}`;
    if (seenKeys.has(key)) {
      dedupedCount += 1;
      continue;
    }
    seenKeys.add(key);
    deduped.push(ev);
  }

  const activeConstraints = new Map<string, InstructionEvent>();
  const durablePreferences = new Map<string, InstructionEvent>();
  const tempPreferences = new Map<string, InstructionEvent>();
  const activeCorrections = new Map<string, InstructionEvent>();
  const openTasks = new Map<string, InstructionEvent>();
  const resolvedTaskIds = new Set<string>();
  const pendingClarifications = new Map<string, InstructionEvent>();
  const revokedIds = new Set<string>();
  const supersededIds = new Set<string>();

  let conflictsCount = 0;
  let ignoredInferredCount = 0;
  let upToSequence = 0;

  for (const ev of deduped) {
    if (ev.sequence > upToSequence) upToSequence = ev.sequence;

    // Untrusted candidates may never mutate permissions, revoke rules, or override explicit state.
    if (ev.origin === "inferred_candidate") {
      ignoredInferredCount += 1;
      continue;
    }

    if (ev.operation === "clarify" || ev.confidence === "ambiguous") {
      pendingClarifications.set(ev.id, ev);
      continue;
    }

    if (ev.operation === "revoke") {
      const exactOnly = ev.topic === "exact_target_only";
      for (const [id, cur] of Array.from(activeConstraints.entries())) {
        if (exactOnly && cur.topic === "permanent") continue;
        const targetMatches = exactOnly
          ? sameTarget(cur.target, ev.target)
          : (ev.target?.type === "workspace" && ev.target.key === "*") ||
            sameTarget(cur.target, ev.target);
        if (targetMatches && sameAction(cur.action, ev.action)) {
          activeConstraints.delete(id);
          revokedIds.add(id);
        }
      }
      if (ev.topic) {
        for (const [tKey, cur] of Array.from(durablePreferences.entries())) {
          if (tKey === ev.topic) {
            durablePreferences.delete(tKey);
            revokedIds.add(cur.id);
          }
        }
        for (const [tKey, cur] of Array.from(tempPreferences.entries())) {
          if (tKey === ev.topic) {
            tempPreferences.delete(tKey);
            revokedIds.add(cur.id);
          }
        }
      }
      continue;
    }

    if (ev.operation === "complete") {
      if (ev.supersedes) {
        for (const sid of ev.supersedes) {
          if (openTasks.has(sid)) {
            openTasks.delete(sid);
            resolvedTaskIds.add(sid);
          }
        }
      }
      for (const [id, cur] of Array.from(openTasks.entries())) {
        const matchTarget = ev.target && sameTarget(cur.target, ev.target);
        const matchTopic = ev.topic && cur.topic === ev.topic;
        const matchId = id === ev.id || cur.safeValue?.toLowerCase() === ev.safeValue?.toLowerCase();
        if (matchTarget || matchTopic || matchId) {
          openTasks.delete(id);
          resolvedTaskIds.add(id);
        }
      }
      continue;
    }

    if (ev.kind === "constraint") {
      // Narrow allow exceptions coexist with their parent folder deny rule (never drop siblings)
      if (ev.effect === "require" && ev.topic === "exception_allow") {
        activeConstraints.set(ev.id, ev);
        continue;
      }
      // Deduplicate identical active (action, target) constraints while keeping newest
      for (const [id, cur] of Array.from(activeConstraints.entries())) {
        if (cur.topic === "exception_allow") continue;
        if (sameTarget(cur.target, ev.target) && (cur.action ?? "other") === (ev.action ?? "other")) {
          if (ev.operation === "replace" || cur.safeValue !== ev.safeValue) conflictsCount += 1;
          activeConstraints.delete(id);
          supersededIds.add(id);
        }
      }
      activeConstraints.set(ev.id, ev);
      continue;
    }

    if (ev.kind === "preference") {
      const topicKey = ev.topic || ev.target?.key || ev.id;
      if (isTemporaryLifetime(ev.lifetime)) {
        const prevTemp = tempPreferences.get(topicKey);
        if (prevTemp) {
          supersededIds.add(prevTemp.id);
          conflictsCount += 1;
        }
        tempPreferences.set(topicKey, ev);
      } else {
        const prevDur = durablePreferences.get(topicKey);
        if (prevDur) {
          if (LIFETIME_RANK[ev.lifetime] >= LIFETIME_RANK[prevDur.lifetime] || ev.operation === "replace") {
            supersededIds.add(prevDur.id);
            conflictsCount += 1;
            durablePreferences.set(topicKey, ev);
          }
        } else {
          durablePreferences.set(topicKey, ev);
        }
        // Durable explicit replacement clears conflicting temp override only if explicitly replacing
        if (ev.operation === "replace") {
          const prevTemp = tempPreferences.get(topicKey);
          if (prevTemp && prevTemp.sequence < ev.sequence) {
            tempPreferences.delete(topicKey);
            supersededIds.add(prevTemp.id);
          }
        }
      }
      continue;
    }

    if (ev.kind === "correction") {
      const topicKey = ev.topic || "general";
      if (topicKey !== "general") {
        for (const [id, cur] of Array.from(activeCorrections.entries())) {
          if ((cur.topic || "general") === topicKey) {
            activeCorrections.delete(id);
            supersededIds.add(id);
            conflictsCount += 1;
          }
        }
      }
      activeCorrections.set(ev.id, ev);
      continue;
    }

    if (ev.kind === "task") {
      openTasks.set(ev.id, ev);
    }
  }

  const effectivePreferences: InstructionEvent[] = [];
  const shadowedDefaults: InstructionEvent[] = [];
  const allTopics = new Set([...durablePreferences.keys(), ...tempPreferences.keys()]);
  for (const topicKey of Array.from(allTopics).sort()) {
    const temp = tempPreferences.get(topicKey);
    const dur = durablePreferences.get(topicKey);
    if (temp) {
      effectivePreferences.push(temp);
      if (dur) shadowedDefaults.push(dur);
    } else if (dur) {
      effectivePreferences.push(dur);
    }
  }

  const constraintsArr = Array.from(activeConstraints.values());
  const correctionsArr = Array.from(activeCorrections.values());
  const tasksArr = Array.from(openTasks.values());
  const clarificationsArr = Array.from(pendingClarifications.values());

  return {
    ownerKey: scope.ownerKey,
    workspaceKey: scope.workspaceKey,
    conversationId: scope.conversationId,
    branchId: scope.branchId,
    upToSequence,
    activeConstraints: constraintsArr,
    activePreferences: effectivePreferences,
    shadowedDefaults,
    activeCorrections: correctionsArr,
    openTasks: tasksArr,
    resolvedTaskIds: Array.from(resolvedTaskIds),
    pendingClarifications: clarificationsArr,
    revokedIds: Array.from(revokedIds),
    supersededIds: Array.from(supersededIds),
    trace: {
      sourceEventCount: scoped.length,
      dedupedCount,
      activeConstraints: constraintsArr.length,
      activePreferences: effectivePreferences.length,
      activeCorrections: correctionsArr.length,
      openTasks: tasksArr.length,
      resolvedTasks: resolvedTaskIds.size,
      pendingClarifications: clarificationsArr.length,
      revokedCount: revokedIds.size,
      supersededCount: supersededIds.size,
      conflictsCount,
      ignoredInferredCount,
    },
  };
}

function mapOperationToAction(op: MustKeepFact["operation"]): InstructionAction {
  if (op === "edit" || op === "delete" || op === "push" || op === "deploy") return op;
  return "other";
}

function mapTarget(fact: MustKeepFact): InstructionTarget | undefined {
  if (fact.target && (fact.targetKind === "file" || fact.targetKind === "folder")) {
    return { type: fact.targetKind, key: normalizeTargetKey({ type: fact.targetKind, key: fact.target }) };
  }
  if (fact.target && fact.targetKind === "topic") {
    return { type: "topic", key: normalizeTargetKey({ type: "topic", key: fact.target }) };
  }
  return { type: "workspace", key: "*" };
}

function inferSemanticTopic(text: string, fallback?: string): string {
  const lower = text.toLowerCase();
  if (/\b(?:pnpm|npm|bun|yarn|package\s+manager)\b/.test(lower)) return "tooling.package_manager";
  if (/\b(?:vitest|jest|pytest|mocha|test\s+runner)\b/.test(lower)) return "tooling.test_runner";
  if (/\b(?:bahasa\s+indonesia|indonesian|bahasa\s+inggris|english|reply\s+in|jawab\s+dalam)\b/.test(lower)) {
    return "response.language";
  }
  if (/\b(?:table|tabel|bullet|json|markdown|concise|ringkas|format)\b/.test(lower)) return "response.format";
  return fallback || "general";
}

function extractPreferenceValue(topic: string, text: string): string | undefined {
  const lower = text.toLowerCase();
  if (topic === "tooling.package_manager") {
    const negRemoved = lower.replace(/\b(?:bukan|not|instead\s+of|jangan\s+(?:pakai|pake|gunakan)?)\s+(?:pnpm|npm|bun|yarn)\b/g, " ");
    const m = /\b(pnpm|bun|yarn|npm)\b/.exec(negRemoved);
    return m?.[1];
  }
  if (topic === "response.format") {
    const m = /\b(bullet|tabel|table|json|markdown|concise|ringkas)\b/.exec(lower);
    if (m?.[1] === "tabel") return "table";
    if (m?.[1] === "ringkas") return "concise";
    return m?.[1];
  }
  if (topic === "response.language") {
    if (/\b(?:indonesia|indonesian)\b/.test(lower)) return "id";
    if (/\b(?:english|inggris)\b/.test(lower)) return "en";
  }
  return undefined;
}

/**
 * Reuses the repository's canonical `extractMustKeepFacts` output to project
 * structured `InstructionEvent[]` without maintaining a duplicate regex parser.
 */
export function buildInstructionEventsFromMessages(
  messages: ChatCompressionMessage[],
  scope: InstructionStateScope
): InstructionEvent[] {
  const facts = extractMustKeepFacts(messages);
  const events: InstructionEvent[] = [];

  for (let idx = 0; idx < facts.length; idx++) {
    const f = facts[idx];
    // Never elevate assistant/tool prose into authoritative user constraints/permissions
    if (f.source === "assistant" || f.source === "tool") {
      if (f.kind === "constraint" || f.kind === "correction") continue;
    }
    const origin: InstructionOrigin = f.source === "carried_over" ? "trusted_replay" : "user";
    const clause = f.clauseIndex ?? idx;
    const baseId = f.id ? `${f.id}@${f.turnIndex}:${clause}` : `ev_${f.kind}_${f.turnIndex}_${clause}`;
    const topic = f.kind === "correction" ? inferSemanticTopic(f.text, f.topic) : undefined;
    const safeVal = topic ? extractPreferenceValue(topic, f.text) : f.text.slice(0, 220);

    if (f.kind === "constraint") {
      if (f.effect === "allow") {
        events.push({
          id: baseId,
          ownerKey: scope.ownerKey,
          workspaceKey: scope.workspaceKey,
          conversationId: scope.conversationId,
          branchId: scope.branchId,
          sourceMessageId: `msg_${f.turnIndex}`,
          sequence: f.turnIndex,
          clause,
          origin,
          kind: "constraint",
          operation: "add",
          action: mapOperationToAction(f.operation),
          target: mapTarget(f),
          topic: "exception_allow",
          lifetime: "conversation",
          effect: "require",
          safeValue: f.text.slice(0, 220),
          confidence: "explicit",
          version: 1,
        });
      } else if (f.needsClarification) {
        events.push({
          id: baseId,
          ownerKey: scope.ownerKey,
          workspaceKey: scope.workspaceKey,
          conversationId: scope.conversationId,
          branchId: scope.branchId,
          sourceMessageId: `msg_${f.turnIndex}`,
          sequence: f.turnIndex,
          clause,
          origin,
          kind: "constraint",
          operation: "clarify",
          action: mapOperationToAction(f.operation),
          target: mapTarget(f),
          lifetime: "conversation",
          safeValue: f.text.slice(0, 220),
          confidence: "ambiguous",
          version: 1,
        });
      } else if (f.superseded) {
        events.push({
          id: `${baseId}:add`,
          ownerKey: scope.ownerKey,
          workspaceKey: scope.workspaceKey,
          conversationId: scope.conversationId,
          branchId: scope.branchId,
          sourceMessageId: `msg_${f.turnIndex}`,
          sequence: f.turnIndex,
          clause,
          origin,
          kind: "constraint",
          operation: f.needsClarification ? "clarify" : "add",
          action: mapOperationToAction(f.operation),
          target: mapTarget(f),
          topic: f.permanent ? "permanent" : undefined,
          lifetime: "conversation",
          effect: "deny",
          safeValue: f.text.slice(0, 220),
          confidence: f.needsClarification ? "ambiguous" : "explicit",
          version: 1,
        });
        if (typeof f.supersededByTurn === "number") {
          const isExactGlobalEditLift = f.targetKind === "global" && f.operation === "edit";
          events.push({
            id: `${baseId}:revoke`,
            ownerKey: scope.ownerKey,
            workspaceKey: scope.workspaceKey,
            conversationId: scope.conversationId,
            branchId: scope.branchId,
            sourceMessageId: `msg_${f.supersededByTurn}`,
            sequence: f.supersededByTurn,
            clause: clause + 100,
            origin: "user",
            kind: "constraint",
            operation: "revoke",
            action: mapOperationToAction(f.operation),
            target: mapTarget(f),
            topic: isExactGlobalEditLift ? "exact_target_only" : undefined,
            lifetime: "conversation",
            confidence: "explicit",
            version: 1,
          });
        }
      } else {
        events.push({
          id: baseId,
          ownerKey: scope.ownerKey,
          workspaceKey: scope.workspaceKey,
          conversationId: scope.conversationId,
          branchId: scope.branchId,
          sourceMessageId: `msg_${f.turnIndex}`,
          sequence: f.turnIndex,
          clause,
          origin,
          kind: "constraint",
          operation: f.needsClarification ? "clarify" : "add",
          action: mapOperationToAction(f.operation),
          target: mapTarget(f),
          topic: f.permanent ? "permanent" : undefined,
          lifetime: "conversation",
          effect: "deny",
          safeValue: f.text.slice(0, 220),
          confidence: f.needsClarification ? "ambiguous" : "explicit",
          version: 1,
        });
      }
    } else if (f.kind === "correction" && !f.superseded) {
      const tempOverride = isTemporaryOverrideClause(f.text);
      events.push({
        id: baseId,
        ownerKey: scope.ownerKey,
        workspaceKey: scope.workspaceKey,
        conversationId: scope.conversationId,
        branchId: scope.branchId,
        sourceMessageId: `msg_${f.turnIndex}`,
        sequence: f.turnIndex,
        clause,
        origin,
        kind: topic && topic !== "general" ? "preference" : "correction",
        operation: "replace",
        topic,
        lifetime: tempOverride ? "turn" : "conversation",
        effect: "prefer",
        safeValue: safeVal ?? f.text.slice(0, 220),
        confidence: "explicit",
        version: 1,
      });
    } else if (f.kind === "open_task") {
      events.push({
        id: baseId,
        ownerKey: scope.ownerKey,
        workspaceKey: scope.workspaceKey,
        conversationId: scope.conversationId,
        branchId: scope.branchId,
        sourceMessageId: `msg_${f.turnIndex}`,
        sequence: f.turnIndex,
        clause,
        origin,
        kind: "task",
        operation: "add",
        lifetime: "task",
        safeValue: f.text.slice(0, 220),
        confidence: "explicit",
        version: 1,
      });
      if (f.completed && typeof f.supersededByTurn === "number") {
        events.push({
          id: `${baseId}:done`,
          ownerKey: scope.ownerKey,
          workspaceKey: scope.workspaceKey,
          conversationId: scope.conversationId,
          branchId: scope.branchId,
          sourceMessageId: `msg_${f.supersededByTurn}`,
          sequence: f.supersededByTurn,
          clause: clause + 100,
          origin: "user",
          kind: "task",
          operation: "complete",
          supersedes: [baseId],
          lifetime: "task",
          safeValue: f.text.slice(0, 220),
          confidence: "explicit",
          version: 1,
        });
      }
    }
  }

  return events;
}

export function buildUnifiedInstructionStateFromMessages(
  messages: ChatCompressionMessage[],
  scope: InstructionStateScope
): UnifiedInstructionState {
  const events = buildInstructionEventsFromMessages(messages, scope);
  return reduceInstructionEvents(events, scope);
}

export function isEnforceableToolConstraint(c: InstructionEvent): boolean {
  if (c.effect !== "deny" && c.effect !== "limit") return false;
  const action = c.action ?? "other";
  const targetType = c.target?.type ?? "workspace";
  if (action === "other" && (targetType === "workspace" || targetType === "topic")) return false;
  return true;
}

export function projectToolPolicyRules(state: UnifiedInstructionState): ToolPolicyRule[] {
  return state.activeConstraints
    .filter(isEnforceableToolConstraint)
    .map((c) => ({
      eventId: c.id,
      action: c.action ?? "other",
      targetType: c.target?.type ?? "workspace",
      targetKey: c.target?.key ?? "*",
      effect: c.effect ?? "deny",
      workspaceKey: state.workspaceKey,
      lifetime: c.lifetime,
      reason: c.safeValue || `Restricted by active instruction (${c.id})`,
    }));
}

export function projectMandatoryPromptBlock(state: UnifiedInstructionState): string {
  const lines: string[] = [];
  for (const c of state.activeConstraints) {
    const isSoftGuideline = (c.action ?? "other") === "other" && (c.target?.type ?? "workspace") === "workspace";
    if (isSoftGuideline) {
      lines.push(`- [guideline] ${c.safeValue ?? ""}`.trim());
    } else {
      lines.push(`- [constraint:${c.action ?? "other"}:${c.target?.key ?? "*"}] ${c.safeValue ?? ""}`.trim());
    }
  }
  for (const p of state.activePreferences) {
    lines.push(`- [preference:${p.topic ?? "general"}${isTemporaryLifetime(p.lifetime) ? ":temp" : ""}] ${p.safeValue ?? ""}`.trim());
  }
  for (const corr of state.activeCorrections) {
    lines.push(`- [correction:${corr.topic ?? "general"}] ${corr.safeValue ?? ""}`.trim());
  }
  for (const t of state.openTasks) {
    lines.push(`- [open_task] ${t.safeValue ?? ""}`.trim());
  }
  for (const q of state.pendingClarifications) {
    lines.push(`- [clarify] ${q.safeValue ?? ""}`.trim());
  }
  if (lines.length === 0) return "";
  return [
    '<instruction_state authoritative="true">',
    ...lines,
    "</instruction_state>",
  ].join("\n");
}

export function projectBudgetedInstructionBlock(
  state: UnifiedInstructionState,
  availableChars: number
): { block: string; insufficientBudget: boolean; reason: string | null } {
  const block = projectMandatoryPromptBlock(state);
  if (!block) return { block: "", insufficientBudget: false, reason: null };
  if (block.length > Math.max(0, availableChars)) {
    return {
      block,
      insufficientBudget: true,
      reason: `Active instruction state (${block.length} chars) exceeds available context budget (${Math.max(0, availableChars)} chars). Mandatory restrictions cannot be dropped silently.`,
    };
  }
  return { block, insufficientBudget: false, reason: null };
}

/**
 * Returns true if a recalled memory snippet conflicts with an active explicit
 * preference/correction in the current conversation state (e.g. recalled `npm`
 * when active conversation selected `pnpm`).
 */
export function conflictsWithInstructionState(
  state: UnifiedInstructionState,
  candidateText: string,
  candidateTopic?: string
): boolean {
  const lower = (candidateText || "").toLowerCase();
  if (!lower.trim()) return false;
  for (const pref of state.activePreferences) {
    const topic = pref.topic || "";
    if (!topic || !pref.safeValue) continue;
    if (candidateTopic && candidateTopic.toLowerCase() !== topic) continue;
    if (topic === "tooling.package_manager") {
      const active = pref.safeValue.toLowerCase();
      const others = ["pnpm", "npm", "bun", "yarn"].filter((pm) => pm !== active);
      if (others.some((pm) => new RegExp(`\\b${pm}\\b`).test(lower)) && !new RegExp(`\\b${active}\\b`).test(lower)) {
        return true;
      }
    } else if (topic === "response.format") {
      const active = pref.safeValue.toLowerCase();
      const others = ["table", "tabel", "bullet", "json"].filter((fmt) => fmt !== active);
      if (others.some((fmt) => new RegExp(`\\b${fmt}\\b`).test(lower)) && !new RegExp(`\\b${active}\\b`).test(lower)) {
        return true;
      }
    }
  }
  return false;
}

export function filterRecalledMemoryBlockByInstructionState(
  block: string,
  state: UnifiedInstructionState
): { block: string; filteredCount: number } {
  if (!block.trim() || state.activePreferences.length === 0) {
    return { block, filteredCount: 0 };
  }
  const lines = block.split(/\r?\n/);
  const kept: string[] = [];
  let filteredCount = 0;
  let itemCount = 0;
  for (const line of lines) {
    if (line.startsWith("- ")) {
      if (conflictsWithInstructionState(state, line)) {
        filteredCount += 1;
        continue;
      }
      itemCount += 1;
    }
    kept.push(line);
  }
  if (itemCount === 0 && filteredCount > 0) {
    return { block: "", filteredCount };
  }
  return { block: kept.join("\n"), filteredCount };
}
