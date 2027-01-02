const PRIMARY_DOMAIN_RE =
  /(?:^|\.)(?:github\.com|arxiv\.org|rfc-editor\.org|w3\.org|developer\.mozilla\.org|nodejs\.org|nextjs\.org|tauri\.app|rust-lang\.org|python\.org|openai\.com|anthropic\.com|deepmind\.google|ai\.google\.dev|supabase\.com|vercel\.com|cloudflare\.com)$/i;

const PRIMARY_SUBDOMAIN_OR_PATH_RE =
  /^https?:\/\/(?:docs|developer|developers|spec|specs|standards|papers|research)\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;

const PRIMARY_CCTLD_RE = /\.(?:gov|go|edu|ac)(?:\.[a-z]{2})?$/i;

const ENTITY_WORD = "(?!(?:vs\\.?|versus)\\b)[A-Za-z0-9][A-Za-z0-9._+-]{0,24}";
const COMPARE_ENTITY_RE = new RegExp(
  `(${ENTITY_WORD}(?:\\s+${ENTITY_WORD})?(?:\\s+(?:vs\\.?|versus)\\s+${ENTITY_WORD}(?:\\s+${ENTITY_WORD})?){1,4})`,
  "gi"
);

export function isPrimarySourceUrl(url: string, domain: string): boolean {
  const d = domain.toLowerCase();
  if (PRIMARY_CCTLD_RE.test(d) || PRIMARY_DOMAIN_RE.test(d)) {
    return true;
  }
  return PRIMARY_SUBDOMAIN_OR_PATH_RE.test(url);
}

/**
 * Decomposes a research topic into structured sub-questions (core facts/definition,
 * quantitative/primary evidence, currency/versioning, and counter-evidence/limitations)
 * so deep research explicitly checks completeness and reports remaining gaps.
 */
export function decomposeResearchSubQuestions(topic: string): string[] {
  const clean = topic
    .replace(/(?:^|\s)\/(?:research|search)(?=$|\s)/gi, " ")
    .replace(/\s*--(speed|balanced|quality|academic|discussions|code|news|social|web)\b/gi, "")
    .replace(
      /^(?:tolong\s+|coba\s+|please\s+)?(?:lakukan\s+|buatkan\s+|cari\s+|run\s+)?(?:deep research|riset mendalam|riset lengkap|penelitian mendalam|analisis mendalam|analisa mendalam|tinjauan pustaka(?:\s+mendalam)?|studi komparatif|bandingkan(?:\s+secara\s+mendalam)?)\s*(?:tentang|mengenai|soal|terkait|on|about)?\s*/i,
      ""
    )
    .replace(/\s+/g, " ")
    .trim();

  const firstSentence = clean.split(/(?:\.\s+|\n)/)[0] || clean;
  const compareMatch = [...firstSentence.matchAll(COMPARE_ENTITY_RE)][0]?.[1];
  if (compareMatch) {
    const entities = compareMatch
      .split(/\s+(?:vs\.?|versus)\s+/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)
      .slice(0, 3);
    if (entities.length >= 2) {
      const pair = entities.join(" vs ");
      return [
        `Core architecture & positioning differences (${pair})`,
        `Primary benchmarks, real-world metrics, or official specifications`,
        `Current versions, release dates, and recent breaking changes`,
        `Known limitations, failure cases, and counter-evidence`,
      ];
    }
  }

  const core = clean.slice(0, 64) || topic.trim().slice(0, 64);
  return [
    `Core definition & verified mechanics (${core})`,
    `Primary source evidence, official docs, or quantitative data`,
    `Latest dates, version boundaries, and status`,
    `Limitations, exceptions, and conflicting viewpoints`,
  ];
}

const ID_TOPIC_CUES_RE =
  /\b(?:bandingkan|perbandingan|kelebihan|kekurangan|terbaru|performa|keamanan|cara|bagaimana|mengapa|kenapa|panduan|riset|dokumentasi|arsitektur|masalah|solusi)\b/i;

const ID_TO_EN_TERMS: Array<[RegExp, string]> = [
  [/\bbandingkan\b|\bperbandingan\b/gi, "compare"],
  [/\bkelebihan\s+dan\s+kekurangan\b/gi, "pros cons tradeoffs"],
  [/\bterbaru\b/gi, "latest"],
  [/\bperforma\b/gi, "performance benchmark"],
  [/\bkeamanan\b/gi, "security"],
  [/\bpanduan\b|\bdokumentasi\b/gi, "official documentation guide"],
  [/\barsitektur\b/gi, "architecture"],
  [/\bmasalah\b|\bkesalahan\b/gi, "issues limitations"],
  [/\bsolusi\b|\bcara\s+mengatasi\b/gi, "solution best practices"],
  [/\bdan\b|\byang\b|\buntuk\b|\bdari\b|\bdi\b|\bke\b|\bapa\b|\bbagaimana\b|\bcara\b/gi, " "],
];

/**
 * Expands Indonesian technical queries with a clean English counterpart preserving exact
 * product names, error codes, and version identifiers (Recommendation #26).
 */
export function buildBilingualQueryExpansion(topic: string): string | null {
  const clean = topic
    .replace(/(?:^|\s)\/(?:research|search)(?=$|\s)/gi, " ")
    .replace(/\s*--(speed|balanced|quality|academic|discussions|code|news|social|web)\b/gi, "")
    .trim();
  if (!clean || !ID_TOPIC_CUES_RE.test(clean)) return null;
  let translated = clean;
  for (const [re, rep] of ID_TO_EN_TERMS) {
    translated = translated.replace(re, rep);
  }
  translated = translated.replace(/\s+/g, " ").trim().slice(0, 96);
  if (translated.length < 8 || translated.toLowerCase() === clean.toLowerCase()) return null;
  return translated;
}

const URL_IN_TEXT_RE = /https?:\/\/[^\s<>()[\]"'`]+/gi;

/**
 * Extracts linked primary-source URLs (official docs, GitHub releases, papers, RFCs)
 * from secondary articles/news pages for primary-source chasing (Recommendation #28).
 */
export function extractPrimarySourceLinks(text: string, sourceDomain: string, maxLinks = 2): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const srcDom = sourceDomain.toLowerCase();
  URL_IN_TEXT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = URL_IN_TEXT_RE.exec(text)) !== null && out.length < maxLinks) {
    const raw = m[0].replace(/[.,;:!?]+$/, "");
    try {
      const u = new URL(raw);
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      if (host === srcDom || seen.has(u.toString())) continue;
      if (isPrimarySourceUrl(u.toString(), host)) {
        seen.add(u.toString());
        out.push(u.toString());
      }
    } catch {
      // ignore malformed URL
    }
  }
  return out;
}
