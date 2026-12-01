// Hebrow — native multi-webview tab manager.
//
// The shell UI (main window) hosts one child `Webview` per tab. Tabs are never
// `<iframe>`s, so every site (YouTube, Google, GitHub, Discord, WebGL) loads
// natively with full hardware acceleration and no `X-Frame-Options` blocking.
//
// RAM saver: background webviews are hidden; after a configurable idle window
// (default 3 minutes) inactive tabs are "frozen" — their webview process is
// destroyed and URL/title/scroll state is serialized to encrypted local SQLite.
// Activating a frozen tab transparently re-creates its webview.
//
// Platform split:
//   * desktop (Windows/Linux/macOS): true multi-webview (child webviews).
//   * mobile (Android): a single webview is reused; tabs are state records and
//     switching navigates the shared webview.
//
// Content bounds: the shell UI reports the page rect via `set_content_bounds`
// (mobile: `{x:0, y:0, width:innerWidth, height:innerHeight - 56}` so the page
// viewport ends exactly above the 56px bottom bar). The rect is stored on all
// platforms and applied to the active page surface on every bounds change and
// on every mobile tab create/activate/navigate. See `apply_bounds` for the
// per-platform mechanics and the Android platform limitation.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{webview::Webview, AppHandle, Emitter, Manager, Url, WebviewUrl};
#[cfg(desktop)]
use tauri::{
    webview::{NewWindowResponse, WebviewBuilder},
    LogicalPosition, LogicalSize,
};

