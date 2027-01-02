import "server-only";

import { ISOLATED_CDP_PORT } from "./browser-catalog";
import { cdpBatchActions } from "./batch";
import {
  executeBatchInspectUrls,
  executeExpandSections,
  executeSmartBoundedScroll,
} from "./built-in-browser-batch";
import { executeBuiltInWaitFor } from "./built-in-browser-wait";
import {
  captureActiveBuiltInScreenshot,
  captureCompactBuiltInDigest,
  capturePostActionSnapshot,
  clickBuiltInByCoordinates,
  detectSensitiveBrowserPage,
  enrichBuiltInActionResult,
  executeBuiltInOpenOrNavigate,
  inspectBuiltInPageDom,
  isIndexedCacheFresh,
  resolveBuiltInTargetTab,
} from "./built-in-browser-helpers";
import { cdpClickText, cdpEvalJs } from "./dom-actions";
import { cdpPressKey, cdpTypeText } from "./dom-input";
import {
  connectIsolatedBrowser,
  getVirtualBrowserSnapshot,
  selectMirrorTab,
} from "./live-mirror";
import {
  getLiveMirrorInternalState,
  isManualControlPaused,
  reportAiBrowserActivity,
  setMirrorControlMode,
} from "./live-mirror-state";
import { cdpExtractPageContent } from "./page-extract";
import { cdpCheckPageHealth } from "./page-health";
import { getCdpStatus } from "./pool";
import { cdpSearchYouTube } from "./youtube";
import type { CdpBatchStep } from "./types";

export type BuiltInBrowserAction =
  | "open"
  | "navigate"
  | "inspect"
  | "click"
  | "type"
  | "press_key"
  | "scroll"
  | "extract"
  | "screenshot"
  | "check_health"
  | "list_tabs"
  | "select_tab"
  | "search_youtube"
  | "eval_js"
  | "batch"
  | "batch_inspect_urls"
  | "expand_sections"
  | "wait_for";

export interface BuiltInBrowserParams {
  action: BuiltInBrowserAction;
  url?: string;
  urls?: string[];
  openNewTab?: boolean;
  index?: number;
  elementName?: string;
  selector?: string;
  button?: "left" | "right" | "double";
  text?: string;
  clearFirst?: boolean;
  pressEnter?: boolean;
  keys?: string;
  direction?: "up" | "down";
  amount?: number;
  search?: string;
  extractMode?: "auto" | "article" | "tables" | "items" | "forms" | "links";
  tabMatch?: string;
  tabId?: string;
  query?: string;
  autoplay?: boolean;
  script?: string;
  steps?: CdpBatchStep[];
  beforeTabIds?: string[];
  timeoutMs?: number;
  urlContains?: string;
  urlNotContains?: string;
  textContains?: string;
  signal?: AbortSignal;
}

export interface BuiltInBrowserExecutionResult {
  ok: boolean;
  action: BuiltInBrowserAction;
  port: number;
  url?: string;
  title?: string;
  detail?: string;
  error?: string;
  pageText?: string;
  pausedForUser?: boolean;
  pauseReason?: "payment" | "captcha" | "manual";
  screenshotDataUrl?: string;
  elementsSummary?: string;
  indexedElements?: Array<{
    index: number;
    type: string;
    name: string;
    x: number;
    y: number;
    editable?: boolean;
  }>;
  tabs?: Array<{ id: string; title: string; url: string; active: boolean }>;
  data?: unknown;
}

const GLOBAL_INDEXED_ELEMENTS_KEY = "__bitterBuiltInBrowserIndexedElements__";

interface CachedIndexedElement {
  index: number;
  name: string;
  type: string;
  x: number;
  y: number;
  viewportWidth: number;
  viewportHeight: number;
  tabUrl: string;
  cachedAt: number;
}

function getIndexedElementsCache(): CachedIndexedElement[] {
  const g = globalThis as unknown as Record<string, CachedIndexedElement[] | undefined>;
  if (!g[GLOBAL_INDEXED_ELEMENTS_KEY]) g[GLOBAL_INDEXED_ELEMENTS_KEY] = [];
  return g[GLOBAL_INDEXED_ELEMENTS_KEY]!;
}

function setIndexedElementsCache(items: CachedIndexedElement[]): void {
  const g = globalThis as unknown as Record<string, CachedIndexedElement[] | undefined>;
  g[GLOBAL_INDEXED_ELEMENTS_KEY] = items;
}

export { detectSensitiveBrowserPage };

/**
 * Ensures Bitter AI's sandboxed Built-in Browser (CDP port 9229) is live and adopted
 * without ever hijacking the user's external browser on port 9222.
 */
