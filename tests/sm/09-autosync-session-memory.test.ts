import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureSessionMemoryFromTurn } from "@/lib/session-memory/capture";
import { readSessionMemory } from "@/lib/session-memory/store";

describe("SM09: Claude-Code style auto-sync of memory.md from real turn work", () => {
  let tmpRoot = "";
  let dataDir = "";
  const scope = { ownerId: "owner-sm09", workspaceId: "ws-sm09", conversationId: "conv-superbot" };

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sm09-"));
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

  it("auto-syncs modified files, passing checks, VCS commit, and natural preferences without robotic prefixes", () => {
    let updateEvents = 0;
    const res1 = captureSessionMemoryFromTurn({
      scope,
      rawUserMessage: "tulis ulang semua dokumentasi ke bahasa Inggris dan pakai skill simply",
      turnId: "turn-1",
      autoMemoryEnabled: true,
      modifiedFiles: ["README.md", "package.json", "src/index.js"],
      executedCommands: [
        { command: "npm run check", exitCode: 0 },
        { command: "git commit -m 'docs: rewrite in English'", exitCode: 0 },
      ],
      baseDataDir: dataDir,
      onUpdated: () => {
        updateEvents += 1;
      },
    });

    expect(res1.captured).toBe(true);
    expect(updateEvents).toBe(1);

    const snap1 = readSessionMemory(scope, dataDir).snapshot!;
    const active1 = snap1.entries.filter((e) => e.status === "active");
    expect(active1.some((e) => e.topicKey === "output-language" && /inggris/i.test(e.value))).toBe(true);
    expect(active1.some((e) => e.topicKey === "session:skill" && e.value.includes("simply"))).toBe(true);
    expect(active1.some((e) => e.topicKey === "session:files-modified" && e.value.includes("README.md"))).toBe(true);
    expect(active1.some((e) => e.topicKey === "verify:command" && e.value.includes("npm run check"))).toBe(true);
    expect(active1.some((e) => e.topicKey === "session:vcs" && e.value.includes("git commit"))).toBe(true);

    // Subsequent turn merges modified files into a single active entry instead of bloating memory.md
    const res2 = captureSessionMemoryFromTurn({
      scope,
      rawUserMessage: "lanjut rapikan player",
      turnId: "turn-2",
      autoMemoryEnabled: true,
      modifiedFiles: ["src/player.js", "src/youtube.js"],
      executedCommands: [{ command: "npm run check", exitCode: 1 }], // failed command must NOT be recorded
      baseDataDir: dataDir,
    });
    expect(res2.captured).toBe(true);

    const snap2 = readSessionMemory(scope, dataDir).snapshot!;
    const activeFilesEntries = snap2.entries.filter(
      (e) => e.status === "active" && e.topicKey === "session:files-modified"
    );
    expect(activeFilesEntries).toHaveLength(1);
    expect(activeFilesEntries[0]?.value).toContain("Modified files (5):");
    expect(activeFilesEntries[0]?.value).toContain("src/player.js");
    expect(activeFilesEntries[0]?.value).toContain("README.md");
  });

  it("never records failed commands or prose-only questions without tool work", () => {
    const res = captureSessionMemoryFromTurn({
      scope,
      rawUserMessage: "Tolong cek file ini saja, semua tes sudah lulus.",
      turnId: "turn-3",
      autoMemoryEnabled: true,
      modifiedFiles: [],
      executedCommands: [{ command: "npm test", exitCode: 1 }],
      baseDataDir: dataDir,
    });
    expect(res.captured).toBe(false);
    expect(readSessionMemory(scope, dataDir).snapshot?.entries).toEqual([]);
  });
});
