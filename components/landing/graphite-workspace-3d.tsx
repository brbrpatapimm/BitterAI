"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Bot,
  ChevronRight,
  Clock,
  Folder,
  Inbox,
  PanelRight,
  Plus,
  Puzzle,
  Search,
  Settings,
} from "lucide-react";
import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";

type ViewMode = "tilt" | "explode" | "front";
type PaneTab = "diff" | "terminal" | "graph";

interface SessionItem {
  id: string;
  workspace: string;
  title: string;
  prompt: string;
  reply: string;
  verifiedLabel: string;
  stepsCount: number;
  file: string;
  diff: Array<{ kind: "ctx" | "del" | "add"; text: string }>;
  command: string;
  output: string[];
  graphNodes: string;
  graphLsp: string;
}

const SESSIONS: SessionItem[] = [
  {
    id: "rate-limit",
    workspace: "api-service",
    title: "Add API rate limiter",
    prompt: "Add a sliding window limiter in src/limit.ts and run unit tests",
    reply:
      "Updated src/limit.ts with per-IP window limits and verified the Vitest suite.",
    verifiedLabel: "Verified · 4 tests passed",
    stepsCount: 5,
    file: "src/limit.ts",
    diff: [
      { kind: "ctx", text: "export function allowRequest(hits: number, max = 60) {" },
      { kind: "del", text: "- return true;" },
      { kind: "add", text: "+ const remaining = Math.max(0, max - hits - 1);" },
      { kind: "add", text: "+ return { allowed: hits < max, remaining };" },
      { kind: "ctx", text: "}" },
    ],
    command: "npx vitest run src/limit.test.ts",
    output: [
      "RUN  v5.1.2 C:/Projects/api-service",
      "✓ src/limit.test.ts (4 tests) 18ms",
      "Test Files  1 passed (1)",
    ],
    graphNodes: "142 files · 1,585 ms incremental build",
    graphLsp: "TypeScript, Python, Rust, Go",
  },
  {
    id: "pg-index",
    workspace: "supabase-db",
    title: "Optimize message index",
    prompt: "Inspect slow queries on messages and add a composite index",
    reply:
      "Added a concurrent composite index covering conversation_id and created_at.",
    verifiedLabel: "Verified · lint clean",
    stepsCount: 4,
    file: "migrations/004_idx.sql",
    diff: [
      { kind: "ctx", text: "-- Composite lookup for message feeds" },
      { kind: "add", text: "+ CREATE INDEX CONCURRENTLY idx_msg_conv" },
      { kind: "add", text: "+   ON public.messages (conversation_id, created_at DESC);" },
    ],
    command: "supabase db lint --local",
    output: [
      "Inspecting schema public...",
      "✓ No lint issues found (0 errors)",
      "Done in 1.1s · exit 0",
    ],
    graphNodes: "68 files · 64 tool variants matched",
    graphLsp: "SQL migration guard enabled",
  },
  {
    id: "oauth-vault",
    workspace: "desktop-shell",
    title: "Harden OAuth vault",
    prompt: "Verify PKCE S256 flow and AES-256-GCM token storage checks",
    reply:
      "Confirmed single-flight refresh, CSRF origin checks, and local vault sealing.",
    verifiedLabel: "Verified · 0 regressions",
    stepsCount: 6,
    file: "lib/oauth/vault.ts",
    diff: [
      { kind: "del", text: "- writePlainToken(serverId, accessToken);" },
      { kind: "add", text: "+ sealAesGcm(vaultKey, serverId, payload);" },
      { kind: "add", text: "+ verifyOriginHeader(req.headers);" },
    ],
    command: "npm test",
    output: [
      "> bitter-ai@0.16.0-beta.38 test",
      "✓ core regression + static hygiene passed",
      "0 circular imports · exit 0",
    ],
    graphNodes: "218 files · SQLite WAL active",
    graphLsp: "Rust (rust-analyzer) + TypeScript",
  },
];

const REST_ANGLES: Record<ViewMode, { rx: number; ry: number }> = {
  tilt: { rx: 9, ry: -13 },
  explode: { rx: 14, ry: -18 },
  front: { rx: 0, ry: 0 },
};

