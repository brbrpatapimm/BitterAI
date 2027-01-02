import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  chromiumEpochToUnixSeconds,
  decryptChromiumAesGcmCookie,
  toCdpCookieParam,
} from "@/lib/browser/cookie-sync";
import { extractCleanLiveUpdateText } from "@/lib/stream-guard/sanitizer";
import { detectSensitiveBrowserPage } from "@/lib/browser/built-in-browser-actions";
import {
  getBrowserCdpPort,
  getBrowserSkin,
  inferBrowserIdFromBanner,
  ISOLATED_CDP_PORT,
  isSupportedBrowserId,
  parseTasklistCsvProcessNames,
  SUPPORTED_BROWSER_IDS,
} from "@/lib/browser/browser-catalog";
import {
  bumpFrameGeneration,
  getActiveBrowserCdpPort,
  getEffectiveAiActivity,
  getLiveMirrorInternalState,
  isManualControlPaused,
  reportAiBrowserActivity,
  resetLiveMirrorStateForTests,
  setMirrorControlMode,
  stopAiBrowserControl,
} from "@/lib/browser/live-mirror-state";
import {
  disconnectVirtualBrowser,
  normalizeVirtualBrowserUrl,
} from "@/lib/browser/live-mirror";
import { normalizeHttpUrl } from "@/lib/browser/pool";
import { isBlockedPrivateHost } from "@/lib/web/net";
import {
  detectBloodBrowser,
  resetBloodBrowserDetectionCache,
  scrapeWithBloodBrowser,
} from "@/lib/web/blood-scraper";
import {
  hasGoalCancellationSentinel,
  hasGoalCompletionSentinel,
  stripGoalSentinels,
} from "@/lib/chat/goal-parser";
import { evaluateGoalRoundOutcome } from "@/lib/chat/goal-evaluator";
import type { PersistedGoalState } from "@/lib/chat/goal-types";
import { parseControlAppParams } from "@/lib/chat/tools/control-app-params";
import { sanitizeToolFilePath } from "@/lib/chat/tools/arguments";
import { parseAndValidateScrapeUrl, scrapeWebUrl } from "@/lib/web/scrape";
import { buildHighIqLocalSystemPrompt } from "@/lib/harness-iq";
import { buildBitterSelfHelpBlock } from "@/lib/complexity-router";

