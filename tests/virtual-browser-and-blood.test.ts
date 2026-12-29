import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, beforeEach, afterEach } from "vitest";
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

  it("keeps Virtual Browser UI strictly English, clean of legend fluff, and compliant with revisions", () => {
    const uiDir = path.join(root, "components", "app", "virtual-browser");
    const files = fs.readdirSync(uiDir).filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(5);

    for (const file of files) {
      const src = fs.readFileSync(path.join(uiDir, file), "utf8");
      expect(src).not.toMatch(/Detected on this device only/i);
      expect(src).not.toMatch(/\b(sedang terbuka|terpasang|belum dibuka|otomatis tidak ditampilkan)\b/i);
    }

    const popoverSrc = fs.readFileSync(path.join(uiDir, "sync-popover.tsx"), "utf8");
    expect(popoverSrc).not.toMatch(/#4cc38a|bg-emerald|bg-green/i);
    expect(popoverSrc).toContain("Switch browser");
    expect(popoverSrc).toContain("onSwitchBrowser");

    const overlaySrc = fs.readFileSync(path.join(uiDir, "ai-overlay.tsx"), "utf8");
    expect(overlaySrc).not.toContain("Bitter AI");
  });
});
