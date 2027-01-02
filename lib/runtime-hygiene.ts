import "server-only";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getLocalFileReadCacheStats,
  invalidateLocalFileReadCache,
  invalidateLocalFileReadCacheForWorkspace,
} from "@/lib/local-fs";
import {
  disposeIdleLspServices,
  disposeLspForWorkspace,
  getActiveLspCounts,
} from "@/lib/lsp-engine";
import { clearLocalLlmDiscoveryCache } from "@/lib/local-llm-hub";
import { closeCodeGraphDb, shrinkCodeGraphMemory } from "@/lib/code-graph";
import { closeSemanticSearchDb, shrinkSemanticSearchMemory } from "@/lib/semantic-code-search";
import { shrinkMemoryIndexMemory } from "@/lib/memory-index";

const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60_000;
const DEFAULT_IDLE_LSP_TTL_MS = 10 * 60_000;

const gRuntimeHygiene = globalThis as unknown as {
  __bitterIdleSweeperTimer?: ReturnType<typeof setInterval> | null;
};

export interface RuntimeMemorySnapshot {
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  readCacheFiles: number;
  readCacheKb: number;
  activeTsLsp: number;
  activeStdioLsp: number;
  uptimeSec: number;
}

export function getRuntimeMemorySnapshot(): RuntimeMemorySnapshot {
  const mem = process.memoryUsage();
  const cache = getLocalFileReadCacheStats();
  const lsp = getActiveLspCounts();
  return {
    rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
    heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
    heapTotalMb: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
    readCacheFiles: cache.files,
    readCacheKb: Math.round(cache.bytes / 1024),
    activeTsLsp: lsp.tsServices,
    activeStdioLsp: lsp.stdioClients,
    uptimeSec: Math.round(process.uptime()),
  };
}

/**
 * Releases idle or all transient runtime caches (file read LRU, persistent TypeScript
 * LanguageServices, SQLite code-graph/semantic handles, local LLM cache) so Bitter AI
 * stays crisp and lightweight during all-day desktop sessions.
 */
export function trimIdleRuntimeMemory(aggressive = false): {
  beforeRssMb: number;
  afterRssMb: number;
  freedReadCacheFiles: number;
  disposedTsLsp: number;
  disposedStdioLsp: number;
  shrunkSqliteHandles: number;
} {
  const before = getRuntimeMemorySnapshot();
  const cacheBefore = getLocalFileReadCacheStats().files;
  invalidateLocalFileReadCache();
  clearLocalLlmDiscoveryCache();
  const lspRes = disposeIdleLspServices(aggressive ? 0 : 6 * 60 * 1000);
  let shrunkSqliteHandles = 0;
  if (aggressive) {
    try {
      closeCodeGraphDb();
    } catch {
      // Non-fatal
    }
    try {
      closeSemanticSearchDb();
    } catch {
      // Non-fatal
    }
    shrunkSqliteHandles += shrinkMemoryIndexMemory();
  } else {
    shrunkSqliteHandles += shrinkCodeGraphMemory();
    shrunkSqliteHandles += shrinkSemanticSearchMemory();
    shrunkSqliteHandles += shrinkMemoryIndexMemory();
  }
  const after = getRuntimeMemorySnapshot();
  return {
    beforeRssMb: before.rssMb,
    afterRssMb: after.rssMb,
    freedReadCacheFiles: cacheBefore,
    disposedTsLsp: lspRes.disposedTs,
    disposedStdioLsp: lspRes.disposedStdio,
    shrunkSqliteHandles,
  };
}

const LEGACY_VERSIONED_CACHE_FAMILIES: RegExp[] = [
  /^bitter-app-worker-v(\d+)\.ps1$/i,
  /^BitterAppControlV(\d+)\.dll$/i,
  /^BitterScreenNativeV?(\d*)\.dll$/i,
];

/**
 * Removes superseded versioned worker scripts & native helper DLLs in `~/.bitter-ai/cache`
 * while always preserving the highest/active version of each family.
 */
