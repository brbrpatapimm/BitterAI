import fs from "node:fs";
import path from "node:path";
import {
  filterMemoryBlockByInstructionState,
  resolveAllMemoryBlocksAgainstInstructions,
} from "@/lib/memory/conflict-resolver";
import type { UnifiedInstructionState } from "@/lib/instructions/state";

export interface UnifiedMemoryFabricInput {
  state: UnifiedInstructionState | undefined;
  localCwd: string;
  userMessage: string;
  includeEpisodicRecall: boolean;
  bitterMemoryBlock: string;
  autoMemoryBlock: string;
  habitsBlock: string;
  episodicBlock: string;
  sessionDocsBlock: string;
}

export interface UnifiedMemoryFabricOutput {
  bitterMemoryBlock: string;
  autoMemoryBlock: string;
  habitsBlock: string;
  episodicBlock: string;
  sessionDocsBlock: string;
  dedupedLinesCount: number;
  foreignWorkspaceFilteredCount: number;
  stalePathFilteredCount: number;
  conflictFilteredCount: number;
}

const REL_WORKSPACE_FILE_RE =
  /(?:`|(?<![A-Za-z0-9_./:-]))((?:lib|components|app|src|tests|scripts|src-tauri\/src)\/[A-Za-z0-9._/-]+\.(?:ts|tsx|js|jsx|mjs|cjs|rs|py|json|css))(?:`|\b)/g;

function referencesDeletedLocalFile(line: string, localCwd: string, cwdExists: boolean): boolean {
  if (!cwdExists || !localCwd) return false;
  // Strip HTTP(S) URLs first so external repo links (e.g. github.com/.../lib/foo.ts) never false-positive
  const cleanedLine = line.replace(/https?:\/\/\S+/gi, " ");
  let checked = 0;
  let missing = 0;
  REL_WORKSPACE_FILE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = REL_WORKSPACE_FILE_RE.exec(cleanedLine)) !== null) {
    const rel = m[1];
    if (!rel || rel.includes("..")) continue;
    checked += 1;
    const abs = path.join(localCwd, rel);
    if (!fs.existsSync(abs)) {
      missing += 1;
    }
  }
  return checked > 0 && missing === checked;
}

