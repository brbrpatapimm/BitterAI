use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl};

const NATIVE_TAB_LABEL_PREFIX: &str = "bitter-vb-tab-";
const DEFAULT_HOME_URL: &str = "https://www.google.com/";
const NATIVE_CDP_PORT: u16 = 9229;
const MAX_NATIVE_TABS: usize = 16;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeTabInfo {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) url: String,
    pub(crate) active: bool,
    pub(crate) loading: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeBrowserSnapshot {
    pub(crate) active_tab_id: Option<String>,
    pub(crate) tabs: Vec<NativeTabInfo>,
    pub(crate) visible: bool,
    pub(crate) cdp_port: u16,
}

#[derive(Clone, Copy)]
struct NativeBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Default for NativeBounds {
    fn default() -> Self {
        Self {
            x: 820.0,
            y: 112.0,
            width: 440.0,
            height: 680.0,
        }
    }
}

struct TabRecord {
    id: String,
    label: String,
    title: String,
    url: String,
    loading: bool,
}

#[derive(Clone)]
struct AiOverlayState {
    active: bool,
    status: String,
    x: f64,
    y: f64,
    target_label: Option<String>,
}

struct EmbeddedBrowserInner {
    tabs: Vec<TabRecord>,
    active_tab_id: Option<String>,
    bounds: NativeBounds,
    visible: bool,
    seq: u64,
    ensuring_initial_tab: bool,
    ai_overlay: Option<AiOverlayState>,
}

pub(crate) struct EmbeddedBrowserState(Mutex<EmbeddedBrowserInner>);

impl Default for EmbeddedBrowserState {
    fn default() -> Self {
        Self(Mutex::new(EmbeddedBrowserInner {
            tabs: Vec::new(),
            active_tab_id: None,
            bounds: NativeBounds::default(),
            visible: false,
            seq: 0,
            ensuring_initial_tab: false,
            ai_overlay: None,
        }))
    }
}

fn resolve_native_profile_dir() -> PathBuf {
    let base = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join(".bitter-ai").join("native-browser-profile");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn is_allowed_nav_url(url: &Url) -> bool {
    let scheme = url.scheme();
    if scheme == "https" || scheme == "http" {
        return url.username().is_empty() && url.password().is_none();
    }
    scheme == "about" && url.as_str().eq_ignore_ascii_case("about:blank")
}

fn normalize_user_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Url::parse(DEFAULT_HOME_URL).map_err(|e| e.to_string());
    }
    if trimmed.len() > 2048 || trimmed.chars().any(|c| c.is_control()) {
        return Err("URL is invalid".into());
    }
    if trimmed.eq_ignore_ascii_case("about:blank") {
        return Url::parse("about:blank").map_err(|e| e.to_string());
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("file:")
        || lower.starts_with("vbscript:")
        || lower.starts_with("chrome:")
        || lower.starts_with("edge:")
        || lower.starts_with("brave:")
        || lower.starts_with("devtools:")
        || lower.starts_with("view-source:")
    {
        return Err("Unsupported URL scheme in Virtual Browser".into());
    }

    let candidate = if lower.starts_with("http://") || lower.starts_with("https://") {
        trimmed.to_string()
    } else if !trimmed.contains(char::is_whitespace)
        && (lower.starts_with("localhost") || lower.starts_with("127.0.0.1"))
    {
        format!("http://{}", trimmed)
    } else if !trimmed.contains(char::is_whitespace) && trimmed.contains('.') {
        format!("https://{}", trimmed)
    } else {
        let mut search = Url::parse("https://www.google.com/search").map_err(|e| e.to_string())?;
        search.query_pairs_mut().append_pair("q", trimmed);
        search.to_string()
    };

    let parsed = Url::parse(&candidate).map_err(|_| "Malformed URL".to_string())?;
    if !is_allowed_nav_url(&parsed) {
        return Err("Only http:// and https:// URLs are allowed".into());
    }
    Ok(parsed)
}

fn clamp_bounds(x: f64, y: f64, width: f64, height: f64) -> NativeBounds {
    NativeBounds {
        x: if x.is_finite() { x.clamp(0.0, 12_000.0) } else { 0.0 },
        y: if y.is_finite() { y.clamp(0.0, 12_000.0) } else { 0.0 },
        width: if width.is_finite() {
            width.clamp(120.0, 8_000.0)
        } else {
            440.0
        },
        height: if height.is_finite() {
            height.clamp(120.0, 8_000.0)
        } else {
            600.0
        },
    }
}

