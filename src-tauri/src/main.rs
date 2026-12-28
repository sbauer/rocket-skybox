// Without this, Windows opens a console next to the window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod library;
mod recordings;
mod replay;
mod rocket;
mod sha256;
mod store;

#[cfg(target_os = "macos")]
use tauri::Manager as _;
use tauri::{DragDropEvent, WindowEvent};
use tauri_plugin_window_state::StateFlags;

fn main() {
    let builder = set_up(tauri::Builder::default());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_menu).on_menu_event(|app, event| {
        if event.id() == QUIT {
            for window in app.webview_windows().values() {
                let _ = window.close();
            }
        }
    });
    builder
        .run(context())
        .expect("Rocket Skybox could not start");
}

#[cfg(target_os = "macos")]
const QUIT: &str = "quit";

/// Tauri's own menu, except that Cmd+Q closes the window. Otherwise it would end the app
/// at once, before the window can save the last changes.
#[cfg(target_os = "macos")]
fn mac_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, MenuItem};
    let menu = Menu::default(app)?;
    if let Some(first) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        let last = first.items()?.len().saturating_sub(1);
        first.remove_at(last)?;
        let text = format!("Quit {}", app.package_info().name);
        first.append(&MenuItem::with_id(app, QUIT, text, true, Some("Cmd+Q"))?)?;
    }
    Ok(menu)
}

/// Adds everything the window can use. `capabilities/main.json` says what of it is allowed.
fn set_up<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    let window_state = tauri_plugin_window_state::Builder::new()
        .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED);
    let shortcut = tauri::plugin::Builder::<R>::new("shortcut")
        .js_init_script_on_all_frames(include_str!("shortcut.js"));
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(window_state.build())
        .plugin(shortcut.build())
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                replay::drop_files(window, paths);
            }
        })
        .manage(library::Library::default())
        .manage(recordings::Database::default())
        .manage(replay::MatchPage::default())
        .manage(replay::Dropped::default())
        .register_uri_scheme_protocol(replay::SCHEME, replay::serve_page)
        .invoke_handler(tauri::generate_handler![
            replay::open_replay,
            replay::open_dropped_replay,
            library::list_replays,
            library::replay_folder,
            library::choose_replay_folder,
            library::reset_replay_folder,
            library::open_listed_replay,
            recordings::list_edits,
            recordings::edit_recording,
        ])
}

/// The configuration, window files and permissions, built into the program.
fn context<R: tauri::Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

