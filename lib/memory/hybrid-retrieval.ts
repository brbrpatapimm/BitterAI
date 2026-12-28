import type { EpisodicMemoryRecord } from "@/lib/memory/db";

export type RetrievalArm = "r0" | "r1";

export interface EmbeddingProvider {
  readonly modelId: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

const EXACT_IDENTIFIER_RE =
  /(?:--[a-z0-9-]+|\bv\d+\.\d+(?:\.\d+)?\b|[a-z0-9_.-]+[\\/][a-z0-9_./-]+|[a-z0-9_]+_[a-z0-9_]+|[a-z]+[A-Z][a-zA-Z0-9]+|[A-Z]{2,}_[A-Z0-9_]+|[a-z0-9-]+\.(?:ts|tsx|js|jsx|mjs|py|rs|go|java|json|toml|sql|css|html|md))/g;

const NATURAL_CONCEPT_GROUPS: ReadonlyArray<{
  id: string;
  terms: ReadonlyArray<string>;
}> = [
  {
    id: "ui_minimalist",
    terms: ["minimalist", "minimalis", "clean", "bersih", "sederhana", "simple", "restrained", "elegan", "elegant", "dashboard", "tampilan", "layout", "design", "desain"],
  },
  {
    id: "zero_dependency",
    terms: ["dependency", "dependensi", "dependencies", "package", "paket", "builtin", "built-in", "stdlib", "native", "bawaan", "library", "pustaka", "install", "tambah"],
  },
  {
    id: "response_format",
    terms: ["concise", "ringkas", "singkat", "brief", "short", "prose", "paragraf", "bullet", "bullets", "poin", "table", "tabel", "format", "gaya", "style"],
  },
  {
    id: "error_handling",
    terms: ["error", "errors", "timeout", "retry", "crash", "gagal", "fail", "failure", "fallback", "exception", "recovery", "pulih", "hang", "macet"],
  },
  {
    id: "security_secrets",
    terms: ["secret", "secrets", "token", "tokens", "credential", "credentials", "password", "rahasia", "kunci", "redact", "mask", "sensor", "leak", "bocor"],
  },
  {
    id: "performance_cache",
    terms: ["performance", "performa", "latency", "latensi", "slow", "lambat", "fast", "cepat", "cache", "caching", "optimize", "optimasi", "speed", "kecepatan"],
  },
  {
    id: "verification_checks",
    terms: ["verify", "verification", "verifikasi", "check", "cek", "lint", "typecheck", "build", "compile", "test", "testing", "tes", "uji"],
  },
  {
    id: "database_migration",
    terms: ["database", "basis", "sqlite", "postgres", "migration", "migrasi", "schema", "skema", "backup", "cadangan", "rollback", "index", "indeks"],
  },
  {
    id: "language_locale",
    terms: ["indonesian", "indonesia", "english", "inggris", "bahasa", "language", "locale", "reply", "jawab", "translate", "terjemah"],
  },
  {
    id: "git_workflow",
    terms: ["commit", "push", "branch", "cabang", "merge", "rebase", "squash", "release", "rilis", "tag", "repository", "repo"],
  },
];

// Core concept triggers excluding overly generic nouns so unrelated queries still abstain cleanly
const CONCEPT_EXPANSION_STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "use", "using", "only", "jangan",
  "tidak", "pakai", "pake", "dan", "untuk", "yang", "pada", "di", "ke", "apa", "gimana",
  "bagaimana", "tolong", "coba", "buat", "bikin", "saya", "aku", "kamu", "kita", "saja",
  "aja", "dulu", "ya", "tapi", "bukan", "tanpa", "ada", "atau", "in", "on", "of", "to",
  "is", "are", "be", "it", "no", "not", "do", "does", "add", "get", "set", "run",
]);

export function isHybridRetrievalEnabled(): boolean {
  return process.env.BITTER_HYBRID_RETRIEVAL !== "0";
}

export function extractQueryIdentifiersAndTerms(rawQuery: string): {
  identifiers: string[];
  naturalTerms: string[];
} {
  const identifiers = new Set<string>();
  const withoutIds = (rawQuery || "").replace(EXACT_IDENTIFIER_RE, (m) => {
    identifiers.add(m.toLowerCase());
    return " ";
  });

  const naturalTerms = Array.from(
    new Set(
      withoutIds
        .toLowerCase()
        .replace(/[^a-z0-9\s-]+/g, " ")
        .split(/\s+/)
        .map((t) => t.replace(/^-+|-+$/g, ""))
        .filter((t) => t.length >= 2 && !CONCEPT_EXPANSION_STOP.has(t))
    )
  );

  return {
    identifiers: Array.from(identifiers),
    naturalTerms,
  };
}

