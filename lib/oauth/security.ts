import { isPrivateOrLinkLocalHostname } from "@/lib/request-security";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export interface UrlValidationResult {
  ok: boolean;
  url?: URL;
  error?: string;
}

/**
 * Validates external OAuth / MCP URLs:
 * - Rejects embedded userinfo (user:pass@host) and control chars
 * - Blocks private networks, link-local, cloud metadata, and IPv4-mapped IPv6 even over HTTPS
 * - Allows exact loopback (127.0.0.1 / localhost / ::1) only when allowLoopbackHttp !== false
 * - Requires HTTPS for all non-loopback hosts
 */
export function validateOAuthUrl(
  raw: string,
  options?: { allowLoopbackHttp?: boolean }
): UrlValidationResult {
  const trimmed = (raw || "").trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return { ok: false, error: "Invalid or malformed OAuth URL." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Invalid URL syntax." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URLs containing embedded credentials are not allowed." };
  }
  const hostLower = parsed.hostname.toLowerCase();
  const bareHost = hostLower.replace(/^\[|\]$/g, "");
  const isLoopback = LOOPBACK_HOSTS.has(hostLower) || LOOPBACK_HOSTS.has(bareHost);

  if (isLoopback) {
    if (options?.allowLoopbackHttp === false) {
      return { ok: false, error: "Loopback targets are only permitted in local desktop mode." };
    }
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return { ok: true, url: parsed };
    }
    return { ok: false, error: "Unsupported protocol for loopback OAuth URL." };
  }

  if (isPrivateOrLinkLocalHostname(bareHost)) {
    return { ok: false, error: "Private network and cloud metadata hosts are blocked." };
  }

  if (parsed.protocol === "https:") {
    return { ok: true, url: parsed };
  }
  return { ok: false, error: "OAuth endpoints must use HTTPS (or loopback HTTP in desktop mode)." };
}

/**
 * Locks OAuth redirect_uri strictly to Bitter AI's local loopback callback route
 * with no query parameters or fragments (RFC 6749 §3.1.2).
 */
export function validateLoopbackRedirectUri(raw: string): UrlValidationResult {
  const check = validateOAuthUrl(raw, { allowLoopbackHttp: true });
  if (!check.ok || !check.url) return check;
  const hostLower = check.url.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(hostLower)) {
    return { ok: false, error: "OAuth redirect URI must target loopback (127.0.0.1 or localhost)." };
  }
  if (check.url.pathname !== "/api/oauth/callback") {
    return { ok: false, error: "OAuth redirect URI must use /api/oauth/callback." };
  }
  if (check.url.search || check.url.hash) {
    return { ok: false, error: "OAuth redirect URI must not contain query or fragment." };
  }
  return { ok: true, url: check.url };
}

export function normalizeResourceUrlForCompare(raw: string | undefined): string {
  if (!raw) return "";
  try {
    const u = new URL(raw.trim());
    const cleanPath = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.origin.toLowerCase()}${cleanPath}`;
  } catch {
    return raw.trim().replace(/\/+$/, "").toLowerCase();
  }
}

export function deriveBrandNameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const parts = parsed.hostname.replace(/^www\./i, "").split(".").filter(Boolean);
    const base =
      parts.length >= 2 && (parts[0] === "mcp" || parts[0] === "api" || parts[0] === "auth")
        ? parts[1]
        : parts[0] || parsed.hostname;
    return base.charAt(0).toUpperCase() + base.slice(1);
  } catch {
    return "OAuth Service";
  }
}

export function deriveBrandIconUrl(rawUrl: string, explicitIconUrl?: string): string | undefined {
  if (explicitIconUrl) {
    const checked = validateOAuthUrl(explicitIconUrl, { allowLoopbackHttp: false });
    if (checked.ok && checked.url && checked.url.protocol === "https:") {
      return checked.url.toString();
    }
  }
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (!host || LOOPBACK_HOSTS.has(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host) || isPrivateOrLinkLocalHostname(host)) {
      return undefined;
    }
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`;
  } catch {
    return undefined;
  }
}

export function redactOAuthErrorText(raw: string): string {
  return (raw || "")
    .replace(
      /\b(access_token|refresh_token|client_secret|id_token|code_verifier)["']?\s*[:=]\s*["']?[^\s"',}&]+/gi,
      "$1=[REDACTED]"
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]")
    .slice(0, 320);
}
