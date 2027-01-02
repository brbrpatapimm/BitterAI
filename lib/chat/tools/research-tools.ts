import { isOneOf, readOptionalNumber } from "@/lib/chat/tools/arguments";
import { crawlSite, reverseImageSearch, runWebSearch, scrapeWebUrl, type VaneSearchSource } from "@/lib/web-tools";
import { runDeepResearch } from "@/lib/deep-research";
import { type VaneFocusSource, type VaneOptimizationMode } from "@/lib/vane-search";
import { resolveLocalPath } from "@/lib/local-fs";
import type { ResearchSourcesItem } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleDeepResearch(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    toolsUsed,
    args,
    chatMessages,
    call,
    message,
    send,
    canUseLocalFs,
    collectedToolItems,
    toolTurn,
   } = context;
  const manualScrapeCount = toolsUsed.filter((t) => t === "scrape_url").length;
  if (manualScrapeCount >= 6 && !args.force) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: true,
        skippedRedundant: true,
        message: `You already scraped and verified ${manualScrapeCount} web pages directly in this turn. Synthesize your verified findings now without duplicating deep_research.`,
      }),
    });
    return "continue";
  }
  const topic = String(args.topic ?? message).trim();
  const angles = Array.isArray(args.angles)
    ? args.angles.map((a) => String(a ?? "").trim()).filter(Boolean)
    : undefined;
  const rawMode = String(args.mode ?? "").toLowerCase();
  const vaneMode: VaneOptimizationMode | undefined =
    isOneOf(rawMode, ["speed", "balanced", "quality"])
      ? rawMode
      : undefined;
  const validFocus = new Set(["web", "social", "academic", "discussions", "code", "news"]);
  const focusSources = Array.isArray(args.sources)
    ? (args.sources
        .map((s) => String(s ?? "").toLowerCase().trim())
        .filter((s) => validFocus.has(s)) as VaneFocusSource[])
    : undefined;
  const maxSources =
    readOptionalNumber(args.max_sources);
  const depth: 1 | 2 | undefined =
    args.depth === 1 ? 1 : args.depth === 2 ? 2 : undefined;
  const includeLocalDocs = Boolean(args.include_local);
  send("tool_call", {
    name: "deep_research",
    path: topic.slice(0, 64),
  });
  const dr = await runDeepResearch(topic, {
    mode: vaneMode,
    focusSources: focusSources && focusSources.length > 0 ? focusSources : undefined,
    angles,
    maxSources,
    depth,
    localCwd: canUseLocalFs ? toolTurn.currentLocalCwd : undefined,
    includeLocalDocs,
  });
  toolsUsed.push("deep_research");
  if (dr.ok && dr.sources.length > 0) {
    toolTurn.hadDeepResearch = true;
    const researchItem: ResearchSourcesItem = {
      id: `research_${call.id}`,
      kind: "research_sources",
      topic: dr.topic,
      queriesRun: dr.queriesRun,
      sources: dr.sources,
      durationMs: dr.durationMs,
      depth: dr.depth,
      localDocsCount: dr.localDocsCount,
      mode: dr.mode,
      focusSources: dr.focusSources,
      followUpQuestions: dr.followUpQuestions,
      ...(dr.coverage ? { coverage: dr.coverage } : {}),
    };
    collectedToolItems.push(researchItem);
    send("research_sources", researchItem);
  }
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(
      dr.ok
        ? {
            ok: true,
            mode: dr.mode,
            focusSources: dr.focusSources,
            sourceCount: dr.sources.length,
            queriesRun: dr.queriesRun,
            ...(dr.coverage ? { coverage: dr.coverage } : {}),
            instruction:
              "Synthesize a thorough Bitter Vane Deep Research report citing these sources inline with clickable single-bracket markdown links like `[domain](url)` (never `[[1]](url)` and never bare unopened domain lists). Ground key claims in [FULL PAGE READ] / [PRIMARY SOURCE] evidence and note any remaining coverage gaps.",
            evidence: dr.evidenceBlock,
          }
        : { ok: false, error: dr.error || "Deep research returned no sources." }
    ),
  });
}

