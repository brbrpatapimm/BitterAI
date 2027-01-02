import { buildBitterSelfHelpBlock } from "@/lib/complexity-router";

export type TurnFocusKind =
  | "bitter_self"
  | "desktop_app"
  | "built_in_browser"
  | "external_mcp"
  | "web_research"
  | "local_workspace";

export interface TurnFocusResolution {
  focus: TurnFocusKind;
  confidence: "high" | "medium";
  reason: string;
  includeBrowserContext: boolean;
  includeScreenContext: boolean;
  includeEpisodicRecall: boolean;
  matchedMcpServerName?: string;
  promptAnchorBlock: string;
}

const BROWSER_EXPLICIT_RE =
  /\b(?:https?:\/\/|localhost:\d+|virtual\s+browser|built-in\s+browser|browser|tab\s+(?:ini|itu|aktif|sebelumnya)|halaman\s+(?:ini|itu|web)|website|situs|buka\s+(?:web|situs|halaman|url|link|youtube|google|github|wispbyte)|open\s+(?:url|website|site|page|tab)|klik\s+(?:tombol|link|menu|tab)|click\s+(?:button|link|menu|tab)|scroll\s+(?:halaman|page)|screenshot\s+(?:browser|halaman|web)|cek\s+(?:console|log\s+di\s+web|halaman|tampilan\s+web)|check\s+(?:console|page|browser)|inspect\s+(?:page|dom|tab)|dashboard|isi\s+form|google\s+form|youtube|login\s+di)\b/i;

const BROWSER_IMPERATIVE_ACTION_RE =
  /(?:https?:\/\/\S+|localhost:\d+|\b(?:buka|bukakan|open|navigate|go\s+to|visit|klik|click|ketik|type|isi\s+form|scroll|cek\s+console|check\s+console|inspect\s+page|screenshot\s+(?:browser|halaman|web))\b)/i;

const BITTER_SELF_EXPLICIT_RE =
  /\b(?:bitter\s*ai|pakai\s+blood|blood\s+browser|blood\s+untuk\s+scrap|virtual\s+browser\s+(?:bitter|ini)|scraping\s+(?:bitter|ini)|fitur\s+bitter|setting(?:s)?\s+bitter|mcp-servers\.json)\b/i;

const SELF_QUESTION_INTENT_RE =
  /\b(?:apakah|bagaimana|gimana|cara|kenapa|mengapa|apa\s+bedanya|apa\s+itu|fitur|sudah\s+pakai|pakai\s+apa|bisa\s+apa|how|what|why|does\s+bitter|can\s+bitter|status|setup|setting|konfigurasi|explain|jelaskan)\b/i;

const SCREEN_QUERY_RE =
  /\b(?:what['’]?s\s+on\s+(?:my\s+)?screen|on\s+my\s+screen|di\s+layar|lihat\s+layar|cek\s+layar|screenshot\s+(?:layar|desktop|app)|active\s+window|jendela\s+aktif)\b/i;

const WEB_RESEARCH_RE =
  /\b(?:deep\s+research|riset\s+mendalam|cari\s+di\s+internet|search\s+the\s+web|bandingkan\s+(?:berita|harga|versi|benchmark)|latest\s+(?:news|release|version)|who\s+won|current\s+price|crawl\s+(?:[a-z0-9_-]+\s+){0,2}(?:site|docs|website|documentation))\b/i;

const LOCAL_CODE_SIGNAL_RE =
  /\b(?:file|folder|repo|repository|workspace|src|lib|component|function|bug|error|test|vitest|tsc|eslint|cargo|build|refactor|commit|diff|git|package\.json|tsconfig|patch|fix\s+kode|kode\s+lokal)\b/i;

const DEICTIC_AMBIGUOUS_RE = /\b(?:ini|di\s+sini|tadi|tersebut|this|here|it)\b/i;

const CODE_PATH_STRIP_RE =
  /(?:`[^`\n]+`|[A-Za-z]:\\(?:[^\\/:*?"<>|\r\n]+\\)*[^\\/:*?"<>|\r\n.\s]+\.[A-Za-z0-9]{1,8}|[A-Za-z]:\\[^\s"'`]+|(?:\b(?:lib|components|app|src|tests|scripts|src-tauri|docs|pages|packages)\/[A-Za-z0-9._/-]+))/gi;

function stripCodePathsForIntent(msg: string, localCwd: string): string {
  let cleaned = msg.replace(CODE_PATH_STRIP_RE, " ");
  const wsLeaf = localCwd ? localCwd.split(/[\\/]/).filter(Boolean).pop() || "" : "";
  if (wsLeaf && wsLeaf.length >= 4) {
    const escaped = wsLeaf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Strip workspace folder name when referenced as folder/workspace/directory (e.g. "folder Virtual Browser")
    cleaned = cleaned.replace(
      new RegExp(`\\b(?:folder|direktori|directory|workspace|project|proyek|repo)\\s+["']?${escaped}["']?`, "gi"),
      " workspace "
    );
  }
  return cleaned;
}

