//! The replay library: the replays in one folder, as `rocket replays list` finds them.
//! `src/library.ts` documents the commands and their results for the window.

pub mod files;

use std::{
    collections::{HashMap, VecDeque},
    ffi::OsStr,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    process,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::SystemTime,
};

use serde::{Deserialize, Serialize};
use tauri::{Manager, Runtime, WebviewWindow, async_runtime::spawn_blocking};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use crate::{
    recordings::{self, Before},
    replay, rocket, sha256,
};

/// The version of `rocket`'s list that `Replays` describes.
const SCHEMA_VERSION: u64 = 1;

type Recordings = Vec<(String, Arc<recordings::Listed>)>;
type Files = HashMap<String, Option<Arc<recordings::Listed>>>;

/// How many lists an edit can be late.
const KEPT_LISTS: usize = 5;

/// What the app knows about the library while it runs.
#[derive(Default)]
pub struct Library(Mutex<Listed>);

#[derive(Default)]
struct Listed {
    /// The paths in the current list. Only these can be opened without the file dialog.
    files: Files,
    /// Evidence for the next scan only. These paths aren't authorized by the current list.
    moved: HashMap<PathBuf, recordings::Stamp>,
    /// The number of the current list, as counted by `started`.
    current: u64,
    /// The recordings in the last lists, with their keys. The first is the current list. The
    /// others are for edits that are still on their way when a newer list arrives.
    recordings: VecDeque<Recordings>,
    /// Starting a list or changing the folder invalidates earlier scans.
    started: u64,
    /// Secret cached for this app session so player keys stay stable across refreshes.
    secret: Option<[u8; 32]>,
}

/// `rocket`'s list. Its `docs/json.md` describes the fields.
#[derive(Debug, Serialize)]
pub struct Replays {
    generation: u64,
    directory: String,
    replays: Vec<Replay>,
}

