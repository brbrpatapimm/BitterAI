"use client";

type TauriGlobal = {
  __TAURI__?: {
    core?: {
      invoke?: <T = unknown>(
        cmd: string,
        args?: Record<string, unknown>
      ) => Promise<T>;
    };
    event?: {
      listen?: <T = unknown>(
        event: string,
        handler: (event: { payload: T }) => void
      ) => Promise<() => void>;
    };
  };
  __TAURI_INTERNALS__?: {
    invoke?: <T = unknown>(
      cmd: string,
      args?: Record<string, unknown>
    ) => Promise<T>;
  };
};

export function isTauriDesktop(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as TauriGlobal;
  return Boolean(
    typeof w.__TAURI__?.core?.invoke === "function" ||
      typeof w.__TAURI_INTERNALS__?.invoke === "function" ||
      "__TAURI_INTERNALS__" in window ||
      "__TAURI__" in window
  );
}

export async function invokeTauri<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (typeof window === "undefined") {
    throw new Error("Window is not available");
  }
  const w = window as unknown as TauriGlobal;
  if (w.__TAURI__?.core && typeof w.__TAURI__.core.invoke === "function") {
    return await w.__TAURI__.core.invoke<T>(cmd, args);
  }
  if (w.__TAURI_INTERNALS__ && typeof w.__TAURI_INTERNALS__.invoke === "function") {
    return await w.__TAURI_INTERNALS__.invoke<T>(cmd, args);
  }
  throw new Error("Tauri IPC is not available");
}

export async function listenTauriEvent<T = unknown>(
  eventName: string,
  handler: (payload: T) => void
): Promise<() => void> {
  if (typeof window === "undefined") return () => {};
  const w = window as unknown as TauriGlobal;
  if (typeof w.__TAURI__?.event?.listen === "function") {
    try {
      return await w.__TAURI__.event.listen<T>(eventName, (ev) => handler(ev.payload));
    } catch {
      return () => {};
    }
  }
  return () => {};
}

export async function windowMinimize(): Promise<void> {
  try {
    await invokeTauri("plugin:window|minimize");
  } catch {
    await invokeTauri("window_minimize");
  }
}

export async function windowIsMaximized(): Promise<boolean> {
  try {
    return await invokeTauri<boolean>("plugin:window|is_maximized");
  } catch {
    return await invokeTauri<boolean>("window_is_maximized");
  }
}

export async function windowToggleMaximize(): Promise<boolean> {
  try {
    await invokeTauri("plugin:window|toggle_maximize");
    return await windowIsMaximized().catch(() => false);
  } catch {
    return await invokeTauri<boolean>("window_toggle_maximize");
  }
}

export async function windowClose(): Promise<void> {
  try {
    await invokeTauri("plugin:window|close");
  } catch {
    await invokeTauri("window_close");
  }
}

export async function windowSetMode(mode: "auth" | "workspace"): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    await invokeTauri("window_set_mode", { mode });
  } catch {
    // Fallback to official core:window plugin commands (guaranteed allowed on remote localhost)
    if (mode === "workspace") {
      await invokeTauri("plugin:window|set_min_size", {
        value: { Logical: { width: 760, height: 520 } },
      }).catch(() => {});
      await invokeTauri("plugin:window|maximize").catch(() => {});
    } else {
      await invokeTauri("plugin:window|unmaximize").catch(() => {});
      await invokeTauri("plugin:window|set_min_size", {
        value: { Logical: { width: 420, height: 540 } },
      }).catch(() => {});
      await invokeTauri("plugin:window|set_size", {
        value: { Logical: { width: 460, height: 600 } },
      }).catch(() => {});
      await invokeTauri("plugin:window|center").catch(() => {});
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("resize"));
  }
}

export async function pickLocalFolder(initialDir?: string): Promise<string | null> {
  if (isTauriDesktop()) {
    try {
      const res = await invokeTauri<string | null>("pick_local_folder", {
        initialDir: initialDir || null,
      });
      return res && res.trim() ? res.trim() : null;
    } catch {
      // Fall through to embedded local server fallback
    }
  }

  try {
    const res = await fetch("/api/local/folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "pick", initialDir }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { path?: string | null };
    return data.path?.trim() || null;
  } catch {
    return null;
  }
}

export async function openInExplorer(targetPath?: string): Promise<boolean> {
  if (isTauriDesktop()) {
    try {
      await invokeTauri("open_in_explorer", { path: targetPath || "" });
      return true;
    } catch {
      // Fall through to embedded local server fallback
    }
  }

  try {
    const res = await fetch("/api/local/folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "open", path: targetPath || "" }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function openExternalUrl(rawUrl: string): Promise<boolean> {
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;

  if (isTauriDesktop()) {
    try {
      await invokeTauri("open_desktop_auth", { url: trimmed });
      return true;
    } catch {
      // Fall through to window.open fallback
    }
  }

  if (typeof window !== "undefined") {
    window.open(trimmed, "_blank", "noopener,noreferrer");
    return true;
  }
  return false;
}

export interface OpenInAppBrowserOptions {
  url: string;
  title?: string;
  windowKey?: string;
  width?: number;
  height?: number;
}

function validateInAppBrowserUrl(raw: string): string | null {
  const trimmed = (raw || "").trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
  if (parsed.protocol === "https:") return parsed.toString();
  if (parsed.protocol === "http:" && isLoopback) return parsed.toString();
  return null;
}

export async function openInAppBrowser(
  options: OpenInAppBrowserOptions
): Promise<{ ok: boolean; via: "tauri" | "popup" | "none" }> {
  const safeUrl = validateInAppBrowserUrl(options.url);
  if (!safeUrl) return { ok: false, via: "none" };
  const rawKey = options.windowKey || "oauth";
  const safePopupKey = rawKey
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 40) || "oauth";

  if (isTauriDesktop()) {
    try {
      await invokeTauri<string>("open_in_app_browser", {
        url: safeUrl,
        title: options.title ?? null,
        windowKey: rawKey,
        width: options.width ?? 520,
        height: options.height ?? 680,
      });
      return { ok: true, via: "tauri" };
    } catch {
      // Fall through to popup fallback
    }
  }

  if (typeof window !== "undefined") {
    const w = Math.round(options.width ?? 520);
    const h = Math.round(options.height ?? 680);
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
    const win = window.open(
      safeUrl,
      `bitter_oauth_${safePopupKey}`,
      `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`
    );
    return { ok: Boolean(win), via: win ? "popup" : "none" };
  }
  return { ok: false, via: "none" };
}

export async function closeInAppBrowser(windowKey = "oauth"): Promise<void> {
  if (!isTauriDesktop()) return;
  try {
    await invokeTauri("close_in_app_browser", { windowKey: windowKey || "oauth" });
  } catch {
    // Non-fatal
  }
}
