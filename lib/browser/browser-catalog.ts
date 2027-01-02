import "server-only";

import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  BROWSER_SPECS,
  getBrowserCdpPort,
  getBrowserSkin,
  getBrowserSpec,
  ISOLATED_BROWSER_SKIN,
  isSupportedBrowserId,
  SUPPORTED_BROWSER_IDS,
  type BrowserId,
  type BrowserSkin,
} from "./browser-skins";
import { fetchCdpHttp, getCdpStatus, invalidateCdpTabsCache, sleep } from "./pool";
import { DEFAULT_CDP_PORT } from "./types";

const execFileAsync = promisify(execFile);

export const ISOLATED_CDP_PORT = 9229;

export {
  getBrowserCdpPort,
  getBrowserSkin,
  getBrowserSpec,
  ISOLATED_BROWSER_SKIN,
  isSupportedBrowserId,
  SUPPORTED_BROWSER_IDS,
  type BrowserId,
  type BrowserSkin,
};

export interface InstalledBrowserInfo {
  id: BrowserId;
  name: string;
  exePath: string;
  processName: string;
  cdpPort: number;
  running: boolean;
  status: "online" | "installed";
}

export function findBrowserExecutableById(id: BrowserId): string | null {
  const spec = getBrowserSpec(id);
  for (const candidate of spec.candidates()) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function parseTasklistCsvProcessNames(csvOutput: string): Set<string> {
  const names = new Set<string>();
  for (const rawLine of csvOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^"([^"]+)"/.exec(line);
    if (match?.[1]) names.add(match[1].toLowerCase());
  }
  return names;
}

async function listRunningProcessImageNames(): Promise<Set<string>> {
  try {
    if (process.platform === "win32") {
      const { stdout } = await execFileAsync("tasklist", ["/FO", "CSV", "/NH"], {
        encoding: "utf8",
        timeout: 2_500,
        windowsHide: true,
      });
      return parseTasklistCsvProcessNames(stdout || "");
    }
    const { stdout } = await execFileAsync("ps", ["-A", "-o", "comm="], {
      encoding: "utf8",
      timeout: 2_500,
    });
    const set = new Set<string>();
    for (const line of (stdout || "").split(/\r?\n/)) {
      const name = path.basename(line.trim()).toLowerCase();
      if (name) set.add(name);
    }
    return set;
  } catch {
    return new Set();
  }
}

async function listWindowsProcessPathsByName(processName: string): Promise<Set<string> | null> {
  if (process.platform !== "win32") return null;
  const safeProc = processName.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeProc) return null;
  try {
    const script = `$ErrorActionPreference='SilentlyContinue'; Get-Process -Name '${safeProc}' | Where-Object { $_.Path } | ForEach-Object { $_.Path }`;
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { encoding: "utf8", timeout: 2_500, windowsHide: true }
    );
    const paths = new Set<string>();
    for (const line of (stdout || "").split(/\r?\n/)) {
      const clean = line.trim().toLowerCase();
      if (clean) paths.add(path.normalize(clean));
    }
    return paths;
  } catch {
    return null;
  }
}

const DETECT_CACHE_TTL_MS = 3_000;
let detectedBrowsersCache: { ts: number; items: InstalledBrowserInfo[] } | null = null;

export function resetDetectedBrowsersCache(): void {
  detectedBrowsersCache = null;
}

export async function detectInstalledBrowsers(forceRefresh = false): Promise<InstalledBrowserInfo[]> {
  if (!forceRefresh && detectedBrowsersCache && Date.now() - detectedBrowsersCache.ts < DETECT_CACHE_TTL_MS) {
    return detectedBrowsersCache.items;
  }
  const runningImages = await listRunningProcessImageNames();
  const candidates = BROWSER_SPECS.flatMap((spec) => {
    const exePath = findBrowserExecutableById(spec.id);
    return exePath ? [{ spec, exePath }] : [];
  });

  // Disambiguate shared Windows image names (e.g., opera vs opera-gx, chrome vs chromium) via exact Path
  const imageCounts = new Map<string, number>();
  for (const c of candidates) {
    const base = path.basename(c.exePath).toLowerCase();
    imageCounts.set(base, (imageCounts.get(base) ?? 0) + 1);
  }
  const pathsByProc = new Map<string, Set<string> | null>();
  for (const c of candidates) {
    const base = path.basename(c.exePath).toLowerCase();
    if ((imageCounts.get(base) ?? 0) > 1 && runningImages.has(base) && !pathsByProc.has(c.spec.processName)) {
      pathsByProc.set(c.spec.processName, await listWindowsProcessPathsByName(c.spec.processName));
    }
  }

  const detected: InstalledBrowserInfo[] = candidates.map(({ spec, exePath }) => {
    const exeBase = path.basename(exePath).toLowerCase();
    const imageRunning =
      runningImages.has(exeBase) || spec.imageNames.some((img) => runningImages.has(img.toLowerCase()));
    const exactPaths = pathsByProc.get(spec.processName);
    const isRunning = exactPaths
      ? exactPaths.has(path.normalize(exePath).toLowerCase())
      : imageRunning;
    return {
      id: spec.id,
      name: spec.name,
      exePath,
      processName: spec.processName,
      cdpPort: spec.cdpPort,
      running: isRunning,
      status: isRunning ? "online" : "installed",
    };
  });

  const sorted = detected.sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1;
    return SUPPORTED_BROWSER_IDS.indexOf(a.id) - SUPPORTED_BROWSER_IDS.indexOf(b.id);
  });
  detectedBrowsersCache = { ts: Date.now(), items: sorted };
  return sorted;
}

