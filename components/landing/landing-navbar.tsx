"use client";

import * as React from "react";
import Link from "next/link";
import { Download, Menu, X } from "lucide-react";
import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";

const GITHUB_URL = "https://github.com/brbrpatapimm/BitterAI";
const RELEASES_URL = "https://github.com/brbrpatapimm/BitterAI/releases/latest";

const NAV_LINKS = [
  { href: "#features", label: "Features" },
  { href: "#architecture", label: "Architecture" },
  { href: "#quick-start", label: "Quick start" },
  { href: "#benchmarks", label: "Benchmarks" },
  { href: "/docs", label: "Docs" },
] as const;

export function GitHubMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={cn("size-3.5 shrink-0", className)}
    >
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
  );
}

export function LandingNavbar() {
  const [menuOpen, setMenuOpen] = React.useState(false);

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.06] bg-[#0e0f12]/80 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 border-x border-white/[0.06] px-5 sm:px-6">
        <div className="flex items-center gap-8">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-[#d6dbe2] transition-opacity duration-150 hover:opacity-90"
          >
            <Logo variant="icon" size={20} className="opacity-90" />
            <span className="text-[14px] font-medium tracking-[-0.015em] text-[#d6dbe2]">
              Bitter AI
            </span>
          </Link>

          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-5 md:flex"
          >
            {NAV_LINKS.map((link) =>
              link.href.startsWith("/") ? (
                <Link
                  key={link.href}
                  href={link.href}
                  className="text-[13px] font-normal text-[#8d939f] transition-colors duration-150 hover:text-[#d6dbe2]"
                >
                  {link.label}
                </Link>
              ) : (
                <a
                  key={link.href}
                  href={link.href}
                  className="text-[13px] font-normal text-[#8d939f] transition-colors duration-150 hover:text-[#d6dbe2]"
                >
                  {link.label}
                </a>
              )
            )}
          </nav>
        </div>

        <div className="hidden items-center gap-2.5 md:flex">
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-8 items-center gap-2 rounded-lg border border-white/[0.09] bg-[#14161a] px-3 text-[12.5px] font-medium text-[#c8cdd6] transition-colors duration-150 hover:border-white/[0.16] hover:bg-[#191c22] hover:text-[#dfe3ea]"
          >
            <GitHubMark />
            <span>Open GitHub</span>
          </a>

          <a
            href={RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#cfd4dc] px-3 text-[12.5px] font-medium text-[#111317] transition-colors duration-150 hover:bg-[#dfe3e9]"
          >
            <Download className="size-3.5 stroke-[1.75]" />
            <span>Download</span>
          </a>
        </div>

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

      {menuOpen && (
        <div className="border-t border-white/[0.06] bg-[#0e0f12] px-6 py-4 md:hidden">
          <nav className="flex flex-col gap-1" aria-label="Mobile navigation">
            {NAV_LINKS.map((link) =>
              link.href.startsWith("/") ? (
                <Link
                  key={link.href}
                  href={link.href}
                  onClick={() => setMenuOpen(false)}
                  className="rounded-md px-2 py-2 text-[13.5px] text-[#989fa9] transition-colors hover:bg-white/[0.04] hover:text-[#d6dbe2]"
                >
                  {link.label}
                </Link>
              ) : (
                <a
                  key={link.href}
                  href={link.href}
                  onClick={() => setMenuOpen(false)}
                  className="rounded-md px-2 py-2 text-[13.5px] text-[#989fa9] transition-colors hover:bg-white/[0.04] hover:text-[#d6dbe2]"
                >
                  {link.label}
                </a>
              )
            )}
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
  );
}