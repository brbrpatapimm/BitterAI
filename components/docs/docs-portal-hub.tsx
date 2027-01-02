"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  Copy,
  FileCode2,
  GitBranch,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Tag,
  TerminalSquare,
} from "lucide-react";
import { DocIcon } from "@/components/docs/docs-icons";
import { DocsSearchDialog } from "@/components/docs/docs-search-dialog";
import {
  APP_VERSION,
  BLOB_MAIN_URL,
  DOC_CATEGORIES,
  GITHUB_URL,
  ISSUES_URL,
  RELEASES_URL,
  type DocCategory,
  type DocSearchRecord,
} from "@/lib/docs/catalog";
import { cn } from "@/lib/utils";

const QUICK_COMMANDS = {
  dev: {
    label: "Dev Server",
    note: "Windows PowerShell · Node.js 26+ with built-in node:sqlite.",
    lines: [
      "git clone https://github.com/brbrpatapimm/BitterAI.git",
      "cd BitterAI; npm ci",
      "npm run dev",
    ],
    command:
      "git clone https://github.com/brbrpatapimm/BitterAI.git; cd BitterAI; npm ci; npm run dev",
  },
  desktop: {
    label: "Desktop Build",
    note: "Requires stable Rust toolchain and WebView2 runtime on Windows x64.",
    lines: ["rustup update stable", "npm ci", "npm run tauri:build"],
    command: "rustup update stable; npm ci; npm run tauri:build",
  },
  verify: {
    label: "Verify",
    note: "Run ESLint, strict TypeScript checks, and core regression suite.",
    lines: ["npm run lint", "npm exec -- tsc --noEmit", "npm test"],
    command: "npm run lint; npm exec -- tsc --noEmit; npm test",
  },
} as const;

type QuickKey = keyof typeof QUICK_COMMANDS;

const CATEGORY_ORDER: readonly ("All" | DocCategory)[] = [
  "All",
  ...DOC_CATEGORIES,
];

