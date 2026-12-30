"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Copy, Cpu, Terminal } from "lucide-react";
import { cn } from "@/lib/utils";

const INSTALL_TABS = {
  source: {
    label: "Build from source",
    note: "Run locally on Windows with Node.js 26+ and PowerShell.",
    commands: [
      "git clone https://github.com/brbrpatapimm/BitterAI.git",
      "cd BitterAI",
      "Copy-Item .env.example .env.local",
      "npm ci",
      "npm --prefix packages/cli ci",
      "npm run build:cli",
      "npm run dev",
    ],
  },
  desktop: {
    label: "Native desktop shell",
    note: "Compile or launch the Tauri v2 desktop window with Rust installed.",
    commands: [
      "rustup update stable",
      "npm ci",
      "npm run tauri:dev",
      "# Production Windows NSIS installer",
      "npm run tauri:build",
    ],
  },
} as const;

type InstallTab = keyof typeof INSTALL_TABS;

const PREREQUISITES = [
  { label: "OS target", value: "Windows 10/11 x64" },
  { label: "Runtime", value: "Node.js 26+ (node:sqlite)" },
  { label: "Desktop shell", value: "Rust stable + WebView2" },
  { label: "Config", value: "Optional .env.local" },
] as const;

const VERIFICATION_COMMANDS = [
  {
    cmd: "npm run lint",
    desc: "ESLint hygiene across app, components, and lib",
  },
  {
    cmd: "npm exec -- next typegen; npm exec -- tsc --noEmit",
    desc: "Route generation and strict TypeScript check",
  },
  {
    cmd: "npm test",
    desc: "Core regression suite and static hygiene guards",
  },
  {
    cmd: "npm run test:unit",
    desc: "Full Vitest unit test suite",
  },
  {
    cmd: "npm run eval:arena",
    desc: "Deterministic harness evaluation scenarios",
  },
  {
    cmd: "npm run test:optimizer",
    desc: "Token-optimizer profile assertions",
  },
  {
    cmd: "npm run eval:initiative",
    desc: "Initiative and prompt-hygiene checks",
  },
];

function CopyButton({
  value,
  label = "Copy",
  className,
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = React.useState(false);

  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard?.writeText(value);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#181b21] px-2.5 py-1 text-[11px] text-[#a6adb8] transition-colors duration-150 hover:border-white/[0.15] hover:text-[#d6dbe2]",
        className
      )}
    >
      {copied ? (
        <>
          <Check className="size-3 stroke-[1.7] text-[#83b094]" />
          <span className="text-[#83b094]">Copied</span>
        </>
      ) : (
        <>
          <Copy className="size-3 stroke-[1.6]" />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}

export function QuickStartDocs() {
  const [tab, setTab] = React.useState<InstallTab>("source");
  const current = INSTALL_TABS[tab];
  const fullSnippet = current.commands.join("\n");

  return (
    <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-white/[0.07] bg-white/[0.06] lg:grid-cols-12">
      <div className="flex flex-col justify-between bg-[#101216] p-5 lg:col-span-6">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center rounded-lg border border-white/[0.07] bg-[#0c0d10] p-0.5">
              {(Object.keys(INSTALL_TABS) as InstallTab[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={cn(
                    "rounded-md px-3 py-1 text-[12px] transition-colors duration-150",
                    tab === key
                      ? "bg-[#1d2027] font-medium text-[#d6dbe2]"
                      : "text-[#838a96] hover:text-[#bfc5d0]"
                  )}
                >
                  {INSTALL_TABS[key].label}
                </button>
              ))}
            </div>
            <CopyButton value={fullSnippet} label="Copy snippet" />
          </div>

          <p className="mt-2.5 text-[12.5px] text-[#8c929e]">{current.note}</p>

          <div className="mt-3.5 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#0b0d10] p-3.5 font-mono text-[12px] leading-[1.7] text-[#c3c9d3]">
            {current.commands.map((line, i) => (
              <div
                key={`${tab}-${i}`}
                className={cn(
                  "whitespace-pre",
                  line.startsWith("#") ? "text-[#6c7380]" : "text-[#c3c9d3]"
                )}
              >
                {line.startsWith("#") ? (
                  line
                ) : (
                  <>
                    <span className="mr-2 select-none text-[#5d6370]">$</span>
                    {line}
                  </>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="mt-4 space-y-3">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-[#757d8a]">
            <Cpu className="size-3.5 stroke-[1.6]" />
            <span>Environment prerequisites</span>
          </div>
          <div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-white/[0.06] bg-white/[0.05] sm:grid-cols-2">
            {PREREQUISITES.map((item) => (
              <div key={item.label} className="bg-[#0d0f13] px-3 py-2">
                <div className="text-[10.5px] uppercase tracking-[0.04em] text-[#6d7583]">
                  {item.label}
                </div>
                <div className="mt-0.5 font-mono text-[11.5px] text-[#c4cad4]">
                  {item.value}
                </div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.05] pt-3 text-[12px] text-[#838b99]">
            <span>Hit a setup issue?</span>
            <div className="flex items-center gap-4">
              <Link
                href="/docs/troubleshooting"
                className="inline-flex items-center gap-1 text-[#aeb6c3] transition-colors hover:text-[#e1e5ec]"
              >
                <span>Troubleshooting</span>
                <ArrowUpRight className="size-3 stroke-[1.6]" />
              </Link>
              <Link
                href="/docs/overview"
                className="inline-flex items-center gap-1 text-[#aeb6c3] transition-colors hover:text-[#e1e5ec]"
              >
                <span>Full setup guide</span>
                <ArrowUpRight className="size-3 stroke-[1.6]" />
              </Link>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-col bg-[#101216] p-5 lg:col-span-6">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13.5px] font-medium text-[#d2d7df]">
            <Terminal className="size-4 stroke-[1.5] text-[#838a96]" />
            <span>Verification commands</span>
          </div>
          <span className="font-mono text-[11px] tabular-nums text-[#6d7583]">
            {VERIFICATION_COMMANDS.length} scripts
          </span>
        </div>
        <p className="mt-1.5 text-[12.5px] text-[#8a909c]">
          Every change can be gated locally with the repository scripts below.
        </p>

        <div className="mt-3.5 divide-y divide-white/[0.05] overflow-hidden rounded-lg border border-white/[0.06] bg-[#0b0d10]">
          {VERIFICATION_COMMANDS.map((item) => (
            <div
              key={item.cmd}
              className="flex items-start justify-between gap-3 px-3.5 py-2.5 sm:items-center"
            >
              <div className="min-w-0">
                <div className="break-words font-mono text-[11.5px] leading-[17px] text-[#c5cbd4]">
                  {item.cmd}
                </div>
                <div className="mt-0.5 text-[11px] leading-[16px] text-[#777e8b]">
                  {item.desc}
                </div>
              </div>
              <CopyButton value={item.cmd} label="Copy" className="shrink-0" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}