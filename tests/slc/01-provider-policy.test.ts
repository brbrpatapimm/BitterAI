import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  normalizeLessonExtractorPreferences,
  resolveExtractorPolicy,
} from "@/lib/learning/extractor-policy";
import {
  approvePendingLesson,
  buildStructuredLessonExtractorPrompt,
  listPendingLessons,
  stagePendingLesson,
} from "@/lib/learning/structured-lesson-extractor";
import {
  runPostTurnStructuredLessonExtraction,
  type ExtractorTelemetryEvent,
} from "@/lib/learning/small-model-runner";
import { setLearningPolicy } from "@/lib/learning/lesson-candidates-store";
import { closeMemoryIndexDb } from "@/lib/memory-index";

const { clientCalls, promptsSeen, fetchCalls, mockResponseRef } = vi.hoisted(() => ({
  clientCalls: [] as string[],
  promptsSeen: [] as string[],
  fetchCalls: [] as number[],
  mockResponseRef: {
    value: "null" as string | null,
    onCall: null as null | (() => void),
  },
}));

vi.mock("@/lib/llm", () => ({
  fetchLiveModels: async () => {
    fetchCalls.push(1);
    return {
      models: [
        { id: "provider-a::parent", executionStatus: "ready" },
        { id: "provider-a::flash-lite", executionStatus: "ready" },
        { id: "provider-b::flash", executionStatus: "ready" },
        { id: "local-ollama::qwen-mini", executionStatus: "ready", providerTier: "local" },
      ],
    };
  },
  getClientForModel: (id: string) => {
    clientCalls.push(id);
    return {
      upstreamModel: id,
      client: {
        chat: {
          completions: {
            create: async (req: { messages: Array<{ content: string }> }) => {
              promptsSeen.push(req.messages.map((m) => m.content).join("\n"));
              mockResponseRef.onCall?.();
              return {
                choices: [{ message: { content: mockResponseRef.value } }],
                usage: { completion_tokens: 18 },
              };
            },
          },
        },
      },
    };
  },
}));

const CATALOG = [
  { id: "provider-a::parent", executionStatus: "ready" },
  { id: "provider-a::flash-lite", executionStatus: "ready" },
  { id: "provider-b::flash", executionStatus: "ready" },
  { id: "local-ollama::qwen-mini", executionStatus: "ready", providerTier: "local" },
];

beforeEach(() => {
  clientCalls.length = 0;
  promptsSeen.length = 0;
  fetchCalls.length = 0;
  mockResponseRef.value = "null";
  mockResponseRef.onCall = null;
});

