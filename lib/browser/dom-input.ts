import "server-only";

import { pushCdpAiCursor } from "./ai-cursor-cdp";
import { findAndScrollTargetInSession } from "./dom-actions";
import {
  getActiveBrowserCdpPort,
  getLiveMirrorInternalState,
  isManualControlPaused,
  reportAiBrowserActivity,
} from "./live-mirror-state";
import { listCdpPageTabs, pickBestTab, sleep } from "./pool";
import { CdpSession } from "./session";
import { type CdpActionResult } from "./types";

async function focusTypeTarget(
  session: CdpSession,
  tabTitle: string,
  opts: { elementName?: string; selector?: string }
): Promise<{ ok: true; label: string } | { ok: false; result: CdpActionResult }> {
  if (!opts.elementName && !opts.selector) {
    return { ok: true, label: "focused element" };
  }
  const found = await findAndScrollTargetInSession(session, {
    elementName: opts.elementName,
    selector: opts.selector,
    preferEditable: true,
  });
  if (!found?.found || found.x === undefined || found.y === undefined) {
    return {
      ok: false,
      result: {
        ok: false,
        method: "cdp_background_type",
        url: found?.href,
        title: found?.title,
        error: `No input/editable element matching "${opts.selector || opts.elementName}" found on "${found?.title || tabTitle}".`,
      },
    };
  }
  reportAiBrowserActivity({ status: "Typing", x: found.x, y: found.y, targetLabel: found.matchedText });
  await pushCdpAiCursor(session, {
    status: "Typing",
    x: found.x,
    y: found.y,
    targetLabel: found.matchedText,
    ripple: true,
  });
  await sleep(75);
  await session.dispatchMouseClick(found.x, found.y, "left");
  await sleep(30);
  return { ok: true, label: `"${found.matchedText}"` };
}

export async function cdpTypeText(
  text: string,
  opts: {
    elementName?: string;
    selector?: string;
    clearFirst?: boolean;
    pressEnter?: boolean;
    tabMatch?: string;
  } = {},
  port = getActiveBrowserCdpPort()
): Promise<CdpActionResult> {
  if (isManualControlPaused()) {
    return {
      ok: false,
      method: "cdp_background_type",
      error: "Virtual Browser is under manual user control. Click Resume AI before continuing browser automation.",
    };
  }
  let tabs = await listCdpPageTabs(port, false);
  if (tabs.length === 0) tabs = await listCdpPageTabs(port, true);
  const tab = pickBestTab(tabs, opts.tabMatch, getLiveMirrorInternalState().activeTabId);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_background_type", error: `No active browser tab found on CDP port ${port}.` };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    reportAiBrowserActivity({ status: "Typing", targetLabel: opts.elementName || opts.selector });
    const focusRes = await focusTypeTarget(session, tab.title, opts);
    if (!focusRes.ok) return focusRes.result;

    const shouldClear = opts.clearFirst ?? Boolean(opts.elementName || opts.selector);
    if (shouldClear) {
      await session.dispatchKeyCombo("ctrl+a");
      await sleep(10);
      await session.dispatchKeyCombo("Backspace");
      await sleep(10);
    }

    if (text.length > 0) await session.send("Input.insertText", { text });
    if (opts.pressEnter) {
      await sleep(15);
      await session.dispatchKeyCombo("Enter");
    }

    const after = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );

    return {
      ok: true,
      method: "cdp_background_type",
      verifiedChanged: true,
      url: after?.href || tab.url,
      title: after?.title || tab.title,
      detail: `Typed ${text.length} chars into ${focusRes.label} in background`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_background_type",
      error: err instanceof Error ? err.message : "CDP type_text failed",
    };
  } finally {
    session.close();
  }
}

export async function cdpPressKey(
  keys: string,
  tabMatch?: string,
  port = getActiveBrowserCdpPort()
): Promise<CdpActionResult> {
  if (isManualControlPaused()) {
    return {
      ok: false,
      method: "cdp_background_key",
      error: "Virtual Browser is under manual user control. Click Resume AI before continuing browser automation.",
    };
  }
  let tabs = await listCdpPageTabs(port, false);
  if (tabs.length === 0) tabs = await listCdpPageTabs(port, true);
  const tab = pickBestTab(tabs, tabMatch, getLiveMirrorInternalState().activeTabId);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_background_key", error: `No active browser tab found on CDP port ${port}.` };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    reportAiBrowserActivity({ status: "Typing", targetLabel: keys });
    await session.dispatchKeyCombo(keys);
    await sleep(40);
    const after = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );
    return {
      ok: true,
      method: "cdp_background_key",
      verifiedChanged: true,
      url: after?.href || tab.url,
      title: after?.title || tab.title,
      detail: `Sent key "${keys}" in background`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_background_key",
      error: err instanceof Error ? err.message : "CDP press_key failed",
    };
  } finally {
    session.close();
  }
}

