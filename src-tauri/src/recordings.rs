//! Finds the recording that a listed replay belongs to, so that stars and notes stay with
//! it when the file is renamed, moved or copied. Only reads replays.
//!
//! `src/recordings.ts` documents the command for the window. It can take long, for
//! example on a network drive, but the list never waits for it.

#[cfg(unix)]
use std::fs::Metadata;
use std::{
    collections::HashMap,
    fmt,
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, PoisonError},
    time::{Duration, SystemTime},
};

use serde::{Serialize, Serializer};
use tauri::{Manager, Runtime, WebviewWindow, async_runtime::spawn_blocking};

use crate::{
    library::Library,
    sha256,
    store::{self, Annotations, Edit, Recording, Store},
};

/// The ID that the game writes into a replay.
const REPLAY_ID: &str = "replay-id";
/// The SHA-256 of the whole file. Another way to make it needs another name.
const FINGERPRINT: &str = "sha256-v1";

/// A readable replay as it was when it was listed.
#[derive(Debug)]
pub struct Listed {
    id: Option<String>,
    /// Missing if the path can lead to another file.
    file: Option<ListedFile>,
}

#[derive(Debug)]
struct ListedFile {
    path: PathBuf,
    /// Missing if the file changed while it was listed.
    stamp: Option<Stamp>,
    /// Kept, so that later edits reach the same recording even if the file is gone.
    fingerprint: OnceLock<String>,
}

/// Changes when the file does. This is only to notice changes between two steps, never
/// to recognize a recording: some drives don't keep `changed`, and then a different file
/// can have the same stamp.
#[derive(Clone, Debug, PartialEq)]
struct Stamp {
    file: Version,
    /// If the path is a link, it can lead to another file without a change to any file.
    link: Version,
}

#[derive(Clone, Debug, PartialEq)]
struct Version {
    size: u64,
    modified: SystemTime,
    /// When anything about the file changed. Unlike `modified`, programs can't set it.
    changed: SystemTime,
}

impl Listed {
    /// `modified` is the time in `rocket`'s list, and `started` is when it started. Returns
    /// nothing if there is no safe way to recognize the recording.
    pub fn new(
        id: Option<&str>,
        path: &str,
        modified: Option<&str>,
        started: SystemTime,
    ) -> Option<Self> {
        let id = id.filter(|id| usable(id)).map(Into::into);
        // `rocket` writes this character for what is not Unicode in a path.
        let file = (!path.contains(char::REPLACEMENT_CHARACTER)).then(|| {
            let stamp = Stamp::new(path.as_ref()).ok().flatten();
            ListedFile {
                path: path.into(),
                // `rocket`'s time has only whole seconds, so it can't be enough.
                stamp: stamp.filter(|stamp| {
                    stamp.is_before(started)
                        && modified.and_then(seconds) == whole_seconds(stamp.file.modified)
                }),
                fingerprint: OnceLock::new(),
            }
        });
        (id.is_some() || file.is_some()).then_some(Self { id, file })
    }

    /// What makes this recording different from others, for its key. `list` is the number of
    /// the list. Without an ID, it is not known if the file is still the same in the next
    /// list, so it gets another key there, and edits with this key can't reach that file.
    pub fn parts(&self, list: u64) -> Vec<Vec<u8>> {
        match (&self.id, &self.file) {
            (Some(id), _) => vec![b"recording".into(), id.as_bytes().into()],
            (None, Some(file)) => vec![
                b"file".into(),
                list.to_be_bytes().into(),
                file.path.as_os_str().as_encoded_bytes().into(),
            ],
            (None, None) => Vec::new(),
        }
    }
}

/// An ID that several recordings could share would mix up their notes.
fn usable(id: &str) -> bool {
    id.chars()
        .any(|c| !matches!(c, '0' | '-') && !c.is_whitespace() && !c.is_control())
}

impl Stamp {
    /// Returns nothing for what is not a file.
    fn new(path: &Path) -> io::Result<Option<Self>> {
        // Before opening it, because opening a pipe could wait forever.
        if !fs::metadata(path)?.is_file() {
            return Ok(None);
        }
        let (file, link) = Version::of(path)?;
        Ok(Some(Self { file, link }))
    }

