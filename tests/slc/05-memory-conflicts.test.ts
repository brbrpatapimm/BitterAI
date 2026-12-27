import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { closeMemoryIndexDb } from "@/lib/memory-index";
import {
  correctEpisodicMemory,
  deleteMemoriesByWorkspaceScopeConfirmed,
  getEpisodicScopeGeneration,
  listScopedEpisodicMemories,
  recallRelevantMemories,
  upsertEpisodicMemory,
} from "@/lib/memory/episodic";
import { resolveAllMemoryBlocksAgainstInstructions, isMemoryConflictResolverEnabled } from "@/lib/memory/conflict-resolver";
import { buildUnifiedInstructionStateFromMessages } from "@/lib/instructions/state";
import { reflectAndLearnFromTurn, resolveCorrectionScope } from "@/lib/self-learning";
import { evaluateToolCallAgainstInstructions } from "@/lib/instructions/enforcement";
import type { TurnTraceRecord } from "@/lib/chat/turn-state";

describe("SLC-05 (P7): memory conflicts, scope isolation, stale facts, and late-write guards", () => {
  it("handles global npm vs repo pnpm, cross-category supersession, sibling isolation, and temp demo override", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-slc05-a-"));
    try {
      const wsA = "ws:alpha-1111111111111111";
      const wsB = "ws:beta-2222222222222222";

      // Global npm default
      upsertEpisodicMemory({
        scope: "global",
        category: "preference",
        topicKey: "tooling-package-manager",
        title: "Global PM",
        content: "Use npm by default across projects.",
        sourceKind: "user_confirmed",
        baseDataDir: tmpDir,
      });

      // Repo A explicitly sets pnpm (as decision category to prove cross-category supersession!)
      upsertEpisodicMemory({
        scope: wsA,
        category: "decision",
        topicKey: "tooling-package-manager",
        title: "Repo A PM",
        content: "Use pnpm for Repo A.",
        sourceKind: "user_confirmed",
        baseDataDir: tmpDir,
      });
      upsertEpisodicMemory({
        scope: wsA,
        category: "preference",
        topicKey: "tooling-package-manager",
        title: "Repo A PM updated",
        content: "Always use pnpm in Repo A.",
        sourceKind: "user_confirmed",
        baseDataDir: tmpDir,
      });

      const activeA = listScopedEpisodicMemories(wsA, { baseDataDir: tmpDir });
      expect(activeA.filter((m) => m.topicKey === "tooling-package-manager")).toHaveLength(1);

      // Repo B with identical query terms MUST NOT see Repo A's pnpm secret marker
      upsertEpisodicMemory({
        scope: wsA,
        category: "fact",
        topicKey: "secret-marker",
        title: "Shared deploy keyword",
        content: "Alpha-only token ALPHA_MARKER_991 for deploy workflow.",
        sourceKind: "user_confirmed",
        baseDataDir: tmpDir,
      });
      const recallB = recallRelevantMemories("deploy workflow token", {
        workspaceScope: wsB,
        baseDataDir: tmpDir,
        touchHits: false,
      });
      expect(recallB.some((m) => m.content.includes("ALPHA_MARKER_991"))).toBe(false);

      // Unresolved project-only rule with no workspace NEVER falls back to global
      expect(resolveCorrectionScope("untuk repo ini selalu pnpm", "global")).toBeNull();
      expect(resolveCorrectionScope("untuk repo ini selalu pnpm", "")).toBeNull();

      // Temp demo override (npm) shadows repo pnpm for THIS turn without mutating persisted pnpm
      const demoState = buildUnifiedInstructionStateFromMessages(
        [
          { role: "user", content: "Biasanya pakai pnpm untuk proyek ini." },
          { role: "user", content: "Untuk demo ini saja pakai npm." },
        ],
        { ownerKey: "u1", workspaceKey: wsA, conversationId: "c-demo", branchId: "main" }
      );
      expect(demoState.activePreferences.find((p) => p.topic === "tooling.package_manager")?.safeValue).toBe("npm");
      expect(demoState.shadowedDefaults.find((p) => p.topic === "tooling.package_manager")?.safeValue).toBe("pnpm");

      // Multi-source conflict resolver strips stale npm across episodic, habits, autoMemory, repoBrief, and sessionDocs
      const filtered = resolveAllMemoryBlocksAgainstInstructions({
        state: buildUnifiedInstructionStateFromMessages(
          [{ role: "user", content: "Koreksi, mulai sekarang gunakan pnpm." }],
          { ownerKey: "u1", workspaceKey: wsA, conversationId: "c-pnpm", branchId: "main" }
        ),
        episodicBlock: "- [preference] Old PM: Always run npm install\n- [fact] Use strict TypeScript",
        habitsBlock: "- Always use npm scripts",
        autoMemoryBlock: "- Default package manager is npm",
        repoBriefBlock: "- Verify: npm run test",
        sessionDocsBlock: "- Task: run npm build",
      });
      expect(filtered.totalFiltered).toBe(5);
      expect(filtered.episodicBlock).toContain("strict TypeScript");
      expect(filtered.episodicBlock).not.toContain("npm");
      expect(filtered.habitsBlock).toBe("");
      expect(filtered.autoMemoryBlock).toBe("");
      expect(filtered.repoBriefBlock).toBe("");
      expect(filtered.sessionDocsBlock).toBe("");

      // File A and B locked -> unlock A only -> B stays protected
      const fileState = buildUnifiedInstructionStateFromMessages(
        [
          { role: "user", content: "Jangan edit src/a.ts dan src/b.ts." },
          { role: "user", content: "Sekarang boleh edit src/a.ts." },
        ],
        { ownerKey: "u1", workspaceKey: wsA, conversationId: "c-files", branchId: "main" }
      );
      expect(evaluateToolCallAgainstInstructions({ toolName: "edit_file", args: { path: "src/a.ts" }, state: fileState }).allowed).toBe(true);
      expect(evaluateToolCallAgainstInstructions({ toolName: "edit_file", args: { path: "src/b.ts" }, state: fileState }).allowed).toBe(false);
    } finally {
      closeMemoryIndexDb(tmpDir);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows WAL */ }
    }
  });

  it("withholds stale code facts, enforces atomic revision hashes, and blocks delayed post-wipe async writes", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-slc05-b-"));
    try {
      const ws = "ws:gamma-3333333333333333";
      const targetFile = path.join(tmpDir, "config.ts");
      fs.writeFileSync(targetFile, "export const v = 1;\n", "utf8");
      const hashV1 = crypto.createHash("sha256").update(fs.readFileSync(targetFile)).digest("hex").slice(0, 16);

      const saved = upsertEpisodicMemory({
        scope: ws,
        category: "fact",
        topicKey: "config-version",
        title: "Config constant version",
        content: "config.ts exports v = 1.",
        sourceKind: "code_verified",
        filePath: "config.ts",
        fileHash: hashV1,
        baseDataDir: tmpDir,
      });
      expect(saved.ok).toBe(true);

      // Modify file on disk -> stale fact must NOT appear as verified recall
      fs.writeFileSync(targetFile, "export const v = 2;\n", "utf8");
      const staleRecall = recallRelevantMemories("config constant version", {
        workspaceScope: ws,
        workspaceRoot: tmpDir,
        baseDataDir: tmpDir,
        touchHits: false,
      });
      expect(staleRecall).toHaveLength(0);

      // Atomic correction with optimistic version hash
      const pm = upsertEpisodicMemory({
        scope: ws,
        category: "preference",
        topicKey: "tooling-package-manager",
        title: "PM",
        content: "Use npm",
        sourceKind: "user_confirmed",
        baseDataDir: tmpDir,
      });
      const wrongHash = correctEpisodicMemory({
        id: pm.id!,
        scope: ws,
        newContent: "Use pnpm",
        expectedVersionHash: "deadbeef",
        baseDataDir: tmpDir,
      });
      expect(wrongHash.ok).toBe(false);
      expect(wrongHash.conflict).toBe(true);

      const goodCorr = correctEpisodicMemory({
        id: pm.id!,
        scope: ws,
        newContent: "Use pnpm",
        expectedVersionHash: pm.versionHash,
        baseDataDir: tmpDir,
      });
      expect(goodCorr.ok).toBe(true);

      // Capture generation before wipe, wipe workspace, then late reflectAndLearnFromTurn arrives with stale generation
      const oldGen = getEpisodicScopeGeneration(ws, tmpDir);
      const countBefore = listScopedEpisodicMemories(ws, { baseDataDir: tmpDir }).length;
      const wiped = deleteMemoriesByWorkspaceScopeConfirmed({
        scope: ws,
        expectedActiveCount: countBefore,
        baseDataDir: tmpDir,
      });
      expect(wiped.ok).toBe(true);
      expect(getEpisodicScopeGeneration(ws, tmpDir)).toBeGreaterThan(oldGen);

      const lateTrace: TurnTraceRecord = {
        turnId: "late-turn",
        conversationId: "conv-late",
        workspaceScope: ws,
        turnMode: "coding",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 1000,
        userPrompt: "Koreksi, mulai sekarang gunakan npm.",
        modelPrimary: "mock",
        modelUsed: "mock",
        phaseReached: "done",
        outcome: "success",
        stepsCount: 1,
        assistantChars: 50,
        skillsActivated: [],
        memoriesRecalled: 0,
        guardsTriggered: [],
        failovers: [],
        tools: [],
        recoveredErrors: 0,
        unrecoveredErrors: 0,
      };
      const lateRes = reflectAndLearnFromTurn(lateTrace, {
        userMessage: "Koreksi, mulai sekarang gunakan npm.",
        assistantReply: "Switched to npm.",
        baseDataDir: tmpDir,
        expectedScopeGeneration: oldGen,
        autoMemoryEnabled: true,
      });
      expect(lateRes.correctionSaved).toBe(false);
      expect(listScopedEpisodicMemories(ws, { baseDataDir: tmpDir })).toHaveLength(0);

      // Rollback flag disables conflict resolver cleanly
      const prev = process.env.BITTER_MEMORY_CONFLICT_RESOLVER;
      process.env.BITTER_MEMORY_CONFLICT_RESOLVER = "0";
      expect(isMemoryConflictResolverEnabled()).toBe(false);
      if (prev === undefined) delete process.env.BITTER_MEMORY_CONFLICT_RESOLVER;
      else process.env.BITTER_MEMORY_CONFLICT_RESOLVER = prev;
    } finally {
      closeMemoryIndexDb(tmpDir);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows WAL */ }
    }
  });
});
