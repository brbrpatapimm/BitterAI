import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractFallbackToolCalls } from "@/lib/stream-guard/xml-parser";
import { captureSessionMemoryFromTurn } from "@/lib/session-memory/capture";
import { projectSessionMemoryForTurn } from "@/lib/session-memory/projector";
import { applySessionMemoryOps, readSessionMemory } from "@/lib/session-memory/store";
import { buildDynamicSessionDocsBlock, MAX_DYNAMIC_DOCS_CONTEXT_CHARS, writeSessionDoc } from "@/lib/session-docs";
import { MAX_SESSION_MEMORY_PROJECTION_CHARS } from "@/lib/session-memory/types";
import {
  classifyTurnTaskKind,
  evaluateCanonicalTurnOutcome,
  formatOutcomeStatusLabel,
  reconcileFinalReplyWithOutcome,
} from "@/lib/chat/turn-outcome/decision";
import {
  analyzeShellMutationVsVerification,
  buildPersistedTurnOutcome,
} from "@/lib/chat/turn-outcome/persist-helper";
import { handleMcpTool } from "@/lib/chat/tools/mcp-tools";
import { recordLocalSessionMessage, readLocalSession } from "@/lib/local-sessions";
import { compactToolItemsForDb } from "@/lib/model-failover";
import type { AgentToolItem } from "@/lib/types";
import type { ToolTurnState } from "@/lib/chat/tools/context";
import type { TurnRunProgress } from "@/lib/chat/turn-progress";

function makeToolTurn(overrides: Partial<ToolTurnState> = {}): ToolTurnState {
  return {
    currentLocalCwd: process.cwd(),
    assistantText: "Done.",
    modelUsed: "antigravity::gemini-helium-high",
    hadFileEdits: false,
    hadEditAttempt: false,
    hadDeepResearch: false,
    hadDesktopControl: false,
    hadSessionDocWrite: false,
    hadCheckpointConflict: false,
    hadPreEditVerificationFailure: false,
    failedEditAttempts: 0,
    blockedByPolicyCount: 0,
    consecutivePostEditTestFailures: 0,
    unrecoveredLoopBreaker: false,
    unrecoveredStuckDetector: false,
    unrecoveredTestStuckDetector: false,
    tournamentEscalationSuggested: false,
    turnEmittedInteractivePlan: false,
    currentPlanSteps: [],
    verification: { status: "pending" },
    verificationEvidence: null,
    ...overrides,
  } as ToolTurnState;
}

function makeTurnProgress(overrides: Partial<TurnRunProgress> = {}): TurnRunProgress {
  return {
    exitedByLimit: false,
    exitedByLoopBreaker: false,
    pendingUserInsert: null,
    savedMsg: null,
    fallbackFrom: null,
    toolCallsExecutedInRound: 0,
    ...overrides,
  } as TurnRunProgress;
}

