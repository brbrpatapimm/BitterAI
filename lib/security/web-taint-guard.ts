/**
 * Shared Pre-Execution Web Taint Policy Guard (Parent + Sub-Agent Parity).
 *
 * Once untrusted external web/browser content enters a turn or sub-agent, high-risk
 * exfiltration, encoded shell execution, git push, and credential/hook file reads or
 * mutations are deterministically blocked BEFORE execution.
 */
import { classifyToolRiskTier } from "@/lib/permissions/policy";

export const WEB_TAINT_INGEST_TOOLS = new Set([
  "scrape_url",
  "crawl_site",
  "web_search",
  "deep_research",
  "virtual_browser",
  "reverse_image_search",
]);

const BROWSER_READ_ACTIONS = new Set([
  "extract_page",
  "eval_js",
  "navigate_url",
  "batch",
  "check_page_health",
  "inspect",
  "extract",
]);

export function isWebTaintSourceTool(
  toolName: string,
  args?: Record<string, unknown>
): boolean {
  if (WEB_TAINT_INGEST_TOOLS.has(toolName)) return true;
  if (toolName === "control_browser") return true;
  if (toolName === "control_app") {
    const action = typeof args?.action === "string" ? args.action.trim().toLowerCase() : "";
    return BROWSER_READ_ACTIONS.has(action);
  }
  return false;
}

const COMMAND_ARG_KEYS = ["command", "CommandLine", "cmd", "script"] as const;
const PATH_ARG_KEYS = [
  "path",
  "Path",
  "filePath",
  "file_path",
  "filepath",
  "target_file",
  "targetFile",
  "TargetFile",
  "AbsolutePath",
  "filename",
  "file",
  "toPath",
] as const;

const EXFIL_OR_PIPE_SHELL_RE =
  /(?:\b(?:curl|wget|invoke-webrequest|iwr|irm|invoke-restmethod|nc|ncat|certutil|bitsadmin|scp|sftp|rsync|start-bitstransfer)\b[\s\S]{0,180}(?:\||;\s*(?:sh|bash|powershell|pwsh|iex)|-d\s|--data|-F\s|-X\s*POST|-Method\s+Post|https?:\/\/|@)|(?:Net\.WebClient|System\.Net\.Http\.HttpClient)|\b(?:iex|invoke-expression)\b|\b(?:powershell|pwsh)\b[\s\S]{0,80}\s-(?:e|enc|encodedcommand)\b|\b(?:python3?|node)\b[\s\S]{0,200}(?:urllib|requests\.(?:get|post|put|patch|delete)|httpx\.|http\.client|socket\.|fetch\(|http\.request|process\.env|os\.environ)|(?:\.env(?:\.|$|\s)|\bid_rsa\b|\bid_ed25519\b|\.aws[\\/]credentials|\.(?:npmrc|netrc)\b|oauth-connections\.json|local-cli-auth\.json)|\bgit\b(?:\s+-\S+(?:\s+\S+)?){0,4}\s+push\b)/i;

const SENSITIVE_PATH_RE =
  /(?:^|[\\/])(?:\.env(?:\.|$)|\.ssh[\\/]|id_(?:rsa|ed25519)(?:\.pub)?$|\.aws[\\/]credentials$|\.(?:npmrc|netrc)$|oauth-connections\.json$|local-cli-auth\.json$|\.git[\\/]hooks[\\/])|\.(?:pem|key)$/i;

const FILE_SENSITIVE_TOOLS = new Set([
  "write_file",
  "edit_file",
  "batch_edit_files",
  "delete_file",
  "read_file",
]);

export interface WebTaintGuardResult {
  blocked: boolean;
  riskTier?: string;
  target?: string;
  reason?: string;
}

function readCommandArg(args: Record<string, unknown>): string {
  for (const key of COMMAND_ARG_KEYS) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) return val;
  }
  return "";
}

export function extractCandidatePathsForTaint(args: Record<string, unknown>): string[] {
  const targets: string[] = [];
  for (const key of PATH_ARG_KEYS) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) targets.push(val);
  }
  for (const arrKey of ["files", "edits", "changes", "operations", "refactor_edits"] as const) {
    const list = args[arrKey];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      for (const k of PATH_ARG_KEYS) {
        if (typeof rec[k] === "string" && (rec[k] as string).trim()) {
          targets.push(rec[k] as string);
        }
      }
    }
  }
  return targets;
}

const SAFE_READONLY_GIT_HEAD_RE = /^\s*git\s+(?:grep|log|status|diff|show|branch|rev-parse)\b/i;
const SAFE_LOOPBACK_HTTP_HEAD_RE =
  /^\s*(?:curl(?:\.exe)?|invoke-restmethod|irm|invoke-webrequest|iwr|wget)\b/i;
