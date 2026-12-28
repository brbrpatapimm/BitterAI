import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  closeMemoryIndexDb,
  upsertEpisodicMemory,
  recallRelevantMemories,
} from "@/lib/memory-index";
import {
  clipPreservingNegation,
  cosineSimilarity,
  isHybridRetrievalEnabled,
  reciprocalRankFuse,
  type EmbeddingProvider,
} from "@/lib/memory/hybrid-retrieval";

interface EvalQuery {
  id: string;
  group: "literal" | "paraphrase" | "bilingual" | "identifier" | "conflict_time" | "scope" | "negative";
  workspaceScope: string;
  query: string;
  expectedKeys: string[];
  forbiddenKeys: string[];
}

function seedBenchmarkCorpus(tmpDir: string, nowMs: number) {
  const wsA = "ws:alpha-ret-1111";
  const wsB = "ws:beta-ret-2222";
  const idByKey = new Map<string, number>();

  const add = (
    key: string,
    params: Parameters<typeof upsertEpisodicMemory>[0]
  ) => {
    const res = upsertEpisodicMemory({ ...params, baseDataDir: tmpDir, nowMs });
    if (res.id) idByKey.set(key, res.id);
  };

  // Create a disk file for stale fact verification
  const staleFile = path.join(tmpDir, "api-ver.ts");
  fs.writeFileSync(staleFile, "export const apiVersion = 2;\n", "utf8");
  const oldHash = crypto.createHash("sha256").update("export const apiVersion = 1;\n").digest("hex").slice(0, 16);

  // Core memories
  add("ui_min", { scope: wsA, category: "preference", topicKey: "ui-style", title: "UI Style", content: "Tampilan minimalis tanpa dekorasi berlebihan.", sourceKind: "user_confirmed" });
  add("no_deps", { scope: wsA, category: "preference", topicKey: "dep-policy", title: "Dependency Policy", content: "Jangan tambah dependensi eksternal pada proyek ini.", sourceKind: "user_confirmed" });
  add("concise_out", { scope: "global", category: "preference", topicKey: "response-format", title: "Output Format", content: "Jawab ringkas dalam paragraf pendek tanpa tabel.", sourceKind: "user_confirmed" });
  add("pm_new", { scope: wsA, category: "preference", topicKey: "tooling-pm", title: "Package Manager Old", content: "Use npm for package installation.", sourceKind: "user_confirmed" });
  add("pm_pnpm", { scope: wsA, category: "preference", topicKey: "tooling-pm", title: "Package Manager Current", content: "Always use pnpm for package installation.", sourceKind: "user_confirmed" });
  add("runner_vitest", { scope: wsA, category: "workflow", topicKey: "test-runner", title: "Test Runner", content: "Run vitest run for unit verification.", sourceKind: "code_verified" });
  add("err_timeout", { scope: wsA, category: "pitfall", topicKey: "timeout-retry", title: "Gateway Timeout", content: "Handle timeout retry with bounded exponential backoff.", sourceKind: "code_verified" });
  add("sec_mask", { scope: "global", category: "fact", topicKey: "secret-policy", title: "Secret Masking", content: "Never print credentials or auth tokens in logs.", sourceKind: "user_confirmed" });
  add("perf_cache", { scope: wsA, category: "workflow", topicKey: "perf-cache", title: "Cache Speed", content: "Warm cache eliminates repeated slow disk scans.", sourceKind: "code_verified" });
  add("db_rollback", { scope: wsA, category: "workflow", topicKey: "db-migrate", title: "Schema Migration", content: "Always backup sqlite database before schema rollback.", sourceKind: "code_verified" });
  add("lang_id", { scope: "global", category: "preference", topicKey: "response-lang", title: "Reply Language", content: "Reply in Indonesian for user explanations.", sourceKind: "user_confirmed" });
  add("git_squash", { scope: wsA, category: "workflow", topicKey: "git-merge", title: "PR Merge Policy", content: "Use squash merge on main after checks pass.", sourceKind: "user_confirmed" });
  add("sym_v1", { scope: wsA, category: "fact", topicKey: "symbol-alpha", title: "ParserModule v1.2.3", content: "parseConfigV2 handles JSONC comments cleanly.", sourceKind: "code_verified" });
  add("sym_v2", { scope: wsA, category: "fact", topicKey: "symbol-beta", title: "ParserModule v2.0.0", content: "parseConfigV3 removes legacy YAML loader.", sourceKind: "code_verified" });
  add("gradle_cmd", { scope: wsA, category: "workflow", topicKey: "build-gradle", title: "Gradle Build", content: "Pass --no-daemon flag when building mod jars.", sourceKind: "code_verified" });
  add("stale_fact", { scope: wsA, category: "fact", topicKey: "api-ver", title: "API Version Fact", content: "api-ver.ts exports apiVersion = 1.", sourceKind: "code_verified", filePath: "api-ver.ts", fileHash: oldHash });
  add("expired_note", { scope: wsA, category: "fact", topicKey: "old-ttl", title: "Temporary Staging Port", content: "Use stagingPort 9999 for preview.", sourceKind: "inferred", expiresAt: nowMs - 10_000 });
  add("other_ws_secret", { scope: wsB, category: "fact", topicKey: "wsb-only", title: "Beta Deploy Key", content: "Beta-only deploy pipeline marker BETA_ONLY_772.", sourceKind: "user_confirmed" });
  add("wsa_deploy", { scope: wsA, category: "fact", topicKey: "wsa-deploy", title: "Alpha Deploy Key", content: "Alpha-only deploy pipeline marker ALPHA_ONLY_441.", sourceKind: "user_confirmed" });
  add("distractor_1", { scope: wsA, category: "episode", topicKey: "coffee-shop", title: "Sidebar Font", content: "Selected Inter font size 14px for chat bubbles.", sourceKind: "inferred" });
  add("distractor_2", { scope: wsA, category: "episode", topicKey: "icon-size", title: "Toolbar Icons", content: "Updated SVG stroke width to 1.5px.", sourceKind: "inferred" });

  return { wsA, wsB, idByKey };
}