/// An empty folder for a test, with a name that a shell or a URL would change.
#[cfg(test)]
fn test_folder(test: &str) -> std::path::PathBuf {
    let name = format!("skybox {test} é 日本 & 'x' %20 {}", std::process::id());
    let folder = std::env::temp_dir().join(name);
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    folder
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::{Value, json};
    use tauri::{
        App, Manager, WebviewWindow, WebviewWindowBuilder,
        ipc::{CallbackFn, InvokeBody},
        test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder},
        webview::InvokeRequest,
    };

    use crate::{library::Library, replay};

    /// The app with its window. Its configuration folder is `folder`, if there is one.
    fn start(folder: Option<&str>) -> (App<MockRuntime>, WebviewWindow<MockRuntime>) {
        let mut context = super::context();
        if let Some(folder) = folder {
            // Tauri adds the identifier to the system's folder, which a full path replaces.
            context.config_mut().identifier = folder.into();
        }
        let app = super::set_up(mock_builder()).build(context).unwrap();
        let config = &app.config().app.windows[0];
        let window = WebviewWindowBuilder::from_config(&app, config)
            .unwrap()
            .build()
            .unwrap();
        (app, window)
    }

    /// Calls a command the way the window does, with the app's real permissions.
    fn call(window: &WebviewWindow<MockRuntime>, cmd: &str, args: Value) -> Result<Value, Value> {
        let request = InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: window.url().unwrap(),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        };
        get_ipc_response(window, request).map(|body| body.deserialize().unwrap())
    }

    fn call_from_window(cmd: &str) -> Result<Value, Value> {
        call(&start(None).1, cmd, json!({}))
    }

    #[test]
    fn window_can_read_the_version() {
        assert_eq!(
            call_from_window("plugin:app|version").unwrap(),
            env!("CARGO_PKG_VERSION")
        );
    }

    #[test]
    fn window_can_open_replays() {
        // It stops at the missing channel, before it would show the dialog.
        let error = call_from_window("open_replay").unwrap_err().to_string();
        assert!(error.contains("missing required key loading"), "{error}");
    }

    #[test]
    fn window_can_open_only_dropped_replays() {
        let folder = super::test_folder("dropped");
        // So that the page isn't made in the cache folder of the installed app.
        let window = start(folder.to_str()).1;
        // A caller can't choose the file.
        let args = json!({ "loading": "__CHANNEL__:1", "path": "/a.replay", "file": "/a.replay" });
        let open = || call(&window, "open_dropped_replay", args.clone());
        assert_eq!(open().unwrap(), Value::Null);

        let replay = folder.join("dropped.replay");
        fs::write(&replay, "not a replay").unwrap();
        let drop = |paths: &[_]| replay::drop_files(&window.as_ref().window(), paths);
        let archive = folder.join("archive.replay");
        fs::create_dir(&archive).unwrap();
        // Of two drops, the last one counts.
        drop(&[folder.join("gone.replay")]);
        let stream = folder.join("stream.replay");
        #[cfg(unix)]
        std::os::unix::fs::symlink("/dev/null", &stream).unwrap();
        let gone = folder.join("gone.replay");
        let files = [
            folder.join("notes.txt"),
            gone,
            archive.clone(),
            stream,
            replay,
        ];
        drop(&files);
        // This error is from `rocket`, so the file was opened.
        let error = open().unwrap_err().to_string();
        assert!(error.contains("dropped.replay"), "{error}");
        assert!(error.contains("header data"), "{error}");
        // Each drop opens only once.
        assert_eq!(open().unwrap(), Value::Null);

        drop(&[folder.join("notes.txt")]);
        assert_eq!(open().unwrap_err(), "notes.txt is not a .replay file");
        // `rocket` says why a file can't be read.
        drop(&[archive.clone(), folder.join("gone.replay")]);
        let error = open().unwrap_err().to_string();
        assert!(error.contains("gone.replay"), "{error}");
        assert!(!error.contains("is not a .replay file"), "{error}");
        drop(&[archive]);
        assert_eq!(open().unwrap_err(), "archive.replay is not a .replay file");
        // The window ignores a file dropped while another one is refused.
        let refused: Result<(), ()> = replay::opening(&window, || {
            drop(&files);
            Err(())
        });
        assert!(refused.is_err());
        assert_eq!(open().unwrap(), Value::Null);
        // Such as text from another program.
        drop(&[]);
        assert_eq!(open().unwrap(), Value::Null);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn window_can_listen_for_dropped_files() {
        let args = json!({ "event": "replay-dropped", "target": { "kind": "Any" }, "handler": 1 });
        let window = start(None).1;
        assert!(call(&window, "plugin:event|listen", args).is_ok());
    }

    #[test]
    fn window_can_open_only_listed_replays() {
        let folder = super::test_folder("window");
        let path = folder.to_str().unwrap();
        let listed = folder.join("listed.replay");
        let other = folder.join("other");
        fs::write(&listed, "not a replay").unwrap();
        fs::write(&other, "not a replay").unwrap();
        let settings = json!({ "replay_folder": path }).to_string();
        fs::write(folder.join("settings.json"), settings).unwrap();
        let (_app, window) = start(Some(path));
        let open = |path| call(&window, "open_listed_replay", json!({ "path": path }));

        // Nothing is listed yet.
        let refused = "This replay is not in the current list";
        assert_eq!(open(&listed).unwrap_err(), refused);

        let library = call(&window, "list_replays", json!({})).unwrap();
        assert_eq!(library["directory"], path);
        assert_eq!(library["replays"].as_array().unwrap().len(), 1);
        assert_eq!(library["replays"][0]["path"], listed.to_str().unwrap());

        // This error is from `rocket`, so the file was opened.
        let error = open(&listed).unwrap_err().to_string();
        assert!(error.contains("header data"), "{error}");
        assert_eq!(open(&other).unwrap_err(), refused);

        // The window ignores a file dropped while another one is opened.
        replay::drop_files(&window.as_ref().window(), std::slice::from_ref(&other));
        open(&listed).unwrap_err();
        let args = json!({ "loading": "__CHANNEL__:1" });
        let dropped = call(&window, "open_dropped_replay", args);
        assert_eq!(dropped.unwrap(), Value::Null);

        // A caller can't choose the folder.
        let other = json!({ "folder": "/", "dir": "/", "path": "/" });
        assert_eq!(call(&window, "replay_folder", other.clone()).unwrap(), path);
        assert_eq!(call(&window, "list_replays", other).unwrap(), library);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn window_can_edit_only_listed_recordings() {
        let folder = super::test_folder("window edits");
        let path = folder.to_str().unwrap();
        let (app, window) = start(Some(path));
        // As `rocket` lists a readable replay, which this repo doesn't have.
        let list = json!({ "schema_version": 1, "directory": path, "replays": [{
            "position": 1, "path": folder.join("a.replay"), "file": "a.replay", "status": "ok",
            "replay_id": "0123456789ABCDEF0123456789ABCDEF", "blue_score_derived": false,
            "orange_score_derived": false, "winner_derived": false,
            "saved_by_team_derived": false, "players": [],
        }] });
        let settings = folder.join("settings.json");
        let list = app
            .state::<Library>()
            .list(&settings, |_| Ok(list.to_string().into_bytes()));
        let list = serde_json::to_value(list.unwrap()).unwrap();
        let key = list["replays"][0]["recording"].as_str().unwrap();
        let edits =
            || call(&window, "list_edits", json!({ "drafts": [] })).unwrap()["edits"].clone();
        assert_eq!(edits(), json!({}));
        assert!(!folder.join("library.sqlite3").exists());

        let edit = |key: &str, change: Value| {
            let args = json!({ "recording": key, "change": change });
            call(&window, "edit_recording", args)
        };
        for change in [
            json!({ "favorite": true }),
            json!({ "note": "\"a\"\nb" }),
            json!({ "name": "Final" }),
            json!({ "addTag": "x" }),
            json!({ "addTag": "y" }),
            json!({ "removeTag": "x" }),
        ] {
            edit(key, change).unwrap();
        }
        let mut saved = json!({
            "favorite": true, "note": "\"a\"\nb", "name": "Final", "tags": ["y"], "revision": 6
        });
        assert_eq!(edits(), json!({ key: saved }));
        // The result is all that is saved now.
        saved["name"] = "".into();
        saved["revision"] = 7.into();
        assert_eq!(edit(key, json!({ "name": "" })).unwrap(), saved);

        let refused = |key: &str, change, expected: &str| {
            let error = edit(key, change).unwrap_err();
            assert_eq!(error, json!({ "kind": "other", "message": expected }));
        };
        let file = folder.join("a.replay");
        for key in [
            file.to_str().unwrap(),
            "0123456789ABCDEF0123456789ABCDEF",
            "",
        ] {
            let expected = "This replay is not in the list";
            refused(key, json!({ "favorite": true }), expected);
        }
        let expected = "This is too long. The limit is 200 characters";
        refused(key, json!({ "name": "x".repeat(201) }), expected);
        assert!(edit(key, json!({ "revision": 1 })).is_err());
        assert!(edit(key, json!({ "note": "a", "name": "b" })).is_err());
        assert_eq!(edits(), json!({ key: saved }));
        drop((window, app));
        // Windows can't delete the database while the app has it.
        let _ = fs::remove_dir_all(folder);
    }

    #[test]
    fn window_can_choose_the_folder() {
        // The real command would show the dialog, so this only checks the permission.
        let app = mock_builder()
            .invoke_handler(|invoke| {
                invoke.resolver.resolve("allowed");
                true
            })
            .build(super::context())
            .unwrap();
        let config = &app.config().app.windows[0];
        let window = WebviewWindowBuilder::from_config(&app, config).unwrap();
        let window = window.build().unwrap();
        let call = |cmd| call(&window, cmd, json!({}));
        assert_eq!(call("choose_replay_folder").unwrap(), "allowed");
        assert_eq!(call("reset_replay_folder").unwrap(), "allowed");
        assert!(call("unknown_command").is_err());
    }

    #[test]
    fn window_can_not_use_other_commands() {
        for cmd in [
            "plugin:app|name",
            "plugin:window|close",
            "plugin:event|emit",
            "plugin:window-state|restore_state",
            "plugin:window-state|save_window_state",
            "plugin:dialog|open",
            "plugin:dialog|save",
            "plugin:dialog|message",
        ] {
            let error = call_from_window(cmd).unwrap_err().to_string();
            assert!(error.contains("not allowed"), "{cmd}: {error}");
        }
    }
}