fn resolve_native_tabs_file() -> PathBuf {
    let base = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join(".bitter-ai");
    let _ = fs::create_dir_all(&dir);
    dir.join("native-browser-tabs.txt")
}

fn persist_saved_tabs(urls: &[String]) {
    let path = resolve_native_tabs_file();
    let content = urls
        .iter()
        .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        .take(MAX_NATIVE_TABS)
        .cloned()
        .collect::<Vec<_>>()
        .join("\n");
    let _ = fs::write(path, content);
}

fn load_saved_tab_urls() -> Vec<String> {
    let path = resolve_native_tabs_file();
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    raw.lines()
        .map(|l| l.trim())
        .filter_map(|l| Url::parse(l).ok().filter(is_allowed_nav_url).map(|u| u.to_string()))
        .take(6)
        .collect()
}

fn snapshot_from_inner(inner: &EmbeddedBrowserInner) -> NativeBrowserSnapshot {
    NativeBrowserSnapshot {
        active_tab_id: inner.active_tab_id.clone(),
        visible: inner.visible,
        cdp_port: NATIVE_CDP_PORT,
        tabs: inner
            .tabs
            .iter()
            .map(|t| NativeTabInfo {
                id: t.id.clone(),
                title: t.title.clone(),
                url: t.url.clone(),
                active: inner.active_tab_id.as_deref() == Some(t.id.as_str()),
                loading: t.loading,
            })
            .collect(),
    }
}

fn emit_state_update(app: &tauri::AppHandle, snap: &NativeBrowserSnapshot) {
    if let Some(main_wv) = app.get_webview("main") {
        let _ = main_wv.emit("bitter://vb-state", snap.clone());
    } else {
        let _ = app.emit("bitter://vb-state", snap.clone());
    }
}

/// Snapshot the desired visibility & bounds plan while holding the mutex,
/// so WebView2 UI-thread calls are NEVER invoked under lock (prevents re-entrant deadlocks).
fn collect_visibility_plan(inner: &EmbeddedBrowserInner) -> (NativeBounds, Vec<(String, bool)>) {
    let plan = inner
        .tabs
        .iter()
        .map(|tab| {
            let is_active = inner.active_tab_id.as_deref() == Some(tab.id.as_str());
            (tab.label.clone(), inner.visible && is_active)
        })
        .collect();
    (inner.bounds, plan)
}

fn apply_visibility_plan(app: &tauri::AppHandle, bounds: NativeBounds, plan: Vec<(String, bool)>) {
    for (label, should_show) in plan {
        if let Some(wv) = app.get_webview(&label) {
            if should_show {
                let _ = wv.set_position(LogicalPosition::new(bounds.x, bounds.y));
                let _ = wv.set_size(LogicalSize::new(bounds.width, bounds.height));
                let _ = wv.show();
            } else {
                let _ = wv.hide();
            }
        }
    }
}