const WORKSPACE_PATH_RE =
  /(?:[A-Za-z]:[\\/](?:Users|Projects|Work|Dev|Repos|Downloads)[\\/][^\r\n"'`,;()[\]]+|\/(?:Users|home)\/[^\r\n"'`,;()[\]\s]+\/[^\r\n"'`,;()[\]]+)/gi;

const NON_WORKSPACE_PATH_SEGMENTS_RE =
  /(?:^|[\\/])(?:\.bitter-ai|\.gemini|appdata|desktop|documents|program files(?:\s*\(x86\))?|programdata|windows|\.venv|venv|node_modules|\.cargo|\.rustup|\.local)(?:$|[\\/])/i;

function normalizeLineFingerprint(line: string): string {
  return line
    .replace(/^\s*[-*•]\s*/, "")
    .replace(/`+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isSameOrSubpath(candidate: string, base: string): boolean {
  if (!candidate || !base) return false;
  return candidate === base || candidate.startsWith(`${base}\\`) || candidate.startsWith(`${base}/`);
}

function referencesForeignWorkspace(
  line: string,
  currentCwdNormalized: string,
  currentBasenameLower: string,
  userMessageLower: string
): boolean {
  if (!currentCwdNormalized) return false;
  const matches = line.match(WORKSPACE_PATH_RE);
  if (!matches || matches.length === 0) return false;
  for (const raw of matches) {
    const norm = path.normalize(raw).toLowerCase().replace(/[\\\/.]+$/, "");
    // Allow references inside the active workspace or non-workspace user/OS/tool directories
    if (
      isSameOrSubpath(norm, currentCwdNormalized) ||
      isSameOrSubpath(currentCwdNormalized, norm) ||
      NON_WORKSPACE_PATH_SEGMENTS_RE.test(norm)
    ) {
      continue;
    }
    const segs = norm.split(/[\\/]/).filter(Boolean);
    const foreignLeaf = segs[segs.length - 1] || "";
    const foreignFirstToken = foreignLeaf.split(/\s+/)[0] || "";
    // If user explicitly named that other workspace in this turn, allow it
    if (
      (foreignLeaf.length >= 3 && userMessageLower.includes(foreignLeaf)) ||
      (foreignFirstToken.length >= 3 && userMessageLower.includes(foreignFirstToken))
    ) {
      continue;
    }
    if (foreignLeaf && foreignLeaf !== currentBasenameLower) {
      return true;
    }
  }
  return false;
}

function cleanAndDedupeMemoryBlock(
  block: string,
  seenFingerprints: Set<string>,
  options: {
    currentCwdNormalized: string;
    currentBasenameLower: string;
    userMessageLower: string;
    localCwd: string;
    cwdExists: boolean;
    filterForeignWorkspace: boolean;
    filterStaleLocalFiles: boolean;
  }
): { block: string; deduped: number; foreignFiltered: number; staleFiltered: number } {
  if (!block || !block.trim()) {
    return { block: "", deduped: 0, foreignFiltered: 0, staleFiltered: 0 };
  }
  const lines = block.split(/\r?\n/);
  const kept: string[] = [];
  let deduped = 0;
  let foreignFiltered = 0;
  let staleFiltered = 0;
  let keptBullets = 0;
  let sawBullet = false;
  let skippingContinuation = false;

  for (const line of lines) {
    const isBullet = /^\s*[-*•]\s+/.test(line);
    if (!isBullet) {
      if (skippingContinuation && /^\s{2,}\S/.test(line)) {
        continue;
      }
      skippingContinuation = false;
      kept.push(line);
      continue;
    }
    skippingContinuation = false;
    sawBullet = true;
    if (
      options.filterForeignWorkspace &&
      referencesForeignWorkspace(
        line,
        options.currentCwdNormalized,
        options.currentBasenameLower,
        options.userMessageLower
      )
    ) {
      foreignFiltered += 1;
      skippingContinuation = true;
      continue;
    }
    if (
      options.filterStaleLocalFiles &&
      referencesDeletedLocalFile(line, options.localCwd, options.cwdExists)
    ) {
      staleFiltered += 1;
      skippingContinuation = true;
      continue;
    }
    const fp = normalizeLineFingerprint(line);
    if (fp.length >= 16) {
      if (seenFingerprints.has(fp)) {
        deduped += 1;
        skippingContinuation = true;
        continue;
      }
      seenFingerprints.add(fp);
    }
    keptBullets += 1;
    kept.push(line);
  }

  // Only drop wrapper if every bullet was dropped AND no substantive prose remains outside XML/headings
  if (sawBullet && keptBullets === 0) {
    const hasProse = kept.some((l) => {
      const t = l.trim();
      return t.length > 0 && !/^<\/?[a-z_][^>]*>$/i.test(t) && !/^#{1,6}\s/.test(t);
    });
    if (!hasProse) {
      return { block: "", deduped, foreignFiltered, staleFiltered };
    }
  }
  return { block: kept.join("\n"), deduped, foreignFiltered, staleFiltered };
}

/**
 * Unifies all prompt-bound memory stores under a single authority hierarchy:
 *   Active Instructions > Session Docs > Workspace Auto-Memory > Curated Bitter Memory > Habits > Episodic Recall.
 * - Filters EVERY store (including `bitterMemoryBlock`) against active `UnifiedInstructionState`.
 * - Deduplicates repeated bullets across overlapping stores to prevent prompt bloat & attention dilution.
 * - Blocks foreign-workspace path leakage in episodic & auto-memory when the user didn't mention that workspace.
 */
export function buildUnifiedMemoryFabric(
  input: UnifiedMemoryFabricInput
): UnifiedMemoryFabricOutput {
  const resolved = resolveAllMemoryBlocksAgainstInstructions({
    state: input.state,
    episodicBlock: input.includeEpisodicRecall ? input.episodicBlock : "",
    habitsBlock: input.habitsBlock,
    autoMemoryBlock: input.autoMemoryBlock,
    repoBriefBlock: "",
    sessionDocsBlock: input.sessionDocsBlock,
  });
  const filteredBitter = filterMemoryBlockByInstructionState(
    "auto_memory",
    input.bitterMemoryBlock,
    input.state
  );

  const currentCwdNormalized = input.localCwd
    ? path.normalize(input.localCwd).toLowerCase().replace(/[\\\/]+$/, "")
    : "";
  const currentBasenameLower = currentCwdNormalized
    ? currentCwdNormalized.split(/[\\/]/).filter(Boolean).pop() || ""
    : "";
  const userMessageLower = (input.userMessage || "").toLowerCase();
  const seen = new Set<string>();

  const cwdExists = Boolean(input.localCwd && fs.existsSync(input.localCwd));
  const sessionRes = cleanAndDedupeMemoryBlock(resolved.sessionDocsBlock, seen, {
    currentCwdNormalized,
    currentBasenameLower,
    userMessageLower,
    localCwd: input.localCwd,
    cwdExists,
    filterForeignWorkspace: false,
    filterStaleLocalFiles: false,
  });
  const autoRes = cleanAndDedupeMemoryBlock(resolved.autoMemoryBlock, seen, {
    currentCwdNormalized,
    currentBasenameLower,
    userMessageLower,
    localCwd: input.localCwd,
    cwdExists,
    filterForeignWorkspace: true,
    filterStaleLocalFiles: true,
  });
  const bitterRes = cleanAndDedupeMemoryBlock(filteredBitter.block, seen, {
    currentCwdNormalized,
    currentBasenameLower,
    userMessageLower,
    localCwd: input.localCwd,
    cwdExists,
    filterForeignWorkspace: false,
    filterStaleLocalFiles: false,
  });
  const habitsRes = cleanAndDedupeMemoryBlock(resolved.habitsBlock, seen, {
    currentCwdNormalized,
    currentBasenameLower,
    userMessageLower,
    localCwd: input.localCwd,
    cwdExists,
    filterForeignWorkspace: true,
    filterStaleLocalFiles: false,
  });
  const episodicRes = cleanAndDedupeMemoryBlock(resolved.episodicBlock, seen, {
    currentCwdNormalized,
    currentBasenameLower,
    userMessageLower,
    localCwd: input.localCwd,
    cwdExists,
    filterForeignWorkspace: true,
    filterStaleLocalFiles: true,
  });

  return {
    sessionDocsBlock: sessionRes.block,
    autoMemoryBlock: autoRes.block,
    bitterMemoryBlock: bitterRes.block,
    habitsBlock: habitsRes.block,
    episodicBlock: episodicRes.block,
    dedupedLinesCount:
      sessionRes.deduped +
      autoRes.deduped +
      bitterRes.deduped +
      habitsRes.deduped +
      episodicRes.deduped,
    foreignWorkspaceFilteredCount:
      autoRes.foreignFiltered + habitsRes.foreignFiltered + episodicRes.foreignFiltered,
    stalePathFilteredCount: autoRes.staleFiltered + episodicRes.staleFiltered,
    conflictFilteredCount: resolved.totalFiltered + filteredBitter.filteredCount,
  };
}