use crate::adblock::{self, AdblockState};
use crate::encryption::EncryptedBlob;
use crate::state::{self, HOMEPAGE};
use crate::store::Store;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// The content region occupied by tab webviews, in logical pixels relative to
/// the main window client area. The shell UI reports its chrome height (tab
/// strip + omnibox) so webviews can be positioned below it.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ContentBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct TabInfo {
    pub label: String,
    pub url: String,
    pub title: String,
    pub sleeping: bool,
    pub active: bool,
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedTab {
    pub url: String,
    pub title: String,
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionPayload {
    pub active_index: Option<usize>,
    pub tabs: Vec<SavedTab>,
}

struct TabEntry {
    label: String,
    webview: Option<Webview>,
    url: String,
    title: String,
    sleeping: bool,
    pinned: bool,
    last_active: Instant,
    order: u64,
}

#[derive(Clone, Default)]
pub struct TabStore(pub Arc<Mutex<HashMap<String, TabEntry>>>);

/// Managed state. All fields are `Arc`-based so closures (webview handlers) can
/// capture cheap clones that outlive the command that created them.
#[derive(Clone)]
pub struct WebviewManagerState {
    tabs: TabStore,
    active: Arc<Mutex<Option<String>>>,
    bounds: Arc<Mutex<ContentBounds>>,
    id_counter: Arc<AtomicU64>,
    freeze_after: Arc<Mutex<u64>>,
    freeze_enabled: Arc<AtomicBool>,
}

impl Default for WebviewManagerState {
    fn default() -> Self {
        Self {
            tabs: TabStore(Arc::new(Mutex::new(HashMap::new()))),
            active: Arc::new(Mutex::new(None)),
            bounds: Arc::new(Mutex::new(ContentBounds {
                x: 0.0,
                y: 84.0,
                width: 1280.0,
                height: 716.0,
            })),
            id_counter: Arc::new(AtomicU64::new(1)),
            freeze_after: Arc::new(Mutex::new(180)), // seconds
            freeze_enabled: Arc::new(AtomicBool::new(true)),
        }
    }
}

impl WebviewManagerState {
    pub fn freeze_after_secs(&self) -> u64 {
        *self.freeze_after.lock().unwrap()
    }
    pub fn freeze_enabled(&self) -> bool {
        self.freeze_enabled.load(Ordering::SeqCst)
    }
}

// ---------------------------------------------------------------------------
// Platform helpers
// ---------------------------------------------------------------------------

#[cfg(desktop)]
fn hide_webview(wv: &Webview) {
    let _ = wv.hide();
}

#[cfg(mobile)]
fn hide_webview(_wv: &Webview) {}

#[cfg(desktop)]
fn show_webview(wv: &Webview) {
    let _ = wv.show();
    let _ = wv.set_focus();
}

#[cfg(mobile)]
fn show_webview(_wv: &Webview) {}

// ---------------------------------------------------------------------------
// Content-bounds application (page surface geometry)
// ---------------------------------------------------------------------------

/// Applies the shell-reported content rectangle to a live page surface
/// (`set_position` + `set_size` semantics).
///
/// Desktop: every tab is a child `Webview` inside the shell window, so the
/// rectangle is applied directly. `HIDDEN_BOUNDS` (`x/y = -10000`, `1x1`)
/// parks the surface off-screen while an overlay owns the page area.
#[cfg(desktop)]
fn apply_bounds(wv: &Webview, bounds: ContentBounds) {
    let _ = wv.set_position(LogicalPosition::new(bounds.x, bounds.y));
    let _ = wv.set_size(LogicalSize::new(bounds.width, bounds.height));
}

/// Android: applies the content rectangle to the shared page surface.
///
/// # Platform limitation (verified against Tauri 2.13 / wry 0.58 / tao 0.38)
///
/// A truly separate Android page surface is impossible without unsupported
/// APIs:
///   * `Window::add_child` and `Webview::set_position`/`set_size` are
///     `#[cfg(desktop)]` in Tauri — they do not exist on Android at all.
///   * wry's Android backend hosts exactly ONE webview per activity
///     (`activity.setContentView(webview)`) and its `WebView::set_bounds` /
///     `set_visible` are documented no-op stubs ("// Unsupported").
///   * tao's Android `Window::set_inner_size` just logs
///     "Cannot set window size on Android".
///
/// The closest correct behaviour: the single shared surface IS the active
/// page surface, and it is constrained to the reported content rectangle via
/// wry's documented JNI escape hatch (`PlatformWebview::jni_handle().exec`,
/// the same route tauri's own docs use for Android webview control):
///   * size     -> `android.view.ViewGroup$LayoutParams(width, height)` in
///                 physical pixels.
///   * position -> `View.setTranslationX/Y` (physical pixels; also parks
///                 `HIDDEN_BOUNDS` at -10000,-10000 with a 1x1 surface,
///                 exactly like desktop).
///
/// The rect ends exactly above the 56px shell bar, so the page surface can
/// never paint into the bar band. Remaining limitation: because Android has a
/// single webview, the HTML shell bar lives in the same surface as the page
/// and cannot be rendered *simultaneously* with a loaded page until wry
/// supports multiple Android webviews; the geometry contract above is
/// honoured for the surface itself.
#[cfg(target_os = "android")]
fn apply_bounds(wv: &Webview, bounds: ContentBounds) {
    use jni::objects::JValue;

    // Logical (CSS) px -> physical px. The frontend reports CSS px.
    let scale = wv.window().scale_factor().unwrap_or(1.0);
    let x_px = (bounds.x * scale).round() as i32;
    let y_px = (bounds.y * scale).round() as i32;
    let w_px = (bounds.width * scale).round().max(1.0) as i32;
    let h_px = (bounds.height * scale).round().max(1.0) as i32;

    let _ = wv.with_webview(move |platform| {
        platform.jni_handle().exec(move |env, _activity, webview| {
            // Size: exact physical pixel box (width/height fields).
            let params = env
                .find_class("android/view/ViewGroup$LayoutParams")
                .and_then(|cls| {
                    env.new_object(&cls, "(II)V", &[JValue::Int(w_px), JValue::Int(h_px)])
                });
            match params {
                Ok(params) => {
                    let _ = env.call_method(
                        webview,
                        "setLayoutParams",
                        "(Landroid/view/ViewGroup$LayoutParams;)V",
                        &[(&params).into()],
                    );
                }
                Err(e) => eprintln!("[hebrow] android layout params failed: {e}"),
            }
            // Position: view translation (works for off-screen parking too).
            let _ = env.call_method(
                webview,
                "setTranslationX",
                "(F)V",
                &[JValue::Float(x_px as f32)],
            );
            let _ = env.call_method(
                webview,
                "setTranslationY",
                "(F)V",
                &[JValue::Float(y_px as f32)],
            );
        });
    });
}

/// iOS is not a target; webview geometry APIs are desktop-only in Tauri 2.13.
#[cfg(target_os = "ios")]
fn apply_bounds(_wv: &Webview, _bounds: ContentBounds) {}

/// Applies the content rectangle to the active page surface. On mobile the
/// single shared surface is the main webview (see `apply_bounds` above).
#[cfg(mobile)]
fn apply_bounds_to_page_surface(app: &AppHandle, bounds: ContentBounds) {
    if let Some(main) = app.get_webview_window("main") {
        apply_bounds(main.as_ref(), bounds);
    }
}

fn tab_info(store: &WebviewManagerState, label: &str) -> Result<TabInfo, String> {
    let tabs = store.tabs.0.lock().unwrap();
    let active = store.active.lock().unwrap();
    let entry = tabs
        .get(label)
        .ok_or_else(|| format!("tab {label} not found"))?;
    Ok(TabInfo {
        label: entry.label.clone(),
        url: entry.url.clone(),
        title: entry.title.clone(),
        sleeping: entry.sleeping,
        active: active.as_deref() == Some(label),
        pinned: entry.pinned,
    })
}

/// Runs `f` on the live webview for a tab. Desktop: the tab's child webview.
/// Mobile: the single shared webview.
fn with_tab_webview<F: FnOnce(&Webview)>(app: &AppHandle, label: &str, f: F) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let store = app.state::<WebviewManagerState>();
        let tabs = store.tabs.0.lock().unwrap();
        if let Some(e) = tabs.get(label) {
            if let Some(wv) = e.webview.as_ref() {
                f(wv);
                return Ok(());
            }
        }
        Err(format!("tab {label} has no live webview (sleeping)"))
    }
    #[cfg(mobile)]
    {
        let _ = label;
        let main = app
            .get_webview_window("main")
            .ok_or("main window not found")?;
        let wv = main.as_ref().clone();
        f(&wv);
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Webview creation
// ---------------------------------------------------------------------------

#[cfg(desktop)]
async fn spawn_tab_webview(
    app: &AppHandle,
    store: &WebviewManagerState,
    adblock: &AdblockState,
    label: &str,
    url: &str,
    bounds: ContentBounds,
) -> Result<Webview, String> {
    let cosmetic = adblock.cosmetic_for(url);
    let init_script = adblock::build_full_init_script(cosmetic.as_ref());

    let label = label.to_string();
    let url = url.to_string();
    let app_handle = app.clone();
    let tabs = store.tabs.clone();
    let ad = adblock.clone();

    // WebView2 deadlocks if a webview is created synchronously on the main
    // thread, so creation happens on a blocking worker thread.
    let wv = tauri::async_runtime::spawn_blocking(move || -> Result<Webview, String> {
        let main = app_handle
            .get_webview_window("main")
            .ok_or("main window not found")?;
        let window = main.as_ref().window();

        // `about:newtab` loads the bundled New Tab document through Tauri's
        // own app-asset resolution (dev server or custom protocol); every
        // other URL loads as an external document.
        let target = if url == "about:newtab" {
            WebviewUrl::App(NEW_TAB_DOC.into())
        } else {
            WebviewUrl::External(url.parse::<Url>().map_err(|e| e.to_string())?)
        };
        let builder = WebviewBuilder::new(label, target)
            .auto_resize()
            .initialization_script(init_script)
            .on_navigation(move |u| !ad.should_block(u.as_str(), "", "document"))
            .on_document_title_changed({
                let tabs = tabs.clone();
                let app = app_handle.clone();
                move |webview, title| {
                    if let Some(entry) = tabs.0.lock().unwrap().get_mut(webview.label()) {
                        entry.title = title.clone();
                    }
                    let _ = app.emit(
                        "tab://title",
                        serde_json::json!({ "label": webview.label(), "title": title }),
                    );
                }
            })
            .on_page_load({
                let tabs = tabs.clone();
                let app = app_handle.clone();
                move |webview, payload| {
                    let url = display_url(&app, payload.url());
                    if let Some(entry) = tabs.0.lock().unwrap().get_mut(webview.label()) {
                        entry.url = url.clone();
                    }
                    let _ = app.emit(
                        "tab://url",
                        serde_json::json!({ "label": webview.label(), "url": url }),
                    );
                }
            })
            .on_new_window({
                let app = app_handle.clone();
                move |url, _features| {
                    let app = app.clone();
                    let url = url.to_string();
                    // Webview creation is not `Send` on every desktop backend (notably
                    // Linux/GTK), so run the non-`Send` future on a dedicated thread.
                    std::thread::spawn(move || {
                        let _ =
                            tauri::async_runtime::block_on(create_tab_internal(&app, url, true));
                    });
                    NewWindowResponse::Deny
                }
            });

        window
            .add_child(
                builder,
                LogicalPosition::new(bounds.x, bounds.y),
                LogicalSize::new(bounds.width, bounds.height),
            )
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(wv)
}

#[cfg(mobile)]
async fn spawn_tab_webview(
    app: &AppHandle,
    _store: &WebviewManagerState,
    _adblock: &AdblockState,
    _label: &str,
    url: &str,
    bounds: ContentBounds,
) -> Result<Webview, String> {
    // Android reuses the single main webview as the active tab's surface.
    let main = app
        .get_webview_window("main")
        .ok_or("main window not found")?;
    let wv = main.as_ref().clone();
    wv.navigate(navigation_target(app, url)?)
        .map_err(|e| e.to_string())?;
    // Constrain the page surface to the content rect so its viewport ends
    // exactly above the 56px shell bar (see `apply_bounds`).
    apply_bounds(&wv, bounds);
    Ok(wv)
}

// ---------------------------------------------------------------------------
// New Tab document (task N1: `about:newtab` -> bundled `public/newtab.html`)
// ---------------------------------------------------------------------------

/// Path of the bundled New Tab document inside the frontend assets.
const NEW_TAB_DOC: &str = "newtab.html";

/// Resolves the virtual `about:newtab` URL to the real bundled document URL.
///
/// Mirrors Tauri's app-asset origin resolution: the dev server while the
/// `devUrl` config is active (debug builds), otherwise the custom protocol
/// origin — `http://tauri.localhost` on Windows/Android and
/// `tauri://localhost` everywhere else (see tauri's `protocol::origin`).
fn resolve_newtab_url(app: &AppHandle) -> Url {
    // Debug builds serve the frontend from the Vite dev server when `devUrl`
    // is configured; release builds always use the custom protocol origin.
    if cfg!(debug_assertions) {
        if let Some(dev) = app.config().build.dev_url.as_ref() {
            if let Ok(joined) = dev.join(NEW_TAB_DOC) {
                return joined;
            }
        }
    }
    // Mirrors tauri's `protocol::origin`: `http://tauri.localhost` on
    // Windows/Android, `tauri://localhost` everywhere else.
    let base = if cfg!(windows) || cfg!(target_os = "android") {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    Url::parse(&format!("{base}/{NEW_TAB_DOC}"))
        .unwrap_or_else(|_| Url::parse("about:newtab").expect("literal url"))
}

/// True when `url` addresses the bundled New Tab document — either the
/// virtual `about:newtab` scheme or its resolved app-asset URL.
fn is_newtab_url(app: &AppHandle, url: &Url) -> bool {
    let base = resolve_newtab_url(app);
    url.scheme() == base.scheme()
        && url.host_str() == base.host_str()
        && url.port_or_known_default() == base.port_or_known_default()
        && url.path().trim_end_matches('/') == format!("/{NEW_TAB_DOC}")
}

/// Navigation target for `url`: `about:newtab` maps to the bundled document,
/// everything else is parsed as a normal URL.
fn navigation_target(app: &AppHandle, url: &str) -> Result<Url, String> {
    if url == "about:newtab" {
        Ok(resolve_newtab_url(app))
    } else {
        Url::parse(url).map_err(|e| e.to_string())
    }
}

/// Display URL reported back to the shell: the bundled document is presented
/// as the stable `about:newtab` virtual URL so the omnibox never shows the
/// internal `tauri://localhost/newtab.html` / dev-server address.
fn display_url(app: &AppHandle, url: &Url) -> String {
    if is_newtab_url(app, url) {
        "about:newtab".to_string()
    } else {
        url.to_string()
    }
}

// ---------------------------------------------------------------------------
// Tab lifecycle (internal)
// ---------------------------------------------------------------------------

pub async fn create_tab_internal(
    app: &AppHandle,
    url: String,
    activate: bool,
) -> Result<TabInfo, String> {
    let store = app.state::<WebviewManagerState>().inner().clone();
    let adblock = app.state::<AdblockState>().inner().clone();

    let target = state::normalize_url(&url);
    let id = store.id_counter.fetch_add(1, Ordering::SeqCst);
    let label = format!("tab-{id}");
    let order = id;
    let bounds = *store.bounds.lock().unwrap();

    // Hide all currently-visible tabs before showing the new active one.
    if activate {
        for e in store.tabs.0.lock().unwrap().values() {
            if let Some(wv) = e.webview.as_ref() {
                hide_webview(wv);
            }
        }
    }

    #[cfg(desktop)]
    let wv = Some(spawn_tab_webview(app, &store, &adblock, &label, &target, bounds).await?);

    #[cfg(mobile)]
    let wv = if activate {
        Some(spawn_tab_webview(app, &store, &adblock, &label, &target, bounds).await?)
    } else {
        None
    };

    if let Some(wv) = wv.as_ref() {
        if !activate {
            hide_webview(wv);
        }
    }

    let sleeping = wv.is_none();
    let entry = TabEntry {
        label: label.clone(),
        webview: wv,
        url: target.clone(),
        title: target.clone(),
        sleeping,
        pinned: false,
        last_active: Instant::now(),
        order,
    };
    store.tabs.0.lock().unwrap().insert(label.clone(), entry);

    if activate {
        *store.active.lock().unwrap() = Some(label.clone());
    }

    let _ = crate::store::history_add_internal(app, &target, &target);
    let _ = app.emit("tabs://changed", ());

    tab_info(&store, &label)
}

pub async fn close_tab_internal(app: &AppHandle, label: &str) -> Result<(), String> {
    let store = app.state::<WebviewManagerState>().inner().clone();

    let removed = store.tabs.0.lock().unwrap().remove(label);
    #[cfg(desktop)]
    if let Some(entry) = removed {
        if let Some(wv) = entry.webview {
            let _ = wv.close();
        }
    }
    #[cfg(mobile)]
    let _ = removed;

    let was_active = store.active.lock().unwrap().as_deref() == Some(label);
    if was_active {
        let next = store.tabs.0.lock().unwrap().keys().next().cloned();
        match next {
            Some(l) => {
                let _ = set_active_tab_internal(app, &l).await;
            }
            None => {
                *store.active.lock().unwrap() = None;
            }
        }
    }

    let _ = app.emit("tabs://changed", ());
    Ok(())
}

pub async fn navigate_tab_internal(app: &AppHandle, label: &str, url: &str) -> Result<(), String> {
    let store = app.state::<WebviewManagerState>().inner().clone();
    let target = state::normalize_url(url);
    let parsed = navigation_target(app, &target)?;
    let newtab = is_newtab_url(app, &parsed);

    #[cfg(desktop)]
    {
        let tabs = store.tabs.0.lock().unwrap();
        if let Some(e) = tabs.get(label) {
            if let Some(wv) = e.webview.as_ref() {
                wv.navigate(parsed).map_err(|e| e.to_string())?;
            }
        }
    }
    #[cfg(mobile)]
    {
        let is_active = store.active.lock().unwrap().as_deref() == Some(label);
        if is_active {
            if let Some(main) = app.get_webview_window("main") {
                let wv = main.as_ref().clone();
                wv.navigate(parsed).map_err(|e| e.to_string())?;
                // Re-apply the content rect on every navigation of the active
                // tab so the page stays above the 56px shell bar.
                apply_bounds(&wv, *store.bounds.lock().unwrap());
            }
        }
    }

    if let Some(e) = store.tabs.0.lock().unwrap().get_mut(label) {
        e.url = target.clone();
    }
    // The New Tab document is app chrome, not a browsed page: keep it out of
    // history (matches how browsers treat their own new-tab pages).
    if !newtab {
        let _ = crate::store::history_add_internal(app, &target, &target);
    }
    Ok(())
}

pub async fn wake_tab_internal(app: &AppHandle, label: &str) -> Result<TabInfo, String> {
    let store = app.state::<WebviewManagerState>().inner().clone();
    let adblock = app.state::<AdblockState>().inner().clone();
    let bounds = *store.bounds.lock().unwrap();

    let url = {
        let tabs = store.tabs.0.lock().unwrap();
        tabs.get(label)
            .map(|e| e.url.clone())
            .ok_or_else(|| format!("tab {label} not found"))?
    };

    #[cfg(desktop)]
    {
        let wv = spawn_tab_webview(app, &store, &adblock, label, &url, bounds).await?;
        let mut tabs = store.tabs.0.lock().unwrap();
        if let Some(e) = tabs.get_mut(label) {
            e.webview = Some(wv);
            e.sleeping = false;
        }
    }
    #[cfg(mobile)]
    {
        let mut tabs = store.tabs.0.lock().unwrap();
        if let Some(e) = tabs.get_mut(label) {
            e.sleeping = false;
        }
    }

    tab_info(&store, label)
}

pub async fn sleep_tab_internal(app: &AppHandle, label: &str) -> Result<(), String> {
    let store = app.state::<WebviewManagerState>().inner().clone();

    #[cfg(desktop)]
    let wv = {
        let mut tabs = store.tabs.0.lock().unwrap();
        let Some(e) = tabs.get_mut(label) else {
            return Ok(());
        };
        if e.sleeping {
            return Ok(());
        }
        let wv = e.webview.take();
        e.sleeping = true;
        wv
    };
    #[cfg(desktop)]
    if let Some(wv) = wv {
        let _ = wv.close();
    }

    #[cfg(mobile)]
    {
        let mut tabs = store.tabs.0.lock().unwrap();
        if let Some(e) = tabs.get_mut(label) {
            e.sleeping = true;
        }
    }

    let _ = app.emit("tabs://changed", ());
    Ok(())
}

pub async fn set_active_tab_internal(app: &AppHandle, label: &str) -> Result<TabInfo, String> {
    let store = app.state::<WebviewManagerState>().inner().clone();

    let needs_wake = store
        .tabs
        .0
        .lock()
        .unwrap()
        .get(label)
        .map(|e| e.sleeping)
        .unwrap_or(false);

    if needs_wake {
        wake_tab_internal(app, label).await?;
    }

    #[cfg(desktop)]
    {
        let tabs = store.tabs.0.lock().unwrap();
        for (l, e) in tabs.iter() {
            if let Some(wv) = e.webview.as_ref() {
                if l == label {
                    show_webview(wv);
                } else {
                    hide_webview(wv);
                }
            }
        }
    }
    #[cfg(mobile)]
    {
        let url = store
            .tabs
            .0
            .lock()
            .unwrap()
            .get(label)
            .map(|e| e.url.clone())
            .unwrap_or_default();
        if let Some(main) = app.get_webview_window("main") {
            let wv = main.as_ref().clone();
            if let Ok(parsed) = navigation_target(app, &url) {
                let _ = wv.navigate(parsed);
            }
            // Re-apply the content rect on every activation so the page
            // surface ends exactly above the 56px shell bar.
            apply_bounds(&wv, *store.bounds.lock().unwrap());
        }
    }

    if let Some(e) = store.tabs.0.lock().unwrap().get_mut(label) {
        e.last_active = Instant::now();
    }
    *store.active.lock().unwrap() = Some(label.to_string());

    let _ = app.emit("tabs://changed", ());
    tab_info(&store, label)
}

/// Freezes (sleeps) all non-active tabs idle longer than the configured threshold.
pub async fn freeze_inactive_tabs_internal(app: &AppHandle) -> Result<(), String> {
    let store = app.state::<WebviewManagerState>().inner().clone();
    if !store.freeze_enabled() {
        return Ok(());
    }
    let after = store.freeze_after_secs();

    let to_sleep: Vec<String> = {
        let tabs = store.tabs.0.lock().unwrap();
        let active = store.active.lock().unwrap().clone();
        let now = Instant::now();
        tabs.iter()
            .filter(|(label, e)| {
                Some(label.as_str()) != active.as_deref()
                    && !e.sleeping
                    && e.webview.is_some()
                    && now.duration_since(e.last_active) >= Duration::from_secs(after)
            })
            .map(|(label, _)| label.clone())
            .collect()
    };

    for label in to_sleep {
        let _ = sleep_tab_internal(app, &label).await;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Session persistence (encrypted local SQLite)
// ---------------------------------------------------------------------------

pub fn save_session_sync(app: &AppHandle) -> Result<(), String> {
    let store = app.state::<WebviewManagerState>().inner().clone();

    let (saved, active_index) = {
        let tabs = store.tabs.0.lock().unwrap();
        let active = store.active.lock().unwrap().clone();
        let mut entries: Vec<&TabEntry> = tabs.values().collect();
        entries.sort_by_key(|e| e.order);

        let mut saved: Vec<SavedTab> = Vec::with_capacity(entries.len());
        let mut active_index: Option<usize> = None;
        for (i, e) in entries.into_iter().enumerate() {
            if active.as_deref() == Some(e.label.as_str()) {
                active_index = Some(i);
            }
            saved.push(SavedTab {
                url: e.url.clone(),
                title: e.title.clone(),
                pinned: e.pinned,
            });
        }
        (saved, active_index)
    };

    let payload = SessionPayload {
        active_index,
        tabs: saved,
    };
    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let key = crate::state::load_or_create_session_key(app)?;
    let blob =
        crate::encryption::encrypt_with_key(json.as_bytes(), &key).map_err(|e| e.to_string())?;
    let blob_json = serde_json::to_string(&blob).map_err(|e| e.to_string())?;

    let db = app.state::<Store>();
    db.save_session(&blob_json)
}

pub async fn restore_session_internal(app: &AppHandle) -> Result<Vec<TabInfo>, String> {
    let store = app.state::<WebviewManagerState>().inner().clone();

    // Load + decrypt the saved session before any `.await`.
    let saved: Option<SessionPayload> = {
        let db = app.state::<Store>();
        if let Some(blob_json) = db.load_session()? {
            let blob: EncryptedBlob =
                serde_json::from_str(&blob_json).map_err(|e| e.to_string())?;
            let key = crate::state::load_or_create_session_key(app)?;
            let plain =
                crate::encryption::decrypt_with_key(&blob, &key).map_err(|e| e.to_string())?;
            Some(serde_json::from_slice(&plain).map_err(|e| e.to_string())?)
        } else {
            None
        }
    };

    match saved {
        Some(payload) if !payload.tabs.is_empty() => {
            let mut labels = Vec::new();
            for t in &payload.tabs {
                let id = store.id_counter.fetch_add(1, Ordering::SeqCst);
                let label = format!("tab-{id}");
                let order = id;
                let entry = TabEntry {
                    label: label.clone(),
                    webview: None,
                    url: t.url.clone(),
                    title: t.title.clone(),
                    sleeping: true,
                    pinned: t.pinned,
                    last_active: Instant::now(),
                    order,
                };
                store.tabs.0.lock().unwrap().insert(label.clone(), entry);
                labels.push(label);
            }

            let idx = payload
                .active_index
                .unwrap_or(0)
                .min(labels.len().saturating_sub(1));
            let active_label = labels[idx].clone();
            let _ = set_active_tab_internal(app, &active_label).await;

            let _ = app.emit("tabs://changed", ());
            Ok(list_tabs_internal(app))
        }
        _ => {
            // No prior session — open the homepage.
            let info = create_tab_internal(app, HOMEPAGE.to_string(), true).await?;
            Ok(vec![info])
        }
    }
}

pub fn list_tabs_internal(app: &AppHandle) -> Vec<TabInfo> {
    let store = app.state::<WebviewManagerState>();
    let tabs = store.tabs.0.lock().unwrap();
    let active = store.active.lock().unwrap();

    let mut entries: Vec<&TabEntry> = tabs.values().collect();
    entries.sort_by_key(|e| e.order);

    entries
        .into_iter()
        .map(|e| TabInfo {
            label: e.label.clone(),
            url: e.url.clone(),
            title: e.title.clone(),
            sleeping: e.sleeping,
            active: active.as_deref() == Some(e.label.as_str()),
            pinned: e.pinned,
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn create_tab(
    app: AppHandle,
    url: Option<String>,
    activate: Option<bool>,
) -> Result<TabInfo, String> {
    create_tab_internal(&app, url.unwrap_or_default(), activate.unwrap_or(true)).await
}

#[tauri::command]
pub async fn close_tab(app: AppHandle, label: String) -> Result<(), String> {
    close_tab_internal(&app, &label).await
}

#[tauri::command]
pub async fn navigate_tab(app: AppHandle, label: String, url: String) -> Result<(), String> {
    navigate_tab_internal(&app, &label, &url).await
}

#[tauri::command]
pub async fn set_active_tab(app: AppHandle, label: String) -> Result<TabInfo, String> {
    set_active_tab_internal(&app, &label).await
}

#[tauri::command]
pub async fn go_back(app: AppHandle, label: String) -> Result<(), String> {
    with_tab_webview(&app, &label, |wv| {
        let _ = wv.eval("history.back()");
    })
}

#[tauri::command]
pub async fn go_forward(app: AppHandle, label: String) -> Result<(), String> {
    with_tab_webview(&app, &label, |wv| {
        let _ = wv.eval("history.forward()");
    })
}

#[tauri::command]
pub async fn reload_tab(app: AppHandle, label: String) -> Result<(), String> {
    with_tab_webview(&app, &label, |wv| {
        let _ = wv.reload();
    })
}

#[tauri::command]
pub async fn sleep_tab(app: AppHandle, label: String) -> Result<(), String> {
    sleep_tab_internal(&app, &label).await
}

#[tauri::command]
pub async fn wake_tab(app: AppHandle, label: String) -> Result<TabInfo, String> {
    wake_tab_internal(&app, &label).await
}

#[tauri::command]
pub fn list_tabs(app: AppHandle) -> Vec<TabInfo> {
    list_tabs_internal(&app)
}

/// Stores the shell-reported content rectangle and applies it to the active
/// page surface on every platform. On desktop each live tab webview is
/// repositioned; on mobile the shared surface is constrained (see
/// `apply_bounds`). `HIDDEN_BOUNDS` (`x/y = -10000`, `1x1`) parks/hides the
/// surface while an overlay owns the page area.
#[tauri::command]
pub fn set_content_bounds(app: AppHandle, bounds: ContentBounds) -> Result<(), String> {
    let store = app.state::<WebviewManagerState>().inner().clone();
    *store.bounds.lock().unwrap() = bounds;

    #[cfg(desktop)]
    {
        let tabs = store.tabs.0.lock().unwrap();
        for e in tabs.values() {
            if let Some(wv) = e.webview.as_ref() {
                apply_bounds(wv, bounds);
            }
        }
    }
    #[cfg(mobile)]
    apply_bounds_to_page_surface(&app, bounds);
    Ok(())
}

/// Opens/closes the native WebView DevTools (web inspector) for a tab's live
/// page surface. Invoked as `invoke("toggle_devtools", { label })`; when
/// `label` is omitted the active tab is used.
///
/// Desktop: toggles the native inspector (`Webview::open_devtools`). Note
/// that WebView2 (Windows) can only *open* the DevTools window (closing is
/// unsupported upstream), so re-invoking brings it to the front.
///
/// Android: always an error — wry's Android backend has no DevTools API
/// (remote debugging is available via `chrome://inspect/#devices`); the
/// mobile shell bundles Eruda for in-page inspection instead.
#[tauri::command]
pub fn toggle_devtools(app: AppHandle, label: Option<String>) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let label = match label {
            Some(l) if !l.is_empty() => l,
            _ => app
                .state::<WebviewManagerState>()
                .active
                .lock()
                .unwrap()
                .clone()
                .ok_or_else(|| "no active tab".to_string())?,
        };
        with_tab_webview(&app, &label, |wv| {
            if wv.is_devtools_open() {
                wv.close_devtools();
            } else {
                wv.open_devtools();
            }
        })
    }
    #[cfg(mobile)]
    {
        let _ = (app, label);
        Err(
            "native WebView DevTools are not available on Android; use the bundled Eruda console \
             (or chrome://inspect/#devices for remote debugging)"
                .to_string(),
        )
    }
}

#[tauri::command]
pub fn set_tab_freeze(app: AppHandle, enabled: bool, minutes: Option<u64>) -> Result<(), String> {
    let store = app.state::<WebviewManagerState>().inner().clone();
    store.freeze_enabled.store(enabled, Ordering::SeqCst);
    if let Some(m) = minutes {
        *store.freeze_after.lock().unwrap() = m.saturating_mul(60).max(15);
    }
    Ok(())
}

#[tauri::command]
pub async fn freeze_inactive_tabs(app: AppHandle) -> Result<(), String> {
    freeze_inactive_tabs_internal(&app).await
}

#[tauri::command]
pub fn save_session(app: AppHandle) -> Result<(), String> {
    save_session_sync(&app)
}

#[tauri::command]
pub async fn restore_session(app: AppHandle) -> Result<Vec<TabInfo>, String> {
    restore_session_internal(&app).await
}
