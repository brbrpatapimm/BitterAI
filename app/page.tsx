import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowUpRight,
  BookOpen,
  Cpu,
  Database,
  Download,
  FileCheck2,
  FileText,
  GitBranch,
  History,
  KeyRound,
  Layers,
  Lock,
  Network,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  Wrench,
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
    "Open-source Windows desktop coding agent with atomic checkpoints, local SQLite code indexing, multi-provider MCP routing, and verification gates.",
};

const GITHUB_URL = "https://github.com/brbrpatapimm/BitterAI";
const RELEASES_URL = "https://github.com/brbrpatapimm/BitterAI/releases/latest";
const ISSUES_URL = "https://github.com/brbrpatapimm/BitterAI/issues";
const BLOB_MAIN = "https://github.com/brbrpatapimm/BitterAI/blob/main";

const FEATURES = [
  {
    icon: History,
    title: "Checkpointed edits and rollback",
    description:
      "Writes files atomically with SHA verification, conflict detection, and per-turn checkpoints you can preview and undo before touching your branch.",
  },
  {
    icon: Database,
    title: "Local SQLite code indexing",
    description:
      "Builds an incremental SQLite code graph with TypeScript diagnostics and optional LSP presets for Python, Rust (rust-analyzer), and Go (gopls).",
  },
  {
    icon: ShieldCheck,
    title: "Pre-completion verification",
    description:
      "Enforces loop guards, explicit user edit constraints, and local verification runs before marking any coding task complete.",
  },
  {
    icon: Network,
    title: "Multi-provider and MCP routing",
    description:
      "Connects local CLI agents (Antigravity, Codex, Claude), OpenAI-compatible gateways, and MCP tool servers from a single workspace.",
  },
  {
    icon: KeyRound,
    title: "OAuth 2.0 and encrypted vault",
    description:
      "Built-in PKCE S256, dynamic client registration, and single-flight auto-refresh store tokens inside an AES-256-GCM local vault with an in-app sign-in window.",
  },
  {
    icon: FileCheck2,
    title: "Auto-synced session memory",
    description:
      "Maintains a per-conversation memory.md updated from modified files, passing checks, and explicit user preferences so context carries across turns.",
  },
];

const ARCHITECTURE_LAYERS = [
  {
    path: "app/api/**",
    title: "HTTP and streaming layer",
    description:
      "Auth resolution, desktop runtime gating, input validation, and JSON/SSE response wiring.",
  },
  {
    path: "lib/**",
    title: "Domain and orchestration",
    description:
      "Pure parsers, workflow state machines, SQLite stores, model failover routing, and staged multi-agent execution pipelines.",
  },
  {
    path: "src-tauri/src/**",
    title: "Native desktop runtime",
    description:
      "Tauri v2 (Rust) lifecycle, embedded Next.js bootstrap, FreeLLMAPI sidecar, and WebView2.",
  },
  {
    path: "components/**",
    title: "Workspace presentation",
    description:
      "Monochrome UI with WorkspaceShell, ChatPane, RightPanel, Monaco diffs, and Agent Hub.",
  },
];

const WORKFLOW_STAGES = [
  { step: "01", title: "Plan", note: "Optional architect and slice planner" },
  { step: "02", title: "Implement", note: "Scoped coder or parallel worktrees" },
  { step: "03", title: "Review", note: "Independent diff and risk check" },
  { step: "04", title: "Auto-fix", note: "Resolves blocking findings and fails" },
  { step: "05", title: "Verify", note: "Project gate checks before completion" },
  { step: "06", title: "Approve", note: "Serialized merge and safe discard" },
];

