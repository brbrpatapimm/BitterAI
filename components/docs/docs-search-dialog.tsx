"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Hash, Search, X } from "lucide-react";
import { DocIcon } from "@/components/docs/docs-icons";
import type { DocSearchRecord } from "@/lib/docs/catalog";
import { cn } from "@/lib/utils";

interface SearchHit {
  key: string;
  href: string;
  title: string;
  subtitle: string;
  category: string;
  kind: "doc" | "heading";
  icon: DocSearchRecord["icon"];
}

function buildHits(records: DocSearchRecord[], query: string): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return records.map((rec) => ({
      key: `doc-${rec.slug}`,
      href: `/docs/${rec.slug}`,
      title: rec.title,
      subtitle: rec.description,
      category: rec.category,
      kind: "doc",
      icon: rec.icon,
    }));
  }

  const terms = q.split(/\s+/).filter(Boolean);
  const scored: Array<{ score: number; hit: SearchHit }> = [];

  for (const rec of records) {
    const docText =
      `${rec.title} ${rec.description} ${rec.category} ${rec.sourcePath} ${rec.excerpt}`.toLowerCase();
    const matchesDoc = terms.every((t) => docText.includes(t));

    if (matchesDoc) {
      let score = 10;
      if (rec.title.toLowerCase().includes(q)) score += 30;
      if (rec.description.toLowerCase().includes(q)) score += 12;
      if (rec.sourcePath.toLowerCase().includes(q)) score += 10;
      scored.push({
        score,
        hit: {
          key: `doc-${rec.slug}`,
          href: `/docs/${rec.slug}`,
          title: rec.title,
          subtitle: rec.description,
          category: rec.category,
          kind: "doc",
          icon: rec.icon,
        },
      });
    }

    let headingHits = 0;
    for (const h of rec.headings) {
      if (headingHits >= 2) break;
      const hLower = h.text.toLowerCase();
      if (terms.every((t) => hLower.includes(t))) {
        headingHits += 1;
        scored.push({
          score: hLower.includes(q) ? 24 : 14,
          hit: {
            key: `hd-${rec.slug}-${h.id}`,
            href: `/docs/${rec.slug}#${h.id}`,
            title: h.text,
            subtitle: `Section in ${rec.title}`,
            category: rec.sourcePath,
            kind: "heading",
            icon: rec.icon,
          },
        });
      }
    }
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 14)
    .map((item) => item.hit);
}

export function DocsSearchDialog({
  open,
  onOpenChange,
  records,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  records: DocSearchRecord[];
}) {
  const router = useRouter();
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);

  const hits = React.useMemo(
    () => buildHits(records, query),
    [records, query]
  );

  React.useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  React.useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => window.clearTimeout(id);
  }, [open]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onOpenChange(!open);
        return;
      }
      if (!open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  const navigate = (href: string) => {
    onOpenChange(false);
    setQuery("");
    router.push(href);
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search documentation"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 px-4 pt-[12vh] backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-xl border border-white/[0.11] bg-[#121419] shadow-[0_28px_72px_-20px_rgba(0,0,0,0.9)]">
        <div className="flex items-center gap-2.5 border-b border-white/[0.07] px-3.5 py-2.5">
          <Search className="size-4 shrink-0 stroke-[1.6] text-[#7f8794]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((prev) =>
                  hits.length > 0 ? (prev + 1) % hits.length : 0
                );
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((prev) =>
                  hits.length > 0 ? (prev - 1 + hits.length) % hits.length : 0
                );
              } else if (e.key === "Enter" && hits[activeIndex]) {
                e.preventDefault();
                navigate(hits[activeIndex].href);
              }
            }}
            placeholder="Search guides, architecture, commands, or headings..."
            className="w-full bg-transparent text-[13.5px] text-[#d6dbe2] placeholder:text-[#6f7785] focus:outline-none"
          />
          <button
            type="button"
            aria-label="Close search"
            onClick={() => onOpenChange(false)}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[#7c8492] transition-colors hover:bg-white/[0.06] hover:text-[#d6dbe2]"
          >
            <X className="size-3.5 stroke-[1.7]" />
          </button>
        </div>

        <div className="max-h-[58vh] overflow-y-auto p-2">
          {hits.length === 0 ? (
            <div className="px-4 py-10 text-center text-[13px] text-[#7d8593]">
              No documentation matched &ldquo;{query.trim()}&rdquo;.
            </div>
          ) : (
            <ul className="space-y-0.5" role="listbox">
              {hits.map((hit, idx) => {
                const active = idx === activeIndex;
                return (
                  <li key={hit.key}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => navigate(hit.href)}
                      className={cn(
                        "flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors",
                        active ? "bg-[#1a1d25] text-[#e0e4eb]" : "text-[#a9b0bd]"
                      )}
                    >
                      <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-white/[0.07] bg-[#14171d] text-[#8d95a3]">
                        {hit.kind === "heading" ? (
                          <Hash className="size-3.5 stroke-[1.6]" />
                        ) : (
                          <DocIcon
                            name={hit.icon}
                            className="size-3.5 stroke-[1.6]"
                          />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13px] font-medium text-[#d6dbe2]">
                            {hit.title}
                          </span>
                          <span className="shrink-0 font-mono text-[10.5px] text-[#6d7583]">
                            {hit.category}
                          </span>
                        </span>
                        <span className="mt-0.5 block truncate text-[12px] text-[#7d8593]">
                          {hit.subtitle}
                        </span>
                      </span>
                      {active && (
                        <ArrowRight className="mt-1.5 size-3.5 shrink-0 stroke-[1.6] text-[#8e96a4]" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-white/[0.06] bg-[#0f1115] px-3.5 py-2 text-[11px] text-[#6d7583]">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="rounded border border-white/[0.09] bg-[#161920] px-1.5 py-0.5 font-mono text-[10px] text-[#98a0ae]">
                ↑↓
              </kbd>{" "}
              navigate
            </span>
            <span>
              <kbd className="rounded border border-white/[0.09] bg-[#161920] px-1.5 py-0.5 font-mono text-[10px] text-[#98a0ae]">
                Enter
              </kbd>{" "}
              open
            </span>
          </div>
          <span>
            <kbd className="rounded border border-white/[0.09] bg-[#161920] px-1.5 py-0.5 font-mono text-[10px] text-[#98a0ae]">
              Esc
            </kbd>{" "}
            close
          </span>
        </div>
      </div>
    </div>
  );
}