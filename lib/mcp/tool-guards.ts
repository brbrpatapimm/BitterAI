const READONLY_MCP_ACTION_RE =
  /^(?:ping|list_|get_|read_|search_|recall_|find_|check_|describe_|status|info|fetch_|query_|inspect_|script_grep|gc_scan|dump_|decode_)/i;

const MCP_PASS_INACTIVE_OK_RE =
  /\bai[\s_-]*pass\b[\s\S]{0,80}(?:"active"\s*:\s*false|\b(?:inactive|expired|required|disabled)\b)/i;

const MCP_AUTH_ERROR_HEADER_RE =
  /(?:\bai[\s_-]*pass\b[^.\n]{0,40}\b(?:inactive|expired|required|disabled|false)\b|\bpass[\s_-]*(?:expired|inactive|required)\b|\bsubscription[\s_-]*(?:expired|inactive|required)\b|\b(?:upgrade|payment)[\s_-]*required\b|\bmcp\s+is\s+unavailable\b|\b(?:status|http|error|code)[:\s]+(?:401|402)\b|\bunauthorized\b|\bnot\s+authenticated\b|\btoken[\s_-]*(?:expired|invalid)\b|\binvalid[\s_-]+(?:api[\s_-]?key|access[\s_-]?token|credentials)\b)/i;

const MCP_AUTH_OUTPUT_RE =
  /(?:\bai[\s_-]*pass\b[^.\n]{0,60}\b(?:inactive|expired|required|disabled|false)\b|\bpass[\s_-]*(?:expired|inactive|required)\b|\bsubscription[\s_-]*(?:expired|inactive|required)\b|\b(?:upgrade|payment)[\s_-]*required\b|\bnot\s+authenticated\b|\bsession[\s_-]*(?:expired|invalid)\b|\boauth[\s_-]*(?:expired|required)\b)/i;

export function isReadOnlyMcpToolName(toolName: string): boolean {
  return READONLY_MCP_ACTION_RE.test(toolName.trim());
}

function canonicalizeValue(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  if (val && typeof val === "object") {
    const rec = val as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(rec).sort()) {
      out[k] = canonicalizeValue(rec[k]);
    }
    return out;
  }
  return val;
}

export function buildMcpCallCacheKey(
  serverId: string,
  toolName: string,
  args: Record<string, unknown>
): string {
  return `${serverId}::${toolName}::${JSON.stringify(canonicalizeValue(args))}`;
}

const MCP_AUTH_HEALTH_TTL_MS = 30 * 60 * 1000;
const GLOBAL_MCP_AUTH_CACHE_KEY = "__bitterMcpAuthHealthTtlV1__";

function getCrossTurnMcpAuthMap(): Map<string, { reason: string; expiresAt: number }> {
  const g = globalThis as unknown as Record<
    string,
    Map<string, { reason: string; expiresAt: number }> | undefined
  >;
  if (!g[GLOBAL_MCP_AUTH_CACHE_KEY]) {
    g[GLOBAL_MCP_AUTH_CACHE_KEY] = new Map();
  }
  return g[GLOBAL_MCP_AUTH_CACHE_KEY]!;
}

export function getCrossTurnMcpAuthBlock(serverId: string): string | null {
  const map = getCrossTurnMcpAuthMap();
  const entry = map.get(serverId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(serverId);
    return null;
  }
  return entry.reason;
}

export function listCrossTurnMcpAuthBlocks(): Map<string, string> {
  const map = getCrossTurnMcpAuthMap();
  const now = Date.now();
  const active = new Map<string, string>();
  for (const [serverId, entry] of map.entries()) {
    if (now > entry.expiresAt) {
      map.delete(serverId);
      continue;
    }
    active.set(serverId, entry.reason);
  }
  return active;
}

export function recordCrossTurnMcpAuthBlock(serverId: string, reason: string): void {
  getCrossTurnMcpAuthMap().set(serverId, {
    reason,
    expiresAt: Date.now() + MCP_AUTH_HEALTH_TTL_MS,
  });
}

export function clearCrossTurnMcpAuthBlock(serverId?: string): void {
  const map = getCrossTurnMcpAuthMap();
  if (serverId) map.delete(serverId);
  else map.clear();
}

export function detectMcpAuthOrPassInactive(res: {
  ok: boolean;
  needsOAuth?: boolean;
  error?: string;
  output?: string;
}): string | null {
  if (res.needsOAuth) return "OAuth sign-in required";
  if (res.ok) {
    const out = (res.output || "").slice(0, 1_500);
    if (MCP_PASS_INACTIVE_OK_RE.test(out)) {
      return "AI pass is inactive";
    }
    return null;
  }
  const errText = (res.error || "").slice(0, 800);
  const outText = (res.output || "").slice(0, 1_000);
  if (MCP_AUTH_ERROR_HEADER_RE.test(errText) || MCP_AUTH_OUTPUT_RE.test(outText)) {
    return (res.error || "API auth or pass is inactive").slice(0, 140);
  }
  return null;
}
