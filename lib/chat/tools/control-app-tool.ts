import { parseControlAppParams } from "./control-app-params";
import { executeAuthorizedAppControl } from "./control-app-execution";
import { handleOpenVirtualBrowser } from "./desktop-tools";
import { handleVirtualBrowser } from "./virtual-browser-tool";
import { isBrowserTarget } from "@/lib/automation/cdp-dispatch";
import { readMonitorSettings } from "@/lib/screen-monitor";
import { evaluateAppControlSafety } from "@/lib/app-automation";
import type { UserQuestionItem } from "@/lib/types";
import type { ToolExecutionContext, ToolExecutionResult } from "./context";

const SUPPORTED_CONTROL_ACTIONS_LIST =
  "list_apps, list_tabs, open_virtual_browser, enable_browser_cdp, navigate_url, search_youtube, click_element, click_xy, mouse_position, mouse_move, mouse_click, mouse_drag, mouse_sequence, type_text, press_key, media, scroll, window, launch, batch, eval_js, whatsapp_send, google_forms_build, check_page_health, extract_page";

const SANDBOXED_BUILT_IN_BROWSER_ACTIONS = new Set([
  "list_tabs",
  "navigate_url",
  "search_youtube",
  "extract_page",
  "check_page_health",
  "eval_js",
  "batch",
]);

const SANDBOXED_INTERACTION_ACTIONS = new Set([
  "click_element",
  "type_text",
  "press_key",
  "scroll",
]);

function canRouteToSandboxedBuiltInBrowser(
  ctrlParams: ReturnType<typeof parseControlAppParams>
): boolean {
  if (SANDBOXED_BUILT_IN_BROWSER_ACTIONS.has(ctrlParams.action)) return true;
  if (
    SANDBOXED_INTERACTION_ACTIONS.has(ctrlParams.action) &&
    (!ctrlParams.app || isBrowserTarget(ctrlParams.app) || Boolean(ctrlParams.tabMatch))
  ) {
    return true;
  }
  return false;
}

const EXPLICIT_EXTERNAL_PC_OR_BROWSER_RE =
  /\b(?:\/control-device|brave|chrome|edge|firefox|opera|vivaldi|spotify|discord|whatsapp|wa\s+web|telegram|notepad|vlc|steam|obs|zoom|slack|teams|calculator|calc|explorer|desktop|pc\s+saya|komputer\s+saya|laptop\s+saya|control\s+(?:my\s+)?(?:pc|desktop|mouse|screen)|kontrol\s+(?:pc|komputer|desktop|mouse|layar)|gerakkan\s+mouse|pindahkan\s+kursor|buka\s+aplikasi|tutup\s+aplikasi|volume\s+pc)\b/i;

function canUseExternalDesktopControl(context: ToolExecutionContext): boolean {
  if (!context.controlDeviceAuthorized) return false;
  if (context.isActiveDesktopContext || context.isDesktopControlTurn) return true;
  if (EXPLICIT_EXTERNAL_PC_OR_BROWSER_RE.test(context.message || "")) return true;
  return false;
}

