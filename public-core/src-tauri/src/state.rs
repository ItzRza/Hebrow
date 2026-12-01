// Hebrow — shared helpers: URL normalization, paths, session key management.

use rand::RngCore;
use tauri::{AppHandle, Manager, Runtime};

/// Default new-tab / home page.
pub const HOMEPAGE: &str = "https://www.google.com";
/// Default search engine (DuckDuckGo, no tracking).
pub const DEFAULT_SEARCH: &str = "https://duckduckgo.com/?q=";

/// Normalizes an omnibox input into a navigable URL.
/// - explicit schemes and about:/data:/file: pass through untouched
/// - "example.com" or "localhost" -> https://
/// - anything else -> a search query against the default engine
pub fn normalize_url(input: &str) -> String {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return HOMEPAGE.to_string();
    }
    let lower = trimmed.to_ascii_lowercase();
    let is_scheme = lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("about:")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("file:")
        || lower.starts_with("chrome:");
    if is_scheme {
        return trimmed.to_string();
    }
    if !trimmed.contains(' ')
        && (trimmed.contains('.') || trimmed.eq_ignore_ascii_case("localhost"))
    {
        return format!("https://{trimmed}");
    }
    let encoded: String = url::form_urlencoded::byte_serialize(trimmed.as_bytes()).collect();
    format!("{DEFAULT_SEARCH}{encoded}")
}

/// Omnibox normalization exposed to the shell UI (used for the address bar).
#[tauri::command]
pub fn normalize_url_command(input: String) -> String {
    normalize_url(&input)
}

/// Returns the app version (used by the boot screen / about dialog).
#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Loads (or creates) the 32-byte local session encryption key.
///
/// This key encrypts the local session/history payload at rest. It is a random
/// key stored with 0600 permissions — NOT derived from a user secret (that is
/// the job of the E2EE master-password flow for cloud sync, in `encryption.rs`).
pub fn load_or_create_session_key<R: Runtime>(app: &AppHandle<R>) -> Result<[u8; 32], String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("keys");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let key_path = dir.join("session.key");

    if key_path.exists() {
        if let Ok(bytes) = std::fs::read(&key_path) {
            if bytes.len() == 32 {
                let mut key = [0u8; 32];
                key.copy_from_slice(&bytes);
                return Ok(key);
            }
        }
    }

    let mut key = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut key);
    std::fs::write(&key_path, &key).map_err(|e| e.to_string())?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&key_path, std::fs::Permissions::from_mode(0o600));
    }

    Ok(key)
}
