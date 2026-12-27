//! The replay library: the replays in one folder, as `rocket replays list` finds them.
//! `src/library.ts` documents the commands and their results for the window.

use std::{
    ffi::OsStr,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    process,
    sync::{Mutex, MutexGuard, PoisonError},
    time::SystemTime,
};

use serde::{Deserialize, Serialize};
use tauri::{Manager, Runtime, WebviewWindow, async_runtime::spawn_blocking};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use crate::{replay, rocket};

/// The version of `rocket`'s list that `Replays` describes.
const SCHEMA_VERSION: u64 = 1;

/// What the app knows about the library while it runs.
#[derive(Default)]
pub struct Library(Mutex<Listed>);

#[derive(Default)]
struct Listed {
    /// The paths in the current list. Only these can be opened without the file dialog.
    paths: Vec<String>,
    /// Starting a list or changing the folder invalidates earlier scans.
    started: u64,
}

/// `rocket`'s list. Its `docs/json.md` describes the fields.
#[derive(Debug, Serialize, Deserialize)]
pub struct Replays {
    directory: String,
    replays: Vec<Replay>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Replay {
    position: u64,
    path: String,
    file: String,
    modified: Option<String>,
    status: Status,
    error: Option<String>,
    replay_id: Option<String>,
    name: Option<String>,
    date: Option<String>,
    map: Option<String>,
    match_type: Option<String>,
    team_size: Option<i32>,
    length_seconds: Option<i32>,
    blue_score: Option<i64>,
    blue_score_derived: bool,
    orange_score: Option<i64>,
    orange_score_derived: bool,
    winner: Option<i32>,
    winner_derived: bool,
    forfeit: Option<bool>,
    saved_by: Option<String>,
    saved_by_team: Option<i32>,
    saved_by_team_derived: bool,
    players: Vec<Player>,
}

// Platform and account identifiers are not part of the window's library.
#[derive(Debug, Serialize, Deserialize)]
struct Player {
    name: Option<String>,
    team: Option<i32>,
    score: Option<i32>,
    goals: Option<i32>,
    assists: Option<i32>,
    saves: Option<i32>,
    shots: Option<i32>,
    is_bot: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Ok,
    Unreadable,
}

/// Why there is no list.
#[derive(Debug, Serialize)]
pub struct ListError {
    kind: ErrorKind,
    /// Can contain names of files, so show it only as text.
    message: String,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum ErrorKind {
    /// There is no folder, or several, or it can't be read. Choosing one can help.
    Folder,
    /// A later list was started, and only that one counts.
    Outdated,
    /// Choosing a folder doesn't help.
    Other,
}

impl ListError {
    fn folder(message: impl ToString) -> Self {
        let (kind, message) = (ErrorKind::Folder, message.to_string());
        Self { kind, message }
    }

