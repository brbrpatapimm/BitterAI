import { describe, expect, it } from "vitest";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions/completions";
import { handleReadFile, handleSearchCode } from "@/lib/chat/tools/fs-read-tools";
import { handleMcpTool } from "@/lib/chat/tools/mcp-tools";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { FileTimeTracker } from "@/lib/code-intel";
import { FileReadDedupCache } from "@/lib/efficiency-engine";
import { extractFallbackToolCalls, looksLikeUnfulfilledActionAnnouncement } from "@/lib/stream-guard";
import { computeMessageSignature, resolveAcpSessionReuse } from "@/lib/cli-provider-compat";
import { redactSecrets } from "@/lib/secret-mask";
import { extractRepoOperationalRules } from "@/lib/repo-learning";
import { classifyVerificationCommand, parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { buildTurnPromptBlocks } from "@/lib/chat/turn-prompt-blocks";
import type { ActiveMcpToolBinding } from "@/lib/mcp-client";
import type { InstalledSkill } from "@/lib/skills-store";
import type { TurnTraceRecord } from "@/lib/chat/turn-state";

describe("beta.35 Gens 40-turn audit & stacked-chat fixes", () => {
  it("Fix #1: read_file & search_code reject missing/empty required args cleanly and accept aliases", () => {
    const fileMap = new Map<string, string>([
      ["src/Main.java", "public class Main {\n  public static void main(String[] args) {}\n}\n"],
    ]);
    const toolTurn = createToolTurnState("antigravity::gemini-helium-high", process.cwd());
    const noopSend = (() => {}) as unknown as import("@/lib/chat/sse-emitter").ChatSseEmitter;

    // Missing path must return invalidArguments instead of "Path is a directory; use list_files."
    const msgsMissingPath: ChatCompletionMessageParam[] = [];
    handleReadFile({
      args: {},
      call: { id: "c1", name: "read_file", arguments: "{}" },
      canUseLocalFs: true,
      chatMessages: msgsMissingPath,
      fileMap,
      fileReadDedupCache: new FileReadDedupCache(),
      fileTimeTracker: new FileTimeTracker(),
      preExecutedReadFile: new Map(),
      send: noopSend,
      step: 1,
      toolTurn,
    });
    const missingPayload = JSON.parse(String(msgsMissingPath[0]?.content));
    expect(missingPayload.invalidArguments).toBe(true);
    expect(missingPayload.error).toContain("Missing required");
    expect(missingPayload.error).not.toContain("directory");

    // Aliased target_file works
    const msgsAliasPath: ChatCompletionMessageParam[] = [];
    handleReadFile({
      args: { target_file: "src/Main.java" },
      call: { id: "c2", name: "read_file", arguments: '{"target_file":"src/Main.java"}' },
      canUseLocalFs: false,
      chatMessages: msgsAliasPath,
      fileMap,
      fileReadDedupCache: new FileReadDedupCache(),
      fileTimeTracker: new FileTimeTracker(),
      preExecutedReadFile: new Map(),
      send: noopSend,
      step: 1,
      toolTurn,
    });
    expect(String(msgsAliasPath[0]?.content)).toContain("public class Main");

    // Missing query in search_code returns invalidArguments
    const msgsMissingQuery: ChatCompletionMessageParam[] = [];
    handleSearchCode({
      args: { query: "   " },
      call: { id: "c3", name: "search_code", arguments: '{"query":"   "}' },
      canUseLocalFs: false,
      chatMessages: msgsMissingQuery,
      fileMap,
      preExecutedSearchCode: new Map(),
      send: noopSend,
      toolTurn,
    });
    const missingQueryPayload = JSON.parse(String(msgsMissingQuery[0]?.content));
    expect(missingQueryPayload.invalidArguments).toBe(true);

    // Aliased pattern in search_code works
    const msgsAliasQuery: ChatCompletionMessageParam[] = [];
    handleSearchCode({
      args: { pattern: "class Main" },
      call: { id: "c4", name: "search_code", arguments: '{"pattern":"class Main"}' },
      canUseLocalFs: false,
      chatMessages: msgsAliasQuery,
      fileMap,
      preExecutedSearchCode: new Map(),
      send: noopSend,
      toolTurn,
    });
    expect(String(msgsAliasQuery[0]?.content)).toContain("src/Main.java");
  });

  it("Fix #1b: MCP arg validation blocks empty code/calls, maps aliases, and XML parser preserves raw code", async () => {
    const noopSend = (() => {}) as unknown as import("@/lib/chat/sse-emitter").ChatSseEmitter;
    const makeBinding = (
      toolName: string,
      inputSchema: Record<string, unknown>
    ): ActiveMcpToolBinding => ({
      functionName: `mcp__mc__${toolName}`,
      server: {
        id: "mc",
        name: "minecraft-mcp",
        transport: "stdio",
        command: "node",
        args: [],
        enabled: true,
        source: "bitter",
      },
      tool: {
        name: toolName,
        description: toolName,
        inputSchema,
      },
    });

    const runScriptBinding = makeBinding("run_script", {
      type: "object",
      properties: { code: { type: "string" } },
      required: ["code"],
    });
    const batchCallBinding = makeBinding("batch_call", {
      type: "object",
      properties: { calls: { type: "array" } },
      required: ["calls"],
    });

    const bindingMap = new Map<string, ActiveMcpToolBinding>([
      [runScriptBinding.functionName, runScriptBinding],
      [batchCallBinding.functionName, batchCallBinding],
    ]);

    // Empty code rejected before network/stdio call
    const msgsEmptyCode: ChatCompletionMessageParam[] = [];
    await handleMcpTool({
      args: {},
      call: { id: "m1", name: runScriptBinding.functionName, arguments: "{}" },
      chatMessages: msgsEmptyCode,
      mcpBindingMap: bindingMap,
      preExecutedMcp: new Map(),
      send: noopSend,
    });
    const emptyCodePayload = JSON.parse(String(msgsEmptyCode[0]?.content));
    expect(emptyCodePayload.invalidArguments).toBe(true);
    expect(emptyCodePayload.error).toContain("code");

    // Empty calls rejected
    const msgsEmptyCalls: ChatCompletionMessageParam[] = [];
    await handleMcpTool({
      args: { calls: [] },
      call: { id: "m2", name: batchCallBinding.functionName, arguments: '{"calls":[]}' },
      chatMessages: msgsEmptyCalls,
      mcpBindingMap: bindingMap,
      preExecutedMcp: new Map(),
      send: noopSend,
    });
    const emptyCallsPayload = JSON.parse(String(msgsEmptyCalls[0]?.content));
    expect(emptyCallsPayload.invalidArguments).toBe(true);
    expect(emptyCallsPayload.error).toContain("calls");

    // Aliased `script` -> `code` and stringified JSON `calls` pass validation cleanly
    const msgsValidAlias: ChatCompletionMessageParam[] = [];
    await handleMcpTool({
      args: { script: "return player.getPos();" },
      call: { id: "m3", name: runScriptBinding.functionName, arguments: '{"script":"return player.getPos();"}' },
      chatMessages: msgsValidAlias,
      mcpBindingMap: bindingMap,
      preExecutedMcp: new Map([["m3", { ok: true, output: '{"x":1}' }]]),
      send: noopSend,
    });
    expect(String(msgsValidAlias[0]?.content)).toBe('{"x":1}');

    const msgsStringCalls: ChatCompletionMessageParam[] = [];
    await handleMcpTool({
      args: { calls: '[{"tool":"get_status","arguments":{}}]' },
      call: { id: "m4", name: batchCallBinding.functionName, arguments: '{}' },
      chatMessages: msgsStringCalls,
      mcpBindingMap: bindingMap,
      preExecutedMcp: new Map([["m4", { ok: true, output: '{"ok":true}' }]]),
      send: noopSend,
    });
    expect(String(msgsStringCalls[0]?.content)).toBe('{"ok":true}');

    // XML parser preserves raw JS code containing quotes/braces and recovers empty parameter tags via direct tags
    const xml = `<tool_call><function=mcp__mc__run_script><parameter=code>const x = {"a": 1}; return x.a;</parameter></function></tool_call>`;
    const parsed = extractFallbackToolCalls(xml);
    expect(parsed).toHaveLength(1);
    expect(JSON.parse(parsed[0].arguments).code).toBe('const x = {"a": 1}; return x.a;');

    const emptyParamFallback = `<tool_call><function=edit_file><parameter=path>src/A.java</parameter><parameter=target></parameter><target>oldLine();</target><replacement>newLine();</replacement></function></tool_call>`;
    const parsedFallback = extractFallbackToolCalls(emptyParamFallback);
    expect(parsedFallback).toHaveLength(1);
    expect(JSON.parse(parsedFallback[0].arguments).target).toBe("oldLine();");
  });

  it("Fix #2: catches Indonesian immediate-action promises (T38/T39) without false positives on completed fixes", () => {
    expect(
      looksLikeUnfulfilledActionAnnouncement(
        "Dua akar masalah ditemukan dan saya perbaiki sekarang — timeout terlalu pendek dan path belum dinormalisasi.",
        "tolong cek dan perbaiki bug timeout itu"
      )
    ).toBe(true);

    expect(
      looksLikeUnfulfilledActionAnnouncement(
        "Saya langsung terapkan perbaikan pertama di AutoFarmController.java untuk mencegah spam paket.",
        "langsung terapkan perbaikan ini"
      )
    ).toBe(true);

    expect(
      looksLikeUnfulfilledActionAnnouncement(
        "Kedua bug sudah diperbaiki dan gradle build lulus tanpa error.",
        "tolong perbaiki bug timeout itu"
      )
    ).toBe(false);

    expect(
      looksLikeUnfulfilledActionAnnouncement(
        "Sudah saya perbaiki sekarang, silakan restart Minecraft untuk mencoba.",
        "tolong perbaiki bug timeout itu"
      )
    ).toBe(false);
  });

  it("Fix #3: ACP cross-turn reuse preserves ALL 3 stacked consecutive user messages", () => {
    const now = Date.now();
    const baseHistory = [
      { role: "system", content: "System prompt" },
      { role: "user", content: "msg 1" },
      { role: "assistant", content: "reply 1" },
      { role: "user", content: "msg 2" },
      { role: "assistant", content: "reply 2" },
      { role: "user", content: "msg 3" },
      { role: "assistant", content: "reply 3" },
      { role: "user", content: "msg 4" },
      { role: "assistant", content: "reply 4" },
      { role: "user", content: "msg 5" },
      { role: "assistant", content: "reply 5" },
      { role: "user", content: "msg 6" },
      { role: "assistant", content: "reply 6" },
    ];
    const stackedMessages = [
      ...baseHistory,
      { role: "user", content: "pakai skill unslop saja" },
      { role: "user", content: "dan saya mau seperti apple design gitu" },
      { role: "user", content: "tetap elegan" },
    ];

    const prev = {
      sessionId: "sess_stacked",
      modelId: "gemini-helium-high",
      conversationKey: "conv:gens",
      planMode: false,
      mcpToolSig: "sig-mc",
      turnId: "turn_6",
      sentCount: baseHistory.length,
      lastSentMsgSig: computeMessageSignature(baseHistory[baseHistory.length - 1]),
      lastUserMsgSig: computeMessageSignature(baseHistory[baseHistory.length - 2]),
      userTurnCount: 6,
      lastUsedAt: now - 5_000,
      busy: false,
    };

    const decision = resolveAcpSessionReuse(prev, {
      messages: stackedMessages,
      modelId: "gemini-helium-high",
      conversationKey: "conv:gens",
      planMode: false,
      mcpToolSig: "sig-mc",
      turnId: "turn_9",
      now,
    });

    expect(decision.reuse).toBe(true);
    expect(decision.mode).toBe("cross-turn");
    const userDeltas = decision.deltaMessages
      .filter((m) => (m as { role?: string }).role === "user")
      .map((m) => (m as { content?: string }).content);
    expect(userDeltas).toEqual([
      "pakai skill unslop saja",
      "dan saya mau seperti apple design gitu",
      "tetap elegan",
    ]);
  });

  it("Fix #4: buildTurnPromptBlocks retains skill auto-trigger from stacked consecutive user prompts", async () => {
    const unslopSkill: InstalledSkill = {
      id: "bitter:unslop",
      slug: "unslop",
      name: "unslop",
      description: "Clean modern UI craft without generic AI slop. Apple-grade visual polish.",
      content: "# Unslop\nCraft restrained Apple-inspired UIs.",
      enabled: true,
      sourceKind: "bitter",
      sourceLabel: "Bitter AI",
      removable: true,
      filePath: "skills/unslop/SKILL.md",
    };

    // historyRows is DESC order (newest first)
    const blocks = await buildTurnPromptBlocks({
      agentPrefs: {
        autoMemoryEnabled: false,
        customInstructions: "",
        responseStyle: "balanced",
        reasoningEffort: "high",
      } as unknown as import("@/lib/agent-context").AgentPreferences,
      isLocalMode: false,
      workspaceMemoryScope: "test",
      localCwd: "",
      enabledSkills: [unslopSkill],
      directInvokedSkill: null,
      activeMcpBindings: [],
      useLazyMcpCatalog: false,
      isExplicitDesktopFastTurn: false,
      controlCmd: { matched: false, instruction: "" } as unknown as import("@/lib/mouse-control").ParsedControlDeviceCommand,
      isExplicitControlSession: false,
      canUseLocalFs: false,
      message: "tetap elegan",
      historyRows: [
        { role: "user", content: "tetap elegan" },
        { role: "user", content: "dan saya mau seperti apple design gitu" },
        { role: "user", content: "pakai skill unslop saja" },
        { role: "assistant", content: "Baik, siap lanjut." },
      ],
      recentContextText: "",
      isPlanMode: false,
      isDeepCoding: false,
      earlyComplexity: {
        tier: "standard",
        skipHeavyRepoMap: true,
      } as unknown as import("@/lib/complexity-router").TurnComplexityDecision,
      isActiveDesktopContext: false,
      isDesktopControlTurn: false,
      turnMode: "coding",
      autoDeepResearch: false,
    });

    expect(blocks.autoTriggeredSkills.some((s) => s.slug === "unslop")).toBe(true);
  });

  it("Fix #5: redactSecrets never masks mcmcp_record.py filenames while still redacting real mcmcp_ tokens", () => {
    const fileMsg =
      "Saved telemetry capture to C:\\Users\\Administrator\\Downloads\\Gens\\analysis\\mcmcp_record.py (124 lines).";
    expect(redactSecrets(fileMsg)).toBe(fileMsg);

    const tokenMsg = "Authorization: Bearer mcmcp_tNjC5IXYJnDyZfIJAC5qLIgbLMo3vjWO";
    const masked = redactSecrets(tokenMsg);
    expect(masked).not.toContain("tNjC5IXYJnDyZfIJAC5qLIgbLMo3vjWO");
    expect(masked).toContain("vjWO");
  });

  it("Fix #6: repo-learning captures Gradle + JAVA_HOME PowerShell build commands and pitfalls", () => {
    const gradleCmd =
      '$env:JAVA_HOME = "C:\\Program Files\\Java\\jdk-21"; & "C:\\gradle-8.14\\bin\\gradle.bat" build --no-daemon';
    const trace: TurnTraceRecord = {
      turnId: "t40",
      conversationId: "conv-gens",
      workspaceScope: "repo:C:\\Users\\Administrator\\Downloads\\Gens",
      turnMode: "coding",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 18_000,
      userPrompt: "build the mod jar",
      modelPrimary: "antigravity::gemini-helium-high",
      modelUsed: "antigravity::gemini-helium-high",
      phaseReached: "done",
      outcome: "success",
      stepsCount: 3,
      assistantChars: 420,
      skillsActivated: [],
      memoriesRecalled: 0,
      guardsTriggered: [],
      failovers: [],
      tools: [
        {
          name: "run_command",
          ok: false,
          durationMs: 2_500,
          target: ".\\gradlew.bat build",
          error: "gradlew.bat is not recognized as the name of a cmdlet",
        },
        {
          name: "run_command",
          ok: true,
          durationMs: 14_200,
          target: gradleCmd,
        },
      ],
      recoveredErrors: 1,
      unrecoveredErrors: 0,
    };

    const rules = extractRepoOperationalRules(trace);
    const buildRule = rules.find((r) => r.kind === "build_cmd");
    const pitfallRule = rules.find((r) => r.kind === "pitfall");
    expect(buildRule).toBeDefined();
    expect(buildRule?.content).toContain("gradle.bat");
    expect(buildRule?.content).toContain("JAVA_HOME");
    expect(pitfallRule).toBeDefined();
    expect(pitfallRule?.content).toContain("gradle.bat");
  });

  it("Fix #7: Gradle full-path build & test commands classify cleanly as verification", () => {
    const buildCmd =
      '$env:JAVA_HOME = "C:\\Program Files\\Java\\jdk-21"; & "C:\\gradle-8.14\\bin\\gradle.bat" build --no-daemon --offline';
    expect(classifyVerificationCommand(buildCmd)).toBe("build");
    const parsedBuild = parseVerificationOutput(buildCmd, "BUILD SUCCESSFUL in 16s", 0);
    expect(parsedBuild.commandCategory).toBe("build");
    expect(parsedBuild.effectiveStatus).toBe("passed");

    const testCmd = '& "C:\\gradle-8.14\\bin\\gradle.bat" test --no-daemon';
    expect(classifyVerificationCommand(testCmd)).toBe("test");
  });
});
