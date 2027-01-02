import "server-only";

import { detectSensitiveBrowserPage } from "./built-in-browser-helpers";
import { isManualControlPaused, reportAiBrowserActivity, setMirrorControlMode } from "./live-mirror-state";
import { CdpSession } from "./session";
import type { CdpTabInfo } from "./types";

export interface WaitDigestLike {
  url?: string;
  title?: string;
  textSample: string;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function executeBuiltInWaitFor(params: {
  port: number;
  timeoutMs?: number;
  urlContains?: string;
  urlNotContains?: string;
  textContains?: string;
  selector?: string;
  tabMatch?: string;
  signal?: AbortSignal;
  resolveTargetTab: (port: number, tabMatch?: string) => Promise<CdpTabInfo | null>;
  captureCompactPageDigest: (
    port: number,
    opts?: { tabMatch?: string; wsUrl?: string; waitIfLoading?: boolean }
  ) => Promise<WaitDigestLike | null>;
}) {
  const {
    port,
    urlContains,
    urlNotContains,
    textContains,
    selector,
    tabMatch,
    signal,
    resolveTargetTab,
    captureCompactPageDigest,
  } = params;
  const hasCondition = Boolean(
    urlContains?.trim() || urlNotContains?.trim() || textContains?.trim() || selector?.trim()
  );
  const defaultTimeout = hasCondition ? 15_000 : 3_000;
  const maxWaitMs = Math.min(45_000, Math.max(500, Math.round(params.timeoutMs ?? defaultTimeout)));
  const startedAt = Date.now();
  const deadline = startedAt + maxWaitMs;
  const conditionLabel =
    [
      urlContains?.trim() ? `url includes "${urlContains.trim().slice(0, 32)}"` : "",
      urlNotContains?.trim() ? `url leaves "${urlNotContains.trim().slice(0, 32)}"` : "",
      textContains?.trim() ? `text includes "${textContains.trim().slice(0, 32)}"` : "",
      selector?.trim() ? `selector "${selector.trim().slice(0, 32)}"` : "",
    ]
      .filter(Boolean)
      .join(" & ") || `${(maxWaitMs / 1000).toFixed(1)}s`;

  let lastUrl = "";
  let lastTitle = "";
  let lastText = "";

  while (true) {
    if (signal?.aborted) {
      return {
        ok: false,
        action: "wait_for" as const,
        port,
        url: lastUrl || undefined,
        title: lastTitle || undefined,
        error: "Wait cancelled because turn was aborted.",
      };
    }
    if (isManualControlPaused()) {
      return {
        ok: false,
        action: "wait_for" as const,
        port,
        url: lastUrl || undefined,
        title: lastTitle || undefined,
        pausedForUser: true,
        pauseReason: "manual" as const,
        error: "Built-in Browser is paused under manual user control.",
      };
    }

    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    reportAiBrowserActivity({
      status: "Analyzing",
      targetLabel: `Waiting (${elapsedSec}s): ${conditionLabel.slice(0, 48)}`,
    });

    const tab = await resolveTargetTab(port, tabMatch);
    const digest = await captureCompactPageDigest(port, {
      wsUrl: tab?.webSocketDebuggerUrl,
      tabMatch,
    });
    lastUrl = digest?.url || tab?.url || lastUrl;
    lastTitle = digest?.title || tab?.title || lastTitle;
    lastText = digest?.textSample ?? lastText;

    const sensitive = detectSensitiveBrowserPage({
      url: lastUrl,
      title: lastTitle,
      textSample: lastText,
    });
    if (sensitive.sensitive) {
      setMirrorControlMode("manual");
      return {
        ok: false,
        action: "wait_for" as const,
        port,
        url: lastUrl || undefined,
        title: lastTitle || undefined,
        pausedForUser: true,
        pauseReason: sensitive.reason,
        error: sensitive.message,
      };
    }

    if (hasCondition) {
      let matched = true;
      const lowerUrl = lastUrl.toLowerCase();
      const lowerText = lastText.toLowerCase();
      if (urlContains?.trim() && !lowerUrl.includes(urlContains.trim().toLowerCase())) {
        matched = false;
      }
      if (matched && urlNotContains?.trim() && lowerUrl.includes(urlNotContains.trim().toLowerCase())) {
        matched = false;
      }
      if (matched && textContains?.trim() && !lowerText.includes(textContains.trim().toLowerCase())) {
        matched = false;
      }
      if (matched && selector?.trim() && tab?.webSocketDebuggerUrl) {
        try {
          const session = await CdpSession.acquire(tab.webSocketDebuggerUrl, 2_500);
          const selFound = await session.evalJson<boolean>(
            `Boolean(document.querySelector(${JSON.stringify(selector.trim())}))`,
            1_500
          );
          if (!selFound) matched = false;
        } catch {
          matched = false;
        }
      }
      if (matched) {
        const waitedMs = Date.now() - startedAt;
        return {
          ok: true,
          action: "wait_for" as const,
          port,
          url: lastUrl || undefined,
          title: lastTitle || undefined,
          ...(lastText ? { pageText: lastText } : {}),
          data: { matched: true, timedOut: false, waitedMs, condition: conditionLabel },
          detail: `Condition met after ${(waitedMs / 1000).toFixed(1)}s (${conditionLabel}).`,
        };
      }
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const waitedMs = Date.now() - startedAt;
      return {
        ok: true,
        action: "wait_for" as const,
        port,
        url: lastUrl || undefined,
        title: lastTitle || undefined,
        ...(lastText ? { pageText: lastText } : {}),
        data: { matched: !hasCondition, timedOut: hasCondition, waitedMs, condition: conditionLabel },
        detail: hasCondition
          ? `Waited ${(waitedMs / 1000).toFixed(1)}s without matching (${conditionLabel}). Inspect the current pageText/URL and continue or wait again.`
          : `Waited ${(waitedMs / 1000).toFixed(1)}s cleanly; current page state captured.`,
      };
    }

    const stillRunning = await abortableSleep(Math.min(400, remaining), signal);
    if (!stillRunning) {
      return {
        ok: false,
        action: "wait_for" as const,
        port,
        url: lastUrl || undefined,
        title: lastTitle || undefined,
        error: "Wait cancelled because turn was aborted.",
      };
    }
  }
}