describe("v0.16.0-beta.37 SuperBot audit regression fixes (Bugs #1-#6)", () => {
  let tmpRoot = "";
  let dataDir = "";

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-beta37-audit-"));
    dataDir = path.join(tmpRoot, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    process.env.BITTER_DATA_DIR = dataDir;
    process.env.BITTER_SESSION_MEMORY = "1";
  });

  afterEach(() => {
    delete process.env.BITTER_DATA_DIR;
    delete process.env.BITTER_SESSION_MEMORY;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("Bug #1: strips leaked </replacement>, </target>, and stacked control tags without harming real HTML/XML", () => {
    const leakedEdit = [
      "<function=edit_file>",
      "<parameter=path>Dockerfile</parameter>",
      "<parameter=target>COPY src ./src</target></parameter>",
      "<parameter=replacement>COPY src ./src\nCOPY assets ./assets\n</replacement></parameter>",
      "</function>",
    ].join("\n");

    const calls = extractFallbackToolCalls(leakedEdit, (i) => `tc_${i}`);
    expect(calls).toHaveLength(1);
    const parsed = JSON.parse(calls[0].arguments) as Record<string, string>;
    expect(parsed.path).toBe("Dockerfile");
    expect(parsed.target).toBe("COPY src ./src");
    expect(parsed.replacement).toBe("COPY src ./src\nCOPY assets ./assets");
    expect(parsed.replacement).not.toContain("</replacement>");

    // Inline closing tag on the same line (no leading newline)
    const inlineLeak = [
      "<function=edit_file>",
      "<parameter=path>Dockerfile</parameter>",
      "<parameter=target>COPY src ./src</parameter>",
      "<parameter=replacement>COPY assets ./assets</replacement></parameter>",
      "</function>",
    ].join("\n");
    const inlineParsed = JSON.parse(extractFallbackToolCalls(inlineLeak, (i) => `in_${i}`)[0].arguments) as Record<string, string>;
    expect(inlineParsed.replacement).toBe("COPY assets ./assets");

    // Unclosed remainder parameter with leaked </replacement>
    const unclosedLeak = [
      "<function=edit_file>",
      "<parameter=path>Dockerfile</parameter>",
      "<parameter=target>COPY src ./src</parameter>",
      "<parameter=replacement>COPY assets ./assets\n</replacement>",
      "</function>",
    ].join("\n");
    const unclosedParsed = JSON.parse(extractFallbackToolCalls(unclosedLeak, (i) => `un_${i}`)[0].arguments) as Record<string, string>;
    expect(unclosedParsed.replacement).toBe("COPY assets ./assets");

    // Legitimate XML/HTML containing opening <content> or <script> MUST NOT be stripped
    const legitHtml = [
      "<function=write_file>",
      "<parameter=path>index.html</parameter>",
      "<parameter=content><content>Hello</content></parameter>",
      "</function>",
    ].join("\n");
    const htmlParsed = JSON.parse(extractFallbackToolCalls(legitHtml, (i) => `html_${i}`)[0].arguments) as Record<string, string>;
    expect(htmlParsed.content).toBe("<content>Hello</content>");

    const legitScript = [
      "<function=write_file>",
      "<parameter=path>page.html</parameter>",
      "<parameter=script><script>alert(1)</script></parameter>",
      "</function>",
    ].join("\n");
    const scriptParsed = JSON.parse(extractFallbackToolCalls(legitScript, (i) => `sc_${i}`)[0].arguments) as Record<string, string>;
    expect(scriptParsed.script).toBe("<script>alert(1)</script>");

    // Review Finding #2: unclosed <parameter=content> containing real <content>...</content> MUST NOT be truncated
    const unclosedLegitXml = [
      "<function=write_file>",
      "<parameter=path>doc.xml</parameter>",
      "<parameter=content><content>Hello</content>",
      "</function>",
    ].join("\n");
    const unclosedXmlParsed = JSON.parse(
      extractFallbackToolCalls(unclosedLegitXml, (i) => `ux_${i}`)[0].arguments
    ) as Record<string, string>;
    expect(unclosedXmlParsed.content).toBe("<content>Hello</content>");

    // Review Finding #3: PascalCase MSBuild/JSX </Target> inside partial target MUST NOT be stripped
    const msbuildPartial = [
      "<function=edit_file>",
      "<parameter=path>App.csproj</parameter>",
      '<parameter=target>\n    <Exec Command="npm test" />\n  </Target>\n</parameter>',
      '<parameter=replacement>\n    <Exec Command="npm run check" />\n  </Target>\n</parameter>',
      "</function>",
    ].join("\n");
    const msbuildParsed = JSON.parse(
      extractFallbackToolCalls(msbuildPartial, (i) => `ms_${i}`)[0].arguments
    ) as Record<string, string>;
    expect(msbuildParsed.target).toContain("</Target>");
    expect(msbuildParsed.replacement).toContain("</Target>");
  });

  it("Bug #2: projector prioritizes newest entries over stale E1, formal verify:test supersedes verify:command, and dynamic docs reserve budget", () => {
    const scope = { ownerId: "owner-b2", workspaceId: "ws-b2", conversationId: "conv-b2" };

    // Turn 1: fallback verify:command creates E1
    captureSessionMemoryFromTurn({
      scope,
      rawUserMessage: "check repo",
      turnId: "t1",
      autoMemoryEnabled: true,
      executedCommands: [{ command: "npm run check", exitCode: 0 }],
      baseDataDir: dataDir,
    });

    // Turn 2: formal verify:test passes -> must supersede stale verify:command
    captureSessionMemoryFromTurn({
      scope,
      rawUserMessage: "fix and test",
      turnId: "t2",
      autoMemoryEnabled: true,
      modifiedFiles: ["src/ui.js", "tests/ui.test.js"],
      verificationEvidence: {
        kind: "test",
        status: "passed",
        exitCode: 0,
        command: "npm test",
        ranAt: new Date().toISOString(),
      },
      executedCommands: [{ command: "git commit -m 'fix: ui'", exitCode: 0 }],
      baseDataDir: dataDir,
    });

    const snap = readSessionMemory(scope, dataDir).snapshot!;
    const active = snap.entries.filter((e) => e.status === "active");
    expect(active.some((e) => e.topicKey === "verify:command")).toBe(false);
    expect(active.some((e) => e.topicKey === "verify:test")).toBe(true);
    expect(active.some((e) => e.topicKey === "session:files-modified")).toBe(true);
    expect(active.some((e) => e.topicKey === "session:vcs")).toBe(true);

    // Explicitly add an older & newer fact at same priority to verify newest wins under tight budget
    applySessionMemoryOps({
      scope,
      origin: "manual",
      nowIso: "2026-12-28T10:00:00.000Z",
      operations: [{ type: "add", kind: "note", topicKey: "old-note", value: "OLD_NOTE " + "a".repeat(80) }],
      baseDataDir: dataDir,
    });
    applySessionMemoryOps({
      scope,
      origin: "manual",
      nowIso: "2026-12-28T20:00:00.000Z",
      operations: [{ type: "add", kind: "note", topicKey: "new-note", value: "NEW_NOTE " + "b".repeat(80) }],
      baseDataDir: dataDir,
    });

    // Dynamic docs capped with reserved headroom leaves full MAX_SESSION_MEMORY_PROJECTION_CHARS
    writeSessionDoc("conv-b2", "task", "T ".repeat(400), dataDir);
    writeSessionDoc("conv-b2", "plan", "P ".repeat(400), dataDir);
    const dynamicDocsCap = MAX_DYNAMIC_DOCS_CONTEXT_CHARS - MAX_SESSION_MEMORY_PROJECTION_CHARS - 2;
    const dynamicBlock = buildDynamicSessionDocsBlock("conv-b2", dataDir, dynamicDocsCap);
    expect(dynamicBlock.length).toBeLessThanOrEqual(dynamicDocsCap);

    const proj = projectSessionMemoryForTurn({
      scope,
      turnId: "t3",
      existingDynamicDocsBlock: dynamicBlock,
      maxDynamicBudgetChars: MAX_DYNAMIC_DOCS_CONTEXT_CHARS,
      baseDataDir: dataDir,
    });
    expect(proj.block.length).toBeLessThanOrEqual(MAX_SESSION_MEMORY_PROJECTION_CHARS);
    expect(dynamicBlock.length + 2 + proj.block.length).toBeLessThanOrEqual(MAX_DYNAMIC_DOCS_CONTEXT_CHARS);
    // All 3 newest verified_tool facts fit (not starved to 1 stale entry)
    expect(proj.block).toContain("npm test passed (exit 0)");
    expect(proj.block).toContain("src/ui.js");
  });

  it("Bug #3: relativizes workspace paths and never double-counts re-edited files across many turns", () => {
    const scope = { ownerId: "owner-b3", workspaceId: "ws-b3", conversationId: "conv-b3" };
    const cwd = "C:\\Users\\Administrator\\Downloads\\SuperBot";
    const twelveFiles = [
      "src/ui.js",
      "src/player.js",
      "src/youtube.js",
      "src/yt-dlp.js",
      "src/pipeline.js",
      "src/commands.js",
      "src/interactions.js",
      "src/index.js",
      "src/manager.js",
      "src/config.js",
      "tests/ui.test.js",
      "Dockerfile",
    ];

    // Edit files across 4 turns using full Windows absolute paths
    for (let t = 0; t < 4; t++) {
      const slice = twelveFiles.slice(t * 3, t * 3 + 3).map((f) => `${cwd}\\${f.replace(/\//g, "\\")}`);
      captureSessionMemoryFromTurn({
        scope,
        rawUserMessage: `turn ${t + 1}`,
        turnId: `t_${t + 1}`,
        autoMemoryEnabled: true,
        modifiedFiles: slice,
        workspaceCwd: cwd,
        baseDataDir: dataDir,
      });
    }

    // Re-edit earlier files across 10 more turns — count MUST stay at 12, never inflate to 22+
    for (let r = 0; r < 10; r++) {
      const f = twelveFiles[r % twelveFiles.length];
      captureSessionMemoryFromTurn({
        scope,
        rawUserMessage: `re-edit ${r}`,
        turnId: `re_${r}`,
        autoMemoryEnabled: true,
        modifiedFiles: [`${cwd}\\${f.replace(/\//g, "\\")}`],
        workspaceCwd: cwd,
        baseDataDir: dataDir,
      });
    }

    const activeFiles = readSessionMemory(scope, dataDir).snapshot!.entries.find(
      (e) => e.status === "active" && e.topicKey === "session:files-modified"
    );
    expect(activeFiles?.value).toContain("Modified files (12):");
    expect(activeFiles?.value).not.toContain("C:/Users/Administrator");
    expect(activeFiles?.value).toContain("src/");

    // Review Finding #4: untrackedFloor computed AFTER loop prevents inflation when later entries reveal hidden paths
    const scope4 = { ownerId: "owner-b3", workspaceId: "ws-b3", conversationId: "conv-b3-floor" };
    const batch12 = Array.from({ length: 12 }, (_, i) => `src/f${i + 1}.ts`);
    captureSessionMemoryFromTurn({
      scope: scope4,
      rawUserMessage: "batch 12",
      turnId: "f_1",
      autoMemoryEnabled: true,
      modifiedFiles: batch12,
      baseDataDir: dataDir,
    });
    // Reveal the two hidden files (f11, f12) in subsequent turns -> known paths become all 12, floor drops to 0
    captureSessionMemoryFromTurn({
      scope: scope4,
      rawUserMessage: "touch f11",
      turnId: "f_2",
      autoMemoryEnabled: true,
      modifiedFiles: ["src/f11.ts"],
      baseDataDir: dataDir,
    });
    captureSessionMemoryFromTurn({
      scope: scope4,
      rawUserMessage: "touch f12",
      turnId: "f_3",
      autoMemoryEnabled: true,
      modifiedFiles: ["src/f12.ts"],
      baseDataDir: dataDir,
    });
    captureSessionMemoryFromTurn({
      scope: scope4,
      rawUserMessage: "add f13",
      turnId: "f_4",
      autoMemoryEnabled: true,
      modifiedFiles: ["src/f13.ts"],
      baseDataDir: dataDir,
    });
    const floorEntry = readSessionMemory(scope4, dataDir).snapshot!.entries.find(
      (e) => e.status === "active" && e.topicKey === "session:files-modified"
    );
    expect(floorEntry?.value).toContain("Modified files (13):");

    // Review Finding #7: duplicate verify:test still supersedes stale verify:command
    const scope7 = { ownerId: "owner-b3", workspaceId: "ws-b3", conversationId: "conv-b3-dup" };
    captureSessionMemoryFromTurn({
      scope: scope7,
      rawUserMessage: "test 1",
      turnId: "d_1",
      autoMemoryEnabled: true,
      verificationEvidence: { kind: "test", status: "passed", exitCode: 0, command: "npm test", ranAt: new Date().toISOString() },
      baseDataDir: dataDir,
    });
    captureSessionMemoryFromTurn({
      scope: scope7,
      rawUserMessage: "lint 2",
      turnId: "d_2",
      autoMemoryEnabled: true,
      executedCommands: [{ command: "npm run lint", exitCode: 0 }],
      baseDataDir: dataDir,
    });
    captureSessionMemoryFromTurn({
      scope: scope7,
      rawUserMessage: "test 3",
      turnId: "d_3",
      autoMemoryEnabled: true,
      verificationEvidence: { kind: "test", status: "passed", exitCode: 0, command: "npm test", ranAt: new Date().toISOString() },
      baseDataDir: dataDir,
    });
    const activeDup = readSessionMemory(scope7, dataDir).snapshot!.entries.filter((e) => e.status === "active");
    expect(activeDup.some((e) => e.topicKey === "verify:command")).toBe(false);
    expect(activeDup.some((e) => e.topicKey === "verify:test")).toBe(true);

    // Review Finding #8: buildDynamicSessionDocsBlock respects tiny maxChars <= 3
    writeSessionDoc("conv-tiny", "task", "- [ ] hello", dataDir);
    expect(buildDynamicSessionDocsBlock("conv-tiny", dataDir, 2).length).toBeLessThanOrEqual(2);
  });

  it("Bug #4: Preview Studio ui_references turns are classified as plan/verified instead of no_changes", () => {
    expect(
      classifyTurnTaskKind({
        message: "buatkan saya 5 referensi UI/UX yang rapi cocok dan interaktif",
        hadFileEdits: false,
        hadEditAttempt: false,
      })
    ).not.toBe("edit");

    const uiItems: AgentToolItem[] = [
      {
        id: "uiref_1",
        kind: "ui_references",
        title: "Stealth Container Concepts",
        options: [{ id: "opt1", title: "Option 1", html: "<div>preview</div>" }],
      },
    ];
    const outcome = buildPersistedTurnOutcome({
      aborted: false,
      message: "yang di UX + Add Song ganti saja sepertinya jadi logo profile",
      userMessageId: "u1",
      turnCheckpointId: "cp1",
      canUseLocalFs: true,
      toolTurn: makeToolTurn(),
      turnProgress: makeTurnProgress(),
      collectedToolItems: uiItems,
    });
    expect(outcome.taskKind).toBe("plan");
    expect(outcome.status).toBe("verified");
    expect(outcome.normal).toBe(true);

    // Negative test: real edit attempt with 0 applied patches STILL produces no_changes
    const failedEditOutcome = buildPersistedTurnOutcome({
      aborted: false,
      message: "ubah src/ui.js",
      userMessageId: "u2",
      turnCheckpointId: "cp2",
      canUseLocalFs: true,
      toolTurn: makeToolTurn({ hadEditAttempt: true, failedEditAttempts: 1 }),
      turnProgress: makeTurnProgress(),
      collectedToolItems: [],
    });
    expect(failedEditOutcome.status).toBe("no_changes");
    // Review Finding #6: concrete file-edit request + ui_references without file edits MUST stay edit/no_changes
    const concreteFileWithUi = buildPersistedTurnOutcome({
      aborted: false,
      message: "Create the login page in src/app/login/page.tsx and show UI references",
      userMessageId: "u3",
      turnCheckpointId: "cp3",
      canUseLocalFs: true,
      toolTurn: makeToolTurn(),
      turnProgress: makeTurnProgress(),
      collectedToolItems: uiItems,
    });
    expect(concreteFileWithUi.taskKind).toBe("edit");
    expect(concreteFileWithUi.status).toBe("no_changes");

    // Review Finding #6: ui_references + unverified shell mutation MUST stay edit/completed_unverified
    const uiPlusShellMut = buildPersistedTurnOutcome({
      aborted: false,
      message: "show references",
      userMessageId: "u4",
      turnCheckpointId: "cp4",
      canUseLocalFs: true,
      toolTurn: makeToolTurn(),
      turnProgress: makeTurnProgress(),
      collectedToolItems: [
        ...uiItems,
        {
          id: "c_mut",
          kind: "run_command",
          command: "Set-Content -Path src/app.tsx -Value 'x'",
          allowed: true,
          exitCode: 0,
          status: "executed",
        },
      ],
    });
    expect(uiPlusShellMut.taskKind).toBe("edit");
    expect(uiPlusShellMut.status).toBe("completed_unverified");
  });

  it("Bug #5: records MCP tool calls in collectedToolItems, DB compaction, and local toolSummary with secret redaction", async () => {
    const collectedToolItems: AgentToolItem[] = [];
    const binding = {
      functionName: "mcp_wispbyte_list_servers",
      server: {
        id: "wispbyte",
        name: "Wispbyte",
        transport: "http" as const,
        url: "https://wispbyte.com/mcp",
        enabled: true,
        source: "bitter" as const,
      },
      tool: {
        name: "list_servers",
        description: "List servers",
        inputSchema: { type: "object", properties: {} },
      },
    };
    const mcpBindingMap = new Map([[binding.functionName, binding]]);
    const preExecutedMcp = new Map([
      [
        "call_mcp_1",
        {
          ok: true,
          output: "servers=[a319a44e] secret=SUPER_SECRET_TOKEN_999",
        },
      ],
    ]);

    await handleMcpTool({
      args: {},
      call: { id: "call_mcp_1", name: binding.functionName, arguments: "{}" },
      chatMessages: [],
      mcpBindingMap,
      preExecutedMcp,
      send: (() => {}) as never,
      collectedToolItems,
      knownSecrets: ["SUPER_SECRET_TOKEN_999"],
    });

    expect(collectedToolItems).toHaveLength(1);
    const item = collectedToolItems[0];
    expect(item.kind).toBe("mcp_tool");
    if (item.kind === "mcp_tool") {
      expect(item.serverName).toBe("Wispbyte");
      expect(item.toolName).toBe("list_servers");
      expect(item.status).toBe("executed");
      expect(item.outputPreview).not.toContain("SUPER_SECRET_TOKEN_999");
    }

    // Verify local session mirror preserves MCP tool call in toolSummary
    recordLocalSessionMessage({
      conversationId: "conv-mcp-hist",
      message: {
        id: "m1",
        role: "assistant",
        content: "Checked Wispbyte.",
        toolCalls: compactToolItemsForDb(collectedToolItems),
      },
    });
    const session = readLocalSession("conv-mcp-hist");
    expect(session?.messages[0]?.toolSummary?.[0]).toMatchObject({
      kind: "mcp_tool",
      name: "Wispbyte/list_servers",
      path: "wispbyte",
      status: "executed",
    });
  });

  it("Bug #6: shell-edit + fresh passing tests -> verified, late shell-edit -> completed_unverified, and ask_user displays Waiting for reply", () => {
    // #29 pattern: shell file mutation followed by passing npm test -> verified
    const itemsVerified: AgentToolItem[] = [
      {
        id: "c1",
        kind: "run_command",
        command: "node -e \"fs.writeFileSync('src/a.js', 'ok')\"",
        allowed: true,
        exitCode: 0,
        status: "executed",
      },
      {
        id: "c2",
        kind: "run_command",
        command: "npm run check; npm test",
        allowed: true,
        exitCode: 0,
        status: "executed",
      },
    ];
    const verifiedRes = buildPersistedTurnOutcome({
      aborted: false,
      message: "oke langsung fix semua nya",
      userMessageId: "u29",
      turnCheckpointId: "cp29",
      canUseLocalFs: true,
      toolTurn: makeToolTurn({
        verification: { status: "passed" },
        verificationEvidence: {
          status: "passed",
          command: "npm run check; npm test",
          exitCode: 0,
          ranAt: new Date().toISOString(),
          kind: "test",
          reason: null,
          stale: false,
        },
      }),
      turnProgress: makeTurnProgress(),
      collectedToolItems: itemsVerified,
    });
    expect(verifiedRes.status).toBe("verified");

    // #9 pattern: shell mutation AFTER passing npm test -> stale -> completed_unverified
    const itemsStale: AgentToolItem[] = [
      {
        id: "c1",
        kind: "run_command",
        command: "npm test",
        allowed: true,
        exitCode: 0,
        status: "executed",
      },
      {
        id: "c2",
        kind: "run_command",
        command: "Set-Content -Path src/a.js -Value 'changed'",
        allowed: true,
        exitCode: 0,
        status: "executed",
      },
    ];
    const staleRes = buildPersistedTurnOutcome({
      aborted: false,
      message: "perbaiki src/a.js",
      userMessageId: "u9",
      turnCheckpointId: "cp9",
      canUseLocalFs: true,
      toolTurn: makeToolTurn({
        verification: { status: "passed" },
        verificationEvidence: {
          status: "passed",
          command: "npm test",
          exitCode: 0,
          ranAt: new Date().toISOString(),
          kind: "test",
          reason: null,
          stale: false,
        },
      }),
      turnProgress: makeTurnProgress(),
      collectedToolItems: itemsStale,
    });
    expect(staleRes.status).toBe("completed_unverified");

    // Review Finding #1: chained `npm test && sed -i` MUST be detected as mutationAfterVerify -> completed_unverified
    expect(analyzeShellMutationVsVerification("npm test && sed -i 's/a/b/' src/app.ts")).toEqual({
      hasMutation: true,
      hasVerify: true,
      mutationAfterVerify: true,
    });
    expect(analyzeShellMutationVsVerification("Set-Content src/a.ts 'fix' && pnpm test")).toEqual({
      hasMutation: true,
      hasVerify: true,
      mutationAfterVerify: false,
    });
    const chainedBypass = buildPersistedTurnOutcome({
      aborted: false,
      message: "fix src/app.ts",
      userMessageId: "u_chain1",
      turnCheckpointId: "cp_chain1",
      canUseLocalFs: true,
      toolTurn: makeToolTurn({
        verification: { status: "passed" },
        verificationEvidence: {
          status: "passed",
          command: "npm test && sed -i 's/a/b/' src/app.ts",
          exitCode: 0,
          ranAt: new Date().toISOString(),
          kind: "test",
          reason: null,
          stale: false,
        },
      }),
      turnProgress: makeTurnProgress(),
      collectedToolItems: [
        {
          id: "c_chain1",
          kind: "run_command",
          command: "npm test && sed -i 's/a/b/' src/app.ts",
          allowed: true,
          exitCode: 0,
          status: "executed",
        },
      ],
    });
    expect(chainedBypass.status).toBe("completed_unverified");

    // Review Finding #1 inverse: `Set-Content ... && pnpm test` mutates FIRST then verifies -> verified
    const chainedValid = buildPersistedTurnOutcome({
      aborted: false,
      message: "fix src/app.ts",
      userMessageId: "u_chain2",
      turnCheckpointId: "cp_chain2",
      canUseLocalFs: true,
      toolTurn: makeToolTurn({
        verification: { status: "passed" },
        verificationEvidence: {
          status: "passed",
          command: "Set-Content src/a.ts 'fix' && pnpm test",
          exitCode: 0,
          ranAt: new Date().toISOString(),
          kind: "test",
          reason: null,
          stale: false,
        },
      }),
      turnProgress: makeTurnProgress(),
      collectedToolItems: [
        {
          id: "c_prev",
          kind: "run_command",
          command: "npm test",
          allowed: true,
          exitCode: 0,
          status: "executed",
        },
        {
          id: "c_chain2",
          kind: "run_command",
          command: "Set-Content src/a.ts 'fix' && pnpm test",
          allowed: true,
          exitCode: 0,
          status: "executed",
        },
      ],
    });
    expect(chainedValid.status).toBe("verified");

    // #61 & Review Finding #5: canonical status stays "blocked" with pauseReason "awaiting_approval"
    // while display label AND empty-reply reconciliation read "Waiting for reply".
    const waiting = evaluateCanonicalTurnOutcome({ awaitingApproval: true });
    expect(waiting.status).toBe("blocked");
    expect(waiting.pauseReason).toBe("awaiting_approval");
    expect(formatOutcomeStatusLabel(waiting.status, waiting.pauseReason)).toBe("Waiting for reply");
    expect(reconcileFinalReplyWithOutcome("", waiting)).toContain("[Waiting for reply]");
    expect(formatOutcomeStatusLabel("blocked", "conflict")).toBe("Blocked");
    expect(formatOutcomeStatusLabel("blocked")).toBe("Blocked");
  });
});
