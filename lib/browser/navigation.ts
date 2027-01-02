import "server-only";

import {
  getActiveBrowserCdpPort,
  getLiveMirrorInternalState,
  isManualControlPaused,
  reportAiBrowserActivity,
} from "./live-mirror-state";
import {
  fetchCdpHttp,
  invalidateCdpTabsCache,
  listCdpPageTabs,
  normalizeCdpWsUrl,
  normalizeHttpUrl,
  pickBestTab,
  sleep,
} from "./pool";
import { CdpSession } from "./session";
import { type CdpActionResult } from "./types";

async function tryCreateNewTabHttp(url: string, port: number): Promise<CdpActionResult | null> {
  try {
    const created = await fetchCdpHttp(port, `/json/new?${encodeURIComponent(url)}`, {
      method: "PUT",
      timeoutMs: 2_500,
    });
    if (!created || !created.ok) return null;
    invalidateCdpTabsCache(port);
    const info = (await created.json()) as {
      id?: string;
      title?: string;
      url?: string;
      webSocketDebuggerUrl?: string;
    };
    const mirrorState = getLiveMirrorInternalState();
    if (info.id) mirrorState.activeTabId = info.id;
    const normalizedWsUrl = info.webSocketDebuggerUrl
      ? normalizeCdpWsUrl(info.webSocketDebuggerUrl)
      : "";
    if (normalizedWsUrl) {
      mirrorState.activeTabWsUrl = normalizedWsUrl;
      try {
        const sess = await CdpSession.acquire(normalizedWsUrl, 3_000);
        await sess.send("Page.bringToFront", {}, 1_200).catch(() => {});
        const settled = await waitForNavigationSettle(sess, "about:blank", info.title || "", url);
        return {
          ok: true,
          method: "cdp_background_new_tab",
          verifiedChanged: true,
          url: settled.href || info.url || url,
          title: settled.title || info.title || url,
          detail: `Opened new background tab at ${settled.href || info.url || url}`,
        };
      } catch {
        // Fall through with initial metadata if newly created tab context is still initializing
      }
    }
    return {
      ok: true,
      method: "cdp_background_new_tab",
      verifiedChanged: true,
      url: info.url || url,
      title: info.title || url,
      detail: `Opened new background tab at ${info.url || url}`,
    };
  } catch {
    return null;
  }
}

function normalizeComparableUrl(raw: string): string {
  return (raw || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:www\.)?/, "")
    .replace(/\/+$/, "");
}

async function waitForNavigationSettle(
  session: CdpSession,
  beforeUrl: string,
  beforeTitle: string,
  targetUrl?: string
): Promise<{ href: string; title: string }> {
  let finalState = { href: beforeUrl, title: beforeTitle };
  const targetNorm = targetUrl ? normalizeComparableUrl(targetUrl) : "";
  const beforeNorm = normalizeComparableUrl(beforeUrl);
  const isSameUrlNav = Boolean(targetNorm && beforeNorm && targetNorm === beforeNorm);
  for (let i = 0; i < 25; i++) {
    await sleep(90);
    try {
      const state = await session.evalJson<{ href: string; title: string; readyState: string }>(
        `({ href: location.href, title: document.title, readyState: document.readyState })`
      );
      if (state?.href) {
        finalState = { href: state.href, title: state.title };
        if (state.href !== beforeUrl && state.readyState !== "loading") break;
        if (
          i >= 2 &&
          state.readyState === "complete" &&
          (isSameUrlNav || (targetNorm && normalizeComparableUrl(state.href).includes(targetNorm)))
        ) {
          break;
        }
      }
    } catch {
      // Cross-origin navigation destroys the old execution context mid-transition; retry next poll
    }
  }
  return finalState;
}

