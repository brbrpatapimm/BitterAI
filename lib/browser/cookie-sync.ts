import "server-only";

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  getBrowserCdpPort,
  getBrowserSpec,
  inferInstalledBrowserForPort,
  ISOLATED_CDP_PORT,
  launchOrRelaunchBrowserForCdp,
  type BrowserId,
} from "./browser-catalog";
import { getCdpStatus, listCdpPageTabs } from "./pool";
import { CdpSession } from "./session";
import { DEFAULT_CDP_PORT } from "./types";

const execFileAsync = promisify(execFile);

export interface SyncedCookieParam {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
  expires?: number;
}

export interface CookieSyncResult {
  ok: boolean;
  browserId: BrowserId;
  browserName: string;
  importedCount: number;
  skippedCount: number;
  v20BlockedCount?: number;
  method?: "cdp-live" | "offline-dpapi" | "cdp-relaunch";
  needsRelaunch?: boolean;
  relaunchReason?: "v20_encrypted" | "file_locked";
  error?: string;
}

interface SqliteStatementLike {
  get(...args: unknown[]): Record<string, unknown> | undefined;
  all(...args: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabaseLike {
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

interface SqliteModuleLike {
  DatabaseSync: new (filePath: string, options?: { readOnly?: boolean }) => SqliteDatabaseLike;
}

function loadNodeSqlite(): SqliteModuleLike | null {
  try {
    const getBuiltin = (
      process as unknown as { getBuiltinModule?: (id: string) => unknown }
    ).getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const mod = getBuiltin("node:sqlite") as SqliteModuleLike | undefined;
      if (mod && typeof mod.DatabaseSync === "function") return mod;
    }
  } catch {
    // Fallback unavailable
  }
  return null;
}

export function getBrowserUserDataDirs(browserId: BrowserId): string[] {
  const localAppData = process.env.LOCALAPPDATA || "";
  const appData = process.env.APPDATA || "";
  if (process.platform === "win32") {
    switch (browserId) {
      case "brave":
        return [path.join(localAppData, "BraveSoftware", "Brave-Browser", "User Data")];
      case "chrome":
        return [path.join(localAppData, "Google", "Chrome", "User Data")];
      case "edge":
        return [path.join(localAppData, "Microsoft", "Edge", "User Data")];
      case "opera":
        return [path.join(appData, "Opera Software", "Opera Stable")];
      case "opera-gx":
        return [path.join(appData, "Opera Software", "Opera GX Stable")];
      case "vivaldi":
        return [path.join(localAppData, "Vivaldi", "User Data")];
      case "arc":
        return [path.join(localAppData, "Arc", "User Data")];
      case "chromium":
        return [path.join(localAppData, "Chromium", "User Data")];
    }
  }
  const home = os.homedir();
  if (process.platform === "darwin") {
    const appSupport = path.join(home, "Library", "Application Support");
    const map: Record<BrowserId, string> = {
      brave: path.join(appSupport, "BraveSoftware", "Brave-Browser"),
      chrome: path.join(appSupport, "Google", "Chrome"),
      edge: path.join(appSupport, "Microsoft Edge"),
      opera: path.join(appSupport, "com.operasoftware.Opera"),
      "opera-gx": path.join(appSupport, "com.operasoftware.OperaGX"),
      vivaldi: path.join(appSupport, "Vivaldi"),
      arc: path.join(appSupport, "Arc", "User Data"),
      chromium: path.join(appSupport, "Chromium"),
    };
    return [map[browserId]];
  }
  const cfg = path.join(home, ".config");
  const linuxMap: Record<BrowserId, string> = {
    brave: path.join(cfg, "BraveSoftware", "Brave-Browser"),
    chrome: path.join(cfg, "google-chrome"),
    edge: path.join(cfg, "microsoft-edge"),
    opera: path.join(cfg, "opera"),
    "opera-gx": path.join(cfg, "opera-gx"),
    vivaldi: path.join(cfg, "vivaldi"),
    arc: path.join(cfg, "arc"),
    chromium: path.join(cfg, "chromium"),
  };
  return [linuxMap[browserId]];
}

async function unprotectWindowsDpapiBase64(b64Input: string): Promise<Buffer | null> {
  if (process.platform !== "win32" || !/^[A-Za-z0-9+/=]+$/.test(b64Input)) return null;
  // Pure .NET ProtectedData DPAPI call (zero WMI); key stays strictly in RAM
  const script = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.Security",
    `$raw=[Convert]::FromBase64String('${b64Input}')`,
    "$plain=[System.Security.Cryptography.ProtectedData]::Unprotect($raw,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)",
    "[Console]::Out.Write([Convert]::ToBase64String($plain))",
  ].join("; ");
  try {
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { encoding: "utf8", timeout: 4_000, windowsHide: true }
    );
    const out = (stdout || "").trim();
    return out ? Buffer.from(out, "base64") : null;
  } catch {
    return null;
  }
}