export function inferBrowserIdFromBanner(banner?: string | null): BrowserId {
  const raw = (banner || "").toLowerCase();
  if (raw.includes("edg/") || raw.includes("edge")) return "edge";
  if (raw.includes("opr/") || raw.includes("opera")) return "opera";
  if (raw.includes("vivaldi")) return "vivaldi";
  if (raw.includes("brave")) return "brave";
  if (raw.includes("chrome")) return "chrome";
  return "chromium";
}

async function resolveWindowsListeningProcessPath(port: number): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const safePort = validatePort(port);
  try {
    const script = `$ErrorActionPreference='SilentlyContinue'; $c = Get-NetTCPConnection -LocalPort ${safePort} -State Listen | Select-Object -First 1; if ($c) { (Get-Process -Id $c.OwningProcess).Path }`;
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { encoding: "utf8", timeout: 2_000, windowsHide: true }
    );
    const clean = (stdout || "").trim().toLowerCase();
    return clean ? path.normalize(clean) : null;
  } catch {
    return null;
  }
}

export async function inferInstalledBrowserForPort(
  port: number,
  banner?: string | null
): Promise<BrowserId> {
  const fromBanner = inferBrowserIdFromBanner(banner);
  if (fromBanner === "edge" || fromBanner === "opera" || fromBanner === "vivaldi" || fromBanner === "brave") {
    return fromBanner;
  }

  const byPort = BROWSER_SPECS.find((s) => s.cdpPort === port);
  if (byPort && port !== DEFAULT_CDP_PORT) {
    return byPort.id;
  }

  // On port 9222, Brave reports "Chrome/..." for privacy; disambiguate via running installed browsers & listening owner path
  const installed = await detectInstalledBrowsers(false);
  const runningBrowsers = installed.filter((b) => b.running);
  if (runningBrowsers.length === 1) {
    return runningBrowsers[0]!.id;
  }
  const ownerPath = await resolveWindowsListeningProcessPath(port);
  if (ownerPath) {
    const matched = installed.find((b) => path.normalize(b.exePath).toLowerCase() === ownerPath);
    if (matched) return matched.id;
  }
  if (runningBrowsers.some((b) => b.id === "brave") && !runningBrowsers.some((b) => b.id === "chrome")) {
    return "brave";
  }
  return fromBanner;
}

function validatePort(port: number): number {
  const n = Math.trunc(port);
  return Number.isFinite(n) && n >= 1024 && n <= 65535 ? n : DEFAULT_CDP_PORT;
}

