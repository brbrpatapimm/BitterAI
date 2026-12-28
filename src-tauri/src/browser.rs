use serde::Serialize;
use std::thread;
use std::time::Duration;
use tauri::{Emitter, Manager, Theme, Url, WebviewUrl, WebviewWindowBuilder};

#[derive(Clone, Serialize)]
struct OAuthCallbackPayload {
    label: String,
    path: String,
}

const BROWSER_LABEL_PREFIX: &str = "bitter-browser-";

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

fn sanitize_window_label(raw_key: Option<&str>) -> String {
    let cleaned: String = raw_key
        .unwrap_or("oauth")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(36)
        .collect();
    let suffix = if cleaned.is_empty() {
        "oauth".to_string()
    } else {
        cleaned.to_lowercase()
    };
    format!("{}{}", BROWSER_LABEL_PREFIX, suffix)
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
    let host_label = parsed_url.host_str().unwrap_or("External");
    let safe_title = title
        .as_deref()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(|t| format!("{} — {}", t.chars().take(64).collect::<String>(), host_label))
        .unwrap_or_else(|| format!("Bitter AI — {}", host_label));

    let win_w = width.unwrap_or(520.0).clamp(420.0, 1280.0);
    let win_h = height.unwrap_or(680.0).clamp(520.0, 960.0);

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.set_title(&safe_title);
        let _ = existing.navigate(parsed_url);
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
        .theme(Some(Theme::Dark));

    builder.build().map_err(|e| format!("Failed to open in-app browser: {}", e))?;
    Ok(label)
}

#[tauri::command]
pub(crate) async fn close_in_app_browser(
    app: tauri::AppHandle,
    window_key: Option<String>,
) -> Result<(), String> {
    let label = sanitize_window_label(window_key.as_deref());
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.close();
    }
    Ok(())
}

/// Handles OAuth loopback callback completion inside any `bitter-browser-*` WebView2
/// window: notifies the main window immediately and closes the popup after a brief beat.
pub(crate) fn handle_browser_page_load(webview: &tauri::Webview, url: &Url) {
    let label = webview.label().to_string();
    if !label.starts_with(BROWSER_LABEL_PREFIX) {
        return;
    }
    let host = url.host_str().unwrap_or("");
    if !is_loopback_host(host) || url.path() != "/api/oauth/callback" {
        return;
    }

    let handle = webview.app_handle().clone();
    let payload = OAuthCallbackPayload {
        label: label.clone(),
        path: url.path().to_string(),
    };
    let _ = handle.emit("bitter://oauth-complete", payload);

    thread::spawn(move || {
        thread::sleep(Duration::from_millis(950));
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
