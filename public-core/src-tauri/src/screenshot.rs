// Hebrow — screenshot & region capture (desktop only).
//
// Uses `xcap` for OS-level window/monitor capture (no canvas-taint issues, works
// on any site) and encodes to PNG or lossless WEBP. Can copy to the clipboard
// via `arboard`. On Android, native capture is unavailable (a JS-based capture
// is exposed separately in PART 2/3).

#[cfg(not(target_os = "android"))]
use std::path::Path;
use std::sync::{Arc, Mutex};
#[cfg(not(target_os = "android"))]
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CaptureMode {
    Visible,
    Region,
    FullWindow,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct CaptureRegion {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScreenshotResult {
    pub path: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Default)]
pub struct ScreenshotState {
    pub last: Arc<Mutex<Option<ScreenshotResult>>>,
}

// ---------------------------------------------------------------------------
// Capture (desktop)
// ---------------------------------------------------------------------------

#[cfg(not(target_os = "android"))]
fn capture_window() -> Result<(Vec<u8>, u32, u32), String> {
    let windows = xcap::Window::all().map_err(|e| e.to_string())?;
    if let Some(w) = windows.into_iter().find(|w| {
        w.title()
            .map(|t| t.to_lowercase().contains("hebrow"))
            .unwrap_or(false)
    }) {
        let img = w.capture_image().map_err(|e| e.to_string())?;
        let (width, height) = (img.width(), img.height());
        return Ok((img.into_raw(), width, height));
    }
    // Fallback: capture the primary monitor.
    let monitors = xcap::Monitor::all().map_err(|e| e.to_string())?;
    let monitor = monitors
        .into_iter()
        .next()
        .ok_or("no monitor available for capture")?;
    let img = monitor.capture_image().map_err(|e| e.to_string())?;
    let (width, height) = (img.width(), img.height());
    Ok((img.into_raw(), width, height))
}

#[cfg(not(target_os = "android"))]
fn capture_region(x: i32, y: i32, width: u32, height: u32) -> Result<(Vec<u8>, u32, u32), String> {
    let monitor = xcap::Monitor::from_point(x, y).map_err(|e| e.to_string())?;
    let x = u32::try_from(x).map_err(|_| "capture region x must be non-negative")?;
    let y = u32::try_from(y).map_err(|_| "capture region y must be non-negative")?;
    let img = monitor
        .capture_region(x, y, width, height)
        .map_err(|e| e.to_string())?;
    let (width, height) = (img.width(), img.height());
    Ok((img.into_raw(), width, height))
}

// ---------------------------------------------------------------------------
// Encoding + clipboard (desktop)
// ---------------------------------------------------------------------------

#[cfg(not(target_os = "android"))]
fn encode_png(rgba: &[u8], w: u32, h: u32) -> Result<Vec<u8>, String> {
    let img = image::RgbaImage::from_raw(w, h, rgba.to_vec()).ok_or("invalid image buffer")?;
    let mut cursor = std::io::Cursor::new(Vec::new());
    img.write_to(&mut cursor, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(cursor.into_inner())
}

#[cfg(not(target_os = "android"))]
fn encode_webp(rgba: &[u8], w: u32, h: u32) -> Result<Vec<u8>, String> {
    use image::codecs::webp::WebPEncoder;
    use image::{ExtendedColorType, ImageEncoder};
    let img = image::RgbaImage::from_raw(w, h, rgba.to_vec()).ok_or("invalid image buffer")?;
    let mut out = Vec::new();
    WebPEncoder::new_lossless(&mut out)
        .write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            ExtendedColorType::Rgba8,
        )
        .map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(not(target_os = "android"))]
fn copy_to_clipboard(rgba: &[u8], w: u32, h: u32) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard
        .set_image(arboard::ImageData {
            width: w as usize,
            height: h as usize,
            bytes: std::borrow::Cow::Borrowed(rgba),
        })
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
fn capture_and_save(
    mode: CaptureMode,
    region: Option<CaptureRegion>,
    format: &str,
    copy: bool,
    dir: &Path,
) -> Result<ScreenshotResult, String> {
    let (rgba, w, h) = match mode {
        CaptureMode::Visible | CaptureMode::FullWindow => capture_window()?,
        CaptureMode::Region => {
            let r = region.ok_or("region is required for region capture")?;
            capture_region(r.x, r.y, r.width, r.height)?
        }
    };

    let bytes = if format == "webp" {
        encode_webp(&rgba, w, h)?
    } else {
        encode_png(&rgba, w, h)?
    };

    if copy {
        copy_to_clipboard(&rgba, w, h)?;
    }

    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let ext = if format == "webp" { "webp" } else { "png" };
    let path = dir.join(format!("hebrow-{ts}.{ext}"));
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;

    Ok(ScreenshotResult {
        path: path.to_string_lossy().to_string(),
        width: w,
        height: h,
    })
}

// ---------------------------------------------------------------------------
// Tauri command
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn capture_screenshot(
    app: AppHandle,
    state: State<'_, ScreenshotState>,
    mode: CaptureMode,
    region: Option<CaptureRegion>,
    format: Option<String>,
    copy: Option<bool>,
) -> Result<ScreenshotResult, String> {
    let st = state.inner().clone();
    let format = format.unwrap_or_else(|| "png".to_string());
    let copy = copy.unwrap_or(false);
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("screenshots");

    #[cfg(not(target_os = "android"))]
    {
        let result = tauri::async_runtime::spawn_blocking(move || {
            capture_and_save(mode, region, &format, copy, &dir)
        })
        .await
        .map_err(|e| e.to_string())??;
        *st.last.lock().unwrap() = Some(result.clone());
        Ok(result)
    }

    #[cfg(target_os = "android")]
    {
        let _ = (mode, region, &format, copy, &st, &dir);
        Err("native screenshot capture is unavailable on Android".to_string())
    }
}
