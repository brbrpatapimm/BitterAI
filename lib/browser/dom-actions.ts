import "server-only";

import { pushCdpAiCursor } from "./ai-cursor-cdp";
import {
  getActiveBrowserCdpPort,
  getLiveMirrorInternalState,
  isManualControlPaused,
  reportAiBrowserActivity,
} from "./live-mirror-state";
import { listCdpPageTabs, pickBestTab, sleep } from "./pool";
import { CdpSession } from "./session";
import { type CdpActionResult } from "./types";

export const CDP_INTERACTIVE_SELECTOR = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="textbox"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="listbox"]',
  '[role="combobox"]',
  '[role="switch"]',
  '[role="listitem"]',
  '[role="row"]',
  '[role="gridcell"]',
  '[role="listitem"] span[title]',
  '[role="row"] span[title]',
  '[tabindex="0"]',
  "[data-tooltip]",
  "ytd-video-renderer a#video-title",
].join(", ");

export async function findAndScrollTargetInSession(
  session: CdpSession,
  opts: { elementName?: string; selector?: string; preferEditable?: boolean }
): Promise<{
  found: boolean;
  x?: number;
  y?: number;
  matchedText?: string;
  tag?: string;
  isEditable?: boolean;
  href: string;
  title: string;
} | null> {
  return session.evalJson(`(() => {
    const sel = ${JSON.stringify((opts.selector || "").trim())};
    const q = ${JSON.stringify((opts.elementName || "").trim().toLowerCase())};
    const preferEditable = ${Boolean(opts.preferEditable)};

    const isEditableEl = (el) => {
      if (!el) return false;
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'textarea') return true;
      if (tag === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'hidden'].includes((el.type || '').toLowerCase())) return true;
      if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') return true;
      if ((el.getAttribute('role') || '').toLowerCase() === 'textbox') return true;
      return false;
    };

    const getButtonValue = (el) => {
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'input' && ['button', 'submit', 'reset'].includes((el.type || '').toLowerCase())) {
        return (el.value || '').trim();
      }
      return '';
    };

    const getLabel = (el) => {
      const aria = (el.getAttribute('aria-label') || '').trim();
      const tip = (el.getAttribute('data-tooltip') || '').trim();
      const ph = (el.getAttribute('placeholder') || '').trim();
      const ttl = (el.getAttribute('title') || '').trim();
      const btnVal = getButtonValue(el);
      const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      return [aria, tip, ph, ttl, btnVal, txt].filter(Boolean).join(' | ');
    };

    const collectRoots = (rootNode, offsetX, offsetY, depth) => {
      const out = [];
      if (!rootNode || depth > 4) return out;
      let win = window;
      try {
        if (rootNode.ownerDocument?.defaultView) win = rootNode.ownerDocument.defaultView;
        else if (rootNode.defaultView) win = rootNode.defaultView;
      } catch {}
      out.push({ rootNode, offsetX, offsetY, win });
      try {
        const frames = rootNode.querySelectorAll('iframe');
        for (const frame of frames) {
          try {
            const idoc = frame.contentDocument;
            if (idoc) {
              const ir = frame.getBoundingClientRect();
              if (ir.width > 10 && ir.height > 10) {
                out.push(...collectRoots(idoc, offsetX + ir.left, offsetY + ir.top, depth + 1));
              }
            }
          } catch {}
        }
      } catch {}
      try {
        const docForWalker = rootNode.nodeType === 9 ? rootNode : (rootNode.ownerDocument || document);
        const walker = docForWalker.createTreeWalker(rootNode, 1);
        let scanned = 0;
        let cur = walker.nextNode();
        while (cur && scanned < 350) {
          scanned++;
          if (cur.shadowRoot) {
            out.push(...collectRoots(cur.shadowRoot, offsetX, offsetY, depth + 1));
          }
          cur = walker.nextNode();
        }
      } catch {}
      return out;
    };

    const roots = collectRoots(document, 0, 0, 0);
    let target = null;
    let targetOffsetX = 0;
    let targetOffsetY = 0;
    let targetLabel = '';

    if (sel) {
      for (const rt of roots) {
        try {
          const list = Array.from(rt.rootNode.querySelectorAll(sel));
          for (const el of list) {
            const r = el.getBoundingClientRect();
            if (r.width > 1 && r.height > 1) {
              target = el;
              targetOffsetX = rt.offsetX;
              targetOffsetY = rt.offsetY;
              targetLabel = getLabel(el) || sel;
              break;
            }
          }
        } catch {}
        if (target) break;
      }
    }

    if (!target && q) {
      let bestScore = -1;
      for (const rt of roots) {
        let nodes = [];
        try { nodes = Array.from(rt.rootNode.querySelectorAll(${JSON.stringify(CDP_INTERACTIVE_SELECTOR)})); } catch {}
        for (const el of nodes) {
          // Pure-JS text match FIRST to avoid forced style/layout recalculation on non-matching nodes
          const aria = (el.getAttribute('aria-label') || '').trim().toLowerCase();
          const tip = (el.getAttribute('data-tooltip') || '').trim().toLowerCase();
          const ph = (el.getAttribute('placeholder') || '').trim().toLowerCase();
          const ttl = (el.getAttribute('title') || '').trim().toLowerCase();
          const btnVal = getButtonValue(el).toLowerCase();
          const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          const fields = [aria, tip, ph, ttl, btnVal, txt].filter(Boolean);
          if (fields.length === 0) continue;

          let score = -1;
          for (const f of fields) {
            if (f === q) score = Math.max(score, 100);
            else if (f.startsWith(q)) score = Math.max(score, 75);
            else if (f.includes(q)) score = Math.max(score, 50);
          }
          if (score < 0) continue;
          if (preferEditable && isEditableEl(el)) score += 30;
          if (score <= bestScore) continue;

          const r = el.getBoundingClientRect();
          if (r.width <= 1 || r.height <= 1) continue;
          let style;
          try { style = rt.win.getComputedStyle(el); } catch { style = window.getComputedStyle(el); }
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;

          bestScore = score;
          target = el;
          targetOffsetX = rt.offsetX;
          targetOffsetY = rt.offsetY;
          targetLabel = (el.getAttribute('aria-label') || el.getAttribute('data-tooltip') || el.getAttribute('placeholder') || el.getAttribute('title') || getButtonValue(el) || (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim()).slice(0, 90);
        }
      }
    }

    if (!target) {
      return { found: false, href: location.href, title: document.title };
    }

    target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = target.getBoundingClientRect();
    try { target.focus(); } catch {}
    return {
      found: true,
      x: Math.round(targetOffsetX + rect.left + rect.width / 2),
      y: Math.round(targetOffsetY + rect.top + rect.height / 2),
      matchedText: targetLabel || target.tagName.toLowerCase(),
      tag: target.tagName.toLowerCase(),
      isEditable: isEditableEl(target),
      href: location.href,
      title: document.title
    };
  })()`);
}

