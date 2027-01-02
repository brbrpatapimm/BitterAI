import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";

export type CrawlUrlStatus = "pending" | "active" | "done" | "failed" | "skipped";

export interface PersistedCrawlUrlRow {
  url: string;
  depth: number;
  priority: number;
  status: CrawlUrlStatus;
  title?: string;
  contentHash?: string;
  excerpt?: string;
  reason?: string;
  updatedAt: number;
}

export interface PersistedCrawlJob {
  jobId: string;
  seedUrl: string;
  host: string;
  pathPrefix: string;
  query: string;
  maxDepth: number;
  maxPages: number;
  status: "running" | "completed" | "paused";
  stopReason?: string;
  createdAt: number;
  updatedAt: number;
}

type SqliteDb = {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): Record<string, unknown> | undefined;
    all(...args: unknown[]): Array<Record<string, unknown>>;
  };
  close(): void;
};

const gCrawl = globalThis as unknown as {
  __bitterCrawlDb?: SqliteDb | null;
  __bitterCrawlDbPath?: string;
  __bitterCrawlExitHooked?: boolean;
};

function getCrawlDbPath(baseDataDir?: string): string {
  const root = baseDataDir ?? getBitterDataDir();
  const dir = path.join(root, "cache");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "crawl-jobs.db");
}

function loadNodeSqlite(): { DatabaseSync: new (p: string) => SqliteDb } | null {
  const modId = "node:" + "sqlite";
  try {
    const proc = process as NodeJS.Process & { getBuiltinModule?: (id: string) => unknown };
    if (typeof proc.getBuiltinModule === "function") {
      const builtin = proc.getBuiltinModule(modId) as { DatabaseSync?: new (p: string) => SqliteDb } | undefined;
      if (builtin?.DatabaseSync) return { DatabaseSync: builtin.DatabaseSync };
    }
  } catch {
    // SQLite unavailable in this runtime
  }
  return null;
}