export async function ensureBuiltInBrowserReady(waitMs = 4_800): Promise<{
  ok: boolean;
  port: number;
  error?: string;
}> {
  const st = getLiveMirrorInternalState();
  const isNative = process.env.BITTER_NATIVE_BROWSER === "1";

  const cachedStatus = await getCdpStatus(ISOLATED_CDP_PORT, false);
  const immediate = cachedStatus.connected ? cachedStatus : await getCdpStatus(ISOLATED_CDP_PORT, true);
  if (immediate.connected) {
    st.explicitlyDisconnected = false;
    st.mode = "isolated";
    st.port = ISOLATED_CDP_PORT;
    st.browserId = "isolated";
    st.browserName = "Bitter Browser";
    return { ok: true, port: ISOLATED_CDP_PORT };
  }

  if (isNative) {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 180));
      const probe = await getCdpStatus(ISOLATED_CDP_PORT, true);
      if (probe.connected) {
        st.explicitlyDisconnected = false;
        st.mode = "isolated";
        st.port = ISOLATED_CDP_PORT;
        st.browserId = "isolated";
        st.browserName = "Bitter Browser";
        return { ok: true, port: ISOLATED_CDP_PORT };
      }
    }
    return {
      ok: false,
      port: ISOLATED_CDP_PORT,
      error:
        "Built-in Chromium debug port (9229) did not come online in time. Keep the Browser panel open and try again.",
    };
  }

  const started = await connectIsolatedBrowser();
  if (started.ok) {
    return { ok: true, port: ISOLATED_CDP_PORT };
  }
  return {
    ok: false,
    port: ISOLATED_CDP_PORT,
    error: started.error || "Failed to launch Built-in Virtual Browser.",
  };
}

const resolveTargetTab = resolveBuiltInTargetTab;
const captureCompactPageDigest = captureCompactBuiltInDigest;
const captureActiveTabScreenshot = captureActiveBuiltInScreenshot;
const clickByExactCoordinates = clickBuiltInByCoordinates;
const inspectBuiltInPage = (port: number, search?: string, tabMatch?: string) =>
  inspectBuiltInPageDom(port, setIndexedElementsCache, search, tabMatch);

const enrichWithPostActionSnapshot = (
  base: BuiltInBrowserExecutionResult,
  port: number,
  opts?: { tabMatch?: string; maxElements?: number; settleMs?: number }
) => enrichBuiltInActionResult(base, port, setIndexedElementsCache, opts);

