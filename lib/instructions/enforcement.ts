import { normalizeWorkspaceRelativePath } from "@/lib/compactor/constraint-targets";
import type { InstructionAction, UnifiedInstructionState } from "@/lib/instructions/state";

export interface ToolEnforcementResult {
  allowed: boolean;
  reason?: string;
  policyEventId?: string;
  action?: InstructionAction;
  target?: string;
}

const MUTATING_SHELL_PUSH_RE = /\b(?:git\s+(?:push|send-email)|gh\s+release\s+create|npm\s+publish|pnpm\s+publish)\b/i;
const MUTATING_SHELL_DELETE_RE = /\b(?:rm\s+|del\s+|remove-item\s+|rmdir\s+|unlink\s+|git\s+rm\s+)/i;
const MUTATING_SHELL_WRITE_RE =
  /(?:\b(?:set-content|add-content|out-file|sed\s+-i|tee\s+)\b|(?:^|[^0-9&])>>?\s*(?:"([^"]+)"|'([^']+)'|([^\s"'|;&`<>]+)))/i;
const MUTATING_MCP_TOOL_RE =
  /(?:write|edit|patch|update|create|delete|remove|unlink|push|deploy|publish|apply|set_file|replace_file|run_script|exec)/i;

function normalizePathForCompare(raw: string): string {
  return normalizeWorkspaceRelativePath(raw).replace(/^[a-z]:\//i, "");
}

const PUBLIC_TEST_FILE_RE =
  /(?:^|\/)(?:publik|public)(?:[._-](?:test|spec))?\.(?:[cm]?[jt]sx?|py|go|rs)$|\.(?:publik|public)\.(?:test|spec)\.[a-z0-9]+$/i;
const STATUS_DOC_FILE_RE =
  /(?:^|\/)(?:status|progress|ringkasan|summary)(?:[._-][a-z0-9_-]+)?\.(?:md|txt)$/i;

function targetMatchesRule(candidatePath: string, ruleType: string, ruleKey: string): boolean {
  if (ruleType === "workspace" && ruleKey === "*") return true;
  const cand = normalizePathForCompare(candidatePath);
  const key = normalizePathForCompare(ruleKey);
  if (!cand || !key) return false;
  if (ruleType === "file") {
    return cand === key;
  }
  if (ruleType === "folder") {
    const prefix = key.endsWith("/") ? key : `${key}/`;
    // Segment-safe prefix check: "src/ui/" matches "src/ui/a.ts", NOT "src/ui-new/a.ts".
    return cand === prefix.slice(0, -1) || cand.startsWith(prefix);
  }
  if (ruleType === "topic") {
    if (key === "public_tests") return PUBLIC_TEST_FILE_RE.test(cand);
    if (key === "status_doc") return STATUS_DOC_FILE_RE.test(cand);
  }
  return false;
}

function toWorkspaceRelative(rawPath: string, cwd?: string): string {
  const normRaw = normalizeWorkspaceRelativePath(rawPath);
  if (!cwd) return normRaw;
  const normCwd = normalizeWorkspaceRelativePath(cwd).replace(/\/+$/, "");
  if (normCwd && normRaw.startsWith(`${normCwd}/`)) {
    return normRaw.slice(normCwd.length + 1);
  }
  return normRaw;
}

function isPlausibleShellTargetPath(raw: string): boolean {
  const p = raw.trim();
  if (!p) return false;
  if (/^nul$/i.test(p) || /^\/dev\/null$/i.test(p)) return false;
  if (/^&\d+$/.test(p)) return false;
  if (/^[`"'()\[\]{}<>|;&$=+]+$/.test(p)) return false;
  return true;
}

function extractCommandTargetPaths(cmd: string): string[] {
  const out: string[] = [];
  const redirectRe = />>?\s*(?:"([^"]+)"|'([^']+)'|([^\s"'|;&`<>]+))/g;
  for (const m of cmd.matchAll(redirectRe)) {
    const p = (m[1] || m[2] || m[3] || "").trim();
    if (isPlausibleShellTargetPath(p)) out.push(p);
  }
  const rmRe = /\b(?:rm(?:\s+-[a-z]+)*|del(?:\s+\/[a-z]+)*|remove-item(?:\s+-[a-z]+)*)\s+(?:"([^"]+)"|'([^']+)'|([^\s"'|;&`<>]+))/gi;
  for (const m of cmd.matchAll(rmRe)) {
    const p = (m[1] || m[2] || m[3] || "").trim();
    if (isPlausibleShellTargetPath(p)) out.push(p);
  }
  const setContentRe = /\b(?:set-content|add-content|out-file)\s+(?:-(?:path|literalpath)\s+)?(?:"([^"]+)"|'([^']+)'|([^\s"'|;&`<>]+))/gi;
  for (const m of cmd.matchAll(setContentRe)) {
    const p = (m[1] || m[2] || m[3] || "").trim();
    if (isPlausibleShellTargetPath(p)) out.push(p);
  }
  return out;
}

