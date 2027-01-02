import "server-only";
import path from "path";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import {
  crawlSite,
  runWebSearch,
  scrapeWebUrl,
  type VaneSearchSource,
  type WebSearchResult,
} from "@/lib/web-tools";
import {
  buildVaneFollowUpQuestions,
  classifyVaneQuery,
  type VaneFocusSource,
  type VaneOptimizationMode,
} from "@/lib/vane-search";
import type { ResearchCoverageSummary, ResearchSourceEntry } from "@/lib/types";
import {
  buildBilingualQueryExpansion,
  extractPrimarySourceLinks,
} from "@/lib/deep-research/subquestions";
import { analyzeResearchClaimGrounding } from "@/lib/reasoning/engine";
import {
  buildRecursiveFollowUpQueries,
  buildResearchAngles,
  decomposeResearchSubQuestions,
  extractKeywords,
  isPrimarySourceUrl,
  stripResearchPrefix,
} from "@/lib/deep-research/planner";
import {
  HYBRID_LOCAL_SIGNAL_RE,
  extractHighSignalExcerpts,
  gatherLocalResearchDocs,
  safeDomain,
  scoreResearchCandidate,
  withTimeout,
} from "@/lib/deep-research/scoring";

export interface DeepResearchProgress {
  stage: "planning" | "round1" | "round2" | "local" | "synthesis";
  message: string;
  queriesCount?: number;
  sourcesCount?: number;
}

export interface DeepResearchOptions {
  angles?: string[];
  maxSources?: number;
  mode?: VaneOptimizationMode;
  focusSources?: VaneFocusSource[];
  depth?: 1 | 2;
  localCwd?: string;
  includeLocalDocs?: boolean;
  onProgress?: (progress: DeepResearchProgress) => void;
}

export interface DeepResearchResult {
  ok: boolean;
  topic: string;
  mode: VaneOptimizationMode;
  focusSources: VaneFocusSource[];
  queriesRun: string[];
  sources: ResearchSourceEntry[];
  followUpQuestions: string[];
  evidenceBlock: string;
  durationMs: number;
  depth: number;
  localDocsCount: number;
  coverage?: ResearchCoverageSummary;
  error?: string;
}

type ScoredCandidate = WebSearchResult & { domain: string; score: number; round: number };

function pickFocusSourceForAngle(focusSources: VaneFocusSource[], idx: number): VaneSearchSource {
  if (focusSources.length === 1) return focusSources[0];
  if (idx === 0) return focusSources[0] === "web" ? "all" : focusSources[0];
  return focusSources[idx % focusSources.length] || "all";
}