fn create_tab_internal(
    app: &tauri::AppHandle,
    raw_url: Option<&str>,
    initial_bounds: Option<NativeBounds>,
    make_visible: Option<bool>,
) -> Result<NativeBrowserSnapshot, String> {
    let parsed_url = normalize_user_url(raw_url.unwrap_or(DEFAULT_HOME_URL))?;
    let main_win = app
        .get_window("main")
        .ok_or_else(|| "Main desktop window not found".to_string())?;

    let (tab_id, label, bounds, should_show) = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        if inner.tabs.len() >= MAX_NATIVE_TABS {
            return Err(format!("Maximum of {} browser tabs reached", MAX_NATIVE_TABS));
        }
        if let Some(b) = initial_bounds {
            inner.bounds = b;
        }
        if let Some(v) = make_visible {
            inner.visible = v;
        }
        inner.seq += 1;
        let id = format!("tab_{}", inner.seq);
        let label = format!("{}{}", NATIVE_TAB_LABEL_PREFIX, inner.seq);
        (id, label, inner.bounds, inner.visible)
    };

    let profile_dir = resolve_native_profile_dir();
    let cdp_arg = format!(
        "--remote-debugging-port={} --remote-debugging-address=127.0.0.1",
        NATIVE_CDP_PORT
    );

    let nav_app = app.clone();
    let nav_tab_id = tab_id.clone();
    let title_app = app.clone();
    let title_tab_id = tab_id.clone();
    let new_win_app = app.clone();

    let builder = WebviewBuilder::new(&label, WebviewUrl::External(parsed_url.clone()))
        .data_directory(profile_dir)
        .additional_browser_args(&cdp_arg)
        .on_new_window(move |target_url, _features| {
            if is_allowed_nav_url(&target_url) {
                let app_handle = new_win_app.clone();
                let inner_handle = app_handle.clone();
                let url_str = target_url.to_string();
                let _ = app_handle.run_on_main_thread(move || {
                    // Never force visibility true on background window.open() popups
                    let _ = create_tab_internal(&inner_handle, Some(&url_str), None, None);
                });
            }
            NewWindowResponse::Deny
        })
        .on_navigation(move |nav_url| {
            if !is_allowed_nav_url(nav_url) {
                return false;
            }
            let url_str = nav_url.to_string();
            let snap_opt = {
                let st = nav_app.state::<EmbeddedBrowserState>();
                let res = if let Ok(mut guard) = st.0.lock() {
                    if let Some(tab) = guard.tabs.iter_mut().find(|t| t.id == nav_tab_id) {
                        tab.loading = true;
                        tab.url = url_str;
                        let urls: Vec<String> = guard.tabs.iter().map(|t| t.url.clone()).collect();
                        Some((snapshot_from_inner(&guard), urls))
                    } else {
                        None
                    }
                } else {
                    None
                };
                res
            };
            if let Some((snap, urls)) = snap_opt {
                persist_saved_tabs(&urls);
                emit_state_update(&nav_app, &snap);
            }
            true
        })
        .on_document_title_changed(move |_wv, new_title| {
            let clean = new_title.trim().to_string();
            if clean.is_empty() {
                return;
            }
            let snap_opt = {
                let st = title_app.state::<EmbeddedBrowserState>();
                let res = if let Ok(mut guard) = st.0.lock() {
                    if let Some(tab) = guard.tabs.iter_mut().find(|t| t.id == title_tab_id) {
                        if tab.title != clean {
                            tab.title = clean;
                            Some(snapshot_from_inner(&guard))
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    None
                };
                res
            };
            if let Some(snap) = snap_opt {
                emit_state_update(&title_app, &snap);
            }
        });

    let child_wv = main_win
        .add_child(
            builder,
            LogicalPosition::new(bounds.x, bounds.y),
            LogicalSize::new(bounds.width, bounds.height),
        )
        .map_err(|e| format!("Failed to create native browser tab: {}", e))?;

    if !should_show {
        let _ = child_wv.hide();
    }

    let initial_title = parsed_url
        .host_str()
        .map(|h| h.trim_start_matches("www.").to_string())
        .filter(|h| !h.is_empty())
        .unwrap_or_else(|| "New Tab".to_string());

    let (snap, plan_bounds, plan, urls) = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        inner.tabs.push(TabRecord {
            id: tab_id.clone(),
            label,
            title: initial_title,
            url: parsed_url.to_string(),
            loading: true,
        });
        inner.active_tab_id = Some(tab_id);
        let (pb, p) = collect_visibility_plan(&inner);
        let u: Vec<String> = inner.tabs.iter().map(|t| t.url.clone()).collect();
        (snapshot_from_inner(&inner), pb, p, u)
    };
    persist_saved_tabs(&urls);
    // Apply visibility & bounds outside the mutex lock (also honors any intervening vb_set_visible(false))
    apply_visibility_plan(app, plan_bounds, plan);
    emit_state_update(app, &snap);
    Ok(snap)
}

#[tauri::command]
pub(crate) async fn vb_get_state(app: tauri::AppHandle) -> Result<NativeBrowserSnapshot, String> {
    // Sync live URL directly from active WebView2 so SPA pushState navigations (YouTube, Next.js, GitHub)
    // always stay accurately reflected in the address bar!
    let active_target: Option<(String, String)> = {
        let state = app.state::<EmbeddedBrowserState>();
        let inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        inner
            .active_tab_id
            .as_deref()
            .and_then(|id| inner.tabs.iter().find(|t| t.id == id))
            .map(|t| (t.id.clone(), t.label.clone()))
    };
    let live_url = active_target
        .as_ref()
        .and_then(|(_, label)| app.get_webview(label))
        .and_then(|wv| wv.url().ok())
        .filter(is_allowed_nav_url)
        .map(|u| u.to_string());

    let (snap, changed_urls) = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        let mut urls_to_save: Option<Vec<String>> = None;
        if let (Some((act_id, _)), Some(u)) = (active_target, live_url) {
            if let Some(tab) = inner.tabs.iter_mut().find(|t| t.id == act_id) {
                if tab.url != u {
                    tab.url = u;
                    urls_to_save = Some(inner.tabs.iter().map(|t| t.url.clone()).collect());
                }
            }
        }
        (snapshot_from_inner(&inner), urls_to_save)
    };
    if let Some(urls) = changed_urls {
        persist_saved_tabs(&urls);
    }
    Ok(snap)
}