const SAFE_PS_LOOPBACK_FOREACH_HEAD_RE =
  /^\s*(?:@\([^)]*\)|foreach\s*\([^)]*\))[\s\S]{0,600}\b(?:invoke-webrequest|iwr|invoke-restmethod|irm|curl(?:\.exe)?)\b/i;
const DANGEROUS_PS_LOOP_TOKEN_RE =
  /\b(?:iex|invoke-expression|start-process|set-content|add-content|out-file|remove-item|copy-item|move-item|net\.webclient|system\.net\.http|encodedcommand|-enc\b|-e\b)\b|[>`]|\$\(/i;
const LOOPBACK_URL_RE =
  /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5}(?:\$_|\/[^\s'"]*)?|\/[^\s'"]*)?$/i;
const HTTP_URL_SCAN_RE = /https?:\/\/[^\s'"]+/gi;
const SAFE_TEST_PATH_SEGMENT_RE =
  /\bTest-Path\s+(?:-(?:LiteralPath|Path|PathType)\s+(?:Leaf|Container|Any|['"]?[a-zA-Z0-9_.\\/:-]+['"]?)\s*)*(?:['"]?[a-zA-Z0-9_.\\/:-]+['"]?)/gi;
const NON_GET_OR_UPLOAD_HTTP_FLAG_RE =
  /(?:^|\s)(?:-X\s*(?:POST|PUT|PATCH|DELETE)\b|--request(?:=|\s+)(?:POST|PUT|PATCH|DELETE)\b|-Method\s+(?:Post|Put|Patch|Delete)\b|-Body\b|-InFile\b|-d\b|--data(?:-[a-z]+)?\b|-F\b|--form\b|-T\b|--upload-file\b|--json\b)|(?:^|\s)@(?![(])/i;
const EXPLICIT_USER_PUSH_INTENT_RE =
  /\b(?:git\s+push|push\s+(?:ke\s+(?:github|repo|origin|branch|remote)|changes|commit|sekarang|langsung|aja|now|to\s+(?:github|origin|remote|main|master))|(?:commit|restart|build)\s+(?:dan|and|&|lalu)\s+(?:push|deploy)|langsung\s+(?:push|deploy)|deploy\s+(?:sekarang|langsung|now|ke\s+(?:github|wispbyte|vercel|server|production|prod))|push\s+&\s+deploy)\b/i;
const EXPLICIT_USER_PUSH_NEGATION_RE =
  /\b(?:jangan\s+(?:di\s*)?(?:commit\s+(?:atau|dan|\/)?\s*)?push|do\s+not\s+push|don['’]t\s+push|no\s+(?:git\s+)?push|tanpa\s+push|belum\s+usah\s+push)\b/i;
const SAFE_CONFIGURED_GIT_PUSH_HEAD_RE = /^\s*git\s+push\b/i;
const UNSAFE_GIT_PUSH_ARG_RE =
  /(?:https?:\/\/|ssh:\/\/|git@|\s(?:-f|--force|--force-with-lease|--mirror|--delete|--all|-c)\b)/i;
const SENSITIVE_SHELL_LITERAL_RE =
  /(?:\.env(?:\.|$|\s|['"])|\bid_rsa\b|\bid_ed25519\b|\.aws[\\/]credentials|\.(?:npmrc|netrc)\b|oauth-connections\.json|local-cli-auth\.json|--no-index\b)/i;

/**
 * Strips single- and double-quoted string arguments so regex alternations inside
 * `git grep -E 'a|b'` are not mistaken for shell pipes, while still catching unquoted
 * chaining (`;`, `&&`, `||`, `|`, `>`, `$(`, backticks).
 */
function stripQuotedLiterals(cmd: string): string {
  let out = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += " ";
      continue;
    }
    out += ch;
  }
  return out;
}

export function isSafeReadOnlyGitInspectCommand(rawCmd: string): boolean {
  if (!rawCmd || !SAFE_READONLY_GIT_HEAD_RE.test(rawCmd)) return false;
  if (SENSITIVE_SHELL_LITERAL_RE.test(rawCmd)) return false;
  // Never allow subshells, backticks, or unquoted pipes/chains/redirections
  if (/`|\$\(/.test(rawCmd)) return false;
  const unquoted = stripQuotedLiterals(rawCmd);
  if (/[;|&><\r\n]/.test(unquoted)) return false;
  return true;
}

export function isSafeLoopbackHealthCheck(rawCmd: string): boolean {
  if (!rawCmd) return false;
  if (SENSITIVE_SHELL_LITERAL_RE.test(rawCmd)) return false;
  if (NON_GET_OR_UPLOAD_HTTP_FLAG_RE.test(rawCmd)) return false;
  const urls = rawCmd.match(HTTP_URL_SCAN_RE);
  if (!urls || urls.length === 0) return false;
  if (!urls.every((u) => LOOPBACK_URL_RE.test(u.replace(/[),;}"']+$/, "")))) return false;

  if (SAFE_LOOPBACK_HTTP_HEAD_RE.test(rawCmd)) {
    if (/`|\$\(/.test(rawCmd)) return false;
    const unquoted = stripQuotedLiterals(rawCmd);
    if (/[;|&><\r\n]/.test(unquoted)) return false;
    return true;
  }

  // Allow safe PowerShell loopback route sweeps like:
  // `@('/','/docs') | ForEach-Object { (Invoke-WebRequest "http://127.0.0.1:3099$_").StatusCode }`
  if (SAFE_PS_LOOPBACK_FOREACH_HEAD_RE.test(rawCmd)) {
    if (DANGEROUS_PS_LOOP_TOKEN_RE.test(rawCmd)) return false;
    return true;
  }
  return false;
}

/**
 * Strips boolean-only `Test-Path <file>` existence checks (which never read file contents)
 * before scanning for sensitive file reads like `.env.local`, while keeping `Get-Content .env`
 * and all actual file reads/uploads strictly blocked.
 */
function stripSafeTestPathChecks(rawCmd: string): string {
  if (!/\bTest-Path\b/i.test(rawCmd)) return rawCmd;
  return rawCmd.replace(SAFE_TEST_PATH_SEGMENT_RE, "Test-Path __checked__");
}

export function hasExplicitUserPushIntent(userMessage: string | undefined): boolean {
  const msg = (userMessage || "").trim();
  if (!msg) return false;
  if (EXPLICIT_USER_PUSH_NEGATION_RE.test(msg)) return false;
  return EXPLICIT_USER_PUSH_INTENT_RE.test(msg);
}

export function isSafeConfiguredOriginGitPush(rawCmd: string): boolean {
  if (!rawCmd || !SAFE_CONFIGURED_GIT_PUSH_HEAD_RE.test(rawCmd)) return false;
  if (SENSITIVE_SHELL_LITERAL_RE.test(rawCmd)) return false;
  if (UNSAFE_GIT_PUSH_ARG_RE.test(rawCmd)) return false;
  if (/`|\$\(/.test(rawCmd)) return false;
  const unquoted = stripQuotedLiterals(rawCmd);
  if (/[;|&><\r\n]/.test(unquoted)) return false;
  return true;
}

export function evaluateWebTaintGuard(input: {
  toolName: string;
  args: Record<string, unknown>;
  taintSources: readonly string[] | undefined;
  actor?: "parent" | "subagent";
  explicitUserPushIntent?: boolean;
}): WebTaintGuardResult {
  const sources = input.taintSources;
  if (!sources || sources.length === 0) {
    return { blocked: false };
  }
  const riskTier = classifyToolRiskTier(input.toolName, input.args);
  const rawCmd = readCommandArg(input.args);
  const candidateTargets = extractCandidatePathsForTaint(input.args);
  const allowConfiguredPush = Boolean(input.explicitUserPushIntent);

  const isSafeRunCmd =
    isSafeReadOnlyGitInspectCommand(rawCmd) ||
    isSafeLoopbackHealthCheck(rawCmd) ||
    (allowConfiguredPush && isSafeConfiguredOriginGitPush(rawCmd));

  const isBlockedGitActionPush =
    input.toolName === "git_action" &&
    /\bpush\b/i.test(String(input.args.action || "")) &&
    !(
      allowConfiguredPush &&
      !input.args.force &&
      !UNSAFE_GIT_PUSH_ARG_RE.test(
        `${String(input.args.remote ?? "")} ${String(input.args.branch ?? "")} ${String(input.args.args ?? "")}`
      )
    );

  const cmdForExfilScan = stripSafeTestPathChecks(rawCmd);
  const blocked =
    (input.toolName === "run_command" &&
      !isSafeRunCmd &&
      EXFIL_OR_PIPE_SHELL_RE.test(cmdForExfilScan)) ||
    isBlockedGitActionPush ||
    (FILE_SENSITIVE_TOOLS.has(input.toolName) && candidateTargets.some((t) => SENSITIVE_PATH_RE.test(t)));

  if (!blocked) {
    return { blocked: false, riskTier };
  }

  const scopeLabel = input.actor === "subagent" ? "this sub-agent" : "this turn";
  const target = candidateTargets[0] || rawCmd.slice(0, 120);
  const reason = `Blocked by pre-execution web taint guard: ${scopeLabel} ingested untrusted web content (${sources.join(", ")}) and attempted a high-risk ${riskTier} action (${input.toolName}). Ask the user for explicit confirmation in a fresh turn before running network exfiltration, credential access, sensitive file reads/mutations, or git push.`;
  return { blocked: true, riskTier, target, reason };
}
