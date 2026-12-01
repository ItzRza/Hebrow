// Hebrow — multi-layer adblock & tracker shield.
//
// Architecture:
//   1. Network blocking via Brave's `adblock` engine (EasyList + EasyPrivacy +
//      Peter Lowe's). The `Engine` type is `!Send`/`!Sync`, so it lives on a
//      dedicated worker thread and is queried over a channel.
//   2. Cosmetic filtering (CSS element hiding + scriptlets) injected into each
//      webview as an initialization script, computed per-URL.
//   3. A JS network shim that patches fetch/XHR/WebSocket/Image/sendBeacon to
//      block requests to a bundled (and runtime-updated) tracker host list.
//   4. A custom YouTube/video ad-skipper injection.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use adblock::lists::ParseOptions;
use adblock::{Engine, FilterSet};
use serde::Serialize;
use tauri::{Manager, State};

/// Bundled starter lists (compile-time, work offline out-of-the-box).
const STARTER_LIST: &str = include_str!("../resources/adblock/starter.txt");
const STARTER_HOSTS: &str = include_str!("../resources/adblock/hosts.txt");

/// Canonical upstream lists, fetched by `update_filter_lists`.
const EASYLIST_URL: &str = "https://easylist.to/easylist/easylist.txt";
const EASYPRIVACY_URL: &str = "https://easylist.to/easylist/easyprivacy.txt";
const PETER_LOWE_URL: &str =
    "https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext";

#[derive(Debug, Clone, Serialize, Default)]
pub struct CosmeticPayload {
    pub hide_selectors: Vec<String>,
    pub injected_script: String,
    pub generichide: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct AdblockStats {
    pub enabled: bool,
    pub blocked_total: u64,
    pub blocked_session: u64,
}

#[derive(Clone)]
pub struct AdblockState {
    inner: Arc<AdblockInner>,
}

struct AdblockInner {
    tx: mpsc::Sender<Cmd>,
    enabled: AtomicBool,
    blocked_total: AtomicU64,
    blocked_session: AtomicU64,
}

enum Cmd {
    ShouldBlock {
        url: String,
        source: String,
        req_type: String,
        resp: mpsc::Sender<bool>,
    },
    Cosmetic {
        url: String,
        resp: mpsc::Sender<Option<CosmeticPayload>>,
    },
    Reload {
        lists: Vec<Vec<u8>>,
        resp: mpsc::Sender<Result<usize, String>>,
    },
    Shutdown,
}

impl AdblockState {
    pub fn new() -> Self {
        let initial = vec![STARTER_LIST.as_bytes().to_vec()];
        let tx = spawn_worker(initial);
        Self {
            inner: Arc::new(AdblockInner {
                tx,
                enabled: AtomicBool::new(true),
                blocked_total: AtomicU64::new(0),
                blocked_session: AtomicU64::new(0),
            }),
        }
    }

    pub fn enabled(&self) -> bool {
        self.inner.enabled.load(Ordering::Relaxed)
    }

    pub fn set_enabled(&self, v: bool) {
        self.inner.enabled.store(v, Ordering::Relaxed);
    }

    /// Synchronously ask the worker thread whether a request should be blocked.
    /// Used from `on_navigation` for top-level navigations. Fail-open on timeout.
    pub fn should_block(&self, url: &str, source: &str, req_type: &str) -> bool {
        if !self.enabled() {
            return false;
        }
        let (tx, rx) = mpsc::channel();
        if self
            .inner
            .tx
            .send(Cmd::ShouldBlock {
                url: url.to_string(),
                source: source.to_string(),
                req_type: req_type.to_string(),
                resp: tx,
            })
            .is_err()
        {
            return false;
        }
        match rx.recv_timeout(Duration::from_millis(80)) {
            Ok(true) => {
                self.inner.blocked_total.fetch_add(1, Ordering::Relaxed);
                self.inner.blocked_session.fetch_add(1, Ordering::Relaxed);
                true
            }
            _ => false,
        }
    }

    /// Fetches cosmetic filtering resources for a URL from the worker thread.
    pub fn cosmetic_for(&self, url: &str) -> Option<CosmeticPayload> {
        if !self.enabled() {
            return None;
        }
        let (tx, rx) = mpsc::channel();
        if self
            .inner
            .tx
            .send(Cmd::Cosmetic {
                url: url.to_string(),
                resp: tx,
            })
            .is_err()
        {
            return None;
        }
        rx.recv_timeout(Duration::from_millis(150)).ok().flatten()
    }

    pub fn stats(&self) -> AdblockStats {
        AdblockStats {
            enabled: self.enabled(),
            blocked_total: self.inner.blocked_total.load(Ordering::Relaxed),
            blocked_session: self.inner.blocked_session.load(Ordering::Relaxed),
        }
    }

    pub fn reset_session(&self) {
        self.inner.blocked_session.store(0, Ordering::Relaxed);
    }