export async function cdpNavigate(
  rawUrl: string,
  tabMatch?: string,
  openNewTab = false,
  port = getActiveBrowserCdpPort()
): Promise<CdpActionResult> {
  if (isManualControlPaused()) {
    return {
      ok: false,
      method: "cdp_navigate",
      error: "Virtual Browser is under manual user control. Click Resume AI before continuing browser automation.",
    };
  }
  const url = normalizeHttpUrl(rawUrl);
  if (!url) {
    return {
      ok: false,
      method: "cdp_navigate",
      error: "Only valid http:// and https:// URLs are allowed for browser navigation.",
    };
  }
  reportAiBrowserActivity({ status: "Controlling", targetLabel: url });

  if (openNewTab) {
    const created = await tryCreateNewTabHttp(url, port);
    if (created) return created;
  }

  const tabs = await listCdpPageTabs(port);
  const mirrorState = getLiveMirrorInternalState();
  const tab =
    (tabMatch ? pickBestTab(tabs, tabMatch) : null) ??
    (mirrorState.activeTabId ? tabs.find((t) => t.id === mirrorState.activeTabId) : null) ??
    pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_navigate",
      error: `No active browser tab found on CDP port ${port}.`,
    };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    if (openNewTab) {
      const targetRes = await session.send("Target.createTarget", { url });
      invalidateCdpTabsCache(port);
      const newTargetId = typeof targetRes.targetId === "string" ? targetRes.targetId : "";
      if (newTargetId) {
        mirrorState.activeTabId = newTargetId;
        const freshTabs = await listCdpPageTabs(port, true);
        const createdTab = freshTabs.find((t) => t.id === newTargetId);
        if (createdTab?.webSocketDebuggerUrl) {
          mirrorState.activeTabWsUrl = createdTab.webSocketDebuggerUrl;
        }
      }
      return {
        ok: true,
        method: "cdp_background_new_tab",
        verifiedChanged: true,
        url,
        title: url,
        detail: `Opened new background tab at ${url}`,
      };
    }

    mirrorState.activeTabId = tab.id;
    mirrorState.activeTabWsUrl = tab.webSocketDebuggerUrl;
    const beforeUrl = tab.url;
    await session.send("Page.bringToFront", {}, 1_200).catch(() => {});
    await session.send("Page.enable");
    await session.send("Page.navigate", { url });
    const finalState = await waitForNavigationSettle(session, beforeUrl, tab.title, url);
    invalidateCdpTabsCache(port);

    const verifiedChanged =
      finalState.href.toLowerCase() !== beforeUrl.toLowerCase() ||
      finalState.href
        .toLowerCase()
        .includes(url.toLowerCase().replace(/^https?:\/\/(www\.)?/, ""));

    return {
      ok: verifiedChanged,
      method: "cdp_background_navigate",
      verifiedChanged,
      url: finalState.href,
      title: finalState.title,
      detail: verifiedChanged
        ? `Navigated tab in background to ${finalState.href} ("${finalState.title}")`
        : `Navigation command sent, but tab remained at ${finalState.href}`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_background_navigate",
      error: err instanceof Error ? err.message : "CDP navigation failed",
    };
  }
}

export async function cdpControlVideo(
  mediaAction: "play" | "pause" | "play_pause" | "mute" | "next" | "previous",
  tabMatch = "youtube",
  port = getActiveBrowserCdpPort()
): Promise<CdpActionResult> {
  if (isManualControlPaused()) {
    return {
      ok: false,
      method: "cdp_video_control",
      error: "Virtual Browser is under manual user control. Click Resume AI before continuing browser automation.",
    };
  }
  const tabs = await listCdpPageTabs(port);
  const tab = pickBestTab(tabs, tabMatch);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_video_control",
      error: `No matching browser tab found on CDP port ${port}.`,
    };
  }
  reportAiBrowserActivity({ status: "Controlling", targetLabel: mediaAction });

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const res = await session.evalJson<{
      found: boolean;
      paused: boolean;
      currentTime: number;
      duration: number;
      muted: boolean;
      title: string;
      href: string;
      actionNote: string;
    }>(`(async () => {
      const act = ${JSON.stringify(mediaAction)};
      if (act === 'next') {
        const nextBtn = document.querySelector('.ytp-next-button');
        if (nextBtn) { nextBtn.click(); }
      } else if (act === 'previous') {
        history.back();
      }
      const v = document.querySelector('video');
      if (!v) {
        return { found: false, paused: true, currentTime: 0, duration: 0, muted: false, title: document.title, href: location.href, actionNote: 'No <video> element found on page' };
      }
      if (act === 'play') {
        try { await v.play(); } catch {}
      } else if (act === 'pause') {
        v.pause();
      } else if (act === 'play_pause') {
        if (v.paused) { try { await v.play(); } catch {} }
        else { v.pause(); }
      } else if (act === 'mute') {
        v.muted = !v.muted;
      }
      return {
        found: true,
        paused: v.paused,
        currentTime: Math.round(v.currentTime || 0),
        duration: Math.round(v.duration || 0),
        muted: Boolean(v.muted),
        title: document.title,
        href: location.href,
        actionNote: v.paused ? 'Video is now PAUSED' : 'Video is now PLAYING'
      };
    })()`);

    if (!res?.found) {
      return {
        ok: false,
        method: "cdp_video_control",
        url: res?.href,
        title: res?.title,
        error: res?.actionNote || "No <video> element found on the active tab.",
      };
    }

    return {
      ok: true,
      method: "cdp_background_video",
      verifiedChanged: true,
      url: res.href,
      title: res.title,
      videoState: {
        paused: res.paused,
        currentTime: res.currentTime,
        duration: res.duration,
        muted: res.muted,
      },
      detail: `${res.actionNote} (${res.currentTime}s / ${res.duration}s) on "${res.title}" purely in background`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_video_control",
      error: err instanceof Error ? err.message : "CDP video control failed",
    };
  }
}