#[derive(Debug, Serialize)]
struct Replay {
    position: u64,
    path: String,
    file: String,
    modified: Option<String>,
    status: Status,
    error: Option<String>,
    replay_id: Option<String>,
    /// The key for stars and notes, if the recording can be recognized.
    recording: Option<String>,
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

// Platform and account identifiers stay in Rust and are mapped to opaque local keys.
#[derive(Debug, Serialize)]
struct Player {
    id: Option<String>,
    name: Option<String>,
    team: Option<i32>,
    score: Option<i32>,
    goals: Option<i32>,
    assists: Option<i32>,
    saves: Option<i32>,
    shots: Option<i32>,
    is_bot: Option<bool>,
}

#[derive(Deserialize)]
struct RawReplays {
    directory: String,
    replays: Vec<RawReplay>,
}

#[derive(Deserialize)]
struct RawReplay {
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
    players: Vec<RawPlayer>,
}

#[derive(Deserialize)]
struct RawPlayer {
    name: Option<String>,
    team: Option<i32>,
    score: Option<i32>,
    goals: Option<i32>,
    assists: Option<i32>,
    saves: Option<i32>,
    shots: Option<i32>,
    is_bot: Option<bool>,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    online_id: Option<String>,
    #[serde(default)]
    epic_account_id: Option<String>,
}

impl Replays {
    /// Gives each replay the key of its recording, and returns what is behind the keys.
    fn recognize(
        &mut self,
        secret: &[u8; 32],
        number: u64,
        before: &Before,
    ) -> (Recordings, Files) {
        self.generation = number;
        let mut recordings = Vec::new();
        let mut files = Files::new();
        for replay in &mut self.replays {
            let (id, modified) = (replay.replay_id.as_deref(), replay.modified.as_deref());
            let file = recordings::Listed::new(id, &replay.path, modified, before).map(Arc::new);
            files.insert(replay.path.clone(), file.clone());
            if !matches!(replay.status, Status::Unreadable)
                && let Some(listed) = file
            {
                let parts = listed.parts(number);
                let parts: Vec<_> = parts.iter().map(Vec::as_slice).collect();
                let key = opaque_key("r:", secret, &parts);
                replay.recording = Some(key.clone());
                recordings.push((key, listed));
            }
        }
        (recordings, files)
    }
}

impl RawReplays {
    fn into_replays(self, secret: &[u8; 32]) -> Replays {
        Replays {
            generation: 0,
            directory: self.directory,
            replays: self
                .replays
                .into_iter()
                .map(|replay| replay.into_replay(secret))
                .collect(),
        }
    }
}

impl RawReplay {
    fn into_replay(self, secret: &[u8; 32]) -> Replay {
        Replay {
            position: self.position,
            path: self.path,
            file: self.file,
            modified: self.modified,
            status: self.status,
            error: self.error,
            replay_id: self.replay_id,
            recording: None,
            name: self.name,
            date: self.date,
            map: self.map,
            match_type: self.match_type,
            team_size: self.team_size,
            length_seconds: self.length_seconds,
            blue_score: self.blue_score,
            blue_score_derived: self.blue_score_derived,
            orange_score: self.orange_score,
            orange_score_derived: self.orange_score_derived,
            winner: self.winner,
            winner_derived: self.winner_derived,
            forfeit: self.forfeit,
            saved_by: self.saved_by,
            saved_by_team: self.saved_by_team,
            saved_by_team_derived: self.saved_by_team_derived,
            players: self
                .players
                .into_iter()
                .map(|player| player.into_player(secret))
                .collect(),
        }
    }
}

impl RawPlayer {
    fn into_player(self, secret: &[u8; 32]) -> Player {
        let id = player_key(&self, secret);
        Player {
            id,
            name: self.name,
            team: self.team,
            score: self.score,
            goals: self.goals,
            assists: self.assists,
            saves: self.saves,
            shots: self.shots,
            is_bot: self.is_bot,
        }
    }
}

/// Derives an opaque local key for a non-bot player without exposing raw account IDs.
/// Uses nonempty Epic account ID, else `(platform, nonzero online_id)`, keyed with a
/// per-installation random secret so keys cannot be reversed or correlated across machines.
/// Players without a verified account or online ID get `None` so bare names are never
/// treated as globally unique identities across matches.
fn player_key(player: &RawPlayer, secret: &[u8; 32]) -> Option<String> {
    if player.is_bot == Some(true) {
        return None;
    }
    if let Some(epic) = non_empty(player.epic_account_id.as_deref()) {
        return Some(opaque_key("a:", secret, &[b"epic", epic.as_bytes()]));
    }
    if let (Some(platform), Some(online_id)) = (
        non_empty(player.platform.as_deref()),
        non_empty(player.online_id.as_deref()),
    ) && !online_id.bytes().all(|byte| byte == b'0')
    {
        return Some(opaque_key(
            "a:",
            secret,
            &[b"online", platform.as_bytes(), online_id.as_bytes()],
        ));
    }
    None
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|text| !text.is_empty())
}

fn opaque_key(prefix: &str, secret: &[u8; 32], parts: &[&[u8]]) -> String {
    let mut input = Vec::from(&b"skybox-player-v2"[..]);
    input.push(0);
    input.extend_from_slice(secret);
    for part in parts {
        input.push(0);
        input.extend_from_slice(&(part.len() as u64).to_be_bytes());
        input.extend_from_slice(part);
    }
    let digest = hash(&input);
    let mut key = String::with_capacity(prefix.len() + 32);
    key.push_str(prefix);
    for byte in &digest[..16] {
        use std::fmt::Write as _;
        let _ = write!(key, "{byte:02x}");
    }
    key
}

fn hash(mut data: &[u8]) -> [u8; 32] {
    sha256::of(&mut data).expect("reading from memory can't fail")
}

/// Reads or creates a per-installation 32-byte secret beside `settings.json`,
/// caching the chosen secret for the session so player keys stay stable across refreshes.
fn load_or_create_secret(settings: &Path, library: &Library) -> [u8; 32] {
    if let Some(secret) = library.listed().secret {
        return secret;
    }
    let resolved = if settings.is_absolute() {
        persisted_secret(&settings.with_file_name("player-key.secret"))
    } else {
        None
    };
    let mut listed = library.listed();
    *listed
        .secret
        .get_or_insert_with(|| resolved.unwrap_or_else(random_secret))
}