export async function handleControlApp(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    controlDeviceAuthorized,
    send,
    chatMessages,
    call,
    historyRows,
    message,
    collectedToolItems,
   } = context;
  const monSettings = readMonitorSettings();
  const externalDesktopAllowed = canUseExternalDesktopControl(context);
  const ctrlParams = parseControlAppParams(args, externalDesktopAllowed);

  if (ctrlParams.invalidAction) {
    const errorMsg = `Unsupported control_app action "${ctrlParams.invalidAction}". Allowed actions: ${SUPPORTED_CONTROL_ACTIONS_LIST}.`;
    send("tool_call", {
      name: "control_app",
      path: `Invalid action (${ctrlParams.invalidAction})`,
      status: "error",
      blocked: false,
      error: errorMsg,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        invalidArguments: true,
        error: errorMsg,
      }),
    });
    return;
  }

  if (ctrlParams.action === "open_virtual_browser") {
    return handleOpenVirtualBrowser(context);
  }

  if (!externalDesktopAllowed) {
    // Web tasks stay strictly inside Bitter AI's sandboxed Built-in Virtual Browser (port 9229).
    // Never hijack the user's real PC mouse cursor or external Brave/Chrome/Edge browser unless explicitly requested!
    if (context.canUseLocalFs && canRouteToSandboxedBuiltInBrowser(ctrlParams)) {
      return handleVirtualBrowser({
        ...context,
        args: {
          ...args,
          action: ctrlParams.action,
        },
      });
    }
    const reason = controlDeviceAuthorized
      ? "External PC mouse/desktop and local browser (Brave/Chrome/Edge) control is locked for web tasks. Use `virtual_browser` (Bitter AI's Built-in Browser) instead — do NOT control the user's real PC cursor or external browser unless the user explicitly asks to control their PC or invokes `/control-device`."
      : "Device & mouse control is strictly locked outside /control-device. Instruct the user to invoke `/control-device <instruction>` first.";
    send("tool_call", {
      name: "control_app",
      path: controlDeviceAuthorized
        ? "Blocked (use virtual_browser, not PC control)"
        : "Locked (requires /control-device)",
      status: "blocked",
      blocked: true,
      error: reason,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        blocked: true,
        error: reason,
      }),
    });
  } else if (monSettings.allowAppControl === false) {
    send("tool_call", {
      name: "control_app",
      path: "Blocked (disabled in Settings)",
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        blocked: true,
        error:
          "Desktop App Control is currently turned OFF in Settings -> Monitor. Tell the user they can enable 'Desktop & Computer Use Control' in Settings to allow mouse & desktop automation.",
      }),
    });
  } else {
    const safety = evaluateAppControlSafety(ctrlParams);
    const checkActionApproval = () => {
      const lastPrevAssistant = [...(historyRows ?? [])].find(
        (r) => r.role === "assistant"
      );
      const prevAskedConfirmation = Boolean(
        lastPrevAssistant &&
          /\b(konfirmasi|confirm|tutup|close|hapus|delete|bayar|dock)\b/i.test(
            String(lastPrevAssistant.content || "")
          )
      );
      const msgLooksLikeApproval =
        /\b(ya|yes|iya|confirm|konfirmasi|lanjut|lanjutkan|proceed|ok|oke|setuju|tutup .* sekarang)\b/i.test(
          message
        ) && !/\b(batal|cancel|jangan|tidak|no|belum)\b/i.test(message);

      const isExplicitCloseRequest =
        ctrlParams.action === "window" &&
        ctrlParams.windowAction === "close" &&
        /\b(tutup|close|quit|exit|matikan|kill|hentikan)\b/i.test(message) &&
        !/\b(jangan|batal|cancel)\b/i.test(message);

      const userExplicitlyConfirmed =
        isExplicitCloseRequest || (msgLooksLikeApproval && prevAskedConfirmation);
      return { userExplicitlyConfirmed };
    };
    const { userExplicitlyConfirmed } = checkActionApproval();
    if (safety.hardBlocked) {
      send("tool_call", {
        name: "control_app",
        path: `Blocked (${ctrlParams.action})`,
      });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          blockedFatalWindow: true,
          error:
            safety.reason ||
            "Blocked: cannot automate elevated OS security dialogs or protected system windows.",
        }),
      });
    } else if (safety.sensitive && !userExplicitlyConfirmed) {
      const targetLabel =
        ctrlParams.app || ctrlParams.elementName || ctrlParams.target || "app";
      const isCloseAction =
        ctrlParams.action === "window" && ctrlParams.windowAction === "close";
      const autoConfirmItem: UserQuestionItem = {
        id: `ask_ctrl_${call.id}`,
        kind: "ask_user",
        status: "pending",
        questions: [
          {
            question: isCloseAction
              ? `Confirm closing ${targetLabel}?`
              : safety.reason || `Confirm action on ${targetLabel}?`,
            options: isCloseAction
              ? [
                  `Yes, close ${targetLabel} now (Recommended)`,
                  `Cancel — keep ${targetLabel} open`,
                ]
              : [
                  "Yes, continue now (Recommended)",
                  "Cancel — do not run",
                ],
            isMultiSelect: false,
          },
        ],
      };
      const existingAskIdx = collectedToolItems.findIndex(
        (i) => i.kind === "ask_user"
      );
      if (existingAskIdx >= 0) collectedToolItems[existingAskIdx] = autoConfirmItem;
      else collectedToolItems.push(autoConfirmItem);
      send("ask_user", autoConfirmItem);
      send("tool_call", {
        name: "control_app",
        path: `Confirmation needed (${ctrlParams.action})`,
      });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          displayedInteractiveConfirmDock: true,
          reason: safety.reason,
          message:
            "This desktop action is flagged as sensitive and an interactive clickable confirmation dock has ALREADY been shown to the user above the chat input. Briefly confirm with the user and wait for their click before retrying with confirmed=true.",
        }),
      });
    } else {
      // Clear any stale pending control_app confirmation card from an earlier skipped attempt in this turn
      for (let i = collectedToolItems.length - 1; i >= 0; i -= 1) {
        const it = collectedToolItems[i];
        if (it.kind === "ask_user" && it.id.startsWith("ask_ctrl_")) {
          collectedToolItems.splice(i, 1);
        }
      }
      return executeAuthorizedAppControl(context, ctrlParams, safety.sensitive);
    }
  }
}