export function decryptChromiumAesGcmCookie(
  encryptedValue: Buffer,
  masterKey: Buffer,
  dbVersion: number,
  hostKey?: string
): { value: string | null; isV20: boolean } {
  if (encryptedValue.length < 3 + 12 + 16) return { value: null, isV20: false };
  const prefix = encryptedValue.subarray(0, 3).toString("ascii");
  if (prefix === "v20") return { value: null, isV20: true };
  if (prefix !== "v10" && prefix !== "v11") return { value: null, isV20: false };
  try {
    const iv = encryptedValue.subarray(3, 15);
    const tag = encryptedValue.subarray(encryptedValue.length - 16);
    const ciphertext = encryptedValue.subarray(15, encryptedValue.length - 16);
    const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    // Chromium Cookies DB schema >= 24 prepends SHA-256(host_key) (32 bytes) before the cookie value
    let payload = decrypted;
    if (dbVersion >= 24 && decrypted.length >= 32) {
      if (hostKey) {
        const expectedHash = crypto.createHash("sha256").update(hostKey).digest();
        if (decrypted.subarray(0, 32).equals(expectedHash)) {
          payload = decrypted.subarray(32);
        }
      } else {
        payload = decrypted.subarray(32);
      }
    }
    return { value: payload.toString("utf8"), isV20: false };
  } catch {
    return { value: null, isV20: false };
  }
}

export function toCdpCookieParam(c: SyncedCookieParam): Record<string, unknown> {
  const cleanHost = c.domain.replace(/^\.+/, "");
  const isHostPrefix = c.name.startsWith("__Host-");
  const isSecurePrefix = c.name.startsWith("__Secure-");
  const secure = isHostPrefix || isSecurePrefix || Boolean(c.secure) || c.sameSite === "None";
  const safePath = isHostPrefix ? "/" : c.path || "/";
  if (isHostPrefix) {
    return {
      name: c.name,
      value: c.value,
      url: `https://${cleanHost}/`,
      path: "/",
      secure: true,
      httpOnly: Boolean(c.httpOnly),
      ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      ...(c.expires !== undefined ? { expires: c.expires } : {}),
    };
  }
  return {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: safePath,
    secure,
    httpOnly: Boolean(c.httpOnly),
    ...(c.sameSite ? { sameSite: c.sameSite } : {}),
    ...(c.expires !== undefined ? { expires: c.expires } : {}),
  };
}

function mapChromiumSameSite(raw: unknown): "Strict" | "Lax" | "None" | undefined {
  if (raw === 2 || raw === "Strict") return "Strict";
  if (raw === 1 || raw === "Lax") return "Lax";
  if (raw === 0 || raw === "None") return "None";
  return undefined;
}

export function chromiumEpochToUnixSeconds(expiresUtc: unknown): number | undefined {
  if (expiresUtc === null || expiresUtc === undefined) return undefined;
  let us: bigint;
  try {
    if (typeof expiresUtc === "bigint") {
      us = expiresUtc;
    } else if (typeof expiresUtc === "string") {
      const clean = expiresUtc.trim();
      if (!/^\d+$/.test(clean)) return undefined;
      us = BigInt(clean);
    } else if (typeof expiresUtc === "number") {
      if (!Number.isFinite(expiresUtc) || expiresUtc <= 0) return undefined;
      us = BigInt(Math.trunc(expiresUtc));
    } else {
      return undefined;
    }
  } catch {
    return undefined;
  }
  if (us <= BigInt(0)) return undefined;
  // Windows FILETIME / Chromium microseconds since 1601-01-01 -> Unix seconds
  const unixBig = us / BigInt(1_000_000) - BigInt(11_644_473_600);
  if (unixBig <= BigInt(0) || unixBig > BigInt(4_102_444_800)) return undefined;
  return Number(unixBig);
}

