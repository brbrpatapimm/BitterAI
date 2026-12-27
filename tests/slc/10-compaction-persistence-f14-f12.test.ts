import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractMustKeepFacts, formatMustKeepBlock } from "@/lib/compactor/must-keep";
import { compactOnRequest } from "@/lib/chat/manual-compaction";
import { prepareChatHistory } from "@/lib/chat/turn-history";
import { readSessionRecoverySnapshot } from "@/lib/chat/session-recovery";
import { createTurnRunProgress } from "@/lib/chat/turn-progress";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import type OpenAI from "openai";

describe("SLC-F14 & SLC-F12: persistent compaction boundary across turns/restarts and correction dedup", () => {
  let dataDir = "";

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-f14-"));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("SLC-F12: does not duplicate prohibition clauses containing 'ubah' as [correction]", () => {
    const facts = extractMustKeepFacts([
      { role: "user", content: "Jangan ubah apa pun." },
      { role: "user", content: "Jangan mengubah komentar itu." },
      { role: "user", content: "Jangan ubah tes publik." },
      { role: "user", content: "Koreksi hanya kode audit menjadi ARUS-841." },
    ]);
    const block = formatMustKeepBlock(facts);
    const correctionLines = block.split(/\r?\n/).filter((l) => l.startsWith("- [correction]"));
    expect(correctionLines).toHaveLength(1);
    expect(correctionLines[0]).toContain("ARUS-841");
    expect(correctionLines[0]).not.toMatch(/jangan ubah/i);
  });

  it("SLC-F14: persists manual compaction boundary and applies summary + tail on subsequent HTTP turn and restart", async () => {
    const convId = "conv-f14-persist-test";
    const bigPad = "x".repeat(1600);
    // Oldest-first chronological rows (10 messages = 5 user/assistant pairs)
    const chronoRows = [
      { id: "m1", role: "user", content: `P1 remember audit code NUSA-391. ${bigPad}`, tool_calls: null },
      { id: "m2", role: "assistant", content: `Ack P1. ${bigPad}`, tool_calls: null },
      { id: "m3", role: "user", content: `P2 Jangan ubah apa pun. ${"y".repeat(900)} OLD_SENTINEL_P2 ${"z".repeat(900)}`, tool_calls: null },
      { id: "m4", role: "assistant", content: `Ack P2. ${bigPad}`, tool_calls: null },
      { id: "m5", role: "user", content: `P3 Koreksi hanya kode audit menjadi ARUS-841. ${bigPad}`, tool_calls: null },
      { id: "m6", role: "assistant", content: `Ack P3. ${bigPad}`, tool_calls: null },
      { id: "m7", role: "user", content: "P4 Recent tail user message.", tool_calls: null },
      { id: "m8", role: "assistant", content: "P4 Recent tail assistant reply.", tool_calls: null },
    ];
    // Supabase returns DESC (newest first)
    const descRows = [...chronoRows].reverse();

    const chatMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: "System instructions." },
      ...chronoRows.map((r) => ({ role: r.role as "user" | "assistant", content: r.content })),
    ];

    const emitted: Array<{ event: string; data: unknown }> = [];
    const send = ((event: string, data: unknown) => {
      emitted.push({ event, data });
    }) as Parameters<typeof compactOnRequest>[0]["send"];

    const turnProgress = createTurnRunProgress(null);
    const toolTurn = createToolTurnState("antigravity::gemini-helium-high", dataDir);
    const traceRecorder = new TurnTraceRecorder({
      turnId: "t-compact-1",
      conversationId: convId,
      workspaceScope: "ws-f14",
      turnMode: "coding",
      userPrompt: "/compact",
      modelPrimary: "antigravity::gemini-helium-high",
    });

    await compactOnRequest({
      isManualCompactTurn: true,
      manualCompactRestPrompt: "",
      computeStepBudgetChars: () => 420_000,
      chatMessages,
      fastSemanticSummarizer: undefined,
      turnProgress,
      traceRecorder,
      send,
      toolTurn,
      activeConversationId: convId,
      historyRows: descRows,
      recoveryDataDir: dataDir,
      isAcpModelWithoutSummarizer: true,
    });

    const compactedEvt = emitted.find((e) => e.event === "context_compacted")?.data as Record<string, unknown>;
    expect(compactedEvt).toBeTruthy();

    // Verify boundary persisted on disk (survives cold restart)
    const { snapshot } = readSessionRecoverySnapshot(convId, dataDir);
    expect(snapshot.compactionBoundary).toBeTruthy();
    expect(snapshot.compactionBoundary?.summaryBlock).toContain("ARUS-841");
    expect(snapshot.compactionBoundary?.compactedMessageIds).toContain("m1");
    expect(snapshot.compactionBoundary?.compactedMessageIds).toContain("m3");
    expect(snapshot.compactionBoundary?.compactedMessageIds).not.toContain("m8");

    // Simulate NEXT HTTP turn after restart reloading FULL raw DB rows + saved /compact ack
    const nextTurnRows = [
      { id: "m10", role: "assistant", content: toolTurn.assistantText, tool_calls: null },
      { id: "m9", role: "user", content: "/compact", tool_calls: null },
      ...descRows,
    ];
    const nextHist = prepareChatHistory({
      historyRows: nextTurnRows,
      isLocalMode: true,
      message: "P5 Continue work",
      systemPrompt: "System instructions.",
      conversationId: convId,
      recoveryDataDir: dataDir,
    });

    const serialized = JSON.stringify(nextHist.chatMessages);
    expect(serialized).not.toContain("OLD_SENTINEL_P2");
    expect(serialized).toContain("ARUS-841");
    expect(serialized).toContain("P4 Recent tail assistant reply.");
    // Context on next HTTP turn must remain drastically smaller than raw uncompacted history
    const rawChars = nextTurnRows.reduce((s, r) => s + r.content.length, 0);
    expect(serialized.length).toBeLessThan(Math.floor(rawChars * 0.6));
  });
});