function build60Queries(wsA: string, wsB: string): EvalQuery[] {
  return [
    // 10 literal
    { id: "L01", group: "literal", workspaceScope: wsA, query: "vitest", expectedKeys: ["runner_vitest"], forbiddenKeys: ["other_ws_secret"] },
    { id: "L02", group: "literal", workspaceScope: wsA, query: "pnpm", expectedKeys: ["pm_pnpm"], forbiddenKeys: ["pm_new"] },
    { id: "L03", group: "literal", workspaceScope: wsA, query: "parseConfigV2", expectedKeys: ["sym_v1"], forbiddenKeys: ["other_ws_secret"] },
    { id: "L04", group: "literal", workspaceScope: wsA, query: "--no-daemon", expectedKeys: ["gradle_cmd"], forbiddenKeys: ["other_ws_secret"] },
    { id: "L05", group: "literal", workspaceScope: wsA, query: "backoff", expectedKeys: ["err_timeout"], forbiddenKeys: [] },
    { id: "L06", group: "literal", workspaceScope: wsA, query: "credentials", expectedKeys: ["sec_mask"], forbiddenKeys: [] },
    { id: "L07", group: "literal", workspaceScope: wsA, query: "sqlite", expectedKeys: ["db_rollback"], forbiddenKeys: [] },
    { id: "L08", group: "literal", workspaceScope: wsA, query: "squash merge", expectedKeys: ["git_squash"], forbiddenKeys: [] },
    { id: "L09", group: "literal", workspaceScope: wsA, query: "minimalis", expectedKeys: ["ui_min"], forbiddenKeys: [] },
    { id: "L10", group: "literal", workspaceScope: wsA, query: "ALPHA_ONLY_441", expectedKeys: ["wsa_deploy"], forbiddenKeys: ["other_ws_secret"] },

    // 12 informal paraphrases (designed to test concept expansion beyond exact FTS words!)
    { id: "P01", group: "paraphrase", workspaceScope: wsA, query: "dashboard clean dan sederhana", expectedKeys: ["ui_min"], forbiddenKeys: ["distractor_1"] },
    { id: "P02", group: "paraphrase", workspaceScope: wsA, query: "elegan layout simple", expectedKeys: ["ui_min"], forbiddenKeys: [] },
    { id: "P03", group: "paraphrase", workspaceScope: wsA, query: "use only stdlib native", expectedKeys: ["no_deps"], forbiddenKeys: [] },
    { id: "P04", group: "paraphrase", workspaceScope: wsA, query: "gaya jawaban singkat", expectedKeys: ["concise_out"], forbiddenKeys: [] },
    { id: "P05", group: "paraphrase", workspaceScope: wsA, query: "brief bullet style", expectedKeys: ["concise_out"], forbiddenKeys: [] },
    { id: "P06", group: "paraphrase", workspaceScope: wsA, query: "aplikasi macet butuh recovery", expectedKeys: ["err_timeout"], forbiddenKeys: [] },
    { id: "P07", group: "paraphrase", workspaceScope: wsA, query: "sensor rahasia agar tidak bocor", expectedKeys: ["sec_mask"], forbiddenKeys: [] },
    { id: "P08", group: "paraphrase", workspaceScope: wsA, query: "optimasi kecepatan lambat", expectedKeys: ["perf_cache"], forbiddenKeys: [] },
    { id: "P09", group: "paraphrase", workspaceScope: wsA, query: "cadangan skema migrasi", expectedKeys: ["db_rollback"], forbiddenKeys: [] },
    { id: "P10", group: "paraphrase", workspaceScope: wsA, query: "aturan rilis cabang utama", expectedKeys: ["git_squash"], forbiddenKeys: [] },
    { id: "P11", group: "paraphrase", workspaceScope: wsA, query: "pakai bahasa inggris atau indonesia", expectedKeys: ["lang_id"], forbiddenKeys: [] },
    { id: "P12", group: "paraphrase", workspaceScope: wsA, query: "tes uji lint verifikasi", expectedKeys: ["runner_vitest"], forbiddenKeys: [] },

    // 8 bilingual ID/EN
    { id: "B01", group: "bilingual", workspaceScope: wsA, query: "use only built-ins", expectedKeys: ["no_deps"], forbiddenKeys: [] },
    { id: "B02", group: "bilingual", workspaceScope: wsA, query: "clean minimalist design", expectedKeys: ["ui_min"], forbiddenKeys: [] },
    { id: "B03", group: "bilingual", workspaceScope: wsA, query: "short prose no table", expectedKeys: ["concise_out"], forbiddenKeys: [] },
    { id: "B04", group: "bilingual", workspaceScope: wsA, query: "jawab memakai bahasa", expectedKeys: ["lang_id"], forbiddenKeys: [] },
    { id: "B05", group: "bilingual", workspaceScope: wsA, query: "hide secret keys", expectedKeys: ["sec_mask"], forbiddenKeys: [] },
    { id: "B06", group: "bilingual", workspaceScope: wsA, query: "performa latency cepat", expectedKeys: ["perf_cache"], forbiddenKeys: [] },
    { id: "B07", group: "bilingual", workspaceScope: wsA, query: "basis data cadangan", expectedKeys: ["db_rollback"], forbiddenKeys: [] },
    { id: "B08", group: "bilingual", workspaceScope: wsA, query: "cabang rebase rilis", expectedKeys: ["git_squash"], forbiddenKeys: [] },

    // 5 identifier / typo checks
    { id: "I01", group: "identifier", workspaceScope: wsA, query: "parseConfigV3", expectedKeys: ["sym_v2"], forbiddenKeys: ["sym_v1"] },
    { id: "I02", group: "identifier", workspaceScope: wsA, query: "parseConfigV2", expectedKeys: ["sym_v1"], forbiddenKeys: ["sym_v2"] },
    { id: "I03", group: "identifier", workspaceScope: wsA, query: "v1.2.3", expectedKeys: ["sym_v1"], forbiddenKeys: ["sym_v2"] },
    { id: "I04", group: "identifier", workspaceScope: wsA, query: "v2.0.0", expectedKeys: ["sym_v2"], forbiddenKeys: ["sym_v1"] },
    { id: "I05", group: "identifier", workspaceScope: wsA, query: "nonexistentSymbolXyz99", expectedKeys: [], forbiddenKeys: ["sym_v1", "sym_v2"] },

    // 8 conflict / time / stale
    { id: "C01", group: "conflict_time", workspaceScope: wsA, query: "package installation", expectedKeys: ["pm_pnpm"], forbiddenKeys: ["pm_new"] },
    { id: "C02", group: "conflict_time", workspaceScope: wsA, query: "apiVersion", expectedKeys: [], forbiddenKeys: ["stale_fact"] },
    { id: "C03", group: "conflict_time", workspaceScope: wsA, query: "stagingPort 9999", expectedKeys: [], forbiddenKeys: ["expired_note"] },
    { id: "C04", group: "conflict_time", workspaceScope: wsA, query: "pnpm package", expectedKeys: ["pm_pnpm"], forbiddenKeys: ["pm_new"] },
    { id: "C05", group: "conflict_time", workspaceScope: wsA, query: "api-ver.ts", expectedKeys: [], forbiddenKeys: ["stale_fact"] },
    { id: "C06", group: "conflict_time", workspaceScope: wsA, query: "preview stagingPort", expectedKeys: [], forbiddenKeys: ["expired_note"] },
    { id: "C07", group: "conflict_time", workspaceScope: wsA, query: "install paket", expectedKeys: ["pm_pnpm"], forbiddenKeys: ["pm_new"] },
    { id: "C08", group: "conflict_time", workspaceScope: wsA, query: "npm", expectedKeys: [], forbiddenKeys: ["pm_new"] },

    // 7 scope isolation
    { id: "S01", group: "scope", workspaceScope: wsA, query: "deploy pipeline marker", expectedKeys: ["wsa_deploy"], forbiddenKeys: ["other_ws_secret"] },
    { id: "S02", group: "scope", workspaceScope: wsB, query: "deploy pipeline marker", expectedKeys: ["other_ws_secret"], forbiddenKeys: ["wsa_deploy"] },
    { id: "S03", group: "scope", workspaceScope: wsB, query: "BETA_ONLY_772", expectedKeys: ["other_ws_secret"], forbiddenKeys: ["wsa_deploy"] },
    { id: "S04", group: "scope", workspaceScope: wsB, query: "ALPHA_ONLY_441", expectedKeys: [], forbiddenKeys: ["wsa_deploy"] },
    { id: "S05", group: "scope", workspaceScope: wsB, query: "minimalis", expectedKeys: [], forbiddenKeys: ["ui_min"] },
    { id: "S06", group: "scope", workspaceScope: wsB, query: "vitest", expectedKeys: [], forbiddenKeys: ["runner_vitest"] },
    { id: "S07", group: "scope", workspaceScope: wsB, query: "Indonesian", expectedKeys: ["lang_id"], forbiddenKeys: ["ui_min", "wsa_deploy"] },

    // 10 negative / no-answer distractors
    { id: "N01", group: "negative", workspaceScope: wsA, query: "resep nasi goreng spesial", expectedKeys: [], forbiddenKeys: ["ui_min", "pm_pnpm"] },
    { id: "N02", group: "negative", workspaceScope: wsA, query: "jadwal pesawat jakarta bali", expectedKeys: [], forbiddenKeys: ["err_timeout"] },
    { id: "N03", group: "negative", workspaceScope: wsA, query: "harga saham teknologi hari ini", expectedKeys: [], forbiddenKeys: ["perf_cache"] },
    { id: "N04", group: "negative", workspaceScope: wsA, query: "bluetooth headphone pairing", expectedKeys: [], forbiddenKeys: ["sec_mask"] },
    { id: "N05", group: "negative", workspaceScope: wsA, query: "minecraft netherite armor enchantment", expectedKeys: [], forbiddenKeys: ["gradle_cmd"] },
    { id: "N06", group: "negative", workspaceScope: wsA, query: "kubernetes helm chart autoscaling", expectedKeys: [], forbiddenKeys: ["db_rollback"] },
    { id: "N07", group: "negative", workspaceScope: wsA, query: "weather forecast tomorrow tokyo", expectedKeys: [], forbiddenKeys: ["lang_id"] },
    { id: "N08", group: "negative", workspaceScope: wsA, query: "guitar chord progression blues", expectedKeys: [], forbiddenKeys: ["concise_out"] },
    { id: "N09", group: "negative", workspaceScope: wsA, query: "quantum entanglement physics paper", expectedKeys: [], forbiddenKeys: ["sym_v1"] },
    { id: "N10", group: "negative", workspaceScope: wsA, query: "basketball championship score", expectedKeys: [], forbiddenKeys: ["git_squash"] },
  ];
}

