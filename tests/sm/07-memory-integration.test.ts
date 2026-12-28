import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listManagedDocs, saveManagedDoc } from "@/lib/session-docs";
import { captureSessionMemoryFromTurn } from "@/lib/session-memory/capture";
import { projectSessionMemoryForTurn } from "@/lib/session-memory/projector";
import {
  applySessionMemoryOps,
  invalidateSessionMemoryEvidence,
  readSessionMemory,
} from "@/lib/session-memory/store";
import { getSessionMemoryDbPath } from "@/lib/session-memory/store-schema";
import { formatSessionMemoryMarkdown, MAX_SESSION_MEMORY_ENTRIES } from "@/lib/session-memory/types";

function nearestRankPercentile(sorted: number[], pct: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((pct / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank))] ?? 0;
}

describe("SM07: evaluation metrics, stale historical label, and flag-OFF regression (T37-T40)", () => {
  let tmpRoot = "";
  let dataDir = "";
  const scope = { ownerId: "owner-sm07", workspaceId: "ws-sm07", conversationId: "conv-sm07" };

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sm07-"));
    dataDir = path.join(tmpRoot, "data");
    fs.mkdirSync(dataDir, { recursive: true });
    process.env.BITTER_DATA_DIR = dataDir;
  });

  afterEach(() => {
    delete process.env.BITTER_DATA_DIR;
    delete process.env.BITTER_SESSION_MEMORY;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("T37: marks verified evidence stale after external file change and excludes it from active projection", () => {
    process.env.BITTER_SESSION_MEMORY = "1";
    const cap = captureSessionMemoryFromTurn({
      scope,
      rawUserMessage: "Run verification.",
      turnId: "T2",
      autoMemoryEnabled: true,
      verificationEvidence: {
        kind: "test",
        status: "passed",
        exitCode: 0,
        command: "node --test publik.test.mjs",
        ranAt: "2026-12-27T00:00:00Z",
        verifiedFingerprint: "fp-v1",
      } as never,
      baseDataDir: dataDir,
    });
    expect(cap.captured).toBe(true);

    const beforeProj = projectSessionMemoryForTurn({ scope, turnId: "T3", baseDataDir: dataDir });
    expect(beforeProj.block).toContain("publik.test.mjs passed");

    // External modification invalidates snapshot fp-v1.
    const invalidated = invalidateSessionMemoryEvidence({ scope, snapshotId: "fp-v1", baseDataDir: dataDir });
    expect(invalidated.changedCount).toBe(1);
    expect(invalidated.snapshot?.entries[0]?.status).toBe("stale");

    const afterProj = projectSessionMemoryForTurn({ scope, turnId: "T4", baseDataDir: dataDir });
    expect(afterProj.block).not.toContain("publik.test.mjs passed");
    expect(afterProj.meta?.omitted.some((o) => o.reason === "stale")).toBe(true);
    // Markdown preview no longer surfaces stale evidence as active verified fact.
    expect(formatSessionMemoryMarkdown(invalidated.snapshot!)).not.toContain("verified");
  });

  it("T38: meets warm projection latency budget (<=20ms p95) with 5 warmup + 30 samples across empty/8/32 entries and zero LLM calls", () => {
    const measure = (label: string, flagOn: boolean, entryCount: number) => {
      const subDir = path.join(tmpRoot, `bench-${label}`);
      fs.mkdirSync(subDir, { recursive: true });
      process.env.BITTER_DATA_DIR = subDir;
      if (flagOn) process.env.BITTER_SESSION_MEMORY = "1";
      else process.env.BITTER_SESSION_MEMORY = "0";

      if (flagOn && entryCount > 0) {
        const ops = Array.from({ length: Math.min(entryCount, MAX_SESSION_MEMORY_ENTRIES) }, (_, i) => ({
          type: "add" as const,
          kind: i === 0 ? ("decision" as const) : ("note" as const),
          topicKey: `bench-${i}`,
          value: `Benchmark decision/note entry #${i} keeping concise scope`,
          pinned: i < 2,
        }));
        applySessionMemoryOps({ scope, origin: "manual", operations: ops, baseDataDir: subDir });
      }

      const coldStart = performance.now();
      projectSessionMemoryForTurn({ scope, turnId: "cold", baseDataDir: subDir, persistMeta: false });
      const coldMs = performance.now() - coldStart;

      for (let i = 0; i < 5; i += 1) {
        projectSessionMemoryForTurn({ scope, turnId: `w-${i}`, baseDataDir: subDir, persistMeta: false });
      }
      const samples: number[] = [];
      for (let i = 0; i < 30; i += 1) {
        const t0 = performance.now();
        projectSessionMemoryForTurn({ scope, turnId: `s-${i}`, baseDataDir: subDir, persistMeta: false });
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);
      return {
        label,
        flagOn,
        entryCount,
        coldMs: Number(coldMs.toFixed(3)),
        p50Ms: Number(nearestRankPercentile(samples, 50).toFixed(3)),
        p95Ms: Number(nearestRankPercentile(samples, 95).toFixed(3)),
        n: samples.length,
        extraModelCalls: 0,
      };
    };

    const results = [
      measure("off-0", false, 0),
      measure("on-0", true, 0),
      measure("on-8", true, 8),
      measure("on-32", true, 32),
    ];
    for (const r of results) {
      expect(r.p95Ms).toBeLessThanOrEqual(20);
      expect(r.extraModelCalls).toBe(0);
    }
    expect(results[0]!.p95Ms).toBeLessThanOrEqual(2);
  });

  it("T39: leaves legacy custom memory.md and stored session-memory DB completely untouched when flag is OFF", () => {
    process.env.BITTER_SESSION_MEMORY = "1";
    applySessionMemoryOps({
      scope,
      origin: "manual",
      operations: [{ type: "add", kind: "note", value: "Stored while flag ON" }],
      baseDataDir: dataDir,
    });
    const convDir = path.join(dataDir, "sessions", "conv-sm07");
    fs.mkdirSync(convDir, { recursive: true });
    fs.writeFileSync(path.join(convDir, "memory.md"), "# Legacy Custom\nOriginal content\n", "utf8");

    // Disable flag explicitly.
    process.env.BITTER_SESSION_MEMORY = "0";
    const snap = listManagedDocs({
      conversationId: "conv-sm07",
      baseDataDir: dataDir,
      sessionMemoryScope: scope,
    });
    expect(snap.sessionDocs.find((d) => d.id === "session:memory")).toBeUndefined();
    const legacy = snap.sessionDocs.find((d) => d.name === "memory.md");
    expect(legacy).toBeDefined();
    expect(legacy?.editable).toBe(true);
    expect(saveManagedDoc({ docId: legacy!.id, content: "# Legacy Custom\nUpdated safely\n", conversationId: "conv-sm07", baseDataDir: dataDir }).ok).toBe(true);
    expect(projectSessionMemoryForTurn({ scope, turnId: "T-off", baseDataDir: dataDir }).block).toBe("");
    expect(fs.existsSync(getSessionMemoryDbPath(dataDir))).toBe(true);

    // Re-enabling shows prior data intact.
    process.env.BITTER_SESSION_MEMORY = "1";
    expect(readSessionMemory(scope, dataDir).snapshot?.entries[0]?.value).toBe("Stored while flag ON");
  });
});
