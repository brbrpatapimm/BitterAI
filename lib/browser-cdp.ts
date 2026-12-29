import "server-only";

export { DEFAULT_CDP_PORT } from "@/lib/browser/types";
export type {
  CdpActionResult,
  CdpBatchStep,
  CdpDomElement,
  CdpInspectResult,
  CdpStatusResult,
  CdpTabInfo,
  GoogleFormQuestionInput,
} from "@/lib/browser/types";
export {
  getCdpStatus,
  invalidateCdpTabsCache,
} from "@/lib/browser/pool";
export {
  cdpControlVideo,
  cdpNavigate,
} from "@/lib/browser/navigation";
export { cdpSearchYouTube } from "@/lib/browser/youtube";
export {
  cdpClickText,
  cdpEvalJs,
} from "@/lib/browser/dom-actions";
export {
  cdpPressKey,
  cdpScroll,
  cdpTypeText,
} from "@/lib/browser/dom-input";
export { cdpInspectDom } from "@/lib/browser/dom-inspect";
export { cdpBatchActions } from "@/lib/browser/batch";
export {
  isMatchingChatHeader,
  isWhatsAppSubtitleNoise,
  rankFuzzyContactMatches,
} from "@/lib/browser/whatsapp-matching";
export { cdpWhatsAppSend } from "@/lib/browser/whatsapp-send";
export { cdpGoogleFormsBuild } from "@/lib/browser/google-forms";
export { cdpExtractPageContent } from "@/lib/browser/page-extract";
export { cdpCheckPageHealth } from "@/lib/browser/page-health";
export {
  enableBrowserBackgroundControl,
  getCompactLiveBrowserContext,
} from "@/lib/browser/launcher";
export {
  detectInstalledBrowsers,
  getBrowserSkin,
  ISOLATED_CDP_PORT,
  SUPPORTED_BROWSER_IDS,
  type BrowserId,
  type BrowserSkin,
  type InstalledBrowserInfo,
} from "@/lib/browser/browser-catalog";
export {
  getActiveBrowserCdpPort,
  isManualControlPaused,
  reportAiBrowserActivity,
  type AiBrowserActivity,
  type AiCursorStatus,
  type VirtualBrowserSnapshot,
} from "@/lib/browser/live-mirror-state";
