// Hebrow — desktop entry point.
//
// The `windows_subsystem` attribute hides the console window on Windows in
// release builds so Hebrow launches cleanly like a native app.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    hebrow_lib::run();
}
