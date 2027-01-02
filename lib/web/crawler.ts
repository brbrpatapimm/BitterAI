import "server-only";

import { randomUUID } from "node:crypto";
import { scrapeWithBloodBrowser } from "./blood-scraper";
import {
  defaultCrawlHttpFetcher,
  normalizeCrawlPathPrefix,
  sameCrawlOriginAndPrefix,
  type CrawlFetchResponse,
} from "./crawl-fetch";
import { htmlToCleanText } from "./html-extract";
import { assessWebDocumentQuality, type WebQualityStatus } from "./quality-gate";
import { parseAndValidateScrapeUrl } from "./scrape";
import {
  buildWordShingles,
  canonicalizeCrawlUrl,
  computeContentHash,
  extractFeedUrlsFromHtml,
  extractSitemapUrlsFromXml,
  isAllowedByRobots,
  isSkippableCrawlUrl,
  jaccardSimilarity,
  parseRobotsTxt,
  scoreCrawlCandidate,
  type RobotsRules,
} from "./crawl-utils";
import { loadCrawlJob, loadPreviousContentHashesForHost, upsertCrawlJob, upsertCrawlUrl } from "./crawl-store";

export interface CrawlSiteOptions {
  seedUrl?: string;
  resumeJobId?: string;
  pathPrefix?: string;
  query?: string;
  maxDepth?: number;
  maxPages?: number;
  timeBudgetMs?: number;
  concurrency?: number;
  deltaOnly?: boolean;
  baseDataDir?: string;
  /** Optional fetcher override for deterministic offline testing & benchmarks */
  fetcher?: (url: string) => Promise<CrawlFetchResponse>;
}

export interface CrawledPageItem {
  url: string;
  finalUrl: string;
  depth: number;
  title: string;
  excerpt: string;
  headings: string[];
  tables: string[];
  contentHash: string;
  fetchedAt: string;
  qualityStatus: WebQualityStatus;
  alternateUrls?: string[];
}

export interface CrawlSiteResult {
  ok: boolean;
  jobId: string;
  seedUrl: string;
  host: string;
  pathPrefix: string;
  stopReason:
    | "completed"
    | "page_limit"
    | "time_budget"
    | "rate_limited"
    | "invalid_seed";
  stats: {
    discovered: number;
    read: number;
    skipped: number;
    duplicate: number;
    restricted: number;
    failed: number;
    unchangedSkipped?: number;
    pendingRemaining: number;
    durationMs: number;
  };
  pages: CrawledPageItem[];
  error?: string;
  resumeHint?: string;
}

interface FrontierItem {
  url: string;
  depth: number;
  priority: number;
}

const MAX_EXCERPT_CHARS = 2_400;
const NEAR_DUP_THRESHOLD = 0.88;
const FRESH_RESUME_MS = 30 * 60 * 1000;
const MAX_BLOOD_SPA_FALLBACKS_PER_CRAWL = 3;