fn persisted_secret(path: &Path) -> Option<[u8; 32]> {
    let mut replace = false;
    match fs::read(path) {
        Ok(bytes) => match bytes.try_into() {
            Ok(secret) => return Some(secret),
            // Repair an empty or short file left by an interrupted write.
            Err(_) => replace = true,
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        // Do not overwrite an existing file on permission or I/O errors.
        Err(_) => return None,
    }
    // Never persist a weak fallback secret if the OS RNG fails.
    let secret = os_random_bytes().ok()?;
    let parent = path.parent()?;
    fs::create_dir_all(parent).ok()?;
    let temp = write_secret_beside(path, &secret).ok()?;
    if replace {
        return match fs::rename(&temp, path) {
            Ok(()) => Some(secret),
            Err(_) => {
                let _ = fs::remove_file(&temp);
                None
            }
        };
    }
    let published = fs::hard_link(&temp, path);
    match published {
        Ok(()) => {
            let _ = fs::remove_file(&temp);
            Some(secret)
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            let _ = fs::remove_file(&temp);
            read_secret(path)
        }
        // Filesystems without hard links (including FAT returning EPERM) fall back to rename.
        Err(_) => match fs::rename(&temp, path) {
            Ok(()) => Some(secret),
            Err(_) => {
                let _ = fs::remove_file(&temp);
                None
            }
        },
    }
}

fn read_secret(path: &Path) -> Option<[u8; 32]> {
    let bytes = fs::read(path).ok()?;
    bytes.try_into().ok()
}

fn write_secret_beside(file: &Path, secret: &[u8; 32]) -> io::Result<PathBuf> {
    loop {
        let now = SystemTime::UNIX_EPOCH.elapsed().unwrap_or_default();
        let new = file.with_extension(format!("{}-{}.new", process::id(), now.as_nanos()));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        match options.open(&new) {
            Ok(mut created) => {
                let written = created.write_all(secret).and_then(|()| created.sync_all());
                drop(created);
                if let Err(error) = written {
                    let _ = fs::remove_file(&new);
                    return Err(error);
                }
                return Ok(new);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
}

fn random_secret() -> [u8; 32] {
    if let Ok(secret) = os_random_bytes() {
        return secret;
    }
    // Unreachable on supported platforms; mix process/time entropy as a last resort.
    let mut fallback = Vec::new();
    fallback.extend_from_slice(&process::id().to_be_bytes());
    let now = SystemTime::UNIX_EPOCH.elapsed().unwrap_or_default();
    fallback.extend_from_slice(&now.as_nanos().to_be_bytes());
    hash(&fallback)
}

#[cfg(unix)]
fn os_random_bytes() -> io::Result<[u8; 32]> {
    use std::io::Read as _;
    let mut buf = [0u8; 32];
    File::open("/dev/urandom")?.read_exact(&mut buf)?;
    Ok(buf)
}

#[cfg(windows)]
fn os_random_bytes() -> io::Result<[u8; 32]> {
    #[link(name = "bcrypt")]
    unsafe extern "system" {
        fn BCryptGenRandom(
            h_algorithm: *mut std::ffi::c_void,
            pb_buffer: *mut u8,
            cb_buffer: u32,
            dw_flags: u32,
        ) -> i32;
    }
    const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
    let mut buf = [0u8; 32];
    // SAFETY: `buf` is a valid writable 32-byte buffer and null algorithm is documented
    // with `BCRYPT_USE_SYSTEM_PREFERRED_RNG`.
    let status = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            buf.as_mut_ptr(),
            buf.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status == 0 {
        Ok(buf)
    } else {
        Err(io::Error::other(format!(
            "BCryptGenRandom failed: {status}"
        )))
    }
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
            .title("Use automatic location?")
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
        listed.files.clear();
        listed.moved.clear();
        Ok(())
    }

    pub fn list(
        &self,
        settings: &Path,
        rocket: impl FnOnce(&[&OsStr]) -> Result<Vec<u8>, rocket::Error>,
    ) -> Result<Replays, ListError> {
        // Before the settings are read, so that the last list has the last folder.
        let (number, before) = {
            let mut listed = self.listed();
            listed.started += 1;
            let before = Before::new(
                listed.files.values().filter_map(Option::as_deref),
                &listed.moved,
            );
            (listed.started, before)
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
            let bytes = rocket(&args)?;
            let secret = load_or_create_secret(settings, self);
            let mut replays = parse(&bytes, &secret)?;
            let (recordings, files) = replays.recognize(&secret, number, &before);
            Ok((replays, recordings, files))
        });
        let mut listed = self.listed();
        if listed.started != number {
            return Err(ListError {
                kind: ErrorKind::Outdated,
                message: "A newer list was started".into(),
            });
        }
        listed.current = number;
        // Without a list, there is nothing to open.
        listed.files.clear();
        listed.moved.clear();
        listed.recordings.push_front(Vec::new());
        listed.recordings.truncate(KEPT_LISTS);
        let (replays, recordings, files) = result?;
        listed.files = files;
        listed.recordings[0] = recordings;
        Ok(replays)
    }

    /// The recordings in the current list, copies included, and the number of that list.
    pub fn recordings(&self) -> (u64, Recordings) {
        let listed = self.listed();
        let current = listed.recordings.front().cloned();
        (listed.current, current.unwrap_or_default())
    }

    /// Whether no newer list was started.
    pub fn is_current(&self, number: u64) -> bool {
        self.listed().started == number
    }

    /// All files that had this key in the last lists, the current one first.
    pub fn copies(&self, key: &str) -> Vec<Arc<recordings::Listed>> {
        let listed = self.listed();
        let all = listed.recordings.iter().flatten();
        all.filter(|(other, _)| other == key)
            .map(|(_, recording)| recording.clone())
            .collect()
    }

    /// Returns the path from the current list that is the same as this one, if it
    /// surely belongs to the listed file.
    fn find(&self, path: &str) -> Result<String, String> {
        let listed = self.listed();
        let (found, _) = listed
            .files
            .get_key_value(path)
            .ok_or("This replay is not in the current list")?;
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

fn parse(json: &[u8], secret: &[u8; 32]) -> Result<Replays, ListError> {
    #[derive(Deserialize)]
    struct Version {
        schema_version: u64,
    }
    // Omit serde value excerpts so malformed account/online IDs never leak to the window.
    let invalid = |error: serde_json::Error| {
        let message = error.to_string();
        if message.starts_with("missing field") {
            ListError::other(format!("The replay list is not valid: {message}"))
        } else {
            ListError::other(format!(
                "The replay list is not valid (line {}, column {})",
                error.line(),
                error.column()
            ))
        }
    };
    // First, because the rest can look different in another version.
    let Version { schema_version } = serde_json::from_slice(json).map_err(invalid)?;
    if schema_version != SCHEMA_VERSION {
        return Err(ListError::other(format!(
            "The replay list has version {schema_version}, but the app only knows version {SCHEMA_VERSION}"
        )));
    }
    serde_json::from_slice::<RawReplays>(json)
        .map(|raw| raw.into_replays(secret))
        .map_err(invalid)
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
    let failure = if replay_folder.is_some() {
        "The folder could not be remembered"
    } else {
        "The automatic location could not be restored"
    };
    let mut values = match read_settings(settings) {
        // As before, an explicit choice can repair a broken settings file.
        Err(error) if replay_folder.is_some() && !error.is_io() => serde_json::Map::new(),
        result => result.map_err(|error| format!("{failure}: {error}"))?,
    };
    if let Some(folder) = replay_folder {
        let path = serde_json::to_value(folder)
            .map_err(|error| format!("This folder can't be used: {error}"))?;
        values.insert("replay_folder".into(), path);
    } else {
        values.remove("replay_folder");
    }
    let json = serde_json::to_vec(&values).map_err(|error| format!("{failure}: {error}"))?;
    fs::create_dir_all(settings.parent().unwrap_or(settings))
        .and_then(|()| write_beside(settings, &json))
        .and_then(|new| {
            // Renaming replaces the file at once, so it is never half written.
            fs::rename(&new, settings).inspect_err(|_| {
                let _ = fs::remove_file(&new);
            })
        })
        .map_err(|error| format!("{failure}: {error}"))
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

    const TEST_SECRET: [u8; 32] = [0x42; 32];

    #[test]
    fn results_keep_the_match_fields_but_not_player_identifiers() {
        let mut expected_replay: serde_json::Value = serde_json::from_str(READABLE).unwrap();
        let mut input = expected_replay.clone();
        input["players"][0]["platform"] = "OnlinePlatform_Steam".into();
        input["players"][0]["online_id"] = "76561198000000123".into();
        input["players"][0]["epic_account_id"] = "example-epic-id".into();
        let result =
            serde_json::to_value(parse(&json(1, &input.to_string()), &TEST_SECRET).unwrap())
                .unwrap();
        let serialized = result.to_string();
        for secret in [
            "OnlinePlatform_Steam",
            "76561198000000123",
            "example-epic-id",
            "platform",
            "online_id",
            "epic_account_id",
        ] {
            assert!(
                !serialized.contains(secret),
                "{secret} leaked in {serialized}"
            );
        }
        let nova_id = result["replays"][0]["players"][0]["id"]
            .as_str()
            .expect("non-bot player gets an opaque id");
        assert!(nova_id.starts_with("a:"), "{nova_id}");
        expected_replay["players"][0]["id"] = nova_id.into();
        expected_replay["players"][1]["id"] = serde_json::Value::Null;
        // Only a finished list has the keys.
        expected_replay["recording"] = serde_json::Value::Null;
        let expected =
            serde_json::json!({ "generation": 0, "directory": "/d", "replays": [expected_replay] });
        assert_eq!(result, expected);
    }

    #[test]
    fn player_keys_differ_per_installation_secret_and_persist_across_restarts() {
        let mut input: serde_json::Value = serde_json::from_str(READABLE).unwrap();
        input["players"][0]["platform"] = "OnlinePlatform_Steam".into();
        input["players"][0]["online_id"] = "76561198000000123".into();
        let payload = json(1, &input.to_string());

        let folder_a = test_folder("secret a");
        let folder_b = test_folder("secret b");
        let settings_a = folder_a.join("settings.json");
        let settings_b = folder_b.join("settings.json");

        let first = Library::default()
            .list(&settings_a, |_| Ok(payload.clone()))
            .unwrap();
        let relaunched = Library::default()
            .list(&settings_a, |_| Ok(payload.clone()))
            .unwrap();
        let other_install = Library::default()
            .list(&settings_b, |_| Ok(payload))
            .unwrap();

        let id_a = first.replays[0].players[0].id.as_deref().unwrap();
        let id_a_relaunch = relaunched.replays[0].players[0].id.as_deref().unwrap();
        let id_b = other_install.replays[0].players[0].id.as_deref().unwrap();
        assert_eq!(id_a, id_a_relaunch);
        assert_ne!(id_a, id_b);
        fs::remove_dir_all(folder_a).unwrap();
        fs::remove_dir_all(folder_b).unwrap();
    }

    #[test]
    fn secret_file_recovers_from_empty_or_short_file_and_handles_concurrent_creation() {
        let mut input: serde_json::Value = serde_json::from_str(READABLE).unwrap();
        input["players"][0]["epic_account_id"] = "epic-recover".into();
        let payload = json(1, &input.to_string());

        let folder = test_folder("secret recover");
        let settings = folder.join("settings.json");
        let secret_path = folder.join("player-key.secret");

        // Concurrent initial loads converge on one persisted secret.
        let mut keys = Vec::new();
        thread::scope(|scope| {
            let handles: Vec<_> = (0..4)
                .map(|_| {
                    let payload = payload.clone();
                    let settings = settings.clone();
                    scope.spawn(move || {
                        Library::default()
                            .list(&settings, |_| Ok(payload))
                            .unwrap()
                            .replays[0]
                            .players[0]
                            .id
                            .clone()
                            .unwrap()
                    })
                })
                .collect();
            for handle in handles {
                keys.push(handle.join().unwrap());
            }
        });
        assert!(keys.iter().all(|key| key == &keys[0]));
        assert_eq!(fs::read(&secret_path).unwrap().len(), 32);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&secret_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Empty or truncated files left by an interrupted write are repaired atomically.
        for damaged in [&b""[..], &b"short"[..]] {
            fs::write(&secret_path, damaged).unwrap();
            let first = Library::default()
                .list(&settings, |_| Ok(payload.clone()))
                .unwrap();
            let second = Library::default()
                .list(&settings, |_| Ok(payload.clone()))
                .unwrap();
            assert_eq!(fs::read(&secret_path).unwrap().len(), 32);
            assert_eq!(
                first.replays[0].players[0].id,
                second.replays[0].players[0].id
            );
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn unwritable_secret_path_falls_back_to_session_secret_without_overwriting() {
        let mut input: serde_json::Value = serde_json::from_str(READABLE).unwrap();
        input["players"][0]["epic_account_id"] = "epic-fallback".into();
        let payload = json(1, &input.to_string());

        let folder = test_folder("secret unwritable");
        // A directory in place of `player-key.secret` causes an I/O error rather than NotFound;
        // it must not be replaced, and keys must stay stable within the session.
        let secret_dir = folder.join("player-key.secret");
        fs::create_dir(&secret_dir).unwrap();
        let settings = folder.join("settings.json");
        let library = Library::default();
        let first = library
            .list(&settings, |_| Ok(payload.clone()))
            .unwrap()
            .replays[0]
            .players[0]
            .id
            .clone();
        let second = library.list(&settings, |_| Ok(payload)).unwrap().replays[0].players[0]
            .id
            .clone();
        assert!(first.as_deref().unwrap().starts_with("a:"));
        assert_eq!(first, second);
        assert!(secret_dir.is_dir());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn same_online_id_on_different_platforms_stays_distinct() {
        let mut replay: serde_json::Value = serde_json::from_str(READABLE).unwrap();
        replay["players"] = serde_json::json!([
            {"name":"Alex","team":0,"score":null,"goals":null,"assists":null,"saves":null,"shots":null,"is_bot":false,"platform":"OnlinePlatform_Steam","online_id":"12345","epic_account_id":null},
            {"name":"Alex","team":1,"score":null,"goals":null,"assists":null,"saves":null,"shots":null,"is_bot":false,"platform":"OnlinePlatform_PS4","online_id":"12345","epic_account_id":null}
        ]);
        let parsed = parse(&json(1, &replay.to_string()), &TEST_SECRET).unwrap();
        assert_ne!(
            parsed.replays[0].players[0].id,
            parsed.replays[0].players[1].id
        );
    }

    #[test]
    fn malformed_account_fields_never_appear_in_parse_error() {
        for (field, bad_value) in [
            ("online_id", serde_json::json!(76561198000000123_u64)),
            ("epic_account_id", serde_json::json!(9876543210123_u64)),
            ("platform", serde_json::json!(112233445566_u64)),
        ] {
            let mut replay: serde_json::Value = serde_json::from_str(READABLE).unwrap();
            replay["players"][0][field] = bad_value.clone();
            let error = parse(&json(1, &replay.to_string()), &TEST_SECRET).unwrap_err();
            assert!(error.message.contains("not valid"), "{}", error.message);
            assert!(
                !error.message.contains(&bad_value.to_string()),
                "{bad_value} leaked in {}",
                error.message
            );
        }
    }

    #[test]
    fn player_identity_requires_account_or_online_id_and_leaves_idless_unknown() {
        let mut first: serde_json::Value = serde_json::from_str(READABLE).unwrap();
        first["players"] = serde_json::json!([
            {"name":"Alex","team":0,"score":null,"goals":null,"assists":null,"saves":null,"shots":null,"is_bot":false,"platform":"OnlinePlatform_Steam","online_id":"100","epic_account_id":"epic-1"},
            {"name":"AlexRenamed","team":0,"score":null,"goals":null,"assists":null,"saves":null,"shots":null,"is_bot":false,"platform":"OnlinePlatform_PS4","online_id":"999","epic_account_id":"epic-1"},
            {"name":"Alex","team":1,"score":null,"goals":null,"assists":null,"saves":null,"shots":null,"is_bot":false,"platform":"OnlinePlatform_Steam","online_id":"200","epic_account_id":" "},
            {"name":"Alex","team":1,"score":null,"goals":null,"assists":null,"saves":null,"shots":null,"is_bot":false,"platform":"OnlinePlatform_Steam","online_id":"0","epic_account_id":null},
            {"name":"Alex","team":0,"score":null,"goals":null,"assists":null,"saves":null,"shots":null,"is_bot":true,"platform":"OnlinePlatform_Steam","online_id":"300","epic_account_id":"epic-bot"},
            {"name":" ","team":0,"score":null,"goals":null,"assists":null,"saves":null,"shots":null,"is_bot":false,"platform":null,"online_id":null,"epic_account_id":null}
        ]);
        // A second match with another ID-less player also named "Alex" must not get a shared key.
        let mut second: serde_json::Value = serde_json::from_str(READABLE).unwrap();
        second["position"] = 2.into();
        second["path"] = "/d/b.replay".into();
        second["file"] = "b.replay".into();
        second["players"] = serde_json::json!([
            {"name":"Alex","team":0,"score":null,"goals":null,"assists":null,"saves":null,"shots":null,"is_bot":false,"platform":null,"online_id":null,"epic_account_id":null}
        ]);
        let combined = format!("{first}, {second}");
        let parsed = parse(&json(1, &combined), &TEST_SECRET).unwrap();
        let ids: Vec<_> = parsed.replays[0]
            .players
            .iter()
            .map(|p| p.id.as_deref())
            .collect();
        // Same Epic ID matches across display name and platform changes.
        assert_eq!(ids[0], ids[1]);
        assert!(ids[0].unwrap().starts_with("a:"));
        // Distinct Steam account with the same display name stays distinct.
        assert_ne!(ids[0], ids[2]);
        assert!(ids[2].unwrap().starts_with("a:"));
        // ID-less players (including zero online_id), bots and unnamed players get no global key.
        assert_eq!(ids[3], None);
        assert_eq!(ids[4], None);
        assert_eq!(ids[5], None);
        assert_eq!(parsed.replays[1].players[0].id, None);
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
        let result = parse(&json(1, &replay.to_string()), &TEST_SECRET).unwrap();
        replay["recording"] = serde_json::Value::Null;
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
    fn paths_with_replaced_characters_are_not_opened_or_moved() {
        let library = Library::default();
        for path in ["/d/game\u{fffd}.replay", "/d\u{fffd}/a.replay"] {
            let replay = READABLE.replace("/d/a.replay", path);
            let list = || Ok(json(1, &replay));
            let scan = library.list(Path::new("no-settings"), |_| list()).unwrap();
            let error = library.find(path).unwrap_err();
            assert!(error.contains("unreadable characters"), "{error}");
            let error = library
                .relocate(scan.generation, path, Path::new("new.replay"))
                .unwrap_err();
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
        // What was saved for the old list is outdated too.
        assert!(!library.is_current(library.recordings().0));
        let after_restart = Library::default().list(&settings, |args| {
            assert_eq!(args, ["replays", "list", "--format", "json"]);
            Ok(json(1, ""))
        });
        assert!(after_restart.unwrap().replays.is_empty());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn reset_removes_an_invalid_override_but_never_replaces_damaged_json() {
        let folder = test_folder("reset damaged settings");
        let settings = folder.join("settings.json");
        fs::write(&settings, r#"{"replay_folder":"relative","theme":"dark"}"#).unwrap();
        assert!(remembered(&settings).is_err());
        remember(&settings, None).unwrap();
        assert_eq!(remembered(&settings).unwrap(), None);
        assert_eq!(read_settings(&settings).unwrap()["theme"], "dark");

        let broken = r#"{"theme":"dark""#;
        fs::write(&settings, broken).unwrap();
        let error = remember(&settings, None).unwrap_err();
        assert!(
            error.starts_with("The automatic location could not be restored:"),
            "{error}"
        );
        assert_eq!(fs::read_to_string(&settings).unwrap(), broken);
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