/**
 * Expands natural-language bilingual terms into a secondary concept FTS5 query.
 * Never expands exact identifiers, file paths, versions, or CLI flags.
 */
export function buildHybridConceptFtsQuery(rawQuery: string): {
  ftsQuery: string;
  matchedGroups: string[];
} {
  const { naturalTerms } = extractQueryIdentifiersAndTerms(rawQuery);
  if (naturalTerms.length === 0) return { ftsQuery: "", matchedGroups: [] };

  const expanded = new Set<string>();
  const matchedGroups: string[] = [];
  for (const group of NATURAL_CONCEPT_GROUPS) {
    const hits = naturalTerms.filter((tok) =>
      group.terms.some((term) => term === tok || (tok.length >= 4 && term.startsWith(tok.slice(0, 4))))
    );
    if (hits.length === 0) continue;
    matchedGroups.push(group.id);
    for (const term of group.terms) {
      if (!CONCEPT_EXPANSION_STOP.has(term) && /^[a-z0-9-]+$/i.test(term)) {
        expanded.add(term.replace(/-/g, " "));
      }
    }
  }
  if (expanded.size === 0) return { ftsQuery: "", matchedGroups: [] };

  const ftsQuery = Array.from(expanded)
    .slice(0, 18)
    .map((t) => `"${t.replace(/"/g, "")}"*`)
    .join(" OR ");
  return { ftsQuery, matchedGroups };
}

/**
 * Deterministic Reciprocal Rank Fusion: score(id) = sum(1 / (k + rank)), rank starting at 1.
 * Protects exact lexical/identifier matches by supplying an optional weight per list.
 */
export function reciprocalRankFuse(
  rankedLists: Array<{ items: EpisodicMemoryRecord[]; weight?: number }>,
  k = 60
): Array<{ item: EpisodicMemoryRecord; rrfScore: number }> {
  const scores = new Map<number, { item: EpisodicMemoryRecord; rrfScore: number }>();
  for (const list of rankedLists) {
    const w = list.weight ?? 1;
    for (let i = 0; i < list.items.length; i++) {
      const rec = list.items[i];
      const contrib = w / (k + i + 1);
      const existing = scores.get(rec.id);
      if (existing) {
        existing.rrfScore += contrib;
        if ((rec.score ?? 0) > (existing.item.score ?? 0)) {
          existing.item = rec;
        }
      } else {
        scores.set(rec.id, { item: rec, rrfScore: contrib });
      }
    }
  }
  return Array.from(scores.values()).sort((a, b) => {
    if (Math.abs(b.rrfScore - a.rrfScore) > 1e-12) return b.rrfScore - a.rrfScore;
    if (b.item.confidence !== a.item.confidence) return b.item.confidence - a.item.confidence;
    if (b.item.lastUsedAt !== a.item.lastUsedAt) return b.item.lastUsedAt - a.item.lastUsedAt;
    return a.item.id - b.item.id;
  });
}

const NEGATION_WORD_RE = /\b(?:not|never|don't|do\s+not|no|without|jangan|bukan|tanpa|dilarang)\b/i;

/**
 * Clips prompt-bound memory snippets without cutting off a short trailing negation
 * clause inside the budget ceiling.
 */
export function clipPreservingNegation(text: string, maxChars = 240): string {
  const clean = (text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  const head = clean.slice(0, maxChars);
  if (NEGATION_WORD_RE.test(head)) {
    const lastSpace = head.lastIndexOf(" ");
    return lastSpace > maxChars * 0.6 ? head.slice(0, lastSpace) : head;
  }
  // If a negation appears right after the cut window, pull in a compact prefix+tail
  const rest = clean.slice(maxChars, maxChars + 120);
  const negMatch = NEGATION_WORD_RE.exec(rest);
  if (negMatch) {
    const negStart = Math.max(0, maxChars + negMatch.index - 8);
    const negTail = clean.slice(negStart, negStart + 72).trim();
    const prefixBudget = Math.max(60, maxChars - negTail.length - 5);
    return `${clean.slice(0, prefixBudget).trimEnd()} ... ${negTail}`.slice(0, maxChars);
  }
  const lastSpace = head.lastIndexOf(" ");
  return lastSpace > maxChars * 0.6 ? head.slice(0, lastSpace) : head;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}
