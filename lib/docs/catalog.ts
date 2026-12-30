export type DocCategory =
  | "Getting started"
  | "Architecture"
  | "Contributing";

export type DocIconName =
  | "book-open"
  | "layers"
  | "wrench"
  | "lock"
  | "terminal-square"
  | "cpu"
  | "sparkles"
  | "git-branch"
  | "shield-check";

export interface DocEntry {
  slug: string;
  title: string;
  description: string;
  category: DocCategory;
  sourcePath: string;
  githubPath: string;
  icon: DocIconName;
  tags: string[];
}

export interface DocHeading {
  id: string;
  text: string;
  level: 2 | 3;
}

export interface DocSearchRecord {
  slug: string;
  title: string;
  description: string;
  category: DocCategory;
  sourcePath: string;
  icon: DocIconName;
  readMinutes: number;
  headings: Array<{ id: string; text: string }>;
  excerpt: string;
}

export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") ||
  "https://bitter-ai.vercel.app";

export const REPO_OWNER_NAME = "brbrpatapimm/BitterAI";
export const GITHUB_URL = `https://github.com/${REPO_OWNER_NAME}`;
export const RELEASES_URL = `${GITHUB_URL}/releases/latest`;
export const ISSUES_URL = `${GITHUB_URL}/issues`;
export const BLOB_MAIN_URL = `${GITHUB_URL}/blob/main`;
export const RAW_MAIN_URL = `https://raw.githubusercontent.com/${REPO_OWNER_NAME}/main`;
export const APP_VERSION = "v0.16.0-beta.38";

export const DOC_CATEGORIES: readonly DocCategory[] = [
  "Getting started",
  "Architecture",
  "Contributing",
];

/**
 * Curated, allowlisted English open-source documentation catalog.
 * Only files listed here are read at build/render time (prevents path traversal).
 */
export const DOCS_CATALOG: readonly DocEntry[] = [
  {
    slug: "overview",
    title: "Overview & Quick Start",
    description:
      "Windows installer setup, clean source clone instructions, core capabilities, and release limitations.",
    category: "Getting started",
    sourcePath: "README.md",
    githubPath: "README.md",
    icon: "book-open",
    tags: ["install", "setup", "windows", "node", "quick start", "cli"],
  },
  {
    slug: "troubleshooting",
    title: "Troubleshooting",
    description:
      "Common fixes for .env.local, ports 3000/3001, node:sqlite, Playwright, and Rust desktop checks.",
    category: "Getting started",
    sourcePath: "docs/TROUBLESHOOTING.md",
    githubPath: "docs/TROUBLESHOOTING.md",
    icon: "terminal-square",
    tags: ["env", "sqlite", "ports", "gateway", "rust", "playwright", "error"],
  },
  {
    slug: "architecture",
    title: "Architecture",
    description:
      "Modular monolith boundaries across HTTP routes, workflow engine, SQLite stores, and Tauri v2.",
    category: "Architecture",
    sourcePath: "docs/ARCHITECTURE.md",
    githubPath: "docs/ARCHITECTURE.md",
    icon: "layers",
    tags: ["workflow", "tauri", "rust", "dag", "model selector", "settings"],
  },
  {
    slug: "benchmarks",
    title: "Benchmarks",
    description:
      "v0.15.0 deterministic fixture parity, code graph timings, and native desktop smoke captures.",
    category: "Architecture",
    sourcePath: "docs/benchmarks/v0.15.0-comparison.md",
    githubPath: "docs/benchmarks/v0.15.0-comparison.md",
    icon: "cpu",
    tags: ["performance", "timings", "fixtures", "smoke", "baseline", "metrics"],
  },
  {
    slug: "privacy",
    title: "Privacy & Data Flow",
    description:
      "Local checkpoints, optional Supabase sync, secret redaction, and explicit opt-in boundaries.",
    category: "Architecture",
    sourcePath: "docs/PRIVACY-DATA-FLOW.md",
    githubPath: "docs/PRIVACY-DATA-FLOW.md",
    icon: "lock",
    tags: ["security", "vault", "aes", "redaction", "supabase", "local-only"],
  },
  {
    slug: "harness",
    title: "Harness Guide",
    description:
      "Engineering invariants, static hygiene guards, 3-zone prompt layout, and tool routing rules.",
    category: "Contributing",
    sourcePath: "docs/CONTRIBUTING_HARNESS.md",
    githubPath: "docs/CONTRIBUTING_HARNESS.md",
    icon: "wrench",
    tags: ["invariants", "guards", "prompt", "mcp", "taint", "verify-core"],
  },
  {
    slug: "contributing",
    title: "Contributing",
    description:
      "Prerequisites, clean clone workflow, common verification commands, and pull request checklist.",
    category: "Contributing",
    sourcePath: "CONTRIBUTING.md",
    githubPath: "CONTRIBUTING.md",
    icon: "git-branch",
    tags: ["pr", "git", "ci", "tests", "eslint", "vitest"],
  },
  {
    slug: "changelog",
    title: "Changelog",
    description:
      "Release history including v0.16.0-beta.38 continuous /goal execution and OAuth 2.0 vault.",
    category: "Contributing",
    sourcePath: "CHANGELOG.md",
    githubPath: "CHANGELOG.md",
    icon: "sparkles",
    tags: ["releases", "history", "oauth", "goal", "updates", "fixes"],
  },
  {
    slug: "security",
    title: "Security Policy",
    description:
      "Supported versions, vulnerability reporting guidelines, and built-in defensive practices.",
    category: "Contributing",
    sourcePath: "SECURITY.md",
    githubPath: "SECURITY.md",
    icon: "shield-check",
    tags: ["vulnerability", "reporting", "redaction", "ci", "permissions"],
  },
];

export const DOC_PATH_TO_SLUG: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(
    DOCS_CATALOG.map((entry) => [entry.sourcePath.toLowerCase(), entry.slug])
  )
);

export function getDocEntry(slug: string): DocEntry | undefined {
  return DOCS_CATALOG.find((entry) => entry.slug === slug);
}

export function getAdjacentDocs(slug: string): {
  prev: DocEntry | null;
  next: DocEntry | null;
} {
  const index = DOCS_CATALOG.findIndex((entry) => entry.slug === slug);
  if (index === -1) return { prev: null, next: null };
  return {
    prev: index > 0 ? DOCS_CATALOG[index - 1] : null,
    next: index < DOCS_CATALOG.length - 1 ? DOCS_CATALOG[index + 1] : null,
  };
}