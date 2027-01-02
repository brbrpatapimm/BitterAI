import { readTrimmedString, readOptionalNumber, isOneOf, readOptionalString } from "@/lib/chat/tools/arguments";
import { type ControlAppParams } from "@/lib/app-automation";

import { normalizeBatchSteps, normalizeMouseSteps } from "./control-app-sequences";

const ALLOWED_CONTROL_ACTIONS = new Set<ControlAppParams["action"]>([
  "list_apps",
  "list_tabs",
  "open_virtual_browser",
  "enable_browser_cdp",
  "search_youtube",
  "navigate_url",
  "click_element",
  "click_xy",
  "mouse_position",
  "mouse_move",
  "mouse_click",
  "mouse_drag",
  "mouse_sequence",
  "type_text",
  "press_key",
  "media",
  "scroll",
  "window",
  "launch",
  "batch",
  "eval_js",
  "whatsapp_send",
  "google_forms_build",
  "check_page_health",
  "extract_page",
]);

const ACTION_ALIASES: Record<string, { action: ControlAppParams["action"]; windowAction?: ControlAppParams["windowAction"] }> = {
  window_action: { action: "window" },
  focus_window: { action: "window", windowAction: "focus" },
  minimize_window: { action: "window", windowAction: "minimize" },
  maximize_window: { action: "window", windowAction: "maximize" },
  restore_window: { action: "window", windowAction: "restore" },
  close_window: { action: "window", windowAction: "close" },
  virtual_browser: { action: "open_virtual_browser" },
  show_virtual_browser: { action: "open_virtual_browser" },
  open_url: { action: "navigate_url" },
  navigate: { action: "navigate_url" },
  goto: { action: "navigate_url" },
  type: { action: "type_text" },
  hotkey: { action: "press_key" },
  key: { action: "press_key" },
};

export function parseControlAppParams(args: Record<string, unknown>, controlDeviceAuthorized: boolean) {
  const rawAction = typeof args.action === "string" ? args.action.trim().toLowerCase() : "";
  const alias = rawAction ? ACTION_ALIASES[rawAction] : undefined;
  let action: ControlAppParams["action"];
  let invalidAction: string | undefined;

  if (ALLOWED_CONTROL_ACTIONS.has(rawAction as ControlAppParams["action"])) {
    action = rawAction as ControlAppParams["action"];
  } else if (alias) {
    action = alias.action;
  } else {
    // Never silently coerce an unknown or missing action into `media` / `play_pause`
    // (which would pause/play the user's YouTube or system audio).
    action = "list_apps";
    invalidAction = rawAction || "(missing)";
  }

  const normalizedBatchSteps = normalizeBatchSteps(args);

  const normalizedMouseSteps = normalizeMouseSteps(args);

  const ctrlParams: ControlAppParams = {
    app: readTrimmedString(args.app),
    action,
    search: readTrimmedString(args.search),
    url: readTrimmedString(args.url),
    openNewTab: Boolean(args.open_new_tab),
    query: readTrimmedString(args.query),
    autoplay: Boolean(args.autoplay),
    tabMatch: readTrimmedString(args.tab_match),
    elementName:
      readTrimmedString(args.element_name),
    selector: readTrimmedString(args.selector),
    clearFirst:
      typeof args.clear_first === "boolean" ? args.clear_first : undefined,
    screen: typeof args.screen === "boolean" ? args.screen : undefined,
    x: readOptionalNumber(args.x),
    y: readOptionalNumber(args.y),
    xPct: readOptionalNumber(args.x_pct),
    yPct: readOptionalNumber(args.y_pct),
    fromX: readOptionalNumber(args.from_x),
    fromY: readOptionalNumber(args.from_y),
    fromXPct: readOptionalNumber(args.from_x_pct),
    fromYPct: readOptionalNumber(args.from_y_pct),
    toX: readOptionalNumber(args.to_x),
    toY: readOptionalNumber(args.to_y),
    toXPct: readOptionalNumber(args.to_x_pct),
    toYPct: readOptionalNumber(args.to_y_pct),
    durationMs: readOptionalNumber(args.duration_ms),
    button:
      isOneOf(args.button, ["right", "double", "triple", "middle"])
        ? args.button
        : "left",
    text: readOptionalString(args.text),
    pressEnter: Boolean(args.press_enter),
    keys: readTrimmedString(args.keys),
    mediaAction:
      isOneOf(args.media_action, ["play", "pause", "next", "previous", "mute", "volume_up", "volume_down"])
        ? args.media_action
        : "play_pause",
    direction:
      isOneOf(args.direction, ["up", "left", "right"])
        ? args.direction
        : "down",
    amount: readOptionalNumber(args.amount),
    windowAction:
      isOneOf(args.window_action, ["minimize", "maximize", "restore", "close"])
        ? args.window_action
        : alias?.windowAction ?? "focus",
    target: readTrimmedString(args.target),
    script: readOptionalString(args.script),
    steps: normalizedBatchSteps,
    mouseSteps: normalizedMouseSteps,
    keepFocus: controlDeviceAuthorized,
    contact: readTrimmedString(args.contact),
    messages: Array.isArray(args.messages)
      ? args.messages
          .map((m) => String(m ?? "").trim())
          .filter(Boolean)
          .slice(0, 15)
      : undefined,
    extractMode:
      isOneOf(args.extract_mode, ["article", "tables", "items", "forms", "links"])
        ? args.extract_mode
        : "auto",
    formTitle:
      readTrimmedString(args.form_title),
    formDescription:
      readTrimmedString(args.form_description),
    questions: Array.isArray(args.questions)
      ? args.questions.slice(0, 15).map((q) => {
          const rec = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
          return {
            question: String(rec.question ?? "").trim(),
            options: Array.isArray(rec.options)
              ? rec.options.map((o) => String(o ?? "").trim()).filter(Boolean)
              : undefined,
          };
        })
      : undefined,
    ...(invalidAction ? { invalidAction } : {}),
  };
  return ctrlParams;
}