function PortalGuideCard({
  rec,
  featured,
  className,
}: {
  rec: DocSearchRecord;
  featured?: boolean;
  className?: string;
}) {
  const maxChips = featured ? 4 : 2;
  const visibleHeadings = rec.headings.slice(0, maxChips);

  return (
    <div
      className={cn(
        "group relative flex h-full flex-col justify-between bg-[#101216] p-5 transition-colors duration-150 hover:bg-[#14171d]",
        className
      )}
    >
      <div>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-[#161920] text-[#b3bac6] transition-colors group-hover:border-white/[0.15] group-hover:text-[#dce0e7]">
              <DocIcon name={rec.icon} className="size-3.5 stroke-[1.6]" />
            </span>
            <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#737b89]">
              {rec.category}
            </span>
          </div>
          <Link
            href={`/docs/${rec.slug}`}
            aria-label={`Open ${rec.title}`}
            className="inline-flex items-center gap-1 text-[11px] text-[#6d7583] transition-colors hover:text-[#dce0e7]"
          >
            {featured && <span className="font-mono">Featured</span>}
            <ArrowUpRight className="size-3.5 stroke-[1.6]" />
          </Link>
        </div>

        <Link href={`/docs/${rec.slug}`} className="mt-3.5 block">
          <h2
            className={cn(
              "font-medium tracking-[-0.015em] text-[#d6dbe2] transition-colors group-hover:text-[#e4e8ef]",
              featured
                ? "text-[17px] leading-[1.3]"
                : "text-[14.5px] leading-[1.35]"
            )}
          >
            {rec.title}
          </h2>
          <p
            className={cn(
              "mt-1.5 text-[#888f9c]",
              featured
                ? "max-w-2xl text-[13px] leading-[20px]"
                : "text-[12.5px] leading-[19px]"
            )}
          >
            {rec.description}
          </p>
        </Link>

        {visibleHeadings.length > 0 && (
          <div className="mt-3.5 flex flex-wrap gap-1.5">
            {visibleHeadings.map((h) => (
              <Link
                key={h.id}
                href={`/docs/${rec.slug}#${h.id}`}
                className="max-w-full truncate rounded border border-white/[0.06] bg-[#15181f] px-2 py-0.5 text-[11px] text-[#8d95a4] transition-colors hover:border-white/[0.14] hover:bg-[#1a1e27] hover:text-[#d6dbe2]"
              >
                # {h.text}
              </Link>
            ))}
          </div>
        )}
      </div>

      <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/[0.05] pt-2.5 text-[11px]">
        <Link
          href={`/docs/${rec.slug}`}
          className="truncate font-mono text-[#707886] transition-colors hover:text-[#b7bfcc]"
        >
          {rec.sourcePath}
        </Link>
        <span className="shrink-0 font-mono tabular-nums text-[#69717f]">
          {rec.readMinutes} min
        </span>
      </div>
    </div>
  );
}

export function DocsPortalHub({
  records,
}: {
  records: DocSearchRecord[];
}) {
  const [query, setQuery] = React.useState("");
  const [category, setCategory] = React.useState<"All" | DocCategory>("All");
  const [quickTab, setQuickTab] = React.useState<QuickKey>("dev");
  const [copied, setCopied] = React.useState(false);
  const [searchOpen, setSearchOpen] = React.useState(false);

  const isFiltered = category !== "All" || query.trim().length > 0;

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return records.filter((rec) => {
      if (category !== "All" && rec.category !== category) return false;
      if (!q) return true;
      const haystack =
        `${rec.title} ${rec.description} ${rec.category} ${rec.sourcePath} ${rec.excerpt} ${rec.headings.map((h) => h.text).join(" ")}`.toLowerCase();
      return q
        .split(/\s+/)
        .filter(Boolean)
        .every((term) => haystack.includes(term));
    });
  }, [records, query, category]);

  const bySlug = React.useMemo(
    () => new Map(records.map((r) => [r.slug, r])),
    [records]
  );

  const currentQuick = QUICK_COMMANDS[quickTab];

  const handleCopy = () => {
    navigator.clipboard?.writeText(currentQuick.command);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const totalReadMinutes = React.useMemo(
    () => records.reduce((acc, r) => acc + r.readMinutes, 0),
    [records]
  );

  const overview = bySlug.get("overview");
  const architecture = bySlug.get("architecture");
  const changelog = bySlug.get("changelog");
  const middleRecords = records.filter(
    (r) =>
      r.slug !== "overview" &&
      r.slug !== "architecture" &&
      r.slug !== "changelog"
  );

  const remainderLg = filtered.length % 3;
  const fillerCountLg = isFiltered && remainderLg !== 0 ? 3 - remainderLg : 0;

  return (
    <>
      <div className="mx-auto max-w-7xl border-x border-white/[0.06]">
        {/* Architectural Split Bento Hero */}
        <section className="relative overflow-x-clip border-b border-white/[0.06]">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 [background-image:radial-gradient(rgba(182,190,204,0.11)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:radial-gradient(ellipse_75%_85%_at_25%_30%,black_10%,transparent_80%)]"
          />

          <div className="relative grid grid-cols-1 lg:grid-cols-12">
            <div className="flex flex-col justify-between p-5 sm:p-7 lg:col-span-7 lg:p-8">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href="/docs/changelog"
                    className="inline-flex items-center gap-2 rounded-full border border-white/[0.09] bg-[#14161b] px-3 py-0.5 text-[11.5px] text-[#9ea5b1] transition-colors hover:border-white/[0.16] hover:text-[#d6dbe2]"
                  >
                    <Sparkles className="size-3 stroke-[1.6] text-[#9ea6b4]" />
                    <span className="font-mono tabular-nums text-[#c4cad4]">
                      {APP_VERSION}
                    </span>
                    <span className="text-[#4f5663]">·</span>
                    <span>MIT License</span>
                  </Link>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.06] bg-[#111318] px-2.5 py-0.5 font-mono text-[11px] text-[#7c8492]">
                    Static Markdown
                  </span>
                </div>

                <h1 className="mt-4 text-balance text-[28px] leading-[1.12] font-medium tracking-[-0.028em] text-[#dde1e8] sm:text-[36px]">
                  Bitter AI Documentation
                </h1>

                <p className="mt-2.5 max-w-2xl text-[14px] leading-[22px] text-[#8f96a3]">
                  Engineering manuals, architecture boundaries, deterministic benchmarks, and security policies compiled straight from repository Markdown.
                </p>
              </div>

              <div className="mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-white/[0.07] bg-white/[0.06] sm:grid-cols-4">
                <div className="bg-[#111318] px-3.5 py-2.5">
                  <div className="text-[10.5px] uppercase tracking-[0.05em] text-[#6d7583]">
                    Guides
                  </div>
                  <div className="mt-0.5 font-mono text-[14px] font-medium tabular-nums text-[#d6dbe2]">
                    {records.length}
                  </div>
                </div>
                <div className="bg-[#111318] px-3.5 py-2.5">
                  <div className="text-[10.5px] uppercase tracking-[0.05em] text-[#6d7583]">
                    Tracks
                  </div>
                  <div className="mt-0.5 font-mono text-[14px] font-medium tabular-nums text-[#d6dbe2]">
                    {DOC_CATEGORIES.length}
                  </div>
                </div>
                <div className="bg-[#111318] px-3.5 py-2.5">
                  <div className="text-[10.5px] uppercase tracking-[0.05em] text-[#6d7583]">
                    Reading time
                  </div>
                  <div className="mt-0.5 font-mono text-[14px] font-medium tabular-nums text-[#d6dbe2]">
                    {totalReadMinutes}m
                  </div>
                </div>
                <div className="bg-[#111318] px-3.5 py-2.5">
                  <div className="text-[10.5px] uppercase tracking-[0.05em] text-[#6d7583]">
                    Target
                  </div>
                  <div className="mt-0.5 font-mono text-[14px] font-medium text-[#d6dbe2]">
                    Win x64
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-col justify-between border-t border-white/[0.06] bg-[#101216]/90 p-5 sm:p-6 lg:col-span-5 lg:border-t-0 lg:border-l">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1 rounded-md border border-white/[0.07] bg-[#0c0e12] p-0.5">
                    {(Object.keys(QUICK_COMMANDS) as QuickKey[]).map((key) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setQuickTab(key);
                          setCopied(false);
                        }}
                        className={cn(
                          "whitespace-nowrap rounded px-2.5 py-1 text-[11.5px] transition-colors duration-150",
                          quickTab === key
                            ? "bg-[#1e222a] font-medium text-[#dce0e7]"
                            : "text-[#838a97] hover:text-[#c7cdd6]"
                        )}
                      >
                        {QUICK_COMMANDS[key].label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={handleCopy}
                    aria-label={`Copy ${currentQuick.label} command`}
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#161920] px-2.5 py-1 text-[11px] text-[#a9b0bd] transition-colors hover:border-white/[0.16] hover:text-[#dce0e7]"
                  >
                    {copied ? (
                      <>
                        <Check className="size-3 stroke-[1.8] text-[#8ab498]" />
                        <span className="text-[#8ab498]">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="size-3 stroke-[1.6]" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="mt-3 overflow-x-auto rounded-lg border border-white/[0.07] bg-[#0b0d10] p-3.5 font-mono text-[11.5px] leading-[1.7] text-[#c3c9d3]">
                  {currentQuick.lines.map((line) => (
                    <div
                      key={line}
                      className="break-all sm:break-normal sm:whitespace-nowrap"
                    >
                      <span className="mr-2 select-none text-[#5d6370]">$</span>
                      <span>{line}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-3 space-y-2.5 border-t border-white/[0.05] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                  <span className="font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#6d7583]">
                    Jump to
                  </span>
                  <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
                    <Link
                      href="/docs/overview"
                      className="inline-flex items-center gap-0.5 text-[#a9b1be] transition-colors hover:text-[#e1e5ec]"
                    >
                      <span>Quick Start</span>
                      <ArrowUpRight className="size-3 stroke-[1.6]" />
                    </Link>
                    <Link
                      href="/docs/architecture"
                      className="inline-flex items-center gap-0.5 text-[#a9b1be] transition-colors hover:text-[#e1e5ec]"
                    >
                      <span>Architecture</span>
                      <ArrowUpRight className="size-3 stroke-[1.6]" />
                    </Link>
                    <Link
                      href="/docs/troubleshooting"
                      className="inline-flex items-center gap-0.5 text-[#a9b1be] transition-colors hover:text-[#e1e5ec]"
                    >
                      <span>Troubleshooting</span>
                      <ArrowUpRight className="size-3 stroke-[1.6]" />
                    </Link>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-[11.5px] text-[#757d8a]">
                  <TerminalSquare className="size-3.5 shrink-0 stroke-[1.6] text-[#6d7583]" />
                  <span>{currentQuick.note}</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Single Unified Filter & Inline Search Rail */}
        <section className="flex flex-col gap-3 border-b border-white/[0.06] bg-[#101216] px-5 py-3 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORY_ORDER.map((cat) => {
              const count =
                cat === "All"
                  ? records.length
                  : records.filter((r) => r.category === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12px] transition-colors duration-150",
                    category === cat
                      ? "border-white/[0.15] bg-[#1b1f27] font-medium text-[#dce0e7]"
                      : "border-transparent text-[#858c98] hover:bg-white/[0.03] hover:text-[#c7cdd6]"
                  )}
                >
                  <span>{cat}</span>
                  <span className="font-mono text-[10.5px] tabular-nums text-[#67707e]">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2.5">
            <div className="flex flex-1 items-center gap-2 rounded-md border border-white/[0.09] bg-[#0c0e12] px-2.5 py-1.5 transition-colors focus-within:border-white/[0.2] lg:w-72 lg:flex-none">
              <Search className="size-3.5 shrink-0 stroke-[1.6] text-[#757d8a]" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter guides or headings..."
                aria-label="Filter documentation"
                className="w-full bg-transparent text-[12.5px] text-[#dce0e7] placeholder:text-[#6f7785] focus:outline-none"
              />
              {isFiltered && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setCategory("All");
                  }}
                  aria-label="Clear filters"
                  className="shrink-0 text-[#757d8a] hover:text-[#d6dbe2]"
                >
                  <RotateCcw className="size-3 stroke-[1.7]" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="hidden shrink-0 items-center gap-1 rounded-md border border-white/[0.08] bg-[#14171d] px-2.5 py-1.5 font-mono text-[11px] tabular-nums text-[#8e96a4] transition-colors hover:border-white/[0.16] hover:text-[#dce0e7] sm:inline-flex"
            >
              <span>
                {filtered.length}/{records.length}
              </span>
              <span className="text-[#4e5563]">·</span>
              <span>Ctrl K</span>
            </button>
          </div>
        </section>

        {/* Flush Architectural Hairline Bento Grid */}
        <section>
          {filtered.length === 0 ? (
            <div className="bg-[#101216] px-6 py-12 text-center">
              <p className="text-[13.5px] text-[#b8bec9]">
                No guides matched &ldquo;{query.trim()}&rdquo;
                {category !== "All" ? ` in ${category}` : ""}.
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setCategory("All");
                }}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#171a21] px-3.5 py-1.5 text-[12px] font-medium text-[#cfd4dc] transition-colors hover:border-white/[0.18]"
              >
                <RotateCcw className="size-3.5 stroke-[1.6]" />
                <span>Reset filters</span>
              </button>
            </div>
          ) : isFiltered ? (
            <div className="grid grid-cols-1 gap-px bg-white/[0.06] md:grid-cols-2 lg:grid-cols-3">
              {filtered.map((rec) => (
                <PortalGuideCard key={rec.slug} rec={rec} />
              ))}
              {Array.from({ length: fillerCountLg }).map((_, i) => (
                <div
                  key={`filler-${i}`}
                  className="hidden flex-col justify-between bg-[#0f1115] p-5 lg:flex"
                >
                  <div>
                    <div className="inline-flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#666e7c]">
                      <BookOpen className="size-3.5 stroke-[1.6]" />
                      <span>All documentation</span>
                    </div>
                    <p className="mt-2.5 text-[12.5px] leading-[19px] text-[#7a8290]">
                      {i === 0
                        ? "Clear active filters to browse all 9 repository guides across getting started, architecture, and contributing."
                        : "Use Ctrl K from any docs page to jump straight to headings, architecture terms, or troubleshooting fixes."}
                    </p>
                  </div>
                  <div className="mt-4 border-t border-white/[0.05] pt-2.5">
                    {i === 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          setQuery("");
                          setCategory("All");
                        }}
                        className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#b9c1ce] transition-colors hover:text-[#e1e5ec]"
                      >
                        <RotateCcw className="size-3 stroke-[1.6]" />
                        <span>Show all {records.length} guides</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setSearchOpen(true)}
                        className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#b9c1ce] transition-colors hover:text-[#e1e5ec]"
                      >
                        <Search className="size-3 stroke-[1.6]" />
                        <span>Open command search</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-px bg-white/[0.06] md:grid-cols-2 lg:grid-cols-3">
              {overview && (
                <PortalGuideCard
                  rec={overview}
                  featured
                  className="md:col-span-2 lg:col-span-2"
                />
              )}

              {architecture && <PortalGuideCard rec={architecture} />}

              {middleRecords.map((rec) => (
                <PortalGuideCard key={rec.slug} rec={rec} />
              ))}

              <div className="flex h-full flex-col justify-between bg-[#0f1115] p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#737b89]">
                      <GitBranch className="size-3.5 stroke-[1.6]" />
                      <span>Repository</span>
                    </div>
                    <Tag className="size-3.5 stroke-[1.5] text-[#5e6573]" />
                  </div>
                  <h2 className="mt-3.5 text-[14.5px] font-medium text-[#d6dbe2]">
                    Source &amp; Releases
                  </h2>
                  <p className="mt-1.5 text-[12.5px] leading-[19px] text-[#888f9c]">
                    Inspect the MIT-licensed repository, grab Windows x64 NSIS builds, or report issues directly.
                  </p>
                  <div className="mt-3.5 grid grid-cols-2 gap-1.5">
                    <a
                      href={RELEASES_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-between rounded border border-white/[0.07] bg-[#14171d] px-2.5 py-1.5 text-[11.5px] text-[#b4bcc9] transition-colors hover:border-white/[0.15] hover:text-[#dce0e7]"
                    >
                      <span>Releases</span>
                      <ArrowUpRight className="size-3 stroke-[1.6]" />
                    </a>
                    <a
                      href={ISSUES_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-between rounded border border-white/[0.07] bg-[#14171d] px-2.5 py-1.5 text-[11.5px] text-[#b4bcc9] transition-colors hover:border-white/[0.15] hover:text-[#dce0e7]"
                    >
                      <span>Issues</span>
                      <ArrowUpRight className="size-3 stroke-[1.6]" />
                    </a>
                  </div>
                </div>
                <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/[0.05] pt-2.5 text-[11px]">
                  <a
                    href={`${BLOB_MAIN_URL}/LICENSE`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-[#707886] transition-colors hover:text-[#b7bfcc]"
                  >
                    LICENSE (MIT)
                  </a>
                  <a
                    href={GITHUB_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[#8f97a5] transition-colors hover:text-[#dce0e7]"
                  >
                    <span>GitHub</span>
                    <ArrowUpRight className="size-3 stroke-[1.6]" />
                  </a>
                </div>
              </div>

              {changelog && (
                <PortalGuideCard
                  rec={changelog}
                  featured
                  className="md:col-span-2 lg:col-span-2"
                />
              )}
            </div>
          )}
        </section>

        {/* Flush Bottom Ecosystem & Quick-Jump Rail */}
        <section className="grid grid-cols-1 gap-px border-t border-white/[0.06] bg-white/[0.06] md:grid-cols-3">
          <div className="flex items-start gap-3 bg-[#0f1115] p-5">
            <FileCode2 className="mt-0.5 size-4 shrink-0 stroke-[1.55] text-[#838b99]" />
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[#d2d7df]">
                Repository-synced Markdown
              </div>
              <p className="mt-1 text-[12px] leading-[18px] text-[#7e8694]">
                Every page reads directly from allowlisted repo files with deterministic heading IDs and relative link rewriting.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3 bg-[#0f1115] p-5">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 stroke-[1.55] text-[#838b99]" />
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[#d2d7df]">
                Security &amp; privacy boundaries
              </div>
              <p className="mt-1 text-[12px] leading-[18px] text-[#7e8694]">
                Read{" "}
                <Link
                  href="/docs/privacy"
                  className="text-[#a8b0bd] underline decoration-white/20 underline-offset-2 hover:text-[#dce0e7]"
                >
                  Privacy &amp; Data Flow
                </Link>{" "}
                and{" "}
                <Link
                  href="/docs/security"
                  className="text-[#a8b0bd] underline decoration-white/20 underline-offset-2 hover:text-[#dce0e7]"
                >
                  Security Policy
                </Link>{" "}
                for local AES-256-GCM vault details.
              </p>
            </div>
          </div>

          <div className="flex items-start justify-between gap-3 bg-[#0f1115] p-5">
            <div>
              <div className="text-[13px] font-medium text-[#d2d7df]">
                Need the overview?
              </div>
              <p className="mt-1 text-[12px] leading-[18px] text-[#7e8694]">
                Jump back to the interactive 3D workspace preview, benchmarks, and release downloads.
              </p>
            </div>
            <Link
              href="/"
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/[0.09] bg-[#15181f] px-2.5 py-1.5 text-[11.5px] font-medium text-[#c5cbd4] transition-colors hover:border-white/[0.17] hover:text-[#e3e7ee]"
            >
              <span>Home</span>
              <ArrowUpRight className="size-3 stroke-[1.6]" />
            </Link>
          </div>
        </section>
      </div>

      <DocsSearchDialog
        open={searchOpen}
        onOpenChange={setSearchOpen}
        records={records}
      />
    </>
  );
}