export function pruneLegacyCacheArtifacts(cacheDir?: string): number {
  let removed = 0;
  try {
    const dir = cacheDir || path.join(process.env.BITTER_DATA_DIR || path.join(os.homedir(), ".bitter-ai"), "cache");
    if (!fs.existsSync(dir)) return 0;
    const entries = fs.readdirSync(dir);
    for (const familyRe of LEGACY_VERSIONED_CACHE_FAMILIES) {
      const matched = entries
        .map((name) => {
          const m = familyRe.exec(name);
          if (!m) return null;
          const ver = m[1] ? Number.parseInt(m[1], 10) : 1;
          return { name, ver: Number.isFinite(ver) ? ver : 1 };
        })
        .filter((x): x is { name: string; ver: number } => x !== null)
        .sort((a, b) => b.ver - a.ver);

      for (const stale of matched.slice(1)) {
        try {
          fs.unlinkSync(path.join(dir, stale.name));
          removed += 1;
        } catch {
          // Ignore locked DLL/script still loaded by another process
        }
      }
    }
  } catch {
    // Non-fatal cache cleanup
  }
  return removed;
}

/**
 * Starts a lightweight `.unref()` periodic sweeper that evicts idle LSP instances
 * and shrinks open SQLite page caches without blocking process exit.
 */
export function startIdleRuntimeSweeper(options?: {
  intervalMs?: number;
  idleLspMs?: number;
}): boolean {
  if (gRuntimeHygiene.__bitterIdleSweeperTimer) return false;
  pruneLegacyCacheArtifacts();
  const intervalMs = Math.max(5_000, options?.intervalMs ?? DEFAULT_SWEEP_INTERVAL_MS);
  const idleLspMs = Math.max(30_000, options?.idleLspMs ?? DEFAULT_IDLE_LSP_TTL_MS);

  const timer = setInterval(() => {
    try {
      disposeIdleLspServices(idleLspMs);
      shrinkCodeGraphMemory();
      shrinkSemanticSearchMemory();
      shrinkMemoryIndexMemory();
    } catch {
      // Non-fatal background sweep
    }
  }, intervalMs);

  if (typeof timer.unref === "function") {
    timer.unref();
  }
  gRuntimeHygiene.__bitterIdleSweeperTimer = timer;
  return true;
}

export function stopIdleRuntimeSweeper(): boolean {
  const timer = gRuntimeHygiene.__bitterIdleSweeperTimer;
  if (!timer) return false;
  clearInterval(timer);
  gRuntimeHygiene.__bitterIdleSweeperTimer = null;
  return true;
}

export function isIdleRuntimeSweeperActive(): boolean {
  return Boolean(gRuntimeHygiene.__bitterIdleSweeperTimer);
}

/**
 * Releases transient LSP, SQLite code-graph/semantic handles, and file read cache
 * belonging only to `workspaceRoot` when switching away from or closing a workspace.
 * Active resources for other workspaces remain untouched.
 */
export function releaseWorkspaceRuntimeResources(
  workspaceRoot: string,
  baseDataDir?: string
): {
  released: boolean;
  workspaceRoot: string;
  before: RuntimeMemorySnapshot;
  after: RuntimeMemorySnapshot;
  freedReadCacheFiles: number;
} {
  const cleanRoot = (workspaceRoot || "").trim();
  const before = getRuntimeMemorySnapshot();
  if (!cleanRoot) {
    return {
      released: false,
      workspaceRoot: "",
      before,
      after: before,
      freedReadCacheFiles: 0,
    };
  }
  const freedReadCacheFiles = invalidateLocalFileReadCacheForWorkspace(cleanRoot);
  try {
    disposeLspForWorkspace(cleanRoot);
  } catch {
    // Non-fatal
  }
  try {
    closeCodeGraphDb(cleanRoot, baseDataDir);
  } catch {
    // Non-fatal
  }
  try {
    closeSemanticSearchDb(cleanRoot, baseDataDir);
  } catch {
    // Non-fatal
  }
  const after = getRuntimeMemorySnapshot();
  return {
    released: true,
    workspaceRoot: cleanRoot,
    before,
    after,
    freedReadCacheFiles,
  };
}