async function extractCookiesOfflineWindows(browserId: BrowserId): Promise<{
  cookies: SyncedCookieParam[];
  v20BlockedCount: number;
  locked: boolean;
}> {
  const sqlite = loadNodeSqlite();
  if (!sqlite || process.platform !== "win32") {
    return { cookies: [], v20BlockedCount: 0, locked: false };
  }
  const userDataDir = getBrowserUserDataDirs(browserId).find((d) => d && fs.existsSync(d));
  if (!userDataDir) return { cookies: [], v20BlockedCount: 0, locked: false };

  const localStatePath = path.join(userDataDir, "Local State");
  const cookieCandidates = [
    path.join(userDataDir, "Default", "Network", "Cookies"),
    path.join(userDataDir, "Default", "Cookies"),
    path.join(userDataDir, "Network", "Cookies"),
    path.join(userDataDir, "Cookies"),
  ];
  const cookieDbPath = cookieCandidates.find((p) => fs.existsSync(p));
  if (!cookieDbPath || !fs.existsSync(localStatePath)) {
    return { cookies: [], v20BlockedCount: 0, locked: false };
  }

  let masterKey: Buffer | null = null;
  try {
    const state = JSON.parse(fs.readFileSync(localStatePath, "utf8")) as {
      os_crypt?: { encrypted_key?: string };
    };
    const encKeyB64 = state.os_crypt?.encrypted_key;
    if (encKeyB64) {
      const rawKey = Buffer.from(encKeyB64, "base64");
      if (rawKey.subarray(0, 5).toString("ascii") === "DPAPI") {
        masterKey = await unprotectWindowsDpapiBase64(rawKey.subarray(5).toString("base64"));
      }
    }
  } catch {
    masterKey = null;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-csync-"));
  const tmpDb = path.join(tmpDir, "Cookies");
  let db: SqliteDatabaseLike | null = null;
  try {
    try {
      fs.copyFileSync(cookieDbPath, tmpDb);
      for (const suffix of ["-wal", "-shm"]) {
        if (fs.existsSync(`${cookieDbPath}${suffix}`)) {
          fs.copyFileSync(`${cookieDbPath}${suffix}`, `${tmpDb}${suffix}`);
        }
      }
    } catch {
      return { cookies: [], v20BlockedCount: 0, locked: true };
    }

    db = new sqlite.DatabaseSync(tmpDb);
    let dbVersion = 24;
    try {
      const verRow = db.prepare("SELECT value FROM meta WHERE key = 'version'").get();
      const parsed = Number(verRow?.value);
      if (Number.isFinite(parsed) && parsed > 0) dbVersion = parsed;
    } catch {
      // Default to v24
    }

    const rows = db
      .prepare(
        "SELECT host_key, name, value, encrypted_value, path, CAST(expires_utc AS TEXT) AS expires_utc, is_secure, is_httponly, samesite FROM cookies ORDER BY last_access_utc DESC LIMIT 4000"
      )
      .all();

    const nowSec = Math.floor(Date.now() / 1000);
    const cookies: SyncedCookieParam[] = [];
    let v20BlockedCount = 0;

    for (const row of rows) {
      const domain = String(row.host_key || "").trim();
      const name = String(row.name || "").trim();
      if (!domain || !name) continue;
      const expires = chromiumEpochToUnixSeconds(row.expires_utc);
      if (expires !== undefined && expires < nowSec) continue;

      let value = typeof row.value === "string" && row.value.length > 0 ? row.value : "";
      if (!value && row.encrypted_value) {
        const buf = Buffer.isBuffer(row.encrypted_value)
          ? row.encrypted_value
          : Buffer.from(row.encrypted_value as Uint8Array);
        if (buf.length >= 3 && buf.subarray(0, 3).toString("ascii") === "v20") {
          v20BlockedCount += 1;
          continue;
        }
        if (masterKey) {
          const dec = decryptChromiumAesGcmCookie(buf, masterKey, dbVersion, domain);
          if (dec.isV20) {
            v20BlockedCount += 1;
            continue;
          }
          if (dec.value !== null) value = dec.value;
        }
      }
      if (!value) continue;

      const sameSite = mapChromiumSameSite(row.samesite);
      const secure = Boolean(row.is_secure) || sameSite === "None";
      cookies.push({
        name,
        value,
        domain,
        path: String(row.path || "/") || "/",
        secure,
        httpOnly: Boolean(row.is_httponly),
        ...(sameSite ? { sameSite } : {}),
        ...(expires !== undefined ? { expires } : {}),
      });
    }
    return { cookies, v20BlockedCount, locked: false };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore
    }
  }
}