const BENCHMARKS = [
  {
    label: "Code graph command wall time",
    baseline: "2,281 – 2,478 ms",
    candidate: "1,585 – 1,680 ms",
    delta: "−696 to −798 ms",
    note: "Incremental SQLite graph speedup",
  },
  {
    label: "Initiative fixtures",
    baseline: "15 / 15",
    candidate: "15 / 15",
    delta: "Parity",
    note: "Deterministic parity across trials",
  },
  {
    label: "Token optimizer fixtures",
    baseline: "28 / 28",
    candidate: "28 / 28",
    delta: "Parity",
    note: "Profile checks verified",
  },
  {
    label: "Native API ready (median)",
    baseline: "2,902 ms",
    candidate: "2,893 ms",
    delta: "−9 ms",
    note: "Release Tauri binary smoke test (3 runs)",
  },
  {
    label: "Native page loaded (median)",
    baseline: "3,372 ms",
    candidate: "3,360 ms",
    delta: "−12 ms",
    note: "Clean desktop startup to first load",
  },
  {
    label: "Static hygiene & catalog",
    baseline: "0 circular · 64/64",
    candidate: "0 circular · 64/64",
    delta: "Verified",
    note: "Byte-for-byte catalog match",
  },
];

const PLATFORM_SPECS = [
  { label: "Target OS", value: "Windows 10/11 x64" },
  { label: "Installer", value: "Tauri v2 NSIS" },
  { label: "Storage", value: "Local SQLite WAL" },
  { label: "Vault", value: "AES-256-GCM + PKCE" },
  { label: "License", value: "MIT Open Source" },
] as const;

const LIMITATIONS = [
  {
    title: "Windows x64 target",
    body: "Desktop builds (NSIS), OS automation, and in-app OAuth target Windows x64; web sessions use a popup.",
  },
  {
    title: "Desktop runtime for local edits",
    body: "Direct filesystem edits and CLI or MCP execution require the desktop runtime. Browser-only sessions do not mutate host workspaces.",
  },
  {
    title: "Node.js built-in SQLite",
    body: "Code graph indexing, semantic search, and session memory rely on built-in node:sqlite and degrade gracefully when unavailable.",
  },
];

