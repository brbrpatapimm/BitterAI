"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, Check, Copy, Download, Terminal } from "lucide-react";
import { cn } from "@/lib/utils";

const RELEASES_URL = "https://github.com/brbrpatapimm/BitterAI/releases/latest";

const SOURCE_COMMANDS = [
  "git clone https://github.com/brbrpatapimm/BitterAI.git",
  "cd BitterAI",
  "npm ci",
  "npm run dev",
] as const;

const INSTALL_STEPS = [
  {
    step: "01",
    title: "Download",
    note: "Grab the latest Windows installer from GitHub Releases.",
  },
  {
    step: "02",
    title: "Install",
    note: "Run the setup file on Windows 10 or 11 (64-bit).",
  },
  {
    step: "03",
    title: "Connect",
    note: "Sign in or link your preferred AI provider, then open a folder.",
  },
] as const;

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
  const snippet = SOURCE_COMMANDS.join("\n");

  return (
    <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-white/[0.07] bg-white/[0.06] lg:grid-cols-12">
      <div className="flex flex-col justify-between bg-[#101216] p-5 lg:col-span-7 lg:p-6">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[14.5px] font-medium text-[#d6dbe2]">
              Windows installer
            </h3>
            <span className="text-[11.5px] text-[#7a8290]">Recommended</span>
          </div>
          <p className="mt-1.5 text-[13px] leading-[20px] text-[#8a919e]">
            Fastest way to use Bitter AI on your computer without setting up build tools.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-white/[0.06] bg-white/[0.05] sm:grid-cols-3">
            {INSTALL_STEPS.map((item) => (
              <div key={item.step} className="bg-[#0d0f13] p-3.5">
                <div className="font-mono text-[10.5px] tabular-nums text-[#67707e]">
                  {item.step}
                </div>
                <div className="mt-1 text-[13px] font-medium text-[#cdd2db]">
                  {item.title}
                </div>
                <p className="mt-0.5 text-[11.5px] leading-[17px] text-[#7f8694]">
                  {item.note}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <a
            href={RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#cfd4dc] px-4 text-[13px] font-medium text-[#111317] transition-colors hover:bg-[#dfe3e9]"
          >
            <Download className="size-3.5 stroke-[1.75]" />
            <span>Download for Windows</span>
          </a>
          <Link
            href="/docs/troubleshooting"
            className="inline-flex items-center gap-1 text-[12.5px] text-[#9ea6b4] transition-colors hover:text-[#dce0e7]"
          >
            <span>Need help installing?</span>
            <ArrowUpRight className="size-3.5 stroke-[1.6]" />
          </Link>
        </div>
      </div>

      <div className="flex flex-col justify-between bg-[#101216] p-5 lg:col-span-5 lg:p-6">
        <div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[14px] font-medium text-[#d2d7df]">
              <Terminal className="size-4 stroke-[1.5] text-[#838a96]" />
              <span>Run from source</span>
            </div>
            <CopyButton value={snippet} label="Copy" />
          </div>
          <p className="mt-1.5 text-[12.5px] text-[#8a909c]">
            Prefer running the code yourself? Clone the repo and start locally.
          </p>

          <div className="mt-3.5 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#0b0d10] p-3.5 font-mono text-[12px] leading-[1.75] text-[#c3c9d3]">
            {SOURCE_COMMANDS.map((line) => (
              <div key={line} className="whitespace-pre">
                <span className="mr-2 select-none text-[#5d6370]">$</span>
                {line}
              </div>
            ))}
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-white/[0.05] pt-3 text-[12px] text-[#838b99]">
          <span>Desktop builds and test commands</span>
          <Link
            href="/docs"
            className="inline-flex items-center gap-1 text-[#aeb6c3] transition-colors hover:text-[#e1e5ec]"
          >
            <span>Open Docs</span>
            <ArrowUpRight className="size-3 stroke-[1.6]" />
          </Link>
        </div>
      </div>
    </div>
  );
}