export async function executeBuiltInBrowserAction(
  params: BuiltInBrowserParams
): Promise<BuiltInBrowserExecutionResult> {
  const ready = await ensureBuiltInBrowserReady();
  if (!ready.ok) {
    return {
      ok: false,
      action: params.action,
      port: ready.port,
      error: ready.error,
    };
  }
  const port = ready.port;

  const isNavLike =
    params.action === "navigate" ||
    params.action === "batch_inspect_urls" ||
    (params.action === "open" && Boolean(params.url?.trim()));
  const isMutating =
    isNavLike ||
    params.action === "click" ||
    params.action === "type" ||
    params.action === "press_key" ||
    params.action === "scroll" ||
    params.action === "expand_sections" ||
    params.action === "search_youtube" ||
    params.action === "eval_js" ||
    params.action === "batch";

  if (isManualControlPaused() && isMutating) {
    return {
      ok: false,
      action: params.action,
      port,
      pausedForUser: true,
      pauseReason: "manual",
      error:
        "Built-in Browser is paused under manual user control. Ask the user to click Resume AI when ready.",
    };
  }

  // Guard mutating DOM actions if the currently active tab is a payment/checkout or CAPTCHA page
  if (isMutating && !isNavLike) {
    const activeTab = await resolveTargetTab(port, params.tabMatch);
    if (activeTab) {
      const activeSensitive = detectSensitiveBrowserPage({
        url: activeTab.url,
        title: activeTab.title,
      });
      if (activeSensitive.sensitive) {
        setMirrorControlMode("manual");
        return {
          ok: false,
          action: params.action,
          port,
          url: activeTab.url,
          title: activeTab.title,
          pausedForUser: true,
          pauseReason: activeSensitive.reason,
          error: activeSensitive.message,
        };
      }
    }
  }

  switch (params.action) {
    case "open":
    case "navigate":
      return executeBuiltInOpenOrNavigate({
        action: params.action,
        port,
        url: params.url,
        openNewTab: params.openNewTab,
        tabMatch: params.tabMatch,
        beforeTabIds: params.beforeTabIds,
        setIndexedCache: setIndexedElementsCache,
      });

    case "list_tabs": {
      const snap = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
      return {
        ok: true,
        action: "list_tabs",
        port,
        tabs: snap.tabs,
        detail: `${snap.tabs.length} tab(s) open in Built-in Browser.`,
      };
    }

    case "select_tab": {
      let targetTabId = params.tabId;
      if (!targetTabId && params.tabMatch) {
        const snap = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: false });
        const q = params.tabMatch.trim().toLowerCase();
        const found = snap.tabs.find(
          (t) => t.title.toLowerCase().includes(q) || t.url.toLowerCase().includes(q) || t.id === params.tabMatch
        );
        if (found) targetTabId = found.id;
      }
      if (!targetTabId) {
        return { ok: false, action: "select_tab", port, error: "tab_id or matching tab_match is required." };
      }
      const sel = await selectMirrorTab(targetTabId);
      return {
        ok: sel.ok,
        action: "select_tab",
        port,
        detail: sel.ok ? `Switched active Built-in Browser tab to ${targetTabId}.` : undefined,
        error: sel.error,
      };
    }

    case "inspect":
      return inspectBuiltInPage(port, params.search, params.tabMatch);

    case "screenshot":
      return captureActiveTabScreenshot(port, params.tabMatch);

    case "click": {
      if (typeof params.index === "number" && params.index >= 1) {
        const cached = getIndexedElementsCache().find((e) => e.index === params.index);
        if (cached) {
          const activeTab = await resolveTargetTab(port, params.tabMatch);
          if (isIndexedCacheFresh(cached, activeTab?.url)) {
            const clicked = await clickByExactCoordinates(
              port,
              cached.x,
              cached.y,
              params.button || "left",
              `#${cached.index} ${cached.name}`,
              params.tabMatch,
              { width: cached.viewportWidth, height: cached.viewportHeight }
            );
            return enrichWithPostActionSnapshot(clicked, port, { tabMatch: params.tabMatch, maxElements: 20, settleMs: 140 });
          }
          if (!params.elementName && !params.selector) {
            const refreshed = await capturePostActionSnapshot(port, setIndexedElementsCache, { tabMatch: params.tabMatch, maxElements: 20 });
            return {
              ok: false,
              action: "click",
              port,
              url: refreshed?.url || activeTab?.url,
              title: refreshed?.title || activeTab?.title,
              ...(refreshed?.pageText ? { pageText: refreshed.pageText } : {}),
              ...(refreshed?.elementsSummary ? { elementsSummary: refreshed.elementsSummary } : {}),
              error: `Indexed element #${params.index} is stale (page changed or cache expired). Fresh elements [1..${refreshed?.indexedElements.length ?? 0}] are included above — click using the updated index or element_name.`,
            };
          }
        }
      }
      if (!params.elementName && !params.selector) {
        const refreshed = await capturePostActionSnapshot(port, setIndexedElementsCache, { tabMatch: params.tabMatch, maxElements: 20 });
        return {
          ok: false,
          action: "click",
          port,
          url: refreshed?.url,
          title: refreshed?.title,
          ...(refreshed?.pageText ? { pageText: refreshed.pageText } : {}),
          ...(refreshed?.elementsSummary ? { elementsSummary: refreshed.elementsSummary } : {}),
          error:
            typeof params.index === "number"
              ? `Indexed element #${params.index} was not found in the active snapshot. Fresh elements [1..${refreshed?.indexedElements.length ?? 0}] are included above — click using one of those indices or element_name.`
              : `click requires index, element_name, or selector. Fresh elements [1..${refreshed?.indexedElements.length ?? 0}] are included above.`,
        };
      }
      const res = await cdpClickText(
        params.elementName || "",
        params.tabMatch,
        params.selector,
        params.button || "left",
        port
      );
      return enrichWithPostActionSnapshot(
        { ok: res.ok, action: "click", port, url: res.url, title: res.title, detail: res.detail, error: res.error },
        port,
        { tabMatch: params.tabMatch, maxElements: 20 }
      );
    }

    case "type": {
      let elementName = params.elementName;
      if (typeof params.index === "number" && params.index >= 1) {
        const cached = getIndexedElementsCache().find((e) => e.index === params.index);
        const activeTab = cached ? await resolveTargetTab(port, params.tabMatch) : null;
        if (cached && isIndexedCacheFresh(cached, activeTab?.url)) {
          await clickByExactCoordinates(
            port,
            cached.x,
            cached.y,
            "left",
            `#${cached.index} ${cached.name}`,
            params.tabMatch,
            { width: cached.viewportWidth, height: cached.viewportHeight }
          );
          if (!elementName) elementName = cached.name;
        }
      }
      const res = await cdpTypeText(
        params.text ?? "",
        {
          elementName,
          selector: params.selector,
          clearFirst: params.clearFirst,
          pressEnter: params.pressEnter,
          tabMatch: params.tabMatch,
        },
        port
      );
      return enrichWithPostActionSnapshot(
        { ok: res.ok, action: "type", port, url: res.url, title: res.title, detail: res.detail, error: res.error },
        port,
        { tabMatch: params.tabMatch, maxElements: 16, settleMs: params.pressEnter ? 140 : 0 }
      );
    }

    case "press_key": {
      if (!params.keys) {
        return { ok: false, action: "press_key", port, error: "keys is required." };
      }
      const res = await cdpPressKey(params.keys, params.tabMatch, port);
      return enrichWithPostActionSnapshot(
        { ok: res.ok, action: "press_key", port, url: res.url, title: res.title, detail: res.detail, error: res.error },
        port,
        { tabMatch: params.tabMatch, maxElements: 16 }
      );
    }

    case "scroll": {
      const scrolled = await executeSmartBoundedScroll({
        port,
        direction: params.direction || "down",
        amount: params.amount ?? 5,
        tabMatch: params.tabMatch,
        resolveTargetTab,
      });
      return enrichWithPostActionSnapshot(scrolled, port, { tabMatch: params.tabMatch, maxElements: 18 });
    }

    case "extract": {
      reportAiBrowserActivity({ status: "Analyzing", targetLabel: "Extracting page content" });
      const res = await cdpExtractPageContent(
        {
          tabMatch: params.tabMatch,
          selector: params.selector,
          mode: params.extractMode || "auto",
        },
        port
      );
      return {
        ok: res.ok,
        action: "extract",
        port,
        url: res.url,
        title: res.title,
        detail: res.detail,
        data: res.data,
        error: res.error,
      };
    }

    case "check_health": {
      reportAiBrowserActivity({ status: "Analyzing", targetLabel: "Checking page health" });
      const res = await cdpCheckPageHealth(params.tabMatch, port);
      return {
        ok: res.ok,
        action: "check_health",
        port,
        url: res.url,
        title: res.title,
        detail: res.detail,
        data: res.data,
        error: res.error,
      };
    }

    case "search_youtube": {
      const q = (params.query || params.text || "").trim();
      if (!q) return { ok: false, action: "search_youtube", port, error: "query is required." };
      const res = await cdpSearchYouTube(q, Boolean(params.autoplay), params.tabMatch || "youtube", port);
      return { ok: res.ok, action: "search_youtube", port, url: res.url, title: res.title, detail: res.detail, error: res.error };
    }

    case "eval_js": {
      if (!params.script) return { ok: false, action: "eval_js", port, error: "script is required." };
      const res = await cdpEvalJs(params.script, params.tabMatch, port);
      return { ok: res.ok, action: "eval_js", port, url: res.url, title: res.title, detail: res.detail, data: res.data, error: res.error };
    }

    case "batch": {
      if (!params.steps || params.steps.length === 0) {
        return { ok: false, action: "batch", port, error: "steps array is required." };
      }
      const res = await cdpBatchActions(params.steps, params.tabMatch, port);
      return enrichWithPostActionSnapshot(
        { ok: res.ok, action: "batch", port, url: res.url, title: res.title, detail: res.detail, data: res.data, error: res.error },
        port,
        { tabMatch: params.tabMatch, maxElements: 20 }
      );
    }

    case "batch_inspect_urls": {
      return executeBatchInspectUrls({
        port,
        urls: params.urls ?? [],
        tabMatch: params.tabMatch,
        resolveTargetTab,
        captureCompactPageDigest,
      });
    }

    case "expand_sections": {
      return executeExpandSections({
        port,
        tabMatch: params.tabMatch,
        resolveTargetTab,
        captureCompactPageDigest,
      });
    }

    case "wait_for": {
      const waited = await executeBuiltInWaitFor({
        port,
        timeoutMs: params.timeoutMs,
        urlContains: params.urlContains,
        urlNotContains: params.urlNotContains,
        textContains: params.textContains,
        selector: params.selector,
        tabMatch: params.tabMatch,
        signal: params.signal,
        resolveTargetTab,
        captureCompactPageDigest,
      });
      return enrichWithPostActionSnapshot(waited, port, { tabMatch: params.tabMatch, maxElements: 20 });
    }
  }
}
