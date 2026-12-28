use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use tauri::{Emitter, Manager, Theme, Url, WebviewUrl, WebviewWindowBuilder};

const BROWSER_LABEL_PREFIX: &str = "bitter-browser-";

#[derive(Clone, Serialize)]
struct OAuthCallbackPayload {
    label: String,
    path: String,
}

static WINDOW_GEN: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();

fn next_window_generation(label: &str) -> u64 {
    let map = WINDOW_GEN.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(mut guard) = map.lock() else {
        return 1;
    };
    let next = guard.get(label).copied().unwrap_or(0).saturating_add(1);
    guard.insert(label.to_string(), next);
    next
}

fn current_window_generation(label: &str) -> u64 {
    let map = WINDOW_GEN.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(guard) = map.lock() else {
        return 0;
    };
    guard.get(label).copied().unwrap_or(0)
}

fn is_loopback_host(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

fn validate_browser_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("URL is invalid".into());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "Malformed URL".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URLs with embedded credentials are not allowed".into());
    }
    let scheme = parsed.scheme();
    let host = parsed.host_str().unwrap_or("");
    if scheme == "https" {
        return Ok(parsed);
    }
    if scheme == "http" && is_loopback_host(host) {
        return Ok(parsed);
    }
    Err("In-app browser only allows HTTPS or loopback HTTP URLs".into())
}

fn short_fnv_hex(input: &str) -> String {
    let mut hash: u32 = 2166136261;
    for byte in input.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(16777619);
    }
    format!("{:08x}", hash)
}

fn sanitize_window_label(raw_key: Option<&str>) -> String {
    let key = raw_key.unwrap_or("oauth");
    let cleaned: String = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect();
    let prefix = if cleaned.is_empty() {
        "oauth".to_string()
    } else {
        cleaned.to_lowercase()
    };
    format!("{}{}-{}", BROWSER_LABEL_PREFIX, prefix, short_fnv_hex(key))
}

#[tauri::command]
pub(crate) async fn open_in_app_browser(
    app: tauri::AppHandle,
    url: String,
    title: Option<String>,
    window_key: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<String, String> {
    let parsed_url = validate_browser_url(&url)?;
    let label = sanitize_window_label(window_key.as_deref());
    let _gen = next_window_generation(&label);
    let host_label = parsed_url.host_str().unwrap_or("External");
    let safe_title = title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(|t| format!("{} — {}", t.chars().take(64).collect::<String>(), host_label))
        .unwrap_or_else(|| format!("Bitter AI — {}", host_label));

    let win_w = width
        .filter(|v| v.is_finite())
        .unwrap_or(520.0)
        .clamp(420.0, 1280.0);
    let win_h = height
        .filter(|v| v.is_finite())
        .unwrap_or(680.0)
        .clamp(520.0, 960.0);

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.set_title(&safe_title);
        existing
            .navigate(parsed_url)
            .map_err(|e| format!("Failed to navigate in-app browser: {}", e))?;
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(label);
    }

    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(parsed_url))
        .title(&safe_title)
        .inner_size(win_w, win_h)
        .min_inner_size(420.0, 520.0)
        .center()
        .resizable(true)
        .focused(true)
        .theme(Some(Theme::Dark))
        .on_navigation(|nav_url| {
            let scheme = nav_url.scheme();
            if scheme == "https" || scheme == "about" {
                return true;
            }
            scheme == "http" && is_loopback_host(nav_url.host_str().unwrap_or(""))
        });

    builder
        .build()
        .map_err(|e| format!("Failed to open in-app browser: {}", e))?;
    Ok(label)
}

#[tauri::command]
pub(crate) async fn close_in_app_browser(
    app: tauri::AppHandle,
    window_key: Option<String>,
) -> Result<(), String> {
    let label = sanitize_window_label(window_key.as_deref());
    let _ = next_window_generation(&label);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.close();
    }
    Ok(())
}

pub(crate) fn close_all_in_app_browsers(app: &tauri::AppHandle) {
    for (label, win) in app.webview_windows() {
        if label.starts_with(BROWSER_LABEL_PREFIX) {
            let _ = next_window_generation(&label);
            let _ = win.close();
        }
    }
}

/// Handles OAuth loopback callback completion inside any `bitter-browser-*` WebView2
/// window: notifies the main window immediately and closes the popup only if no
/// newer OAuth flow reused the same window label.
pub(crate) fn handle_browser_page_load(webview: &tauri::Webview, url: &Url) {
    let label = webview.label().to_string();
    if !label.starts_with(BROWSER_LABEL_PREFIX) {
        return;
    }
    let host = url.host_str().unwrap_or("");
    if url.scheme() != "http" || !is_loopback_host(host) || url.path() != "/api/oauth/callback" {
        return;
    }

    let gen_at_callback = current_window_generation(&label);
    let has_error = url
        .query_pairs()
        .any(|(k, v)| k == "error" && !v.trim().is_empty());
    let close_delay_ms = if has_error { 2500 } else { 950 };

    let handle = webview.app_handle().clone();
    let payload = OAuthCallbackPayload {
        label: label.clone(),
        path: url.path().to_string(),
    };
    let _ = handle.emit("bitter://oauth-complete", payload);

    thread::spawn(move || {
        thread::sleep(Duration::from_millis(close_delay_ms));
        if current_window_generation(&label) != gen_at_callback {
            return;
        }
        if let Some(popup) = handle.get_webview_window(&label) {
            let _ = popup.close();
        }
        if let Some(main_win) = handle.get_webview_window("main") {
            let _ = main_win.show();
            let _ = main_win.unminimize();
            let _ = main_win.set_focus();
        }
    });
}