export async function handleWebSearch(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { args, preExecutedWebSearch, call, send, chatMessages } = context;
  const query = String(args.query ?? "").trim();
  const maxResults =
    typeof args.max_results === "number" ? args.max_results : 8;
  const rawSource = String(args.source ?? "all").toLowerCase().trim();
  const vaneSource: VaneSearchSource =
    isOneOf(rawSource, ["web", "social", "academic", "discussions", "code", "news"])
      ? rawSource
      : "all";
  const searchRes =
    preExecutedWebSearch.get(call.id) ??
    (await runWebSearch(query, maxResults, vaneSource));
  send("tool_call", {
    name: "web_search",
    path: vaneSource !== "all" ? `[${vaneSource}] ${query}` : query,
    count: searchRes.results.length,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(searchRes),
  });
}

export async function handleScrapeUrl(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { args, preExecutedScrapeUrl, call, send, chatMessages } = context;
  const targetUrl = String(args.url ?? "").trim();
  const rawMode = String(args.mode ?? "markdown");
  const mode: "markdown" | "links" | "raw" | "structured" =
    isOneOf(rawMode, ["links", "raw", "structured"])
      ? rawMode
      : "markdown";
  const scrapeRes =
    preExecutedScrapeUrl.get(call.id) ??
    (await scrapeWebUrl(targetUrl, mode));
  send("tool_call", {
    name: "scrape_url",
    path: scrapeRes.url || targetUrl,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(scrapeRes),
  });
}

export async function handleCrawlSite(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { args, call, send, chatMessages, toolsUsed } = context;
  const seedUrl = typeof args.url === "string" ? args.url.trim() : undefined;
  const resumeJobId = typeof args.resume_job_id === "string" ? args.resume_job_id.trim() : undefined;
  const pathPrefix = typeof args.path_prefix === "string" ? args.path_prefix.trim() : undefined;
  const query = typeof args.query === "string" ? args.query.trim() : undefined;
  const maxDepth = readOptionalNumber(args.max_depth);
  const maxPages = readOptionalNumber(args.max_pages);
  const deltaOnly = args.delta_only === true;

  send("tool_call", {
    name: "crawl_site",
    path: seedUrl || resumeJobId || "site crawl",
  });
  send("status", { status: "Crawling documentation & pages..." });

  const crawlRes = await crawlSite({
    seedUrl,
    resumeJobId,
    pathPrefix,
    query,
    maxDepth,
    maxPages,
    ...(deltaOnly ? { deltaOnly: true } : {}),
  });
  toolsUsed.push("crawl_site");
  send("tool_call", {
    name: "crawl_site",
    path: crawlRes.host ? `${crawlRes.host}${crawlRes.pathPrefix || ""}` : seedUrl || "crawl",
    count: crawlRes.stats.read,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(crawlRes),
  });
}

export async function handleReverseImageSearch(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    attachments,
    toolsUsed,
    send,
    chatMessages,
    call,
    toolTurn,
   } = context;
  const imageUrl = String(args.image_url ?? "").trim();
  const rawLocalPath = String(args.local_path ?? "").trim();
  const maxResults =
    typeof args.max_results === "number" ? args.max_results : 10;
  let resolvedLocalPath: string | undefined;
  if (rawLocalPath && canUseLocalFs) {
    try {
      resolvedLocalPath = resolveLocalPath(rawLocalPath, toolTurn.currentLocalCwd);
    } catch {
      resolvedLocalPath = undefined;
    }
  }
  const attachedImage =
    !imageUrl && !resolvedLocalPath
      ? attachments.find((a) => a.kind === "image" && typeof a.dataUrl === "string")
      : undefined;
  const imgSearchRes = await reverseImageSearch({
    imageUrl: imageUrl || undefined,
    localImagePath: resolvedLocalPath,
    imageDataUrl: attachedImage?.dataUrl,
    maxResults,
  });
  toolsUsed.push("reverse_image_search");
  send("tool_call", {
    name: "reverse_image_search",
    path: imageUrl || rawLocalPath || attachedImage?.name || "attached image",
    count: imgSearchRes.matches.length,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(imgSearchRes),
  });
}