describe("Virtual Browser catalog & live mirror state", () => {
  beforeEach(() => {
    resetLiveMirrorStateForTests();
  });

  it("parses Windows tasklist CSV output accurately", () => {
    const csv = [
      '"System Idle Process","0","Services","0","8 K"',
      '"brave.exe","10412","Console","1","284,120 K"',
      '"msedge.exe","8812","Console","1","142,000 K"',
      "",
    ].join("\r\n");
    const parsed = parseTasklistCsvProcessNames(csv);
    expect(parsed.has("brave.exe")).toBe(true);
    expect(parsed.has("msedge.exe")).toBe(true);
    expect(parsed.has("chrome.exe")).toBe(false);
  });

  it("assigns unique deterministic CDP ports per browser plus isolated mode", () => {
    const ports = new Set<number>([ISOLATED_CDP_PORT]);
    for (const id of SUPPORTED_BROWSER_IDS) {
      const p = getBrowserCdpPort(id);
      expect(p).toBeGreaterThanOrEqual(9222);
      expect(ports.has(p)).toBe(false);
      ports.add(p);
    }
    expect(getBrowserCdpPort("brave")).toBe(9222);
    expect(getBrowserCdpPort("chrome")).toBe(9223);
    expect(getBrowserCdpPort("edge")).toBe(9224);
  });

  it("strictly validates supported browser IDs and rejects unsafe strings", () => {
    for (const id of SUPPORTED_BROWSER_IDS) {
      expect(isSupportedBrowserId(id)).toBe(true);
    }
    expect(isSupportedBrowserId("brave; calc.exe")).toBe(false);
    expect(isSupportedBrowserId("firefox")).toBe(false);
    expect(isSupportedBrowserId("")).toBe(false);
    expect(isSupportedBrowserId(null)).toBe(false);
  });

  it("returns authentic browser chrome skins and unbiased banner inference", () => {
    expect(getBrowserSkin("brave").tabStripBg).toBe("#1b1d24");
    expect(getBrowserSkin("chrome").tabStripBg).toBe("#202124");
    expect(getBrowserSkin("edge").tabStripBg).toBe("#1f1f1f");
    expect(getBrowserSkin("isolated").name).toBe("Bitter Browser");

    expect(inferBrowserIdFromBanner("Edg/133.0.0.0")).toBe("edge");
    expect(inferBrowserIdFromBanner("OPR/116.0.0.0")).toBe("opera");
    expect(inferBrowserIdFromBanner("Vivaldi/7.1")).toBe("vivaldi");
    expect(inferBrowserIdFromBanner("Brave/1.75")).toBe("brave");
    expect(inferBrowserIdFromBanner("Chrome/134.0.0.0")).toBe("chrome");
  });

  it("tracks active CDP port, AI cursor clamping, manual pause no-op, frame generation, and clean disconnect", () => {
    expect(getActiveBrowserCdpPort()).toBe(9222);
    expect(isManualControlPaused()).toBe(false);

    const st = getLiveMirrorInternalState();
    st.mode = "isolated";
    st.port = 9229;
    expect(getActiveBrowserCdpPort()).toBe(9229);

    reportAiBrowserActivity({
      status: "Clicking",
      x: 5000,
      y: -50,
      viewportWidth: 1280,
      viewportHeight: 800,
      targetLabel: "Submit",
    });
    const act = getEffectiveAiActivity();
    expect(act.active).toBe(true);
    expect(act.status).toBe("Clicking");
    expect(act.x).toBe(1280);
    expect(act.y).toBe(0);

    setMirrorControlMode("manual");
    expect(isManualControlPaused()).toBe(true);
    expect(getEffectiveAiActivity().active).toBe(false);

    // Must ignore AI activity updates while paused under manual control
    reportAiBrowserActivity({ status: "Analyzing", x: 100, y: 100 });
    expect(getEffectiveAiActivity().active).toBe(false);

    setMirrorControlMode("ai");
    expect(isManualControlPaused()).toBe(false);

    reportAiBrowserActivity({ status: "Typing", x: 320, y: 240 });
    stopAiBrowserControl();
    expect(isManualControlPaused()).toBe(true);
    expect(getEffectiveAiActivity().active).toBe(false);

    const genBefore = st.frameGeneration;
    expect(bumpFrameGeneration()).toBe(genBefore + 1);
    expect(st.lastFrame).toBeNull();
    expect(st.inflightFrame).toBeNull();

    const disconnected = disconnectVirtualBrowser();
    expect(disconnected.connected).toBe(false);
    expect(disconnected.mode).toBe("disconnected");
    expect(getActiveBrowserCdpPort()).toBe(9222);
    expect(isManualControlPaused()).toBe(false);
  });

  it("validates Virtual Browser & AI CDP URLs while blocking dangerous schemes and invalid ports", () => {
    expect(normalizeVirtualBrowserUrl("https://github.com/brbrpatapimm")).toEqual({
      ok: true,
      url: "https://github.com/brbrpatapimm",
    });
    expect(normalizeVirtualBrowserUrl("localhost:3000?a=1")).toEqual({
      ok: true,
      url: "http://localhost:3000/?a=1",
    });
    expect(normalizeVirtualBrowserUrl("example.com?q=1")).toEqual({
      ok: true,
      url: "https://example.com/?q=1",
    });
    expect(normalizeVirtualBrowserUrl("about:blank")).toEqual({
      ok: true,
      url: "about:blank",
    });
    expect(normalizeVirtualBrowserUrl("bitter ai docs")).toEqual({
      ok: true,
      url: "https://www.google.com/search?q=bitter%20ai%20docs",
    });
    expect(normalizeVirtualBrowserUrl("localhost:99999").ok).toBe(false);

    for (const dangerous of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///C:/Windows/win.ini",
      "vbscript:msgbox(1)",
      "chrome://settings",
      "devtools://devtools/bundled/inspector.html",
    ]) {
      expect(normalizeVirtualBrowserUrl(dangerous).ok).toBe(false);
      expect(normalizeHttpUrl(dangerous)).toBe("");
    }
    expect(normalizeHttpUrl("https://example.com/ok")).toBe("https://example.com/ok");
  });
});

