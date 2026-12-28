//! macOS only allows menus on the main thread, where Rust's own tests don't run. So this is
//! a program of its own (`harness = false`).

#[cfg(target_os = "macos")]
#[path = "../src/mac_menu.rs"]
mod mac_menu;

#[cfg(not(target_os = "macos"))]
fn main() {}

/// Another version of Tauri could put another item last. That one would be removed, and
/// Cmd+Q would end the app before the last changes are saved.
#[cfg(target_os = "macos")]
fn main() {
    use tauri::{
        menu::{Menu, MenuItemKind},
        test::{MockRuntime, mock_app},
    };

    fn texts(menu: Menu<MockRuntime>) -> Vec<String> {
        let first = menu.items().unwrap().remove(0);
        let items = first.as_submenu().unwrap().items().unwrap();
        let text = |item: &MenuItemKind<_>| match item {
            MenuItemKind::Predefined(item) => item.text().unwrap(),
            MenuItemKind::MenuItem(item) => format!("{}: {}", item.id().0, item.text().unwrap()),
            _ => panic!("another kind of item"),
        };
        items.iter().map(text).collect()
    }

    let app = mock_app();
    let mut before = texts(Menu::default(app.handle()).unwrap());
    let mut after = texts(mac_menu::create(app.handle()).unwrap());
    let quit = before.pop().unwrap();
    assert!(quit.contains("Quit"), "the last item is {quit:?}");
    let name = &app.package_info().name;
    assert_eq!(
        after.pop().unwrap(),
        format!("{}: Quit {name}", mac_menu::QUIT)
    );
    assert_eq!(before, after);
    println!("Tauri's {quit:?} is the item that is replaced");
}
