import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/logo";
import { GitHubMark } from "@/components/landing/landing-navbar";
import { DocsNavbar } from "@/components/docs/docs-navbar";
import {
  APP_VERSION,
  BLOB_MAIN_URL,
  GITHUB_URL,
  ISSUES_URL,
  RELEASES_URL,
} from "@/lib/docs/catalog";
import { loadDocsSearchIndex } from "@/lib/docs/loader";

export const metadata: Metadata = {
  title: {
    default: "Documentation — Bitter AI",
    template: "%s — Bitter AI Docs",
  },
  description:
    "Open-source documentation for Bitter AI: quick start, architecture, benchmarks, privacy & data flow, harness guide, and security policy.",
};

export default async function DocsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const searchIndex = await loadDocsSearchIndex();

  return (
    <div className="flex min-h-screen flex-col bg-[#0e0f12] text-[#c7cdd6] antialiased selection:bg-[#2a2f3a] selection:text-[#e3e7ee]">
      <DocsNavbar searchIndex={searchIndex} />
      <main className="flex-1">{children}</main>

      <footer className="border-t border-white/[0.06]">
        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-px border-x border-white/[0.06] bg-white/[0.06] sm:grid-cols-3">
          <div className="flex flex-col justify-between gap-2 bg-[#0e0f12] px-5 py-4 text-[12px] text-[#787f8c] sm:px-6">
            <div className="flex flex-wrap items-center gap-2">
              <Logo variant="icon" size={15} className="opacity-80" />
              <span className="font-medium text-[#b5bcc8]">Bitter AI</span>
              <span className="text-[#4e5460]">·</span>
              <span className="font-mono tabular-nums">{APP_VERSION}</span>
            </div>
            <div className="text-[11.5px] text-[#6d7583]">
              MIT-licensed Windows desktop coding agent.
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-[#0e0f12] px-5 py-4 text-[12px] text-[#838b99] sm:px-6">
            <Link href="/" className="transition-colors hover:text-[#dce0e7]">
              Home
            </Link>
            <Link
              href="/docs"
              className="transition-colors hover:text-[#dce0e7]"
            >
              Docs Hub
            </Link>
            <Link
              href="/docs/architecture"
              className="transition-colors hover:text-[#dce0e7]"
            >
              Architecture
            </Link>
            <Link
              href="/docs/security"
              className="transition-colors hover:text-[#dce0e7]"
            >
              Security
            </Link>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-[#0e0f12] px-5 py-4 text-[12px] text-[#838b99] sm:justify-end sm:px-6">
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 transition-colors hover:text-[#dce0e7]"
            >
              <GitHubMark className="size-3" />
              <span>GitHub</span>
            </a>
            <a
              href={RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#dce0e7]"
            >
              Releases
            </a>
            <a
              href={ISSUES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#dce0e7]"
            >
              Issues
            </a>
            <a
              href={`${BLOB_MAIN_URL}/LICENSE`}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#dce0e7]"
            >
              License
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}