    fn is_before(&self, time: SystemTime) -> bool {
        let Self { file, link } = self;
        [file.modified, file.changed, link.modified, link.changed]
            .iter()
            .all(|changed| *changed <= time)
    }
}

impl Version {
    /// The file that the path leads to, and the path itself.
    #[cfg(unix)]
    fn of(path: &Path) -> io::Result<(Self, Self)> {
        let link = Self::new(&fs::symlink_metadata(path)?)?;
        Ok((Self::new(&fs::metadata(path)?)?, link))
    }

    #[cfg(unix)]
    fn of_open(file: &File) -> io::Result<Self> {
        Self::new(&file.metadata()?)
    }

    #[cfg(unix)]
    fn new(found: &Metadata) -> io::Result<Self> {
        use std::os::unix::fs::MetadataExt;
        let seconds = Duration::from_secs(found.ctime().unsigned_abs());
        let changed = if found.ctime() < 0 {
            SystemTime::UNIX_EPOCH - seconds
        } else {
            SystemTime::UNIX_EPOCH + seconds
        };
        Ok(Self {
            size: found.len(),
            modified: found.modified()?,
            changed: changed + Duration::from_nanos(found.ctime_nsec().unsigned_abs()),
        })
    }

    /// The file that the path leads to, and the path itself.
    #[cfg(windows)]
    fn of(path: &Path) -> io::Result<(Self, Self)> {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_READ_ATTRIBUTES: u32 = 0x80;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        // This doesn't read the content, which could be only in the cloud.
        let open = |flags| {
            let mut options = File::options();
            options.access_mode(FILE_READ_ATTRIBUTES);
            options.custom_flags(flags).open(path)
        };
        let link = Self::of_open(&open(FILE_FLAG_OPEN_REPARSE_POINT)?)?;
        Ok((Self::of_open(&open(0)?)?, link))
    }

    #[cfg(windows)]
    fn of_open(file: &File) -> io::Result<Self> {
        use std::{ffi::c_void, os::windows::io::AsRawHandle};
        /// `FILE_BASIC_INFO`. The times count 100 ns since 1601.
        #[repr(C)]
        #[derive(Default)]
        struct BasicInfo {
            creation_time: i64,
            last_access_time: i64,
            last_write_time: i64,
            change_time: i64,
            attributes: u32,
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetFileInformationByHandleEx(
                file: *mut c_void,
                class: i32,
                info: *mut c_void,
                size: u32,
            ) -> i32;
        }
        const FILE_BASIC_INFO: i32 = 0;
        // From 1601 to 1970, in seconds.
        const EPOCH: u64 = 11_644_473_600;
        let mut info = BasicInfo::default();
        // SAFETY: the handle is open, and `info` has the layout and size of this class.
        let done = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FILE_BASIC_INFO,
                (&raw mut info).cast(),
                size_of::<BasicInfo>() as u32,
            )
        };
        if done == 0 {
            return Err(io::Error::last_os_error());
        }
        let time = |ticks: i64| {
            let ticks = ticks.unsigned_abs();
            let time = Duration::new(ticks / 10_000_000, (ticks % 10_000_000) as u32 * 100);
            SystemTime::UNIX_EPOCH - Duration::from_secs(EPOCH) + time
        };
        Ok(Self {
            size: file.metadata()?.len(),
            modified: time(info.last_write_time),
            changed: time(info.change_time),
        })
    }
}

/// Whole seconds since 1970, rounded down.
fn whole_seconds(time: SystemTime) -> Option<i64> {
    match time.duration_since(SystemTime::UNIX_EPOCH) {
        Ok(after) => i64::try_from(after.as_secs()).ok(),
        Err(before) => {
            let before = before.duration();
            let part = i64::from(before.subsec_nanos() > 0);
            i64::try_from(before.as_secs()).ok().map(|s| -s - part)
        }
    }
}

/// Reads a time such as `2026-12-20T21:14:00Z`, the only form in `rocket`'s list.
fn seconds(time: &str) -> Option<i64> {
    let (date, clock) = time.strip_suffix('Z')?.split_once('T')?;
    let numbers = |text: &str, separator| -> Option<[i64; 3]> {
        let parts: Result<Vec<i64>, _> = text.split(separator).map(str::parse).collect();
        parts.ok()?.try_into().ok()
    };
    let [year, month, day] = numbers(date, '-')?;
    let [hour, minute, second] = numbers(clock, ':')?;
    if !(0..=9999).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    // Years that start in March have the leap day at the end.
    let year = if month <= 2 { year - 1 } else { year };
    let days = 365 * year + year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400);
    let days = days + (153 * ((month + 9) % 12) + 2) / 5 + day - 1 - 719_468;
    Some(((days * 24 + hour) * 60 + minute) * 60 + second)
}

