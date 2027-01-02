import "server-only";
import type { WebSearchResult } from "./types";
import { canonicalizeSearchUrl } from "./redirects";

const QUERY_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "what", "how", "why",
  "when", "where", "who", "are", "was", "were", "can", "will", "about", "into",
  "dan", "yang", "untuk", "dari", "dengan", "adalah", "cara", "apa", "itu", "ini",
  // High-frequency generic web/tech words that cause unrelated Wikipedia/blog false positives
  "app", "apps", "server", "code", "best", "practice", "practices", "guide",
  "tutorial", "new", "latest", "2024", "2025", "2026", "use", "using", "system",
  "web", "file", "files", "data", "tool", "tools", "vs", "comparison",
]);

function extractMeaningfulTokens(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((tok) => tok.length >= 2 && !QUERY_STOP_WORDS.has(tok));
}

function isSingleResultRelevant(
  r: WebSearchResult,
  tokens: string[],
  phrase: string,
  quotedPhrases: string[][]
): boolean {
  const titleUrl = `${r.title} ${r.url}`.toLowerCase();
  const haystack = `${r.title} ${r.url} ${r.snippet}`.toLowerCase();

  if (quotedPhrases.length > 0) {
    return quotedPhrases.some((qToks) => qToks.every((tok) => haystack.includes(tok)));
  }

  const matchedTokens = tokens.filter((tok) => haystack.includes(tok));
  if (tokens.length === 1) {
    return matchedTokens.length === 1;
  }

  const titleMatchedTokens = tokens.filter((tok) => titleUrl.includes(tok));
  const strongSingleInTitle = titleMatchedTokens.some((t) => t.length >= 5);
  return matchedTokens.length >= 2 || (Boolean(phrase) && haystack.includes(phrase)) || strongSingleInTitle;
}

/**
 * Verifies that returned results actually relate to the query tokens, preventing
 * bot-poisoned decoy results (e.g., Bing honeypot feeds) from leaking to the LLM.
 */
export function isResultSetRelevant(query: string, results: WebSearchResult[]): boolean {
  if (results.length === 0) return false;
  const tokens = Array.from(new Set(extractMeaningfulTokens(query)));
  if (tokens.length === 0) return true;

  const quotedPhrases = [...query.matchAll(/["“”]([^"“”]{2,60})["“”]/g)]
    .map((m) => extractMeaningfulTokens(m[1] || ""))
    .filter((toks) => toks.length >= 2);

  const phrase = tokens.join(" ");
  let relevantCount = 0;

  for (const r of results) {
    if (isSingleResultRelevant(r, tokens, phrase, quotedPhrases)) {
      relevantCount++;
    }
  }

  return relevantCount >= Math.max(1, Math.ceil(results.length * 0.35));
}

/**
 * Vane/SearXNG-style Reciprocal Rank Fusion (RRF):
 * merges multi-engine search lists, boosts URLs confirmed by 2+ independent engines,
 * and deduplicates canonical URLs cleanly.
 */
export function fuseVaneSearchResults(
  batches: WebSearchResult[][],
  limit: number
): WebSearchResult[] {
  const byCanon = new Map<
    string,
    { item: WebSearchResult; rrfScore: number; engineCount: number }
  >();
  const RRF_K = 40;

  for (const batch of batches) {
    if (!Array.isArray(batch) || batch.length === 0) continue;
    const seenInBatch = new Set<string>();
    for (let rank = 0; rank < batch.length; rank++) {
      const item = batch[rank];
      if (!item?.url || !item.title) continue;
      const canon = canonicalizeSearchUrl(item.url);
      if (seenInBatch.has(canon)) continue;
      seenInBatch.add(canon);

      const rankContribution = 1 / (RRF_K + rank + 1);
      const existing = byCanon.get(canon);
      if (existing) {
        existing.rrfScore += rankContribution + 0.012;
        existing.engineCount += 1;
        if ((item.snippet?.length || 0) > (existing.item.snippet?.length || 0)) {
          existing.item = { ...existing.item, snippet: item.snippet };
        }
      } else {
        byCanon.set(canon, { item, rrfScore: rankContribution, engineCount: 1 });
      }
    }
  }

  return Array.from(byCanon.values())
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(0, limit)
    .map((entry) => entry.item);
}

const EXACT_CODE_OR_VERSION_RE = /\b(?:[A-Z]{2,}[_-]\d{2,}|E[A-Z]{3,}|TS\d{4}|HTTP\s*\d{3}|v?\d+\.\d+(?:\.\d+)?)\b/g;

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\s*[-|–—]\s*[^-|–—]{2,35}$/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Hybrid reranker (Recommendation #29):
 * Combines exact keyword/error-code/version matching with token-coverage relevance
 * and deduplicates syndicated copycat articles with identical headlines.
 */
export function rerankHybridSearchResults(
  query: string,
  results: WebSearchResult[],
  limit = results.length
): WebSearchResult[] {
  if (results.length <= 1) return results.slice(0, limit);
  const tokens = Array.from(new Set(extractMeaningfulTokens(query)));
  const exactCodes = Array.from(new Set((query.match(EXACT_CODE_OR_VERSION_RE) ?? []).map((c) => c.toLowerCase())));
  const seenTitleKeys = new Set<string>();

  const scored: Array<{ item: WebSearchResult; score: number; origIdx: number }> = [];
  for (let i = 0; i < results.length; i++) {
    const item = results[i];
    const titleKey = normalizeTitleKey(item.title || "");
    if (titleKey.length >= 18 && seenTitleKeys.has(titleKey)) {
      continue; // Deduplicate syndicated copycat headline
    }
    if (titleKey.length >= 18) seenTitleKeys.add(titleKey);

    const hay = `${item.title} ${item.url} ${item.snippet}`.toLowerCase();
    const titleLow = (item.title || "").toLowerCase();
    let score = Math.max(0, 12 - i * 0.45);

    // Exact code / error / version boost
    for (const code of exactCodes) {
      if (hay.includes(code)) score += 6.5;
    }
    // Conceptual token coverage
    let matched = 0;
    for (const tok of tokens) {
      if (titleLow.includes(tok)) {
        score += 2.6;
        matched += 1;
      } else if (hay.includes(tok)) {
        score += 1.2;
        matched += 1;
      }
    }
    if (tokens.length > 0) {
      score += (matched / tokens.length) * 4;
    }
    // Boost official docs / primary engineering domains
    if (/(?:docs\.|developer\.|github\.com|arxiv\.org|rfc-editor\.org|mdn|\.gov\b|\.edu\b)/i.test(item.url)) {
      score += 2.5;
    }
    scored.push({ item, score, origIdx: i });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.origIdx - b.origIdx)
    .slice(0, limit)
    .map((s) => s.item);
}