#[tauri::command]
pub(crate) async fn vb_ensure_tab(
    app: tauri::AppHandle,
    url: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: Option<bool>,
) -> Result<NativeBrowserSnapshot, String> {
    let next_bounds = clamp_bounds(x, y, width, height);
    let next_visible = visible.unwrap_or(true);

    let existing_result = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        inner.bounds = next_bounds;
        inner.visible = next_visible;
        if !inner.tabs.is_empty() || inner.ensuring_initial_tab {
            let (pb, plan) = collect_visibility_plan(&inner);
            Some((snapshot_from_inner(&inner), pb, plan))
        } else {
            inner.ensuring_initial_tab = true;
            None
        }
    };

    if let Some((snap, pb, plan)) = existing_result {
        apply_visibility_plan(&app, pb, plan);
        return Ok(snap);
    }

    // Restore persisted tabs on cold start when no explicit target URL was requested;
    // if an explicit target URL was provided (e.g. AI auto-triggered), open directly to it!
    let res = if url
        .as_deref()
        .map(|s| !s.trim().is_empty() && !s.trim().eq_ignore_ascii_case(DEFAULT_HOME_URL) && !s.trim().eq_ignore_ascii_case("https://www.google.com"))
        .unwrap_or(false)
    {
        create_tab_internal(&app, url.as_deref(), None, None)
    } else {
        let saved = load_saved_tab_urls();
        if saved.is_empty() {
            create_tab_internal(&app, url.as_deref(), None, None)
        } else {
            let mut last_ok: Option<NativeBrowserSnapshot> = None;
            for saved_url in &saved {
                if let Ok(snap) = create_tab_internal(&app, Some(saved_url), None, None) {
                    last_ok = Some(snap);
                }
            }
            // Re-persist the complete restored tab list cleanly after the loop finishes
            let urls_after: Vec<String> = {
                let state = app.state::<EmbeddedBrowserState>();
                let out = if let Ok(inner) = state.0.lock() {
                    inner.tabs.iter().map(|t| t.url.clone()).collect()
                } else {
                    Vec::new()
                };
                out
            };
            if !urls_after.is_empty() {
                persist_saved_tabs(&urls_after);
            }
            match last_ok {
                Some(snap) => Ok(snap),
                None => create_tab_internal(&app, Some(DEFAULT_HOME_URL), None, None),
            }
        }
    };
    {
        let state = app.state::<EmbeddedBrowserState>();
        let _ = if let Ok(mut inner) = state.0.lock() {
            inner.ensuring_initial_tab = false;
        };
    }
    res
}

#[tauri::command]
pub(crate) async fn vb_create_tab(
    app: tauri::AppHandle,
    url: Option<String>,
) -> Result<NativeBrowserSnapshot, String> {
    create_tab_internal(&app, url.as_deref(), None, None)
}