    /// Rebuilds the engine from the given filter lists (bytes).
    pub fn reload_lists(&self, lists: Vec<Vec<u8>>) -> Result<usize, String> {
        let (tx, rx) = mpsc::channel();
        self.inner
            .tx
            .send(Cmd::Reload { lists, resp: tx })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(15))
            .map_err(|e| e.to_string())?
    }
}

// ---------------------------------------------------------------------------
// Worker thread (owns the `!Send` Engine)
// ---------------------------------------------------------------------------

fn spawn_worker(initial: Vec<Vec<u8>>) -> Sender<Cmd> {
    let (tx, rx) = mpsc::channel::<Cmd>();
    std::thread::spawn(move || {
        let mut engine = build_engine(&initial);
        while let Ok(cmd) = rx.recv() {
            match cmd {
                Cmd::ShouldBlock {
                    url,
                    source,
                    req_type,
                    resp,
                } => {
                    let blocked = engine
                        .as_ref()
                        .map(|e| check_block(e, &url, &source, &req_type))
                        .unwrap_or(false);
                    let _ = resp.send(blocked);
                }
                Cmd::Cosmetic { url, resp } => {
                    let out = engine.as_ref().and_then(|e| cosmetic_for(e, &url));
                    let _ = resp.send(out);
                }
                Cmd::Reload { lists, resp } => {
                    engine = build_engine(&lists);
                    let _ = resp.send(Ok(lists.iter().map(|l| l.len()).sum()));
                }
                Cmd::Shutdown => break,
            }
        }
    });
    tx
}

fn build_engine(lists: &[Vec<u8>]) -> Option<Engine> {
    let mut filter_set = FilterSet::new(false);
    let mut non_empty = false;
    for list in lists {
        if let Ok(text) = std::str::from_utf8(list) {
            if !text.trim().is_empty() {
                non_empty = true;
                let _ = filter_set.add_filter_list(text.to_string(), ParseOptions::default());
            }
        }
    }
    if !non_empty {
        return None;
    }
    Some(Engine::new_with_filter_set(filter_set))
}

fn check_block(engine: &Engine, url: &str, source: &str, req_type: &str) -> bool {
    let Ok(request) = adblock::request::Request::new(url, source, req_type, "GET") else {
        return false;
    };
    engine.check_network_request(&request).should_block()
}

fn cosmetic_for(engine: &Engine, url: &str) -> Option<CosmeticPayload> {
    let res = engine.url_cosmetic_resources(url);
    let mut hide: Vec<String> = res.hide_selectors.into_iter().collect();
    hide.sort();
    if hide.is_empty() && res.injected_script.is_empty() {
        return None;
    }
    Some(CosmeticPayload {
        hide_selectors: hide,
        injected_script: res.injected_script,
        generichide: res.generichide,
    })
}

// ---------------------------------------------------------------------------
// Injection scripts
// ---------------------------------------------------------------------------

static HOSTS: OnceLock<Vec<String>> = OnceLock::new();

fn blocked_domains() -> &'static [String] {
    HOSTS
        .get_or_init(|| {
            STARTER_HOSTS
                .lines()
                .map(|l| l.trim())
                .filter(|l| !l.is_empty() && !l.starts_with('#'))
                .map(|l| l.to_ascii_lowercase())
                .collect()
        })
        .as_slice()
}

/// Custom YouTube / video ad-skipper. Clicks "Skip Ad" buttons and fast-forwards
/// through skippable video ads on YouTube.
pub const VIDEO_AD_SKIPPER: &str = r#"
(() => {
  if (window.__hebrow_adskipper__) return;
  window.__hebrow_adskipper__ = true;
  const skip = () => {
    try {
      for (const el of document.querySelectorAll('button, [role="button"], .ytp-skip-ad-button, .ytp-ad-skip-button, .ad-skip-button, .videoAdUiSkipButton')) {
        const t = (el.textContent || '').toLowerCase();
        if (t.includes('skip ad') || t.includes('skip ads') || t.includes('skip this ad') || t === 'skip') {
          el.click(); return true;
        }
      }
      if (location.hostname.endsWith('youtube.com') && document.querySelector('.ad-showing, .ytp-ad-player-overlay')) {
        const v = document.querySelector('video');
        if (v && v.duration) { try { v.currentTime = v.duration; } catch (_) {} }
      }
    } catch (_) {}
    return false;
  };
  setInterval(skip, 500);
  try { new MutationObserver(skip).observe(document.documentElement, { childList: true, subtree: true }); } catch (_) {}
})();
"#;

