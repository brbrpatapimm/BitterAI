import { describe, expect, it, vi, afterEach } from "vitest";
import { normalizeCdpWsUrl, resolveCdpHttpBase, disposeAllCdpPoolSessions } from "@/lib/browser/pool";
import { preExecuteParallelTools } from "@/lib/chat/parallel-tool-execution";
import { extractFallbackToolCalls } from "@/lib/stream-guard/xml-parser";
import { ToolLoopBreaker } from "@/lib/guards/loop-breaker";
import { isPureDesktopControlTurn } from "@/lib/automation/intent";
import { evaluateAppControlSafety, isSensitiveBrowserScript } from "@/lib/automation/safety";
import { matchAutoTriggeredSkills } from "@/lib/skills/matcher";
import { buildPersistedTurnOutcome } from "@/lib/chat/turn-outcome/persist-helper";
import { scrapeWebUrl } from "@/lib/web/scrape";
import type { InstalledSkill } from "@/lib/skills/types";

describe("Deep Audit Regression Suite (All 13 Fixes)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    disposeAllCdpPoolSessions();
  });

  it("1. normalizes expanded IPv6 WebView2 wsUrl and probes IPv6 [::1] fallback when 127.0.0.1 fails", async () => {
    expect(
      normalizeCdpWsUrl("ws://[0000:0000:0000:0000:0000:0000:0000:0001]:9229/devtools/page/ABC")
    ).toBe("ws://[::1]:9229/devtools/page/ABC");

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("http://127.0.0.1:9229")) {
        throw new Error("ECONNREFUSED");
      }
      if (url === "http://[::1]:9229/json/version") {
        return new Response(JSON.stringify({ Browser: "Edg/159.0.4402.78" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const resolved = await resolveCdpHttpBase(9229, true, 500);
    expect(resolved).not.toBeNull();
    expect(resolved?.base).toBe("http://[::1]:9229");
    expect(resolved?.version.Browser).toBe("Edg/159.0.4402.78");
    expect(fetchMock).toHaveBeenCalled();
  });

  it("2. unwraps parseLenientJson arguments inside preExecuteParallelTools for batched web/file calls", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("example.com")) {
        return new Response(
          "<html><head><title>Example Docs</title></head><body><main><h1>Example</h1><p>" +
            "Verified technical documentation content ".repeat(20) +
            "</p></main></body></html>",
          { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }
        );
      }
      return new Response("ok", { status: 200 });
    });

    const ac = new AbortController();
    const res = await preExecuteParallelTools({
      calls: [
        { id: "c1", name: "scrape_url", arguments: JSON.stringify({ url: "https://example.com/a" }) },
        { id: "c2", name: "scrape_url", arguments: JSON.stringify({ url: "https://example.com/b" }) },
      ],
      allowedAgentToolNames: new Set(["scrape_url", "web_search"]),
      agentPrefs: { localOnlyPrivacyMode: false } as never,
      mcpBindingMap: new Map(),
      canUseLocalFs: false,
      toolTurn: { currentLocalCwd: process.cwd() } as never,
      request: { signal: ac.signal } as Request,
    });

    const r1 = res.preExecutedScrapeUrl.get("c1");
    const r2 = res.preExecutedScrapeUrl.get("c2");
    expect(r1).toBeDefined();
    expect(r2).toBeDefined();
    // Crucial: must NOT be "Invalid URL." caused by unwrapping { ok, value } bug!
    expect(r1?.error).not.toBe("Invalid URL.");
    expect(r2?.error).not.toBe("Invalid URL.");
    expect(r1?.url).toContain("example.com/a");
    expect(r2?.url).toContain("example.com/b");
    expect(fetchMock).toHaveBeenCalled();
  });

  it("3. parses XML closing tags with repeated parameter names like </parameter=url>", () => {
    const raw =
      '<tool_call><function=virtual_browser><parameter=action>navigate</parameter=action><parameter=url>https://www.rfc-editor.org/rfc/rfc9111.txt</parameter=url></function></tool_call>';
    const calls = extractFallbackToolCalls(raw);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.name).toBe("virtual_browser");
    const parsed = JSON.parse(calls[0]!.arguments) as Record<string, string>;
    expect(parsed.action).toBe("navigate");
    expect(parsed.url).toBe("https://www.rfc-editor.org/rfc/rfc9111.txt");
  });

  it("4. isolates web URL tasks from desktop PC control intent", () => {
    expect(
      isPureDesktopControlTurn(
        "Buka https://the-internet.herokuapp.com/dynamic_loading/2, klik Start dan buka tab baru"
      )
    ).toBe(false);
    expect(
      isPureDesktopControlTurn("Simulasikan alur belanja di https://www.saucedemo.com/ lalu klik keranjang")
    ).toBe(false);
    // Explicit external app control still triggers desktop intent
    expect(isPureDesktopControlTurn("Buka Spotify dan putar lagu favorit")).toBe(true);
    expect(isPureDesktopControlTurn("Buka Brave dan klik tab YouTube")).toBe(true);
  });

  it("5. allows read-only eval_js mentioning checkout while still guarding mutating checkout scripts", () => {
    const readOnlyScript = `(() => {
      const btn = document.querySelector('[data-test="checkout"]');
      return { hasCheckoutBtn: Boolean(btn), total: '$37.98' };
    })()`;
    expect(isSensitiveBrowserScript(readOnlyScript)).toBe(false);
    expect(evaluateAppControlSafety({ action: "eval_js", script: readOnlyScript }).sensitive).toBe(false);

    const mutatingScript = `document.querySelector('[data-test="checkout"]').click()`;
    expect(isSensitiveBrowserScript(mutatingScript)).toBe(true);
    expect(evaluateAppControlSafety({ action: "eval_js", script: mutatingScript }).sensitive).toBe(true);
  });

  it("6. prevents unrelated Vercel/React external skills from auto-triggering on Tauri + Next.js docs research", () => {
    const skills: InstalledSkill[] = [
      {
        id: "1",
        slug: "access-protected-vercel-deployment",
        name: "access-protected-vercel-deployment",
        description: "Access protected Vercel deployments",
        content: "# Vercel",
        sourceKind: "external",
        sourceLabel: "vercel-plugin",
        enabled: true,
        removable: false,
        filePath: "vercel/SKILL.md",
      },
      {
        id: "2",
        slug: "react-best-practices",
        name: "react-best-practices",
        description: "React and Next.js performance rules",
        content: "# React",
        sourceKind: "external",
        sourceLabel: "vercel-plugin",
        enabled: true,
        removable: false,
        filePath: "react/SKILL.md",
      },
    ];
    const matched = matchAutoTriggeredSkills(
      "Telusuri dokumentasi resmi Tauri v2 dan Next.js App Router soal security headers (CSP), IPC capabilities, dan batas ukuran bundle/sidecar.",
      skills,
      2,
      "",
      { turnMode: "research" }
    );
    expect(matched.map((s) => s.slug)).toEqual([]);
  });

  it("7. rolls back failed scrape_url calls in ToolLoopBreaker and classifies empty URL as invalid_url", async () => {
    const lb = new ToolLoopBreaker(3, 5, 4, 6, 8, 14, 12, 6);
    const args = JSON.stringify({ url: "https://example.com/a" });
    expect(lb.checkAndRecord("scrape_url", args).allowed).toBe(true);
    expect(lb.getWebCallCount()).toBe(1);
    lb.rollbackFailedCall("scrape_url", args);
    expect(lb.getWebCallCount()).toBe(0);
    // Retrying after a failed attempt must NOT trigger ALREADY_IN_CONTEXT
    expect(lb.checkAndRecord("scrape_url", args).allowed).toBe(true);

    const invalidRes = await scrapeWebUrl("");
    expect(invalidRes.failureCategory).toBe("invalid_url");
    const ssrfRes = await scrapeWebUrl("http://127.0.0.1:8080/secret");
    expect(ssrfRes.failureCategory).toBe("ssrf_blocked");
  });

  it("8. refuses Verified badge when all web/browser tools failed, kill-switch hit, or reply reports incomplete load", () => {
    const baseProgress = {
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      hadActionToolCall: true,
    } as never;

    // Case A: All 22 tools failed (Blood #3)
    const allFailed = buildPersistedTurnOutcome({
      aborted: false,
      message: "Cari dan baca RFC 9111 dan RFC 9309",
      turnCheckpointId: "cp_1",
      userMessageId: "u_1",
      canUseLocalFs: true,
      collectedToolItems: [],
      turnProgress: baseProgress,
      toolTurn: {
        currentPlanSteps: [],
        turnEmittedInteractivePlan: false,
        assistantText: "Pengambilan langsung terblokir pada turn ini, perlu diverifikasi ulang.",
        currentLocalCwd: process.cwd(),
        hadDeepResearch: false,
        modelUsed: "test",
        verification: { status: "pending" },
        unrecoveredLoopBreaker: false,
        unrecoveredStuckDetector: false,
        unrecoveredTestStuckDetector: false,
        hadFileEdits: false,
        consecutivePostEditTestFailures: 0,
        tournamentEscalationSuggested: false,
        hadDesktopControl: false,
        lastDesktopAction: undefined,
        hadMouseOrTypeAction: false,
        nonEditToolsTotal: 22,
        nonEditToolsFailed: 22,
      },
    });
    expect(allFailed.status).toBe("completed_unverified");

    // Case B: Kill-switch stopped turn midway (VB #3)
    const killSwitched = buildPersistedTurnOutcome({
      aborted: false,
      message: "Buka https://the-internet.herokuapp.com/dynamic_loading/2",
      turnCheckpointId: "cp_2",
      userMessageId: "u_2",
      canUseLocalFs: true,
      collectedToolItems: [],
      turnProgress: baseProgress,
      toolTurn: {
        currentPlanSteps: [],
        turnEmittedInteractivePlan: false,
        assistantText: "Kontrol perangkat dihentikan secara aman karena kill-switch aktif.",
        currentLocalCwd: process.cwd(),
        hadDeepResearch: false,
        modelUsed: "test",
        verification: { status: "pending" },
        unrecoveredLoopBreaker: false,
        unrecoveredStuckDetector: false,
        unrecoveredTestStuckDetector: false,
        hadFileEdits: false,
        consecutivePostEditTestFailures: 0,
        tournamentEscalationSuggested: false,
        hadDesktopControl: true,
        lastDesktopAction: "click",
        hadMouseOrTypeAction: true,
        hadDesktopKillSwitch: true,
        nonEditToolsTotal: 5,
        nonEditToolsFailed: 3,
      },
    });
    expect(killSwitched.status).toBe("partial");
  });
});