async function extractCookiesFromCdpPort(port: number): Promise<SyncedCookieParam[] | null> {
  const tabs = await listCdpPageTabs(port, true);
  const wsUrl = tabs.find((t) => t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
  if (!wsUrl) return null;
  const session = await CdpSession.acquire(wsUrl, 4_000);
  const res = (await session.send("Network.getAllCookies", {}, 8_000)) as {
    cookies?: Array<Record<string, unknown>>;
  };
  const raw = Array.isArray(res.cookies) ? res.cookies : [];
  const nowSec = Math.floor(Date.now() / 1000);
  const out: SyncedCookieParam[] = [];
  for (const c of raw) {
    const name = String(c.name || "").trim();
    const domain = String(c.domain || "").trim();
    if (!name || !domain) continue;
    const exp = typeof c.expires === "number" && c.expires > 0 ? c.expires : undefined;
    if (exp !== undefined && exp < nowSec) continue;
    const sameSite = mapChromiumSameSite(c.sameSite);
    out.push({
      name,
      value: String(c.value ?? ""),
      domain,
      path: String(c.path || "/") || "/",
      secure: Boolean(c.secure) || sameSite === "None",
      httpOnly: Boolean(c.httpOnly),
      ...(sameSite ? { sameSite } : {}),
      ...(exp !== undefined ? { expires: exp } : {}),
    });
  }
  return out;
}

async function injectCookiesIntoBuiltInBrowser(
  cookies: SyncedCookieParam[],
  targetPort = ISOLATED_CDP_PORT
): Promise<{ importedCount: number; skippedCount: number }> {
  let tabs = await listCdpPageTabs(targetPort, true);
  if (tabs.length === 0) {
    // Re-probe dual-stack IPv4/IPv6 base in case WebView2 just finished binding
    await getCdpStatus(targetPort, true);
    tabs = await listCdpPageTabs(targetPort, true);
  }
  const wsUrl = tabs.find((t) => t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
  if (!wsUrl) {
    throw new Error("Built-in Virtual Browser is not running.");
  }
  const session = await CdpSession.acquire(wsUrl, 4_000);
  let importedCount = 0;
  let skippedCount = 0;

  const CHUNK_SIZE = 150;
  const cdpParams = cookies
    .filter((c) => Boolean(c.name?.trim()) && Boolean(c.domain?.trim()) && !/[\r\n\0]/.test(c.name))
    .map(toCdpCookieParam);
  for (let i = 0; i < cdpParams.length; i += CHUNK_SIZE) {
    const batch = cdpParams.slice(i, i + CHUNK_SIZE);
    try {
      await session.send("Network.setCookies", { cookies: batch }, 6_000);
      importedCount += batch.length;
    } catch {
      try {
        await session.send("Storage.setCookies", { cookies: batch }, 6_000);
        importedCount += batch.length;
      } catch {
        // Fallback per-cookie when a batch contains a single rejected cookie
        for (const cookie of batch) {
          try {
            const res = await session.send("Network.setCookie", cookie, 2_000);
            if (res.success !== false) importedCount += 1;
            else skippedCount += 1;
          } catch {
            skippedCount += 1;
          }
        }
      }
    }
  }
  return { importedCount, skippedCount };
}

export async function clearBuiltInBrowserCookies(
  targetPort = ISOLATED_CDP_PORT
): Promise<{ ok: boolean; error?: string }> {
  try {
    const tabs = await listCdpPageTabs(targetPort, true);
    const wsUrl = tabs.find((t) => t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
    if (!wsUrl) return { ok: false, error: "Virtual Browser is not running." };
    const session = await CdpSession.acquire(wsUrl, 3_000);
    await session.send("Network.clearBrowserCookies", {}, 5_000);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to clear cookies." };
  }
}

export async function syncCookiesFromLocalBrowser(
  browserId: BrowserId,
  options?: { allowRelaunch?: boolean; targetPort?: number }
): Promise<CookieSyncResult> {
  const spec = getBrowserSpec(browserId);
  const sourcePort = getBrowserCdpPort(browserId);
  const targetPort = options?.targetPort ?? ISOLATED_CDP_PORT;

  // 1. Zero-restart fast path: if the browser already exposes CDP on its port, read live cookies directly
  const liveStatus = await getCdpStatus(sourcePort, true);
  let portMatchesBrowser = liveStatus.connected;
  if (portMatchesBrowser && sourcePort === DEFAULT_CDP_PORT) {
    const owner = await inferInstalledBrowserForPort(DEFAULT_CDP_PORT, liveStatus.browser);
    portMatchesBrowser = owner === browserId;
  }
  const tryInjectIntoBuiltIn = async (
    cookies: SyncedCookieParam[],
    method: "cdp-live" | "offline-dpapi" | "cdp-relaunch"
  ): Promise<CookieSyncResult> => {
    try {
      const { importedCount, skippedCount } = await injectCookiesIntoBuiltInBrowser(
        cookies,
        targetPort
      );
      return {
        ok: true,
        browserId,
        browserName: spec.name,
        importedCount,
        skippedCount,
        method,
      };
    } catch (err) {
      return {
        ok: false,
        browserId,
        browserName: spec.name,
        importedCount: 0,
        skippedCount: 0,
        error:
          err instanceof Error
            ? err.message
            : "Failed to inject cookies into Built-in Virtual Browser.",
      };
    }
  };

  if (portMatchesBrowser) {
    let liveCookies: SyncedCookieParam[] | null = null;
    try {
      liveCookies = await extractCookiesFromCdpPort(sourcePort);
    } catch {
      liveCookies = null;
    }
    if (liveCookies && liveCookies.length > 0) {
      return tryInjectIntoBuiltIn(liveCookies, "cdp-live");
    }
  }

  // 2. Zero-restart offline DPAPI decryption for v10/v11 cookies
  if (!options?.allowRelaunch) {
    const offline = await extractCookiesOfflineWindows(browserId);
    if (offline.cookies.length > 0 && offline.v20BlockedCount === 0) {
      return tryInjectIntoBuiltIn(offline.cookies, "offline-dpapi");
    }
    if (offline.v20BlockedCount > 0 || offline.locked) {
      return {
        ok: false,
        browserId,
        browserName: spec.name,
        importedCount: 0,
        skippedCount: 0,
        v20BlockedCount: offline.v20BlockedCount,
        needsRelaunch: true,
        relaunchReason: offline.locked ? "file_locked" : "v20_encrypted",
        error: offline.locked
          ? `${spec.name} holds an exclusive lock on its cookies database. Relaunch ${spec.name} briefly to sync cookies, or sign in directly inside Virtual Browser.`
          : `${spec.name} protects cookies with Windows App-Bound Encryption (v20). Relaunch ${spec.name} briefly to sync cookies, or sign in directly inside Virtual Browser.`,
      };
    }
    return {
      ok: false,
      browserId,
      browserName: spec.name,
      importedCount: 0,
      skippedCount: 0,
      error: `No readable cookies found in ${spec.name}.`,
    };
  }

  // 3. User-approved brief relaunch (with --restore-last-session) to extract live cookies via CDP
  const launched = await launchOrRelaunchBrowserForCdp(browserId, sourcePort);
  if (!launched.ok || !launched.connected) {
    return {
      ok: false,
      browserId,
      browserName: spec.name,
      importedCount: 0,
      skippedCount: 0,
      error: launched.error || `Failed to relaunch ${spec.name} for cookie sync.`,
    };
  }

  const cdpCookies = await extractCookiesFromCdpPort(sourcePort);
  if (!cdpCookies || cdpCookies.length === 0) {
    return {
      ok: false,
      browserId,
      browserName: spec.name,
      importedCount: 0,
      skippedCount: 0,
      error: `Connected to ${spec.name}, but no cookies were returned.`,
    };
  }

  return tryInjectIntoBuiltIn(cdpCookies, "cdp-relaunch");
}