describe("SSRF & Blood Browser fast scraper hardening", () => {
  const prevEnvPath = process.env.BITTER_BLOOD_BROWSER_PATH;

  afterEach(() => {
    if (prevEnvPath === undefined) delete process.env.BITTER_BLOOD_BROWSER_PATH;
    else process.env.BITTER_BLOOD_BROWSER_PATH = prevEnvPath;
    resetBloodBrowserDetectionCache();
  });

  it("blocks trailing-dot localhost/metadata and embedded IPv4-in-IPv6 SSRF hosts", () => {
    for (const host of [
      "localhost",
      "localhost.",
      "foo.localhost.",
      "metadata.google.internal.",
      "printer.local.",
      "::7f00:1",
      "::ffff:127.0.0.1",
      "::ffff:0:127.0.0.1",
      "64:ff9b::127.0.0.1",
      "64:ff9b::7f00:1",
      "169.254.169.254",
    ]) {
      expect(isBlockedPrivateHost(host)).toBe(true);
    }
    expect(isBlockedPrivateHost("example.com")).toBe(false);
    expect(isBlockedPrivateHost("93.184.216.34")).toBe(false);
  });

  it("blocks private, loopback, metadata, and non-HTTP URLs before invoking Blood", async () => {
    let called = false;
    const mockRunner = async () => {
      called = true;
      return { stdout: "# secret\n" + "x".repeat(200), stderr: "" };
    };

    const blockedUrls = [
      "http://127.0.0.1:3000/secret",
      "http://localhost./admin",
      "http://[::127.0.0.1]/",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/internal",
      "http://[::1]/",
      "file:///etc/passwd",
    ];

    for (const u of blockedUrls) {
      const res = await scrapeWithBloodBrowser(u, "markdown", 5000, {
        executablePath: "blood-browser.exe",
        runner: mockRunner,
      });
      expect(res).toBeNull();
    }
    expect(called).toBe(false);
  });

  it("extracts markdown and structured HTML cleanly via Blood Browser runner", async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const mdRes = await scrapeWithBloodBrowser("https://example.com/docs?a=1&b=2", "markdown", 5000, {
      executablePath: "C:\\tools\\blood-browser.exe",
      runner: async (file, args) => {
        calls.push({ file, args });
        return {
          stdout:
            "# Bitter AI Architecture\n\nFast local browser scraping with strict SSRF checks and deterministic markdown extraction for agent workflows.",
          stderr: "",
        };
      },
    });

    expect(mdRes?.renderedVia).toBe("blood-browser");
    expect(mdRes?.title).toBe("Bitter AI Architecture");
    expect(mdRes?.content).toContain("Fast local browser scraping");
    expect(calls[0]?.args).toEqual(["markdown", "https://example.com/docs?a=1&b=2"]);

    const structRes = await scrapeWithBloodBrowser("https://example.com/page", "structured", 5000, {
      executablePath: "C:\\tools\\blood-browser.exe",
      runner: async (_file, args) => {
        expect(args).toEqual(["html", "https://example.com/page"]);
        return {
          stdout:
            "<html><head><title>Spec Page</title></head><body><h1>Overview</h1><p>" +
            "Detailed documentation paragraph explaining how the live mirror engine connects via DevTools Protocol cleanly. ".repeat(3) +
            '</p><a href="/guide">Guide</a></body></html>',
          stderr: "",
        };
      },
    });

    expect(structRes?.renderedVia).toBe("blood-browser");
    expect(structRes?.title).toBe("Spec Page");
    expect(structRes?.headings).toContain("h1: Overview");
    expect(structRes?.links?.[0]?.href).toBe("/guide");
  });

  it("rejects Cloudflare shells, CLI error/usage banners, non-HTML in raw mode, and crashes", async () => {
    const challenge = await scrapeWithBloodBrowser("https://example.com", "markdown", 5000, {
      executablePath: "blood-browser.exe",
      runner: async () => ({
        stdout: "Just a moment... Please enable JavaScript and cookies to continue.",
        stderr: "",
      }),
    });
    expect(challenge).toBeNull();

    const cliUsage = await scrapeWithBloodBrowser("https://example.com", "markdown", 5000, {
      executablePath: "blood-browser.exe",
      runner: async () => ({
        stdout: "Usage: blood-browser <command> <url>\n" + "Run blood-browser --help for options. ".repeat(4),
        stderr: "",
      }),
    });
    expect(cliUsage).toBeNull();

    const nonHtmlRaw = await scrapeWithBloodBrowser("https://example.com", "raw", 5000, {
      executablePath: "blood-browser.exe",
      runner: async () => ({ stdout: "Error: connection refused", stderr: "" }),
    });
    expect(nonHtmlRaw).toBeNull();

    const crashed = await scrapeWithBloodBrowser("https://example.com", "markdown", 5000, {
      executablePath: "blood-browser.exe",
      runner: async () => {
        throw new Error("ENOENT");
      },
    });
    expect(crashed).toBeNull();
  });

  it("refuses unsafe .cmd shims on Windows in BITTER_BLOOD_BROWSER_PATH", () => {
    if (process.platform !== "win32") return;
    process.env.BITTER_BLOOD_BROWSER_PATH = "C:\\Windows\\System32\\cmd.exe\\..\\fake.cmd";
    resetBloodBrowserDetectionCache();
    const res = detectBloodBrowser(true);
    expect(res.source).not.toBe("env");
  });
});

describe("Goal sentinel Unicode-arrow sanitization", () => {
  it("detects and strips both ASCII --> and Unicode arrow sentinels reliably on repeated calls", () => {
    const leaked = "Semua sudah selesai.<!-- GOAL_COMPLETE →";
    expect(hasGoalCompletionSentinel(leaked)).toBe(true);
    expect(hasGoalCompletionSentinel(leaked)).toBe(true);
    expect(stripGoalSentinels(leaked)).toBe("Semua sudah selesai.");

    const cancelled = "Task cancelled.<!-- GOAL_CANCELLED →";
    expect(hasGoalCancellationSentinel(cancelled)).toBe(true);
    expect(hasGoalCancellationSentinel(cancelled)).toBe(true);
    expect(stripGoalSentinels(cancelled)).toBe("Task cancelled.");
  });
});