async function restartRunningWindowsBrowser(
  exePath: string,
  processName: string,
  port: number
): Promise<string | null> {
  const safeExe = exePath.replace(/'/g, "''");
  const safeProc = processName.replace(/[^a-zA-Z0-9_-]/g, "");
  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$procs = @(Get-Process -Name '${safeProc}' -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq '${safeExe}' })
if ($procs.Count -gt 0) {
  foreach ($p in $procs) {
    if ($p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow() }
  }
  for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Milliseconds 150
    if (-not (Get-Process -Name '${safeProc}' -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq '${safeExe}' })) { break }
  }
  Get-Process -Name '${safeProc}' -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq '${safeExe}' } | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 250
}
Start-Process -FilePath '${safeExe}' -ArgumentList '--remote-debugging-port=${port}', '--restore-last-session'
`;
  try {
    const encoded = Buffer.from(psScript, "utf16le").toString("base64");
    await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
      { timeout: 14_000, windowsHide: true }
    );
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "Failed to restart browser.";
  }
}

export async function launchOrRelaunchBrowserForCdp(
  browserId: BrowserId,
  port = getBrowserCdpPort(browserId)
): Promise<{
  ok: boolean;
  connected: boolean;
  browserId: BrowserId;
  browserName: string;
  port: number;
  tabCount: number;
  tabs: Array<{ id: string; title: string; url: string }>;
  detail?: string;
  error?: string;
}> {
  const safePort = validatePort(port);
  const spec = getBrowserSpec(browserId);
  const exePath = findBrowserExecutableById(browserId);
  const fail = (error: string) => ({
    ok: false,
    connected: false,
    browserId,
    browserName: spec.name,
    port: safePort,
    tabCount: 0,
    tabs: [] as Array<{ id: string; title: string; url: string }>,
    error,
  });

  if (!exePath) return fail(`${spec.name} is not installed on this device.`);

  const detected = await detectInstalledBrowsers();
  const isRunning = detected.find((b) => b.id === browserId)?.running ?? false;

  if (!isRunning) {
    try {
      const child = spawn(exePath, [`--remote-debugging-port=${safePort}`, "--restore-last-session"], {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
      child.unref();
    } catch (err) {
      return fail(err instanceof Error ? err.message : `Failed to launch ${spec.name}.`);
    }
  } else if (process.platform === "win32") {
    const err = await restartRunningWindowsBrowser(exePath, spec.processName, safePort);
    if (err) return fail(err);
  } else {
    return fail(`Close ${spec.name} first or start it with --remote-debugging-port=${safePort}.`);
  }

  invalidateCdpTabsCache(safePort);
  for (let i = 0; i < 18; i++) {
    await sleep(450);
    const st = await getCdpStatus(safePort, true);
    if (st.connected) {
      return {
        ok: true,
        connected: true,
        browserId,
        browserName: spec.name,
        port: safePort,
        tabCount: st.tabCount,
        tabs: st.tabs,
        detail: `${spec.name} synced on port ${safePort} (${st.tabCount} tabs).`,
      };
    }
  }

  return fail(
    `${spec.name} did not expose remote debugging on port ${safePort}. Some recent Chrome builds restrict debugging on the default profile — try "Open isolated browser" instead.`
  );
}

export const DEFAULT_VIRTUAL_BROWSER_HOME_URL = "https://www.google.com";

export async function launchIsolatedVirtualBrowserProcess(
  port = ISOLATED_CDP_PORT,
  preferredBrowserId?: BrowserId
): Promise<
  | { ok: true; child: ChildProcess; port: number; exePath: string; profileDir: string; engineBrowserId: BrowserId }
  | { ok: false; error: string }
> {
  const safePort = validatePort(port);
  const candidateOrder: BrowserId[] = preferredBrowserId
    ? [preferredBrowserId, ...SUPPORTED_BROWSER_IDS.filter((id) => id !== preferredBrowserId)]
    : ["brave", "edge", "chrome", "vivaldi", "chromium", "opera", "opera-gx", "arc"];

  let exePath: string | null = null;
  let engineBrowserId: BrowserId = "chromium";
  for (const id of candidateOrder) {
    const found = findBrowserExecutableById(id);
    if (found) {
      exePath = found;
      engineBrowserId = id;
      break;
    }
  }
  if (!exePath) {
    return { ok: false, error: "No Chromium-based browser found on this device to launch an isolated session." };
  }

  const profileDir = path.join(getBitterDataDir(), "virtual-browser-profile");
  fs.mkdirSync(profileDir, { recursive: true });
  const hasExistingProfile = fs.existsSync(path.join(profileDir, "Default", "Preferences"));

  const args = [
    "--headless=new",
    "--disable-gpu",
    "--window-size=1280,820",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    `--remote-debugging-port=${safePort}`,
    `--user-data-dir=${profileDir}`,
    ...(hasExistingProfile ? [] : [DEFAULT_VIRTUAL_BROWSER_HOME_URL]),
  ];

  const child = spawn(exePath, args, { stdio: "ignore", windowsHide: true });

  invalidateCdpTabsCache(safePort);
  for (let i = 0; i < 24; i++) {
    if (child.exitCode !== null) break;
    await sleep(250);
    const st = await getCdpStatus(safePort, true);
    if (st.connected) {
      // Prune redundant duplicate about:blank tabs if real tabs already restored
      const nonBlank = st.tabs.filter((t) => t.url && t.url !== "about:blank" && t.url !== "chrome://newtab/");
      const blanks = st.tabs.filter((t) => !t.url || t.url === "about:blank" || t.url === "chrome://newtab/");
      const extraBlanks = nonBlank.length > 0 ? blanks : blanks.slice(1);
      for (const extra of extraBlanks) {
        await fetchCdpHttp(safePort, `/json/close/${encodeURIComponent(extra.id)}`, {
          timeoutMs: 1_200,
        }).catch(() => {});
      }
      if (extraBlanks.length > 0) invalidateCdpTabsCache(safePort);
      return { ok: true, child, port: safePort, exePath, profileDir, engineBrowserId };
    }
  }

  try {
    child.kill("SIGKILL");
  } catch {
    // Ignore
  }
  return { ok: false, error: "Isolated browser failed to start its local CDP session in time." };
}
