import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { distillProceduralSkill } from "@/lib/bitter-memory";
import { getPreviewOutputDir } from "@/lib/web-preview/utils";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import { listSkillCandidates } from "@/lib/skills/candidates";
import { getBitterSkillsDir } from "@/lib/skills/types";
import { upsertEpisodicMemory } from "@/lib/memory/episodic";
import { closeMemoryIndexDb } from "@/lib/memory/db";

describe("SLC-F08: strict BITTER_DATA_DIR profile isolation across skill, candidate, distillation, preview, and memory writes", () => {
  const prevDataDir = process.env.BITTER_DATA_DIR;
  let isolatedDir = "";
  let fakeHomeDir = "";
  let fakeHomeSkills = "";
  let beforeFakeSkills: string[] = [];

  beforeEach(() => {
    isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-f08-iso-"));
    fakeHomeDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-f08-home-"));
    vi.spyOn(os, "homedir").mockReturnValue(fakeHomeDir);
    process.env.BITTER_DATA_DIR = isolatedDir;
    fakeHomeSkills = path.join(fakeHomeDir, ".bitter-ai", "skills");
    beforeFakeSkills = fs.existsSync(fakeHomeSkills) ? fs.readdirSync(fakeHomeSkills).sort() : [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    closeMemoryIndexDb(isolatedDir);
    if (prevDataDir === undefined) delete process.env.BITTER_DATA_DIR;
    else process.env.BITTER_DATA_DIR = prevDataDir;
    fs.rmSync(isolatedDir, { recursive: true, force: true });
    fs.rmSync(fakeHomeDir, { recursive: true, force: true });
  });

  it("writes manual and candidate distilled skills strictly inside BITTER_DATA_DIR", () => {
    const slug = `f08-iso-skill-${Date.now()}`;
    const res = distillProceduralSkill({
      name: slug,
      description: "Test isolation skill",
      triggers: ["f08", "isolation"],
      procedure: ["Verify path stays inside BITTER_DATA_DIR."],
      status: "active",
    });
    expect(res.ok).toBe(true);
    expect(res.filePath).toBeTruthy();
    expect(path.resolve(res.filePath!)).toContain(path.resolve(isolatedDir));
    expect(fs.existsSync(path.join(fakeHomeSkills, slug))).toBe(false);

    const candSlug = `f08-iso-cand-${Date.now()}`;
    const cand = distillProceduralSkill({
      name: candSlug,
      description: "Candidate isolation test",
      triggers: ["f08", "candidate"],
      procedure: ["Check candidate stays isolated."],
      verification: "Unit check passed with exit 0.",
      autoDistilled: true,
    });
    expect(cand.ok).toBe(true);
    expect(cand.filePath).toBeTruthy();
    expect(path.resolve(cand.filePath!)).toContain(path.resolve(isolatedDir));
    expect(listSkillCandidates(getBitterSkillsDir()).some((c) => c.slug === candSlug)).toBe(true);
    expect(fs.existsSync(path.join(fakeHomeSkills, ".candidates", candSlug))).toBe(false);
  });

  it("routes reflectAndLearnFromTurn auto-distillation strictly inside BITTER_DATA_DIR", () => {
    const now = Date.now();
    const res = reflectAndLearnFromTurn(
      {
        turnId: `t-f08-${now}`,
        conversationId: "conv-f08",
        workspaceScope: "repo:f08-test",
        turnMode: "coding",
        startedAt: new Date(now - 500).toISOString(),
        finishedAt: new Date(now).toISOString(),
        durationMs: 500,
        userPrompt: "Fix f08iso.ts parsing error and run tests",
        modelPrimary: "test-model",
        modelUsed: "test-model",
        phaseReached: "done",
        outcome: "success",
        stepsCount: 2,
        assistantChars: 40,
        skillsActivated: [],
        memoriesRecalled: 0,
        guardsTriggered: [],
        failovers: [],
        tools: [
          { name: "edit_file", ok: false, durationMs: 50, target: "src/f08iso.ts", error: "Syntax mismatch" },
          { name: "edit_file", ok: true, durationMs: 50, target: "src/f08iso.ts" },
          { name: "run_command", ok: true, durationMs: 120, target: "npm test" },
        ],
        recoveredErrors: 1,
        unrecoveredErrors: 0,
      },
      {
        userMessage: "Fix f08iso.ts parsing error and run tests",
        assistantReply: "Fixed and verified.",
        ownerId: "owner-f08",
        receiptId: "rcpt-f08-1",
        autoMemoryEnabled: true,
        learningEvidence: {
          traceId: `t-f08-${now}`,
          ownerId: "owner-f08",
          workspaceScope: "repo:f08-test",
          sourceTurnId: `t-f08-${now}`,
          canonicalOutcome: "verified",
          verificationStatus: "passed",
          verificationKind: "test",
          exitCode: 0,
          testPassedCount: 3,
          testTotalCount: 3,
          zeroTestsDetected: false,
          allTestsSkipped: false,
          modifiedDuringRun: false,
          stale: false,
          contentFingerprint: "fp-f08",
          receiptId: "rcpt-f08-1",
          reproductionCommand: "npm test",
          hadPreEditFailure: true,
          checkedAt: new Date(now).toISOString(),
        },
        // Intentionally omit baseDataDir and skillsDir to simulate turn-learning.ts caller
      }
    );
    expect(res).toBeTruthy();
    const afterFakeSkills = fs.existsSync(fakeHomeSkills) ? fs.readdirSync(fakeHomeSkills).sort() : [];
    expect(afterFakeSkills).toEqual(beforeFakeSkills);
    expect(fs.existsSync(path.join(fakeHomeDir, ".bitter-ai"))).toBe(false);
  });

  it("isolates preview output directory and episodic memory strictly inside BITTER_DATA_DIR", () => {
    const previewDir = getPreviewOutputDir();
    expect(path.resolve(previewDir)).toContain(path.resolve(isolatedDir));

    const mem = upsertEpisodicMemory({
      scope: "repo:f08-test",
      category: "fact",
      sourceKind: "user_confirmed",
      title: "F08 marker",
      content: "Isolated profile memory only.",
    });
    expect(mem.ok).toBe(true);
    expect(fs.existsSync(path.join(isolatedDir, "memory", "index.db"))).toBe(true);
  });
});