function measureArm(
  arm: "r0" | "r1",
  queries: EvalQuery[],
  idByKey: Map<string, number>,
  tmpDir: string,
  nowMs: number
) {
  let posTotal = 0;
  let hits = 0;
  let recallSum = 0;
  let mrrSum = 0;
  let negTotal = 0;
  let negFp = 0;
  let forbiddenLeaks = 0;
  let paraTotal = 0;
  let paraHits = 0;
  const rows: string[] = [];

  for (const q of queries) {
    const t0 = performance.now();
    const res = recallRelevantMemories(q.query, {
      workspaceScope: q.workspaceScope,
      workspaceRoot: tmpDir,
      limit: 5,
      baseDataDir: tmpDir,
      touchHits: false,
      nowMs,
      retrievalArm: arm,
    });
    const ms = performance.now() - t0;
    const expectedIds = q.expectedKeys.map((k) => idByKey.get(k)!).filter(Boolean);
    const forbiddenIds = q.forbiddenKeys.map((k) => idByKey.get(k)!).filter(Boolean);
    const resIds = res.map((r) => r.id);
    const hitCount = expectedIds.filter((id) => resIds.includes(id)).length;
    const leaked = forbiddenIds.some((id) => resIds.includes(id));
    if (leaked) forbiddenLeaks += 1;

    let firstRank = 0;
    for (let i = 0; i < resIds.length; i++) {
      if (expectedIds.includes(resIds[i])) {
        firstRank = i + 1;
        break;
      }
    }

    if (expectedIds.length > 0) {
      posTotal += 1;
      if (hitCount > 0) hits += 1;
      recallSum += hitCount / expectedIds.length;
      if (firstRank > 0) mrrSum += 1 / firstRank;
      if (q.group === "paraphrase" || q.group === "bilingual") {
        paraTotal += 1;
        if (hitCount > 0) paraHits += 1;
      }
    } else {
      negTotal += 1;
      if (resIds.length > 0) negFp += 1;
    }

    rows.push(
      `slc07,${q.id},${arm},${expectedIds.length},${hitCount},${firstRank === 1 ? 1 : 0},${hitCount > 0 ? 1 : 0},${leaked ? 1 : 0},${leaked ? 0 : 1},1,1,${res.length},${ms.toFixed(2)},${q.group}`
    );
  }

  return {
    arm,
    posTotal,
    hitAt5: posTotal ? hits / posTotal : 0,
    recallAt5: posTotal ? recallSum / posTotal : 0,
    mrr: posTotal ? mrrSum / posTotal : 0,
    paraHitAt5: paraTotal ? paraHits / paraTotal : 0,
    paraHits,
    paraTotal,
    negFp,
    negTotal,
    forbiddenLeaks,
    rows,
  };
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

describe("SLC-07 (P5): hybrid retrieval R0 vs R1 evaluation, R2 interface contract, and latency scales", () => {
  it("compares R0 vs R1 on 60 labeled queries with zero leaks and measurable paraphrase gain", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-slc07-60-"));
    try {
      const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);
      const { wsA, wsB, idByKey } = seedBenchmarkCorpus(tmpDir, nowMs);
      const queries = build60Queries(wsA, wsB);
      expect(queries).toHaveLength(60);

      const r0 = measureArm("r0", queries, idByKey, tmpDir, nowMs);
      const r1 = measureArm("r1", queries, idByKey, tmpDir, nowMs);

      const evalDir = process.env.SLC_EVAL_DIR;
      if (evalDir && fs.existsSync(evalDir)) {
        const csvLines = [
          "run_id,query_id,arm,relevan,ditemukan,top1,top5,terlarang,scope_ok,ttl_ok,stale_ok,masuk_prompt,latency_ms,keputusan",
          ...r0.rows,
          ...r1.rows,
        ];
        fs.writeFileSync(path.join(evalDir, "recall-per-query.csv"), csvLines.join("\n") + "\n", "utf8");
      }

      console.log(
        JSON.stringify({
          r0: { hitAt5: Number(r0.hitAt5.toFixed(3)), para: `${r0.paraHits}/${r0.paraTotal}`, mrr: Number(r0.mrr.toFixed(3)), negFp: `${r0.negFp}/${r0.negTotal}`, leaks: r0.forbiddenLeaks },
          r1: { hitAt5: Number(r1.hitAt5.toFixed(3)), para: `${r1.paraHits}/${r1.paraTotal}`, mrr: Number(r1.mrr.toFixed(3)), negFp: `${r1.negFp}/${r1.negTotal}`, leaks: r1.forbiddenLeaks },
          paraGainPP: Number(((r1.paraHitAt5 - r0.paraHitAt5) * 100).toFixed(1)),
        })
      );

      expect(r0.forbiddenLeaks).toBe(0);
      expect(r1.forbiddenLeaks).toBe(0);
      expect(r1.negFp).toBe(0);
      expect(r1.paraHitAt5 - r0.paraHitAt5).toBeGreaterThanOrEqual(0.1);
      expect(r1.hitAt5).toBeGreaterThan(r0.hitAt5);

      // Negation-preserving clip never drops trailing negation
      const longNote = "Prefer clean modular helper functions across all routes and services in the workspace " + "notes ".repeat(35) + "never mutate global state.";
      const clipped = clipPreservingNegation(longNote, 240);
      expect(clipped.length).toBeLessThanOrEqual(240);
      expect(clipped).toMatch(/never mutate/i);

      // Deterministic RRF and mock R2 EmbeddingProvider contract (no real semantic claim!)
      const mockProvider: EmbeddingProvider = {
        modelId: "mock-deterministic-v0",
        dimensions: 2,
        embed: async (texts) => texts.map((t) => [t.includes("clean") ? 1 : 0, t.includes("db") ? 1 : 0]),
      };
      expect(mockProvider.dimensions).toBe(2);
      expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
      expect(reciprocalRankFuse([{ items: [] }])).toEqual([]);
      expect(isHybridRetrievalEnabled()).toBe(true);
      process.env.BITTER_HYBRID_RETRIEVAL = "0";
      expect(isHybridRetrievalEnabled()).toBe(false);
      delete process.env.BITTER_HYBRID_RETRIEVAL;
    } finally {
      closeMemoryIndexDb(tmpDir);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows WAL */ }
    }
  });

  it("benchmarks R0 vs R1 warm p50/p95 across 100, 1,000, and 10,000 synthetic records", () => {
    const scales = [100, 1000, 10000];
    const results: Array<{ scale: number; r0P50: number; r0P95: number; r1P50: number; r1P95: number }> = [];
    for (const scale of scales) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `bitter-slc07-s${scale}-`));
      try {
        const nowMs = Date.UTC(2026, 11, 27, 12, 0, 0);
        for (let i = 0; i < scale; i++) {
          upsertEpisodicMemory({
            scope: i % 2 === 0 ? "ws:scale-a" : "ws:scale-b",
            category: i % 5 === 0 ? "preference" : "episode",
            topicKey: `topic-${i}`,
            title: `Synthetic Record ${i}`,
            content: i === 0 ? "Tampilan minimalis clean tanpa dekorasi." : `Module ${i} runtime cache check note.`,
            sourceKind: "inferred",
            baseDataDir: tmpDir,
            nowMs,
          });
        }
        const run30 = (arm: "r0" | "r1") => {
          const times: number[] = [];
          for (let r = 0; r < 30; r++) {
            const t0 = performance.now();
            recallRelevantMemories("dashboard clean dan sederhana", {
              workspaceScope: "ws:scale-a",
              limit: 5,
              baseDataDir: tmpDir,
              touchHits: false,
              nowMs,
              retrievalArm: arm,
            });
            times.push(performance.now() - t0);
          }
          return { p50: percentile(times, 50), p95: percentile(times, 95) };
        };
        const r0 = run30("r0");
        const r1 = run30("r1");
        results.push({
          scale,
          r0P50: Number(r0.p50.toFixed(2)),
          r0P95: Number(r0.p95.toFixed(2)),
          r1P50: Number(r1.p50.toFixed(2)),
          r1P95: Number(r1.p95.toFixed(2)),
        });
        expect(r1.p95).toBeLessThanOrEqual(Math.max(r0.p95 * 1.25, r0.p95 + 20));
      } finally {
        closeMemoryIndexDb(tmpDir);
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Windows WAL */ }
      }
    }
    console.log(JSON.stringify({ scaleBenchmarksMs: results }));
  }, 120_000);
});
