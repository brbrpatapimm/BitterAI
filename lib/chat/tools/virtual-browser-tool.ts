import {
  executeBuiltInBrowserAction,
  type BuiltInBrowserAction,
  type BuiltInBrowserParams,
} from "@/lib/browser/built-in-browser-actions";
import { ISOLATED_CDP_PORT } from "@/lib/browser/browser-catalog";
import { normalizeVirtualBrowserUrl } from "@/lib/browser/live-mirror";
import {
  isManualControlPaused,
  subscribeAiBrowserActivity,
} from "@/lib/browser/live-mirror-state";
import { getCdpStatus, listCdpPageTabs } from "@/lib/browser/pool";
import type { CdpBatchStep } from "@/lib/browser/types";
import { redactSecrets } from "@/lib/secret-mask";
import type { ToolExecutionContext, ToolExecutionResult } from "./context";

const VALID_ACTIONS = new Set<BuiltInBrowserAction>([
  "open",
  "navigate",
  "inspect",
  "click",
  "type",
  "press_key",
  "scroll",
  "extract",
  "screenshot",
  "check_health",
  "list_tabs",
  "select_tab",
  "search_youtube",
  "eval_js",
  "batch",
  "batch_inspect_urls",
  "expand_sections",
  "wait_for",
]);

function normalizeAction(raw: unknown, hasUrl: boolean): BuiltInBrowserAction | null {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return hasUrl ? "navigate" : "open";
  const aliases: Record<string, BuiltInBrowserAction> = {
    navigate_url: "navigate",
    goto: "navigate",
    go: "navigate",
    click_element: "click",
    type_text: "type",
    extract_page: "extract",
    check_page_health: "check_health",
    status: "check_health",
    health: "check_health",
    tabs: "list_tabs",
    inspect_page: "inspect",
    capture_screenshot: "screenshot",
    youtube: "search_youtube",
    wait: "wait_for",
    sleep: "wait_for",
    wait_for_navigation: "wait_for",
  };
  const mapped = aliases[s] ?? (s as BuiltInBrowserAction);
  return VALID_ACTIONS.has(mapped) ? mapped : null;
}

