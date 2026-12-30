import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowUpRight,
  BookOpen,
  Download,
  FileCheck2,
  History,
  KeyRound,
  Network,
  Search,
  ShieldCheck,
} from "lucide-react";
import { Logo } from "@/components/logo";
import {
  GitHubMark,
  LandingNavbar,
} from "@/components/landing/landing-navbar";
import { GraphiteWorkspace3D } from "@/components/landing/graphite-workspace-3d";
import { HeroGridAccent3D } from "@/components/landing/hero-grid-accent-3d";
import { QuickStartDocs } from "@/components/landing/docs-sections";

export const metadata: Metadata = {
  title: "Bitter AI — Windows desktop coding agent",
  description:
    "Open-source Windows desktop coding agent with undoable edits, faster local code search, checks before saving, and encrypted sign-in.",
};

const GITHUB_URL = "https://github.com/brbrpatapimm/BitterAI";
const RELEASES_URL = "https://github.com/brbrpatapimm/BitterAI/releases/latest";
const ISSUES_URL = "https://github.com/brbrpatapimm/BitterAI/issues";
const BLOB_MAIN = "https://github.com/brbrpatapimm/BitterAI/blob/main";

const HERO_BENEFITS = [
  { label: "Undo anytime", value: "Snapshot before every turn" },
  { label: "Faster lookup", value: "~31% quicker code indexing" },
  { label: "Local privacy", value: "Tokens encrypted on your PC" },
  { label: "Open source", value: "Free under MIT License" },
] as const;

const FEATURES = [
  {
    icon: History,
    title: "Safe edits with undo",
    description:
      "Every turn saves a snapshot first, so you can preview changes and undo without touching Git.",
  },
  {
    icon: Search,
    title: "Fast local code search",
    description:
      "Maps your project on disk for accurate context across TypeScript, Python, Rust, and Go.",
  },
  {
    icon: ShieldCheck,
    title: "Checks before done",
    description:
      "Runs your project checks and respects your rules before marking any task finished.",
  },
  {
    icon: Network,
    title: "Bring your own AI",
    description:
      "Connect local coding agents, API gateways, and external tools from one workspace.",
  },
  {
    icon: KeyRound,
    title: "Encrypted sign-in",
    description:
      "Login tokens are stored encrypted on your computer with a built-in sign-in window.",
  },
  {
    icon: FileCheck2,
    title: "Remembers your project",
    description:
      "Keeps track of edited files, passing checks, and preferences across turns.",
  },
] as const;

const WORKFLOW_STAGES = [
  { step: "01", title: "Plan", note: "Break down the change" },
  { step: "02", title: "Edit", note: "Update only what is needed" },
  { step: "03", title: "Review", note: "Inspect diffs and risks" },
  { step: "04", title: "Fix", note: "Resolve blocking issues" },
  { step: "05", title: "Verify", note: "Run your project checks" },
  { step: "06", title: "Approve", note: "Keep or undo cleanly" },
] as const;

const LIMITATIONS = [
  {
    title: "Windows 10/11 only",
    body: "The desktop installer, local automation, and built-in sign-in window target Windows 64-bit.",
  },
  {
    title: "Desktop app for local edits",
    body: "Browser sessions can chat, while editing files on your computer requires the desktop app.",
  },
  {
    title: "Optional local indexing",
    body: "Code search and memory use built-in SQLite when available and fall back smoothly if not.",
  },
] as const;

