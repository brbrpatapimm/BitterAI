import "server-only";

import { pushCdpAiCursor } from "./ai-cursor-cdp";
import { findAndScrollTargetInSession } from "./dom-actions";
import { buildSmartScrollScript } from "./dom-input";
import {
  getActiveBrowserCdpPort,
  getLiveMirrorInternalState,
  isManualControlPaused,
  reportAiBrowserActivity,
} from "./live-mirror-state";
import { listCdpPageTabs, normalizeHttpUrl, pickBestTab, sleep } from "./pool";
import { CdpSession } from "./session";
import {
  type CdpActionResult,
  type CdpBatchStep,
  type CdpTabInfo,
} from "./types";

interface BatchStepContext {
  session: CdpSession;
  step: CdpBatchStep;
  index: number;
  completed: number;
  total: number;
  tab: CdpTabInfo;
  logs: string[];
}

export function normalizeCdpBatchStep(raw: CdpBatchStep): CdpBatchStep {
  const rec = raw as unknown as Record<string, unknown>;
  const pickStr = (...vals: unknown[]): string | undefined => {
    for (const v of vals) {
      if (typeof v === "string" && v.trim()) return v;
    }
    return undefined;
  };
  const actionRaw = String(rec.action ?? "").trim().toLowerCase();
  const action = (
    actionRaw === "click_element"
      ? "click"
      : actionRaw === "type_text"
        ? "type"
        : actionRaw === "navigate_url" || actionRaw === "goto"
          ? "navigate"
          : actionRaw
  ) as CdpBatchStep["action"];
  const rawWait = rec.waitMs ?? rec.wait_ms ?? rec.timeout_ms ?? rec.timeoutMs;
  const waitMs = typeof rawWait === "number" && Number.isFinite(rawWait) ? rawWait : undefined;
  const rawIdx = rec.index ?? rec.element_index ?? rec.elementIndex;
  const index =
    typeof rawIdx === "number" && Number.isFinite(rawIdx)
      ? rawIdx
      : typeof rawIdx === "string" && /^\d+$/.test(rawIdx.trim())
        ? Number(rawIdx.trim())
        : undefined;
  const rawClear = rec.clearFirst ?? rec.clear_first;
  const rawEnter = rec.pressEnter ?? rec.press_enter;
  return {
    action,
    ...(index !== undefined ? { index } : {}),
    elementName: pickStr(
      rec.elementName,
      rec.element_name,
      rec.label,
      rec.target,
      rec.name,
      action === "click" ? rec.text : undefined
    ),
    selector: pickStr(rec.selector, rec.css_selector, rec.cssSelector),
    text: pickStr(rec.text, rec.value, rec.input),
    clearFirst: typeof rawClear === "boolean" ? rawClear : undefined,
    pressEnter: typeof rawEnter === "boolean" ? rawEnter : undefined,
    keys: pickStr(rec.keys, rec.key),
    direction: rec.direction === "up" ? "up" : rec.direction === "down" ? "down" : undefined,
    amount: typeof rec.amount === "number" ? rec.amount : undefined,
    waitMs,
    script: pickStr(rec.script, rec.code, rec.js),
    url: pickStr(rec.url),
  };
}

function resolveCachedBatchIndex(index?: number): { x: number; y: number; name: string } | null {
  if (typeof index !== "number" || index < 1) return null;
  const g = globalThis as unknown as Record<
    string,
    Array<{ index: number; name: string; x: number; y: number; cachedAt: number }> | undefined
  >;
  const list = g.__bitterBuiltInBrowserIndexedElements__;
  if (!Array.isArray(list)) return null;
  const hit = list.find((e) => e.index === index);
  if (!hit || Date.now() - hit.cachedAt > 30_000) return null;
  return { x: hit.x, y: hit.y, name: hit.name };
}

