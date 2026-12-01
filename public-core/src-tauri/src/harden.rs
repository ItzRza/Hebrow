// Hebrow — anti-debugging / anti-tamper hardening.
//
// These checks are deliberately best-effort and never fatal: a false positive
// must not crash a real user's browser. They raise the cost of dynamic analysis
// against the shipped binary.

/// Returns true if a debugger appears to be attached to this process.
#[cfg(target_os = "windows")]
pub fn is_debugger_present() -> bool {
    unsafe {
        use windows_sys::Win32::System::Diagnostics::Debug::{
            CheckRemoteDebuggerPresent, IsDebuggerPresent,
        };
        use windows_sys::Win32::System::Threading::GetCurrentProcess;

        if IsDebuggerPresent() != 0 {
            return true;
        }
        let mut remote = 0i32;
        CheckRemoteDebuggerPresent(GetCurrentProcess(), &mut remote);
        remote != 0
    }
}

/// Linux: read `/proc/self/status` and check the `TracerPid` field.
#[cfg(target_os = "linux")]
pub fn is_debugger_present() -> bool {
    if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
        for line in status.lines() {
            if let Some(value) = line.strip_prefix("TracerPid:") {
                if let Ok(pid) = value.trim().parse::<i64>() {
                    return pid != 0;
                }
            }
        }
    }
    false
}

/// macOS: simplified stub (can be extended with `P_TRACED` sysctl via libc).
#[cfg(target_os = "macos")]
pub fn is_debugger_present() -> bool {
    false
}

/// Android / other: no-op.
#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
pub fn is_debugger_present() -> bool {
    false
}

/// Runs the hardening checks at startup (informational in debug builds).
pub fn best_effort() {
    if is_debugger_present() {
        #[cfg(debug_assertions)]
        eprintln!("[hebrow][harden] debugger detected (informational only)");
    }
}
