"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  List,
  PanelLeft,
  X,
} from "lucide-react";
import { DocIcon } from "@/components/docs/docs-icons";
import { DocsMarkdown } from "@/components/docs/docs-markdown";
import {
  DOCS_CATALOG,
  DOC_CATEGORIES,
  type DocEntry,
  type DocHeading,
} from "@/lib/docs/catalog";
import { cn } from "@/lib/utils";

function SidebarList({
  activeSlug,
  onNavigate,
}: {
  activeSlug: string;
  onNavigate?: () => void;
}) {
  return (
    <nav aria-label="Documentation pages" className="space-y-5">
      <div>
        <Link
          href="/docs"
          onClick={onNavigate}
          className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] text-[#98a0ae] transition-colors hover:bg-white/[0.04] hover:text-[#dce0e7]"
        >
          <ChevronLeft className="size-3.5 stroke-[1.6]" />
          <span>All docs</span>
        </Link>
      </div>

      {DOC_CATEGORIES.map((cat) => {
        const items = DOCS_CATALOG.filter((d) => d.category === cat);
        return (
          <div key={cat}>
            <div className="mb-1.5 px-2.5 text-[10.5px] font-medium tracking-[0.06em] uppercase text-[#666e7c]">
              {cat}
            </div>
            <ul className="space-y-0.5">
              {items.map((item) => {
                const active = item.slug === activeSlug;
                return (
                  <li key={item.slug}>
                    <Link
                      href={`/docs/${item.slug}`}
                      onClick={onNavigate}
                      className={cn(
                        "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-[12.5px] transition-colors",
                        active
                          ? "bg-[#191c23] font-medium text-[#dde1e8]"
                          : "text-[#8b93a1] hover:bg-white/[0.03] hover:text-[#cfd4dc]"
                      )}
                    >
                      <DocIcon
                        name={item.icon}
                        className={cn(
                          "size-3.5 shrink-0 stroke-[1.6]",
                          active ? "text-[#cfd4dc]" : "text-[#6e7684]"
                        )}
                      />
                      <span className="truncate">{item.title}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

export function DocsReaderShell({
  entry,
  content,
  headings,
  readMinutes,
  githubUrl,
  rawUrl,
  prev,
  next,
}: {
  entry: DocEntry;
  content: string;
  headings: DocHeading[];
  readMinutes: number;
  githubUrl: string;
  rawUrl: string;
  prev: DocEntry | null;
  next: DocEntry | null;
}) {
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [activeId, setActiveId] = React.useState<string>(
    headings[0]?.id ?? ""
  );

  React.useEffect(() => {
    if (headings.length === 0) return;

    let rafId: number | null = null;
    const updateActive = () => {
      rafId = null;
      const offset = 120;
      let current = headings[0].id;
      for (const h of headings) {
        const el = document.getElementById(h.id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= offset) {
          current = h.id;
        } else {
          break;
        }
      }
      setActiveId(current);
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateActive);
    };

    updateActive();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [headings, entry.slug]);

  return (
    <div className="mx-auto max-w-7xl px-5 sm:px-6">
      {/* Mobile sidebar toggle */}
      <div className="flex items-center justify-between border-b border-white/[0.06] py-3 lg:hidden">
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="inline-flex items-center gap-2 rounded-lg border border-white/[0.09] bg-[#13161b] px-3 py-1.5 text-[12.5px] text-[#c7cdd6]"
        >
          <PanelLeft className="size-3.5 stroke-[1.6]" />
          <span>Docs menu</span>
        </button>
        <span className="truncate font-mono text-[11px] text-[#737b89]">
          {entry.sourcePath}
        </span>
      </div>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] lg:hidden"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div className="h-full w-72 max-w-[82vw] overflow-y-auto border-r border-white/[0.08] bg-[#0f1115] p-5">
            <div className="mb-4 flex items-center justify-between">
              <span className="text-[13px] font-medium text-[#d6dbe2]">
                Documentation
              </span>
              <button
                type="button"
                aria-label="Close documentation menu"
                onClick={() => setDrawerOpen(false)}
                className="inline-flex size-7 items-center justify-center rounded-md text-[#858d9b] hover:bg-white/[0.06] hover:text-[#d6dbe2]"
              >
                <X className="size-4 stroke-[1.6]" />
              </button>
            </div>
            <SidebarList
              activeSlug={entry.slug}
              onNavigate={() => setDrawerOpen(false)}
            />
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-10 py-8 lg:grid-cols-[224px_minmax(0,1fr)] xl:grid-cols-[224px_minmax(0,1fr)_200px]">
        {/* Desktop left sidebar */}
        <aside className="hidden lg:block">
          <div className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto pr-2">
            <SidebarList activeSlug={entry.slug} />
          </div>
        </aside>

        {/* Main Article */}
        <div className="min-w-0 max-w-3xl">
          {/* Breadcrumbs */}
          <nav
            aria-label="Breadcrumb"
            className="mb-5 flex flex-wrap items-center gap-1.5 text-[12px] text-[#757d8a]"
          >
            <Link
              href="/docs"
              className="transition-colors hover:text-[#c7cdd6]"
            >
              Docs
            </Link>
            <ChevronRight className="size-3.5 stroke-[1.6] text-[#565e6b]" />
            <span>{entry.category}</span>
            <ChevronRight className="size-3.5 stroke-[1.6] text-[#565e6b]" />
            <span className="text-[#c5cbd5]">{entry.title}</span>
          </nav>

          {/* Meta bar */}
          <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/[0.06] pb-4 text-[11.5px] text-[#7d8593]">
            <span className="inline-flex items-center gap-1.5 font-mono">
              <FileText className="size-3.5 stroke-[1.6]" />
              {entry.sourcePath}
            </span>
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <Clock className="size-3.5 stroke-[1.6]" />
              {readMinutes} min read
            </span>
            <a
              href={githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[#99a1af] transition-colors hover:text-[#dce0e7]"
            >
              <span>View on GitHub</span>
              <ArrowUpRight className="size-3 stroke-[1.6]" />
            </a>
            <a
              href={rawUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[#7d8593] transition-colors hover:text-[#cfd4dc]"
            >
              <span>Raw</span>
              <ArrowUpRight className="size-3 stroke-[1.6]" />
            </a>
          </div>

          <DocsMarkdown content={content} />

          {/* Prev / Next cards */}
          <div className="mt-12 grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-6 sm:grid-cols-2">
            {prev ? (
              <Link
                href={`/docs/${prev.slug}`}
                className="group rounded-xl border border-white/[0.075] bg-[#121419] p-4 transition-colors hover:border-white/[0.15]"
              >
                <div className="flex items-center gap-1 text-[11px] text-[#727a88]">
                  <ChevronLeft className="size-3.5 stroke-[1.6]" />
                  <span>Previous</span>
                </div>
                <div className="mt-1 text-[13.5px] font-medium text-[#cfd4dc] group-hover:text-[#e3e7ee]">
                  {prev.title}
                </div>
              </Link>
            ) : (
              <div />
            )}

            {next ? (
              <Link
                href={`/docs/${next.slug}`}
                className="group rounded-xl border border-white/[0.075] bg-[#121419] p-4 text-right transition-colors hover:border-white/[0.15]"
              >
                <div className="flex items-center justify-end gap-1 text-[11px] text-[#727a88]">
                  <span>Next</span>
                  <ChevronRight className="size-3.5 stroke-[1.6]" />
                </div>
                <div className="mt-1 text-[13.5px] font-medium text-[#cfd4dc] group-hover:text-[#e3e7ee]">
                  {next.title}
                </div>
              </Link>
            ) : (
              <div />
            )}
          </div>
        </div>

        {/* Sticky right TOC */}
        <aside className="hidden xl:block">
          {headings.length > 0 && (
            <div className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto pl-2">
              <div className="mb-2.5 flex items-center gap-1.5 text-[11.5px] font-medium text-[#a9b1be]">
                <List className="size-3.5 stroke-[1.6]" />
                <span>On this page</span>
              </div>
              <ul className="space-y-1 border-l border-white/[0.07]">
                {headings.map((h) => (
                  <li key={h.id}>
                    <a
                      href={`#${h.id}`}
                      title={h.text}
                      className={cn(
                        "-ml-px line-clamp-2 border-l py-1 text-[12px] leading-[17px] transition-colors",
                        h.level === 3 ? "pl-5" : "pl-3",
                        activeId === h.id
                          ? "border-[#a5aebc] text-[#dce0e7]"
                          : "border-transparent text-[#757d8a] hover:text-[#bfc6d1]"
                      )}
                    >
                      {h.text}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}