describe("Virtual Browser UI & runtime guardrails", () => {
  const root = process.cwd();

  it("contains zero WMI calls and zero --remote-allow-origins=* wildcard flags", () => {
    for (const rel of [
      "lib/browser/browser-catalog.ts",
      "lib/browser/cookie-sync.ts",
      "lib/browser/live-mirror.ts",
      "lib/browser/launcher.ts",
    ]) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      expect(src).not.toMatch(/Get-WmiObject|Get-CimInstance/i);
      expect(src).not.toContain("--remote-allow-origins=*");
    }
  });

  it("enforces CDP Fetch request interception for SSRF protection in local-cdp-scraper", () => {
    const src = fs.readFileSync(path.join(root, "lib/web/local-cdp-scraper.ts"), "utf8");
    expect(src).toContain("Fetch.enable");
    expect(src).toContain("Fetch.requestPaused");
    expect(src).toContain("Fetch.failRequest");
    expect(src).toContain("isPublicResolvableHost");
  });

  it("keeps Virtual Browser UI strictly English, clean of legend fluff, and compliant with Ref 1 Cookie Sync", () => {
    const uiDir = path.join(root, "components", "app", "virtual-browser");
    const files = fs.readdirSync(uiDir).filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(5);

    for (const file of files) {
      const src = fs.readFileSync(path.join(uiDir, file), "utf8");
      expect(src).not.toMatch(/Detected on this device only/i);
      expect(src).not.toMatch(/\b(sedang terbuka|terpasang|belum dibuka|otomatis tidak ditampilkan)\b/i);
    }

    const popoverSrc = fs.readFileSync(path.join(uiDir, "sync-popover.tsx"), "utf8");
    expect(popoverSrc).toContain("Sync cookies");
    expect(popoverSrc).toContain("Sign in directly in Virtual Browser");
    expect(popoverSrc).toContain("Clear cookies");
    expect(popoverSrc).toContain("Relaunch");

    const overlaySrc = fs.readFileSync(path.join(uiDir, "ai-overlay.tsx"), "utf8");
    expect(overlaySrc).not.toContain("Bitter AI");

    const logosSrc = fs.readFileSync(path.join(uiDir, "browser-logos.tsx"), "utf8");
    expect(logosSrc).toContain('viewBox="0 0 2770 2770"');
    expect(logosSrc).toContain("useId()");

    const panelSrc = fs.readFileSync(path.join(uiDir, "virtual-browser-panel.tsx"), "utf8");
    expect(panelSrc).toContain("onMouseDown");
    expect(panelSrc).toContain("onMouseMove");
    expect(panelSrc).toContain("requestAnimationFrame");
    expect(panelSrc).toContain("streamUrl");
    expect(panelSrc).toContain("handleResizeViewport");
    expect(panelSrc).not.toContain("VirtualBrowserSyncPanel");

    const mirrorInputSrc = fs.readFileSync(path.join(root, "lib/browser/live-mirror-input.ts"), "utf8");
    expect(mirrorInputSrc).toContain("Emulation.setDeviceMetricsOverride");

    const wsPanelsSrc = fs.readFileSync(
      path.join(root, "components/app/shell/workspace-panels.tsx"),
      "utf8"
    );
    expect(wsPanelsSrc).toContain("showSidebar ? 40 : 46");
    expect(wsPanelsSrc).toContain("minSize={30}");

    const composerCtrlSrc = fs.readFileSync(
      path.join(root, "components/app/chat/composer-controls.tsx"),
      "utf8"
    );
    expect(composerCtrlSrc).toContain("flex-wrap");
    expect(composerCtrlSrc).toContain("min-w-0");
  });

  it("decrypts v10 AES-256-GCM cookies with Chromium v24 SHA-256 prefix, detects v20, and formats __Host- cookies", () => {
    const key = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const hostKey = ".google.com";
    const domainHash = crypto.createHash("sha256").update(hostKey).digest();
    const plaintext = Buffer.concat([domainHash, Buffer.from("SID_SESSION_VALUE_123", "utf8")]);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    const v10Buf = Buffer.concat([Buffer.from("v10", "ascii"), iv, enc, tag]);

    expect(decryptChromiumAesGcmCookie(v10Buf, key, 24, hostKey)).toEqual({
      value: "SID_SESSION_VALUE_123",
      isV20: false,
    });

    // Detects v20 Windows App-Bound Encryption cleanly
    const v20Buf = Buffer.concat([Buffer.from("v20", "ascii"), crypto.randomBytes(40)]);
    expect(decryptChromiumAesGcmCookie(v20Buf, key, 24, hostKey)).toEqual({
      value: null,
      isV20: true,
    });

    // Rejects tampered auth tag
    const tampered = Buffer.from(v10Buf);
    tampered[tampered.length - 1] ^= 0xff;
    expect(decryptChromiumAesGcmCookie(tampered, key, 24, hostKey)).toEqual({
      value: null,
      isV20: false,
    });

    // __Host- cookies must use url + path="/" + secure=true without domain
    const hostCookie = toCdpCookieParam({
      name: "__Host-GAPS",
      value: "abc123",
      domain: ".accounts.google.com",
      path: "/login",
      secure: false,
      httpOnly: true,
    });
    expect(hostCookie.url).toBe("https://accounts.google.com/");
    expect(hostCookie.domain).toBeUndefined();
    expect(hostCookie.path).toBe("/");
    expect(hostCookie.secure).toBe(true);

    const stdCookie = toCdpCookieParam({
      name: "SID",
      value: "xyz",
      domain: ".google.com",
      path: "/",
      secure: true,
    });
    expect(stdCookie.domain).toBe(".google.com");
    expect(stdCookie.url).toBeUndefined();
  });

  it("streams live frames via authenticated binary MJPEG screencast with steady FPS pacing", () => {
    const streamRouteSrc = fs.readFileSync(
      path.join(root, "app/api/virtual-browser/stream/route.ts"),
      "utf8"
    );
    expect(streamRouteSrc).toContain("resolveAuth");
    expect(streamRouteSrc).toContain("isLocalDesktopRuntime");
    expect(streamRouteSrc).toContain("multipart/x-mixed-replace; boundary=bitterframe");

    const hubSrc = fs.readFileSync(path.join(root, "lib/browser/screencast-stream.ts"), "utf8");
    expect(hubSrc).toContain("Page.startScreencast");
    expect(hubSrc).toContain("Page.screencastFrameAck");
    expect(hubSrc).toContain("Page.stopScreencast");
    expect(hubSrc).toContain("TARGET_FRAME_INTERVAL_MS");
    expect(hubSrc).toContain("stopAllScreencasts");
  });

  it("routes control_app CDP calls through getActiveBrowserCdpPort instead of hardcoded 9222", () => {
    for (const rel of ["lib/automation/cdp-dispatch.ts", "lib/automation/control.ts"]) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      expect(src).toContain("getActiveBrowserCdpPort");
      expect(src).not.toMatch(/getCdpStatus\(\s*\)/);
    }
  });

  it("exposes built-in Virtual Browser awareness, open_virtual_browser tool, and preview timeout guard", () => {
    const prompt = buildHighIqLocalSystemPrompt({
      localCwd: "C:\\demo",
      controlDeviceAuthorized: false,
      hasEnabledSkills: true,
      autoSubagentsEnabled: true,
    });
    expect(prompt).toContain("open_virtual_browser");
    expect(prompt.length).toBeLessThan(2900);

    const selfHelp = buildBitterSelfHelpBlock("coba buka virtual browser");
    expect(selfHelp).toContain("virtual_browser");

    const registrySrc = fs.readFileSync(path.join(root, "lib/chat/tools/registry.ts"), "utf8");
    expect(registrySrc).toContain('"open_virtual_browser"');

    const ctrlExecSrc = fs.readFileSync(
      path.join(root, "lib/chat/tools/control-app-execution.ts"),
      "utf8"
    );
    expect(ctrlExecSrc).toContain('"virtual_browser_open"');

    const previewRunnerSrc = fs.readFileSync(
      path.join(root, "lib/web-preview/preview-runner.ts"),
      "utf8"
    );
    expect(previewRunnerSrc).toContain("overallTimeoutMs");
    expect(previewRunnerSrc).toContain("options.signal");

    const writeFileSrc = fs.readFileSync(
      path.join(root, "lib/chat/tools/write-file-tool.ts"),
      "utf8"
    );
    expect(writeFileSrc).toContain("unchanged: true");
  });
});