function recentHistoryUsedBrowser(
  historyRows?: Array<{ role?: string | null; content?: string | null; tool_calls?: unknown }>
): boolean {
  if (!Array.isArray(historyRows) || historyRows.length === 0) return false;
  // historyRows is newest-first; inspect only the most recent 4 rows to avoid stale turn-1 leaks.
  // Only count REAL browser tool usage or explicit navigated URLs — never plain folder names like "Virtual Browser".
  const sample = historyRows.slice(0, 4);
  for (const row of sample) {
    if (row.role !== "assistant") continue;
    const tools = row.tool_calls;
    if (Array.isArray(tools)) {
      for (const t of tools) {
        if (t && typeof t === "object" && (t as { kind?: string }).kind === "virtual_browser") {
          return true;
        }
      }
    }
    const content = String(row.content || "");
    if (/(?:https?:\/\/(?:wispbyte\.com|youtube\.com|docs\.google\.com\/forms)|Built-in Browser\s*·\s*\d+\s*action)/i.test(content)) {
      return true;
    }
  }
  return false;
}

export function resolveTurnFocus(input: {
  message: string;
  localCwd: string;
  isLocalMode: boolean;
  isDesktopControlTurn?: boolean;
  isActiveDesktopContext?: boolean;
  historyRows?: Array<{ role?: string | null; content?: string | null; tool_calls?: unknown }>;
  connectedMcpNames?: string[];
}): TurnFocusResolution {
  const msg = (input.message || "").trim();
  const intentMsg = stripCodePathsForIntent(msg, input.localCwd);
  const rawSelfHelp = Boolean(buildBitterSelfHelpBlock(intentMsg)) || BITTER_SELF_EXPLICIT_RE.test(intentMsg);
  const mentionsBrowser = BROWSER_EXPLICIT_RE.test(intentMsg);
  const hasBrowserActionVerb = BROWSER_IMPERATIVE_ACTION_RE.test(intentMsg);
  const hasSelfQuestion = SELF_QUESTION_INTENT_RE.test(intentMsg);
  const hasSelfHelp = rawSelfHelp && (hasSelfQuestion || !hasBrowserActionVerb);
  const mentionsCode = LOCAL_CODE_SIGNAL_RE.test(msg) || CODE_PATH_STRIP_RE.test(msg);
  const mentionsScreenQuery = SCREEN_QUERY_RE.test(intentMsg);
  const mentionsResearch = WEB_RESEARCH_RE.test(intentMsg);
  const hasAmbiguousDeictic = DEICTIC_AMBIGUOUS_RE.test(intentMsg);
  const historyBrowserActive = recentHistoryUsedBrowser(input.historyRows);

  const matchedMcp = (input.connectedMcpNames ?? []).find((name) => {
    const clean = name.trim();
    if (clean.length < 3) return false;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i").test(msg);
  });

  // 1. Explicit desktop computer-use session takes precedence when authorized/active
  if (input.isDesktopControlTurn || input.isActiveDesktopContext) {
    return {
      focus: "desktop_app",
      confidence: "high",
      reason: "explicit_desktop_control",
      includeBrowserContext: true,
      includeScreenContext: true,
      includeEpisodicRecall: false,
      promptAnchorBlock:
        "\n<turn_focus target=\"desktop_app\">Focus strictly on the user's desktop/app control request. Ignore unrelated workspace memories.</turn_focus>",
    };
  }

  // 2. Explicit imperative browser/URL task takes priority over self-help even if prompt mentions "virtual browser"
  // Skip when the prompt is an explicit site-crawl/deep-research request without an interactive browser verb.
  if (mentionsBrowser && hasBrowserActionVerb && !mentionsResearch) {
    return {
      focus: "built_in_browser",
      confidence: "high",
      reason: "explicit_browser_or_web_action",
      includeBrowserContext: true,
      includeScreenContext: mentionsScreenQuery,
      includeEpisodicRecall: mentionsCode,
      matchedMcpServerName: matchedMcp,
      promptAnchorBlock: matchedMcp
        ? `\n<turn_focus target="built_in_browser" mcp="${matchedMcp}">The user explicitly wants live web/browser inspection (related to ${matchedMcp}). Prefer \`virtual_browser\` directly; do not loop failing MCP calls.</turn_focus>`
        : "\n<turn_focus target=\"built_in_browser\">Focus on live web/browser interaction via `virtual_browser`. Use the compact `pageText` digest returned by `navigate` before making extra inspect calls.</turn_focus>",
    };
  }

  // 3. Questions about Bitter AI's own features/setup (e.g. Blood scraping, Virtual Browser, MCP setup)
  if (hasSelfHelp && !mentionsCode && !matchedMcp) {
    return {
      focus: "bitter_self",
      confidence: "high",
      reason: "bitter_self_architecture_question",
      includeBrowserContext: false,
      includeScreenContext: mentionsScreenQuery,
      includeEpisodicRecall: false,
      promptAnchorBlock:
        "\n<turn_focus target=\"bitter_self\">The user is asking about Bitter AI itself (its scraping/browser/MCP/skills capabilities). Answer directly from `<bitter_app_guide>` and local workspace facts — NEVER let an unrelated open browser tab or past server conversation hijack this question.</turn_focus>",
    };
  }

  // 4. Explicit deep research / site crawl takes precedence over bare "website"/"docs" keywords
  if (mentionsResearch && !matchedMcp) {
    return {
      focus: "web_research",
      confidence: "high",
      reason: "explicit_web_research",
      includeBrowserContext: false,
      includeScreenContext: false,
      includeEpisodicRecall: false,
      promptAnchorBlock:
        "\n<turn_focus target=\"web_research\">Focus strictly on verified web research/crawling (`web_search`, `scrape_url`, `crawl_site`, `deep_research`). Ignore unrelated local files and open desktop apps.</turn_focus>",
    };
  }

  // 5. Other explicit browser mentions or active-browser deictic follow-ups (including localhost debugging)
  const isLocalhostDebugFollowup =
    historyBrowserActive && /\b(?:localhost|console|hydration|browser|tab|page)\b/i.test(intentMsg);
  if (mentionsBrowser || isLocalhostDebugFollowup || (historyBrowserActive && hasAmbiguousDeictic && !mentionsCode && !hasSelfHelp)) {
    return {
      focus: "built_in_browser",
      confidence: mentionsBrowser ? "high" : "medium",
      reason: mentionsBrowser ? "explicit_browser_or_web_action" : "active_browser_followup",
      includeBrowserContext: true,
      includeScreenContext: mentionsScreenQuery,
      includeEpisodicRecall: mentionsCode,
      matchedMcpServerName: matchedMcp,
      promptAnchorBlock: matchedMcp
        ? `\n<turn_focus target="built_in_browser" mcp="${matchedMcp}">The user explicitly wants live web/browser inspection (related to ${matchedMcp}). Prefer \`virtual_browser\` directly; do not loop failing MCP calls.</turn_focus>`
        : "\n<turn_focus target=\"built_in_browser\">Focus on live web/browser interaction via `virtual_browser`. Use the compact `pageText` digest returned by `navigate` before making extra inspect calls.</turn_focus>",
    };
  }

  // 5. Explicit connected MCP server mention (non-browser)
  if (matchedMcp && !mentionsCode) {
    return {
      focus: "external_mcp",
      confidence: "high",
      reason: `explicit_mcp_server:${matchedMcp}`,
      includeBrowserContext: false,
      includeScreenContext: mentionsScreenQuery,
      includeEpisodicRecall: true,
      matchedMcpServerName: matchedMcp,
      promptAnchorBlock: `\n<turn_focus target="external_mcp" mcp="${matchedMcp}">The user asked about ${matchedMcp}. Use ${matchedMcp} MCP tools cleanly; if auth/pass is inactive, pivot directly to \`virtual_browser\` or inform the user.</turn_focus>`,
    };
  }

  // 6. Explicit web research / docs crawl
  if (mentionsResearch && !mentionsCode) {
    return {
      focus: "web_research",
      confidence: "high",
      reason: "explicit_web_research",
      includeBrowserContext: false,
      includeScreenContext: mentionsScreenQuery,
      includeEpisodicRecall: false,
      promptAnchorBlock:
        "\n<turn_focus target=\"web_research\">Focus on thorough, evidence-backed web research (`deep_research`, `web_search`, `crawl_site`, `scrape_url`). Distinguish full-read sources from search snippets and verify dates/versions.</turn_focus>",
    };
  }

  // 7. Default: Active Local Workspace (prevents background browser tabs from hijacking "ini"/"di sini")
  const wsLabel = input.localCwd ? input.localCwd.split(/[\\/]/).filter(Boolean).pop() || input.localCwd : "workspace";
  return {
    focus: "local_workspace",
    confidence: mentionsCode ? "high" : "medium",
    reason: mentionsCode ? "explicit_local_code" : "default_active_workspace",
    includeBrowserContext: false,
    includeScreenContext: mentionsScreenQuery,
    includeEpisodicRecall: true,
    promptAnchorBlock: hasAmbiguousDeictic
      ? `\n<turn_focus target="local_workspace" workspace="${wsLabel}">Resolve ambiguous references ("ini", "di sini", "this") strictly to the active conversation and local workspace (${wsLabel}) — NEVER assume an unrelated background browser tab or another workspace.</turn_focus>`
      : "",
  };
}
