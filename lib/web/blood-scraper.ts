import "server-only";

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { getBitterDataDir } from "@/lib/mcp-store";
import { formatScrapeMetadataHeader, htmlToCleanText } from "./html-extract";
import { isBlockedPrivateHost, isPublicResolvableHost } from "./net";
import { assessWebDocumentQuality, buildMinimalSubprocessEnv } from "./quality-gate";
import type { ScrapeWebUrlResult } from "./scrape";

const execFileAsync = promisify(execFile);

const MAX_SCRAPE_CHARS = 18_000;
const MAX_BLOOD_BUFFER_BYTES = 2 * 1024 * 1024;
const BLOOD_DETECT_CACHE_TTL_MS = 60_000;

export interface BloodBrowserDetection {
  available: boolean;
  executablePath: string | null;
  source: "env" | "bitter-bin" | "path" | null;
}

let cachedDetection: { ts: number; result: BloodBrowserDetection } | null = null;

function isSafeNativeExecutable(candidatePath: string): boolean {
  if (!candidatePath) return false;
  if (process.platform === "win32" && !candidatePath.toLowerCase().endsWith(".exe")) {
    return false;
  }
  try {
    const stat = fs.statSync(candidatePath);
    if (!stat.isFile()) return false;
    if (process.platform !== "win32") {
      fs.accessSync(candidatePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function resetBloodBrowserDetectionCache(): void {
  cachedDetection = null;
}

export function detectBloodBrowser(forceRefresh = false): BloodBrowserDetection {
  if (!forceRefresh && cachedDetection && Date.now() - cachedDetection.ts < BLOOD_DETECT_CACHE_TTL_MS) {
    return cachedDetection.result;
  }

  const exeName = process.platform === "win32" ? "blood-browser.exe" : "blood-browser";
  const envOverride = (process.env.BITTER_BLOOD_BROWSER_PATH || "").trim();
  if (envOverride && isSafeNativeExecutable(envOverride)) {
    const result: BloodBrowserDetection = { available: true, executablePath: envOverride, source: "env" };
    cachedDetection = { ts: Date.now(), result };
    return result;
  }

  try {
    const bitterBin = path.join(getBitterDataDir(), "bin", exeName);
    if (isSafeNativeExecutable(bitterBin)) {
      const result: BloodBrowserDetection = { available: true, executablePath: bitterBin, source: "bitter-bin" };
      cachedDetection = { ts: Date.now(), result };
      return result;
    }
  } catch {
    // Non-fatal
  }

  const dirs = (process.env.PATH || "").split(path.delimiter).map((d) => d.trim()).filter(Boolean);
  for (const dir of dirs) {
    const cand = path.join(dir, exeName);
    if (isSafeNativeExecutable(cand)) {
      const result: BloodBrowserDetection = { available: true, executablePath: cand, source: "path" };
      cachedDetection = { ts: Date.now(), result };
      return result;
    }
  }

  const missing: BloodBrowserDetection = { available: false, executablePath: null, source: null };
  cachedDetection = { ts: Date.now(), result: missing };
  return missing;
}

function looksLikeCliBannerOrError(text: string): boolean {
  const head = text.trim().slice(0, 320);
  return /^(usage:|error:|fatal:|unknown command|blood-browser\b.*--help|failed to fetch)/i.test(head);
}

function looksLikeEmptyOrChallengePage(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length < 80 || looksLikeCliBannerOrError(trimmed);
}

function looksLikeHtmlDocument(text: string): boolean {
  return /<(?:!doctype|html|head|body|main|article|div|p|section|h1|a)\b/i.test(text.slice(0, 2000));
}

function extractTitleFromMarkdown(markdown: string): string | undefined {
  const match = /^#\s+(.+)$/m.exec(markdown);
  const title = match?.[1]?.trim();
  return title && title.length <= 200 ? title : undefined;
}

function clipContent(text: string): string {
  return text.length > MAX_SCRAPE_CHARS
    ? `${text.slice(0, MAX_SCRAPE_CHARS)}\n... (truncated)`
    : text;
}

function formatBloodOutput(
  output: string,
  targetUrl: string,
  mode: "markdown" | "links" | "raw" | "structured"
): ScrapeWebUrlResult | null {
  if (looksLikeCliBannerOrError(output)) return null;

  if (mode === "markdown") {
    const quality = assessWebDocumentQuality({
      url: targetUrl,
      title: extractTitleFromMarkdown(output),
      text: output,
    });
    if (!quality.acceptable || looksLikeEmptyOrChallengePage(output)) return null;
    return {
      url: targetUrl,
      initialUrl: targetUrl,
      finalUrl: targetUrl,
      fetchedAt: new Date().toISOString(),
      title: extractTitleFromMarkdown(output),
      content: clipContent(output),
      renderedVia: "blood-browser",
      qualityStatus: "ok",
    };
  }

  if (!looksLikeHtmlDocument(output)) return null;

  if (mode === "raw") {
    return { url: targetUrl, content: clipContent(output), renderedVia: "blood-browser" };
  }

  const extracted = htmlToCleanText(output);
  if (mode === "links") {
    if (extracted.links.length === 0) return null;
    const resolvedLinks = extracted.links.map((l) => {
      try {
        return { text: l.text, href: new URL(l.href, targetUrl).toString() };
      } catch {
        return l;
      }
    });
    return { url: targetUrl, title: extracted.title, links: resolvedLinks, renderedVia: "blood-browser" };
  }

  const quality = assessWebDocumentQuality({
    url: targetUrl,
    title: extracted.title,
    text: extracted.text,
    hasStructuredData: extracted.structuredData.length > 0,
    hasTables: extracted.tables.length > 0,
    description: extracted.description,
  });
  if (!quality.acceptable) {
    return null;
  }

  const header = formatScrapeMetadataHeader(
    extracted.title,
    extracted.description,
    extracted.metadata,
    extracted.structuredData
  );
  const full = header ? `${header}\n\n${extracted.text}` : extracted.text;
  return {
    url: targetUrl,
    initialUrl: targetUrl,
    finalUrl: targetUrl,
    fetchedAt: new Date().toISOString(),
    title: extracted.title,
    metadata: extracted.metadata,
    structuredData: extracted.structuredData,
    headings: extracted.headings,
    tables: extracted.tables,
    links: extracted.links.slice(0, 25),
    content: clipContent(full),
    renderedVia: "blood-browser",
    qualityStatus: "ok",
  };
}

export async function scrapeWithBloodBrowser(
  rawUrl: string,
  mode: "markdown" | "links" | "raw" | "structured" = "markdown",
  timeoutMs = 10_000,
  options?: {
    executablePath?: string;
    runner?: (
      file: string,
      args: string[],
      opts: { timeout: number; maxBuffer: number; windowsHide: boolean; encoding: "utf8" }
    ) => Promise<{ stdout: string; stderr: string }>;
  }
): Promise<ScrapeWebUrlResult | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || isBlockedPrivateHost(parsed.hostname)) {
    return null;
  }

  // Verify DNS resolves strictly to public IP addresses in real execution
  if (!options?.runner && !(await isPublicResolvableHost(parsed.hostname))) {
    return null;
  }

  const exePath = options?.executablePath || detectBloodBrowser().executablePath;
  if (!exePath) return null;

  const targetUrl = parsed.toString();
  const args = [mode === "markdown" ? "markdown" : "html", targetUrl];
  try {
    const execOpts = {
      timeout: Math.max(2_000, Math.min(20_000, timeoutMs)),
      maxBuffer: MAX_BLOOD_BUFFER_BYTES,
      windowsHide: true,
      encoding: "utf8" as const,
      env: buildMinimalSubprocessEnv(),
    };
    const { stdout } = options?.runner
      ? await options.runner(exePath, args, execOpts)
      : await execFileAsync(exePath, args, { ...execOpts, shell: false });

    const output = (stdout || "").trim();
    return output ? formatBloodOutput(output, targetUrl, mode) : null;
  } catch {
    return null;
  }
}