describe("Smoke-test regression fixes (control_app, scrape_url, /goal, write_file)", () => {
  it("never silently coerces unknown or missing control_app action into media/play_pause", () => {
    const unknown = parseControlAppParams({ action: "bogus_unknown_action" }, true);
    expect(unknown.invalidAction).toBe("bogus_unknown_action");
    expect(unknown.action).not.toBe("media");

    const missing = parseControlAppParams({}, true);
    expect(missing.invalidAction).toBe("(missing)");
    expect(missing.action).not.toBe("media");

    const winAlias = parseControlAppParams(
      { action: "window_action", window_action: "minimize", app: "brave" },
      true
    );
    expect(winAlias.invalidAction).toBeUndefined();
    expect(winAlias.action).toBe("window");
    expect(winAlias.windowAction).toBe("minimize");

    const closeAlias = parseControlAppParams({ action: "close_window", app: "notepad" }, true);
    expect(closeAlias.invalidAction).toBeUndefined();
    expect(closeAlias.action).toBe("window");
    expect(closeAlias.windowAction).toBe("close");

    const vbAlias = parseControlAppParams({ action: "virtual_browser" }, false);
    expect(vbAlias.invalidAction).toBeUndefined();
    expect(vbAlias.action).toBe("open_virtual_browser");
  });

  it("rejects file:// and other non-HTTP schemes in scrape_url immediately without https:// rewrite", async () => {
    for (const bad of [
      "file:///C:/Windows/win.ini",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,<h1>hi</h1>",
      "ftp://example.com/file.txt",
      "chrome://settings",
      "C:\\Windows\\win.ini",
    ]) {
      const res = parseAndValidateScrapeUrl(bad);
      expect(res.parsed).toBeUndefined();
      expect(res.error).toBe("Only http:// and https:// URLs are allowed.");
    }

    expect(parseAndValidateScrapeUrl("example.com/docs").parsed?.href).toBe(
      "https://example.com/docs"
    );
    expect(parseAndValidateScrapeUrl("example.com:8080/api").parsed?.href).toBe(
      "https://example.com:8080/api"
    );

    const t0 = performance.now();
    const scrapeRes = await scrapeWebUrl("file:///C:/Windows/win.ini", "markdown");
    const elapsedMs = performance.now() - t0;
    expect(scrapeRes.error).toBe("Only http:// and https:// URLs are allowed.");
    expect(elapsedMs).toBeLessThan(100);
  });

  it("auto-completes verified-passed /goal rounds without over-looping while keeping unfinished rounds active", () => {
    const state: PersistedGoalState = {
      schemaVersion: 1,
      goalId: "goal_repro",
      conversationId: "conv_repro",
      objective: "Create url-guard.mjs and pass tests",
      status: "active",
      round: 1,
      maxRounds: null,
      stepsPerRound: 24,
      roundWallClockMs: 20 * 60_000,
      autoContinue: true,
      totalSteps: 0,
      totalToolCalls: 0,
      totalRoundsCompleted: 0,
      startedAt: "2026-12-29T00:00:00.000Z",
      updatedAt: "2026-12-29T00:00:00.000Z",
      finishedAt: null,
      lastProgressSummary: "",
      lastVerificationStatus: "passed",
      lastCheckpointId: null,
      lastContinuationReason: null,
      lastOutcomeSignature: "",
      stallCount: 0,
      consecutiveLoopBreakers: 0,
      history: [],
      touchedFiles: [],
      limitations: [],
    };

    const done = evaluateGoalRoundOutcome({
      state,
      aborted: false,
      outputText:
        "Created case-10/url-guard.mjs and case-10/test.mjs. All 5 unit tests passed cleanly via node --test.",
      stepsExecuted: 3,
      toolCallsExecuted: 4,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "passed",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(done.action).toBe("complete");
    expect(done.nextStatus).toBe("completed");

    const unfinished = evaluateGoalRoundOutcome({
      state,
      aborted: false,
      outputText:
        "Created case-10/url-guard.mjs and tests passed, but I still need to add CLI integration.",
      stepsExecuted: 3,
      toolCallsExecuted: 4,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "passed",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(unfinished.action).toBe("continue");
  });

  it("rejects multiline code accidentally passed into write_file path", () => {
    expect(
      sanitizeToolFilePath("import assert from 'node:assert/strict';\nassert.equal(1, 1);")
    ).toBe("");
    expect(sanitizeToolFilePath("case-10/url-guard.mjs")).toBe("case-10/url-guard.mjs");
  });
});

describe("Native Embedded Chromium Browser (Tauri v2 Multi-Webview)", () => {
  const root = process.cwd();

  it("wires Tauri multi-webview engine with persistent profile, CDP 9229, on_new_window, and Shadow DOM AI overlay", () => {
    const rustSrc = fs.readFileSync(
      path.join(root, "src-tauri/src/embedded_browser.rs"),
      "utf8"
    );
    expect(rustSrc).toContain("add_child");
    expect(rustSrc).toContain("native-browser-profile");
    expect(rustSrc).toContain("NATIVE_CDP_PORT: u16 = 9229");
    expect(rustSrc).toContain("MAX_NATIVE_TABS");
    expect(rustSrc).toContain("collect_visibility_plan");
    expect(rustSrc).toContain("apply_visibility_plan");
    expect(rustSrc).toContain("on_new_window");
    expect(rustSrc).toContain("NewWindowResponse::Deny");
    expect(rustSrc).toContain("__bitter_ai_overlay_host");
    expect(rustSrc).toContain("createElementNS");
    expect(rustSrc).not.toContain("shadow.innerHTML");
    expect(rustSrc).toContain("bitter://vb-state");
    expect(rustSrc).not.toMatch(/Get-WmiObject|Get-CimInstance/i);
    expect(rustSrc).not.toContain("--remote-allow-origins=*");

    const mainRs = fs.readFileSync(path.join(root, "src-tauri/src/main.rs"), "utf8");
    expect(mainRs).toContain("mod embedded_browser;");
    expect(mainRs).toContain("BITTER_NATIVE_BROWSER");
    expect(mainRs).toContain("embedded_browser::vb_ensure_tab");
    expect(mainRs).toContain("embedded_browser::vb_set_bounds");
    expect(mainRs).toContain("embedded_browser::vb_set_visible");
    expect(mainRs).toContain("embedded_browser::vb_set_ai_overlay");
    expect(mainRs).toContain("embedded_browser::handle_embedded_page_load");
    expect(mainRs).toContain("embedded_browser::close_all_embedded_tabs");

    const capSrc = fs.readFileSync(
      path.join(root, "src-tauri/capabilities/default.json"),
      "utf8"
    );
    // CRITICAL security invariant: scope Tauri IPC strictly to main & splash webviews so child WebView2 tabs get ZERO IPC
    expect(capSrc).toContain('"webviews": ["main", "splash"]');
    expect(capSrc).not.toContain('"windows": ["main", "splash"]');
    expect(capSrc).toContain("allow-vb-ensure-tab");
    expect(capSrc).toContain("allow-vb-set-bounds");
    expect(capSrc).toContain("allow-vb-set-visible");
    expect(capSrc).toContain("allow-vb-set-ai-overlay");
  });

  it("enforces Windows HWND airspace guards across WorkspaceShell, VirtualBrowserPanel, and inline Sync tray", () => {
    const shellSrc = fs.readFileSync(
      path.join(root, "components/app/workspace-shell.tsx"),
      "utf8"
    );
    expect(shellSrc).toContain("vb_set_visible");
    expect(shellSrc).toContain("browserObstructed");

    const panelSrc = fs.readFileSync(
      path.join(root, "components/app/virtual-browser/virtual-browser-panel.tsx"),
      "utf8"
    );
    expect(panelSrc).toContain("hasOverlappingFloatingPortal");
    expect(panelSrc).toContain("MutationObserver");
    expect(panelSrc).toContain("VirtualBrowserSyncTray");
    expect(panelSrc).toContain("ensureNativeTab");
    expect(panelSrc).toContain("setNativeBounds");
    expect(panelSrc).toContain("setNativeVisible");

    const hookSrc = fs.readFileSync(
      path.join(root, "components/app/virtual-browser/use-virtual-browser.ts"),
      "utf8"
    );
    expect(hookSrc).toContain("const isNativeMode = enabled && isTauriDesktop()");
    expect(hookSrc).toContain("vb_set_ai_overlay");
    expect(hookSrc).toContain("bitter://vb-state");

    const liveMirrorSrc = fs.readFileSync(
      path.join(root, "lib/browser/live-mirror.ts"),
      "utf8"
    );
    expect(liveMirrorSrc).toContain("BITTER_NATIVE_BROWSER");
    expect(liveMirrorSrc).toContain("tryAdoptLiveNativeBrowser");
  });

  it("exposes autonomous virtual_browser without /control-device, pauses on payment/CAPTCHA, and renders Ref 01 left soft-gray scroll", () => {
    // 1. Sensitive payment & CAPTCHA auto-pause detection
    expect(
      detectSensitiveBrowserPage({ url: "https://checkout.stripe.com/c/pay/cs_test_123" })
    ).toMatchObject({ sensitive: true, reason: "payment" });
    expect(
      detectSensitiveBrowserPage({
        url: "https://example.com/login",
        title: "Just a moment...",
        textSample: "Verify you are human with Cloudflare Turnstile",
      })
    ).toMatchObject({ sensitive: true, reason: "captcha" });
    expect(
      detectSensitiveBrowserPage({
        url: "https://www.youtube.com/results?search_query=tauri",
        title: "tauri - YouTube",
        textSample: "Watch videos and tutorials",
      })
    ).toEqual({ sensitive: false });

    // 2. Proactive virtual_browser tool + sandboxed bypass in control-app-tool + auto-adopt 9229
    const registrySrc = fs.readFileSync(path.join(root, "lib/chat/tools/registry.ts"), "utf8");
    expect(registrySrc).toContain('"virtual_browser"');

    const ctrlToolSrc = fs.readFileSync(path.join(root, "lib/chat/tools/control-app-tool.ts"), "utf8");
    expect(ctrlToolSrc).toContain("canRouteToSandboxedBuiltInBrowser");
    expect(ctrlToolSrc).toContain("handleVirtualBrowser");

    const cdpDispatchSrc = fs.readFileSync(path.join(root, "lib/automation/cdp-dispatch.ts"), "utf8");
    expect(cdpDispatchSrc).toContain("ISOLATED_CDP_PORT");

    // 3. 0ms SSE real-time activity + panel auto-open + browser UX polish
    const streamToolsSrc = fs.readFileSync(
      path.join(root, "components/app/shell/chat-stream-tools.ts"),
      "utf8"
    );
    expect(streamToolsSrc).toContain("virtual_browser_activity");
    expect(streamToolsSrc).toContain("bitter:vb-command");
    expect(streamToolsSrc).toContain("bitter:vb-ai-activity");

    const rustSrc = fs.readFileSync(path.join(root, "src-tauri/src/embedded_browser.rs"), "utf8");
    expect(rustSrc).toContain("native-browser-tabs.txt");
    expect(rustSrc).toContain("wv.url()");

    // 4. Ref 01 Soft Morphing Dot-to-Pill (left side, soft gray active pill)
    const minimapSrc = fs.readFileSync(path.join(root, "components/app/chat-minimap.tsx"), "utf8");
    expect(minimapSrc).toContain("left-2");
    expect(minimapSrc).toContain("left-8");
    expect(minimapSrc).toContain("h-[18px]");
    expect(minimapSrc).toContain("bg-neutral-400");
    expect(minimapSrc).not.toContain("hasTools &&");
  });

  it("fixes 6 audit bugs: 64-bit cookie expires_utc, live_update JSON leak, eval_js expression/pool, screenshot persistence & Ref 01 frameless gallery", () => {
    // 1. Exact failing 64-bit Chromium timestamp from server.log must convert cleanly via BigInt
    const parsed = chromiumEpochToUnixSeconds("13452868875759266");
    expect(parsed).toBeTypeOf("number");
    expect(parsed!).toBeGreaterThan(1_700_000_000);
    expect(chromiumEpochToUnixSeconds(BigInt("13452868875759266"))).toBe(parsed);

    const cookieSrc = fs.readFileSync(path.join(root, "lib/browser/cookie-sync.ts"), "utf8");
    expect(cookieSrc).toContain("CAST(expires_utc AS TEXT) AS expires_utc");

    // 2. Raw [Tool Result: virtual_browser] JSON must NEVER leak into live_update
    expect(
      extractCleanLiveUpdateText(
        '[Tool Result: virtual_browser]\n{"ok":true,"action":"inspect","port":9229}'
      )
    ).toBeNull();
    expect(
      extractCleanLiveUpdateText('{"ok":true,"indexedElements":[{"index":1}]}')
    ).toBeNull();
    expect(
      extractCleanLiveUpdateText("Saya lanjut mengisi 50 soal IPS Geologi di Google Forms.")
    ).toBe("Saya lanjut mengisi 50 soal IPS Geologi di Google Forms.");

    // 3. cdpEvalJs must support bare expressions and NEVER close pooled CdpSession
    const domActionsSrc = fs.readFileSync(path.join(root, "lib/browser/dom-actions.ts"), "utf8");
    expect(domActionsSrc).toContain("looksLikeStatements");
    expect(domActionsSrc).not.toContain("session.close()");

    // 4. virtual_browser persists ImagePreviewItem with title & tracks toolSummary counts
    const vbToolSrc = fs.readFileSync(
      path.join(root, "lib/chat/tools/virtual-browser-tool.ts"),
      "utf8"
    );
    expect(vbToolSrc).toContain("collectedToolItems.push(previewItem)");
    expect(vbToolSrc).toContain("toolTurn.virtualBrowserTotal");
    expect(vbToolSrc).not.toContain("caption:");

    // 5. Ref 01 Frameless Soft Screenshot Card + airspace-safe document.body portal lightbox
    const imgCardSrc = fs.readFileSync(
      path.join(root, "components/app/chat/image-preview-card.tsx"),
      "utf8"
    );
    expect(imgCardSrc).toContain("ImagePreviewGallery");
    expect(imgCardSrc).toContain("createPortal");
    expect(imgCardSrc).toContain('role="dialog"');
    expect(imgCardSrc).toContain("copyPreviewImageToClipboard");

    // 6. Hybrid Strong Tagline CSS + prompt guidance (without touching step-by-step live_update UI)
    const cssSrc = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");
    expect(cssSrc).toContain('[data-assistant-reply="true"] .bitter-prose > p:first-child > strong:first-child');
    const promptBuilderSrc = fs.readFileSync(
      path.join(root, "lib/chat/system-prompt-builder.ts"),
      "utf8"
    );
    expect(promptBuilderSrc).toContain("OUTPUT VOICE & TAGLINE STRUCTURE");
  });

  it("enforces 10/10 tool speed, MCP dedup/auth circuit breaker, sentinel stripping, tab-hijack guard, Blood self-help, and virtual_browser observability", async () => {
    const {
      isReadOnlyMcpToolName,
      buildMcpCallCacheKey,
      detectMcpAuthOrPassInactive,
    } = await import("@/lib/chat/tools/mcp-tools");
    const { buildBitterSelfHelpBlock } = await import("@/lib/complexity-router");

    // 1. MCP read-only detection, canonical cache key, and auth/pass-inactive circuit breaker
    expect(isReadOnlyMcpToolName("list_servers")).toBe(true);
    expect(isReadOnlyMcpToolName("get_console_output")).toBe(true);
    expect(isReadOnlyMcpToolName("restart_server")).toBe(false);
    expect(
      buildMcpCallCacheKey("wispbyte", "list_servers", { b: 2, a: { z: 1, y: 2 } })
    ).toBe(buildMcpCallCacheKey("wispbyte", "list_servers", { a: { y: 2, z: 1 }, b: 2 }));
    expect(
      detectMcpAuthOrPassInactive({ ok: true, output: '{"ai_pass":{"active":false}}' })
    ).toBeTruthy();
    expect(
      detectMcpAuthOrPassInactive({ ok: false, needsOAuth: true, error: "Unauthorized" })
    ).toBeTruthy();
    expect(
      detectMcpAuthOrPassInactive({ ok: true, output: '{"servers":[{"id":"abc","active":false}]}' })
    ).toBeNull();
    expect(
      detectMcpAuthOrPassInactive({ ok: true, output: "Line 401: handle unauthorized status in docs" })
    ).toBeNull();

    // 2. Always strip <!-- GOAL_COMPLETE --> in final-reply & persist-partial-turn
    const finalReplySrc = fs.readFileSync(path.join(root, "lib/chat/final-reply.ts"), "utf8");
    const partialSrc = fs.readFileSync(path.join(root, "lib/chat/persist-partial-turn.ts"), "utf8");
    expect(finalReplySrc).toContain("stripGoalSentinels(");
    expect(partialSrc).toContain("stripGoalSentinels(");

    // 3. Background browser tab never hijacks unrelated conversations + accurate Blood self-help guide
    const promptBuilderSrc = fs.readFileSync(
      path.join(root, "lib/chat/system-prompt-builder.ts"),
      "utf8"
    );
    expect(promptBuilderSrc).not.toContain('liveBrowserContextBlock.includes("[Built-in Browser Open:")');
    expect(promptBuilderSrc).toContain("SPEED RULE:");

    const bloodGuide = buildBitterSelfHelpBlock("apakah ini sudah pakai Blood untuk scraping?");
    expect(bloodGuide).toContain("blood-scraper");
    expect(bloodGuide).toContain("virtual_browser");
    expect(bloodGuide).not.toContain("open_virtual_browser()");

    // 4. Faster Virtual Browser: pooled cdpNavigate (no session.close), faster settle, auto post-action snapshot
    const navSrc = fs.readFileSync(path.join(root, "lib/browser/navigation.ts"), "utf8");
    expect(navSrc).not.toContain("session.close()");
    expect(navSrc).toContain("sleep(90)");
    expect(navSrc).toContain("isSameUrlNav");

    const actionsSrc = fs.readFileSync(
      path.join(root, "lib/browser/built-in-browser-actions.ts"),
      "utf8"
    );
    expect(actionsSrc).toContain("capturePostActionSnapshot");
    expect(actionsSrc).toContain("pageText:");

    // 5. Persistent virtual_browser observability in collectedToolItems & local-sessions toolSummary
    const vbToolSrc = fs.readFileSync(
      path.join(root, "lib/chat/tools/virtual-browser-tool.ts"),
      "utf8"
    );
    const localSessSrc = fs.readFileSync(path.join(root, "lib/local-sessions.ts"), "utf8");
    expect(vbToolSrc).toContain('kind: "virtual_browser"');
    expect(vbToolSrc).toContain("collectedToolItems.push(vbItem)");
    expect(localSessSrc).toContain('rec.kind === "virtual_browser"');
  });
});