    fn other(message: impl ToString) -> Self {
        let (kind, message) = (ErrorKind::Other, message.to_string());
        Self { kind, message }
    }
}

impl From<rocket::Error> for ListError {
    fn from(error: rocket::Error) -> Self {
        match error {
            // By its documentation, this means that it can't find or read the folder.
            rocket::Error::Failed {
                status: Some(1), ..
            } => Self::folder(error),
            _ => Self::other(error),
        }
    }
}

/// Lists the replays in the remembered folder or, without one, in the folder
/// that `rocket` finds.
#[tauri::command]
pub async fn list_replays<R: Runtime>(window: WebviewWindow<R>) -> Result<Replays, ListError> {
    spawn_blocking(move || {
        let settings = settings_file(&window).map_err(ListError::other)?;
        let library = window.state::<Library>();
        library.list(&settings, |args| rocket::run(args))
    })
    .await
    .map_err(ListError::other)?
}

/// Read the override independently of a scan, which can stall on a disconnected drive.
#[tauri::command]
pub async fn replay_folder<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<Option<PathBuf>, String> {
    spawn_blocking(move || remembered(&settings_file(&window)?).map_err(|error| error.message))
        .await
        .map_err(|error| error.to_string())?
}

/// Asks for the replay folder and remembers it. Returns whether one was picked.
///
/// The caller can't choose the folder, because on Linux that could be the match
/// page instead of the window.
#[tauri::command]
pub async fn choose_replay_folder<R: Runtime>(window: WebviewWindow<R>) -> Result<bool, String> {
    spawn_blocking(move || {
        let Some(folder) = window
            .dialog()
            .file()
            .set_parent(&window)
            .blocking_pick_folder()
        else {
            return Ok(false);
        };
        let folder = folder.into_path().map_err(|error| error.to_string())?;
        window
            .state::<Library>()
            .change_folder(&settings_file(&window)?, Some(&folder))?;
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Like the picker, require a native user action even if the match frame calls this.
#[tauri::command]
pub async fn reset_replay_folder<R: Runtime>(window: WebviewWindow<R>) -> Result<bool, String> {
    spawn_blocking(move || {
        let confirmed = window
            .dialog()
            .message("Stop using the custom folder and let Skybox find your replay library? No files will be moved.")
            .parent(&window)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Use automatic location".into(),
                "Cancel".into(),
            ))
            .blocking_show();
        if !confirmed {
            return Ok(false);
        }
        window
            .state::<Library>()
            .change_folder(&settings_file(&window)?, None)?;
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Makes the match page of a replay in the current list, which replaces the one before.
///
/// `path` only says which one it is. Any other path is refused, whoever calls this.
#[tauri::command]
pub async fn open_listed_replay<R: Runtime>(
    window: WebviewWindow<R>,
    path: String,
) -> Result<(), String> {
    spawn_blocking(move || {
        replay::opening(&window, || {
            let listed = window.state::<Library>().find(&path)?;
            replay::open(&window, Path::new(&listed))
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

impl Library {
    fn listed(&self) -> MutexGuard<'_, Listed> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change_folder(&self, settings: &Path, folder: Option<&Path>) -> Result<(), String> {
        remember(settings, folder)?;
        let mut listed = self.listed();
        listed.started += 1;
        listed.paths.clear();
        Ok(())
    }

    fn list(
        &self,
        settings: &Path,
        rocket: impl FnOnce(&[&OsStr]) -> Result<Vec<u8>, rocket::Error>,
    ) -> Result<Replays, ListError> {
        // Before the settings are read, so that the last list has the last folder.
        let number = {
            let mut listed = self.listed();
            listed.started += 1;
            listed.started
        };
        // Nothing is locked now. `rocket` can hang, for example on a network drive, and
        // the list of another folder must not wait for it.
        let result = remembered(settings).and_then(|folder| {
            let mut args = ["replays", "list", "--format", "json"]
                .map(OsStr::new)
                .to_vec();
            if let Some(folder) = &folder {
                args.extend([OsStr::new("--dir"), folder.as_os_str()]);
            }
            parse(&rocket(&args)?)
        });
        let mut listed = self.listed();
        if listed.started != number {
            return Err(ListError {
                kind: ErrorKind::Outdated,
                message: "A newer list was started".into(),
            });
        }
        // Without a list, there is nothing to open.
        let replays = result.iter().flat_map(|result| &result.replays);
        listed.paths = replays.map(|replay| replay.path.clone()).collect();
        result
    }

    /// Returns the path from the current list that is the same as this one, if it
    /// surely belongs to the listed file.
    fn find(&self, path: &str) -> Result<String, String> {
        let listed = self.listed();
        let found = listed.paths.iter().find(|listed| *listed == path);
        let found = found.ok_or("This replay is not in the current list")?;
        // `rocket` writes this character for what is not Unicode in a path. The path can
        // then be the one of another file, in the list or in another folder.
        if found.contains(char::REPLACEMENT_CHARACTER) {
            return Err(
                "The path of this replay has unreadable characters. Pick the file in the file dialog instead"
                    .into(),
            );
        }
        Ok(found.clone())
    }
}

fn parse(json: &[u8]) -> Result<Replays, ListError> {
    #[derive(Deserialize)]
    struct Version {
        schema_version: u64,
    }
    let invalid = |error| ListError::other(format!("The replay list is not valid: {error}"));
    // First, because the rest can look different in another version.
    let Version { schema_version } = serde_json::from_slice(json).map_err(invalid)?;
    if schema_version != SCHEMA_VERSION {
        return Err(ListError::other(format!(
            "The replay list has version {schema_version}, but the app only knows version {SCHEMA_VERSION}"
        )));
    }
    serde_json::from_slice(json).map_err(invalid)
}

fn settings_file<R: Runtime>(window: &WebviewWindow<R>) -> Result<PathBuf, String> {
    let folder = window.path().app_config_dir();
    folder
        .map(|folder| folder.join("settings.json"))
        .map_err(|error| format!("The settings folder was not found: {error}"))
}

fn read_settings(
    settings: &Path,
) -> serde_json::Result<serde_json::Map<String, serde_json::Value>> {
    match fs::read(settings) {
        Ok(json) => serde_json::from_slice(&json),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(serde_json::Map::new()),
        Err(error) => Err(serde_json::Error::io(error)),
    }
}

/// Without an override, `rocket` handles discovery, including ROCKET_REPLAY_DIR.
fn remembered(settings: &Path) -> Result<Option<PathBuf>, ListError> {
    let invalid = |error: &dyn ToString| {
        let error = error.to_string();
        ListError::folder(format!("The remembered folder could not be read: {error}"))
    };
    let mut values = read_settings(settings).map_err(|error| invalid(&error))?;
    let Some(value) = values.remove("replay_folder") else {
        return Ok(None);
    };
    let replay_folder: PathBuf = serde_json::from_value(value).map_err(|error| invalid(&error))?;
    // `rocket` would ignore an empty path, and look for others in the working folder.
    if !replay_folder.is_absolute() {
        return Err(invalid(&"it has no full path"));
    }
    Ok(Some(replay_folder))
}

fn remember(settings: &Path, replay_folder: Option<&Path>) -> Result<(), String> {
    let mut values = match read_settings(settings) {
        // As before, an explicit choice can repair a broken settings file.
        Err(error) if replay_folder.is_some() && !error.is_io() => serde_json::Map::new(),
        result => result.map_err(|error| format!("The folder could not be remembered: {error}"))?,
    };
    if let Some(folder) = replay_folder {
        let path = serde_json::to_value(folder)
            .map_err(|error| format!("This folder can't be used: {error}"))?;
        values.insert("replay_folder".into(), path);
    } else {
        values.remove("replay_folder");
    }
    let json = serde_json::to_vec(&values).map_err(|error| error.to_string())?;
    fs::create_dir_all(settings.parent().unwrap_or(settings))
        .and_then(|()| write_beside(settings, &json))
        .and_then(|new| {
            // Renaming replaces the file at once, so it is never half written.
            fs::rename(&new, settings).inspect_err(|_| {
                let _ = fs::remove_file(&new);
            })
        })
        .map_err(|error| format!("The folder could not be remembered: {error}"))
}

/// Writes a new file next to `file` and returns its path. Nothing else writes to it,
/// not even another running copy of the app that saves at the same time.
fn write_beside(file: &Path, content: &[u8]) -> io::Result<PathBuf> {
    loop {
        let now = SystemTime::UNIX_EPOCH.elapsed().unwrap_or_default();
        let new = file.with_extension(format!("{}-{}.new", process::id(), now.as_nanos()));
        match File::create_new(&new) {
            Ok(mut created) => {
                let written = created.write_all(content);
                drop(created);
                if let Err(error) = written {
                    let _ = fs::remove_file(&new);
                    return Err(error);
                }
                return Ok(new);
            }
            // The time is another one now.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{sync::mpsc, thread, time::Duration};

    use super::*;
    use crate::test_folder;

    /// Lists a chosen folder with the real `rocket`.
    fn list(library: &Library, settings: &Path) -> Result<Replays, ListError> {
        library.list(settings, |args| rocket::run(args))
    }

    fn json(version: u64, replays: &str) -> Vec<u8> {
        format!(r#"{{"schema_version": {version}, "directory": "/d", "replays": [{replays}]}}"#)
            .into_bytes()
    }

    const READABLE: &str = r#"{
        "position": 1, "path": "/d/a.replay", "file": "a.replay",
        "modified": "2026-12-20T21:14:00Z", "status": "ok", "error": null,
        "replay_id": "0123456789ABCDEF0123456789ABCDEF",
        "name": null, "date": "2026-12-20 21-14-00", "map": "street_p",
        "match_type": "Online", "blue_score": 2, "blue_score_derived": false,
        "orange_score": 0, "orange_score_derived": true,
        "team_size": 1, "length_seconds": 321, "winner": 0, "winner_derived": true,
        "forfeit": false, "saved_by": "Nova", "saved_by_team": 0, "saved_by_team_derived": true,
        "players": [
            {"name":"Nova","team":0,"score":260,"goals":2,"assists":0,"saves":1,"shots":4,"is_bot":false},
            {"name":"Comet","team":1,"score":null,"goals":0,"assists":null,"saves":0,"shots":1,"is_bot":true}
        ]
    }"#;

    #[test]
    fn results_keep_the_match_fields_but_not_player_identifiers() {
        let replay: serde_json::Value = serde_json::from_str(READABLE).unwrap();
        let expected = serde_json::json!({ "directory": "/d", "replays": [replay] });
        let mut input = replay.clone();
        input["players"][0]["platform"] = "OnlinePlatform_Steam".into();
        input["players"][0]["online_id"] = "123".into();
        input["players"][0]["epic_account_id"] = "example".into();
        let result = serde_json::to_value(parse(&json(1, &input.to_string())).unwrap()).unwrap();
        assert_eq!(result, expected);
    }

    #[test]
    fn unknown_match_fields_stay_unknown() {
        let mut replay: serde_json::Value = serde_json::from_str(READABLE).unwrap();
        for field in [
            "replay_id",
            "team_size",
            "length_seconds",
            "winner",
            "forfeit",
            "saved_by_team",
        ] {
            replay[field] = serde_json::Value::Null;
        }
        replay["winner_derived"] = false.into();
        replay["saved_by_team_derived"] = false.into();
        replay["players"] = serde_json::json!([]);
        let result = parse(&json(1, &replay.to_string())).unwrap();
        assert_eq!(serde_json::to_value(&result.replays[0]).unwrap(), replay);
    }

    #[test]
    fn other_versions_and_broken_lists_are_refused() {
        let library = Library::default();
        let none = Path::new("no-settings");
        for (list, expected) in [
            (json(2, READABLE), "has version 2, but"),
            // The version decides, even if nothing else is known.
            (br#"{"schema_version": 0}"#.to_vec(), "has version 0, but"),
            (br#"{"replays": []}"#.to_vec(), "missing field"),
            (json(1, r#"{"position": 1}"#), "missing field"),
            (b"".to_vec(), "not valid"),
        ] {
            library.list(none, |_| Ok(json(1, READABLE))).unwrap();
            let error = library.list(none, |_| Ok(list)).unwrap_err();
            assert_eq!(error.kind, ErrorKind::Other);
            assert!(error.message.contains(expected), "{}", error.message);
            assert!(library.find("/d/a.replay").is_err());
        }
    }

    #[test]
    fn only_the_current_list_can_be_opened() {
        let library = Library::default();
        let none = Path::new("no-settings");
        assert!(library.find("/d/a.replay").is_err());
        library.list(none, |_| Ok(json(1, READABLE))).unwrap();
        assert_eq!(library.find("/d/a.replay").unwrap(), "/d/a.replay");
        for path in [
            "",
            "1",
            "latest",
            "a.replay",
            "/d/../d/a.replay",
            "/d/b.replay",
        ] {
            let error = library.find(path).unwrap_err();
            assert_eq!(error, "This replay is not in the current list", "{path}");
        }
        library.list(none, |_| Ok(json(1, ""))).unwrap();
        assert!(library.find("/d/a.replay").is_err());
    }

    #[test]
    fn paths_with_replaced_characters_are_not_opened() {
        let library = Library::default();
        for path in ["/d/game\u{fffd}.replay", "/d\u{fffd}/a.replay"] {
            let replay = READABLE.replace("/d/a.replay", path);
            let list = || Ok(json(1, &replay));
            library.list(Path::new("no-settings"), |_| list()).unwrap();
            let error = library.find(path).unwrap_err();
            assert!(error.contains("unreadable characters"), "{error}");
        }
    }

    // Other systems don't allow the first name.
    #[cfg(target_os = "linux")]
    #[test]
    fn files_with_the_same_listed_path_are_not_opened() {
        use std::os::unix::ffi::OsStrExt;
        let folder = test_folder("same path");
        let settings = folder.join("settings.json");
        for name in [&b"game\xff.replay"[..], "game\u{fffd}.replay".as_bytes()] {
            fs::write(folder.join(OsStr::from_bytes(name)), "not a replay").unwrap();
        }
        fs::write(folder.join("other.replay"), "not a replay").unwrap();
        remember(&settings, Some(&folder)).unwrap();
        let library = Library::default();
        let replays = list(&library, &settings).unwrap().replays;
        assert_eq!(replays.len(), 3);
        let same = folder.join("game\u{fffd}.replay");
        let same = same.to_str().unwrap();
        assert_eq!(
            replays.iter().filter(|replay| replay.path == same).count(),
            2
        );
        assert!(library.find(same).is_err());
        // The others still open.
        assert!(
            library
                .find(folder.join("other.replay").to_str().unwrap())
                .is_ok()
        );
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn stuck_list_does_not_hold_up_a_new_one() {
        let (library, none) = (Library::default(), Path::new("no-settings"));
        let old = READABLE.replace("/d/a.replay", "/d/old.replay");
        let (done, is_done) = mpsc::channel();
        thread::scope(|scope| {
            let library = &library;
            let error = library.list(none, |_| {
                // This one is still running while the next one starts and ends.
                scope.spawn(move || {
                    let new = library.list(none, |_| Ok(json(1, READABLE)));
                    done.send(new.is_ok()).unwrap();
                });
                assert_eq!(is_done.recv_timeout(Duration::from_secs(10)), Ok(true));
                Ok(json(1, &old))
            });
            assert_eq!(error.unwrap_err().kind, ErrorKind::Outdated);
        });
        // The late result didn't replace the new list.
        assert!(library.find("/d/a.replay").is_ok());
        assert!(library.find("/d/old.replay").is_err());
    }

    #[test]
    fn without_a_choice_rocket_looks_for_the_folder() {
        let none = Path::new("no-settings");
        let result = Library::default().list(none, |args| {
            assert_eq!(args, ["replays", "list", "--format", "json"]);
            Ok(json(1, ""))
        });
        assert!(result.unwrap().replays.is_empty());
    }

    #[test]
    fn rocket_errors_say_if_a_folder_helps() {
        for (status, expected) in [
            (Some(1), ErrorKind::Folder),
            (Some(2), ErrorKind::Other),
            (None, ErrorKind::Other),
        ] {
            let message = "rocket: multiple replay libraries detected".to_owned();
            let error = Library::default()
                .list(Path::new("no-settings"), |_| {
                    Err(rocket::Error::Failed { status, message })
                })
                .unwrap_err();
            assert_eq!(error.kind, expected);
            assert_eq!(error.message, "rocket: multiple replay libraries detected");
        }
        let error = serde_json::to_value(ListError::folder("none")).unwrap();
        let expected = serde_json::json!({ "kind": "folder", "message": "none" });
        assert_eq!(error, expected);
    }

    // On Windows, `rocket` asks the system for the folder, so a test can't move it.
    #[cfg(unix)]
    #[test]
    fn no_folder_is_reported() {
        let home = test_folder("no folder");
        let error = Library::default()
            .list(&home.join("none"), |args| rocket::run_at_home(&home, args))
            .unwrap_err();
        assert_eq!(error.kind, ErrorKind::Folder);
        let expected = "no replay library detected";
        assert!(error.message.contains(expected), "{}", error.message);
        fs::remove_dir_all(home).unwrap();
    }

    // Only on Linux are there several places to look in.
    #[cfg(target_os = "linux")]
    #[test]
    fn several_folders_are_reported() {
        let home = test_folder("several");
        let demos = "drive_c/users/me/Documents/My Games/Rocket League/TAGame/Demos";
        let folders = ["one", "two"].map(|game| home.join("Games").join(game).join(demos));
        for folder in &folders {
            fs::create_dir_all(folder).unwrap();
        }
        let library = Library::default();
        let settings = home.join("settings.json");
        let run = |args: &[&OsStr]| rocket::run_at_home(&home, args);
        let error = library.list(&settings, run).unwrap_err();
        assert_eq!(error.kind, ErrorKind::Folder);
        let expected = "multiple replay libraries detected";
        assert!(error.message.contains(expected), "{}", error.message);

        // Choosing one of them is the way out.
        remember(&settings, Some(&folders[1])).unwrap();
        let replays = library.list(&settings, run).unwrap();
        assert_eq!(Path::new(&replays.directory), folders[1]);
        library.change_folder(&settings, None).unwrap();
        let error = Library::default().list(&settings, run).unwrap_err();
        assert!(error.message.contains(expected), "{}", error.message);
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn chosen_folder_is_remembered_and_listed() {
        let folder = test_folder("chosen");
        let settings = folder.join("new").join("settings.json");
        let (first, second) = (folder.join("first"), folder.join("second"));
        fs::create_dir(&first).unwrap();
        fs::create_dir(&second).unwrap();
        let library = Library::default();

        library.change_folder(&settings, Some(&first)).unwrap();
        let empty = list(&library, &settings).unwrap();
        assert_eq!(Path::new(&empty.directory), first);
        assert!(empty.replays.is_empty());

        fs::write(second.join("kaputt ü.replay"), "not a replay").unwrap();
        fs::write(second.join("notes.txt"), "not a replay").unwrap();
        library.change_folder(&settings, Some(&second)).unwrap();
        // As after a new start of the app, nothing but the file is needed.
        let library = Library::default();
        let replays = list(&library, &settings).unwrap().replays;
        assert_eq!(replays.len(), 1);
        let replay = &replays[0];
        assert!(matches!(replay.status, Status::Unreadable));
        assert_eq!(replay.replay_id, None);
        assert!(replay.players.is_empty());
        assert_eq!(replay.winner, None);
        assert_eq!(replay.forfeit, None);
        assert_eq!(replay.file, "kaputt ü.replay");
        assert_eq!(Path::new(&replay.path), second.join("kaputt ü.replay"));
        assert!(replay.error.as_ref().unwrap().contains("header data"));
        assert!(replay.modified.is_some());
        assert_eq!(library.find(&replay.path).unwrap(), replay.path);
        fs::remove_dir_all(folder).unwrap();
    }

    // On Windows, making links needs a special right.
    #[cfg(unix)]
    #[test]
    fn broken_link_stays_in_the_list() {
        let folder = test_folder("link");
        let settings = folder.join("settings.json");
        std::os::unix::fs::symlink("gone", folder.join("link.replay")).unwrap();
        remember(&settings, Some(&folder)).unwrap();
        let replays = list(&Library::default(), &settings).unwrap().replays;
        assert_eq!(replays.len(), 1);
        assert!(matches!(replays[0].status, Status::Unreadable));
        assert!(replays[0].error.is_some());
        assert_eq!(replays[0].modified, None);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn removed_folder_is_reported_but_not_forgotten() {
        let folder = test_folder("removed folder");
        let settings = folder.join("settings.json");
        let replays = folder.join("replays");
        fs::create_dir(&replays).unwrap();
        fs::write(replays.join("a.replay"), "not a replay").unwrap();
        remember(&settings, Some(&replays)).unwrap();
        let library = Library::default();
        let path = list(&library, &settings).unwrap().replays[0].path.clone();

        fs::remove_dir_all(&replays).unwrap();
        let error = list(&library, &settings).unwrap_err();
        assert_eq!(error.kind, ErrorKind::Folder);
        let expected = "read replay directory";
        assert!(error.message.contains(expected), "{}", error.message);
        assert!(library.find(&path).is_err());
        assert_eq!(remembered(&settings).unwrap().as_ref(), Some(&replays));

        // It can be on a drive that comes back.
        fs::create_dir(&replays).unwrap();
        assert!(list(&library, &settings).unwrap().replays.is_empty());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn reset_keeps_other_settings_and_invalidates_the_old_list_and_refresh() {
        let folder = test_folder("reset folder");
        let settings = folder.join("settings.json");
        let other = serde_json::json!({ "appearance": {"theme": "dark"} });
        fs::write(&settings, other.to_string()).unwrap();
        let library = Library::default();
        library.change_folder(&settings, Some(&folder)).unwrap();
        library.list(&settings, |_| Ok(json(1, READABLE))).unwrap();
        let refresh = library.list(&settings, |_| {
            library.change_folder(&settings, None).unwrap();
            assert!(library.find("/d/a.replay").is_err());
            Ok(json(1, READABLE))
        });
        assert_eq!(refresh.unwrap_err().kind, ErrorKind::Outdated);
        assert!(library.find("/d/a.replay").is_err());
        assert_eq!(
            read_settings(&settings).unwrap(),
            *other.as_object().unwrap()
        );
        assert_eq!(remembered(&settings).unwrap(), None);
        let after_restart = Library::default().list(&settings, |args| {
            assert_eq!(args, ["replays", "list", "--format", "json"]);
            Ok(json(1, ""))
        });
        assert!(after_restart.unwrap().replays.is_empty());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn damaged_settings_ask_for_a_folder() {
        let folder = test_folder("damaged settings");
        let settings = folder.join("settings.json");
        for content in [
            "",
            "{",
            r#"{"replay_folder": ""}"#,
            r#"{"replay_folder": "replays"}"#,
        ] {
            fs::write(&settings, content).unwrap();
            let result = Library::default().list(&settings, |_| panic!("rocket was started"));
            let error = result.unwrap_err();
            assert_eq!(error.kind, ErrorKind::Folder, "{content}");
            let expected = "remembered folder could not be read";
            assert!(error.message.contains(expected), "{}", error.message);
            remember(&settings, Some(&folder)).unwrap();
            assert_eq!(remembered(&settings).unwrap().as_ref(), Some(&folder));
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn saves_at_the_same_time_stay_apart() {
        let folder = test_folder("saves");
        let settings = folder.join("settings.json");
        // Both are written before either is in place, as two copies of the app could do.
        let first = write_beside(&settings, b"the longer first one").unwrap();
        let second = write_beside(&settings, b"second").unwrap();
        assert_ne!(first, second);
        fs::rename(&first, &settings).unwrap();
        assert_eq!(fs::read(&settings).unwrap(), b"the longer first one");
        fs::rename(&second, &settings).unwrap();
        assert_eq!(fs::read(&settings).unwrap(), b"second");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn failed_save_leaves_no_file() {
        let folder = test_folder("failed save");
        // A folder in its place can't be replaced by a file.
        let settings = folder.join("settings.json");
        fs::create_dir(&settings).unwrap();
        let error = remember(&settings, Some(&folder)).unwrap_err();
        assert!(error.contains("could not be remembered"), "{error}");
        let left = fs::read_dir(&folder).unwrap();
        let left: Vec<_> = left.map(|entry| entry.unwrap().path()).collect();
        assert_eq!(left, [settings]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn unusable_settings_folder_is_an_error() {
        let folder = test_folder("unusable settings");
        let file = folder.join("file");
        fs::write(&file, "").unwrap();
        let error = remember(&file.join("settings.json"), Some(&folder)).unwrap_err();
        assert!(error.contains("could not be remembered"), "{error}");
        fs::remove_dir_all(folder).unwrap();
    }

    // macOS doesn't allow such names, but the path alone is enough here.
    #[cfg(unix)]
    #[test]
    fn folder_without_a_unicode_name_is_refused() {
        use std::os::unix::ffi::OsStrExt;
        let folder = test_folder("not unicode");
        let settings = folder.join("settings.json");
        let name = OsStr::from_bytes(b"/replays \xff");
        let error = remember(&settings, Some(Path::new(name))).unwrap_err();
        assert!(error.contains("This folder can't be used"), "{error}");
        assert!(!settings.exists());
        fs::remove_dir_all(folder).unwrap();
    }
}
