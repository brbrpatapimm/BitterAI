import { expect, test } from "@playwright/test";
import { appOrigin, conversationId, fixtureOrigin, userId, workspaceId } from "./fixtures/settings.mjs";

const TIMESTAMP = "2026-12-27T00:00:00.000Z";
const VIEWPORTS = [
  { width: 1280, height: 720, label: "1280x720" },
  { width: 1366, height: 768, label: "1366x768" },
  { width: 1920, height: 1080, label: "1920x1080" },
  { width: 900, height: 760, label: "900x760" },
] as const;

async function setupAuthAndRoutes(page: import("@playwright/test").Page) {
  const session = Buffer.from(JSON.stringify({
    access_token: "bitter-playwright-access-token",
    refresh_token: "bitter-playwright-refresh-token",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  })).toString("base64url");
  await page.context().addCookies([{
    name: "sb-127-auth-token",
    value: `base64-${session}`,
    url: appOrigin,
  }]);
  await page.route("**/api/**", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.startsWith("/api/conversations") || pathname.startsWith("/api/workspaces")) {
      return route.continue();
    }
    return route.fulfill({ json: { ok: true } });
  });
}

test("centers the New Conversation composer vertically across viewports and keeps active chats bottom-anchored (SLC-F09)", async ({ page, request }) => {
  const reset = await request.post(`${fixtureOrigin}/test/reset`);
  expect(reset.ok()).toBe(true);
  await setupAuthAndRoutes(page);

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/app?desktopReady=1");
  await page.getByRole("button", { name: "New conversation in Playwright workspace" }).click();

  const heading = page.getByRole("heading", { name: "What can I help with?" });
  const composer = page.locator('[data-composer="true"]');
  await expect(heading).toBeVisible();
  await expect(composer).toBeVisible();

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForTimeout(150);

    const metrics = await page.evaluate(() => {
      const h2 = Array.from(document.querySelectorAll("h2")).find(
        (el) => el.textContent?.trim() === "What can I help with?"
      );
      const form = document.querySelector('[data-composer="true"]');
      if (!h2 || !form) return null;
      const block = h2.parentElement;
      if (!block) return null;
      const blockRect = block.getBoundingClientRect();
      const hRect = h2.getBoundingClientRect();
      const chatCol = form.closest(".overflow-hidden.bg-background") as HTMLElement | null;
      const header = chatCol?.firstElementChild as HTMLElement | null;
      const colRect = chatCol?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight, height: window.innerHeight };
      const headerBottom = header ? header.getBoundingClientRect().bottom : colRect.top;
      const availableHeight = colRect.bottom - headerBottom;
      const contentMidY = (blockRect.top + blockRect.bottom) / 2;
      const availableMidY = (headerBottom + colRect.bottom) / 2;
      return {
        headerBottom,
        colBottom: colRect.bottom,
        availableHeight,
        headingTop: hRect.top,
        blockTop: blockRect.top,
        blockBottom: blockRect.bottom,
        topGap: blockRect.top - headerBottom,
        bottomGap: colRect.bottom - blockRect.bottom,
        // ChatComposer has pb-10 (40px) visual uplift, so block center sits ~20px above geometric mid.
        deltaMidY: Math.abs(contentMidY - availableMidY),
      };
    });

    expect(metrics, `metrics missing at ${vp.label}`).not.toBeNull();
    if (!metrics) continue;
    // Empty start block must be centered below the header, not stuck at the top edge.
    expect(
      metrics.topGap,
      `${vp.label}: topGap=${metrics.topGap.toFixed(1)}, bottomGap=${metrics.bottomGap.toFixed(1)}, avail=${metrics.availableHeight.toFixed(1)}`
    ).toBeGreaterThanOrEqual(48);
    expect(
      metrics.deltaMidY,
      `${vp.label}: deltaMidY=${metrics.deltaMidY.toFixed(1)} (topGap=${metrics.topGap.toFixed(1)}, bottomGap=${metrics.bottomGap.toFixed(1)})`
    ).toBeLessThanOrEqual(40);

    if (process.env.F09_SCREENSHOT_DIR) {
      await page.screenshot({
        path: `${process.env.F09_SCREENSHOT_DIR}/f09-empty-${vp.label}.png`,
      });
    }
  }

  // Also check collapsed Quick start guide state at 1280x720 (the common desktop view).
  await page.setViewportSize({ width: 1280, height: 720 });
  const dismissBtn = page.getByRole("button", { name: "Dismiss quick start guide" });
  if (await dismissBtn.isVisible()) {
    await dismissBtn.click();
    await page.waitForTimeout(150);
    const collapsedMetrics = await page.evaluate(() => {
      const h2 = Array.from(document.querySelectorAll("h2")).find(
        (el) => el.textContent?.trim() === "What can I help with?"
      );
      const form = document.querySelector('[data-composer="true"]');
      const block = h2?.parentElement;
      if (!block || !form) return null;
      const blockRect = block.getBoundingClientRect();
      const chatCol = form.closest(".overflow-hidden.bg-background") as HTMLElement | null;
      const header = chatCol?.firstElementChild as HTMLElement | null;
      const colRect = chatCol?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
      const headerBottom = header ? header.getBoundingClientRect().bottom : colRect.top;
      return {
        topGap: blockRect.top - headerBottom,
        bottomGap: colRect.bottom - blockRect.bottom,
        deltaMidY: Math.abs((blockRect.top + blockRect.bottom) / 2 - (headerBottom + colRect.bottom) / 2),
      };
    });
    expect(collapsedMetrics).not.toBeNull();
    expect(collapsedMetrics!.topGap).toBeGreaterThanOrEqual(120);
    expect(collapsedMetrics!.deltaMidY).toBeLessThanOrEqual(40);
    if (process.env.F09_SCREENSHOT_DIR) {
      await page.screenshot({
        path: `${process.env.F09_SCREENSHOT_DIR}/f09-empty-collapsed-1280x720.png`,
      });
    }
  }

  // Verify active conversation with messages stays bottom-anchored with zero regression.
  const seed = await request.post(`${fixtureOrigin}/test/seed`, {
    data: {
      conversations: [{
        id: conversationId,
        user_id: userId,
        workspace_id: workspaceId,
        title: "Active Chat Centering Check",
        model_preset: "balanced",
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
      }],
      messages: [
        {
          id: "u-f09-1",
          conversation_id: conversationId,
          role: "user",
          content: "Hello active conversation",
          tool_calls: null,
          model_used: null,
          created_at: TIMESTAMP,
        },
        {
          id: "a-f09-1",
          conversation_id: conversationId,
          role: "assistant",
          content: "Active reply stays visible above the bottom composer.",
          tool_calls: null,
          model_used: "mock-model",
          created_at: TIMESTAMP,
        },
      ],
    },
  });
  expect(seed.ok()).toBe(true);

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/app?desktopReady=1");
  await page.getByText("Active Chat Centering Check").first().click();
  await expect(page.getByText("Active reply stays visible above the bottom composer.")).toBeVisible();
  await expect(heading).toHaveCount(0);

  const activeMetrics = await page.evaluate(() => {
    const form = document.querySelector('[data-composer="true"]');
    if (!form) return null;
    const fRect = form.getBoundingClientRect();
    const chatCol = form.closest(".overflow-hidden.bg-background") as HTMLElement | null;
    const colBottom = chatCol ? chatCol.getBoundingClientRect().bottom : window.innerHeight;
    return { bottomGap: colBottom - fRect.bottom };
  });
  expect(activeMetrics).not.toBeNull();
  expect(activeMetrics!.bottomGap).toBeLessThanOrEqual(48);

  if (process.env.F09_SCREENSHOT_DIR) {
    await page.screenshot({
      path: `${process.env.F09_SCREENSHOT_DIR}/f09-active-1280x720.png`,
    });
  }
});