const DOC_LINKS = [
  {
    icon: Layers,
    title: "Architecture",
    file: "docs/ARCHITECTURE.md",
    description: "Modular monolith layout, workflow engine, and Tauri runtime.",
    href: "/docs/architecture",
    external: false,
  },
  {
    icon: Wrench,
    title: "Harness guide",
    file: "docs/CONTRIBUTING_HARNESS.md",
    description: "Evaluation harness rules and deterministic checks.",
    href: "/docs/harness",
    external: false,
  },
  {
    icon: Lock,
    title: "Privacy and data flow",
    file: "docs/PRIVACY-DATA-FLOW.md",
    description: "How local files, encrypted tokens, and provider calls move.",
    href: "/docs/privacy",
    external: false,
  },
  {
    icon: TerminalSquare,
    title: "Troubleshooting",
    file: "docs/TROUBLESHOOTING.md",
    description: "Common setup, Node version, sidecar, and build diagnostics.",
    href: "/docs/troubleshooting",
    external: false,
  },
  {
    icon: Cpu,
    title: "Benchmarks",
    file: "docs/benchmarks/v0.15.0-comparison.md",
    description: "Raw deterministic fixture parity and native desktop timings.",
    href: "/docs/benchmarks",
    external: false,
  },
  {
    icon: Sparkles,
    title: "Changelog",
    file: "CHANGELOG.md",
    description: "Release history up to v0.16.0-beta.38 and /goal.",
    href: "/docs/changelog",
    external: false,
  },
  {
    icon: GitBranch,
    title: "Contributing",
    file: "CONTRIBUTING.md",
    description: "Environment notes, PR expectations, and local checks.",
    href: "/docs/contributing",
    external: false,
  },
  {
    icon: ShieldCheck,
    title: "Security policy",
    file: "SECURITY.md",
    description: "Reporting vulnerabilities and local runtime security boundaries.",
    href: "/docs/security",
    external: false,
  },
  {
    icon: FileText,
    title: "MIT License",
    file: "LICENSE",
    description: "Open-source terms for using, modifying, and shipping Bitter AI.",
    href: `${BLOB_MAIN}/LICENSE`,
    external: true,
  },
];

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
                  <span>Windows x64</span>
                  <span className="text-[#4e5460]">·</span>
                  <span>MIT</span>
                </Link>

                <h1 className="mt-4 text-balance text-[32px] leading-[1.08] font-medium tracking-[-0.028em] text-[#d8dce3] sm:text-[40px] lg:text-[44px]">
                  Windows coding agent built for safe diffs.
                </h1>

                <p className="mt-3.5 max-w-[30rem] text-[14.5px] leading-[23px] text-[#8f96a3]">
                  Bitter AI edits repositories with atomic SHA checkpoints, local SQLite code indexing, and verification checks before completion.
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

                <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[11.5px] text-[#737a87]">
                  <span>Next.js 15 + React 19</span>
                  <span className="text-[#3e4450]">·</span>
                  <span>Tauri v2 (Rust)</span>
                  <span className="text-[#3e4450]">·</span>
                  <span>SQLite WAL</span>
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

          {/* Flush bottom hero telemetry rail */}
          <div className="grid grid-cols-2 gap-px border-t border-white/[0.06] bg-white/[0.06] lg:grid-cols-4">
            <div className="bg-[#101216] px-5 py-3 lg:px-6">
              <div className="text-[10.5px] uppercase tracking-[0.05em] text-[#6d7583]">
                Tool catalog
              </div>
              <div className="mt-0.5 font-mono text-[13px] tabular-nums text-[#cfd4dc]">
                64 / 64 variants verified
              </div>
            </div>
            <div className="bg-[#101216] px-5 py-3 lg:px-6">
              <div className="text-[10.5px] uppercase tracking-[0.05em] text-[#6d7583]">
                Code graph speedup
              </div>
              <div className="mt-0.5 font-mono text-[13px] tabular-nums text-[#cfd4dc]">
                1,585 – 1,680 ms wall time
              </div>
            </div>
            <div className="bg-[#101216] px-5 py-3 lg:px-6">
              <div className="text-[10.5px] uppercase tracking-[0.05em] text-[#6d7583]">
                Documentation
              </div>
              <div className="mt-0.5 font-mono text-[13px] tabular-nums text-[#cfd4dc]">
                9 static repo guides
              </div>
            </div>
            <div className="bg-[#101216] px-5 py-3 lg:px-6">
              <div className="text-[10.5px] uppercase tracking-[0.05em] text-[#6d7583]">
                Desktop startup
              </div>
              <div className="mt-0.5 font-mono text-[13px] tabular-nums text-[#cfd4dc]">
                2,893 ms API ready
              </div>
            </div>
          </div>
        </section>

        {/* Core Capabilities — Hairline Bento Matrix */}
        <section id="features" className="border-b border-white/[0.06]">
          <div className="flex flex-col justify-between gap-3 border-b border-white/[0.06] px-5 py-6 sm:px-6 md:flex-row md:items-end lg:px-8">
            <div className="max-w-xl">
              <h2 className="text-[22px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[26px]">
                Core capabilities
              </h2>
              <p className="mt-1.5 text-[14px] leading-[21px] text-[#8d94a0]">
                Designed around local control, transparent diffs, and repeatable checks rather than opaque edits.
              </p>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11.5px] text-[#78808e]">
              <span>06 modules</span>
              <span className="text-[#3e4450]">·</span>
              <Link
                href="/docs/overview"
                className="inline-flex items-center gap-1 text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
              >
                <span>Overview docs</span>
                <ArrowUpRight className="size-3.5 stroke-[1.6]" />
              </Link>
            </div>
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

        {/* Architecture Overview — Fused Layers + Workflow Pipeline */}
        <section id="architecture" className="border-b border-white/[0.06]">
          <div className="flex flex-col justify-between gap-3 border-b border-white/[0.06] px-5 py-6 sm:px-6 md:flex-row md:items-end lg:px-8">
            <div className="max-w-xl">
              <h2 className="text-[22px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[26px]">
                Architecture overview
              </h2>
              <p className="mt-1.5 text-[14px] leading-[21px] text-[#8d94a0]">
                A modular monolith separating HTTP wiring, pure domain orchestration, the Rust desktop shell, and the UI layer.
              </p>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11.5px] text-[#78808e]">
              <span>4 layers · 6 stages</span>
              <span className="text-[#3e4450]">·</span>
              <Link
                href="/docs/architecture"
                className="inline-flex items-center gap-1 text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
              >
                <span>Read spec</span>
                <ArrowUpRight className="size-3.5 stroke-[1.6]" />
              </Link>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-px bg-white/[0.06] md:grid-cols-2 lg:grid-cols-4">
            {ARCHITECTURE_LAYERS.map((layer) => (
              <div key={layer.path} className="bg-[#101216] p-5 lg:p-6">
                <div className="font-mono text-[11.5px] text-[#9ea6b3]">
                  {layer.path}
                </div>
                <h3 className="mt-2 text-[14px] font-medium text-[#d2d7df]">
                  {layer.title}
                </h3>
                <p className="mt-1.5 text-[12.5px] leading-[19px] text-[#868d99]">
                  {layer.description}
                </p>
              </div>
            ))}
          </div>

          <div className="border-t border-white/[0.06] bg-[#0e1014]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.05] px-5 py-3 sm:px-6 lg:px-8">
              <h3 className="text-[12.5px] font-medium text-[#cfd4dc]">
                Staged workflow engine
              </h3>
              <span className="font-mono text-[11px] text-[#737b89]">
                lib/workflow/
              </span>
            </div>

            <div className="grid grid-cols-2 gap-px bg-white/[0.05] sm:grid-cols-3 lg:grid-cols-6">
              {WORKFLOW_STAGES.map((stage) => (
                <div key={stage.step} className="bg-[#0f1115] px-4 py-3.5">
                  <div className="font-mono text-[10.5px] tabular-nums text-[#67707e]">
                    {stage.step}
                  </div>
                  <div className="mt-1 text-[13px] font-medium text-[#ccd1da]">
                    {stage.title}
                  </div>
                  <div className="mt-0.5 text-[11.5px] leading-[16px] text-[#7e8592]">
                    {stage.note}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Quick Start & Verification Docs */}
        <section
          id="quick-start"
          className="border-b border-white/[0.06] px-5 py-8 sm:px-6 md:py-10 lg:px-8"
        >
          <div className="mb-5 flex flex-col justify-between gap-3 md:flex-row md:items-end">
            <div className="max-w-xl">
              <h2 className="text-[22px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[26px]">
                Quick start and verification
              </h2>
              <p className="mt-1.5 text-[14px] leading-[21px] text-[#8d94a0]">
                Install the Windows x64 binary from GitHub Releases, or clone the repository and run verification scripts locally.
              </p>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11.5px] text-[#78808e]">
              <span>PowerShell 5.1+</span>
              <span className="text-[#3e4450]">·</span>
              <a
                href={RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
              >
                <span>Latest installer</span>
                <ArrowUpRight className="size-3.5 stroke-[1.6]" />
              </a>
            </div>
          </div>

          <QuickStartDocs />
        </section>

        {/* Benchmarks */}
        <section id="benchmarks" className="border-b border-white/[0.06]">
          <div className="flex flex-col justify-between gap-3 border-b border-white/[0.06] px-5 py-6 sm:px-6 md:flex-row md:items-end lg:px-8">
            <div className="max-w-xl">
              <h2 className="text-[22px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[26px]">
                Verification benchmarks
              </h2>
              <p className="mt-1.5 text-[14px] leading-[21px] text-[#8d94a0]">
                Deterministic fixture parity and native desktop smoke timings recorded from the v0.15.0 comparison report.
              </p>
            </div>
            <Link
              href="/docs/benchmarks"
              className="inline-flex items-center gap-1.5 text-[12.5px] text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
            >
              <span>Read full report</span>
              <ArrowUpRight className="size-3.5 stroke-[1.6]" />
            </Link>
          </div>

          <div className="bg-[#101216]">
            <div className="hidden md:block">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-white/[0.06] bg-[#13161b] text-[11.5px] uppercase tracking-[0.04em] text-[#7c8492]">
                  <tr>
                    <th className="px-6 py-2.5 font-medium">Measurement</th>
                    <th className="px-5 py-2.5 text-right font-medium">
                      Baseline (v0.14.6)
                    </th>
                    <th className="px-5 py-2.5 text-right font-medium">
                      Candidate (v0.15.0)
                    </th>
                    <th className="px-5 py-2.5 font-medium">Delta</th>
                    <th className="pl-6 pr-6 py-2.5 font-medium">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {BENCHMARKS.map((row) => (
                    <tr
                      key={row.label}
                      className="transition-colors hover:bg-white/[0.02]"
                    >
                      <td className="px-6 py-3 text-[#cdd2db]">{row.label}</td>
                      <td className="px-5 py-3 text-right font-mono text-[12px] tabular-nums text-[#858c99]">
                        {row.baseline}
                      </td>
                      <td className="px-5 py-3 text-right font-mono text-[12px] tabular-nums text-[#c5cbd4]">
                        {row.candidate}
                      </td>
                      <td className="px-5 py-3 font-mono text-[11.5px] tabular-nums">
                        <span className="inline-block rounded border border-white/[0.07] bg-[#15181f] px-2 py-0.5 text-[#a9b3c2]">
                          {row.delta}
                        </span>
                      </td>
                      <td className="pl-6 pr-6 py-3 text-[12px] text-[#7a818f]">
                        {row.note}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="divide-y divide-white/[0.06] md:hidden">
              {BENCHMARKS.map((row) => (
                <div key={row.label} className="space-y-2 p-4 text-[12.5px]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-medium text-[#d2d7df]">{row.label}</div>
                    <span className="shrink-0 rounded border border-white/[0.07] bg-[#15181f] px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-[#a9b3c2]">
                      {row.delta}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-[11.5px]">
                    <div>
                      <div className="text-[#727987]">Baseline</div>
                      <div className="mt-0.5 font-mono tabular-nums text-[#8e95a2]">
                        {row.baseline}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#727987]">Candidate</div>
                      <div className="mt-0.5 font-mono tabular-nums text-[#cbd0d9]">
                        {row.candidate}
                      </div>
                    </div>
                  </div>
                  <div className="text-[11.5px] text-[#7a818f]">{row.note}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-white/[0.05] bg-[#0f1115] px-5 py-2.5 text-[11.5px] text-[#737a87] sm:px-6 lg:px-8">
            Timings reflect local fixture runs and vary with cache state and machine load. Live provider-backed latency comparisons remain open pending benchmark credentials.
          </div>
        </section>

        {/* System Requirements & Limitations + Platform Matrix */}
        <section className="border-b border-white/[0.06]">
          <div className="flex flex-col justify-between gap-3 border-b border-white/[0.06] px-5 py-6 sm:px-6 md:flex-row md:items-end lg:px-8">
            <div className="max-w-xl">
              <h2 className="text-[22px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[26px]">
                Requirements and limitations
              </h2>
              <p className="mt-1.5 text-[14px] leading-[21px] text-[#8d94a0]">
                Clear boundaries of the current desktop release.
              </p>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11.5px] text-[#78808e]">
              <span>3 boundaries</span>
              <span className="text-[#3e4450]">·</span>
              <Link
                href="/docs/privacy"
                className="inline-flex items-center gap-1 text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
              >
                <span>Privacy &amp; data flow</span>
                <ArrowUpRight className="size-3.5 stroke-[1.6]" />
              </Link>
            </div>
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

          <div className="grid grid-cols-2 gap-px border-t border-white/[0.06] bg-white/[0.05] sm:grid-cols-3 lg:grid-cols-5">
            {PLATFORM_SPECS.map((spec) => (
              <div key={spec.label} className="bg-[#0f1115] px-5 py-3">
                <div className="text-[10.5px] uppercase tracking-[0.05em] text-[#6d7583]">
                  {spec.label}
                </div>
                <div className="mt-0.5 font-mono text-[12px] text-[#c5cbd4]">
                  {spec.value}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Documentation Cards — Flush Hairline Grid */}
        <section id="docs" className="border-b border-white/[0.06]">
          <div className="flex flex-col justify-between gap-3 border-b border-white/[0.06] px-5 py-6 sm:px-6 md:flex-row md:items-end lg:px-8">
            <div className="max-w-xl">
              <h2 className="text-[22px] leading-[1.2] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[26px]">
                Documentation
              </h2>
              <p className="mt-1.5 text-[14px] leading-[21px] text-[#8d94a0]">
                Reference manuals, harness guides, privacy notes, and release documentation hosted in the repository.
              </p>
            </div>
            <Link
              href="/docs"
              className="inline-flex shrink-0 items-center gap-1.5 text-[12.5px] text-[#a6aebc] transition-colors hover:text-[#dfe3ea]"
            >
              <BookOpen className="size-3.5 stroke-[1.6]" />
              <span>Open Docs Hub</span>
              <ArrowUpRight className="size-3.5 stroke-[1.6]" />
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-px bg-white/[0.06] md:grid-cols-2 lg:grid-cols-3">
            {DOC_LINKS.map((doc) => {
              const Icon = doc.icon;
              const cardClass =
                "group flex h-full flex-col justify-between bg-[#101216] p-5 transition-colors duration-150 hover:bg-[#14171d] lg:p-6";
              const inner = (
                <>
                  <div>
                    <div className="flex items-center justify-between gap-3">
                      <Icon className="size-4 stroke-[1.55] text-[#89909c] transition-colors group-hover:text-[#c7cdd6]" />
                      <ArrowUpRight className="size-3.5 stroke-[1.6] text-[#646b77] transition-colors group-hover:text-[#b8bec9]" />
                    </div>
                    <h3 className="mt-3 text-[14px] font-medium text-[#d2d7df]">
                      {doc.title}
                    </h3>
                    <p className="mt-1 text-[12.5px] leading-[19px] text-[#868d99]">
                      {doc.description}
                    </p>
                  </div>
                  <div className="mt-3.5 truncate border-t border-white/[0.05] pt-2.5 font-mono text-[11px] text-[#6d7482]">
                    {doc.file}
                  </div>
                </>
              );
              return doc.external ? (
                <a
                  key={doc.file}
                  href={doc.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cardClass}
                >
                  {inner}
                </a>
              ) : (
                <Link key={doc.file} href={doc.href} className={cardClass}>
                  {inner}
                </Link>
              );
            })}
          </div>
        </section>

        {/* Bottom CTA — Fused Architectural Band */}
        <section className="grid grid-cols-1 gap-px bg-white/[0.06] lg:grid-cols-12">
          <div className="flex flex-col justify-center bg-[#101216] px-5 py-7 sm:px-6 lg:col-span-7 lg:px-8">
            <h2 className="text-[20px] font-medium tracking-[-0.02em] text-[#d6dbe2] sm:text-[22px]">
              Run Bitter AI locally on Windows
            </h2>
            <p className="mt-1.5 max-w-xl text-[13.5px] text-[#8b929f]">
              Grab the latest NSIS installer or inspect the MIT source on GitHub.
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
              MIT-licensed Windows desktop coding agent.
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-[#0e0f12] px-5 py-5 text-[12px] text-[#838b99] sm:px-6">
            <Link href="/docs" className="transition-colors hover:text-[#dce0e7]">
              Docs Hub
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