import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveTurnFocus } from "@/lib/chat/turn-focus-resolver";
import { buildUnifiedMemoryFabric } from "@/lib/memory/unified-fabric";
import { buildUnifiedInstructionStateFromMessages } from "@/lib/instructions/state";
import { assessWebDocumentQuality, buildMinimalSubprocessEnv } from "@/lib/web/quality-gate";
import {
  buildConditionalRequestHeaders,
  clearHttpFetchCache,
  getFreshCachedHttpFetch,
  getStaleCachedHttpFetch,
  parseCacheControlTtlMs,
  refreshCachedHttpFetchTtl,
  storeCachedHttpFetch,
} from "@/lib/web/http-cache";
import {
  buildWordShingles,
  canonicalizeCrawlUrl,
  computeContentHash,
  extractSitemapUrlsFromXml,
  isAllowedByRobots,
  isSkippableCrawlUrl,
  jaccardSimilarity,
  parseRobotsTxt,
  scoreCrawlCandidate,
} from "@/lib/web/crawl-utils";
import { crawlSite } from "@/lib/web/crawler";
import { closeCrawlStoreForTest } from "@/lib/web/crawl-store";
import { decomposeResearchSubQuestions, isPrimarySourceUrl } from "@/lib/deep-research/planner";
import {
  clearCrossTurnMcpAuthBlock,
  getCrossTurnMcpAuthBlock,
  recordCrossTurnMcpAuthBlock,
} from "@/lib/chat/tools/mcp-tools";
import {
  analyzeResearchClaimGrounding,
  buildReasoningProtocolDirective,
  resolveMidTurnReasoningEscalation,
} from "@/lib/reasoning/engine";
import {
  parseReasoningCriticResponse,
  runCrossFamilyReasoningCritic,
  shouldRunReasoningCritic,
} from "@/lib/reasoning/critic";
import { evaluateWebTaintGuard } from "@/lib/security/web-taint-guard";
import {
  clearHostRateLimitCooldowns,
  getHostRateLimitRemainingMs,
  parseRetryAfterSeconds,
  recordHostRateLimitCooldown,
} from "@/lib/web/crawl-fetch";

const root = path.resolve(__dirname, "..");