function absorbSearchBatches(
  batches: Array<{ results?: WebSearchResult[] }>,
  state: {
    seenUrl: Set<string>;
    domainCount: Map<string, number>;
    pool: ScoredCandidate[];
    keywords: string[];
    focusSources: VaneFocusSource[];
    roundNum: number;
  }
): void {
  const { seenUrl, domainCount, pool, keywords, focusSources, roundNum } = state;
  for (const batch of batches) {
    for (const item of batch.results || []) {
      if (!item.url || !/^https?:\/\//i.test(item.url)) continue;
      const normUrl = item.url.split("#")[0].replace(/\/+$/, "");
      if (seenUrl.has(normUrl)) continue;
      const domain = safeDomain(normUrl);
      const cnt = domainCount.get(domain) ?? 0;
      if (cnt >= 2) continue;
      seenUrl.add(normUrl);
      domainCount.set(domain, cnt + 1);
      const candidate = { ...item, url: normUrl, domain };
      pool.push({
        ...candidate,
        score: scoreResearchCandidate(candidate, keywords, focusSources),
        round: roundNum,
      });
    }
  }
}

function extractDateOrVersionHint(text: string): string | undefined {
  const isoMatch = /\b(202[3-9]-\d{2}-\d{2})\b/.exec(text);
  if (isoMatch) return isoMatch[1];
  const monthYear = /\b((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+202[3-9]|202[3-9])\b/i.exec(text);
  if (monthYear) return monthYear[1];
  const verMatch = /\b(v\d+\.\d+(?:\.\d+)?)\b/i.exec(text);
  if (verMatch) return verMatch[1];
  return undefined;
}

async function assembleResearchEvidence(params: {
  selectedWeb: ScoredCandidate[];
  localDocs: Array<{ relPath: string; title: string; excerpt: string }>;
  keywords: string[];
  mode: VaneOptimizationMode;
  localCwd?: string;
  totalDiscovered: number;
  subQuestions: string[];
}): Promise<{
  sources: ResearchSourceEntry[];
  evidenceParts: string[];
  coverage: ResearchCoverageSummary;
}> {
  const { selectedWeb, localDocs, keywords, mode, localCwd, totalDiscovered, subQuestions } = params;
  const scrapeCap = mode === "speed" ? 2 : mode === "balanced" ? 4 : 7;
  const scrapeTimeoutMs = mode === "speed" ? 4500 : mode === "balanced" ? 5500 : 6000;
  const scrapeTargetCount = Math.min(scrapeCap, selectedWeb.length);

  const scrapedList = await Promise.all(
    selectedWeb.slice(0, scrapeTargetCount).map((cand) =>
      withTimeout(scrapeWebUrl(cand.url, "markdown").catch((err) => {
        reportSwallowedError("deep_research", "scrape_candidate", err);
        return null;
      }), scrapeTimeoutMs, null)
    )
  );

  // Primary-source chasing (Recommendation #28): follow up to 2 official primary-source URLs
  // linked inside secondary articles/blogs so claims are verified against original docs/releases/papers.
  const existingUrls = new Set(selectedWeb.map((c) => c.url.split("#")[0].replace(/\/+$/, "")));
  const primaryChaseUrls: string[] = [];
  if (mode !== "speed") {
    for (let i = 0; i < scrapeTargetCount && primaryChaseUrls.length < 2; i++) {
      const cand = selectedWeb[i];
      const scraped = scrapedList[i];
      if (!scraped?.content || isPrimarySourceUrl(cand.url, cand.domain)) continue;
      for (const link of extractPrimarySourceLinks(scraped.content, cand.domain, 2)) {
        const norm = link.split("#")[0].replace(/\/+$/, "");
        if (!existingUrls.has(norm) && !primaryChaseUrls.includes(link)) {
          existingUrls.add(norm);
          primaryChaseUrls.push(link);
          if (primaryChaseUrls.length >= 2) break;
        }
      }
    }
  }
  const chasedPrimaryResults =
    primaryChaseUrls.length > 0
      ? await Promise.all(
          primaryChaseUrls.map((url) =>
            withTimeout(scrapeWebUrl(url, "markdown").catch(() => null), 4_500, null)
          )
        )
      : [];

  // Automatic single-host docs crawl integration (Recommendation #09 + Deep Research):
  // In quality mode, if a top full-read source is an official docs hub, crawl up to 3 sibling pages.
  let crawledDocsPages: Array<{ url: string; title: string; excerpt: string; fetchedAt: string }> = [];
  if (mode === "quality") {
    const docsSeed = selectedWeb.slice(0, 3).find((c) =>
      /(?:^https?:\/\/docs\.|\/docs(?:\/|$))/i.test(c.url)
    );
    if (docsSeed) {
      try {
        const u = new URL(docsSeed.url);
        const prefix = u.pathname.startsWith("/docs") ? "/docs" : "";
        const crawlRes = await withTimeout(
          crawlSite({
            seedUrl: docsSeed.url,
            pathPrefix: prefix,
            query: keywords.slice(0, 5).join(" "),
            maxDepth: 1,
            maxPages: 4,
            timeBudgetMs: 6_000,
            concurrency: 2,
          }).catch(() => null),
          6_500,
          null
        );
        if (crawlRes?.ok && crawlRes.pages.length > 0) {
          crawledDocsPages = crawlRes.pages
            .filter((p) => !existingUrls.has(p.url.split("#")[0].replace(/\/+$/, "")))
            .slice(0, 3)
            .map((p) => ({
              url: p.finalUrl || p.url,
              title: p.title,
              excerpt: p.excerpt,
              fetchedAt: p.fetchedAt,
            }));
        }
      } catch {
        // Docs crawl enrichment is best-effort
      }
    }
  }

  const sources: ResearchSourceEntry[] = [];
  const evidenceParts: string[] = [];
  let fullRead = 0;
  let snippetOnly = 0;
  let restricted = 0;
  let failed = 0;
  let consecutiveNoNewEvidence = 0;
  let stopReason: ResearchCoverageSummary["stopReason"] = "completed";
  const seenExcerpts = new Set<string>();

  selectedWeb.forEach((cand, idx) => {
    const num = idx + 1;
    const scraped = idx < scrapeTargetCount ? scrapedList[idx] : null;
    const qStatus = scraped?.qualityStatus;
    const isRestricted =
      qStatus === "login_wall" ||
      qStatus === "captcha" ||
      qStatus === "access_denied" ||
      qStatus === "rate_limited";
    if (isRestricted) restricted += 1;
    else if (idx < scrapeTargetCount && (!scraped || scraped.error)) failed += 1;

    const title = (scraped?.title || cand.title || cand.domain).trim().slice(0, 120);
    const rawScraped =
      scraped &&
      !scraped.error &&
      scraped.content &&
      qStatus !== "login_wall" &&
      qStatus !== "captcha" &&
      qStatus !== "soft_404" &&
      qStatus !== "access_denied" &&
      qStatus !== "rate_limited" &&
      qStatus !== "server_error"
        ? scraped.content
        : "";
    const readDepth: "full_read" | "snippet_only" = rawScraped ? "full_read" : "snippet_only";
    if (readDepth === "full_read") {
      fullRead += 1;
    } else if (!isRestricted && !(idx < scrapeTargetCount && (!scraped || scraped.error))) {
      snippetOnly += 1;
    }

    const bodyText = rawScraped
      ? extractHighSignalExcerpts(rawScraped, keywords, 2200)
      : (cand.snippet || "").trim().slice(0, 650);
    const excerptSig = bodyText.toLowerCase().replace(/\s+/g, " ").slice(0, 140);
    if (excerptSig.length >= 40 && seenExcerpts.has(excerptSig)) {
      consecutiveNoNewEvidence += 1;
    } else if (excerptSig.length >= 40) {
      seenExcerpts.add(excerptSig);
      consecutiveNoNewEvidence = 0;
    }
    const isPrimary = isPrimarySourceUrl(cand.url, cand.domain);
    const fetchedAt = scraped?.fetchedAt || new Date().toISOString();
    const publishedHint = extractDateOrVersionHint(`${title} ${bodyText.slice(0, 500)}`);

    sources.push({
      index: num,
      title,
      url: scraped?.finalUrl || cand.url,
      domain: cand.domain,
      snippet: (cand.snippet || bodyText.slice(0, 220)).slice(0, 240),
      sourceType: "web",
      round: cand.round,
      readDepth,
      isPrimarySource: isPrimary,
      fetchedAt,
      ...(qStatus ? { qualityStatus: qStatus } : {}),
      ...(publishedHint ? { publishedHint } : {}),
    });

    const tags = [
      readDepth === "full_read" ? "FULL PAGE READ" : "SEARCH SNIPPET ONLY",
      ...(isPrimary ? ["PRIMARY SOURCE"] : []),
      ...(publishedHint ? [`Date/Ver: ${publishedHint}`] : []),
      ...(isRestricted ? [`Restricted: ${qStatus}`] : []),
    ].join(" · ");

    evidenceParts.push(
      `[${num}] ${title} (${cand.domain} · Round ${cand.round})\nStatus: ${tags}\nURL: ${scraped?.finalUrl || cand.url}\nFetched: ${fetchedAt}\nEvidence:\n${bodyText || "(snippet unavailable)"}`
    );
  });

  // Append chased primary sources & crawled sibling docs pages
  for (const chased of chasedPrimaryResults) {
    if (!chased || chased.error || !chased.content || chased.qualityStatus !== "ok") continue;
    const num = sources.length + 1;
    const domain = safeDomain(chased.finalUrl || chased.url);
    const title = (chased.title || domain).trim().slice(0, 120);
    const excerpt = extractHighSignalExcerpts(chased.content, keywords, 2000);
    const fetchedAt = chased.fetchedAt || new Date().toISOString();
    const publishedHint = extractDateOrVersionHint(`${title} ${excerpt.slice(0, 500)}`);
    fullRead += 1;
    sources.push({
      index: num,
      title,
      url: chased.finalUrl || chased.url,
      domain,
      snippet: excerpt.slice(0, 220),
      sourceType: "web",
      round: 2,
      readDepth: "full_read",
      isPrimarySource: true,
      fetchedAt,
      qualityStatus: "ok",
      ...(publishedHint ? { publishedHint } : {}),
    });
    evidenceParts.push(
      `[${num}] ${title} (${domain} · Primary Source Chased)\nStatus: FULL PAGE READ · PRIMARY SOURCE${publishedHint ? ` · Date/Ver: ${publishedHint}` : ""}\nURL: ${chased.finalUrl || chased.url}\nFetched: ${fetchedAt}\nEvidence:\n${excerpt}`
    );
  }

  for (const docPage of crawledDocsPages) {
    const num = sources.length + 1;
    const domain = safeDomain(docPage.url);
    const excerpt = extractHighSignalExcerpts(docPage.excerpt, keywords, 1800);
    fullRead += 1;
    sources.push({
      index: num,
      title: docPage.title.slice(0, 120),
      url: docPage.url,
      domain,
      snippet: excerpt.slice(0, 220),
      sourceType: "web",
      round: 2,
      readDepth: "full_read",
      isPrimarySource: true,
      fetchedAt: docPage.fetchedAt,
      qualityStatus: "ok",
    });
    evidenceParts.push(
      `[${num}] ${docPage.title} (${domain} · Site Docs Crawl)\nStatus: FULL PAGE READ · PRIMARY SOURCE\nURL: ${docPage.url}\nFetched: ${docPage.fetchedAt}\nEvidence:\n${excerpt}`
    );
  }

  if (consecutiveNoNewEvidence >= 2 && fullRead >= 2) {
    stopReason = "saturated";
  } else if (totalDiscovered > selectedWeb.length && (restricted > 0 || failed > 0)) {
    stopReason = "budget_limit";
  }

  localDocs.forEach((doc) => {
    const num = sources.length + 1;
    fullRead += 1;
    sources.push({
      index: num,
      title: doc.title,
      url: encodeURI(`file:///${path.join(localCwd!, doc.relPath).replace(/\\/g, "/")}`),
      domain: `local/${doc.relPath}`,
      snippet: doc.excerpt.slice(0, 220),
      sourceType: "local",
      round: 1,
      readDepth: "full_read",
      isPrimarySource: true,
    });
    evidenceParts.push(
      `[${num}] ${doc.title} (Local Workspace Document · FULL PAGE READ · PRIMARY SOURCE)\nPath: ${doc.relPath}\nEvidence:\n${doc.excerpt}`
    );
  });

  const coverage: ResearchCoverageSummary = {
    discovered: totalDiscovered + primaryChaseUrls.length + crawledDocsPages.length,
    fullRead,
    snippetOnly,
    restricted,
    failed,
    stopReason,
    subQuestions,
  };

  const auditHeader = [
    "<research_evidence_audit>",
    `Coverage: discovered=${coverage.discovered}, full_read=${coverage.fullRead}, snippet_only=${coverage.snippetOnly}, restricted=${coverage.restricted}, failed=${coverage.failed}.`,
    `Sub-questions to verify:\n${subQuestions.map((q, i) => `${i + 1}. ${q}`).join("\n")}`,
    "Evidence discipline: ground key claims in [FULL PAGE READ] / [PRIMARY SOURCE] evidence; qualify any claim supported only by [SEARCH SNIPPET ONLY]; distinguish dates/versions explicitly; report remaining gaps or conflicting evidence honestly.",
    "</research_evidence_audit>",
  ].join("\n");

  return { sources, evidenceParts: [auditHeader, ...evidenceParts], coverage };
}

function resolveResearchParams(topic: string, opts: DeepResearchOptions) {
  const classification = classifyVaneQuery(topic);
  const mode: VaneOptimizationMode =
    opts.mode ?? (opts.depth === 1 ? "balanced" : classification.mode);
  const focusSources: VaneFocusSource[] =
    Array.isArray(opts.focusSources) && opts.focusSources.length > 0
      ? opts.focusSources
      : classification.sources;
  const cleanTopic =
    stripResearchPrefix(classification.cleanQuery) || classification.cleanQuery || topic.trim();
  const depth: 1 | 2 = opts.depth ?? (mode === "quality" ? 2 : 1);
  const angleLimit = mode === "speed" ? 2 : mode === "balanced" ? 3 : 5;
  const defaultMaxSources = mode === "speed" ? 5 : mode === "balanced" ? 8 : 10;
  const maxSources = Math.min(12, Math.max(4, opts.maxSources ?? defaultMaxSources));
  return { classification, mode, focusSources, cleanTopic, depth, angleLimit, maxSources };
}

async function maybeRunRecursiveRound2(params: {
  depth: 1 | 2;
  startedAt: number;
  cleanTopic: string;
  round1Queries: string[];
  allQueriesRun: string[];
  state: {
    seenUrl: Set<string>;
    domainCount: Map<string, number>;
    pool: ScoredCandidate[];
    keywords: string[];
    focusSources: VaneFocusSource[];
  };
  onProgress?: (progress: DeepResearchProgress) => void;
}): Promise<void> {
  if (params.depth !== 2 || Date.now() - params.startedAt >= 12_000) return;
  const followUps = buildRecursiveFollowUpQueries(
    params.cleanTopic,
    params.round1Queries,
    params.state.pool.slice(0, 8).map((p) => ({ title: p.title || "", snippet: p.snippet || "" }))
  );
  if (followUps.length === 0) return;
  params.allQueriesRun.push(...followUps);
  params.onProgress?.({
    stage: "round2",
    message: `Running ${followUps.length} recursive follow-up queries...`,
    queriesCount: params.allQueriesRun.length,
    sourcesCount: params.state.pool.length,
  });
  const round2Batches = await Promise.all(
    followUps.map((q) => withTimeout(runWebSearch(q, 5), 7000, { query: q, results: [] as WebSearchResult[] }))
  );
  absorbSearchBatches(round2Batches, { ...params.state, roundNum: 2 });
}

export async function runDeepResearch(
  topic: string,
  opts: DeepResearchOptions = {}
): Promise<DeepResearchResult> {
  const startedAt = Date.now();
  const { classification, mode, focusSources, cleanTopic, depth, angleLimit, maxSources } =
    resolveResearchParams(topic, opts);

  if (!cleanTopic) {
    return {
      ok: false, topic: "", mode, focusSources, queriesRun: [], sources: [],
      followUpQuestions: [], evidenceBlock: "", durationMs: 0, depth, localDocsCount: 0,
      error: "Topic is required for deep_research.",
    };
  }

  const keywords = extractKeywords(cleanTopic);
  const baseAngles = buildResearchAngles(classification.cleanQuery || topic, opts.angles);
  const bilingualExtra = buildBilingualQueryExpansion(classification.cleanQuery || topic);
  const combinedAngles =
    bilingualExtra && !baseAngles.some((q) => q.toLowerCase() === bilingualExtra.toLowerCase())
      ? [baseAngles[0], bilingualExtra, ...baseAngles.slice(1)]
      : baseAngles;
  const round1Queries = combinedAngles.slice(0, angleLimit);

  opts.onProgress?.({
    stage: "planning",
    message: `Vane (${mode}) · ${round1Queries.length} queries · ${focusSources.join(", ")}`,
    queriesCount: round1Queries.length,
  });
  opts.onProgress?.({
    stage: "round1",
    message: `Searching ${round1Queries.length} angles across ${focusSources.join(" + ")}...`,
    queriesCount: round1Queries.length,
  });

  const searchTimeoutMs = mode === "speed" ? 5500 : 8000;
  const round1Batches = await Promise.all(
    round1Queries.map((q, idx) =>
      withTimeout(runWebSearch(q, 6, pickFocusSourceForAngle(focusSources, idx)), searchTimeoutMs, {
        query: q,
        results: [] as WebSearchResult[],
      })
    )
  );

  const state = {
    seenUrl: new Set<string>(),
    domainCount: new Map<string, number>(),
    pool: [] as ScoredCandidate[],
    keywords,
    focusSources,
  };
  absorbSearchBatches(round1Batches, { ...state, roundNum: 1 });
  const allQueriesRun = [...round1Queries];

  await maybeRunRecursiveRound2({
    depth, startedAt, cleanTopic, round1Queries, allQueriesRun, state, onProgress: opts.onProgress,
  });

  const shouldGatherLocal =
    Boolean(opts.localCwd) && (Boolean(opts.includeLocalDocs) || HYBRID_LOCAL_SIGNAL_RE.test(topic));
  const localDocs = shouldGatherLocal && opts.localCwd ? gatherLocalResearchDocs(opts.localCwd, keywords, 3) : [];

  state.pool.sort((a, b) => b.score - a.score);
  const selectedWeb = state.pool.slice(0, maxSources);

  if (selectedWeb.length === 0 && localDocs.length === 0) {
    return {
      ok: false, topic: cleanTopic, mode, focusSources, queriesRun: allQueriesRun, sources: [],
      followUpQuestions: [], evidenceBlock: "", durationMs: Date.now() - startedAt, depth,
      localDocsCount: 0, error: "No live web or local sources returned for this research topic.",
    };
  }

  const subQuestions = decomposeResearchSubQuestions(cleanTopic);
  const { sources, evidenceParts, coverage } = await assembleResearchEvidence({
    selectedWeb,
    localDocs,
    keywords,
    mode,
    localCwd: opts.localCwd,
    totalDiscovered: state.pool.length,
    subQuestions,
  });

  const groundingAudit = analyzeResearchClaimGrounding(
    sources.map((s, idx) => {
      const raw = evidenceParts[idx + 1] || "";
      const evMarker = "\nEvidence:\n";
      const evPos = raw.indexOf(evMarker);
      return {
        index: s.index,
        domain: s.domain,
        url: s.url,
        readDepth: s.readDepth,
        isPrimarySource: s.isPrimarySource,
        excerpt: evPos >= 0 ? raw.slice(evPos + evMarker.length) : raw,
      };
    })
  );
  evidenceParts.push(groundingAudit.promptBlock);

  opts.onProgress?.({
    stage: "synthesis",
    message: `Analyzed ${sources.length} sources (${coverage.fullRead} full read) across ${allQueriesRun.length} queries`,
    queriesCount: allQueriesRun.length,
    sourcesCount: sources.length,
  });

  return {
    ok: true,
    topic: cleanTopic,
    mode,
    focusSources,
    queriesRun: allQueriesRun,
    sources,
    followUpQuestions: buildVaneFollowUpQuestions(cleanTopic, focusSources, classification.language),
    evidenceBlock: evidenceParts.join("\n\n---\n\n"),
    durationMs: Date.now() - startedAt,
    depth,
    localDocsCount: localDocs.length,
    coverage,
  };
}