export function buildSmartScrollScript(delta: number, cx = 400, cy = 350): string {
  return `(() => {
    const delta = ${Math.round(delta)};
    const cx = ${Math.round(cx)};
    const cy = ${Math.round(cy)};
    const isScrollable = (el) => {
      if (!el || el === document.body || el === document.documentElement) return false;
      const s = window.getComputedStyle(el);
      if (!/(auto|scroll|overlay)/.test(s.overflowY || '')) return false;
      return el.scrollHeight > el.clientHeight + 8;
    };
    let scroller = null;
    let cur = document.elementFromPoint(cx, cy);
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (isScrollable(cur)) { scroller = cur; break; }
      cur = cur.parentElement;
    }
    const docScroller = document.scrollingElement || document.documentElement;
    const docCanScroll = docScroller && docScroller.scrollHeight > docScroller.clientHeight + 8;
    if (!scroller && !docCanScroll) {
      let bestArea = 0;
      const candidates = document.querySelectorAll('main, [role="main"], section, div');
      for (let i = 0; i < candidates.length && i < 600; i++) {
        const el = candidates[i];
        if (!isScrollable(el)) continue;
        const r = el.getBoundingClientRect();
        const area = r.width * r.height;
        if (r.width >= 200 && r.height >= 160 && area > bestArea) {
          bestArea = area;
          scroller = el;
        }
      }
    }
    const target = scroller || docScroller;
    if (!target) return { moved: false, delta: 0, scrollTop: 0, maxScrollTop: 0, target: 'none' };
    const before = Math.round(target.scrollTop || window.scrollY || 0);
    const maxTop = Math.max(0, Math.round((target.scrollHeight || 0) - (target.clientHeight || window.innerHeight || 0)));
    const nextTop = Math.max(0, Math.min(maxTop, before + delta));
    if (scroller) {
      if (typeof scroller.scrollTo === 'function') {
        scroller.scrollTo({ top: nextTop, behavior: 'smooth' });
      } else {
        scroller.scrollTop = nextTop;
      }
    } else {
      window.scrollTo({ top: nextTop, behavior: 'smooth' });
    }
    return {
      moved: nextTop !== before,
      delta: nextTop - before,
      scrollTop: nextTop,
      maxScrollTop: maxTop,
      target: scroller ? (scroller.tagName.toLowerCase() + (scroller.id ? '#' + scroller.id : '')) : 'window'
    };
  })()`;
}

export async function cdpScroll(
  direction: "up" | "down" = "down",
  amount = 5,
  tabMatch?: string,
  port = getActiveBrowserCdpPort()
): Promise<CdpActionResult> {
  if (isManualControlPaused()) {
    return {
      ok: false,
      method: "cdp_background_scroll",
      error: "Virtual Browser is under manual user control. Click Resume AI before continuing browser automation.",
    };
  }
  let tabs = await listCdpPageTabs(port, false);
  if (tabs.length === 0) tabs = await listCdpPageTabs(port, true);
  const tab = pickBestTab(tabs, tabMatch, getLiveMirrorInternalState().activeTabId);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_background_scroll", error: `No active browser tab found on CDP port ${port}.` };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    const px = Math.min(12, Math.max(1, amount)) * 140 * (direction === "up" ? -1 : 1);
    const vp = await session
      .evalJson<{ w: number; h: number }>(
        `({ w: Math.round(window.innerWidth || 800), h: Math.round(window.innerHeight || 700) })`,
        1_200
      )
      .catch(() => ({ w: 800, h: 700 }));
    const vw = vp?.w || 800;
    const vh = vp?.h || 700;
    const cx = Math.round(vw * 0.5);
    const cy = Math.round(vh * 0.5);

    reportAiBrowserActivity({ status: "Scrolling", x: cx, y: cy, viewportWidth: vw, viewportHeight: vh });
    await pushCdpAiCursor(session, {
      status: "Scrolling",
      x: cx,
      y: cy,
      targetLabel: direction === "up" ? "Scrolling up" : "Scrolling down",
      ripple: false,
    });

    const scrollRes = await session.evalJson<{
      moved: boolean;
      delta: number;
      scrollTop: number;
      maxScrollTop: number;
      target: string;
    }>(buildSmartScrollScript(px, cx, cy), 2_500);

    if (scrollRes?.moved) {
      await sleep(180);
    } else {
      await session.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: cx,
        y: cy,
        deltaX: 0,
        deltaY: px,
      });
    }

    const movedPx = scrollRes ? Math.abs(scrollRes.delta) : Math.abs(px);
    return {
      ok: true,
      method: "cdp_background_scroll",
      verifiedChanged: scrollRes ? scrollRes.moved : true,
      url: tab.url,
      title: tab.title,
      data: scrollRes ?? undefined,
      detail: scrollRes
        ? `Scrolled ${direction} (${movedPx}px on ${scrollRes.target}, pos ${scrollRes.scrollTop}/${scrollRes.maxScrollTop}px)`
        : `Scrolled ${direction} (${Math.abs(px)}px)`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_background_scroll",
      error: err instanceof Error ? err.message : "CDP scroll failed",
    };
  } finally {
    session.close();
  }
}
