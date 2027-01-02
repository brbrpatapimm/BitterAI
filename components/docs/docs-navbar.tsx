"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Download, Menu, Search, X } from "lucide-react";
import { Logo } from "@/components/logo";
import { GitHubMark } from "@/components/landing/landing-navbar";
import { DocsSearchDialog } from "@/components/docs/docs-search-dialog";
import {
  GITHUB_URL,
  RELEASES_URL,
  type DocSearchRecord,
} from "@/lib/docs/catalog";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/docs", label: "Docs", match: "/docs" },
  { href: "/#features", label: "Features", match: "" },
  { href: "/#architecture", label: "Architecture", match: "" },
  { href: "/#benchmarks", label: "Benchmarks", match: "" },
] as const;

export function DocsNavbar({
  searchIndex,
}: {
  searchIndex: DocSearchRecord[];
}) {
  const pathname = usePathname();
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [menuOpen, setMenuOpen] = React.useState(false);

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-white/[0.06] bg-[#0e0f12]/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 border-x border-white/[0.06] px-5 sm:px-6">
          <div className="flex items-center gap-6">
            <Link
              href="/"
              className="inline-flex shrink-0 items-center gap-2 text-[#d6dbe2] transition-opacity duration-150 hover:opacity-90"
            >
              <Logo variant="icon" size={20} className="opacity-90" />
              <span className="text-[14px] font-medium tracking-[-0.015em]">
                Bitter AI
              </span>
            </Link>

            <nav
              aria-label="Documentation navigation"
              className="hidden items-center gap-5 md:flex"
            >
              {LINKS.map((link) => {
                const isActive =
                  link.match !== "" && pathname.startsWith(link.match);
                return (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={cn(
                      "text-[13px] transition-colors duration-150",
                      isActive
                        ? "font-medium text-[#d8dce3]"
                        : "text-[#8d939f] hover:text-[#d6dbe2]"
                    )}
                  >
                    {link.label}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Search documentation"
              className="inline-flex h-8 items-center gap-2 rounded-lg border border-white/[0.08] bg-[#13151a] px-2.5 text-[12px] text-[#838b99] transition-colors hover:border-white/[0.15] hover:text-[#cfd4dc] sm:w-52 sm:justify-between"
            >
              <span className="inline-flex items-center gap-1.5">
                <Search className="size-3.5 stroke-[1.6]" />
                <span className="hidden sm:inline">Search docs...</span>
              </span>
              <kbd className="hidden rounded border border-white/[0.08] bg-[#181b22] px-1.5 py-0.5 font-mono text-[10px] text-[#7c8492] sm:inline">
                Ctrl K
              </kbd>
            </button>

            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden h-8 items-center gap-2 rounded-lg border border-white/[0.09] bg-[#14161a] px-3 text-[12.5px] font-medium text-[#c8cdd6] transition-colors duration-150 hover:border-white/[0.16] hover:bg-[#191c22] hover:text-[#dfe3ea] md:inline-flex"
            >
              <GitHubMark />
              <span>Open GitHub</span>
            </a>

            <a
              href={RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden h-8 items-center gap-1.5 rounded-lg bg-[#cfd4dc] px-3 text-[12.5px] font-medium text-[#111317] transition-colors duration-150 hover:bg-[#dfe3e9] md:inline-flex"
            >
              <Download className="size-3.5 stroke-[1.75]" />
              <span>Download</span>
            </a>

            <button
              type="button"
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              onClick={() => setMenuOpen((prev) => !prev)}
              className="inline-flex size-8 items-center justify-center rounded-lg border border-white/[0.09] bg-[#14161a] text-[#b8bec9] md:hidden"
            >
              {menuOpen ? (
                <X className="size-4 stroke-[1.6]" />
              ) : (
                <Menu className="size-4 stroke-[1.6]" />
              )}
            </button>
          </div>
        </div>

        {menuOpen && (
          <div className="border-t border-white/[0.06] bg-[#0e0f12] px-5 py-4 md:hidden">
            <nav className="flex flex-col gap-1" aria-label="Mobile docs links">
              {LINKS.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  onClick={() => setMenuOpen(false)}
                  className="rounded-md px-2 py-2 text-[13.5px] text-[#989fa9] transition-colors hover:bg-white/[0.04] hover:text-[#d6dbe2]"
                >
                  {link.label}
                </Link>
              ))}
            </nav>

            <div className="mt-4 flex flex-col gap-2 border-t border-white/[0.06] pt-4">
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-white/[0.09] bg-[#14161a] px-3 text-[13px] font-medium text-[#c8cdd6]"
              >
                <GitHubMark />
                <span>Open GitHub</span>
              </a>
              <a
                href={RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[#cfd4dc] px-3 text-[13px] font-medium text-[#111317]"
              >
                <Download className="size-3.5 stroke-[1.75]" />
                <span>Download installer</span>
              </a>
            </div>
          </div>
        )}
      </header>

      <DocsSearchDialog
        open={searchOpen}
        onOpenChange={setSearchOpen}
        records={searchIndex}
      />
    </>
  );
}