describe("SLC-01 (P3): provider policy for post-turn structured lesson extraction", () => {
  it("fails closed with 0 client and 0 catalog calls when policy is missing, OFF, frozen, aborted, or exhausted", async () => {
    const cases = [
      { label: "missing", policy: undefined },
      { label: "missing-owner", policy: { ownerId: "", workspaceScope: "repo:a", autoMemoryEnabled: true, sessionModelId: "provider-a::parent" } },
      { label: "off", policy: { ownerId: "u1", workspaceScope: "repo:a", autoMemoryEnabled: false, sessionModelId: "provider-a::parent" } },
      { label: "write-disabled", policy: { ownerId: "u1", workspaceScope: "repo:a", autoMemoryEnabled: true, allowWrite: false, sessionModelId: "provider-a::parent" } },
      { label: "frozen", policy: { ownerId: "u1", workspaceScope: "repo:a", autoMemoryEnabled: true, frozen: true, sessionModelId: "provider-a::parent" } },
      { label: "aborted", policy: { ownerId: "u1", workspaceScope: "repo:a", autoMemoryEnabled: true, aborted: true, sessionModelId: "provider-a::parent" } },
      { label: "quota-exhausted", policy: { ownerId: "u1", workspaceScope: "repo:a", autoMemoryEnabled: true, quotaExhausted: true, sessionModelId: "provider-a::parent" } },
      { label: "mode-off", policy: { ownerId: "u1", workspaceScope: "repo:a", autoMemoryEnabled: true, mode: "off" as const, sessionModelId: "provider-a::parent" } },
    ];

    for (const c of cases) {
      const res = await runPostTurnStructuredLessonExtraction({
        userMessage: "Always use pnpm for this repo.",
        assistantReply: "Switched to pnpm.",
        workspaceScope: "repo:a",
        verificationPassed: false,
        sessionPolicy: c.policy,
      });
      expect(res.ok, c.label).toBe(false);
      expect(res.action, c.label).toBe("skipped");
    }
    expect(clientCalls).toEqual([]);
    expect(fetchCalls).toEqual([]);
  });

  it("uses session model A when B is faster without cross-provider consent, and enforces pin/allowlist matrix", () => {
    const sameSession = resolveExtractorPolicy({
      ownerId: "u1",
      workspaceScope: "repo:a",
      autoMemoryEnabled: true,
      sessionModelId: "provider-a::parent",
      catalogModels: CATALOG,
      claimedProviderFromModelText: "provider-b",
    });
    expect(sameSession).toMatchObject({ allowed: true, modelId: "provider-a::parent", providerId: "provider-a", usedAlternative: false });

    const pinUnavailable = resolveExtractorPolicy({
      ownerId: "u1",
      workspaceScope: "repo:a",
      autoMemoryEnabled: true,
      sessionModelId: "provider-a::parent",
      pinnedModel: "provider-a::gone",
      allowCrossProvider: true,
      allowedModels: ["provider-b::flash"],
      catalogModels: CATALOG,
    });
    expect(pinUnavailable).toMatchObject({ allowed: false, reason: "pinned_model_unavailable" });

    const sameProviderLite = resolveExtractorPolicy({
      ownerId: "u1",
      workspaceScope: "repo:a",
      autoMemoryEnabled: true,
      sessionModelId: "provider-a::parent",
      mode: "allowlist_fast",
      allowCrossProvider: false,
      allowedModels: ["provider-a::flash-lite", "provider-b::flash"],
      catalogModels: CATALOG,
    });
    expect(sameProviderLite).toMatchObject({
      allowed: true,
      modelId: "provider-a::flash-lite",
      providerId: "provider-a",
      reason: "approved_same_provider_allowlist",
      usedAlternative: true,
    });

    const toggleOffWithB = resolveExtractorPolicy({
      ownerId: "u1",
      workspaceScope: "repo:a",
      autoMemoryEnabled: true,
      sessionModelId: "provider-a::parent",
      mode: "allowlist_fast",
      allowCrossProvider: false,
      allowedModels: ["provider-b::flash"],
      catalogModels: CATALOG,
    });
    expect(toggleOffWithB).toMatchObject({ allowed: true, modelId: "provider-a::parent", usedAlternative: false });

    const toggleOnEmptyAllowlist = resolveExtractorPolicy({
      ownerId: "u1",
      workspaceScope: "repo:a",
      autoMemoryEnabled: true,
      sessionModelId: "provider-a::parent",
      mode: "allowlist_fast",
      allowCrossProvider: true,
      allowedModels: [],
      catalogModels: CATALOG,
    });
    expect(toggleOnEmptyAllowlist).toMatchObject({ allowed: true, modelId: "provider-a::parent", usedAlternative: false });

    const explicitCrossApproved = resolveExtractorPolicy({
      ownerId: "u1",
      workspaceScope: "repo:a",
      autoMemoryEnabled: true,
      sessionModelId: "provider-a::parent",
      mode: "allowlist_fast",
      allowCrossProvider: true,
      allowedModels: ["provider-b::flash"],
      catalogModels: CATALOG,
    });
    expect(explicitCrossApproved).toMatchObject({
      allowed: true,
      modelId: "provider-b::flash",
      providerId: "provider-b",
      reason: "approved_cross_provider_allowlist",
      usedAlternative: true,
    });

    const localOnlyBlocked = resolveExtractorPolicy({
      ownerId: "u1",
      workspaceScope: "repo:a",
      autoMemoryEnabled: true,
      localOnlyPrivacyMode: true,
      sessionModelId: "provider-a::parent",
      mode: "allowlist_fast",
      allowCrossProvider: true,
      allowedModels: ["provider-b::flash"],
      catalogModels: CATALOG,
    });
    expect(localOnlyBlocked).toMatchObject({ allowed: false, reason: "local_only_blocked" });

    // Defaults remain strict and do not grant cross-provider access
    expect(normalizeLessonExtractorPreferences({})).toEqual({
      mode: "session_model",
      allowCrossProvider: false,
      allowedModels: [],
    });
  });

  it("drops in-flight extraction results when preferences turn OFF during inference, and blocks sensitive inputs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-slc01-"));
    try {
      const telemetry: ExtractorTelemetryEvent[] = [];

      // Sensitive synthetic token -> skipped before ANY provider client call
      const secretRes = await runPostTurnStructuredLessonExtraction({
        userMessage: "Use API token sk-SYNTHETIC1234567890ABCDEFGHIJ",
        assistantReply: "Got it.",
        workspaceScope: "repo:alpha",
        verificationPassed: false,
        baseDataDir: tmpDir,
        catalogSnapshot: CATALOG,
        sessionPolicy: {
          ownerId: "u1",
          workspaceScope: "repo:alpha",
          autoMemoryEnabled: true,
          sessionModelId: "provider-a::parent",
        },
        onTelemetry: (e) => telemetry.push(e),
      });
      expect(secretRes.action).toBe("skipped");
      expect(secretRes.reason).toBe("unsafe_input");
      expect(clientCalls).toEqual([]);
      expect(JSON.stringify(telemetry)).not.toContain("SYNTHETIC1234567890");

      // Prompt helper itself also redacts & strips raw stdout fences
      const sanitizedPrompt = buildStructuredLessonExtractorPrompt({
        userMessage: "Check sk-SYNTHETIC1234567890ABCDEFGHIJ",
        assistantReply: "Ran:\n```bash\nsecret raw stdout\n```",
        verificationPassed: false,
      });
      expect(sanitizedPrompt).not.toContain("SYNTHETIC1234567890");
      expect(sanitizedPrompt).not.toContain("secret raw stdout");

      // Policy revoked mid-flight -> result dropped, 0 pending lessons written
      let authorized = true;
      mockResponseRef.value = JSON.stringify({
        situation: "Choosing package manager",
        action: "Use pnpm for this repo",
        evidence: "User explicitly requested pnpm",
        scope: "global",
        kind: "user_correction",
        topicKey: "pkg-mgr",
      });
      mockResponseRef.onCall = () => {
        authorized = false;
      };
      const revokedRes = await runPostTurnStructuredLessonExtraction({
        userMessage: "Always use pnpm in this repo.",
        assistantReply: "Switching to pnpm.",
        workspaceScope: "repo:alpha",
        verificationPassed: false,
        baseDataDir: tmpDir,
        catalogSnapshot: CATALOG,
        sessionPolicy: {
          ownerId: "u1",
          workspaceScope: "repo:alpha",
          autoMemoryEnabled: true,
          sessionModelId: "provider-a::parent",
        },
        isStillAuthorized: () => authorized,
      });
      expect(revokedRes.action).toBe("skipped");
      expect(revokedRes.reason).toBe("policy_revoked_inflight");
      expect(clientCalls).toEqual(["provider-a::parent"]);
      expect(listPendingLessons({ baseDataDir: tmpDir })).toHaveLength(0);

      // Valid staging keeps repo scope even when model proposed "global", and approval rechecks frozen/generation
      const staged = stagePendingLesson({
        lesson: {
          situation: "Choosing package manager",
          action: "Use pnpm for this repo",
          evidence: "User explicitly requested pnpm",
          scope: "global",
          kind: "user_correction",
          topicKey: "pkg-mgr",
        },
        workspaceScope: "repo:alpha",
        ownerId: "u1",
        scopeGeneration: 1,
        baseDataDir: tmpDir,
      });
      expect(staged.ok).toBe(true);
      expect(staged.record?.workspaceScope).toBe("repo:alpha");
      expect(staged.record?.proposedScope).toBe("global");

      setLearningPolicy({
        ownerId: "u1",
        workspaceScope: "repo:alpha",
        frozen: true,
        baseDataDir: tmpDir,
      });
      const blockedApprove = approvePendingLesson({
        id: staged.record!.id,
        ownerId: "u1",
        baseDataDir: tmpDir,
      });
      expect(blockedApprove.ok).toBe(false);
      expect(blockedApprove.reason).toContain("frozen");
    } finally {
      closeMemoryIndexDb(tmpDir);
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore Windows WAL delay
      }
    }
  });
});