function openCrawlDb(baseDataDir?: string): SqliteDb | null {
  try {
    const targetPath = getCrawlDbPath(baseDataDir);
    if (gCrawl.__bitterCrawlDb && gCrawl.__bitterCrawlDbPath === targetPath) {
      return gCrawl.__bitterCrawlDb;
    }
    if (gCrawl.__bitterCrawlDb && gCrawl.__bitterCrawlDbPath !== targetPath) {
      try {
        gCrawl.__bitterCrawlDb.close();
      } catch {
        // ignore
      }
      gCrawl.__bitterCrawlDb = null;
      gCrawl.__bitterCrawlDbPath = "";
    }
    const sqlite = loadNodeSqlite();
    if (!sqlite) return null;
    const db = new sqlite.DatabaseSync(targetPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS crawl_jobs (
        job_id TEXT PRIMARY KEY,
        seed_url TEXT NOT NULL,
        host TEXT NOT NULL,
        path_prefix TEXT NOT NULL DEFAULT '',
        query TEXT NOT NULL DEFAULT '',
        max_depth INTEGER NOT NULL DEFAULT 2,
        max_pages INTEGER NOT NULL DEFAULT 25,
        status TEXT NOT NULL DEFAULT 'running',
        stop_reason TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS crawl_urls (
        job_id TEXT NOT NULL,
        url TEXT NOT NULL,
        depth INTEGER NOT NULL DEFAULT 0,
        priority REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        title TEXT,
        content_hash TEXT,
        excerpt TEXT,
        reason TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (job_id, url)
      );
      CREATE INDEX IF NOT EXISTS idx_crawl_urls_job_status ON crawl_urls (job_id, status, priority DESC);
    `);
    gCrawl.__bitterCrawlDb = db;
    gCrawl.__bitterCrawlDbPath = targetPath;
    if (!gCrawl.__bitterCrawlExitHooked) {
      gCrawl.__bitterCrawlExitHooked = true;
      process.once("exit", () => closeCrawlStoreForTest());
    }
    return db;
  } catch {
    return null;
  }
}

export function upsertCrawlJob(job: PersistedCrawlJob, baseDataDir?: string): void {
  const db = openCrawlDb(baseDataDir);
  if (!db) return;
  try {
    db.prepare(
      `INSERT INTO crawl_jobs (job_id, seed_url, host, path_prefix, query, max_depth, max_pages, status, stop_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id) DO UPDATE SET
         status = excluded.status,
         stop_reason = excluded.stop_reason,
         updated_at = excluded.updated_at`
    ).run(
      job.jobId,
      job.seedUrl,
      job.host,
      job.pathPrefix,
      job.query,
      job.maxDepth,
      job.maxPages,
      job.status,
      job.stopReason ?? null,
      job.createdAt,
      job.updatedAt
    );
  } catch {
    // Non-fatal persistence error
  }
}

export function loadCrawlJob(
  jobId: string,
  baseDataDir?: string
): { job: PersistedCrawlJob; urls: PersistedCrawlUrlRow[] } | null {
  const db = openCrawlDb(baseDataDir);
  if (!db) return null;
  try {
    const row = db.prepare("SELECT * FROM crawl_jobs WHERE job_id = ?").get(jobId);
    if (!row) return null;
    const urlRows = db
      .prepare("SELECT * FROM crawl_urls WHERE job_id = ? ORDER BY priority DESC")
      .all(jobId);
    return {
      job: {
        jobId: String(row.job_id),
        seedUrl: String(row.seed_url),
        host: String(row.host),
        pathPrefix: String(row.path_prefix || ""),
        query: String(row.query || ""),
        maxDepth:
          row.max_depth !== null && row.max_depth !== undefined && Number.isFinite(Number(row.max_depth))
            ? Number(row.max_depth)
            : 2,
        maxPages: Number(row.max_pages) || 25,
        status: (row.status as PersistedCrawlJob["status"]) || "paused",
        stopReason: typeof row.stop_reason === "string" ? row.stop_reason : undefined,
        createdAt: Number(row.created_at) || Date.now(),
        updatedAt: Number(row.updated_at) || Date.now(),
      },
      urls: urlRows.map((u) => ({
        url: String(u.url),
        depth: Number(u.depth) || 0,
        priority: Number(u.priority) || 0,
        status: (u.status as CrawlUrlStatus) || "pending",
        title: typeof u.title === "string" ? u.title : undefined,
        contentHash: typeof u.content_hash === "string" ? u.content_hash : undefined,
        excerpt: typeof u.excerpt === "string" ? u.excerpt : undefined,
        reason: typeof u.reason === "string" ? u.reason : undefined,
        updatedAt: Number(u.updated_at) || Date.now(),
      })),
    };
  } catch {
    return null;
  }
}

export function upsertCrawlUrl(
  jobId: string,
  row: PersistedCrawlUrlRow,
  baseDataDir?: string
): void {
  const db = openCrawlDb(baseDataDir);
  if (!db) return;
  try {
    db.prepare(
      `INSERT INTO crawl_urls (job_id, url, depth, priority, status, title, content_hash, excerpt, reason, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id, url) DO UPDATE SET
         status = excluded.status,
         title = COALESCE(excluded.title, crawl_urls.title),
         content_hash = COALESCE(excluded.content_hash, crawl_urls.content_hash),
         excerpt = COALESCE(excluded.excerpt, crawl_urls.excerpt),
         reason = excluded.reason,
         updated_at = excluded.updated_at`
    ).run(
      jobId,
      row.url,
      row.depth,
      row.priority,
      row.status,
      row.title ?? null,
      row.contentHash ?? null,
      row.excerpt ?? null,
      row.reason ?? null,
      row.updatedAt
    );
  } catch {
    // Non-fatal persistence error
  }
}

export function loadPreviousContentHashesForHost(
  host: string,
  pathPrefix: string,
  baseDataDir?: string,
  excludeJobId?: string
): Map<string, string> {
  const out = new Map<string, string>();
  const db = openCrawlDb(baseDataDir);
  if (!db) return out;
  try {
    const sql = excludeJobId
      ? `SELECT u.url, u.content_hash
         FROM crawl_urls u
         INNER JOIN crawl_jobs j ON j.job_id = u.job_id
         WHERE j.host = ? AND j.path_prefix = ? AND u.job_id != ? AND u.status = 'done' AND u.content_hash IS NOT NULL
         ORDER BY u.updated_at ASC, u.rowid ASC`
      : `SELECT u.url, u.content_hash
         FROM crawl_urls u
         INNER JOIN crawl_jobs j ON j.job_id = u.job_id
         WHERE j.host = ? AND j.path_prefix = ? AND u.status = 'done' AND u.content_hash IS NOT NULL
         ORDER BY u.updated_at ASC, u.rowid ASC`;
    const rows = excludeJobId
      ? db.prepare(sql).all(host, pathPrefix, excludeJobId)
      : db.prepare(sql).all(host, pathPrefix);
    for (const r of rows) {
      if (typeof r.url === "string" && typeof r.content_hash === "string") {
        out.set(r.url, r.content_hash);
      }
    }
  } catch {
    // Non-fatal delta lookup failure
  }
  return out;
}

export function closeCrawlStoreForTest(): void {
  if (gCrawl.__bitterCrawlDb) {
    try {
      gCrawl.__bitterCrawlDb.close();
    } catch {
      // ignore
    }
    gCrawl.__bitterCrawlDb = null;
    gCrawl.__bitterCrawlDbPath = "";
  }
}
