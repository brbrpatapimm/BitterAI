import "server-only";

import { getActiveBrowserCdpPort, getLiveMirrorInternalState, reportAiBrowserActivity } from "./live-mirror-state";
import { buildPageExtractScript } from "./page-extract-script";
import { listCdpPageTabs, pickBestTab } from "./pool";
import { CdpSession } from "./session";
import { type CdpActionResult } from "./types";

export async function cdpExtractPageContent(
  options?: {
    tabMatch?: string;
    selector?: string;
    mode?: "auto" | "article" | "tables" | "items" | "forms" | "links";
  },
  port = getActiveBrowserCdpPort()
): Promise<CdpActionResult> {
  let tabs = await listCdpPageTabs(port, false);
  if (tabs.length === 0) tabs = await listCdpPageTabs(port, true);
  const tab = pickBestTab(tabs, options?.tabMatch, getLiveMirrorInternalState().activeTabId);
  if (!tab?.webSocketDebuggerUrl) {
    return {
      ok: false,
      method: "cdp_extract_page",
      error: `No matching open browser tab found on CDP port ${port}.`,
    };
  }

  reportAiBrowserActivity({ status: "Analyzing", targetLabel: tab.title });

  const mode = options?.mode || "auto";
  const customSelector = (options?.selector || "").trim();
  const session = await CdpSession.acquire(tab.webSocketDebuggerUrl);

  try {
    const extracted = await session.evalJson<{
      url: string;
      title: string;
      pageType: string;
      metadata: Record<string, string>;
      jsonLd: unknown[];
      headings: string[];
      tables: string[];
      items: Array<{ title: string; meta?: string; price?: string; href?: string }>;
      formFields: Array<{
        label: string;
        type: string;
        value?: string;
        required?: boolean;
        options?: string[];
      }>;
      mainText: string;
      links: Array<{ text: string; href: string }>;
    }>(buildPageExtractScript(mode, customSelector));

    if (!extracted) {
      return {
        ok: false,
        method: "cdp_extract_page",
        error: "Failed to extract page content from browser tab.",
      };
    }

    return {
      ok: true,
      method: "cdp_extract_page",
      url: extracted.url,
      title: extracted.title,
      detail: `Extracted ${extracted.pageType} content from "${extracted.title}" (${extracted.tables.length} tables, ${extracted.items.length} items, ${extracted.formFields.length} form fields, ${extracted.mainText.length} chars text).`,
      data: extracted,
    };
  } catch (err) {
    return {
      ok: false,
      method: "cdp_extract_page",
      error: err instanceof Error ? err.message : "Live page extraction failed",
    };
  }
}