describe("Bitter AI 10/10 Masterplan — All 5 Phases Verification", () => {
  it("Phase 1: Turn Focus Resolver prevents background browser tab hijack and resolves deictics cleanly", () => {
    // Regression for conversation 676e9258: asking about Blood scraping must stay in bitter_self
    const bloodQ = resolveTurnFocus({
      message: "apakah ini sudah pakai Blood untuk scraping?",
      localCwd: "C:\\Users\\Administrator\\Downloads\\Virtual Browser",
      isLocalMode: true,
      connectedMcpNames: ["Wispbyte", "Supabase"],
    });
    expect(bloodQ.focus).toBe("bitter_self");
    expect(bloodQ.includeBrowserContext).toBe(false);
    expect(bloodQ.includeEpisodicRecall).toBe(false);
    expect(bloodQ.promptAnchorBlock).toContain('target="bitter_self"');

    // Explicit website check routes directly to built_in_browser
    const wispWeb = resolveTurnFocus({
      message: "oke sekarang buka website Wispbyte dan cek console last log nya",
      localCwd: "C:\\Users\\Administrator\\Downloads\\SuperBot",
      isLocalMode: true,
      connectedMcpNames: ["Wispbyte"],
    });
    expect(wispWeb.focus).toBe("built_in_browser");
    expect(wispWeb.includeBrowserContext).toBe(true);

    // Ambiguous "ini" in coding workspace locks strictly to active local workspace
    const localDeictic = resolveTurnFocus({
      message: "tolong rapikan kode ini dan perbaiki error nya",
      localCwd: "C:\\Users\\Administrator\\Downloads\\SuperBot",
      isLocalMode: true,
      connectedMcpNames: ["Wispbyte"],
    });
    expect(localDeictic.focus).toBe("local_workspace");
    expect(localDeictic.includeBrowserContext).toBe(false);
    expect(localDeictic.promptAnchorBlock).toContain("SuperBot");

    // Deep research / crawl prompts focus on web_research
    const researchFocus = resolveTurnFocus({
      message: "deep research perbandingan Tauri vs Electron 2026",
      localCwd: "C:\\Users\\Administrator\\Downloads\\SuperBot",
      isLocalMode: true,
    });
    expect(researchFocus.focus).toBe("web_research");
    expect(researchFocus.includeBrowserContext).toBe(false);
  });

  it("Phase 1: Unified Memory Fabric deduplicates overlapping stores, resolves conflicts, and blocks foreign workspace bleed", () => {
    const state = buildUnifiedInstructionStateFromMessages(
      [{ role: "user", content: "Mulai sekarang selalu pakai pnpm, jangan pakai npm." }],
      { ownerKey: "local", workspaceKey: "ws-superbot", conversationId: "c1", branchId: "main" }
    );

    const out = buildUnifiedMemoryFabric({
      state,
      localCwd: "C:\\Users\\Administrator\\Downloads\\SuperBot",
      userMessage: "perbaiki build project ini",
      includeEpisodicRecall: true,
      sessionDocsBlock: "<session>\n- Always use TypeScript strict mode across modules.\n</session>",
      autoMemoryBlock:
        "<auto>\n- Always use TypeScript strict mode across modules.\n- Project C:\\Users\\Administrator\\Downloads\\OtherApp uses Django.\n- Keep SuperBot stay-voice feature intact.\n</auto>",
      bitterMemoryBlock:
        "<bitter>\n- Always use TypeScript strict mode across modules.\n- Prefer concise direct answers.\n</bitter>",
      habitsBlock: "<habits>\n- Run npm install on setup.\n</habits>",
      episodicBlock:
        "<episodic>\n- Past chat in C:\\Users\\Administrator\\Downloads\\MinecraftMCP fixed gradle.\n- SuperBot had FFmpeg timeout earlier.\n</episodic>",
    });

    expect(out.dedupedLinesCount).toBeGreaterThanOrEqual(2);
    expect(out.foreignWorkspaceFilteredCount).toBeGreaterThanOrEqual(2);
    expect(out.autoMemoryBlock).not.toContain("OtherApp");
    expect(out.autoMemoryBlock).toContain("stay-voice");
    expect(out.episodicBlock).not.toContain("MinecraftMCP");
    expect(out.episodicBlock).toContain("FFmpeg timeout");
    expect(out.bitterMemoryBlock).toContain("Prefer concise direct answers.");
  });

  it("Phase 2: Web Quality Gate rejects HTTP 200 login walls, soft-404s, CAPTCHAs, and isolates subprocess env", () => {
    // HTTP 200 login wall must NEVER be accepted as an article and must NOT escalate engines
    const loginWall = assessWebDocumentQuality({
      url: "https://app.example.com/login",
      statusCode: 200,
      title: "Sign in to Example",
      text: "Please sign in to continue. Enter your password or sign in with Google.",
    });
    expect(loginWall.acceptable).toBe(false);
    expect(loginWall.status).toBe("login_wall");
    expect(loginWall.shouldEscalateEngine).toBe(false);

    // HTTP 200 soft-404 rejected without escalation
    const soft404 = assessWebDocumentQuality({
      url: "https://docs.example.com/old-page",
      statusCode: 200,
      title: "404 - Page Not Found",
      text: "Sorry, we couldn't find that page. The page you requested does not exist.",
    });
    expect(soft404.acceptable).toBe(false);
    expect(soft404.status).toBe("soft_404");
    expect(soft404.shouldEscalateEngine).toBe(false);

    // Cloudflare CAPTCHA rejected without escalation
    const captcha = assessWebDocumentQuality({
      url: "https://protected.example.com/pricing",
      statusCode: 200,
      title: "Just a moment...",
      text: "Verify you are human with Cloudflare Turnstile before accessing this page.",
    });
    expect(captcha.acceptable).toBe(false);
    expect(captcha.status).toBe("captcha");
    expect(captcha.shouldEscalateEngine).toBe(false);

    // Empty JS SPA shell triggers engine escalation (HTTP -> Blood -> Chromium)
    const jsShell = assessWebDocumentQuality({
      url: "https://spa.example.com/dashboard",
      statusCode: 200,
      title: "Dashboard",
      text: "You need to enable JavaScript to run this app.",
    });
    expect(jsShell.acceptable).toBe(false);
    expect(jsShell.status).toBe("empty_shell");
    expect(jsShell.shouldEscalateEngine).toBe(true);

    // Real article passes cleanly
    const realArticle = assessWebDocumentQuality({
      url: "https://docs.example.com/guide",
      statusCode: 200,
      title: "Architecture Guide",
      text: "This comprehensive architecture guide explains how streaming pipelines, bounded worker pools, and deterministic checkpoints work together in production desktop applications. ".repeat(3),
    });
    expect(realArticle.acceptable).toBe(true);
    expect(realArticle.status).toBe("ok");

    // Minimal subprocess env strips all API keys & tokens
    const cleanEnv = buildMinimalSubprocessEnv({
      PATH: "C:\\Windows\\System32",
      SYSTEMROOT: "C:\\Windows",
      OPENAI_API_KEY: "sk-secret-do-not-leak",
      SUPABASE_SERVICE_ROLE_KEY: "eyJ-secret",
      GITHUB_TOKEN: "ghp_secret1234567890",
    });
    expect(cleanEnv.PATH).toBe("C:\\Windows\\System32");
    expect(cleanEnv.OPENAI_API_KEY).toBeUndefined();
    expect(cleanEnv.SUPABASE_SERVICE_ROLE_KEY).toBeUndefined();
    expect(cleanEnv.GITHUB_TOKEN).toBeUndefined();
  });

  it("Phase 2: HTTP Conditional Cache supports fetch-once reuse, no-store respect, and ETag/304 refresh", () => {
    clearHttpFetchCache();
    expect(parseCacheControlTtlMs("private, no-store")).toBeNull();
    expect(parseCacheControlTtlMs("public, max-age=120")).toBe(120_000);

    storeCachedHttpFetch(
      {
        initialUrl: "https://docs.example.com/api#section",
        finalUrl: "https://docs.example.com/api",
        statusCode: 200,
        contentType: "text/html",
        body: "<html><title>API</title><body><p>Hello world</p></body></html>",
        etag: '"abc123"',
        lastModified: "Wed, 21 Oct 2026 07:28:00 GMT",
        fetchedAt: Date.now(),
      },
      "public, max-age=60"
    );

    const hit = getFreshCachedHttpFetch("https://docs.example.com/api");
    expect(hit?.body).toContain("Hello world");
    const cond = buildConditionalRequestHeaders(getStaleCachedHttpFetch("https://docs.example.com/api"));
    expect(cond["If-None-Match"]).toBe('"abc123"');
    expect(cond["If-Modified-Since"]).toContain("2026");

    const refreshed = refreshCachedHttpFetchTtl("https://docs.example.com/api", "max-age=300");
    expect(refreshed?.etag).toBe('"abc123"');
    clearHttpFetchCache();
  });

  it("Phase 3: crawl_site respects single-host bounds, robots.txt, URL canonicalization, content dedup, and SQLite resume", async () => {
    // URL canonicalizer strips tracking params while keeping meaningful params
    expect(
      canonicalizeCrawlUrl("https://Docs.Example.com/guide/?utm_source=x&fbclid=1&page=2&lang=en#top")
    ).toBe("https://docs.example.com/guide?lang=en&page=2");

    expect(isSkippableCrawlUrl("https://docs.example.com/logo.png").skip).toBe(true);
    expect(isSkippableCrawlUrl("https://docs.example.com/print").skip).toBe(true);
    expect(isSkippableCrawlUrl("https://docs.example.com/docs/intro").skip).toBe(false);

    // Robots & sitemap parsing
    const rules = parseRobotsTxt("User-agent: *\nDisallow: /admin\nAllow: /admin/public\nSitemap: https://docs.example.com/sitemap.xml\n");
    expect(isAllowedByRobots("/admin/secret", rules)).toBe(false);
    expect(isAllowedByRobots("/admin/public/info", rules)).toBe(true);
    expect(extractSitemapUrlsFromXml("<urlset><url><loc>https://docs.example.com/a</loc></url></urlset>")).toEqual([
      "https://docs.example.com/a",
    ]);

    // Near-duplicate shingle similarity & scoring
    const s1 = buildWordShingles("Tauri v2 multi webview architecture lets desktop apps embed native browser views cleanly.");
    const s2 = buildWordShingles("Tauri v2 multi webview architecture lets desktop apps embed native browser views cleanly!");
    expect(jaccardSimilarity(s1, s2)).toBeGreaterThan(0.95);
    expect(computeContentHash("Hello  World")).toBe(computeContentHash("hello world"));
    expect(
      scoreCrawlCandidate({ url: "https://docs.example.com/docs/auth", anchorText: "OAuth setup", depth: 1, queryTerms: ["oauth"] })
    ).toBeGreaterThan(
      scoreCrawlCandidate({ url: "https://docs.example.com/tags/misc", anchorText: "Misc", depth: 2, queryTerms: ["oauth"] })
    );

    // End-to-end deterministic crawl + resume with mock fetcher and isolated temp SQLite store
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-crawl-test-"));
    closeCrawlStoreForTest();
    try {
      const longDoc = (title: string, body: string, links: string[] = []) =>
        `<html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${body.repeat(4)}</p>${links
          .map((h) => `<a href="${h}">Link ${h}</a>`)
          .join("")}</main></body></html>`;

      const fixtureMap: Record<string, { status: number; body: string }> = {
        "https://docs.example.com/robots.txt": {
          status: 200,
          body: "User-agent: *\nDisallow: /private\n",
        },
        "https://docs.example.com/sitemap.xml": {
          status: 404,
          body: "",
        },
        "https://docs.example.com/docs": {
          status: 200,
          body: longDoc("Docs Home", "Welcome to the Bitter AI SDK documentation covering auth, caching, and streaming architecture. ", [
            "/docs/auth",
            "/docs/auth?utm_source=nav",
            "/docs/dup-copy",
            "/docs/caching",
            "/private/secret",
            "https://evil-other-host.com/escape",
          ]),
        },
        "https://docs.example.com/docs/auth": {
          status: 200,
          body: longDoc("Authentication", "OAuth 2.0 PKCE authentication flow with zero client secret and encrypted local token storage. "),
        },
        "https://docs.example.com/docs/dup-copy": {
          status: 200,
          body: longDoc("Authentication", "OAuth 2.0 PKCE authentication flow with zero client secret and encrypted local token storage. "),
        },
        "https://docs.example.com/docs/caching": {
          status: 200,
          body: longDoc("HTTP Caching", "Conditional HTTP requests using ETag and If-Modified-Since avoid redundant downloads completely. "),
        },
      };

      const fetchCounts = new Map<string, number>();
      const mockFetcher = async (url: string) => {
        fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
        const hit = fixtureMap[url];
        if (!hit) return { ok: false, status: 404, finalUrl: url, contentType: "text/html", body: "" };
        return {
          ok: hit.status >= 200 && hit.status < 300,
          status: hit.status,
          finalUrl: url,
          contentType: "text/html",
          body: hit.body,
        };
      };

      // Run 1: stop at maxPages=2 -> leaves remaining pending URLs in SQLite
      const run1 = await crawlSite({
        seedUrl: "https://docs.example.com/docs",
        pathPrefix: "/docs",
        query: "oauth auth",
        maxDepth: 2,
        maxPages: 2,
        concurrency: 1,
        baseDataDir: tmpDir,
        fetcher: mockFetcher,
      });
      expect(run1.ok).toBe(true);
      expect(run1.stopReason).toBe("page_limit");
      expect(run1.pages.length).toBe(2);
      expect(run1.pages.every((p) => p.url.startsWith("https://docs.example.com/docs"))).toBe(true);
      expect(run1.resumeHint).toContain(run1.jobId);
      expect(fetchCounts.get("https://evil-other-host.com/escape")).toBeUndefined();
      expect(fetchCounts.get("https://docs.example.com/private/secret")).toBeUndefined();

      // Run 2: resume from SQLite -> skips already-completed fresh pages, deduplicates dup-copy, reads caching!
      const run2 = await crawlSite({
        resumeJobId: run1.jobId,
        maxPages: 5,
        concurrency: 1,
        baseDataDir: tmpDir,
        fetcher: mockFetcher,
      });
      expect(run2.ok).toBe(true);
      expect(run2.stopReason).toBe("completed");
      expect(run2.pages.length).toBe(3);
      expect(run2.stats.duplicate).toBeGreaterThanOrEqual(1);
      // Seed was NOT re-fetched on resume
      expect(fetchCounts.get("https://docs.example.com/docs")).toBe(1);
    } finally {
      closeCrawlStoreForTest();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Phase 4 & 5: Deep Research sub-question/primary detection, cross-turn MCP auth TTL, batch_inspect_urls, and BrowserActivityPill", () => {
    const subs = decomposeResearchSubQuestions("bandingkan Tauri vs Electron 2026");
    expect(subs.length).toBe(4);
    expect(subs.some((s) => /limitation|counter-evidence/i.test(s))).toBe(true);
    expect(isPrimarySourceUrl("https://docs.tauri.app/start/", "docs.tauri.app")).toBe(true);
    expect(isPrimarySourceUrl("https://randomblog.biz/post", "randomblog.biz")).toBe(false);

    // Cross-turn MCP auth TTL cache
    clearCrossTurnMcpAuthBlock();
    expect(getCrossTurnMcpAuthBlock("wispbyte")).toBeNull();
    recordCrossTurnMcpAuthBlock("wispbyte", "AI pass is inactive");
    expect(getCrossTurnMcpAuthBlock("wispbyte")).toBe("AI pass is inactive");
    clearCrossTurnMcpAuthBlock("wispbyte");
    expect(getCrossTurnMcpAuthBlock("wispbyte")).toBeNull();

    // Verify UI & tool wiring
    const actionsSrc = fs.readFileSync(path.join(root, "lib/browser/built-in-browser-actions.ts"), "utf8");
    expect(actionsSrc).toContain('case "batch_inspect_urls":');
    expect(actionsSrc).toContain('case "expand_sections":');

    const msgBodySrc = fs.readFileSync(path.join(root, "components/app/chat/assistant-message-body.tsx"), "utf8");
    expect(msgBodySrc).toContain("<BrowserActivityPill");

    const researchCardSrc = fs.readFileSync(path.join(root, "components/app/research-sources-card.tsx"), "utf8");
    expect(researchCardSrc).toContain("item.coverage.fullRead");

    const popoverSrc = fs.readFileSync(path.join(root, "components/app/settings/surface-palette-popover.tsx"), "utf8");
    expect(popoverSrc).toContain("Save preset");
  });

  it("Security & Quality Audit Regressions: TurnFocus imperative browser, SSRF/privacy/robots/prefix/quality-gate/MCP cache", async () => {
    const { PRIVACY_BLOCKED_WEB_TOOLS } = await import("@/lib/token-optimizer");
    const { invalidateMcpToolsCache } = await import("@/lib/mcp/state");
    const { parseRobotsTxt, isAllowedByRobots, buildWordShingles, extractFeedUrlsFromHtml } = await import("@/lib/web/crawl-utils");
    const { refreshCachedHttpFetchTtl, storeCachedHttpFetch, getStaleCachedHttpFetch, clearHttpFetchCache } = await import("@/lib/web/http-cache");

    // 1. Imperative URL in virtual browser must NOT be hijacked by bitter_self
    const vbCmd = resolveTurnFocus({
      message: "buka https://youtube.com di virtual browser",
      localCwd: "C:\\Users\\Dev\\Virtual Browser",
      isLocalMode: true,
    });
    expect(vbCmd.focus).toBe("built_in_browser");
    expect(vbCmd.includeBrowserContext).toBe(true);

    // 2. Local symbol question "apa itu TurnFocusResolver?" must stay local_workspace
    const symQ = resolveTurnFocus({
      message: "apa itu TurnFocusResolver?",
      localCwd: "C:\\Users\\Dev\\Bitter",
      isLocalMode: true,
    });
    expect(symQ.focus).toBe("local_workspace");

    // 3. Privacy mode must block crawl_site
    expect(PRIVACY_BLOCKED_WEB_TOOLS.has("crawl_site")).toBe(true);

    // 4. invalidateMcpToolsCache must clear cross-turn auth lockout immediately
    recordCrossTurnMcpAuthBlock("demo-mcp", "AI pass is inactive");
    expect(getCrossTurnMcpAuthBlock("demo-mcp")).toBe("AI pass is inactive");
    invalidateMcpToolsCache("demo-mcp");
    expect(getCrossTurnMcpAuthBlock("demo-mcp")).toBeNull();

    // 5. Quality Gate: HTTP 500 rejected, long Turnstile docs NOT false-rejected as CAPTCHA
    expect(
      assessWebDocumentQuality({
        url: "https://api.example.com/status",
        statusCode: 500,
        title: "Internal Server Error",
        text: "Internal Server Error. ".repeat(30),
      }).status
    ).toBe("server_error");
    expect(
      assessWebDocumentQuality({
        url: "https://developers.cloudflare.com/turnstile/get-started/",
        statusCode: 200,
        title: "Cloudflare Turnstile Documentation",
        text: "Cloudflare Turnstile is a user-friendly alternative to CAPTCHA widgets. ".repeat(30),
      }).status
    ).toBe("ok");

    // 6. RFC 9309 multi-User-agent robots.txt + pagination-only extractFeedUrlsFromHtml + dynamic shingles
    const multiUa = parseRobotsTxt("User-agent: Googlebot\nUser-agent: *\nDisallow: /admin\n");
    expect(isAllowedByRobots("/admin/panel", multiUa)).toBe(false);
    const feedUrls = extractFeedUrlsFromHtml(
      '<link href="/rss.xml" rel="alternate"><link href="/docs/page-2" rel="next">',
      "https://docs.example.com/docs"
    );
    expect(feedUrls).toEqual(["https://docs.example.com/docs/page-2"]);
    expect(buildWordShingles("alpha beta gamma delta", 2).has("alpha beta")).toBe(true);

    // 7. HTTP cache evicts entry when 304 returns Cache-Control: no-store
    clearHttpFetchCache();
    storeCachedHttpFetch(
      {
        initialUrl: "https://example.com/a",
        finalUrl: "https://example.com/a",
        statusCode: 200,
        contentType: "text/html",
        body: "<html>ok</html>",
        etag: '"v1"',
        fetchedAt: Date.now() - 600_000,
      },
      "max-age=60"
    );
    expect(refreshCachedHttpFetchTtl("https://example.com/a", "no-store")).toBeNull();
    expect(getStaleCachedHttpFetch("https://example.com/a")).toBeNull();

    // 8. crawl_site trailing-slash prefix "/docs/" must NOT reject seed "/docs" AND must reject "/docs-evil"
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-crawl-prefix-"));
    try {
      closeCrawlStoreForTest();
      const doc = (t: string, links: string[] = []) =>
        `<html><head><title>${t}</title></head><body><main><h1>${t}</h1><p>${"Documentation body text for Bitter AI crawler. ".repeat(14)}</p>${links.map((l) => `<a href="${l}">link</a>`).join("")}</main></body></html>`;
      const res = await crawlSite({
        seedUrl: "https://docs.example.com/docs/",
        pathPrefix: "/docs/",
        maxDepth: 1,
        maxPages: 5,
        concurrency: 1,
        baseDataDir: tmpDir,
        fetcher: async (u) => {
          if (u.endsWith("/robots.txt") || u.endsWith("/sitemap.xml")) {
            return { ok: false, status: 404, finalUrl: u, contentType: "text/plain", body: "" };
          }
          if (u === "https://docs.example.com/docs") {
            return { ok: true, status: 200, finalUrl: u, contentType: "text/html", body: doc("Home", ["/docs/api", "/docs-evil/leak", "http://docs.example.com:8080/docs/port-escape"]) };
          }
          return { ok: true, status: 200, finalUrl: u, contentType: "text/html", body: doc("API Page") };
        },
      });
      expect(res.ok).toBe(true);
      expect(res.pages.map((p) => p.url).sort()).toEqual([
        "https://docs.example.com/docs",
        "https://docs.example.com/docs/api",
      ]);
    } finally {
      closeCrawlStoreForTest();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Waves 1–3 Hardening: sub-agent concurrency/budget, TurnFocus folder/path immunity, /goal unverified block, hybrid reranker, memory staleness & cache pruning", async () => {
    const { getProviderConcurrencyLimit } = await import("@/lib/subagents/routing");
    const { evaluateGoalRoundOutcome } = await import("@/lib/chat/goal-evaluator");
    const { GOAL_COMPLETE_SENTINEL, GOAL_DEFAULT_MAX_ROUNDS } = await import("@/lib/chat/goal-types");
    const { rerankHybridSearchResults } = await import("@/lib/web/relevance");
    const { buildBilingualQueryExpansion, extractPrimarySourceLinks } = await import("@/lib/deep-research/subquestions");
    const { pruneLegacyCacheArtifacts } = await import("@/lib/runtime-hygiene");

    // 1. Multi-thread CLI concurrency for codex-cli & antigravity, serialized for claude-cli/gemini-cli
    expect(getProviderConcurrencyLimit("codex-cli::gpt-6.3-astra", { readOnly: true })).toBe(3);
    expect(getProviderConcurrencyLimit("antigravity::gemini-helium-high", { readOnly: true })).toBe(3);
    expect(getProviderConcurrencyLimit("codex-cli::gpt-6.3-astra", { readOnly: false })).toBe(2);
    expect(getProviderConcurrencyLimit("claude-cli::sonnet", { readOnly: true })).toBe(1);
    expect(getProviderConcurrencyLimit("gemini-cli::pro", { readOnly: true })).toBe(1);

    // 2. Folder "Virtual Browser" & path "lib/browser/navigation.ts" must NOT hijack focus
    const folderTrap = resolveTurnFocus({
      message: "cek file lib/browser/navigation.ts di folder Virtual Browser",
      localCwd: "C:\\Users\\Dev\\Virtual Browser",
      isLocalMode: true,
      historyRows: [{ role: "assistant", content: "Folder Virtual Browser tidak berisi blood." }],
    });
    expect(folderTrap.focus).toBe("local_workspace");
    expect(folderTrap.includeBrowserContext).toBe(false);

    // 3. /goal blocks premature GOAL_COMPLETE when edited files have verificationStatus="pending"
    const goalBlock = evaluateGoalRoundOutcome({
      state: {
        round: 1,
        maxRounds: GOAL_DEFAULT_MAX_ROUNDS,
        autoContinue: true,
        lastOutcomeSignature: "",
        stallCount: 0,
        consecutiveLoopBreakers: 0,
      },
      aborted: false,
      outputText: `All fixed! ${GOAL_COMPLETE_SENTINEL}`,
      stepsExecuted: 2,
      toolCallsExecuted: 2,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "pending",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(goalBlock.action).toBe("continue");
    expect(goalBlock.reason).toContain("unverified");

    // 4. Hybrid search reranker boosts exact error codes + official docs and dedupes syndicated titles
    const reranked = rerankHybridSearchResults("TS2741 ProcessEnv NODE_ENV Next.js", [
      { title: "Random Blog About TypeScript", url: "https://blog.random.io/ts", snippet: "tips about typescript", source: "ddg" },
      { title: "Random Blog About TypeScript - Mirror", url: "https://mirror.random.io/ts", snippet: "same tips", source: "bing" },
      { title: "Next.js TypeScript TS2741 ProcessEnv NODE_ENV", url: "https://docs.nextjs.org/ts2741", snippet: "Fix TS2741 ProcessEnv NODE_ENV error cleanly", source: "ddg" },
    ]);
    expect(reranked[0].url).toBe("https://docs.nextjs.org/ts2741");
    expect(reranked.length).toBe(2);

    // 5. Bilingual query expansion + primary source link chasing
    const bi = buildBilingualQueryExpansion("bandingkan performa Tauri vs Electron terbaru");
    expect(bi).toMatch(/compare/i);
    expect(bi).toMatch(/Tauri/i);
    const links = extractPrimarySourceLinks("Read https://github.com/tauri-apps/tauri/releases/tag/v2.0 for details", "news.site");
    expect(links).toEqual(["https://github.com/tauri-apps/tauri/releases/tag/v2.0"]);

    // 6. Auto-staleness memory validator & legacy cache pruning
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-wave3-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "lib"), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, "lib", "alive.ts"), "export const x = 1;\n");
      const mem = buildUnifiedMemoryFabric({
        state: undefined,
        localCwd: tmpDir,
        userMessage: "check lib",
        includeEpisodicRecall: true,
        sessionDocsBlock: "",
        autoMemoryBlock:
          "- `lib/alive.ts` is active.\n- `lib/removed-old.ts` handled auth.\n- Reference upstream https://github.com/org/repo/blob/main/lib/upstream-only.ts for docs.",
        bitterMemoryBlock: "",
        habitsBlock: "",
        episodicBlock: "",
      });
      expect(mem.stalePathFilteredCount).toBe(1);
      expect(mem.autoMemoryBlock).toContain("lib/alive.ts");
      expect(mem.autoMemoryBlock).toContain("upstream-only.ts");
      expect(mem.autoMemoryBlock).not.toContain("removed-old.ts");

      // Repeated 0-tool-call GOAL_COMPLETE with verification=pending increments stallCount & blocks at threshold
      const stalledGoal = evaluateGoalRoundOutcome({
        state: {
          round: 3,
          maxRounds: null,
          autoContinue: true,
          lastOutcomeSignature: "",
          stallCount: 2,
          consecutiveLoopBreakers: 0,
        },
        aborted: false,
        outputText: `Still done! ${GOAL_COMPLETE_SENTINEL}`,
        stepsExecuted: 1,
        toolCallsExecuted: 0,
        hadFileEdits: true,
        canUseLocalFs: true,
        verificationStatus: "pending",
        exitedByLimit: false,
        exitedByLoopBreaker: false,
        emittedInteractiveAskUser: false,
        emittedInteractivePlan: false,
        hasUnrecoveredTestFailure: false,
      });
      expect(stalledGoal.action).toBe("blocked");
      expect(stalledGoal.nextStallCount).toBe(3);

      // 7. Smoke-400 regression guards: Windows path with spaces, crawl docs routing,
      //    Cloudflare Turnstile docs preservation, spam /docs/ rejection, 3-way compare.
      const winSpacePath = resolveTurnFocus({
        message: "read C:\\Dev\\Virtual Browser\\lib\\pool.ts",
        localCwd: "C:\\Dev\\Virtual Browser",
        isLocalMode: true,
      });
      expect(winSpacePath.focus).toBe("local_workspace");
      const crawlDocs = resolveTurnFocus({
        message: "crawl docs website for authentication",
        localCwd: tmpDir,
        isLocalMode: true,
      });
      expect(crawlDocs.focus).toBe("web_research");
      const postBrowserRepoAudit = resolveTurnFocus({
        message: "audit repo Virtual Browser",
        localCwd: "C:\\Dev\\Virtual Browser",
        isLocalMode: true,
        historyRows: [{ role: "assistant", content: "Built-in Browser · 1 action completed", tool_calls: [{ kind: "virtual_browser" }] }],
      });
      expect(postBrowserRepoAudit.focus).toBe("local_workspace");
      expect(
        assessWebDocumentQuality({
          url: "https://developers.cloudflare.com/turnstile/",
          statusCode: 200,
          title: "Cloudflare Turnstile Docs",
          text: "Cloudflare Turnstile protects web forms cleanly without puzzles. ".repeat(15),
        }).status
      ).toBe("ok");
      expect(extractPrimarySourceLinks("Read https://unknown-spam-blog.xyz/docs/fake", "news.site")).toEqual([]);
      expect(decomposeResearchSubQuestions("bandingkan React vs Vue vs Svelte")[0]).toContain("React vs Vue vs Svelte");

      const cacheDir = path.join(tmpDir, "cache");
      fs.mkdirSync(cacheDir, { recursive: true });
      for (const f of ["bitter-app-worker-v3.ps1", "bitter-app-worker-v7.ps1", "BitterAppControlV1.dll", "BitterAppControlV6.dll"]) {
        fs.writeFileSync(path.join(cacheDir, f), "stub");
      }
      const pruned = pruneLegacyCacheArtifacts(cacheDir);
      expect(pruned).toBe(2);
      expect(fs.readdirSync(cacheDir).sort()).toEqual(["BitterAppControlV6.dll", "bitter-app-worker-v7.ps1"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Reasoning 10/10 Engine, Cross-Family Reasoning Critic, Subagent Web Taint Parity & Delta Crawl", async () => {
    const proto = buildReasoningProtocolDirective({
      message: "fix intermittent race condition in auth refactor",
      complexityTier: "deep",
      isPlanMode: false,
      isDeepCoding: true,
      autoDeepResearch: false,
      isDesktopControlTurn: false,
      canUseLocalFs: true,
    });
    expect(proto.active).toBe(true);
    expect(proto.modes).toContain("hypothesis_ledger");
    expect(proto.modes).toContain("blast_radius");
    expect(
      buildReasoningProtocolDirective({
        message: "halo",
        complexityTier: "instant",
        isPlanMode: false,
        isDeepCoding: false,
        autoDeepResearch: false,
        isDesktopControlTurn: false,
        canUseLocalFs: true,
      }).active
    ).toBe(false);

    const escalated = resolveMidTurnReasoningEscalation({
      baseEffort: "medium",
      stepIndex: 3,
      hadRecentError: true,
      verificationPassedCleanly: false,
      isActiveDesktopContext: false,
      consecutiveVerifyFailures: 1,
    });
    expect(escalated.effort).toBe("high");
    expect(escalated.escalated).toBe(true);

    const ground = analyzeResearchClaimGrounding([
      { index: 1, domain: "docs.tauri.app", url: "https://docs.tauri.app/v2", readDepth: "full_read", isPrimarySource: true, excerpt: "Tauri 2.4.0 released 2026." },
      { index: 2, domain: "blog.io", url: "https://blog.io/old", readDepth: "full_read", isPrimarySource: false, excerpt: "Tauri 1.5.0 released 2023." },
    ]);
    expect(ground.groundingConfidence).toBe("high");
    expect(ground.versionConflicts).toHaveLength(1);
    expect(ground.yearSpread).toEqual({ minYear: 2023, maxYear: 2026 });

    const longPlan = "Detailed architecture plan covering storage, auth, and safe migration phases. ".repeat(12);
    expect(
      shouldRunReasoningCritic({
        replyText: longPlan,
        complexityTier: "deep",
        isPlanMode: true,
        hadDeepResearch: false,
        hadFileEdits: false,
        isDesktopControlTurn: false,
        alreadyRan: false,
      })
    ).toBe(true);
    expect(parseReasoningCriticResponse('{"verdict":"approve","criticalIssues":[]}').verdict).toBe("approve");
    const criticRes = await runCrossFamilyReasoningCritic({
      userRequest: "Design backup strategy",
      draftReply: longPlan,
      primaryModelId: "gemini::gemini-2.5-pro",
      liveModels: [],
      fallbackChain: [],
      llmAuditOverride: async () =>
        JSON.stringify({
          verdict: "issues_found",
          criticalIssues: [
            {
              category: "security_risk",
              severity: "critical",
              evidence: "safe migration phases",
              issue: "Missing atomic snapshot rollback step",
              fix: "Add transactional backup verification before switching",
            },
          ],
        }),
    });
    expect(criticRes.verdict).toBe("issues_found");
    expect(criticRes.criticalIssues).toHaveLength(1);

    // Subagent & parent web taint parity (including argument aliases & move toPath)
    expect(
      evaluateWebTaintGuard({
        toolName: "read_file",
        args: { filePath: ".env.local" },
        taintSources: ["scrape_url"],
        actor: "subagent",
      }).blocked
    ).toBe(true);
    expect(
      evaluateWebTaintGuard({
        toolName: "run_command",
        args: { cmd: "git -C repo push origin main" },
        taintSources: ["web_search"],
        actor: "parent",
      }).blocked
    ).toBe(true);
    expect(
      evaluateWebTaintGuard({
        toolName: "batch_edit_files",
        args: { operations: [{ kind: "move", path: "x", toPath: ".git/hooks/pre-commit" }] },
        taintSources: ["subagent:web_search"],
        actor: "parent",
      }).blocked
    ).toBe(true);
    // Preserve "max" effort on trouble & allow post-verify dial-down despite earlier failed edits
    expect(
      resolveMidTurnReasoningEscalation({
        baseEffort: "max",
        stepIndex: 2,
        hadRecentError: true,
        verificationPassedCleanly: false,
        isActiveDesktopContext: false,
        consecutiveVerifyFailures: 1,
      }).effort
    ).toBe("max");
    expect(
      resolveMidTurnReasoningEscalation({
        baseEffort: "high",
        stepIndex: 4,
        hadRecentError: false,
        verificationPassedCleanly: true,
        isActiveDesktopContext: false,
        failedEditAttempts: 3,
      }).effort
    ).toBe("medium");
    // Critic parser handles embedded markdown code fences inside JSON strings
    expect(
      parseReasoningCriticResponse(
        '{"verdict":"issues_found","criticalIssues":[{"category":"security_risk","severity":"high","evidence":"```ts\\nconst x = 1;\\n```","issue":"Raw eval of untrusted input","fix":"Validate strictly"}]}'
      ).verdict
    ).toBe("issues_found");
    // RFC 9110 HTTP-date Retry-After parsing
    const futureDate = new Date(Date.now() + 30_000).toUTCString();
    expect(parseRetryAfterSeconds(futureDate)).toBeGreaterThan(0);

    // Per-host Retry-After cooldown + Incremental Delta Crawl
    clearHostRateLimitCooldowns();
    recordHostRateLimitCooldown("throttle.example.com", 8);
    expect(getHostRateLimitRemainingMs("throttle.example.com")).toBeGreaterThan(0);
    clearHostRateLimitCooldowns();

    const deltaDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-delta-"));
    try {
      const store: Record<string, string> = {
        "https://delta.test/docs": `<html><title>Root</title><body><p>${"Root docs overview content covering auth and caching. ".repeat(10)}</p><a href="/docs/a">A</a></body></html>`,
        "https://delta.test/docs/a": `<html><title>A</title><body><p>${"Version 1 page A authentication guide content. ".repeat(10)}</p></body></html>`,
      };
      const fetcher = async (u: string) =>
        store[u]
          ? { ok: true, status: 200, finalUrl: u, contentType: "text/html", body: store[u] }
          : { ok: false, status: 404, finalUrl: u, contentType: "text/html", body: "" };
      const r1 = await crawlSite({ seedUrl: "https://delta.test/docs", pathPrefix: "/docs", maxDepth: 2, maxPages: 10, baseDataDir: deltaDir, fetcher });
      expect(r1.stats.read).toBe(2);
      store["https://delta.test/docs/a"] = `<html><title>A v2</title><body><p>${"Version 2 updated page A guide with refresh rotation. ".repeat(10)}</p></body></html>`;
      const r2 = await crawlSite({ seedUrl: "https://delta.test/docs", pathPrefix: "/docs", maxDepth: 2, maxPages: 10, deltaOnly: true, baseDataDir: deltaDir, fetcher });
      expect(r2.stats.unchangedSkipped).toBe(1);
      expect(r2.stats.read).toBe(1);
    } finally {
      closeCrawlStoreForTest();
      fs.rmSync(deltaDir, { recursive: true, force: true });
    }
  });

  it("Autonomous Built-in Browser wait_for, Verified badge accuracy & descriptive markdown link preservation", async () => {
    const { executeBuiltInWaitFor } = await import("@/lib/browser/built-in-browser-wait");
    const { setMirrorControlMode } = await import("@/lib/browser/live-mirror-state");
    const { buildDesktopCaptureTools } = await import("@/lib/chat/definitions/desktop");
    const { evaluateCanonicalTurnOutcome } = await import("@/lib/chat/turn-outcome/decision");
    const { buildPersistedTurnOutcome } = await import("@/lib/chat/turn-outcome/persist-helper");
    const { shouldRenderAsCitationPill } = await import("@/lib/url-citation");

    setMirrorControlMode("ai");

    // 1. wait_for polls cleanly until rewarded-ad URL leaves & console shows Running
    let poll = 0;
    const waitMatch = await executeBuiltInWaitFor({
      port: 9229,
      timeoutMs: 4_000,
      urlNotContains: "venatus-reward",
      textContains: "Running",
      resolveTargetTab: async () => ({
        id: "tab-1",
        type: "page",
        title: "Wispbyte",
        url: poll < 2 ? "https://wispbyte.com/client/venatus-reward" : "https://wispbyte.com/client/servers/a319a44e/console",
        webSocketDebuggerUrl: "",
      }),
      captureCompactPageDigest: async () => {
        poll += 1;
        return poll < 2
          ? { url: "https://wispbyte.com/client/venatus-reward", title: "Reward Ad", textSample: "Playing ad 5s..." }
          : { url: "https://wispbyte.com/client/servers/a319a44e/console", title: "Console", textSample: "Server status: Running" };
      },
    });
    expect(waitMatch.ok).toBe(true);
    expect("data" in waitMatch ? (waitMatch.data as { matched?: boolean })?.matched : false).toBe(true);
    expect(waitMatch.url).toContain("/console");

    // 2. wait_for pauses immediately if CAPTCHA appears mid-wait
    const waitCaptcha = await executeBuiltInWaitFor({
      port: 9229,
      timeoutMs: 3_000,
      urlContains: "/done",
      resolveTargetTab: async () => ({ id: "tab-1", type: "page", title: "Verify you are human", url: "https://example.com/gate", webSocketDebuggerUrl: "" }),
      captureCompactPageDigest: async () => ({ url: "https://example.com/gate", title: "Verify you are human", textSample: "Complete the captcha" }),
    });
    expect(waitCaptcha.ok).toBe(false);
    expect(waitCaptcha.pausedForUser).toBe(true);
    expect(waitCaptcha.pauseReason).toBe("captcha");
    setMirrorControlMode("ai");

    // 3. wait_for cancels immediately when aborted
    const ac = new AbortController();
    ac.abort();
    const waitAborted = await executeBuiltInWaitFor({
      port: 9229,
      timeoutMs: 5_000,
      signal: ac.signal,
      resolveTargetTab: async () => null,
      captureCompactPageDigest: async () => null,
    });
    expect(waitAborted.ok).toBe(false);

    // 4. virtual_browser schema exposes wait_for & autonomous completion guidance
    const vbTool = buildDesktopCaptureTools().find(
      (t) => t.type === "function" && t.function.name === "virtual_browser"
    );
    const vbFn = vbTool && vbTool.type === "function" ? vbTool.function : null;
    expect(vbFn?.description).toContain("COMPLETE THE FULL FLOW AUTONOMOUSLY");
    expect(vbFn?.description).toContain("wait_for");
    const actionEnum = (vbFn?.parameters as { properties?: { action?: { enum?: string[] } } })?.properties?.action?.enum ?? [];
    expect(actionEnum).toContain("wait_for");

    // 5. Verified badge never falsely shows "verified" on unverified handoff or paused browser
    const unverifiedDirect = evaluateCanonicalTurnOutcome({
      taskKind: "analysis",
      unverifiedReason: "Browser/action flow is incomplete or not yet verified.",
    });
    expect(unverifiedDirect.status).toBe("completed_unverified");

    const handoffOutcome = buildPersistedTurnOutcome({
      aborted: false,
      message: "start in Wispbyte disini biar saya test",
      userMessageId: "u1",
      turnCheckpointId: "cp1",
      canUseLocalFs: false,
      toolTurn: {
        currentLocalCwd: process.cwd(),
        hadFileEdits: false,
        hadEditAttempt: false,
        assistantText: "Status: Server belum menyala (masih tertahan gate iklan gratis), jadi startup belum terverifikasi.",
        verification: { status: "skipped", reason: "No code edits." },
        currentPlanSteps: [],
      } as unknown as Parameters<typeof buildPersistedTurnOutcome>[0]["toolTurn"],
      turnProgress: { exitedByLimit: false, exitedByLoopBreaker: false } as unknown as Parameters<typeof buildPersistedTurnOutcome>[0]["turnProgress"],
      collectedToolItems: [
        { id: "vb1", kind: "virtual_browser", action: "click", label: "Start", status: "executed" },
      ],
    });
    expect(handoffOutcome.status).toBe("completed_unverified");

    const pausedOutcome = buildPersistedTurnOutcome({
      aborted: false,
      message: "open checkout",
      userMessageId: "u2",
      turnCheckpointId: "cp2",
      canUseLocalFs: false,
      toolTurn: {
        currentLocalCwd: process.cwd(),
        hadFileEdits: false,
        hadEditAttempt: false,
        assistantText: "Paused at checkout.",
        verification: { status: "skipped", reason: "No code edits." },
        currentPlanSteps: [],
      } as unknown as Parameters<typeof buildPersistedTurnOutcome>[0]["toolTurn"],
      turnProgress: { exitedByLimit: false, exitedByLoopBreaker: false } as unknown as Parameters<typeof buildPersistedTurnOutcome>[0]["turnProgress"],
      collectedToolItems: [
        { id: "vb2", kind: "virtual_browser", action: "navigate", label: "Checkout", status: "paused" },
      ],
    });
    expect(pausedOutcome.status).toBe("blocked");

    // 6. Descriptive markdown links keep their human label; citations stay U9 pills
    expect(shouldRenderAsCitationPill("https://wispbyte.com/client/servers/a319a44e/console", "Console SuperBot")).toBe(false);
    expect(shouldRenderAsCitationPill("https://wispbyte.com/client/venatus-reward", "halaman iklan Wispbyte")).toBe(false);
    expect(shouldRenderAsCitationPill("https://wispbyte.com/client/servers/a319a44e/console", "wispbyte.com")).toBe(true);
    expect(shouldRenderAsCitationPill("https://wispbyte.com/client/servers/a319a44e/console", "wispbyte")).toBe(true);
    expect(shouldRenderAsCitationPill("https://wispbyte.com/client/servers/a319a44e/console", "[1]")).toBe(true);
    expect(shouldRenderAsCitationPill("https://wispbyte.com/client/servers/a319a44e/console", "https://wispbyte.com/client")).toBe(true);

    // 7. Virtual Browser speed & multi-tab accuracy: preferredTabId, stale-index TTL/URL validation, single-eval DOM inspect
    const { pickBestTab } = await import("@/lib/browser/pool");
    const { isIndexedCacheFresh } = await import("@/lib/browser/built-in-browser-helpers");
    const sampleTabs = [
      { id: "tab-a", type: "page", title: "Google", url: "https://google.com" },
      { id: "tab-b", type: "page", title: "Wispbyte Console", url: "https://wispbyte.com/console" },
    ];
    expect(pickBestTab(sampleTabs, undefined, "tab-b")?.id).toBe("tab-b");
    expect(pickBestTab(sampleTabs, "google", "tab-b")?.id).toBe("tab-a");

    const now = Date.now();
    expect(isIndexedCacheFresh({ tabUrl: "https://wispbyte.com/console/", cachedAt: now - 5_000 }, "https://wispbyte.com/console#top", now)).toBe(true);
    expect(isIndexedCacheFresh({ tabUrl: "https://wispbyte.com/console", cachedAt: now - 5_000 }, "https://wispbyte.com/venatus-reward", now)).toBe(false);
    expect(isIndexedCacheFresh({ tabUrl: "https://wispbyte.com/console", cachedAt: now - 35_000 }, "https://wispbyte.com/console", now)).toBe(false);

    const domInspectSrc = fs.readFileSync(path.join(process.cwd(), "lib/browser/dom-inspect.ts"), "utf8");
    expect(domInspectSrc).not.toContain("querySelectorAll('*')");
    expect(domInspectSrc.indexOf("el.getBoundingClientRect()")).toBeLessThan(domInspectSrc.indexOf("getComputedStyle(el)"));
    const domActionsSrc = fs.readFileSync(path.join(process.cwd(), "lib/browser/dom-actions.ts"), "utf8");
    expect(domActionsSrc.indexOf("el.textContent")).toBeLessThan(domActionsSrc.indexOf("window.getComputedStyle(el)"));
    const helpersSrc = fs.readFileSync(path.join(process.cwd(), "lib/browser/built-in-browser-helpers.ts"), "utf8");
    expect(helpersSrc).not.toContain("cdpCheckPageHealth(");

    // 8. Browser task outcome never falsely reports no_changes on "delete"/"fix" web flows; checkout-step-*.html triggers payment pause; smart scroll & 40% panel width
    const { detectSensitiveBrowserPage } = await import("@/lib/browser/built-in-browser-helpers");
    const { buildSmartScrollScript } = await import("@/lib/browser/dom-input");
    const { classifyTurnTaskKind } = await import("@/lib/chat/turn-outcome/decision");

    expect(classifyTurnTaskKind({ message: "Yes, delete it", hadVirtualBrowserAction: true })).toBe("analysis");
    expect(classifyTurnTaskKind({ message: "cek mana yang sudah punya PR fix", hadVirtualBrowserAction: true })).toBe("analysis");
    expect(detectSensitiveBrowserPage({ url: "https://www.saucedemo.com/checkout-step-one.html" })).toMatchObject({ sensitive: true, reason: "payment" });
    expect(detectSensitiveBrowserPage({ url: "https://www.saucedemo.com/checkout-step-two.html" })).toMatchObject({ sensitive: true, reason: "payment" });
    expect(detectSensitiveBrowserPage({ url: "https://docs.stripe.com/docs/checkout-guide" }).sensitive).toBe(false);

    const smartScroll = buildSmartScrollScript(700, 400, 350);
    expect(smartScroll).toContain("overflowY");
    expect(smartScroll).toContain("behavior: 'smooth'");
    const panelsSrc = fs.readFileSync(path.join(process.cwd(), "components/app/shell/workspace-panels.tsx"), "utf8");
    expect(panelsSrc).toContain("showSidebar ? 40 : 46");

    // 9. Smoke-20 fixes: batch snake_case normalization + Page.bringToFront anti-5s-throttle + lenient virtual_browser arg aliases
    const { normalizeCdpBatchStep } = await import("@/lib/browser/batch");
    const normStep = normalizeCdpBatchStep({
      action: "click_element",
      element_name: "Login",
      press_enter: true,
      clear_first: true,
      wait_ms: 250,
    } as unknown as Parameters<typeof normalizeCdpBatchStep>[0]);
    expect(normStep.action).toBe("click");
    expect(normStep.elementName).toBe("Login");
    expect(normStep.pressEnter).toBe(true);
    expect(normStep.clearFirst).toBe(true);
    expect(normStep.waitMs).toBe(250);
    expect(domActionsSrc).toContain('Page.bringToFront');
    expect(helpersSrc).toContain('Page.bringToFront');

    // 10. Hard Gauntlet fixes: URLs/IPs/emails in browser prompts never trigger no_changes edit classification; <input type=submit value=Login> & Shadow/Iframe targeting; batch index support
    expect(
      classifyTurnTaskKind({
        message: "Buka http://127.0.0.1:61145/inline-table, ubah Replicas Worker-B menjadi 6 dan klik Save Changes",
        hadVirtualBrowserAction: true,
      })
    ).toBe("analysis");
    expect(
      classifyTurnTaskKind({
        message: "Simulasikan di https://www.saucedemo.com/ hapus Fleece Jacket lalu tambahkan Backpack",
        hadVirtualBrowserAction: true,
      })
    ).toBe("analysis");
    expect(
      classifyTurnTaskKind({
        message: "Selesaikan wizard di http://127.0.0.1:61145/wizard isi email dev@bitter.ai",
        hadVirtualBrowserAction: true,
      })
    ).toBe("analysis");
    expect(
      classifyTurnTaskKind({
        message: "Fix bug in lib/browser/dom-actions.ts",
        hadVirtualBrowserAction: true,
      })
    ).toBe("edit");
    expect(domActionsSrc).toContain("getButtonValue");
    expect(domActionsSrc).toContain("cur.shadowRoot");
    expect(domActionsSrc).toContain("frame.contentDocument");
    const normIdxStep = normalizeCdpBatchStep({
      action: "click",
      index: "2",
    } as unknown as Parameters<typeof normalizeCdpBatchStep>[0]);
    expect(normIdxStep.index).toBe(2);

    // 11. Extreme Gauntlet fixes: new-tab activeTabId sync + unconditional wait_for 3s cap + wait_for text alias
    const navSrc = fs.readFileSync(path.join(process.cwd(), "lib/browser/navigation.ts"), "utf8");
    expect(navSrc).toContain("if (info.id) mirrorState.activeTabId = info.id");
    expect(navSrc).toContain("mirrorState.activeTabId = newTargetId");
    const waitSrc = fs.readFileSync(path.join(process.cwd(), "lib/browser/built-in-browser-wait.ts"), "utf8");
    expect(waitSrc).toContain("hasCondition ? 15_000 : 3_000");
    const vbToolSrc = fs.readFileSync(path.join(process.cwd(), "lib/chat/tools/virtual-browser-tool.ts"), "utf8");
    expect(vbToolSrc).toContain('action === "wait_for" ? args.text : undefined');
  });
});
