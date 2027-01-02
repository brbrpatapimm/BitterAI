import { captureDesktopSnapshot, getMonitorSnapshotState } from "@/lib/screen-monitor";
import { inspectAppUi } from "@/lib/app-automation";
import { detectInstalledBrowsers } from "@/lib/browser/browser-catalog";
import { executeBuiltInBrowserAction } from "@/lib/browser/built-in-browser-actions";
import { connectIsolatedBrowser, getVirtualBrowserSnapshot } from "@/lib/browser/live-mirror";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export async function handleInspectAppUi(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    controlDeviceAuthorized,
    send,
    chatMessages,
    call,
    args,
    computerUseGuard,
   } = context;
  if (!controlDeviceAuthorized) {
    send("tool_call", {
      name: "inspect_app_ui",
      path: "Locked (requires /control-device)",
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        blocked: true,
        error:
          "UI & device inspection is strictly locked outside /control-device. Instruct the user to invoke `/control-device <instruction>` first.",
      }),
    });
  } else {
    const targetApp = String(args.app ?? "").trim();
    const search =
      typeof args.search === "string" && args.search.trim()
        ? args.search.trim()
        : undefined;
    const tabMatch =
      typeof args.tab_match === "string" && args.tab_match.trim()
        ? args.tab_match.trim()
        : undefined;
    const uiGuard = computerUseGuard.checkAndRecord(
      "inspect_app_ui",
      {
        targetApp,
        search,
        tabMatch,
      },
      { readOnly: true }
    );
    if (!uiGuard.allowed) {
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          blockedByGuard: true,
          error: uiGuard.reason,
        }),
      });
    } else {
      send("tool_call", {
        name: "inspect_app_ui",
        path: search ? `${targetApp} (${search})` : targetApp || "Active app",
      });
      const uiRes = await inspectAppUi(targetApp, search, 45, tabMatch);
      // Use compact text summary when CDP DOM snapshot is available (~70% fewer tokens!)
      const leanUiPayload =
        uiRes.ok && uiRes.summary
          ? {
              ok: true,
              method: uiRes.method,
              app: uiRes.app,
              url: uiRes.url,
              title: uiRes.title,
              totalMatched: uiRes.totalMatched,
              elementsSummary: uiRes.summary,
            }
          : uiRes;
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(leanUiPayload),
      });
    }
  }
}

export async function handleGetScreenActivity(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { controlDeviceAuthorized, send, chatMessages, call } = context;
  const state = getMonitorSnapshotState();
  if (!controlDeviceAuthorized && !state.settings.enabled) {
    send("tool_call", {
      name: "get_screen_activity",
      path: "Locked (screen monitor disabled)",
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        blocked: true,
        error:
          "Screen activity access is disabled unless Screen Monitor is enabled or /control-device is authorized.",
      }),
    });
    return;
  }
  send("tool_call", {
    name: "get_screen_activity",
    path: "Active Windows",
  });
  const liveSnap = await captureDesktopSnapshot({
    includeScreenshot: false,
    recordInHistory: true,
  });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({
      monitorEnabled: state.settings.enabled,
      activeApp: liveSnap.activeApp,
      activeTitle: liveSnap.activeTitle,
      openWindows: liveSnap.openWindows,
      recentTimeline: state.history.slice(0, 10).map((h) => ({
        at: h.capturedAt,
        app: h.activeApp,
        title: h.activeTitle,
      })),
    }),
  });
}

export async function handleOpenVirtualBrowser(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const { args, send, chatMessages, call, canUseLocalFs, toolsUsed } = context;
  if (!canUseLocalFs) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: "Virtual Browser panel is available in Bitter AI local desktop mode.",
      }),
    });
    return;
  }

  const targetUrl = typeof args.url === "string" ? args.url.trim() : "";
  send("virtual_browser_open", targetUrl ? { url: targetUrl } : {});
  send("tool_call", {
    name: "open_virtual_browser",
    path: targetUrl ? `Virtual Browser · ${targetUrl.slice(0, 56)}` : "Virtual Browser panel",
  });
  toolsUsed.push("open_virtual_browser");

  // Always start/reuse Bitter's own built-in persistent Virtual Browser (never hijacks user's Brave/Chrome).
  // In Tauri Native Embedded Browser mode, wait briefly for WebView2 to expose port 9229 before navigating.
  let snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
  if (!snapshot.connected) {
    if (process.env.BITTER_NATIVE_BROWSER === "1") {
      for (let i = 0; i < 16 && !snapshot.connected; i += 1) {
        await new Promise((r) => setTimeout(r, 180));
        snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
      }
    } else {
      const started = await connectIsolatedBrowser();
      if (started.ok && started.snapshot) {
        snapshot = started.snapshot;
      } else {
        snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
      }
    }
  }

  if (targetUrl && snapshot.connected) {
    await executeBuiltInBrowserAction({ action: "navigate", url: targetUrl }).catch(() => {});
    snapshot = await getVirtualBrowserSnapshot({ includeFrame: false, forceRefreshTabs: true });
  }
  const installed = await detectInstalledBrowsers();

  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({
      ok: snapshot.connected,
      panelOpened: true,
      connected: snapshot.connected,
      mode: snapshot.mode,
      browserId: snapshot.browserId,
      browserName: snapshot.browserName || "Bitter Browser",
      cdpPort: snapshot.port,
      tabCount: snapshot.tabs.length,
      tabs: snapshot.tabs.slice(0, 12).map((t) => ({
        id: t.id,
        title: t.title,
        url: t.url,
        active: t.active,
      })),
      installedBrowsersForCookieSync: installed.map((b) => ({
        id: b.id,
        name: b.name,
        status: b.status,
      })),
      ...(snapshot.connected
        ? {
            hint: `Built-in Virtual Browser is now open (${snapshot.tabs.length} tab(s)). The user can click the Sync button in the toolbar anytime to import login cookies from a local browser.`,
          }
        : {
            error:
              "Built-in Virtual Browser panel opened, but Chromium debug port (9229) is not connected yet. Keep the Browser panel visible and retry `virtual_browser` shortly — do NOT control the user's PC mouse or external browser instead.",
          }),
    }),
  });
}