export async function crawlSite(options: CrawlSiteOptions): Promise<CrawlSiteResult> {
  const startedAt = Date.now();
  const fetcher = options.fetcher ?? defaultCrawlHttpFetcher;

  // Resume existing SQLite crawl job if requested
  const resumed = options.resumeJobId
    ? loadCrawlJob(options.resumeJobId, options.baseDataDir)
    : null;

  const rawSeed = options.seedUrl || resumed?.job.seedUrl || "";
  const validated = parseAndValidateScrapeUrl(rawSeed);
  if (!validated.parsed && !options.fetcher) {
    return {
      ok: false,
      jobId: options.resumeJobId || `crawl_${randomUUID().slice(0, 8)}`,
      seedUrl: rawSeed,
      host: "",
      pathPrefix: "",
      stopReason: "invalid_seed",
      stats: {
        discovered: 0,
        read: 0,
        skipped: 0,
        duplicate: 0,
        restricted: 0,
        failed: 0,
        pendingRemaining: 0,
        durationMs: Date.now() - startedAt,
      },
      pages: [],
      error: validated.error || "Invalid seed URL for crawl_site.",
    };
  }

  let seedParsed: URL;
  try {
    seedParsed = validated.parsed ?? new URL(rawSeed);
  } catch {
    return {
      ok: false,
      jobId: options.resumeJobId || `crawl_${randomUUID().slice(0, 8)}`,
      seedUrl: rawSeed,
      host: "",
      pathPrefix: "",
      stopReason: "invalid_seed",
      stats: {
        discovered: 0,
        read: 0,
        skipped: 0,
        duplicate: 0,
        restricted: 0,
        failed: 0,
        pendingRemaining: 0,
        durationMs: Date.now() - startedAt,
      },
      pages: [],
      error: "Invalid seed URL for crawl_site.",
    };
  }

  const canonicalSeed = canonicalizeCrawlUrl(seedParsed.toString()) ?? seedParsed.toString();
  const seedOrigin = seedParsed.origin.toLowerCase();
  const host = seedParsed.hostname.toLowerCase();
  const pathPrefix = normalizeCrawlPathPrefix(options.pathPrefix ?? resumed?.job.pathPrefix);
  const query = (options.query ?? resumed?.job.query ?? "").trim();
  const queryTerms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const maxDepth = Math.min(3, Math.max(0, options.maxDepth ?? resumed?.job.maxDepth ?? 2));
  const maxPages = Math.min(30, Math.max(1, options.maxPages ?? resumed?.job.maxPages ?? 25));
  const timeBudgetMs = Math.min(90_000, Math.max(3_000, options.timeBudgetMs ?? 60_000));
  const baseConcurrency = Math.min(3, Math.max(1, options.concurrency ?? 2));
  const jobId = resumed?.job.jobId || `crawl_${randomUUID().slice(0, 8)}`;

  upsertCrawlJob(
    {
      jobId,
      seedUrl: canonicalSeed,
      host,
      pathPrefix,
      query,
      maxDepth,
      maxPages,
      status: "running",
      createdAt: resumed?.job.createdAt ?? startedAt,
      updatedAt: startedAt,
    },
    options.baseDataDir
  );

  // 1. Fetch robots.txt & discover sitemap URLs
  let robots: RobotsRules | null = null;
  try {
    const robotsUrl = `${seedParsed.origin}/robots.txt`;
    const r = await fetcher(robotsUrl);
    if (r.ok && r.body) {
      robots = parseRobotsTxt(r.body);
    }
  } catch {
    robots = null;
  }

  const seenUrls = new Set<string>();
  const frontier: FrontierItem[] = [];
  const pages: CrawledPageItem[] = [];
  const contentHashToPage = new Map<string, CrawledPageItem>();
  const pageShingles: Array<{ page: CrawledPageItem; shingles: Set<string> }> = [];

  const previousHostHashes = options.deltaOnly
    ? loadPreviousContentHashesForHost(host, pathPrefix, options.baseDataDir, jobId)
    : new Map<string, string>();
  let skipped = 0;
  let duplicate = 0;
  let restricted = 0;
  let failed = 0;
  let unchangedSkipped = 0;

  const enqueue = (rawCandidate: string, depth: number, anchorText?: string, baseUrl?: string) => {
    if (depth > maxDepth) return;
    const norm = canonicalizeCrawlUrl(rawCandidate, baseUrl || canonicalSeed);
    if (!norm || seenUrls.has(norm)) return;
    if (!sameCrawlOriginAndPrefix(norm, seedOrigin, pathPrefix)) return;
    const skipCheck = isSkippableCrawlUrl(norm);
    if (skipCheck.skip) {
      seenUrls.add(norm);
      skipped += 1;
      upsertCrawlUrl(
        jobId,
        { url: norm, depth, priority: -1, status: "skipped", reason: skipCheck.reason, updatedAt: Date.now() },
        options.baseDataDir
      );
      return;
    }
    try {
      const pathname = new URL(norm).pathname;
      if (!isAllowedByRobots(pathname, robots)) {
        seenUrls.add(norm);
        restricted += 1;
        upsertCrawlUrl(
          jobId,
          { url: norm, depth, priority: -1, status: "skipped", reason: "robots_disallow", updatedAt: Date.now() },
          options.baseDataDir
        );
        return;
      }
    } catch {
      return;
    }
    seenUrls.add(norm);
    const priority = scoreCrawlCandidate({ url: norm, anchorText, depth, queryTerms, pathPrefix });
    frontier.push({ url: norm, depth, priority });
    upsertCrawlUrl(
      jobId,
      { url: norm, depth, priority, status: "pending", updatedAt: Date.now() },
      options.baseDataDir
    );
  };

  // Restore previously persisted rows if resuming (re-validating scope, robots, and stale done entries)
  if (resumed) {
    const now = Date.now();
    for (const row of resumed.urls) {
      if (!sameCrawlOriginAndPrefix(row.url, seedOrigin, pathPrefix)) continue;
      if (row.status === "done" && now - row.updatedAt < FRESH_RESUME_MS) {
        seenUrls.add(row.url);
        const restored: CrawledPageItem = {
          url: row.url,
          finalUrl: row.url,
          depth: row.depth,
          title: row.title || row.url,
          excerpt: row.excerpt || "",
          headings: [],
          tables: [],
          contentHash: row.contentHash || computeContentHash(row.excerpt || row.url),
          fetchedAt: new Date(row.updatedAt).toISOString(),
          qualityStatus: "ok",
        };
        if (!options.deltaOnly) pages.push(restored);
        contentHashToPage.set(restored.contentHash, restored);
        pageShingles.push({ page: restored, shingles: buildWordShingles(restored.excerpt) });
      } else if (
        row.status === "pending" ||
        row.status === "active" ||
        (row.status === "done" && now - row.updatedAt >= FRESH_RESUME_MS)
      ) {
        if (isSkippableCrawlUrl(row.url).skip) {
          seenUrls.add(row.url);
          continue;
        }
        try {
          if (!isAllowedByRobots(new URL(row.url).pathname, robots)) {
            seenUrls.add(row.url);
            continue;
          }
        } catch {
          continue;
        }
        seenUrls.add(row.url);
        frontier.push({ url: row.url, depth: row.depth, priority: row.priority });
      } else {
        seenUrls.add(row.url);
      }
    }
  }

  enqueue(canonicalSeed, 0, "seed");

  // Discover URLs from sitemap.xml (best-effort, fast)
  if (!resumed && maxDepth >= 1) {
    const sitemapCandidates = [
      ...(robots?.sitemaps ?? []).filter((s) => sameCrawlOriginAndPrefix(s, seedOrigin, "")),
      `${seedParsed.origin}/sitemap.xml`,
    ].slice(0, 2);
    for (const smUrl of sitemapCandidates) {
      if (Date.now() - startedAt > timeBudgetMs * 0.25) break;
      try {
        const smRes = await fetcher(smUrl);
        if (
          smRes.ok &&
          sameCrawlOriginAndPrefix(smRes.finalUrl || smUrl, seedOrigin, "") &&
          smRes.body.includes("<loc>")
        ) {
          const urls = extractSitemapUrlsFromXml(smRes.body, 40);
          for (const u of urls) enqueue(u, 1, "sitemap");
          break;
        }
      } catch {
        // Sitemap optional
      }
    }
  }

  let stopReason: CrawlSiteResult["stopReason"] = "completed";
  let currentConcurrency = baseConcurrency;
  let rateLimitedHits = 0;
  let bloodFallbacksUsed = 0;

  while (frontier.length > 0) {
    const remainingBudget = maxPages - (pages.length + unchangedSkipped);
    if (remainingBudget <= 0) {
      stopReason = "page_limit";
      break;
    }
    if (Date.now() - startedAt >= timeBudgetMs) {
      stopReason = "time_budget";
      break;
    }

    frontier.sort((a, b) => b.priority - a.priority);
    const batchSize = Math.min(currentConcurrency, remainingBudget, frontier.length);
    const batch = frontier.splice(0, batchSize);

    const results = await Promise.all(
      batch.map(async (item) => {
        upsertCrawlUrl(
          jobId,
          { url: item.url, depth: item.depth, priority: item.priority, status: "active", updatedAt: Date.now() },
          options.baseDataDir
        );
        const reqStart = Date.now();
        try {
          const res = await fetcher(item.url);
          return { item, res, elapsedMs: Date.now() - reqStart, err: null as string | null };
        } catch (e) {
          return {
            item,
            res: null,
            elapsedMs: Date.now() - reqStart,
            err: e instanceof Error ? e.message : "fetch_failed",
          };
        }
      })
    );

    let slowBatch = false;
    for (const { item, res, elapsedMs, err } of results) {
      if (elapsedMs > 3_500) slowBatch = true;
      if (err || !res) {
        failed += 1;
        upsertCrawlUrl(
          jobId,
          { url: item.url, depth: item.depth, priority: item.priority, status: "failed", reason: err || "fetch_failed", updatedAt: Date.now() },
          options.baseDataDir
        );
        continue;
      }

      if (res.status === 429) {
        rateLimitedHits += 1;
        currentConcurrency = 1;
        restricted += 1;
        upsertCrawlUrl(
          jobId,
          { url: item.url, depth: item.depth, priority: item.priority, status: "failed", reason: "rate_limited_429", updatedAt: Date.now() },
          options.baseDataDir
        );
        if (rateLimitedHits >= 2 || (res.retryAfterSec && res.retryAfterSec > 10)) {
          stopReason = "rate_limited";
        } else if (res.retryAfterSec && res.retryAfterSec > 0) {
          await new Promise((r) => setTimeout(r, Math.min(res.retryAfterSec! * 1000, 3_000)));
        }
        continue;
      }

      // Reject cross-origin or out-of-prefix redirects after fetch
      const resolvedFinalUrl = res.finalUrl || item.url;
      if (!sameCrawlOriginAndPrefix(resolvedFinalUrl, seedOrigin, pathPrefix)) {
        skipped += 1;
        upsertCrawlUrl(
          jobId,
          { url: item.url, depth: item.depth, priority: item.priority, status: "skipped", reason: "redirect_out_of_scope", updatedAt: Date.now() },
          options.baseDataDir
        );
        continue;
      }

      let extracted = htmlToCleanText(res.body);
      let quality = assessWebDocumentQuality({
        url: resolvedFinalUrl,
        statusCode: res.status,
        title: extracted.title,
        text: extracted.text,
        hasStructuredData: extracted.structuredData.length > 0,
        hasTables: extracted.tables.length > 0,
        description: extracted.description,
      });

      // Bounded Blood Browser SPA escalation when a docs page returns an empty JS shell
      if (
        !quality.acceptable &&
        quality.status === "empty_shell" &&
        quality.shouldEscalateEngine &&
        !options.fetcher &&
        bloodFallbacksUsed < MAX_BLOOD_SPA_FALLBACKS_PER_CRAWL &&
        Date.now() - startedAt + 8_000 < timeBudgetMs
      ) {
        bloodFallbacksUsed += 1;
        const bloodRes = await scrapeWithBloodBrowser(resolvedFinalUrl, "markdown", 8_000).catch(() => null);
        if (bloodRes?.content && bloodRes.qualityStatus === "ok") {
          extracted = {
            ...extracted,
            title: bloodRes.title || extracted.title,
            text: bloodRes.content,
            headings: bloodRes.headings ?? extracted.headings,
            tables: bloodRes.tables ?? extracted.tables,
            links: bloodRes.links ?? extracted.links,
          };
          quality = { status: "ok", acceptable: true, shouldEscalateEngine: false };
        }
      }

      if (!quality.acceptable) {
        if (
          quality.status === "login_wall" ||
          quality.status === "captcha" ||
          quality.status === "access_denied"
        ) {
          restricted += 1;
        } else {
          failed += 1;
        }
        upsertCrawlUrl(
          jobId,
          { url: item.url, depth: item.depth, priority: item.priority, status: "failed", reason: quality.status, updatedAt: Date.now() },
          options.baseDataDir
        );
        continue;
      }

      // Content-hash exact dedup, incremental delta check & shingle near-duplicate dedup
      const hash = computeContentHash(extracted.text);
      if (options.deltaOnly && previousHostHashes.get(item.url) === hash) {
        unchangedSkipped += 1;
        upsertCrawlUrl(jobId, { url: item.url, depth: item.depth, priority: item.priority, status: "skipped", contentHash: hash, reason: "delta_unchanged", updatedAt: Date.now() }, options.baseDataDir);
        if (item.depth < maxDepth) {
          for (const link of extracted.links.slice(0, 60)) enqueue(link.href, item.depth + 1, link.text, resolvedFinalUrl);
          for (const feedUrl of extractFeedUrlsFromHtml(res.body, resolvedFinalUrl)) enqueue(feedUrl, item.depth + 1, "pagination", resolvedFinalUrl);
        }
        continue;
      }
      const exactDup = contentHashToPage.get(hash);
      if (exactDup) {
        duplicate += 1;
        exactDup.alternateUrls = [...(exactDup.alternateUrls ?? []), item.url];
        upsertCrawlUrl(
          jobId,
          { url: item.url, depth: item.depth, priority: item.priority, status: "skipped", contentHash: hash, reason: `duplicate_of:${exactDup.url}`, updatedAt: Date.now() },
          options.baseDataDir
        );
        continue;
      }

      const shingles = buildWordShingles(extracted.text);
      const nearDup = pageShingles.find((prev) => jaccardSimilarity(prev.shingles, shingles) >= NEAR_DUP_THRESHOLD);
      if (nearDup) {
        duplicate += 1;
        nearDup.page.alternateUrls = [...(nearDup.page.alternateUrls ?? []), item.url];
        upsertCrawlUrl(
          jobId,
          { url: item.url, depth: item.depth, priority: item.priority, status: "skipped", contentHash: hash, reason: `near_duplicate_of:${nearDup.page.url}`, updatedAt: Date.now() },
          options.baseDataDir
        );
        continue;
      }

      const excerpt = extracted.text.slice(0, MAX_EXCERPT_CHARS);
      const page: CrawledPageItem = {
        url: item.url,
        finalUrl: res.finalUrl || item.url,
        depth: item.depth,
        title: extracted.title || item.url,
        excerpt,
        headings: extracted.headings.slice(0, 12),
        tables: extracted.tables.slice(0, 3),
        contentHash: hash,
        fetchedAt: new Date().toISOString(),
        qualityStatus: "ok",
      };
      pages.push(page);
      contentHashToPage.set(hash, page);
      pageShingles.push({ page, shingles });

      upsertCrawlUrl(
        jobId,
        {
          url: item.url,
          depth: item.depth,
          priority: item.priority,
          status: "done",
          title: page.title,
          contentHash: hash,
          excerpt: excerpt.slice(0, 600),
          updatedAt: Date.now(),
        },
        options.baseDataDir
      );

      // Enqueue newly discovered same-host links & pagination feeds
      if (item.depth < maxDepth) {
        for (const link of extracted.links.slice(0, 60)) {
          enqueue(link.href, item.depth + 1, link.text, page.finalUrl);
        }
        for (const feedUrl of extractFeedUrlsFromHtml(res.body, page.finalUrl)) {
          enqueue(feedUrl, item.depth + 1, "pagination", page.finalUrl);
        }
      }
    }

    if (stopReason === "rate_limited") break;
    if (slowBatch && currentConcurrency > 1) {
      currentConcurrency = 1;
    }
    if (robots?.crawlDelayMs && frontier.length > 0 && Date.now() - startedAt + robots.crawlDelayMs < timeBudgetMs) {
      await new Promise((r) => setTimeout(r, Math.min(robots.crawlDelayMs, 1_500)));
    }
  }

  const completed = stopReason === "completed" && frontier.length === 0;
  upsertCrawlJob(
    {
      jobId,
      seedUrl: canonicalSeed,
      host,
      pathPrefix,
      query,
      maxDepth,
      maxPages,
      status: completed ? "completed" : "paused",
      stopReason,
      createdAt: resumed?.job.createdAt ?? startedAt,
      updatedAt: Date.now(),
    },
    options.baseDataDir
  );

  return {
    ok: pages.length > 0 || unchangedSkipped > 0,
    jobId,
    seedUrl: canonicalSeed,
    host,
    pathPrefix,
    stopReason,
    stats: {
      discovered: seenUrls.size,
      read: pages.length,
      skipped,
      duplicate,
      restricted,
      failed,
      ...(unchangedSkipped > 0 ? { unchangedSkipped } : {}),
      pendingRemaining: frontier.length,
      durationMs: Date.now() - startedAt,
    },
    pages,
    ...(!completed && frontier.length > 0
      ? {
          resumeHint: `Crawl stopped (${stopReason}) with ${frontier.length} pending URLs saved in SQLite. Call crawl_site(resume_job_id="${jobId}") to continue without re-fetching completed pages.`,
        }
      : {}),
  };
}