export default function LandingPage() {
  return (
    <div
      className="min-h-screen bg-[#0e0f12] text-[#c7cdd6] antialiased selection:bg-[#2a2f3a] selection:text-[#e3e7ee]"
      style={{
        backgroundImage:
          "radial-gradient(ellipse 75% 40% at 50% -6%, rgba(148, 163, 184, 0.06), transparent 72%)",
      }}
    >
      <LandingNavbar />

      <main className="mx-auto max-w-7xl border-x border-white/[0.06]">
        {/* Split 3D Hero — Graphite Monolith */}
        <section className="relative overflow-x-clip border-b border-white/[0.06]">
          <div className="px-5 pt-10 pb-8 sm:px-6 md:pt-12 md:pb-10 lg:px-8">
            <div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-10">
              <div className="relative z-10 lg:col-span-5">
                <Link
                  href="/docs/changelog"
                  className="inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-[#14161a] px-3 py-1 text-[11.5px] text-[#989fa9] transition-colors duration-150 hover:border-white/[0.16] hover:text-[#cfd4dc]"
                >
                  <span className="font-mono tabular-nums text-[#b8bec9]">
                    v0.16.0-beta.38
                  </span>
                  <span className="text-[#4e5460]">·</span>
                  <span>Windows</span>
                  <span className="text-[#4e5460]">·</span>
                  <span>MIT</span>
                </Link>

                <h1 className="mt-4 text-balance text-[32px] leading-[1.08] font-medium tracking-[-0.028em] text-[#d8dce3] sm:text-[40px] lg:text-[44px]">
                  Windows coding agent built for safe edits.
                </h1>

                <p className="mt-3.5 max-w-[28rem] text-[14.5px] leading-[23px] text-[#8f96a3]">
                  Edit your project locally, undo any turn, and check results before anything is marked done.
                </p>

                <div className="mt-6 flex flex-wrap items-center gap-2.5">
                  <a
                    href={RELEASES_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#cfd4dc] px-4 text-[13.5px] font-medium text-[#111317] transition-colors duration-150 hover:bg-[#dfe3e9]"
                  >
                    <Download className="size-4 stroke-[1.7]" />
                    <span>Download installer</span>
                  </a>

                  <a
                    href={GITHUB_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-10 items-center gap-2 rounded-lg border border-white/[0.1] bg-[#14161a] px-4 text-[13.5px] font-medium text-[#c5cbd4] transition-colors duration-150 hover:border-white/[0.18] hover:bg-[#191c22] hover:text-[#dfe3ea]"
                  >
                    <GitHubMark />
                    <span>Open GitHub</span>
                  </a>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#7c8391]">
                  <span>Free & open source</span>
                  <span className="text-[#3e4450]">·</span>
                  <span>Runs on your PC</span>
                  <span className="text-[#3e4450]">·</span>
                  <span>Windows 10/11</span>
                </div>
              </div>

              <div className="relative overflow-hidden sm:overflow-visible lg:col-span-7">
                <HeroGridAccent3D />
                <div className="relative z-10">
                  <GraphiteWorkspace3D />
                </div>
              </div>
            </div>
          </div>

          {/* Flush bottom benefit rail */}
          <div className="grid grid-cols-2 gap-px border-t border-white/[0.06] bg-white/[0.06] lg:grid-cols-4">
            {HERO_BENEFITS.map((item) => (
              <div key={item.label} className="bg-[#101216] px-5 py-3 lg:px-6">
                <div className="text-[10.5px] uppercase tracking-[0.05em] text-[#6d7583]">
                  {item.label}
                </div>
                <div className="mt-0.5 text-[13px] text-[#cfd4dc]">
                  {item.value}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Features */}
        <section id="features" className="border-b border-white/[0.06]">
          <div className="flex flex-col justify-between gap-3 border-b border-white/[0.06] px-5 py-6 sm:px-6 md:flex-row md:items-end lg:px-8">
            <div className="max-w-xl">
              <h2 className="text-[22px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[26px]">
                Built for everyday control
              </h2>
              <p className="mt-1.5 text-[14px] leading-[21px] text-[#8d94a0]">
                Local files, clear diffs, and checks you can trust.
              </p>
            </div>
            <Link
              href="/docs/overview"
              className="inline-flex shrink-0 items-center gap-1 text-[12.5px] text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
            >
              <span>Read overview</span>
              <ArrowUpRight className="size-3.5 stroke-[1.6]" />
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-px bg-white/[0.06] md:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((item, idx) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="bg-[#101216] p-5 transition-colors duration-150 hover:bg-[#14171d] lg:p-6"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="inline-flex size-8 items-center justify-center rounded-md border border-white/[0.08] bg-[#161920] text-[#a7aeb9]">
                      <Icon className="size-4 stroke-[1.55]" />
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-[#5f6674]">
                      0{idx + 1}
                    </span>
                  </div>
                  <h3 className="mt-3.5 text-[14.5px] font-medium text-[#d2d7df]">
                    {item.title}
                  </h3>
                  <p className="mt-1.5 text-[13px] leading-[20px] text-[#89909c]">
                    {item.description}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="border-b border-white/[0.06]">
          <div className="flex flex-col justify-between gap-3 border-b border-white/[0.06] px-5 py-6 sm:px-6 md:flex-row md:items-end lg:px-8">
            <div className="max-w-xl">
              <h2 className="text-[22px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[26px]">
                How it works
              </h2>
              <p className="mt-1.5 text-[14px] leading-[21px] text-[#8d94a0]">
                Every change moves through six clear steps before it reaches your branch.
              </p>
            </div>
            <Link
              href="/docs/architecture"
              className="inline-flex shrink-0 items-center gap-1 text-[12.5px] text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
            >
              <span>Technical architecture</span>
              <ArrowUpRight className="size-3.5 stroke-[1.6]" />
            </Link>
          </div>

          <div className="grid grid-cols-2 gap-px bg-white/[0.05] sm:grid-cols-3 lg:grid-cols-6">
            {WORKFLOW_STAGES.map((stage) => (
              <div key={stage.step} className="bg-[#0f1115] px-5 py-5">
                <div className="font-mono text-[10.5px] tabular-nums text-[#67707e]">
                  {stage.step}
                </div>
                <div className="mt-1.5 text-[14px] font-medium text-[#d2d7df]">
                  {stage.title}
                </div>
                <div className="mt-1 text-[12px] leading-[17px] text-[#828996]">
                  {stage.note}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Speed highlight */}
        <section id="speed" className="border-b border-white/[0.06]">
          <div className="flex flex-col justify-between gap-3 border-b border-white/[0.06] px-5 py-6 sm:px-6 md:flex-row md:items-end lg:px-8">
            <div className="max-w-xl">
              <h2 className="text-[22px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[26px]">
                Faster local indexing
              </h2>
              <p className="mt-1.5 text-[14px] leading-[21px] text-[#8d94a0]">
                Incremental updates cut wait time when scanning your codebase.
              </p>
            </div>
            <Link
              href="/docs/benchmarks"
              className="inline-flex shrink-0 items-center gap-1 text-[12.5px] text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
            >
              <span>Full benchmark report</span>
              <ArrowUpRight className="size-3.5 stroke-[1.6]" />
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-px bg-white/[0.06] lg:grid-cols-12">
            <div className="flex flex-col justify-center bg-[#101216] px-5 py-7 sm:px-6 lg:col-span-5 lg:px-8">
              <div className="text-[40px] leading-none font-medium tracking-[-0.03em] tabular-nums text-[#dfe3ea] sm:text-[48px]">
                ~31% faster
              </div>
              <p className="mt-2.5 max-w-sm text-[13.5px] leading-[21px] text-[#8a919e]">
                Code graph lookup dropped by 696 to 798 ms per run between v0.14.6 and v0.15.0 while keeping results unchanged.
              </p>
            </div>

            <div className="flex flex-col justify-center gap-5 bg-[#101216] px-5 py-7 sm:px-6 lg:col-span-7 lg:px-8">
              <div>
                <div className="flex items-center justify-between gap-2 text-[12.5px]">
                  <span className="text-[#8a919e]">v0.14.6 baseline</span>
                  <span className="font-mono tabular-nums text-[#8d94a0]">
                    2,281 – 2,478 ms
                  </span>
                </div>
                <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[#1a1d24]">
                  <div className="h-full w-full rounded-full bg-[#4a5160]" />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 text-[12.5px]">
                  <span className="font-medium text-[#d6dbe2]">
                    v0.15.0 incremental
                  </span>
                  <span className="font-mono tabular-nums text-[#d6dbe2]">
                    1,585 – 1,680 ms
                  </span>
                </div>
                <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[#1a1d24]">
                  <div className="h-full w-[69%] rounded-full bg-[#cfd4dc]" />
                </div>
              </div>

              <div className="border-t border-white/[0.05] pt-3 text-[11.5px] text-[#757c8a]">
                Startup runs, raw timings, and regression checks are published in the full benchmark report.
              </div>
            </div>
          </div>
        </section>

        {/* Get started */}
        <section
          id="get-started"
          className="border-b border-white/[0.06] px-5 py-8 sm:px-6 md:py-10 lg:px-8"
        >
          <div className="mb-5 flex flex-col justify-between gap-3 md:flex-row md:items-end">
            <div className="max-w-xl">
              <h2 className="text-[22px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[26px]">
                Get started
              </h2>
              <p className="mt-1.5 text-[14px] leading-[21px] text-[#8d94a0]">
                Install the Windows app, or clone the source and run it locally.
              </p>
            </div>
            <a
              href={RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 text-[12.5px] text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
            >
              <span>Latest release</span>
              <ArrowUpRight className="size-3.5 stroke-[1.6]" />
            </a>
          </div>

          <QuickStartDocs />
        </section>

        {/* Good to know */}
        <section className="border-b border-white/[0.06]">
          <div className="flex flex-col justify-between gap-3 border-b border-white/[0.06] px-5 py-5 sm:px-6 md:flex-row md:items-end lg:px-8">
            <h2 className="text-[20px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[22px]">
              Good to know
            </h2>
            <Link
              href="/docs/privacy"
              className="inline-flex shrink-0 items-center gap-1 text-[12.5px] text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
            >
              <span>Privacy & data flow</span>
              <ArrowUpRight className="size-3.5 stroke-[1.6]" />
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-px bg-white/[0.06] md:grid-cols-3">
            {LIMITATIONS.map((item) => (
              <div key={item.title} className="bg-[#101216] p-5 lg:p-6">
                <h3 className="text-[14px] font-medium text-[#d2d7df]">
                  {item.title}
                </h3>
                <p className="mt-1.5 text-[13px] leading-[20px] text-[#89909c]">
                  {item.body}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* Compact Docs Portal Band */}
        <section className="grid grid-cols-1 gap-px border-b border-white/[0.06] bg-white/[0.06] lg:grid-cols-12">
          <div className="bg-[#101216] px-5 py-6 sm:px-6 lg:col-span-7 lg:px-8">
            <h2 className="text-[18px] font-medium tracking-[-0.015em] text-[#d6dbe2]">
              Looking for technical docs?
            </h2>
            <p className="mt-1 text-[13px] leading-[20px] text-[#89909c]">
              Setup guides, folder layout, verification commands, and raw benchmark reports live in Docs.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 bg-[#101216] px-5 py-5 sm:px-6 lg:col-span-5 lg:justify-end lg:px-8">
            <div className="flex flex-wrap items-center gap-4 text-[12.5px] text-[#8e95a3]">
              <Link href="/docs/architecture" className="transition-colors hover:text-[#dfe3ea]">
                Architecture
              </Link>
              <Link href="/docs/benchmarks" className="transition-colors hover:text-[#dfe3ea]">
                Benchmarks
              </Link>
              <Link href="/docs/security" className="transition-colors hover:text-[#dfe3ea]">
                Security
              </Link>
            </div>
            <Link
              href="/docs"
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/[0.1] bg-[#14161a] px-3.5 text-[12.5px] font-medium text-[#d2d7df] transition-colors hover:border-white/[0.18] hover:bg-[#191c22]"
            >
              <BookOpen className="size-3.5 stroke-[1.6]" />
              <span>Open Docs</span>
            </Link>
          </div>
        </section>

        {/* Bottom CTA */}
        <section className="grid grid-cols-1 gap-px bg-white/[0.06] lg:grid-cols-12">
          <div className="flex flex-col justify-center bg-[#101216] px-5 py-7 sm:px-6 lg:col-span-7 lg:px-8">
            <h2 className="text-[20px] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[22px]">
              Run Bitter AI on Windows
            </h2>
            <p className="mt-1.5 max-w-xl text-[13.5px] text-[#8b929f]">
              Download the latest installer or browse the source code on GitHub.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 bg-[#101216] px-5 py-5 sm:px-6 lg:col-span-5 lg:justify-end lg:px-8">
            <a
              href={RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#cfd4dc] px-4 text-[13px] font-medium text-[#111317] transition-colors hover:bg-[#dfe3e9]"
            >
              <Download className="size-3.5 stroke-[1.75]" />
              <span>Download installer</span>
            </a>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/[0.1] bg-[#14161a] px-4 text-[13px] font-medium text-[#c5cbd4] transition-colors hover:border-white/[0.18] hover:text-[#dfe3ea]"
            >
              <GitHubMark />
              <span>Open GitHub</span>
            </a>
          </div>
        </section>
      </main>

      {/* Structured Architectural Footer */}
      <footer className="border-t border-white/[0.06]">
        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-px border-x border-white/[0.06] bg-white/[0.06] sm:grid-cols-3">
          <div className="flex flex-col justify-between gap-2 bg-[#0e0f12] px-5 py-5 text-[12px] text-[#787f8c] sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-center gap-2">
              <Logo variant="icon" size={16} className="opacity-80" />
              <span className="font-medium text-[#b5bcc8]">Bitter AI</span>
              <span className="text-[#4e5460]">·</span>
              <span className="font-mono tabular-nums">v0.16.0-beta.38</span>
            </div>
            <div className="text-[11.5px] text-[#6d7583]">
              Open-source Windows desktop coding agent (MIT).
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-[#0e0f12] px-5 py-5 text-[12px] text-[#838b99] sm:px-6">
            <Link href="/docs" className="transition-colors hover:text-[#dce0e7]">
              Docs
            </Link>
            <Link
              href="/docs/architecture"
              className="transition-colors hover:text-[#dce0e7]"
            >
              Architecture
            </Link>
            <Link
              href="/docs/benchmarks"
              className="transition-colors hover:text-[#dce0e7]"
            >
              Benchmarks
            </Link>
            <Link
              href="/docs/security"
              className="transition-colors hover:text-[#dce0e7]"
            >
              Security
            </Link>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-[#0e0f12] px-5 py-5 text-[12px] text-[#838b99] sm:justify-end sm:px-6 lg:px-8">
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
              href={`${BLOB_MAIN}/CHANGELOG.md`}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#dce0e7]"
            >
              Changelog
            </a>
            <a
              href={ISSUES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-[#dce0e7]"
            >
              Issues
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}