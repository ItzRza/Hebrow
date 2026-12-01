// Hebrow — local SQLite store (session, history, bookmarks, downloads).
//
// The DB lives at `<app_data>/hebrow.db`. The session payload is stored as an
// AES-256-GCM encrypted base64 blob (encrypted by `webview_manager` via
// `encryption.rs` before it reaches this layer).

use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS session (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    payload    TEXT    NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    url        TEXT    NOT NULL,
    title      TEXT    NOT NULL,
    visited_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bookmarks (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    url        TEXT    NOT NULL,
    title      TEXT    NOT NULL,
    folder     TEXT,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS downloads (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    url        TEXT    NOT NULL,
    path       TEXT    NOT NULL,
    status     TEXT    NOT NULL,
    bytes      INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
"#;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryEntry {
    pub id: i64,
    pub url: String,
    pub title: String,
    pub visited_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Bookmark {
    pub id: i64,
    pub url: String,
    pub title: String,
    pub folder: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadInfo {
    pub id: i64,
    pub url: String,
    pub path: String,
    pub status: String,
    pub bytes: i64,
    pub created_at: i64,
}

/// Managed state. `Connection` is `Send` but not `Sync`, so it is wrapped in a
/// `Mutex` (which makes `Store` both `Send` and `Sync`).
pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.init()?;
        Ok(store)
    }

    fn init(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(SCHEMA).map_err(|e| e.to_string())
    }

    // ---- session ----------------------------------------------------------

    pub fn save_session(&self, payload: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO session (id, payload, updated_at) VALUES (1, ?1, ?2)
             ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at",
            params![payload, now_ms()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn load_session(&self) -> Result<Option<String>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT payload FROM session WHERE id = 1")
            .map_err(|e| e.to_string())?;
        let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
        if let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let payload: String = row.get(0).map_err(|e| e.to_string())?;
            Ok(Some(payload))
        } else {
            Ok(None)
        }
    }

    // ---- history ----------------------------------------------------------

    pub fn add_history(&self, url: &str, title: &str) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO history (url, title, visited_at) VALUES (?1, ?2, ?3)",
            params![url, title, now_ms()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn history(&self, limit: u32) -> Result<Vec<HistoryEntry>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, url, title, visited_at FROM history ORDER BY visited_at DESC LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit], |row| {
                Ok(HistoryEntry {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    title: row.get(2)?,
                    visited_at: row.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn clear_history(&self) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM history", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- bookmarks --------------------------------------------------------

    pub fn add_bookmark(
        &self,
        url: &str,
        title: &str,
        folder: Option<&str>,
    ) -> Result<i64, String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO bookmarks (url, title, folder, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![url, title, folder, now_ms()],
        )
        .map_err(|e| e.to_string())?;
        Ok(conn.last_insert_rowid())
    }

    pub fn remove_bookmark(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM bookmarks WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn bookmarks(&self) -> Result<Vec<Bookmark>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, url, title, folder, created_at FROM bookmarks ORDER BY created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(Bookmark {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    title: row.get(2)?,
                    folder: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    // ---- downloads --------------------------------------------------------

    pub fn add_download(
        &self,
        url: &str,
        path: &str,
        status: &str,
        bytes: i64,
    ) -> Result<i64, String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO downloads (url, path, status, bytes, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![url, path, status, bytes, now_ms()],
        )
        .map_err(|e| e.to_string())?;
        Ok(conn.last_insert_rowid())
    }

    pub fn downloads(&self, limit: u32) -> Result<Vec<DownloadInfo>, String> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare("SELECT id, url, path, status, bytes, created_at FROM downloads ORDER BY created_at DESC LIMIT ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit], |row| {
                Ok(DownloadInfo {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    path: row.get(2)?,
                    status: row.get(3)?,
                    bytes: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn history_add(store: State<'_, Store>, url: String, title: String) -> Result<(), String> {
    store.add_history(&url, &title)
}

#[tauri::command]
pub fn history_list(
    store: State<'_, Store>,
    limit: Option<u32>,
) -> Result<Vec<HistoryEntry>, String> {
    store.history(limit.unwrap_or(500))
}

#[tauri::command]
pub fn history_clear(store: State<'_, Store>) -> Result<(), String> {
    store.clear_history()
}

#[tauri::command]
pub fn bookmark_add(
    store: State<'_, Store>,
    url: String,
    title: String,
    folder: Option<String>,
) -> Result<i64, String> {
    store.add_bookmark(&url, &title, folder.as_deref())
}

#[tauri::command]
pub fn bookmark_remove(store: State<'_, Store>, id: i64) -> Result<(), String> {
    store.remove_bookmark(id)
}

#[tauri::command]
pub fn bookmark_list(store: State<'_, Store>) -> Result<Vec<Bookmark>, String> {
    store.bookmarks()
}

#[tauri::command]
pub fn download_add(
    store: State<'_, Store>,
    url: String,
    path: String,
    status: String,
    bytes: Option<i64>,
) -> Result<i64, String> {
    store.add_download(&url, &path, &status, bytes.unwrap_or(0))
}

#[tauri::command]
pub fn download_list(
    store: State<'_, Store>,
    limit: Option<u32>,
) -> Result<Vec<DownloadInfo>, String> {
    store.downloads(limit.unwrap_or(200))
}

// ---------------------------------------------------------------------------
// Internal helpers (used by other Rust modules that only have an AppHandle)
// ---------------------------------------------------------------------------

pub fn history_add_internal(app: &AppHandle, url: &str, title: &str) -> Result<(), String> {
    let store = app.state::<Store>();
    store.add_history(url, title)
}
