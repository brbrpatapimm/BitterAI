import crypto from "node:crypto";

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "yclid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "source",
  "spm",
  "igshid",
  "_ga",
  "_gl",
  "_hsenc",
  "_hsmi",
  "mkt_tok",
]);

const SKIP_BINARY_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|svg|ico|bmp|tiff|mp4|webm|mov|mp3|wav|ogg|woff2?|ttf|eot|otf|zip|tar|gz|7z|rar|exe|dmg|msi|apk|css|map)(?:$|\?)/i;

const TRAP_PATH_RE =
  /(?:\/(?:calendar|archive|events)\/\d{4}\/\d{2}\/\d{2}\b|\/print(?:\/|$)|[?&](?:print|replytocom|share|sort_by)=)/i;

/**
 * Normalizes a URL for crawl deduplication:
 * - Drops known tracking parameters (`utm_*`, `fbclid`, `gclid`, etc.)
 * - Preserves meaningful navigation/version/locale/pagination params (`page`, `v`, `lang`, etc.)
 * - Removes URL fragments and normalizes trailing slashes.
 */
export function canonicalizeCrawlUrl(rawUrl: string, baseUrl?: string): string | null {
  try {
    const u = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    u.hostname = u.hostname.toLowerCase();

    const keptParams: Array<[string, string]> = [];
    for (const [k, v] of u.searchParams.entries()) {
      const kl = k.toLowerCase();
      if (kl.startsWith("utm_") || TRACKING_PARAMS.has(kl)) continue;
      keptParams.push([k, v]);
    }
    keptParams.sort(([a], [b]) => a.localeCompare(b));
    u.search = "";
    for (const [k, v] of keptParams) {
      u.searchParams.append(k, v);
    }

    if (u.pathname.length > 1 && u.pathname.endsWith("/")) {
      u.pathname = u.pathname.replace(/\/+$/, "");
    }
    return u.toString();
  } catch {
    return null;
  }
}

export function isSkippableCrawlUrl(url: string): { skip: boolean; reason?: string } {
  try {
    const u = new URL(url);
    if (SKIP_BINARY_EXT_RE.test(u.pathname)) {
      return { skip: true, reason: "binary_asset" };
    }
    if (TRAP_PATH_RE.test(u.pathname + u.search)) {
      return { skip: true, reason: "calendar_or_print_trap" };
    }
    if (Array.from(u.searchParams.keys()).length > 4) {
      return { skip: true, reason: "combinatorial_query_params" };
    }
    return { skip: false };
  } catch {
    return { skip: true, reason: "invalid_url" };
  }
}

export interface RobotsRules {
  disallow: string[];
  allow: string[];
  crawlDelayMs: number;
  sitemaps: string[];
}

export function parseRobotsTxt(raw: string): RobotsRules {
  const disallow: string[] = [];
  const allow: string[] = [];
  const sitemaps: string[] = [];
  let crawlDelayMs = 0;
  let activeAgentMatch = false;
  let inAgentHeaderGroup = false;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) {
      inAgentHeaderGroup = false;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();

    if (key === "sitemap" && /^https?:\/\//i.test(val)) {
      sitemaps.push(val);
      continue;
    }
    if (key === "user-agent") {
      const ua = val.toLowerCase();
      const matched = ua === "*" || ua.includes("bitter");
      activeAgentMatch = inAgentHeaderGroup ? activeAgentMatch || matched : matched;
      inAgentHeaderGroup = true;
      continue;
    }
    inAgentHeaderGroup = false;
    if (!activeAgentMatch) continue;
    if (key === "disallow" && val) disallow.push(val);
    else if (key === "allow" && val) allow.push(val);
    else if (key === "crawl-delay") {
      const sec = Number.parseFloat(val);
      if (Number.isFinite(sec) && sec > 0) {
        crawlDelayMs = Math.min(Math.round(sec * 1000), 5_000);
      }
    }
  }
  return { disallow, allow, crawlDelayMs, sitemaps };
}

export function isAllowedByRobots(pathname: string, rules: RobotsRules | null): boolean {
  if (!rules || rules.disallow.length === 0) return true;
  let longestDisallow = -1;
  for (const d of rules.disallow) {
    if (pathname.startsWith(d) && d.length > longestDisallow) {
      longestDisallow = d.length;
    }
  }
  if (longestDisallow < 0) return true;
  let longestAllow = -1;
  for (const a of rules.allow) {
    if (pathname.startsWith(a) && a.length > longestAllow) {
      longestAllow = a.length;
    }
  }
  return longestAllow >= longestDisallow;
}

export function extractSitemapUrlsFromXml(xml: string, maxUrls = 60): string[] {
  const out: string[] = [];
  const locRe = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = locRe.exec(xml)) !== null && out.length < maxUrls) {
    const raw = m[1]
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .trim();
    if (/^https?:\/\//i.test(raw)) out.push(raw);
  }
  return out;
}

export function extractFeedUrlsFromHtml(html: string, baseUrl: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const linkTagRe = /<link\b([^>]+)>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkTagRe.exec(html)) !== null && out.length < 10) {
    const attrs = m[1] || "";
    const relMatch = /\brel\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!relMatch) continue;
    const relTokens = relMatch[1].toLowerCase().split(/\s+/);
    if (!relTokens.includes("next") && !relTokens.includes("prev")) continue;
    const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!hrefMatch) continue;
    const norm = canonicalizeCrawlUrl(hrefMatch[1], baseUrl);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

export function computeContentHash(text: string): string {
  const normalized = text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 24);
}

export function buildWordShingles(text: string, size = 3): Set<string> {
  const k = Math.max(1, Math.floor(size));
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .slice(0, 260);
  const shingles = new Set<string>();
  if (words.length < k) {
    if (words.length > 0) shingles.add(words.join(" "));
    return shingles;
  }
  for (let i = 0; i <= words.length - k; i += 1) {
    shingles.add(words.slice(i, i + k).join(" "));
  }
  return shingles;
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of small) {
    if (large.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

export function scoreCrawlCandidate(input: {
  url: string;
  anchorText?: string;
  depth: number;
  queryTerms: string[];
  pathPrefix?: string;
}): number {
  let score = 10 - input.depth * 2.5;
  const hay = `${input.url} ${input.anchorText || ""}`.toLowerCase();

  for (const term of input.queryTerms) {
    if (term.length >= 2 && hay.includes(term)) {
      score += 4;
    }
  }
  if (/(?:\/docs\/|\/guide|\/reference|\/api\/|\/manual|\/tutorial)/i.test(input.url)) {
    score += 2.5;
  }
  if (input.pathPrefix && input.url.toLowerCase().includes(input.pathPrefix.toLowerCase())) {
    score += 2;
  }
  if (/(?:\/changelog|\/tags\/|\/author\/|\/page\/\d{2,})/i.test(input.url)) {
    score -= 2;
  }
  return score;
}