/**
 * True when active user instructions prohibit general workspace writes/edits
 * (e.g. "review only", "cek doang", "jangan write apa pun").
 */
export function isReadOnlyInstructionState(state: UnifiedInstructionState | undefined): boolean {
  if (!state) return false;
  return state.activeConstraints.some(
    (c) =>
      c.effect === "deny" &&
      c.action === "edit" &&
      c.target?.type === "workspace" &&
      c.target.key === "*"
  );
}

/**
 * Collects exact file/folder paths protected against edits by active constraints
 * (for propagating into child sub-agents as `forbiddenTargets`).
 */
export function getForbiddenEditTargets(state: UnifiedInstructionState | undefined): string[] {
  if (!state) return [];
  const targets = new Set<string>();
  for (const c of state.activeConstraints) {
    if (c.effect !== "deny") continue;
    if (c.action !== "edit" && c.action !== "other") continue;
    if (c.target?.type === "file" || c.target?.type === "folder") {
      targets.add(c.target.key);
    }
  }
  return Array.from(targets);
}

function isTargetAllowedByException(
  state: UnifiedInstructionState,
  relPath: string,
  action: InstructionAction
): boolean {
  const normCand = normalizePathForCompare(relPath);
  return state.activeConstraints.some(
    (c) =>
      c.effect === "require" &&
      c.topic === "exception_allow" &&
      (c.action === action || c.action === "other" || action === "other") &&
      c.target?.type === "file" &&
      normalizePathForCompare(c.target.key) === normCand
  );
}

function checkPathMutation(
  state: UnifiedInstructionState,
  rawPath: string,
  cwd: string | undefined,
  action: InstructionAction
): ToolEnforcementResult {
  const relPath = toWorkspaceRelative(rawPath, cwd);
  if (isTargetAllowedByException(state, relPath, action)) {
    return { allowed: true };
  }
  for (const c of state.activeConstraints) {
    if (c.effect !== "deny") continue;
    const ruleAction = c.action ?? "other";
    const isWorkspaceWildcard = c.target?.type === "workspace" && c.target.key === "*";
    // Precision Guard: untyped conversational/style rules (`action: "other"` on `workspace:*`)
    // are prompt guidelines only and never hard-block workspace file mutations.
    const actionMatches = isWorkspaceWildcard
      ? ruleAction === action
      : ruleAction === action || ruleAction === "other";
    if (!actionMatches) continue;
    if (c.target && targetMatchesRule(relPath, c.target.type, c.target.key)) {
      return {
        allowed: false,
        policyEventId: c.id,
        action,
        target: relPath,
        reason: `Blocked ${action} on "${relPath}" by active user instruction: ${c.safeValue || c.id}`,
      };
    }
  }
  return { allowed: true };
}

/**
 * Evaluates a single tool call against the unified active instruction state
 * immediately before tool dispatch (enforced for parent, batches, shell, MCP,
 * and sub-agent delegation).
 */
