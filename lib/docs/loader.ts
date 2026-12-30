import "server-only";

import fs from "node:fs/promises";
import path from "node:path";
import { cache } from "react";
import {
  BLOB_MAIN_URL,
  DOCS_CATALOG,
  DOC_PATH_TO_SLUG,
  getDocEntry,
  type DocEntry,
  type DocHeading,
  type DocSearchRecord,
} from "./catalog";

export interface LoadedDoc {
  entry: DocEntry;
  content: string;
  headings: DocHeading[];
  readMinutes: number;
  wordCount: number;
  rawUrl: string;
  githubUrl: string;
}

export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function slugifyHeading(rawText: string): string {
  const cleaned = stripInlineMarkdown(rawText)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  return cleaned || "section";
}

export function createSlugger(): (rawText: string) => string {
  const seen = new Map<string, number>();
  return (rawText: string) => {
    const base = slugifyHeading(rawText);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
}

function resolveDocHref(href: string, entry: DocEntry): string {
  const trimmed = href.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    /^(https?:|mailto:|tel:)/i.test(trimmed)
  ) {
    return trimmed;
  }

  const hashIndex = trimmed.indexOf("#");
  const rawPath = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const hash = hashIndex >= 0 ? trimmed.slice(hashIndex) : "";
  if (!rawPath) return hash;

  const baseDir = path.posix.dirname(entry.sourcePath.replace(/\\/g, "/"));
  const joined =
    baseDir === "."
      ? path.posix.normalize(rawPath)
      : path.posix.normalize(path.posix.join(baseDir, rawPath));
  const cleanPath = joined.replace(/^(\.\/)+/, "");

  const internalSlug = DOC_PATH_TO_SLUG[cleanPath.toLowerCase()];
  if (internalSlug) {
    return `/docs/${internalSlug}${hash}`;
  }
  return `${BLOB_MAIN_URL}/${cleanPath}${hash}`;
}

function normalizeDocMarkdown(raw: string, entry: DocEntry): string {
  let text = raw.replace(/\r\n/g, "\n");

  // README.md starts with a centered raw HTML badge block; replace it cleanly
  // so no literal HTML tags appear when rendering safely without rehype-raw.
  if (entry.slug === "overview") {
    text = text.replace(
      /<div align="center">[\s\S]*?<\/div>\s*/i,
      "# Bitter AI\n\nA Windows desktop coding agent that edits repositories safely, indexes code locally with SQLite, and runs verification checks before finishing.\n\n"
    );
  }

  // Rewrite relative markdown links outside fenced code blocks.
  const lines = text.split("\n");
  let activeFence: string | null = null;
  const rewritten = lines.map((line) => {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!activeFence) activeFence = marker;
      else if (activeFence === marker) activeFence = null;
      return line;
    }
    if (activeFence) return line;

    return line.replace(
      /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
      (m, label: string, url: string) => {
        if (m.startsWith("!")) return m;
        const nextUrl = resolveDocHref(url, entry);
        return `[${label}](${nextUrl})`;
      }
    );
  });

  return rewritten.join("\n").trim();
}

export function extractHeadings(markdown: string): DocHeading[] {
  const lines = markdown.split("\n");
  const slugger = createSlugger();
  const headings: DocHeading[] = [];
  let activeFence: string | null = null;

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!activeFence) activeFence = marker;
      else if (activeFence === marker) activeFence = null;
      continue;
    }
    if (activeFence) continue;

    const match = line.match(/^(#{2,3})\s+(.+?)\s*#*$/);
    if (!match) continue;
    const level = match[1].length as 2 | 3;
    const text = stripInlineMarkdown(match[2]);
    if (!text) continue;
    headings.push({ id: slugger(match[2]), text, level });
  }

  return headings;
}

function buildExcerpt(markdown: string): string {
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/^#+\s+/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_>|~-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.slice(0, 1400);
}

const readDocByEntry = cache(async (entry: DocEntry): Promise<LoadedDoc> => {
  const fullPath = path.join(process.cwd(), entry.sourcePath);
  const raw = await fs.readFile(fullPath, "utf8");
  const content = normalizeDocMarkdown(raw, entry);
  const headings = extractHeadings(content);
  const words = content
    .replace(/```[\s\S]*?```/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  const readMinutes = Math.max(1, Math.round(words / 210));

  return {
    entry,
    content,
    headings,
    readMinutes,
    wordCount: words,
    rawUrl: `https://raw.githubusercontent.com/brbrpatapimm/BitterAI/main/${entry.githubPath}`,
    githubUrl: `${BLOB_MAIN_URL}/${entry.githubPath}`,
  };
});

export async function loadDocBySlug(slug: string): Promise<LoadedDoc | null> {
  const entry = getDocEntry(slug);
  if (!entry) return null;
  return readDocByEntry(entry);
}

export const loadDocsSearchIndex = cache(
  async (): Promise<DocSearchRecord[]> => {
    const records = await Promise.all(
      DOCS_CATALOG.map(async (entry) => {
        const loaded = await readDocByEntry(entry);
        return {
          slug: entry.slug,
          title: entry.title,
          description: entry.description,
          category: entry.category,
          sourcePath: entry.sourcePath,
          icon: entry.icon,
          readMinutes: loaded.readMinutes,
          headings: loaded.headings.map((h) => ({ id: h.id, text: h.text })),
          excerpt: buildExcerpt(loaded.content),
        };
      })
    );
    return records;
  }
);