export async function handleVirtualBrowser(
  context: ToolExecutionContext
): Promise<ToolExecutionResult> {
  const {
    args,
    send,
    chatMessages,
    call,
    canUseLocalFs,
    toolsUsed,
    collectedToolItems,
    toolTurn,
    turnDirectVisionImages,
  } = context;

  if (!canUseLocalFs) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: "Built-in Virtual Browser is available in Bitter AI local desktop mode.",
      }),
    });
    return;
  }

  const rawUrl = typeof args.url === "string" ? args.url.trim() : "";
  const action = normalizeAction(args.action, Boolean(rawUrl));
  if (!action) {
    const err = `Unsupported virtual_browser action "${String(args.action ?? "")}". Allowed: ${Array.from(VALID_ACTIONS).join(", ")}.`;
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({ ok: false, error: err }),
    });
    return;
  }

  const openNewTab = Boolean(args.open_new_tab ?? args.openNewTab ?? args.new_tab);
  const firstBatchUrl =
    action === "batch_inspect_urls" && Array.isArray(args.urls) && typeof args.urls[0] === "string"
      ? args.urls[0].trim()
      : "";
  const candidateNavUrl = rawUrl || firstBatchUrl;
  const validatedNavUrl =
    candidateNavUrl && (action === "open" || action === "navigate" || action === "batch_inspect_urls")
      ? (() => {
          const norm = normalizeVirtualBrowserUrl(candidateNavUrl);
          return norm.ok ? norm.url : "";
        })()
      : "";

  // Snapshot existing tab IDs before opening a new tab in Native Mode so we detect the exact new tab ID
  const cdpBefore = await getCdpStatus(ISOLATED_CDP_PORT, false).catch(() => null);
  const beforeTabIds =
    openNewTab && cdpBefore?.connected
      ? (await listCdpPageTabs(ISOLATED_CDP_PORT, true).catch(() => [])).map((t) => t.id)
      : [];

  // Immediately open Bitter AI's right-side Built-in Browser panel so the user sees it live!
  // Only forward url over SSE when creating a new native tab or cold-booting (avoids double-navigate
  // with cdpNavigate AND never bypasses manual-pause or URL validation!).
  const shouldForwardUrlToUi =
    Boolean(validatedNavUrl) &&
    !isManualControlPaused() &&
    (openNewTab || !cdpBefore?.connected);

  if (!toolTurn.virtualBrowserPanelOpenedInTurn || shouldForwardUrlToUi) {
    toolTurn.virtualBrowserPanelOpenedInTurn = true;
    send(
      "virtual_browser_open",
      shouldForwardUrlToUi ? { url: validatedNavUrl, openNewTab } : {}
    );
  }

  const label =
    rawUrl
      ? `${action} · ${rawUrl.slice(0, 60)}`
      : typeof args.element_name === "string" && args.element_name.trim()
        ? `${action} · ${args.element_name.trim().slice(0, 48)}`
        : typeof args.query === "string" && args.query.trim()
          ? `${action} · ${args.query.trim().slice(0, 48)}`
          : action;

  send("tool_call", {
    name: "virtual_browser",
    path: label,
  });
  send("status", { status: "Using Built-in Browser..." });
  toolsUsed.push(`virtual_browser:${action}`);

  // Stream AI cursor / blue-halo updates in real time (0ms latency) over SSE!
  const unsubscribe = subscribeAiBrowserActivity((activity, controlMode) => {
    send("virtual_browser_activity", { activity, controlMode });
  });

  try {
    const rawIndex =
      args.index ??
      args.element_index ??
      args.elementIndex ??
      (action === "click" || action === "type" ? args.id : undefined);
    const parsedIndex =
      typeof rawIndex === "number" && Number.isFinite(rawIndex)
        ? rawIndex
        : typeof rawIndex === "string" && /^\d+$/.test(rawIndex.trim())
          ? Number(rawIndex.trim())
          : undefined;
    const pickStr = (...vals: unknown[]): string | undefined => {
      for (const v of vals) {
        if (typeof v === "string" && v.trim()) return v;
      }
      return undefined;
    };
    const resolvedElementName = pickStr(
      args.element_name,
      args.elementName,
      args.label,
      args.target,
      args.name,
      args.element,
      args.button_text,
      args.buttonText,
      args.aria_label,
      args.ariaLabel,
      action === "click" ? args.text : undefined,
      action === "click" ? args.query : undefined
    );
    const resolvedText = pickStr(args.text, args.value, args.input);
    const idAsCssSelector =
      parsedIndex === undefined &&
      (action === "click" || action === "type") &&
      typeof args.id === "string" &&
      /^[a-zA-Z][\w-]*$/.test(args.id.trim())
        ? `#${args.id.trim()}`
        : undefined;
    const resolvedSelector = pickStr(args.selector, args.css_selector, args.cssSelector, idAsCssSelector);
    const rawTimeout = args.timeout_ms ?? args.timeoutMs ?? args.wait_ms ?? args.waitMs;
    const parsedTimeout =
      typeof rawTimeout === "number" && Number.isFinite(rawTimeout)
        ? rawTimeout
        : typeof rawTimeout === "string" && /^\d+$/.test(rawTimeout.trim())
          ? Number(rawTimeout.trim())
          : undefined;

    const params: BuiltInBrowserParams = {
      action,
      url: rawUrl || undefined,
      urls: Array.isArray(args.urls)
        ? args.urls.map((u) => String(u ?? "").trim()).filter(Boolean).slice(0, 5)
        : undefined,
      openNewTab,
      index: parsedIndex,
      elementName: resolvedElementName,
      selector: resolvedSelector,
      button:
        args.button === "right" || args.button === "double" ? args.button : "left",
      text: resolvedText,
      clearFirst: Boolean(args.clear_first ?? args.clearFirst),
      pressEnter: Boolean(args.press_enter ?? args.pressEnter),
      keys: pickStr(args.keys, args.key),
      direction: args.direction === "up" ? "up" : "down",
      amount:
        typeof args.amount === "number"
          ? args.amount
          : typeof args.amount === "string" && /^\d+$/.test(args.amount.trim())
            ? Number(args.amount.trim())
            : undefined,
      search: pickStr(args.search),
      extractMode:
        args.extract_mode === "article" ||
        args.extract_mode === "tables" ||
        args.extract_mode === "items" ||
        args.extract_mode === "forms" ||
        args.extract_mode === "links"
          ? args.extract_mode
          : "auto",
      tabMatch: pickStr(args.tab_match, args.tabMatch),
      tabId: pickStr(args.tab_id, args.tabId),
      query: pickStr(args.query),
      autoplay: Boolean(args.autoplay),
      script: pickStr(args.script, args.code, args.js, args.expression),
      steps: Array.isArray(args.steps) ? (args.steps as CdpBatchStep[]) : undefined,
      beforeTabIds,
      timeoutMs: parsedTimeout,
      urlContains: pickStr(args.url_contains, args.urlContains),
      urlNotContains: pickStr(args.url_not_contains, args.urlNotContains),
      textContains: pickStr(
        args.text_contains,
        args.textContains,
        args.wait_for_text,
        args.expected_text,
        args.contains,
        action === "wait_for" ? args.text : undefined
      ),
      signal: context.request.signal,
    };

    const startedAt = Date.now();
    const res = await executeBuiltInBrowserAction(params);
    const durationMs = Math.max(0, Date.now() - startedAt);
    toolTurn.virtualBrowserTotal = (toolTurn.virtualBrowserTotal ?? 0) + 1;
    if (!res.ok) {
      toolTurn.virtualBrowserFailed = (toolTurn.virtualBrowserFailed ?? 0) + 1;
    }

    const safeLabel = redactSecrets(label, context.knownSecrets).slice(0, 120);
    const safeUrl = res.url ? redactSecrets(res.url, context.knownSecrets).slice(0, 220) : undefined;
    const safeError = !res.ok && res.error ? redactSecrets(res.error, context.knownSecrets).slice(0, 200) : undefined;
    const vbItem: import("@/lib/types").VirtualBrowserToolItem = {
      id: `vb_${call.id}`,
      kind: "virtual_browser",
      action,
      label: safeLabel,
      ...(safeUrl ? { url: safeUrl } : {}),
      ...(res.title ? { title: res.title.slice(0, 120) } : {}),
      status: res.pausedForUser ? "paused" : res.ok ? "executed" : "error",
      durationMs,
      ...(safeError ? { error: safeError } : {}),
    };
    collectedToolItems.push(vbItem);
    send("virtual_browser_item", vbItem);
    send("tool_call", {
      id: vbItem.id,
      name: "virtual_browser",
      path: label,
      status: res.pausedForUser ? "paused" : res.ok ? "done" : "error",
    });

    if (res.ok && res.screenshotDataUrl) {
      const hostLabel = (() => {
        try {
          return res.url ? new URL(res.url).hostname : "";
        } catch {
          return "";
        }
      })();
      const previewItem: import("@/lib/types").ImagePreviewItem = {
        id: `vb_shot_${call.id}`,
        kind: "image_preview",
        title: res.title?.trim() || "Built-in Browser viewport",
        subtitle: hostLabel ? `Built-in Browser · ${hostLabel}` : "Built-in Browser",
        dataUrl: res.screenshotDataUrl,
        width: 1280,
        height: 800,
        capturedAt: new Date().toISOString(),
      };
      collectedToolItems.push(previewItem);
      send("image_preview", previewItem);
      if (turnDirectVisionImages.length < 4) {
        turnDirectVisionImages.push({
          label: previewItem.title,
          dataUrl: res.screenshotDataUrl,
        });
      }
    }

    // Never bloat tool output JSON with raw base64 image data
    const { screenshotDataUrl: _omit, ...leanRes } = res;
    void _omit;

    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ...leanRes,
        ...(res.screenshotDataUrl ? { displayedScreenshotInChat: true } : {}),
      }),
    });
  } finally {
    unsubscribe();
  }
}
