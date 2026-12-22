// Without this, Windows opens a console next to the window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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
        .manage(replay::MatchPage::default())
        .register_asynchronous_uri_scheme_protocol(replay::SCHEME, replay::serve_page)
        .invoke_handler(tauri::generate_handler![replay::open_replay])
}

/// The configuration, window files and permissions, built into the program.
fn context<R: tauri::Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

#[cfg(test)]
mod tests {
    use tauri::{
        WebviewWindowBuilder,
        ipc::{CallbackFn, InvokeBody},
        test::{INVOKE_KEY, get_ipc_response, mock_builder},
        webview::InvokeRequest,
    };

    /// Calls a command the way the window does, with the app's real permissions.
    fn call_from_window(cmd: &str) -> Result<serde_json::Value, serde_json::Value> {
        let app = super::set_up(mock_builder())
            .build(super::context())
            .unwrap();
        let config = &app.config().app.windows[0];
        let window = WebviewWindowBuilder::from_config(&app, config)
            .unwrap()
            .build()
            .unwrap();
        let request = InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: window.url().unwrap(),
            body: InvokeBody::default(),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        };
        get_ipc_response(&window, request).map(|body| body.deserialize().unwrap())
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