impl ListedFile {
    fn fingerprint(&self) -> Result<&str, Error> {
        if let Some(known) = self.fingerprint.get() {
            return Ok(known);
        }
        let expected = self.stamp.as_ref().ok_or(Error::Changed)?;
        let same = |same: bool| if same { Ok(()) } else { Err(Error::Changed) };
        let path = || Stamp::new(&self.path).map_err(Error::File);
        same(path()?.as_ref() == Some(expected))?;
        let mut file = File::open(&self.path).map_err(Error::File)?;
        same(Version::of_open(&file).map_err(Error::File)? == expected.file)?;
        let hash = sha256::of(&mut file).map_err(Error::File)?;
        same(Version::of_open(&file).map_err(Error::File)? == expected.file)?;
        same(path()?.as_ref() == Some(expected))?;
        Ok(self.fingerprint.get_or_init(|| sha256::hex(&hash)))
    }
}

#[derive(Debug)]
pub enum Error {
    /// A later list was started, and only that one counts.
    Outdated,
    /// The key is not from a list since the app started.
    Unknown,
    Changed,
    File(io::Error),
    Store(store::Error),
    Failed(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Outdated => write!(f, "A newer list was started"),
            Self::Unknown => write!(f, "This replay is not in the list"),
            Self::Changed => write!(
                f,
                "The file of this replay changed after it was listed. Refresh the list"
            ),
            Self::File(error) => write!(f, "The file of this replay can't be read: {error}"),
            Self::Store(error) => error.fmt(f),
            Self::Failed(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for Error {}

impl From<store::Error> for Error {
    fn from(error: store::Error) -> Self {
        Self::Store(error)
    }
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        struct Shown {
            kind: &'static str,
            message: String,
        }
        let kind = match self {
            Self::Outdated => "outdated",
            _ => "other",
        };
        let message = self.to_string();
        Shown { kind, message }.serialize(serializer)
    }
}

/// The database, opened when it is first needed. After an error, the next use tries again.
#[derive(Default)]
pub struct Database(Mutex<Option<Arc<Store>>>);

impl Database {
    fn open(&self, path: &Path) -> Result<Arc<Store>, Error> {
        let mut store = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(store) = &*store {
            return Ok(store.clone());
        }
        Ok(store.insert(Arc::new(Store::open(path)?)).clone())
    }

    /// Returns nothing if nobody has edited anything yet. Doesn't create the database.
    fn open_existing(&self, path: &Path) -> Result<Option<Arc<Store>>, Error> {
        // Any other problem is an error of opening it, not a missing database.
        match fs::symlink_metadata(path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            _ => self.open(path).map(Some),
        }
    }
}

fn database_file<R: Runtime>(window: &WebviewWindow<R>) -> Result<PathBuf, Error> {
    let folder = window.path().app_local_data_dir();
    folder
        .map(|folder| folder.join("library.sqlite3"))
        .map_err(|error| Error::Failed(error.to_string()))
}

/// What the user added to the replays in the current list, by the key of the recording.
type Edits = HashMap<String, Found>;

#[derive(Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Found {
    Saved(Annotations),
    /// It is not known if there is something.
    Failed {
        error: String,
    },
}

/// Reads what the user added to the replays in the current list.
#[tauri::command]
pub async fn list_edits<R: Runtime>(window: WebviewWindow<R>) -> Result<Edits, Error> {
    spawn_blocking(move || {
        let path = database_file(&window)?;
        edits(
            &window.state::<Library>(),
            &window.state::<Database>(),
            &path,
        )
    })
    .await
    .map_err(|error| Error::Failed(error.to_string()))?
}

fn edits(library: &Library, database: &Database, path: &Path) -> Result<Edits, Error> {
    let mut edits = Edits::new();
    let (number, listed) = library.recordings();
    let store = database.open_existing(path)?;
    for (key, replay) in listed {
        // Reading many files can take long, and the user can choose another folder.
        if !library.is_current(number) {
            return Err(Error::Outdated);
        }
        let Some(store) = &store else { break };
        // The next copy of this recording may still have its file.
        if matches!(edits.get(&key), Some(Found::Saved(_))) {
            continue;
        }
        let found = find(store, &replay)
            .and_then(|found| Ok(found.map(|it| store.annotations(it)).transpose()?));
        match found {
            Ok(None) => {}
            Ok(Some(saved)) => {
                edits.insert(key, Found::Saved(saved));
            }
            Err(error) => {
                let error = error.to_string();
                edits.insert(key, Found::Failed { error });
            }
        }
    }
    if !library.is_current(number) {
        return Err(Error::Outdated);
    }
    Ok(edits)
}

/// Finds a recording that is already in the database.
fn find(store: &Store, replay: &Listed) -> Result<Option<Recording>, Error> {
    if let Some(id) = &replay.id
        && let Some(found) = store.find(REPLAY_ID, id)?
    {
        return Ok(Some(found));
    }
    let Some(fingerprint) = known_fingerprint(store, replay)? else {
        return Ok(None);
    };
    let found = store.find(FINGERPRINT, fingerprint)?;
    if let (Some(found), Some(id)) = (found, &replay.id) {
        return Ok(Some(store.link(found, REPLAY_ID, id)?));
    }
    Ok(found)
}

/// Hashes the file only if a recording could be found with that.
fn known_fingerprint<'a>(store: &Store, replay: &'a Listed) -> Result<Option<&'a str>, Error> {
    let Some(file) = &replay.file else {
        return Ok(None);
    };
    // A recording that already has an ID is not the one of a replay with another ID.
    let without = replay.id.as_ref().map(|_| REPLAY_ID);
    if !store.has_kind(FINGERPRINT, without)? {
        return Ok(None);
    }
    file.fingerprint().map(Some)
}

