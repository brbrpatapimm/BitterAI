import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyTurnTaskKind } from "@/lib/chat/turn-outcome/decision";
import { isInformalProhibitionClause } from "@/lib/instructions/normalizer";
import { handleAskUser } from "@/lib/chat/tools/interaction-tools";
import { captureSessionMemoryFromTurn } from "@/lib/session-memory/capture";
import { readSessionMemory } from "@/lib/session-memory/store";
import { refreshCopilotApiTokenIfNeeded } from "@/lib/providers/oauth-copilot";
import { readHubStore, writeHubStore } from "@/lib/providers/store";
import { listCloudProviderConfigs, saveCustomCloudProviderConfig } from "@/lib/cloud-providers";

describe("PR 1 regression: audit bugs (BUG-02..07) and provider hardening (PROV-03..07)", () => {
  let tmpRoot = "";
  let dataDir = "";

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-prov-audit-"));
    dataDir = path.join(tmpRoot, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    process.env.BITTER_DATA_DIR = dataDir;
  });

  afterEach(() => {
    delete process.env.BITTER_DATA_DIR;
    vi.restoreAllMocks();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("BUG-02: does not treat deictic chat option rejection as file prohibition", () => {
    expect(
      isInformalProhibitionClause(
        "jangan yang ini deh, ini ga masuk konteks nya, kamu cari 10 repositories top"
      )
    ).toBe(false);
    expect(isInformalProhibitionClause("not this one, try another list")).toBe(false);
    // Real file prohibitions must still be enforced.
    expect(isInformalProhibitionClause("jangan edit src/index.ts")).toBe(true);
    expect(isInformalProhibitionClause("jangan push ke main")).toBe(true);
    expect(isInformalProhibitionClause("jangan ubah yang ini di file.ts")).toBe(true);
  });

  it("BUG-03: classifies non-file list/summary requests as non-edit tasks", () => {
    expect(
      classifyTurnTaskKind({
        message: "/goal carilah cara dan sampaikan ke saya dan buatkan list nya",
      })
    ).not.toBe("edit");
    expect(classifyTurnTaskKind({ message: "make a summary of the options" })).not.toBe("edit");
    expect(classifyTurnTaskKind({ message: "buatkan daftar perbandingan" })).not.toBe("edit");
    // Real file creation/editing must remain edit.
    expect(classifyTurnTaskKind({ message: "buatkan file fix.md sekarang" })).toBe("edit");
    expect(classifyTurnTaskKind({ message: "fix the bug in src/index.ts" })).toBe("edit");
  });

  it("BUG-04: ask_user accepts stringified options and single question object, emitting id and status", () => {
    const sent: Array<{ ev: string; data: Record<string, unknown> }> = [];
    const chatMessages: Array<Record<string, unknown>> = [];
    const toolStep = { emittedInteractiveAskUser: false };
    handleAskUser({
      args: {
        question: "Pick mode?",
        options: "Fast, Thorough",
      },
      collectedToolItems: [],
      call: { id: "call-ask-1" },
      send: (ev: string, data: Record<string, unknown>) => sent.push({ ev, data }),
      chatMessages,
      toolStep,
    } as never);

    expect(toolStep.emittedInteractiveAskUser).toBe(true);
    const tc = sent.find((x) => x.ev === "tool_call");
    expect(tc?.data.id).toBe("call-ask-1");
    expect(tc?.data.status).toBe("done");
    const last = JSON.parse(String(chatMessages[0]?.content));
    expect(last.ok).toBe(true);
  });

  it("BUG-07: captures concise verified command summary without PowerShell boilerplate and captures English only preference", () => {
    const scope = { ownerId: "owner-bug07", workspaceId: "ws-bug07", conversationId: "conv-bug07" };
    const r1 = captureSessionMemoryFromTurn({
      scope,
      rawUserMessage: "Bahasa default aturan dan output teks? English only",
      turnId: "T1",
      autoMemoryEnabled: true,
      verificationEvidence: {
        kind: "test",
        status: "passed",
        exitCode: 0,
        command:
          "npx --no-install tsc --noEmit; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npx --no-install vitest run tests/integration/sessionController.test.ts tests/unit/slots.test.ts",
        ranAt: "2026-12-28T08:00:00Z",
        verifiedFingerprint: "fp-1",
      } as never,
      baseDataDir: dataDir,
    });
    expect(r1.captured).toBe(true);
    const snap = readSessionMemory(scope, dataDir).snapshot!;
    const styleEntry = snap.entries.find((e) => e.topicKey === "output-language");
    expect(styleEntry?.value).toContain("English only");
    const verifyEntry = snap.entries.find((e) => e.source === "verified_tool");
    expect(verifyEntry?.value).not.toContain("$LASTEXITCODE");
    expect(verifyEntry?.value.length).toBeLessThanOrEqual(160);
  });

  it("PROV-04: refreshCopilotApiTokenIfNeeded preserves existing selectedModels and lastFetchedModels", async () => {
    const store = readHubStore(dataDir);
    store.oauthTokens.copilot = {
      accessToken: "gho_old_oauth",
      expiresAt: Date.now() - 60_000,
      accountLabel: "octocat",
      updatedAt: new Date().toISOString(),
    };
    writeHubStore(store, dataDir);
    saveCustomCloudProviderConfig(
      {
        id: "custom-hub-copilot",
        name: "GitHub Copilot",
        protocol: "openai",
        baseUrl: "https://api.githubcopilot.com",
        apiKey: "old-jwt",
        enabled: true,
        manualModels: ["gpt-4o", "claude-sonnet-4"],
        selectedModels: ["custom-copilot-model-a"],
        lastFetchedModels: ["custom-copilot-model-a", "custom-copilot-model-b"],
        includeInAutoPool: false,
      },
      dataDir
    );

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          token: "tid=new-jwt-token",
          expires_at: Math.floor(Date.now() / 1000) + 1800,
          endpoints: { api: "https://api.individual.githubcopilot.com" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const refreshed = await refreshCopilotApiTokenIfNeeded(dataDir);
    expect(refreshed).toBe(true);
    const updated = listCloudProviderConfigs(dataDir).find((c) => c.id === "custom-hub-copilot");
    expect(updated?.apiKey).toBe("tid=new-jwt-token");
    expect(updated?.selectedModels).toEqual(["custom-copilot-model-a"]);
    expect(updated?.lastFetchedModels).toEqual(["custom-copilot-model-a", "custom-copilot-model-b"]);
  });
});
