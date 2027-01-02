fn main() {
    println!("cargo:rerun-if-changed=icons");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/128x128.png");

    let attrs = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "open_desktop_auth",
            "open_in_app_browser",
            "close_in_app_browser",
            "vb_get_state",
            "vb_ensure_tab",
            "vb_create_tab",
            "vb_select_tab",
            "vb_close_tab",
            "vb_navigate",
            "vb_history",
            "vb_set_bounds",
            "vb_set_visible",
            "vb_set_ai_overlay",
            "vb_reset_all",
            "focus_main_window",
            "window_minimize",
            "window_toggle_maximize",
            "window_is_maximized",
            "window_close",
            "window_start_dragging",
            "window_set_mode",
            "get_default_local_dir",
            "run_local_command",
            "pick_local_folder",
            "open_in_explorer",
        ]),
    );
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
}