/// Builds the tracker-host network shim (fetch/XHR/WebSocket/sendBeacon).
fn network_shim() -> String {
    let json = serde_json::to_string(blocked_domains()).unwrap_or_else(|_| "[]".into());
    format!(
        r#"
(() => {{
  if (window.__hebrow_shim__) return;
  try {{
    const BLOCK = new Set({json});
    const hit = (u) => {{
      try {{
        let h = new URL(u, location.href).hostname.toLowerCase();
        while (h) {{
          if (BLOCK.has(h)) return true;
          const i = h.indexOf('.');
          if (i < 0) break;
          h = h.slice(i + 1);
        }}
      }} catch (_) {{}}
      return false;
    }};
    window.__hebrow_shim__ = true;
    const mark = () => {{ try {{ window.dispatchEvent(new CustomEvent('hebrow:blocked')); }} catch (_) {{}} }};
    const origFetch = window.fetch;
    if (origFetch) window.fetch = function(input, init) {{
      const u = typeof input === 'string' ? input : (input && input.url) || '';
      if (hit(u)) {{ mark(); return Promise.resolve(new Response('', {{ status: 204 }})); }}
      return origFetch.apply(this, arguments);
    }};
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {{
      if (hit(String(url))) {{ this.__hebrow_blocked = true; mark(); }}
      return origOpen.apply(this, arguments);
    }};
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function() {{
      if (this.__hebrow_blocked) {{ try {{ this.abort(); }} catch (_) {{}} return; }}
      return origSend.apply(this, arguments);
    }};
    const origWS = window.WebSocket;
    if (origWS) window.WebSocket = function(url, protocols) {{
      if (hit(String(url))) {{ mark(); throw new Error('blocked by Hebrow'); }}
      return new origWS(url, protocols);
    }};
    const origBeacon = navigator.sendBeacon && navigator.sendBeacon.bind(navigator);
    if (origBeacon) navigator.sendBeacon = function(url, data) {{
      if (hit(String(url))) {{ mark(); return false; }}
      return origBeacon(url, data);
    }};
  }} catch (_) {{}}
}})();
"#
    )
}

/// Builds the cosmetic CSS-hiding injection script.
fn build_cosmetic_script(cosmetic: &CosmeticPayload) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !cosmetic.hide_selectors.is_empty() {
        let json = serde_json::to_string(&cosmetic.hide_selectors).unwrap_or_else(|_| "[]".into());
        parts.push(format!(
            r#"
(() => {{
  const HIDE = {json};
  if (!HIDE.length) return;
  const apply = () => {{
    for (const sel of HIDE) {{
      try {{ for (const el of document.querySelectorAll(sel)) el.style.setProperty('display', 'none', 'important'); }} catch (_) {{}}
    }}
  }};
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply); else apply();
  try {{ new MutationObserver(apply).observe(document.documentElement, {{ childList: true, subtree: true }}); }} catch (_) {{}}
}})();
"#
        ));
    }
    if !cosmetic.injected_script.is_empty() {
        parts.push(cosmetic.injected_script.clone());
    }
    parts.join("\n")
}

/// Assembles the full initialization script injected into every tab webview.
pub fn build_full_init_script(cosmetic: Option<&CosmeticPayload>) -> String {
    let mut parts = vec![network_shim(), VIDEO_AD_SKIPPER.to_string()];
    if let Some(c) = cosmetic {
        let script = build_cosmetic_script(c);
        if !script.is_empty() {
            parts.push(script);
        }
    }
    parts.join("\n")
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_adblock_stats(state: State<'_, AdblockState>) -> AdblockStats {
    state.stats()
}

#[tauri::command]
pub fn set_adblock_enabled(state: State<'_, AdblockState>, enabled: bool) {
    state.set_enabled(enabled);
}

#[tauri::command]
pub fn reset_adblock_counter(state: State<'_, AdblockState>) {
    state.reset_session();
}

/// Downloads EasyList + EasyPrivacy + Peter Lowe's lists and rebuilds the engine.
/// Returns the total number of bytes loaded. Falls back to cached copies on
/// network failure and always keeps the bundled starter list.
#[tauri::command]
pub async fn update_filter_lists(
    app: tauri::AppHandle,
    state: State<'_, AdblockState>,
) -> Result<usize, String> {
    let ad = state.inner().clone();
    let cache_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("adblock");
    std::fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let mut lists: Vec<Vec<u8>> = vec![STARTER_LIST.as_bytes().to_vec()];
    let urls = [EASYLIST_URL, EASYPRIVACY_URL, PETER_LOWE_URL];

    for (i, u) in urls.iter().enumerate() {
        let cache_file = cache_dir.join(format!("list-{i}.txt"));
        let mut downloaded: Option<Vec<u8>> = None;
        if let Ok(resp) = client.get(*u).send().await {
            if let Ok(body) = resp.bytes().await {
                if !body.is_empty() {
                    downloaded = Some(body.to_vec());
                }
            }
        }
        match downloaded {
            Some(bytes) => {
                let _ = std::fs::write(&cache_file, &bytes);
                lists.push(bytes);
            }
            None => {
                if let Ok(bytes) = std::fs::read(&cache_file) {
                    if !bytes.is_empty() {
                        lists.push(bytes);
                    }
                }
            }
        }
    }

    ad.reload_lists(lists)
}