export async function cdpClickText(
  targetText: string,
  tabMatch?: string,
  selector?: string,
  button: "left" | "right" | "double" = "left",
  port = getActiveBrowserCdpPort()
): Promise<CdpActionResult> {
  if (isManualControlPaused()) {
    return {
      ok: false,
      method: "cdp_background_click",
      error: "Virtual Browser is under manual user control. Click Resume AI before continuing browser automation.",
    };
  }
  let tabs = await listCdpPageTabs(port, false);
  if (tabs.length === 0) tabs = await listCdpPageTabs(port, true);
  const tab = pickBestTab(tabs, tabMatch, getLiveMirrorInternalState().activeTabId);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_click_text", error: `No active browser tab found on CDP port ${port}.` };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    reportAiBrowserActivity({ status: "Analyzing", targetLabel: targetText || selector });
    const found = await findAndScrollTargetInSession(session, { elementName: targetText, selector });
    if (!found?.found || found.x === undefined || found.y === undefined) {
      return {
        ok: false,
        method: "cdp_background_click",
        url: found?.href,
        title: found?.title,
        error: `No clickable DOM element matching "${selector || targetText}" found on "${found?.title || tab.title}".`,
      };
    }

    reportAiBrowserActivity({
      status: "Clicking",
      x: found.x,
      y: found.y,
      targetLabel: found.matchedText,
    });
    await session.send("Page.bringToFront", {}, 1_200).catch(() => {});
    await pushCdpAiCursor(session, {
      status: "Clicking",
      x: found.x,
      y: found.y,
      targetLabel: found.matchedText,
      ripple: true,
    });
    await sleep(95);
    await session.dispatchMouseClick(found.x, found.y, button);
    await sleep(130);

    const after = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );
    reportAiBrowserActivity({ status: "Verified", x: found.x, y: found.y, targetLabel: found.matchedText });

    return {
      ok: true,
      method: "cdp_background_click",
      verifiedChanged: true,
      url: after?.href || found.href,
      title: after?.title || found.title,
      detail: `Clicked <${found.tag}> "${found.matchedText}" at (${found.x}, ${found.y}) in background`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_background_click",
      error: err instanceof Error ? err.message : "CDP DOM click failed",
    };
  }
}