/// Saves an edit of the recording with this key, and returns its new revision.
///
/// The replay can be from any list since the app started, also if there is a newer one
/// now. The first edit adds the recording.
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "issue #37 lets the window edit")
)]
pub fn edit(
    library: &Library,
    database: &Database,
    path: &Path,
    key: &str,
    edit: Edit,
) -> Result<i64, Error> {
    let replay = library.recording(key).ok_or(Error::Unknown)?;
    // Before the database is opened, because that creates it.
    let fingerprint = match (&replay.id, &replay.file) {
        (None, Some(file)) => Some(file.fingerprint()?),
        _ => None,
    };
    let store = database.open(path)?;
    let Some(id) = &replay.id else {
        let fingerprint = fingerprint.ok_or(Error::Unknown)?;
        return Ok(store.edit((FINGERPRINT, fingerprint), None, edit)?);
    };
    let mut other = None;
    if store.find(REPLAY_ID, id)?.is_none() {
        other = match known_fingerprint(&store, &replay) {
            Ok(known) => known.map(|known| (FINGERPRINT, known)),
            // The ID is enough, and nothing can be found without the file.
            Err(Error::File(error)) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
    }
    Ok(store.edit((REPLAY_ID, id), other, edit)?)
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;

    use serde_json::{Value, json};

    use super::*;
    use crate::{rocket, test_folder};

    /// A folder with replays, and a database in another one.
    struct Test {
        folder: PathBuf,
        replays: PathBuf,
        path: PathBuf,
        library: Library,
        database: Database,
    }

    impl Test {
        fn new(name: &str) -> Self {
            let folder = test_folder(name);
            let replays = folder.join("replays");
            fs::create_dir(&replays).unwrap();
            let path = folder.join("data").join("library.sqlite3");
            let (library, database) = Default::default();
            Self {
                folder,
                replays,
                path,
                library,
                database,
            }
        }

        fn write(&self, file: &str, content: &str) {
            fs::write(self.replays.join(file), content).unwrap();
        }

        /// Like `rocket`, for files with an ID (`id:text`), without one, or `broken`.
        fn rocket(&self) -> Vec<u8> {
            let mut files: Vec<_> = fs::read_dir(&self.replays)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .collect();
            files.sort();
            let replays: Vec<Value> = files
                .iter()
                .enumerate()
                .map(|(n, path)| {
                    let content = fs::read_to_string(path).unwrap();
                    let ok = content != "broken";
                    json!({
                        "position": n + 1, "path": path, "file": path.file_name().unwrap().to_str(),
                        "modified": listed_time(path), "status": if ok { "ok" } else { "unreadable" },
                        "error": if ok { None } else { Some("broken") },
                        "replay_id": content.split_once(':').map(|(id, _)| id),
                        "blue_score_derived": false, "orange_score_derived": false,
                        "winner_derived": false, "saved_by_team_derived": false, "players": [],
                    })
                })
                .collect();
            let list =
                json!({ "schema_version": 1, "directory": self.replays, "replays": replays });
            list.to_string().into_bytes()
        }

        /// Lists the replays, and returns their keys by file name.
        fn list(&self) -> HashMap<String, Option<String>> {
            self.list_with(|_| Ok(self.rocket()))
        }

        fn list_with(
            &self,
            rocket: impl FnOnce(&[&OsStr]) -> Result<Vec<u8>, rocket::Error>,
        ) -> HashMap<String, Option<String>> {
            let settings = self.folder.join("settings.json");
            let list = self.library.list(&settings, rocket).unwrap();
            let list = serde_json::to_value(list).unwrap();
            let replays = list["replays"].as_array().unwrap().iter();
            replays
                .map(|replay| {
                    let key = replay["recording"].as_str().map(Into::into);
                    (replay["file"].as_str().unwrap().into(), key)
                })
                .collect()
        }

        fn edits(&self) -> Result<Edits, Error> {
            edits(&self.library, &self.database, &self.path)
        }

        fn edit(&self, key: &str, change: Edit) -> Result<i64, Error> {
            edit(&self.library, &self.database, &self.path, key, change)
        }

        /// Lists the replays again, and returns the notes by file name.
        fn notes(&self) -> Vec<(String, String)> {
            let keys = self.list();
            let edits = self.edits().unwrap();
            let mut notes: Vec<_> = keys
                .into_iter()
                .filter_map(|(file, key)| match edits.get(&key?)? {
                    Found::Saved(saved) => Some((file, saved.note.clone())),
                    Found::Failed { error } => panic!("{file}: {error}"),
                })
                .collect();
            notes.sort();
            notes
        }

        fn note(&self, file: &str, note: &str) {
            let key = self.list()[file].clone().unwrap();
            self.edit(&key, Edit::Note(note)).unwrap();
        }

        fn count(&self) -> i64 {
            let db = rusqlite::Connection::open(&self.path).unwrap();
            let count = "SELECT count(*) FROM recordings";
            db.query_row(count, [], |row| row.get(0)).unwrap()
        }

        fn end(self) {
            let Self {
                folder, database, ..
            } = self;
            drop(database);
            fs::remove_dir_all(folder).unwrap();
        }
    }

    /// The time as `rocket` writes it. SQLite checks the app's own calculation.
    fn listed_time(path: &Path) -> String {
        let modified = fs::metadata(path).unwrap().modified().unwrap();
        let seconds = modified
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        written(seconds as i64)
    }

    fn written(seconds: i64) -> String {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        let sql = "SELECT strftime('%Y-%m-%dT%H:%M:%SZ', ?1, 'unixepoch')";
        db.query_row(sql, [seconds], |row| row.get(0)).unwrap()
    }

    fn pairs(expected: &[(&str, &str)]) -> Vec<(String, String)> {
        let own = |(file, note): &(&str, &str)| (file.to_string(), note.to_string());
        expected.iter().map(own).collect()
    }

    #[test]
    fn only_edits_add_recordings() {
        let test = Test::new("recordings first edit");
        test.write("a.replay", "A1:a");
        test.write("b.replay", "no id");
        assert!(test.notes().is_empty());
        assert!(!test.path.exists());

        test.note("a.replay", "first");
        test.note("a.replay", "second");
        assert_eq!(test.count(), 1);
        assert_eq!(test.notes(), pairs(&[("a.replay", "second")]));
        assert_eq!(test.count(), 1);
        test.note("b.replay", "other");
        assert_eq!(test.count(), 2);
        test.end();
    }

    #[test]
    fn edits_follow_the_recording_and_not_the_path() {
        for (name, content, other) in [
            ("recordings with id", "A1:a", "B2:a"),
            ("recordings without id", "one", "two"),
        ] {
            let test = Test::new(name);
            let file = |name: &str| test.replays.join(name);
            test.write("a.replay", content);
            test.note("a.replay", "mine");

            fs::rename(file("a.replay"), file("renamed.replay")).unwrap();
            assert_eq!(test.notes(), pairs(&[("renamed.replay", "mine")]));
            fs::copy(file("renamed.replay"), file("z copy.replay")).unwrap();
            let both = pairs(&[("renamed.replay", "mine"), ("z copy.replay", "mine")]);
            assert_eq!(test.notes(), both);
            test.note("z copy.replay", "shared");
            let both = pairs(&[("renamed.replay", "shared"), ("z copy.replay", "shared")]);
            assert_eq!(test.notes(), both);

            // The drive is gone, and comes back.
            let away = test.folder.join("away");
            fs::rename(&test.replays, &away).unwrap();
            fs::create_dir(&test.replays).unwrap();
            assert!(test.notes().is_empty());
            fs::remove_dir(&test.replays).unwrap();
            fs::rename(&away, &test.replays).unwrap();
            assert_eq!(test.notes(), both);

            // Another recording takes the place, with the same size and time.
            fs::remove_file(file("z copy.replay")).unwrap();
            let modified = fs::metadata(file("renamed.replay"))
                .unwrap()
                .modified()
                .unwrap();
            test.write("renamed.replay", other);
            let changed = File::options()
                .write(true)
                .open(file("renamed.replay"))
                .unwrap();
            changed.set_modified(modified).unwrap();
            drop(changed);
            assert!(test.notes().is_empty());
            test.write("renamed.replay", "broken");
            assert_eq!(test.list()["renamed.replay"], None);
            test.write("renamed.replay", content);
            assert_eq!(test.notes(), pairs(&[("renamed.replay", "shared")]));
            assert_eq!(test.count(), 1);
            test.end();
        }
    }

    #[test]
    fn an_id_that_is_read_later_keeps_the_edits() {
        for edit_first in [false, true] {
            let test = Test::new("recordings linked");
            test.write("a.replay", "A1:a");
            let without_id = || {
                let list = String::from_utf8(test.rocket()).unwrap();
                Ok(list.replace("\"A1\"", "null").into_bytes())
            };
            let key = test.list_with(|_| without_id())["a.replay"]
                .clone()
                .unwrap();
            test.edit(&key, Edit::Note("mine")).unwrap();

            if edit_first {
                let key = test.list()["a.replay"].clone().unwrap();
                test.edit(&key, Edit::Favorite(true)).unwrap();
            }
            assert_eq!(test.notes(), pairs(&[("a.replay", "mine")]));
            // From now on, the ID is enough.
            test.write("a.replay", "A1:changed");
            assert_eq!(test.notes(), pairs(&[("a.replay", "mine")]));
            assert_eq!(test.count(), 1);
            test.end();
        }
    }

    #[test]
    fn two_edited_recordings_are_never_merged() {
        let test = Test::new("recordings both");
        test.write("a.replay", "A1:a");
        test.note("a.replay", "with id");
        let list = String::from_utf8(test.rocket()).unwrap();
        let list = list.replace("\"A1\"", "null").into_bytes();
        let key = test.list_with(|_| Ok(list))["a.replay"].clone().unwrap();
        test.edit(&key, Edit::Note("without id")).unwrap();
        assert_eq!(test.notes(), pairs(&[("a.replay", "with id")]));
        assert_eq!(test.count(), 2);
        test.end();
    }

    #[test]
    fn changed_files_are_not_mixed_up() {
        let test = Test::new("recordings changed");
        test.write("a.replay", "one");
        test.note("a.replay", "mine");
        test.write("b.replay", "two");

        // While `rocket` reads them, also within the same second.
        let key = test.list_with(|_| {
            let list = test.rocket();
            test.write("b.replay", "one");
            Ok(list)
        })["b.replay"]
            .clone()
            .unwrap();
        let error = test.edit(&key, Edit::Note("wrong")).unwrap_err();
        assert!(matches!(error, Error::Changed), "{error}");
        assert!(matches!(&test.edits().unwrap()[&key], Found::Failed { .. }));

        // After the list.
        let key = test.list()["b.replay"].clone().unwrap();
        test.write("b.replay", "two, but longer");
        let error = test.edit(&key, Edit::Note("wrong")).unwrap_err();
        assert!(matches!(error, Error::Changed), "{error}");
        assert_eq!(test.notes(), pairs(&[("a.replay", "mine")]));
        test.end();
    }

    /// Writes other content of the same size, and keeps the time.
    fn replace(path: &Path, content: &str) {
        let modified = fs::metadata(path).unwrap().modified().unwrap();
        let new = path.with_extension("new");
        fs::write(&new, content).unwrap();
        File::options()
            .write(true)
            .open(&new)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        fs::rename(new, path).unwrap();
        let found = fs::metadata(path).unwrap();
        assert_eq!(
            (found.len(), found.modified().unwrap()),
            (content.len() as u64, modified)
        );
    }

    #[test]
    fn replaced_files_with_the_same_size_and_time_are_noticed() {
        let test = Test::new("recordings replaced");
        test.write("a.replay", "one");
        test.note("a.replay", "mine");
        test.write("b.replay", "two");
        let key = test.list()["b.replay"].clone().unwrap();
        replace(&test.replays.join("b.replay"), "one");
        assert!(matches!(&test.edits().unwrap()[&key], Found::Failed { .. }));
        let error = test.edit(&key, Edit::Note("wrong")).unwrap_err();
        assert!(matches!(error, Error::Changed), "{error}");

        // While `rocket` reads it.
        let key = test.list_with(|_| {
            let list = test.rocket();
            replace(&test.replays.join("b.replay"), "two");
            Ok(list)
        })["b.replay"]
            .clone()
            .unwrap();
        let error = test.edit(&key, Edit::Note("wrong")).unwrap_err();
        assert!(matches!(error, Error::Changed), "{error}");
        test.end();
    }

    #[cfg(unix)]
    #[test]
    fn links_to_another_file_are_noticed() {
        use std::os::unix::fs::symlink;
        let test = Test::new("recordings links");
        let (first, second) = (test.folder.join("first"), test.folder.join("second"));
        fs::write(&first, "one").unwrap();
        fs::write(&second, "two").unwrap();
        let modified = fs::metadata(&first).unwrap().modified().unwrap();
        let other = File::options().write(true).open(&second).unwrap();
        other.set_modified(modified).unwrap();
        let link = test.replays.join("a.replay");
        symlink(&first, &link).unwrap();
        test.note("a.replay", "mine");
        assert_eq!(test.notes(), pairs(&[("a.replay", "mine")]));

        let key = test.list_with(|_| {
            let list = test.rocket();
            fs::remove_file(&link).unwrap();
            symlink(&second, &link).unwrap();
            Ok(list)
        })["a.replay"]
            .clone()
            .unwrap();
        let error = test.edit(&key, Edit::Note("wrong")).unwrap_err();
        assert!(matches!(error, Error::Changed), "{error}");
        assert!(test.notes().is_empty());
        test.end();
    }

    #[test]
    fn an_edit_from_before_a_refresh_reaches_its_recording() {
        let test = Test::new("recordings refresh");
        test.write("a.replay", "A1:a");
        test.write("b.replay", "one");
        test.note("b.replay", "before");
        let keys = test.list();
        test.edits().unwrap();
        // With and without the files.
        test.list();
        fs::remove_file(test.replays.join("a.replay")).unwrap();
        fs::remove_file(test.replays.join("b.replay")).unwrap();
        assert!(test.list().is_empty());
        for (key, revision) in [(&keys["a.replay"], 1), (&keys["b.replay"], 2)] {
            let saved = test.edit(key.as_ref().unwrap(), Edit::Note("after"));
            assert_eq!(saved.unwrap(), revision);
        }
        test.write("a.replay", "A1:a");
        test.write("b.replay", "one");
        let expected = pairs(&[("a.replay", "after"), ("b.replay", "after")]);
        assert_eq!(test.notes(), expected);
        let error = test.edit("r:unknown", Edit::Note("x")).unwrap_err();
        assert!(matches!(error, Error::Unknown));
        test.end();
    }

    #[test]
    fn only_safe_identities_are_used() {
        let now = SystemTime::now();
        let new = |id, path| Listed::new(id, path, None, now);
        assert!(new(None, "/gone/\u{FFFD}.replay").is_none());
        assert!(new(Some("0000-0000"), "/gone/\u{FFFD}.replay").is_none());
        let listed = new(Some("A1"), "/gone/\u{FFFD}.replay").unwrap();
        assert!(listed.file.is_none());
        for id in [
            "",
            " ",
            "0",
            "00000000000000000000000000000000",
            "0000-0000",
        ] {
            assert_eq!(new(Some(id), "/gone/a.replay").unwrap().id, None, "{id:?}");
        }
        assert!(
            new(Some("00000000000000000000000000000001"), "/a")
                .unwrap()
                .id
                .is_some()
        );
    }

    #[test]
    fn edits_of_an_older_list_are_discarded() {
        let test = Test::new("recordings outdated");
        test.write("a.replay", "one");
        test.note("a.replay", "mine");
        test.list_with(|_| {
            // The new list has started, so the one before doesn't count anymore.
            assert!(matches!(test.edits(), Err(Error::Outdated)));
            Ok(test.rocket())
        });
        assert_eq!(test.edits().unwrap().len(), 1);
        test.end();
    }

    #[test]
    fn list_does_not_need_the_database() {
        let test = Test::new("recordings database");
        test.write("a.replay", "A1:a");
        fs::create_dir_all(test.path.parent().unwrap()).unwrap();
        fs::write(&test.path, "not a database ".repeat(500)).unwrap();
        let key = test.list()["a.replay"].clone().unwrap();
        assert!(matches!(test.edits(), Err(Error::Store(_))));
        assert!(test.edit(&key, Edit::Favorite(true)).is_err());

        // As soon as it can be opened, it is used.
        fs::remove_file(&test.path).unwrap();
        test.edit(&key, Edit::Favorite(true)).unwrap();

        // Another program has it. Reading still works.
        let other = rusqlite::Connection::open(&test.path).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        assert_eq!(test.list().len(), 1);
        assert_eq!(test.edits().unwrap().len(), 1);
        drop(other);
        test.end();
    }

    #[test]
    fn replays_are_only_read() {
        let test = Test::new("recordings read only");
        test.write("a.replay", "A1:a");
        test.write("b.replay", "one");
        let before = || {
            let entries = fs::read_dir(&test.replays)
                .unwrap()
                .map(|it| it.unwrap().path());
            let mut entries: Vec<_> = entries
                .map(|path| {
                    let modified = fs::metadata(&path).unwrap().modified().unwrap();
                    (fs::read(&path).unwrap(), modified, path)
                })
                .collect();
            entries.sort();
            entries
        };
        let expected = before();
        let protect = |on| {
            for path in [
                test.replays.join("a.replay"),
                test.replays.join("b.replay"),
                test.replays.clone(),
            ] {
                let mut permissions = fs::metadata(&path).unwrap().permissions();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let folder = path == test.replays;
                    permissions.set_mode(match (on, folder) {
                        (true, true) => 0o555,
                        (true, false) => 0o444,
                        (false, true) => 0o755,
                        (false, false) => 0o644,
                    });
                }
                #[cfg(not(unix))]
                permissions.set_readonly(on);
                fs::set_permissions(&path, permissions).unwrap();
            }
        };
        protect(true);
        test.note("a.replay", "mine");
        test.note("b.replay", "mine");
        assert_eq!(test.notes().len(), 2);
        assert!(before() == expected, "the replays were changed");
        protect(false);
        test.end();
    }

    #[test]
    fn times_are_read_like_rocket_writes_them() {
        // Every 40 days and some seconds, from 1900 to 2100.
        for n in -640..1187 {
            let time = n * (40 * 86_400 + 12_345);
            assert_eq!(seconds(&written(time)), Some(time));
        }
        for text in [
            "",
            "2026-12-20",
            "2026-12-20T21:14:00",
            "2026-13-01T00:00:00Z",
            "a-b-cTd:e:fZ",
        ] {
            assert_eq!(seconds(text), None, "{text}");
        }
        let half = SystemTime::UNIX_EPOCH - Duration::from_millis(500);
        let path = test_folder("recordings times").join("a");
        File::create(&path).unwrap().set_modified(half).unwrap();
        assert_eq!(
            whole_seconds(Stamp::new(&path).unwrap().unwrap().file.modified),
            Some(-1)
        );
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