#[tauri::command]
pub(crate) async fn vb_select_tab(
    app: tauri::AppHandle,
    tab_id: String,
) -> Result<NativeBrowserSnapshot, String> {
    let (snap, pb, plan) = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        if !inner.tabs.iter().any(|t| t.id == tab_id) {
            return Err("Tab not found".into());
        }
        inner.active_tab_id = Some(tab_id);
        let (pb, plan) = collect_visibility_plan(&inner);
        (snapshot_from_inner(&inner), pb, plan)
    };
    apply_visibility_plan(&app, pb, plan);
    emit_state_update(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub(crate) async fn vb_close_tab(
    app: tauri::AppHandle,
    tab_id: String,
) -> Result<NativeBrowserSnapshot, String> {
    let (closed_label, empty_after, pb, plan) = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        let Some(pos) = inner.tabs.iter().position(|t| t.id == tab_id) else {
            return Ok(snapshot_from_inner(&inner));
        };
        let removed = inner.tabs.remove(pos);
        if inner.active_tab_id.as_deref() == Some(tab_id.as_str()) {
            let next_idx = pos.min(inner.tabs.len().saturating_sub(1));
            inner.active_tab_id = inner.tabs.get(next_idx).map(|t| t.id.clone());
        }
        let (pb, plan) = collect_visibility_plan(&inner);
        (removed.label, inner.tabs.is_empty(), pb, plan)
    };

    apply_visibility_plan(&app, pb, plan);
    if let Some(wv) = app.get_webview(&closed_label) {
        let _ = wv.close();
    }

    if empty_after {
        return create_tab_internal(&app, Some(DEFAULT_HOME_URL), None, None);
    }

    let (snap, urls) = {
        let state = app.state::<EmbeddedBrowserState>();
        let inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        let u: Vec<String> = inner.tabs.iter().map(|t| t.url.clone()).collect();
        (snapshot_from_inner(&inner), u)
    };
    persist_saved_tabs(&urls);
    emit_state_update(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub(crate) async fn vb_navigate(
    app: tauri::AppHandle,
    url: String,
) -> Result<NativeBrowserSnapshot, String> {
    let parsed = normalize_user_url(&url)?;
    let target_label = {
        let state = app.state::<EmbeddedBrowserState>();
        let inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        inner
            .active_tab_id
            .as_deref()
            .and_then(|id| inner.tabs.iter().find(|t| t.id == id))
            .map(|t| t.label.clone())
    };
    let Some(label) = target_label else {
        return create_tab_internal(&app, Some(parsed.as_str()), None, None);
    };
    if let Some(wv) = app.get_webview(&label) {
        wv.navigate(parsed.clone())
            .map_err(|e| format!("Failed to navigate tab: {}", e))?;
    }
    let snap = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        if let Some(tab) = inner.tabs.iter_mut().find(|t| t.label == label) {
            tab.url = parsed.to_string();
            tab.loading = true;
        }
        snapshot_from_inner(&inner)
    };
    emit_state_update(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub(crate) async fn vb_history(
    app: tauri::AppHandle,
    direction: String,
) -> Result<(), String> {
    let target_label = {
        let state = app.state::<EmbeddedBrowserState>();
        let inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        inner
            .active_tab_id
            .as_deref()
            .and_then(|id| inner.tabs.iter().find(|t| t.id == id))
            .map(|t| t.label.clone())
    };
    let Some(label) = target_label else {
        return Ok(());
    };
    if let Some(wv) = app.get_webview(&label) {
        match direction.as_str() {
            "back" => {
                let _ = wv.eval("window.history.back()");
            }
            "forward" => {
                let _ = wv.eval("window.history.forward()");
            }
            "reload" => {
                let _ = wv.reload();
            }
            "stop" => {
                let _ = wv.eval("window.stop()");
                let snap_opt = {
                    let state = app.state::<EmbeddedBrowserState>();
                    let out = if let Ok(mut inner) = state.0.lock() {
                        if let Some(tab) = inner.tabs.iter_mut().find(|t| t.label == label) {
                            tab.loading = false;
                            Some(snapshot_from_inner(&inner))
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    out
                };
                if let Some(snap) = snap_opt {
                    emit_state_update(&app, &snap);
                }
            }
            _ => return Err("Unsupported history direction".into()),
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn vb_set_bounds(
    app: tauri::AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let next = clamp_bounds(x, y, width, height);
    let (pb, plan) = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        inner.bounds = next;
        collect_visibility_plan(&inner)
    };
    apply_visibility_plan(&app, pb, plan);
    Ok(())
}

#[tauri::command]
pub(crate) async fn vb_set_visible(app: tauri::AppHandle, visible: bool) -> Result<(), String> {
    let plan_opt = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        if inner.visible != visible {
            inner.visible = visible;
            Some(collect_visibility_plan(&inner))
        } else {
            None
        }
    };
    if let Some((pb, plan)) = plan_opt {
        apply_visibility_plan(&app, pb, plan);
    }
    Ok(())
}

fn js_quote_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

const CLEAR_AI_OVERLAY_JS: &str =
    "(() => { const h = document.getElementById('__bitter_ai_overlay_host'); if (h) h.remove(); })()";

fn build_ai_overlay_script(overlay: &AiOverlayState) -> String {
    let safe_status = js_quote_string(if overlay.status.trim().is_empty() {
        "Controlling"
    } else {
        overlay.status.trim()
    });
    let safe_target = js_quote_string(overlay.target_label.as_deref().unwrap_or(""));
    let safe_x = if overlay.x.is_finite() {
        overlay.x.clamp(0.0, 10_000.0)
    } else {
        320.0
    };
    let safe_y = if overlay.y.is_finite() {
        overlay.y.clamp(0.0, 10_000.0)
    } else {
        220.0
    };
    let ripple = matches!(
        overlay.status.trim(),
        "Clicking" | "Typing"
    );

    // Trusted Types-safe DOM creation (ZERO innerHTML) so Google, Gmail, and YouTube work cleanly!
    format!(
        r##"(() => {{
  const id = '__bitter_ai_overlay_host';
  let host = document.getElementById(id);
  if (!host) {{
    host = document.createElement('div');
    host.id = id;
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const shadow = host.attachShadow({{ mode: 'open' }});
    const style = document.createElement('style');
    style.textContent =
      '.halo{{position:fixed;inset:0;border:2px solid rgba(59,130,246,0.78);box-shadow:inset 0 0 26px rgba(59,130,246,0.22);pointer-events:none;}}' +
      '.cur{{position:fixed;left:0;top:0;transition:transform 130ms cubic-bezier(0.22,1,0.36,1);pointer-events:none;display:flex;align-items:flex-start;gap:6px;filter:drop-shadow(0 3px 8px rgba(0,0,0,0.45));}}' +
      '.pill{{background:rgba(15,16,20,0.92);color:#f3f4f6;border:1px solid rgba(255,255,255,0.18);border-radius:999px;padding:3px 9px;font:500 11px/1.3 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,0.45);margin-top:12px;}}' +
      '.rip{{position:fixed;left:0;top:0;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:999px;border:2px solid rgba(59,130,246,0.95);background:rgba(59,130,246,0.22);pointer-events:none;opacity:0;transform:scale(0.35);transition:transform 260ms ease-out,opacity 260ms ease-out;}}';
    const halo = document.createElement('div');
    halo.className = 'halo';
    const rip = document.createElement('div');
    rip.className = 'rip';
    rip.id = 'r';
    const cur = document.createElement('div');
    cur.className = 'cur';
    cur.id = 'c';
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M5.5 3.2L18.8 11.1L12.7 12.8L9.6 18.6L5.5 3.2Z');
    path.setAttribute('fill', '#09090b');
    path.setAttribute('stroke', '#ffffff');
    path.setAttribute('stroke-width', '1.75');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    const pill = document.createElement('div');
    pill.className = 'pill';
    pill.id = 'p';
    cur.appendChild(svg);
    cur.appendChild(pill);
    shadow.appendChild(style);
    shadow.appendChild(halo);
    shadow.appendChild(rip);
    shadow.appendChild(cur);
    (document.documentElement || document.body).appendChild(host);
  }}
  const s = host.shadowRoot;
  if (!s) return;
  const c = s.getElementById('c');
  const p = s.getElementById('p');
  const r = s.getElementById('r');
  const nx = Math.round({safe_x});
  const ny = Math.round({safe_y});
  if (c) c.style.transform = `translate3d(${{nx}}px, ${{ny}}px, 0)`;
  const st = {safe_status};
  const tg = {safe_target};
  if (p) p.textContent = tg ? `${{st}} · ${{tg.slice(0, 28)}}` : st;
  if (r && {ripple}) {{
    r.style.transition = 'none';
    r.style.left = `${{nx}}px`;
    r.style.top = `${{ny}}px`;
    r.style.opacity = '0.95';
    r.style.transform = 'scale(0.35)';
    void r.offsetWidth;
    r.style.transition = 'transform 260ms ease-out, opacity 260ms ease-out';
    r.style.opacity = '0';
    r.style.transform = 'scale(1.65)';
  }}
}})()"##
    )
}

#[tauri::command]
pub(crate) async fn vb_set_ai_overlay(
    app: tauri::AppHandle,
    active: bool,
    status: String,
    x: f64,
    y: f64,
    target_label: Option<String>,
) -> Result<(), String> {
    let next_overlay = if active {
        Some(AiOverlayState {
            active: true,
            status: status.clone(),
            x,
            y,
            target_label: target_label.clone(),
        })
    } else {
        None
    };

    let (active_label, other_labels): (Option<String>, Vec<String>) = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        inner.ai_overlay = next_overlay.clone();
        let active_id = inner.active_tab_id.as_deref();
        let mut act = None;
        let mut others = Vec::new();
        for t in &inner.tabs {
            if active_id == Some(t.id.as_str()) {
                act = Some(t.label.clone());
            } else {
                others.push(t.label.clone());
            }
        }
        (act, others)
    };

    // Always clear stale overlays on inactive tabs
    for label in other_labels {
        if let Some(wv) = app.get_webview(&label) {
            let _ = wv.eval(CLEAR_AI_OVERLAY_JS);
        }
    }

    let Some(wv_label) = active_label else {
        return Ok(());
    };
    let Some(wv) = app.get_webview(&wv_label) else {
        return Ok(());
    };

    let Some(overlay) = next_overlay else {
        let _ = wv.eval(CLEAR_AI_OVERLAY_JS);
        return Ok(());
    };

    let script = build_ai_overlay_script(&overlay);
    let _ = wv.eval(&script);
    Ok(())
}

#[tauri::command]
pub(crate) async fn vb_reset_all(app: tauri::AppHandle) -> Result<NativeBrowserSnapshot, String> {
    let labels: Vec<String> = {
        let state = app.state::<EmbeddedBrowserState>();
        let mut inner = state.0.lock().map_err(|_| "State lock poisoned")?;
        let out = inner.tabs.iter().map(|t| t.label.clone()).collect();
        inner.tabs.clear();
        inner.active_tab_id = None;
        out
    };
    for label in labels {
        if let Some(wv) = app.get_webview(&label) {
            let _ = wv.close();
        }
    }
    // Preserve current visibility state rather than forcing visible = true
    create_tab_internal(&app, Some(DEFAULT_HOME_URL), None, None)
}

pub(crate) fn handle_embedded_page_load(webview: &tauri::Webview, url: &Url) {
    let label = webview.label();
    if !label.starts_with(NATIVE_TAB_LABEL_PREFIX) {
        return;
    }
    let url_str = url.to_string();
    let app = webview.app_handle();
    let (snap_opt, active_overlay) = {
        let state = app.state::<EmbeddedBrowserState>();
        let out = if let Ok(mut inner) = state.0.lock() {
            let is_active_tab = inner
                .tabs
                .iter()
                .find(|t| t.label == label)
                .map(|t| inner.active_tab_id.as_deref() == Some(t.id.as_str()))
                .unwrap_or(false);
            let overlay = if is_active_tab {
                inner.ai_overlay.clone().filter(|o| o.active)
            } else {
                None
            };
            let snap = if let Some(tab) = inner.tabs.iter_mut().find(|t| t.label == label) {
                let changed = tab.url != url_str || tab.loading;
                tab.url = url_str;
                tab.loading = false;
                if changed {
                    Some(snapshot_from_inner(&inner))
                } else {
                    None
                }
            } else {
                None
            };
            (snap, overlay)
        } else {
            (None, None)
        };
        out
    };
    if let Some(overlay) = active_overlay {
        let _ = webview.eval(&build_ai_overlay_script(&overlay));
    }
    if let Some(snap) = snap_opt {
        emit_state_update(app, &snap);
    }
}

pub(crate) fn set_all_embedded_visible(app: &tauri::AppHandle, visible: bool) {
    let plan_opt = {
        let state = app.state::<EmbeddedBrowserState>();
        let out = if let Ok(mut inner) = state.0.lock() {
            inner.visible = visible;
            Some(collect_visibility_plan(&inner))
        } else {
            None
        };
        out
    };
    if let Some((pb, plan)) = plan_opt {
        apply_visibility_plan(app, pb, plan);
    }
}

pub(crate) fn close_all_embedded_tabs(app: &tauri::AppHandle) {
    let labels: Vec<String> = {
        let state = app.state::<EmbeddedBrowserState>();
        let out = if let Ok(mut inner) = state.0.lock() {
            let collected = inner.tabs.iter().map(|t| t.label.clone()).collect();
            inner.tabs.clear();
            inner.active_tab_id = None;
            inner.visible = false;
            collected
        } else {
            Vec::new()
        };
        out
    };
    for label in labels {
        if let Some(wv) = app.get_webview(&label) {
            let _ = wv.close();
        }
    }
}
