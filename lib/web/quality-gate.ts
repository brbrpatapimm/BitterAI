export type WebQualityStatus =
  | "ok"
  | "login_wall"
  | "captcha"
  | "empty_shell"
  | "soft_404"
  | "rate_limited"
  | "access_denied"
  | "server_error"
  | "error";

export type WebFailureCategory =
  | "dns"
  | "timeout"
  | "blocked"
  | "rate_limited"
  | "login_required"
  | "captcha"
  | "empty_render"
  | "soft_404"
  | "server_error"
  | "extraction_failed"
  | "invalid_url"
  | "ssrf_blocked"
  | "budget_exceeded";

export interface WebQualityAssessment {
  status: WebQualityStatus;
  acceptable: boolean;
  shouldEscalateEngine: boolean;
  failureCategory?: WebFailureCategory;
  reason?: string;
}

const CAPTCHA_STRONG_RE =
  /\b(?:verify you are human|please verify you are a human|i['’]?m not a robot|attention required!\s*\|\s*cloudflare|just a moment\.\.\.|checking your browser before accessing|complete the captcha)\b/i;

const CAPTCHA_WIDGET_RE = /\b(?:cloudflare turnstile|hcaptcha|recaptcha)\b/i;

const DOCS_REFERENCE_HINT_RE =
  /(?:\/docs(?:\/|$)|\/api(?:\/|$)|\/reference(?:\/|$)|\/guides?(?:\/|$)|\b(?:mdn|rfc\s*\d+|http\s+404|api\s+reference|documentation|developer\s+guide|docs)\b)/i;

const LOGIN_WALL_TITLE_RE =
  /^(?:sign\s*in|log\s*in|login|authenticate|account\s+login|member\s+login|sso\s+login)\b/i;

const LOGIN_WALL_BODY_RE =
  /\b(?:sign in to continue|log in to continue|please sign in|please log in|enter your password|forgot your password|sign in with google|create an account to view|you must be logged in|authentication required)\b/i;

const LOGIN_URL_PATH_RE = /(?:^|\/)(?:login|signin|sign-in|auth\/login|oauth\/authorize|sso)(?:\/|$|\?)/i;

const SOFT_404_TITLE_RE =
  /\b(?:404\b|page\s+not\s+found|not\s+found\s*[-|]|doesn['’]t\s+exist|cannot\s+be\s+found)\b/i;

const SOFT_404_BODY_RE =
  /\b(?:404\s*[-:—]\s*(?:page\s+)?not\s+found|the\s+page\s+you\s+(?:are\s+looking\s+for|requested)\s+(?:could\s+not\s+be\s+found|does\s+not\s+exist|doesn['’]t\s+exist)|sorry,\s+we\s+couldn['’]t\s+find\s+that\s+page)\b/i;

const JS_SHELL_RE =
  /\b(?:enable\s+javascript|please\s+enable\s+javascript|javascript\s+is\s+required|please\s+enable\s+cookies|__next_error__|you\s+need\s+to\s+enable\s+javascript\s+to\s+run\s+this\s+app)\b/i;

const ACCESS_DENIED_RE =
  /\b(?:access\s+denied|403\s+forbidden|you\s+don['’]t\s+have\s+permission\s+to\s+access|request\s+blocked\s+by\s+(?:waf|cloudflare|akamai|cloudfront))\b/i;

const RATE_LIMITED_RE =
  /\b(?:too\s+many\s+requests|rate\s+limit\s+exceeded|429\s+too\s+many|temporarily\s+throttled)\b/i;

/**
 * Evaluates a fetched page BEFORE accepting it as usable content.
 * Detects login walls, CAPTCHAs, soft-404s, access blocks, rate limits, and empty JS shells
 * even when the origin returns HTTP 200.
 */
export function assessWebDocumentQuality(input: {
  url: string;
  statusCode?: number;
  title?: string;
  text: string;
  hasStructuredData?: boolean;
  hasTables?: boolean;
  description?: string;
}): WebQualityAssessment {
  const statusCode = input.statusCode;
  const title = (input.title || "").trim();
  const text = (input.text || "").trim();
  const head = text.slice(0, 800);

  if (statusCode === 429 || (text.length < 900 && RATE_LIMITED_RE.test(`${title}\n${head}`))) {
    return {
      status: "rate_limited",
      acceptable: false,
      shouldEscalateEngine: false,
      failureCategory: "rate_limited",
      reason: "Origin rate-limited the request (HTTP 429 / throttled).",
    };
  }

  if (statusCode === 401) {
    return {
      status: "login_wall",
      acceptable: false,
      shouldEscalateEngine: false,
      failureCategory: "login_required",
      reason: "Page requires authentication (HTTP 401).",
    };
  }

  if (statusCode === 403 || (text.length < 900 && ACCESS_DENIED_RE.test(`${title}\n${head}`))) {
    return {
      status: "access_denied",
      acceptable: false,
      shouldEscalateEngine: false,
      failureCategory: "blocked",
      reason: "Access denied by origin or WAF (HTTP 403).",
    };
  }

  if (statusCode === 404 || statusCode === 410) {
    return {
      status: "soft_404",
      acceptable: false,
      shouldEscalateEngine: false,
      failureCategory: "soft_404",
      reason: `Page not found (HTTP ${statusCode}).`,
    };
  }

  if (typeof statusCode === "number" && statusCode >= 500 && statusCode <= 599) {
    return {
      status: "server_error",
      acceptable: false,
      shouldEscalateEngine: false,
      failureCategory: "server_error",
      reason: `Origin returned server error (HTTP ${statusCode}).`,
    };
  }

  let pathname = "";
  try {
    pathname = new URL(input.url).pathname;
  } catch {
    pathname = "";
  }
  const isDocsOrReference =
    (text.length >= 450 || Boolean(input.hasStructuredData)) &&
    DOCS_REFERENCE_HINT_RE.test(`${pathname} ${title}`);

  if (
    !isDocsOrReference &&
    ((text.length < 2_200 && CAPTCHA_STRONG_RE.test(`${title}\n${head}`)) ||
      (text.length < 1_200 && CAPTCHA_WIDGET_RE.test(`${title}\n${head}`)))
  ) {
    return {
      status: "captcha",
      acceptable: false,
      shouldEscalateEngine: false,
      failureCategory: "captcha",
      reason: "CAPTCHA or anti-bot challenge page detected.",
    };
  }

  // Detect HTTP 200 login walls (short page with login path/title/form copy, not an article/docs mentioning login)
  const shortPage = text.length < 1_400;
  if (
    shortPage &&
    !isDocsOrReference &&
    (LOGIN_WALL_TITLE_RE.test(title) ||
      (LOGIN_URL_PATH_RE.test(pathname) && LOGIN_WALL_BODY_RE.test(head)) ||
      (text.length < 700 && LOGIN_WALL_BODY_RE.test(head)))
  ) {
    return {
      status: "login_wall",
      acceptable: false,
      shouldEscalateEngine: false,
      failureCategory: "login_required",
      reason: "Login or sign-in wall detected on HTTP 200 response.",
    };
  }

  // Detect HTTP 200 soft-404 pages (skip technical documentation about HTTP 404)
  if (
    text.length < 1_200 &&
    !isDocsOrReference &&
    (SOFT_404_TITLE_RE.test(title) || SOFT_404_BODY_RE.test(head))
  ) {
    return {
      status: "soft_404",
      acceptable: false,
      shouldEscalateEngine: false,
      failureCategory: "soft_404",
      reason: "Soft 404 / page-not-found error page returned with HTTP 200.",
    };
  }

  const isJsShell = JS_SHELL_RE.test(head);
  const hasGoodContent =
    text.length >= 260 ||
    Boolean(input.hasStructuredData) ||
    Boolean(input.hasTables) ||
    (Boolean(title) && text.length >= 85 && !isJsShell) ||
    (Boolean(title) && Boolean(input.description) && (input.description?.length ?? 0) >= 40 && !isJsShell);

  if (!hasGoodContent || (isJsShell && text.length < 400)) {
    return {
      status: "empty_shell",
      acceptable: false,
      shouldEscalateEngine: true,
      failureCategory: "empty_render",
      reason: isJsShell
        ? "JavaScript app shell requires client-side rendering."
        : "Page contained too little readable content; needs JS render escalation.",
    };
  }

  return {
    status: "ok",
    acceptable: true,
    shouldEscalateEngine: false,
  };
}

const SAFE_SUBPROCESS_ENV_KEYS = [
  "PATH",
  "Path",
  "PATHEXT",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "ComSpec",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "LOCALAPPDATA",
  "APPDATA",
  "LANG",
  "LC_ALL",
  "NO_COLOR",
] as const;

/**
 * Constructs a minimal subprocess environment for isolated web renderers (Blood / headless browsers)
 * so user API keys, OAuth tokens, and Supabase secrets in `process.env` are NEVER leaked to renderers.
 */
export function buildMinimalSubprocessEnv(
  sourceEnv: Record<string, string | undefined> = process.env
): NodeJS.ProcessEnv {
  const clean: Record<string, string> = {};
  for (const key of SAFE_SUBPROCESS_ENV_KEYS) {
    const val = sourceEnv[key];
    if (typeof val === "string" && val.length > 0) {
      clean[key] = val;
    }
  }
  return clean as NodeJS.ProcessEnv;
}
