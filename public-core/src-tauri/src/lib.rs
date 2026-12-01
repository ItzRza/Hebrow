// Hebrow — Rust core library.
//
// This module is the shared entry point for desktop (Windows/Linux/macOS) and
// mobile (Android) targets. `tauri::generate_context!()` wires up the shell UI
// (public-core) while the managed state drives the native multi-webview engine.

mod adblock;
mod autostart;
mod encryption;
mod harden;
mod screenshot;
mod state;
mod store;
mod webview_manager;

use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Anti-debug / anti-tamper hardening. Best-effort: never fatal for real users.
    harden::best_effort();

    let app = tauri::Builder::default()
        .manage(webview_manager::WebviewManagerState::default())
        .manage(adblock::AdblockState::new())
        .manage(screenshot::ScreenshotState::default())
        .invoke_handler(tauri::generate_handler![
            // ---- app / info ----
            state::app_version,
            state::normalize_url_command,
            // ---- tabs / webview manager ----
            webview_manager::create_tab,
            webview_manager::close_tab,
            webview_manager::navigate_tab,
            webview_manager::go_back,
            webview_manager::go_forward,
            webview_manager::reload_tab,
            webview_manager::set_active_tab,
            webview_manager::list_tabs,
            webview_manager::set_content_bounds,
            webview_manager::toggle_devtools,
            webview_manager::sleep_tab,
            webview_manager::wake_tab,
            webview_manager::freeze_inactive_tabs,
            webview_manager::set_tab_freeze,
            webview_manager::save_session,
            webview_manager::restore_session,
            // ---- adblock ----
            adblock::get_adblock_stats,
            adblock::set_adblock_enabled,
            adblock::reset_adblock_counter,
            adblock::update_filter_lists,
            // ---- screenshot ----
            screenshot::capture_screenshot,
            // ---- encryption ----
            encryption::encrypt_text,
            encryption::decrypt_text,
            encryption::derive_key_hex,
            // ---- autostart ----
            autostart::set_autostart,
            autostart::get_autostart_status,
            // ---- store (history / bookmarks / downloads) ----
            store::history_add,
            store::history_list,
            store::history_clear,
            store::bookmark_add,
            store::bookmark_remove,
            store::bookmark_list,
            store::download_add,
            store::download_list,
        ])
        .setup(|app| {
            // Open (or create) the local encrypted SQLite store in the app data dir.
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db = store::Store::open(&data_dir.join("hebrow.db"))
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            app.manage(db);

            // Aggressive RAM saver: every 60s, freeze/sleep inactive tabs that have
            // exceeded the configured idle threshold (default 3 minutes).
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let mut tick = tokio::time::interval(std::time::Duration::from_secs(60));
                    tick.tick().await; // skip the immediate first tick
                    loop {
                        tick.tick().await;
                        let _ = webview_manager::freeze_inactive_tabs_internal(&handle).await;
                    }
                });
            }

            // Session restore ("continue where you left off").
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = webview_manager::restore_session_internal(&handle).await {
                        eprintln!("[hebrow] session restore failed: {e}");
                        let _ = webview_manager::create_tab_internal(
                            &handle,
                            state::HOMEPAGE.to_string(),
                            true,
                        )
                        .await;
                    }
                });
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Hebrow");

    app.run(|app_handle, event| {
        // Persist the session synchronously when the app exits so the next
        // launch can "continue where you left off".
        if let RunEvent::Exit = event {
            if let Err(e) = webview_manager::save_session_sync(app_handle) {
                eprintln!("[hebrow] failed to save session on exit: {e}");
            }
        }
    });
}
