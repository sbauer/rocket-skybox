// Without this, Windows opens a console next to the window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod library;
mod replay;
mod rocket;

fn main() {
    set_up(tauri::Builder::default())
        .run(context())
        .expect("Rocket Skybox could not start");
}

/// Adds everything the window can use. `capabilities/main.json` says what of it is allowed.
fn set_up<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(library::Library::default())
        .manage(replay::MatchPage::default())
        .register_uri_scheme_protocol(replay::SCHEME, replay::serve_page)
        .invoke_handler(tauri::generate_handler![
            replay::open_replay,
            library::list_replays,
            library::choose_replay_folder,
            library::open_listed_replay,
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
        App, WebviewWindow, WebviewWindowBuilder,
        ipc::{CallbackFn, InvokeBody},
        test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder},
        webview::InvokeRequest,
    };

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
    fn window_can_open_only_listed_replays() {
        let folder = super::test_folder("window");
        let path = folder.to_str().unwrap();
        let replay = folder.join("listed.replay");
        let other = folder.join("other");
        fs::write(&replay, "not a replay").unwrap();
        fs::write(&other, "not a replay").unwrap();
        let settings = json!({ "replay_folder": path }).to_string();
        fs::write(folder.join("settings.json"), settings).unwrap();
        let (_app, window) = start(Some(path));
        let open = |path| call(&window, "open_listed_replay", json!({ "path": path }));

        // Nothing is listed yet.
        let refused = "This replay is not in the current list";
        assert_eq!(open(&replay).unwrap_err(), refused);

        let library = call(&window, "list_replays", json!({})).unwrap();
        assert_eq!(library["directory"], path);
        assert_eq!(library["replays"].as_array().unwrap().len(), 1);
        assert_eq!(library["replays"][0]["path"], replay.to_str().unwrap());

        // This error is from `rocket`, so the file was opened.
        let error = open(&replay).unwrap_err().to_string();
        assert!(error.contains("header data"), "{error}");
        assert_eq!(open(&other).unwrap_err(), refused);

        // A caller can't choose the folder.
        let other = json!({ "folder": "/", "dir": "/", "path": "/" });
        assert_eq!(call(&window, "list_replays", other).unwrap(), library);
        fs::remove_dir_all(folder).unwrap();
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
        assert!(call("unknown_command").is_err());
    }

    #[test]
    fn window_can_not_use_other_commands() {
        for cmd in [
            "plugin:app|name",
            "plugin:window|close",
            "plugin:event|emit",
            "plugin:dialog|open",
            "plugin:dialog|save",
            "plugin:dialog|message",
        ] {
            let error = call_from_window(cmd).unwrap_err().to_string();
            assert!(error.contains("not allowed"), "{cmd}: {error}");
        }
    }
}