export function GraphiteWorkspace3D() {
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = React.useState<ViewMode>("tilt");
  const [activeId, setActiveId] = React.useState<string>(SESSIONS[0].id);
  const [paneTab, setPaneTab] = React.useState<PaneTab>("diff");
  const [angles, setAngles] = React.useState(REST_ANGLES.tilt);
  const [sheen, setSheen] = React.useState({ x: 38, y: 18 });

  const session = SESSIONS.find((s) => s.id === activeId) ?? SESSIONS[0];

  React.useEffect(() => {
    setAngles(REST_ANGLES[viewMode]);
  }, [viewMode]);

  const handleMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    if (viewMode === "front" || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    const base = REST_ANGLES[viewMode];
    setAngles({
      rx: Number((base.rx - y * 10).toFixed(2)),
      ry: Number((base.ry + x * 14).toFixed(2)),
    });
    setSheen({
      x: Math.round((x + 0.5) * 100),
      y: Math.round((y + 0.5) * 100),
    });
  };

  const handleMouseLeave = () => {
    setAngles(REST_ANGLES[viewMode]);
    setSheen({ x: 38, y: 18 });
  };

  return (
    <div className="w-full">
      <div
        ref={stageRef}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        className="relative py-4 [perspective:1200px]"
      >
        <div
          style={{
            transform: `rotateX(${angles.rx}deg) rotateY(${angles.ry}deg)`,
          }}
          className="relative mx-auto w-full transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] [transform-style:preserve-3d]"
        >
          {/* Back depth slab */}
          <div
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-0 rounded-xl border border-white/[0.045] bg-[#121418] shadow-[0_32px_68px_-28px_rgba(0,0,0,0.85)] transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
              viewMode === "explode"
                ? "[transform:translate3d(26px,22px,-56px)]"
                : viewMode === "front"
                  ? "[transform:translate3d(0px,0px,-8px)] opacity-0"
                  : "[transform:translate3d(14px,12px,-28px)]"
            )}
          />

          {/* Mid depth slab */}
          <div
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute inset-0 rounded-xl border border-white/[0.06] bg-[#15181d] transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
              viewMode === "explode"
                ? "[transform:translate3d(13px,11px,-28px)]"
                : viewMode === "front"
                  ? "[transform:translate3d(0px,0px,-4px)] opacity-0"
                  : "[transform:translate3d(7px,6px,-14px)]"
            )}
          />

          {/* Main Bitter AI Workspace Slab */}
          <div className="relative overflow-hidden rounded-xl border border-white/[0.09] bg-[#101215] shadow-[0_26px_54px_-24px_rgba(0,0,0,0.82),inset_0_1px_0_rgba(255,255,255,0.06)]">
            {/* Soft pointer-tracking graphite sheen */}
            {viewMode !== "front" && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-20 transition-opacity duration-300"
                style={{
                  background: `radial-gradient(460px circle at ${sheen.x}% ${sheen.y}%, rgba(214, 220, 232, 0.045), transparent 60%)`,
                }}
              />
            )}
            {/* Top chrome bar matching real Bitter AI desktop shell */}
            <div className="flex h-9 items-center justify-between border-b border-white/[0.065] bg-[#131519] px-3 text-[11px] select-none">
              <div className="flex min-w-0 items-center gap-2">
                <Logo variant="icon" size={14} className="opacity-85" />
                <span className="font-medium text-[#d2d7df]">Bitter AI</span>
                <span className="text-[#5d636e]">/</span>
                <span className="truncate font-mono text-[10.5px] text-[#858c98]">
                  {session.workspace}
                </span>
              </div>

              <div className="hidden items-center gap-1.5 sm:flex">
                <span className="inline-flex h-5 items-center gap-1 rounded border border-white/[0.08] bg-[#181b20] px-1.5 text-[10px] text-[#8a919d]">
                  <Search className="size-2.5 stroke-[1.6]" />
                  <span>Ctrl K</span>
                </span>
                <span className="inline-flex h-5 items-center gap-1 rounded border border-white/[0.08] bg-[#181b20] px-1.5 text-[10px] text-[#989fab]">
                  <PanelRight className="size-2.5 stroke-[1.6]" />
                  <span>Editor</span>
                </span>
                <Settings className="ml-0.5 size-3 stroke-[1.5] text-[#6d7481]" />
              </div>
            </div>

            {/* Workspace 2/3-pane body */}
            <div className="grid min-h-[296px] grid-cols-1 sm:grid-cols-[148px_minmax(0,1fr)]">
              {/* Left Sidebar */}
              <aside className="hidden flex-col justify-between border-r border-white/[0.065] bg-[#121418] p-2.5 text-[10.5px] text-[#8a919d] select-none sm:flex">
                <div>
                  <div className="space-y-0.5">
                    <div className="flex items-center justify-between rounded-md px-2 py-1 text-[#99a0ac]">
                      <span className="inline-flex items-center gap-1.5">
                        <Inbox className="size-3 stroke-[1.5] text-[#757c88]" />
                        <span>Inbox</span>
                      </span>
                      <span className="font-mono text-[9.5px] tabular-nums text-[#6d7481]">
                        4
                      </span>
                    </div>
                    <div className="flex items-center justify-between rounded-md px-2 py-1 text-[#99a0ac]">
                      <span className="inline-flex items-center gap-1.5">
                        <Bot className="size-3 stroke-[1.5] text-[#757c88]" />
                        <span>Agent Hub</span>
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono text-[9px] tabular-nums text-[#84b898]">
                        <span className="size-1.5 rounded-full bg-[#6da884]" />1
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[#8f96a2]">
                      <Clock className="size-3 stroke-[1.5] text-[#757c88]" />
                      <span>Automations</span>
                    </div>
                    <div className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[#8f96a2]">
                      <Puzzle className="size-3 stroke-[1.5] text-[#757c88]" />
                      <span>Extensions</span>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 rounded-md px-2 py-1 text-[#b7bdc8]">
                      <Plus className="size-3 stroke-[1.5] text-[#8a919d]" />
                      <span>New chat</span>
                    </div>
                  </div>

                  <div className="mt-3 border-t border-white/[0.06] pt-2.5">
                    <div className="mb-1 flex items-center justify-between px-2 text-[9.5px] text-[#6a717e]">
                      <span>Workspaces</span>
                      <Folder className="size-2.5 stroke-[1.5]" />
                    </div>

                    <div className="space-y-0.5">
                      {SESSIONS.map((item) => {
                        const isActive = item.id === session.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setActiveId(item.id)}
                            className={cn(
                              "flex w-full items-center rounded-md px-2 py-1 text-left text-[10px] transition-colors duration-150",
                              isActive
                                ? "bg-[#1d2027] font-medium text-[#d8dce3]"
                                : "text-[#838a96] hover:bg-white/[0.04] hover:text-[#bcc2cd]"
                            )}
                          >
                            <span className="truncate">{item.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 border-t border-white/[0.06] pt-2 text-[9.5px] text-[#7d8491]">
                  <span className="grid size-4 shrink-0 place-items-center rounded-full bg-[#22262e] text-[8.5px] text-[#c8cdd6]">
                    A
                  </span>
                  <span className="truncate">alex@studio.dev</span>
                </div>
              </aside>

              {/* Center Chat + Inline Diff/Terminal/Graph Card */}
              <section className="flex min-w-0 flex-col justify-between bg-[#0f1013] p-3">
                <div>
                  {/* Thread header */}
                  <div className="flex items-center justify-between border-b border-white/[0.06] pb-2 text-[10.5px]">
                    <span className="truncate font-medium text-[#cbd0d9]">
                      {session.title}
                    </span>
                    <span className="rounded border border-white/[0.08] bg-[#16181d] px-1.5 py-0.5 font-mono text-[9.5px] text-[#868d99]">
                      main
                    </span>
                  </div>

                  {/* Mobile session switch pills */}
                  <div className="mt-2 flex gap-1 overflow-x-auto sm:hidden">
                    {SESSIONS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setActiveId(item.id)}
                        className={cn(
                          "shrink-0 rounded px-2 py-0.5 text-[10px]",
                          item.id === session.id
                            ? "bg-[#1f222a] text-[#d6dbe2]"
                            : "text-[#7d8491]"
                        )}
                      >
                        {item.workspace}
                      </button>
                    ))}
                  </div>

                  {/* Conversation */}
                  <div className="mt-2.5 space-y-2 text-[10.5px]">
                    <div className="ml-auto max-w-[88%] rounded-lg border border-white/[0.07] bg-[#1a1d23] px-2.5 py-1.5 text-[#ccd1da]">
                      {session.prompt}
                    </div>

                    <div className="space-y-1.5 text-[#9ca2ae]">
                      <p className="leading-relaxed">{session.reply}</p>
                      <div className="flex flex-wrap items-center gap-2 text-[9.5px]">
                        <span className="inline-flex items-center rounded-full border border-[#5f9273]/30 bg-[#5f9273]/[0.09] px-2 py-0.5 text-[#8cb89d]">
                          {session.verifiedLabel}
                        </span>
                        <span className="inline-flex items-center gap-0.5 text-[#757c89]">
                          <span>{session.stepsCount} automated steps</span>
                          <ChevronRight className="size-2.5 stroke-[1.6]" />
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Tabbed inspection pane inside the workspace */}
                  <div className="mt-2.5 overflow-hidden rounded-lg border border-white/[0.07] bg-[#131519]">
                    <div className="flex items-center justify-between border-b border-white/[0.06] px-2 py-1">
                      <div className="flex items-center gap-1">
                        {(
                          [
                            ["diff", "Diff"],
                            ["terminal", "Terminal"],
                            ["graph", "Graph"],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setPaneTab(key)}
                            className={cn(
                              "rounded px-1.5 py-0.5 text-[9.5px] transition-colors",
                              paneTab === key
                                ? "bg-[#20242c] font-medium text-[#d6dbe2]"
                                : "text-[#7d8491] hover:text-[#b7bdc8]"
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <span className="truncate font-mono text-[9px] text-[#707784]">
                        {session.file}
                      </span>
                    </div>

                    <div className="min-h-[76px] p-2 font-mono text-[9.5px] leading-[1.55]">
                      <AnimatePresence mode="wait">
                        {paneTab === "diff" && (
                          <motion.div
                            key={`${session.id}-diff`}
                            initial={{ opacity: 0, y: 3 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -3 }}
                            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                            className="space-y-0.5"
                          >
                            {session.diff.map((line, i) => (
                              <div
                                key={i}
                                className={cn(
                                  "truncate rounded-sm px-1.5",
                                  line.kind === "add" &&
                                    "bg-[#5f9273]/[0.12] text-[#8db89d]",
                                  line.kind === "del" &&
                                    "bg-[#a86262]/[0.14] text-[#c99292]",
                                  line.kind === "ctx" && "text-[#7e8592]"
                                )}
                              >
                                {line.text}
                              </div>
                            ))}
                          </motion.div>
                        )}

                        {paneTab === "terminal" && (
                          <motion.div
                            key={`${session.id}-term`}
                            initial={{ opacity: 0, y: 3 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -3 }}
                            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                            className="space-y-0.5"
                          >
                            <div className="truncate text-[#c6cbd4]">
                              $ {session.command}
                            </div>
                            {session.output.map((line, i) => (
                              <div
                                key={i}
                                className={cn(
                                  "truncate",
                                  line.includes("✓") || line.includes("passed")
                                    ? "text-[#8db89d]"
                                    : "text-[#858c98]"
                                )}
                              >
                                {line}
                              </div>
                            ))}
                          </motion.div>
                        )}

                        {paneTab === "graph" && (
                          <motion.div
                            key={`${session.id}-graph`}
                            initial={{ opacity: 0, y: 3 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -3 }}
                            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                            className="space-y-1 text-[#8f96a2]"
                          >
                            <div className="text-[#c6cbd4]">
                              Local SQLite code graph
                            </div>
                            <div className="tabular-nums">{session.graphNodes}</div>
                            <div>LSP: {session.graphLsp}</div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                </div>

                {/* Floating Composer */}
                <div className="mt-2.5 rounded-lg border border-white/[0.08] bg-[#14161b] px-2.5 py-2">
                  <div className="text-[10px] text-[#6d7481]">
                    Queue message...
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[9px] text-[#8a919d]">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded border border-white/[0.07] bg-[#1a1d23] px-1.5 py-0.5">
                        Auto
                      </span>
                      <span className="rounded border border-white/[0.07] bg-[#1a1d23] px-1.5 py-0.5">
                        Plan
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="hidden text-[#757c88] sm:inline">
                        Balanced
                      </span>
                      <span className="rounded bg-[#cfd4dc] px-2 py-0.5 font-medium text-[#111317]">
                        Run
                      </span>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>

      {/* Quiet 3D view switcher */}
      <div className="mt-3 flex flex-col items-start gap-2.5 px-1 sm:flex-row sm:items-center sm:justify-between">
        <span className="text-[11.5px] text-[#6d7481]">
          Interactive preview — move cursor or click a session
        </span>
        <div className="inline-flex shrink-0 items-center rounded-lg border border-white/[0.07] bg-[#131519] p-0.5">
          {(
            [
              ["tilt", "3D tilt"],
              ["explode", "Layers"],
              ["front", "Front"],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => setViewMode(mode)}
              className={cn(
                "whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] transition-colors duration-150",
                viewMode === mode
                  ? "bg-[#22252d] font-medium text-[#d6dbe2]"
                  : "text-[#7d8491] hover:text-[#b7bdc8]"
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}