async function executeClickBatchStep(
  ctx: BatchStepContext,
  waitAfter: number
): Promise<CdpActionResult | null> {
  const { session, step, index, completed, total, tab, logs } = ctx;
  const cachedHit = resolveCachedBatchIndex(step.index);
  if (cachedHit && !step.selector) {
    reportAiBrowserActivity({ status: "Clicking", x: cachedHit.x, y: cachedHit.y, targetLabel: cachedHit.name });
    await pushCdpAiCursor(session, {
      status: "Clicking",
      x: cachedHit.x,
      y: cachedHit.y,
      targetLabel: cachedHit.name,
      ripple: true,
    });
    await sleep(85);
    await session.dispatchMouseClick(cachedHit.x, cachedHit.y, "left");
    await sleep(waitAfter);
    logs.push(`#${index + 1} click #${step.index} "${cachedHit.name}"`);
    return null;
  }
  const found = await findAndScrollTargetInSession(session, {
    elementName: step.elementName || cachedHit?.name,
    selector: step.selector,
  });
  if (!found?.found || found.x === undefined || found.y === undefined) {
    return {
      ok: false,
      method: "cdp_batch",
      completedSteps: completed,
      totalSteps: total,
      url: found?.href || tab.url,
      title: found?.title || tab.title,
      data: logs,
      error: `Batch stopped at step #${index + 1} (click): element "${step.selector || step.elementName || ""}" not found.`,
    };
  }
  reportAiBrowserActivity({ status: "Clicking", x: found.x, y: found.y, targetLabel: found.matchedText });
  await pushCdpAiCursor(session, {
    status: "Clicking",
    x: found.x,
    y: found.y,
    targetLabel: found.matchedText,
    ripple: true,
  });
  await sleep(85);
  await session.dispatchMouseClick(found.x, found.y, "left");
  await sleep(waitAfter);
  logs.push(`#${index + 1} click "${found.matchedText}"`);
  return null;
}