function serializeEvalData(value: unknown): unknown {
  try {
    const str = JSON.stringify(value);
    if (str && str.length > 10_000) return str.slice(0, 10_000) + "...(truncated)";
    return value;
  } catch {
    return String(value).slice(0, 4000);
  }
}

export async function cdpEvalJs(
  script: string,
  tabMatch?: string,
  port = getActiveBrowserCdpPort()
): Promise<CdpActionResult> {
  if (isManualControlPaused()) {
    return {
      ok: false,
      method: "cdp_eval_js",
      error: "Virtual Browser is under manual user control. Click Resume AI before continuing browser automation.",
    };
  }
  const trimmed = (script || "").trim();
  if (!trimmed) {
    return { ok: false, method: "cdp_eval_js", error: "script is required for eval_js." };
  }
  let tabs = await listCdpPageTabs(port, false);
  if (tabs.length === 0) tabs = await listCdpPageTabs(port, true);
  const tab = pickBestTab(tabs, tabMatch, getLiveMirrorInternalState().activeTabId);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_eval_js", error: `No active browser tab found on CDP port ${port}.` };
  }
  reportAiBrowserActivity({ status: "Controlling", targetLabel: tab.title });

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  try {
    // Support both bare expressions (including IIFEs / arrows with inner returns) and leading statement blocks
    const looksLikeStatements =
      /^(?:const|let|var|for|while|if|switch|try|throw|return|do)\b/.test(trimmed);
    let evalRes = looksLikeStatements
      ? await session.evalDetailed(`(async () => {\n${trimmed}\n})()`, 12_000)
      : await session.evalDetailed(`(async () => (\n${trimmed}\n))()`, 12_000);
    if (!evalRes.ok && !looksLikeStatements && /SyntaxError/i.test(evalRes.error || "")) {
      evalRes = await session.evalDetailed(`(async () => {\n${trimmed}\n})()`, 12_000);
    }
    const meta = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );
    const url = meta?.href || tab.url;
    const title = meta?.title || tab.title;
    if (!evalRes.ok) {
      return {
        ok: false,
        method: "cdp_eval_js",
        url,
        title,
        error: evalRes.error || "JavaScript execution failed",
      };
    }

    return {
      ok: true,
      method: "cdp_eval_js",
      verifiedChanged: true,
      url,
      title,
      data: serializeEvalData(evalRes.value),
      detail: `Executed JS in "${title}" via CDP`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_eval_js",
      error: err instanceof Error ? err.message : "CDP eval_js failed",
    };
  }
}
