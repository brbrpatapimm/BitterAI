import type OpenAI from "openai";

export function buildDesktopCaptureTools(): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return [
    {
      type: "function",
      function: {
        name: "capture_screenshot",
        description:
          "Capture a live screenshot of either a specific application window (e.g. 'brave', 'chrome', 'discord', 'code', 'spotify') OR the full Windows desktop screen, display the captured photo directly inside the chat UI, and visually analyze what is visible.",
        parameters: {
          type: "object",
          properties: {
            app: {
              type: "string",
              description:
                "Optional application or window name to capture specifically (e.g. 'brave', 'chrome', 'discord', 'code', 'youtube'). Omit to capture the full desktop.",
            },
            question: {
              type: "string",
              description:
                "What to inspect or extract from the captured screenshot (optional)",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "get_screen_activity",
        description:
          "Inspect the user's current foreground app, window title, open desktop windows, and recent background monitor activity timeline.",
        parameters: {
          type: "object",
          properties: {},
        },
      },
    },
    {
      type: "function",
      function: {
        name: "virtual_browser",
        description:
          "Operate Bitter AI's Built-in Chromium Browser in the right panel (works WITHOUT /control-device; never moves OS mouse). Use proactively for live web pages, localhost UI, clicking, typing, scrolling, DOM/console inspection, or viewport screenshots. COMPLETE THE FULL FLOW AUTONOMOUSLY: click routine interstitials/rewarded-ad/cookie/Continue/Start buttons and call action='wait_for' (up to 45s) through timers/redirects/boots; pause ONLY for CAPTCHA, private login/2FA, payment, or destructive actions. Use web_search/scrape_url for static reads.",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: [
                "open",
                "navigate",
                "inspect",
                "click",
                "type",
                "press_key",
                "scroll",
                "extract",
                "screenshot",
                "check_health",
                "list_tabs",
                "select_tab",
                "search_youtube",
                "eval_js",
                "batch",
                "batch_inspect_urls",
                "expand_sections",
                "wait_for",
              ],
              description:
                "Browser action. navigate/click/type/press_key/wait_for return pageText + indexed elements [1..20]. Use wait_for (up to 45s) for ads/timers/redirects/boots, batch_inspect_urls for 2-5 URLs, or batch for multi-step flows.",
            },
            url: { type: "string", description: "Target http(s) URL." },
            urls: {
              type: "array",
              items: { type: "string" },
              description: "Up to 5 URLs for batch_inspect_urls.",
            },
            open_new_tab: { type: "boolean", description: "Open in new tab." },
            index: { type: "number", description: "1-based element index." },
            element_name: { type: "string", description: "Visible label, aria-label, or placeholder." },
            selector: { type: "string", description: "CSS selector." },
            button: { type: "string", enum: ["left", "right", "double"] },
            text: { type: "string", description: "Text for action='type'." },
            clear_first: { type: "boolean", description: "Clear input before typing." },
            press_enter: { type: "boolean", description: "Press Enter after typing." },
            keys: { type: "string", description: "Key/shortcut (e.g. 'Enter', 'Escape', 'ctrl+a')." },
            direction: { type: "string", enum: ["up", "down"] },
            amount: { type: "number", description: "Scroll steps (default 5)." },
            search: { type: "string", description: "Filter keyword for inspect." },
            extract_mode: { type: "string", enum: ["auto", "article", "tables", "items", "forms", "links"] },
            tab_match: { type: "string", description: "Title/URL substring to match tab." },
            tab_id: { type: "string", description: "Tab ID for select_tab." },
            query: { type: "string", description: "Query for search_youtube." },
            autoplay: { type: "boolean", description: "Autoplay first YouTube result." },
            script: { type: "string", description: "JS snippet for eval_js." },
            steps: { type: "array", items: { type: "object" }, description: "Steps for batch." },
            timeout_ms: { type: "number", description: "Wait timeout ms (500-45000, default 15000)." },
            url_contains: { type: "string", description: "wait_for: URL substring match." },
            url_not_contains: { type: "string", description: "wait_for: URL substring exit." },
            text_contains: { type: "string", description: "wait_for: page text match." },
          },
          required: ["action"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "open_virtual_browser",
        description:
          "Open Bitter AI's Built-in Chromium Browser panel (optionally navigating to a URL) and list tabs + installed browsers for cookie sync. Use `virtual_browser` to interact.",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "Optional URL to open." },
            connect_isolated: { type: "boolean", description: "Legacy no-op flag." },
          },
        },
      },
    },
  ];
}

export function buildInspectImageTool(localCwd: string): OpenAI.Chat.Completions.ChatCompletionTool {
  return {
    type: "function",
    function: {
      name: "inspect_image",
      description: `Visually inspect, read text (OCR), and analyze an image file on the user's local computer (png, jpg, jpeg, webp, gif, bmp) relative to ${localCwd} or via absolute Windows path.`,
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Local image file path (e.g. 'Bitter Logo.png' or 'C:\\Users\\Administrator\\Desktop\\screenshot.png')",
          },
          question: {
            type: "string",
            description: "Specific question or analysis instruction about the image",
          },
        },
        required: ["path"],
      },
    },
  };
}