async function executeTypeBatchStep(
  ctx: BatchStepContext,
  waitAfter: number
): Promise<CdpActionResult | null> {
  const { session, step, index, completed, total, tab, logs } = ctx;
  const cachedHit = resolveCachedBatchIndex(step.index);
  if (cachedHit && !step.selector && !step.elementName) {
    reportAiBrowserActivity({ status: "Typing", x: cachedHit.x, y: cachedHit.y, targetLabel: cachedHit.name });
    await pushCdpAiCursor(session, {
      status: "Typing",
      x: cachedHit.x,
      y: cachedHit.y,
      targetLabel: cachedHit.name,
      ripple: true,
    });
    await sleep(75);
    await session.dispatchMouseClick(cachedHit.x, cachedHit.y, "left");
    await sleep(35);
  } else if (step.elementName || step.selector) {
    const found = await findAndScrollTargetInSession(session, {
      elementName: step.elementName,
      selector: step.selector,
      preferEditable: true,
    });
    if (!found?.found || found.x === undefined || found.y === undefined) {
      return {
        ok: false,
        method: "cdp_batch",
        completedSteps: completed,
        totalSteps: total,
        url: found?.href || tab.url,
        title: found?.title || tab.title,
        data: logs,
        error: `Batch stopped at step #${index + 1} (type): input "${step.selector || step.elementName || ""}" not found.`,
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
    await sleep(60);
  }
  const shouldClear = step.clearFirst ?? Boolean(step.elementName || step.selector);
  if (shouldClear) {
    await session.dispatchKeyCombo("ctrl+a");
    await sleep(20);
    await session.dispatchKeyCombo("Backspace");
    await sleep(20);
  }
  if (step.text) await session.send("Input.insertText", { text: step.text });
  if (step.pressEnter) {
    await sleep(25);
    await session.dispatchKeyCombo("Enter");
  }
  await sleep(waitAfter);
  logs.push(`#${index + 1} type "${(step.text || "").slice(0, 40)}"`);
  return null;
}

async function executeSingleBatchStep(ctx: BatchStepContext): Promise<{
  abort?: CdpActionResult;
  counted: boolean;
}> {
  const { session, step, index, completed, total, logs } = ctx;
  const waitAfter = Math.min(3000, Math.max(40, step.waitMs ?? 140));

  if (step.action === "wait") {
    await sleep(Math.min(5000, Math.max(50, step.waitMs ?? 400)));
    return { counted: true };
  }
  if (step.action === "navigate" && step.url) {
    const safeUrl = normalizeHttpUrl(step.url);
    if (!safeUrl) {
      return {
        counted: false,
        abort: {
          ok: false,
          method: "cdp_batch",
          completedSteps: completed,
          totalSteps: total,
          data: logs,
          error: `Batch stopped at step #${index + 1} (navigate): unsupported or invalid URL scheme.`,
        },
      };
    }
    await session.send("Page.navigate", { url: safeUrl });
    await sleep(Math.max(400, waitAfter));
    logs.push(`#${index + 1} navigate ${safeUrl}`);
    return { counted: true };
  }
  if (step.action === "click") {
    const abort = await executeClickBatchStep(ctx, waitAfter);
    return abort ? { abort, counted: false } : { counted: true };
  }
  if (step.action === "type") {
    const abort = await executeTypeBatchStep(ctx, waitAfter);
    return abort ? { abort, counted: false } : { counted: true };
  }
  if (step.action === "press_key" && step.keys) {
    await session.dispatchKeyCombo(step.keys);
    await sleep(waitAfter);
    logs.push(`#${index + 1} key "${step.keys}"`);
    return { counted: true };
  }
  if (step.action === "scroll") {
    const px =
      Math.min(12, Math.max(1, step.amount ?? 4)) * 140 * (step.direction === "up" ? -1 : 1);
    reportAiBrowserActivity({ status: "Scrolling", targetLabel: `scroll ${step.direction || "down"}` });
    await session.evalJson(buildSmartScrollScript(px));
    await sleep(Math.max(180, waitAfter));
    logs.push(`#${index + 1} scroll ${step.direction || "down"}`);
    return { counted: true };
  }
  if (step.action === "eval_js" && step.script) {
    const res = await session.evalDetailed(`(async () => { ${step.script} })()`, 10_000);
    if (!res.ok) {
      return {
        counted: false,
        abort: {
          ok: false,
          method: "cdp_batch",
          completedSteps: completed,
          totalSteps: total,
          data: logs,
          error: `Batch stopped at step #${index + 1} (eval_js): ${res.error}`,
        },
      };
    }
    await sleep(waitAfter);
    logs.push(`#${index + 1} eval_js ok`);
    return { counted: true };
  }
  return { counted: false };
}

export async function cdpBatchActions(
  steps: CdpBatchStep[],
  tabMatch?: string,
  port = getActiveBrowserCdpPort()
): Promise<CdpActionResult> {
  if (isManualControlPaused()) {
    return {
      ok: false,
      method: "cdp_batch",
      error: "Virtual Browser is under manual user control. Click Resume AI before continuing browser automation.",
    };
  }
  if (!Array.isArray(steps) || steps.length === 0) {
    return { ok: false, method: "cdp_batch", error: "steps array is required for batch action." };
  }
  const capped = steps.slice(0, 30).map(normalizeCdpBatchStep);
  let tabs = await listCdpPageTabs(port, false);
  if (tabs.length === 0) tabs = await listCdpPageTabs(port, true);
  const tab = pickBestTab(tabs, tabMatch, getLiveMirrorInternalState().activeTabId);
  if (!tab?.webSocketDebuggerUrl) {
    return { ok: false, method: "cdp_batch", error: `No active browser tab found on CDP port ${port}.` };
  }

  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);
  await session.send("Page.bringToFront", {}, 1_200).catch(() => {});
  const logs: string[] = [];
  let completed = 0;

  try {
    for (let i = 0; i < capped.length; i++) {
      if (isManualControlPaused()) {
        return {
          ok: false,
          method: "cdp_batch",
          completedSteps: completed,
          totalSteps: capped.length,
          data: logs,
          error: "Paused mid-batch because the user took manual control of the Virtual Browser.",
        };
      }
      const outcome = await executeSingleBatchStep({
        session,
        step: capped[i],
        index: i,
        completed,
        total: capped.length,
        tab,
        logs,
      });
      if (outcome.abort) return outcome.abort;
      if (outcome.counted) completed++;
    }

    const after = await session.evalJson<{ href: string; title: string }>(
      `({ href: location.href, title: document.title })`
    );

    return {
      ok: true,
      method: "cdp_batch",
      verifiedChanged: true,
      completedSteps: completed,
      totalSteps: capped.length,
      url: after?.href || tab.url,
      title: after?.title || tab.title,
      data: logs,
      detail: `Completed ${completed}/${capped.length} browser steps in 1 CDP batch on "${after?.title || tab.title}"`,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_batch",
      completedSteps: completed,
      totalSteps: capped.length,
      data: logs,
      error: err instanceof Error ? err.message : "CDP batch failed",
    };
  } finally {
    session.close();
  }
}
