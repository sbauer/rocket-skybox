use tauri_build::{AppManifest, Attributes};

fn main() {
    // Without this list, the window could use every command without a permission.
    let commands = AppManifest::new().commands(&[
        "open_replay",
        "open_dropped_replay",
        "list_replays",
        "replay_folder",
        "choose_replay_folder",
        "reset_replay_folder",
        "open_listed_replay",
        "list_edits",
    ]);
    tauri_build::try_build(Attributes::new().app_manifest(commands))
        .expect("the Tauri build failed");
}