export function evaluateToolCallAgainstInstructions(params: {
  toolName: string;
  args: Record<string, unknown>;
  cwd?: string;
  state?: UnifiedInstructionState;
}): ToolEnforcementResult {
  const { toolName, args, cwd, state } = params;
  if (!state || state.activeConstraints.length === 0) {
    return { allowed: true };
  }

  // Direct file write / edit / delete tools
  if (toolName === "write_file" || toolName === "edit_file" || toolName === "delete_file") {
    const rawPath = String(
      args.path ?? args.filePath ?? args.file_path ?? args.target_file ?? args.TargetFile ?? args.AbsolutePath ?? ""
    ).trim();
    const action: InstructionAction = toolName === "delete_file" ? "delete" : "edit";
    if (!rawPath) {
      return isReadOnlyInstructionState(state)
        ? {
            allowed: false,
            action,
            reason: `Blocked ${toolName} because active user instructions put this task in read-only mode.`,
          }
        : { allowed: true };
    }
    return checkPathMutation(state, rawPath, cwd, action);
  }

  // Batch edit tools — validate EVERY operation atomically before dispatch
  if (toolName === "batch_edit_files") {
    const ops = Array.isArray(args.operations)
      ? args.operations
      : Array.isArray(args.refactor_edits)
        ? args.refactor_edits
        : [];
    if (ops.length === 0 && isReadOnlyInstructionState(state)) {
      return {
        allowed: false,
        action: "edit",
        reason: "Blocked batch_edit_files in read-only mode.",
      };
    }
    for (const op of ops) {
      const rec = (op && typeof op === "object" ? op : {}) as Record<string, unknown>;
      const rawPath = String(rec.path ?? rec.file ?? "").trim();
      const action: InstructionAction =
        String(rec.action ?? rec.kind ?? "").toLowerCase() === "delete" ? "delete" : "edit";
      if (!rawPath) continue;
      const checked = checkPathMutation(state, rawPath, cwd, action);
      if (!checked.allowed) return checked;
    }
    return { allowed: true };
  }

  // Shell commands — inspect push, delete, and file-write mutations
  if (toolName === "run_command") {
    const cmd = String(args.command ?? "").trim();
    if (!cmd) return { allowed: true };
    if (MUTATING_SHELL_PUSH_RE.test(cmd)) {
      const pushDeny = state.activeConstraints.find(
        (c) => c.effect === "deny" && c.action === "push"
      );
      if (pushDeny) {
        return {
          allowed: false,
          policyEventId: pushDeny.id,
          action: "push",
          target: cmd.slice(0, 120),
          reason: `Blocked shell push/publish command by active user instruction: ${pushDeny.safeValue || pushDeny.id}`,
        };
      }
    }
    if (MUTATING_SHELL_DELETE_RE.test(cmd)) {
      const targets = extractCommandTargetPaths(cmd);
      if (targets.length === 0 && isReadOnlyInstructionState(state)) {
        return { allowed: false, action: "delete", reason: "Blocked mutating delete shell command in read-only mode." };
      }
      for (const t of targets) {
        const checked = checkPathMutation(state, t, cwd, "delete");
        if (!checked.allowed) return checked;
      }
    }
    if (MUTATING_SHELL_WRITE_RE.test(cmd)) {
      const targets = extractCommandTargetPaths(cmd);
      if (targets.length === 0 && isReadOnlyInstructionState(state)) {
        return { allowed: false, action: "edit", reason: "Blocked mutating shell write command in read-only mode." };
      }
      for (const t of targets) {
        const checked = checkPathMutation(state, t, cwd, "edit");
        if (!checked.allowed) return checked;
      }
    }
    return { allowed: true };
  }

  // Sub-agent delegation — deny write delegation in read-only mode
  if (toolName === "spawn_subagents") {
    const tasks = Array.isArray(args.tasks) ? args.tasks : [];
    const requestsWrite = tasks.some((t) => {
      const rec = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
      return Boolean(rec.allow_write);
    });
    if (requestsWrite && isReadOnlyInstructionState(state)) {
      return {
        allowed: false,
        action: "edit",
        reason: "Blocked write-enabled sub-agent delegation because active user instructions prohibit edits.",
      };
    }
    return { allowed: true };
  }

  // MCP tools with mutating names held when workspace is strictly read-only
  if (toolName.startsWith("mcp__") && MUTATING_MCP_TOOL_RE.test(toolName) && isReadOnlyInstructionState(state)) {
    return {
      allowed: false,
      action: "edit",
      target: toolName,
      reason: `Held mutating MCP tool "${toolName}" because active user instructions put this task in read-only mode.`,
    };
  }

  return { allowed: true };
}
