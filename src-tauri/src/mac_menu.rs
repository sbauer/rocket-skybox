//! The menu on macOS.

use tauri::{
    AppHandle, Runtime,
    menu::{Menu, MenuItem},
};

pub const QUIT: &str = "quit";

/// Tauri's own menu, except that Cmd+Q closes the window. Otherwise it would end the app
/// at once, before the window can save the last changes.
pub fn create<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    if let Some(first) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        // `tests/mac_menu.rs` checks that this is Tauri's Quit item.
        let last = first.items()?.len().saturating_sub(1);
        first.remove_at(last)?;
        let text = format!("Quit {}", app.package_info().name);
        first.append(&MenuItem::with_id(app, QUIT, text, true, Some("Cmd+Q"))?)?;
    }
    Ok(menu)
}
