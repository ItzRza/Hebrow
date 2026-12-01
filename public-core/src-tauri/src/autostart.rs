// Hebrow — "launch on system startup" (autostart).
//
// Windows: writes `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\Hebrow`.
// Linux:   writes `~/.config/autostart/hebrow.desktop`.
// Other:   unsupported (Android has no autostart concept).

use serde::Serialize;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize)]
pub struct AutostartStatus {
    pub enabled: bool,
    pub method: String,
    pub app_path: String,
}

fn current_exe() -> Result<PathBuf, String> {
    std::env::current_exe().map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Windows (registry Run key)
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
pub fn enable() -> Result<(), String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let exe = current_exe()?;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = hkcu
        .create_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run")
        .map_err(|e| e.to_string())?;
    key.set_value("Hebrow", &exe.to_string_lossy().to_string())
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
pub fn disable() -> Result<(), String> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu
        .open_subkey_with_flags(
            r"Software\Microsoft\Windows\CurrentVersion\Run",
            KEY_SET_VALUE,
        )
        .map_err(|e| e.to_string())?;
    match key.delete_value("Hebrow") {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(target_os = "windows")]
pub fn is_enabled() -> Result<bool, String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Run")
        .map_err(|e| e.to_string())?;
    Ok(key.get_value::<String, _>("Hebrow").is_ok())
}

// ---------------------------------------------------------------------------
// Linux (XDG autostart .desktop file)
// ---------------------------------------------------------------------------

#[cfg(target_os = "linux")]
fn autostart_dir() -> Result<PathBuf, String> {
    let base = std::env::var("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("HOME").map(|h| PathBuf::from(h).join(".config")))
        .map_err(|e| e.to_string())?;
    Ok(base.join("autostart"))
}

#[cfg(target_os = "linux")]
pub fn enable() -> Result<(), String> {
    let exe = current_exe()?;
    let dir = autostart_dir()?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let desktop = dir.join("hebrow.desktop");
    let content = format!(
        "[Desktop Entry]\nType=Application\nName=Hebrow\nExec=\"{}\" --autostart\nX-GNOME-Autostart-enabled=true\nTerminal=false\nComment=Ultra-lightweight privacy-first web browser\n",
        exe.to_string_lossy()
    );
    std::fs::write(&desktop, content).map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
pub fn disable() -> Result<(), String> {
    let desktop = autostart_dir()?.join("hebrow.desktop");
    if desktop.exists() {
        std::fs::remove_file(desktop).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "linux")]
pub fn is_enabled() -> Result<bool, String> {
    Ok(autostart_dir()?.join("hebrow.desktop").exists())
}

// ---------------------------------------------------------------------------
// Unsupported platforms
// ---------------------------------------------------------------------------

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
pub fn enable() -> Result<(), String> {
    Err("autostart is not supported on this platform".into())
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
pub fn disable() -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
pub fn is_enabled() -> Result<bool, String> {
    Ok(false)
}

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
fn autostart_method() -> &'static str {
    "windows-registry"
}

#[cfg(target_os = "linux")]
fn autostart_method() -> &'static str {
    "linux-desktop"
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
fn autostart_method() -> &'static str {
    "unsupported"
}

fn status() -> Result<AutostartStatus, String> {
    Ok(AutostartStatus {
        enabled: is_enabled().unwrap_or(false),
        method: autostart_method().to_string(),
        app_path: current_exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
    })
}

#[tauri::command]
pub fn set_autostart(enabled: bool) -> Result<AutostartStatus, String> {
    if enabled {
        enable()?;
    } else {
        disable()?;
    }
    status()
}

#[tauri::command]
pub fn get_autostart_status() -> Result<AutostartStatus, String> {
    status()
}
