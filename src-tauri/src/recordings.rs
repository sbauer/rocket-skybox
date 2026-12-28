//! Finds the recording that a listed replay belongs to, so that stars and notes stay with
//! it when the file is renamed, moved or copied. Only reads replays.
//!
//! `src/recordings.ts` documents the commands for the window. They can take long, for
//! example on a network drive, but the list never waits for them.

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

use serde::{Deserialize, Serialize, Serializer};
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

/// A replay file as it was when it was listed.
#[derive(Debug)]
pub struct Listed {
    id: Option<String>,
    /// Missing if the path can lead to another file.
    file: Option<ListedFile>,
}

#[derive(Debug)]
struct ListedFile {
    path: PathBuf,
    stamp: Option<Stamp>,
    /// Whether the file surely didn't change while it was listed.
    unchanged: bool,
    /// Kept, so that later edits reach the same recording even if the file is gone.
    fingerprint: OnceLock<String>,
}

/// Changes when the file does. This is only to notice changes between two steps, never
/// to recognize a recording: some drives don't keep `changed`, and then a different file
/// can have the same stamp.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Stamp {
    file: Version,
    /// If the path is a link, it can lead to another file without a change to any file.
    link: Version,
}

#[derive(Clone, Debug, PartialEq)]
struct Version {
    #[cfg(unix)]
    identity: (u64, u64),
    size: u64,
    modified: SystemTime,
    /// When anything about the file changed. Unlike `modified`, programs can't set it.
    changed: SystemTime,
}

/// The time of a change can be this much too early: Linux takes it from a clock that only
/// moves every few milliseconds.
const CLOCK_STEP: Duration = Duration::from_millis(20);

/// What was known before `rocket` started.
pub struct Before {
    time: SystemTime,
    stamps: HashMap<PathBuf, Stamp>,
}

impl Before {
    /// Takes the files in the list before.
    pub fn new<'a>(
        listed: impl Iterator<Item = &'a Listed>,
        moved: &HashMap<PathBuf, Stamp>,
    ) -> Self {
        let files = listed.filter_map(|listed| listed.file.as_ref());
        let mut stamps: HashMap<_, _> = files
            .filter_map(|file| Some((file.path.clone(), file.stamp.clone()?)))
            .collect();
        stamps.extend(moved.clone());
        Self {
            stamps,
            time: SystemTime::now() - CLOCK_STEP,
        }
    }

    /// Whether the file surely has this stamp since then. The clock of a network drive can
    /// be ahead, and then the time is not enough. So the next list also compares the stamps.
    fn had(&self, path: &Path, stamp: &Stamp) -> bool {
        stamp.is_before(self.time) || self.stamps.get(path) == Some(stamp)
    }
}

impl Listed {
    /// `modified` is the time in `rocket`'s list. Returns nothing if there is no safe way to recognize the recording.
    pub fn new(
        id: Option<&str>,
        path: &str,
        modified: Option<&str>,
        before: &Before,
    ) -> Option<Self> {
        let id = id.filter(|id| usable(id)).map(Into::into);
        // `rocket` writes this character for what is not Unicode in a path.
        let file = (!path.contains(char::REPLACEMENT_CHARACTER)).then(|| {
            let path = PathBuf::from(path);
            let stamp = Stamp::new(&path).ok().flatten();
            // `rocket`'s time has only whole seconds, so it can't be enough.
            let unchanged = stamp.as_ref().is_some_and(|stamp| {
                before.had(&path, stamp)
                    && modified.and_then(seconds) == whole_seconds(stamp.file.modified)
            });
            ListedFile {
                path,
                stamp,
                unchanged,
                fingerprint: OnceLock::new(),
            }
        });
        (id.is_some() || file.is_some()).then_some(Self { id, file })
    }

    /// Moving a file needs a fresh check even if its fingerprint is already cached.
    pub fn checked_path(&self) -> Result<&Path, Error> {
        let file = self
            .file
            .as_ref()
            .filter(|file| file.unchanged)
            .ok_or(Error::Changed)?;
        let metadata = fs::symlink_metadata(&file.path).map_err(Error::File)?;
        if Stamp::new(&file.path).map_err(Error::File)? != file.stamp {
            return Err(Error::Changed);
        }
        if metadata.is_symlink() {
            return Err(Error::Failed(
                "This is a symbolic link. Select the original replay file to rename or move it"
                    .into(),
            ));
        }
        if !metadata.is_file() {
            return Err(Error::Changed);
        }
        Ok(&file.path)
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
    pub(crate) fn new(path: &Path) -> io::Result<Option<Self>> {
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
            SystemTime::UNIX_EPOCH.checked_sub(seconds)
        } else {
            SystemTime::UNIX_EPOCH.checked_add(seconds)
        };
        let part = Duration::from_nanos(found.ctime_nsec().unsigned_abs());
        let changed = changed.and_then(|changed| changed.checked_add(part));
        Ok(Self {
            identity: (found.dev(), found.ino()),
            size: found.len(),
            modified: found.modified()?,
            changed: changed.ok_or_else(|| io::Error::other("its time is not valid"))?,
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
    let date = (0..=9999).contains(&year) && (1..=12).contains(&month) && (1..=31).contains(&day);
    let clock = (0..24).contains(&hour) && (0..60).contains(&minute) && (0..60).contains(&second);
    if !date || !clock {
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
        let expected = self.stamp.as_ref().filter(|_| self.unchanged);
        let expected = expected.ok_or(Error::Changed)?;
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
    /// The database was open, and is gone.
    Missing,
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
            Self::Missing => write!(f, "The database for stars and notes is missing"),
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
            Self::Store(store::Error::Replaced) => "replaced",
            _ => "other",
        };
        let message = self.to_string();
        Shown { kind, message }.serialize(serializer)
    }
}

/// The database, opened when it is first needed. After an error, the next use tries again.
#[derive(Default)]
pub struct Database(Mutex<Opened>);

#[derive(Default)]
struct Opened {
    store: Option<Arc<Store>>,
    /// Which file it is. Someone can put another one in its place.
    file: Option<(u64, u64)>,
    /// Whether there was a database since the app started.
    existed: bool,
}

impl Database {
    fn open(&self, path: &Path) -> Result<Arc<Store>, Error> {
        self.get(path, true)?.ok_or(Error::Missing)
    }

    /// Returns nothing if nobody has edited anything yet. Doesn't create the database.
    fn open_existing(&self, path: &Path) -> Result<Option<Arc<Store>>, Error> {
        self.get(path, false)
    }

    fn get(&self, path: &Path, create: bool) -> Result<Option<Arc<Store>>, Error> {
        let mut opened = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        // Any other problem is an error of opening it, not a missing database.
        let missing =
            fs::symlink_metadata(path).is_err_and(|error| error.kind() == io::ErrorKind::NotFound);
        if missing || opened.file != file_number(path) {
            opened.store = None;
        }
        if missing && opened.existed {
            // It was moved or deleted, so this is not an empty database.
            return Err(Error::Missing);
        }
        if missing && !create {
            return Ok(None);
        }
        if let Some(store) = &opened.store {
            return Ok(Some(store.clone()));
        }
        let store = Arc::new(Store::open(path)?);
        *opened = Opened {
            store: Some(store.clone()),
            file: file_number(path),
            existed: true,
        };
        Ok(Some(store))
    }
}

/// Is different for another file at the same path. Windows doesn't need it, because there
/// nobody can move or replace an open database.
fn file_number(path: &Path) -> Option<(u64, u64)> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let found = fs::metadata(path).ok()?;
        Some((found.dev(), found.ino()))
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        None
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

#[derive(Serialize)]
pub struct CurrentEdits {
    edits: Edits,
    /// The keys that some of the `drafts` have in the current list.
    moved: HashMap<String, String>,
}

/// Reads what the user added to the replays in the current list.
///
/// `drafts` are keys from this or earlier lists for which the window has a change that is
/// not saved. What was added to them is in the result too, even if they are not listed.
#[tauri::command]
pub async fn list_edits<R: Runtime>(
    window: WebviewWindow<R>,
    drafts: Vec<String>,
) -> Result<CurrentEdits, Error> {
    spawn_blocking(move || {
        let path = database_file(&window)?;
        let library = window.state::<Library>();
        let (moved, gone) = find_drafts(&library, drafts)?;
        let edits = edits(&library, &window.state::<Database>(), &path, gone)?;
        Ok(CurrentEdits { edits, moved })
    })
    .await
    .map_err(|error| Error::Failed(error.to_string()))?
}

/// An edit from the window.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Change {
    Favorite(bool),
    Note(String),
    Name(String),
    AddTag(String),
    RemoveTag(String),
}

/// Saves one change, and returns all that the recording has now.
///
/// `recording` is a key from a list. A caller can't choose a file or an identity. With
/// `before`, a note or name is only saved if this is the one that it replaces.
#[tauri::command]
pub async fn edit_recording<R: Runtime>(
    window: WebviewWindow<R>,
    recording: String,
    change: Change,
    before: Option<String>,
) -> Result<Annotations, Error> {
    spawn_blocking(move || {
        let path = database_file(&window)?;
        let change = match (&change, &before) {
            (Change::Favorite(on), _) => Edit::Favorite(*on),
            (Change::Note(text), None) => Edit::Note(text),
            (Change::Note(text), Some(before)) => Edit::NoteAfter(before, text),
            (Change::Name(text), None) => Edit::Name(text),
            (Change::Name(text), Some(before)) => Edit::NameAfter(before, text),
            (Change::AddTag(tag), _) => Edit::AddTag(tag),
            (Change::RemoveTag(tag), _) => Edit::RemoveTag(tag),
        };
        edit(
            &window.state::<Library>(),
            &window.state::<Database>(),
            &path,
            &recording,
            change,
        )
    })
    .await
    .map_err(|error| Error::Failed(error.to_string()))?
}

type Recordings = Vec<(String, Arc<Listed>)>;

/// Finds the new keys of drafts for files without an ID, which get another key in each
/// list. Only the same content counts. Also returns the drafts that are not listed anymore.
fn find_drafts(
    library: &Library,
    drafts: Vec<String>,
) -> Result<(HashMap<String, String>, Recordings), Error> {
    let (mut moved, mut gone) = (HashMap::new(), Vec::new());
    let (number, listed) = library.recordings();
    for draft in drafts {
        if listed.iter().any(|(key, _)| *key == draft) {
            continue;
        }
        let copies = library.copies(&draft);
        let Some(replay) = copies.first() else {
            continue;
        };
        let mut found = None;
        if let (None, Some(file)) = (&replay.id, &replay.file) {
            let size = |file: &ListedFile| file.stamp.as_ref().map(|stamp| stamp.file.size);
            let mut same: Vec<_> = listed
                .iter()
                .filter_map(|(key, other)| Some((key, other.file.as_ref()?)))
                .filter(|(_, other)| size(other) == size(file))
                .collect();
            // Usually the file is still there. Then no other one has to be read.
            same.sort_by_key(|(_, other)| other.path != file.path);
            for (key, other) in same {
                if !library.is_current(number) {
                    return Err(Error::Outdated);
                }
                let (Ok(one), Ok(two)) = (file.fingerprint(), other.fingerprint()) else {
                    continue;
                };
                if one == two {
                    found = Some(key.clone());
                    break;
                }
            }
        }
        match found {
            Some(key) => {
                moved.insert(draft, key);
            }
            None => gone.push((draft, replay.clone())),
        }
    }
    Ok((moved, gone))
}

/// Reads the edits of the current list, and of these recordings that are not in it.
fn edits(
    library: &Library,
    database: &Database,
    path: &Path,
    gone: Recordings,
) -> Result<Edits, Error> {
    let mut edits = Edits::new();
    let (number, listed) = library.recordings();
    let store = database.open_existing(path)?;
    for (key, replay) in listed.into_iter().chain(gone) {
        // Reading many files can take long, and the user can choose another folder.
        if !library.is_current(number) {
            return Err(Error::Outdated);
        }
        let Some(store) = &store else { break };
        // The next copy of this recording may still have its file. If one can't be checked,
        // it is not known if something was saved, whatever the others say.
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
    if let (Some(_), Some(id)) = (found, &replay.id) {
        return Ok(store.link((REPLAY_ID, id), (FINGERPRINT, fingerprint))?);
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

/// Saves an edit of the recording with this key, and returns all that it has now.
///
/// The replay can also be from one of the lists before the current one. The first edit
/// adds the recording.
pub fn edit(
    library: &Library,
    database: &Database,
    path: &Path,
    key: &str,
    edit: Edit,
) -> Result<Annotations, Error> {
    // First, so that a refused edit doesn't create the database or read a whole file.
    edit.check()?;
    let copies = library.copies(key);
    let replay = copies.first().ok_or(Error::Unknown)?;
    let Some(id) = &replay.id else {
        let file = replay.file.as_ref().ok_or(Error::Unknown)?;
        // Before the database is opened, because that creates it.
        let fingerprint = file.fingerprint()?;
        let store = database.open(path)?;
        return Ok(store.edit((FINGERPRINT, fingerprint), None, edit)?);
    };
    let store = database.open(path)?;
    let mut other = None;
    if store.find(REPLAY_ID, id)?.is_none() {
        other = saved_fingerprint(&store, &copies)?.map(|known| (FINGERPRINT, known));
    }
    Ok(store.edit((REPLAY_ID, id), other, edit)?)
}

/// Finds the fingerprint of one of these copies in the database. If there is none, but not
/// all could be checked, that is an error: a new recording would hide what was saved.
fn saved_fingerprint<'a>(
    store: &Store,
    copies: &'a [Arc<Listed>],
) -> Result<Option<&'a str>, Error> {
    let mut failed = Vec::new();
    for copy in copies {
        match known_fingerprint(store, copy) {
            Ok(Some(known)) if store.find(FINGERPRINT, known)?.is_some() => {
                return Ok(Some(known));
            }
            Ok(_) => {}
            Err(error) => failed.push((copy, error)),
        }
    }
    // The file can be gone now, but was checked when it was in an earlier list.
    let checked = |copy: &Listed| {
        copies.iter().filter_map(|it| it.file.as_ref()).any(|it| {
            it.fingerprint.get().is_some()
                && copy.file.as_ref().is_some_and(|file| {
                    file.unchanged && file.path == it.path && file.stamp == it.stamp
                })
        })
    };
    match failed.into_iter().find(|(copy, _)| !checked(copy)) {
        Some((_, error)) => Err(error),
        None => Ok(None),
    }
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
            // The files were written just now.
            std::thread::sleep(2 * CLOCK_STEP);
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
            edits(&self.library, &self.database, &self.path, Vec::new())
        }

        fn edit(&self, key: &str, change: Edit) -> Result<i64, Error> {
            let saved = edit(&self.library, &self.database, &self.path, key, change)?;
            Ok(saved.revision)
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
        for key in test.list().into_values().flatten() {
            assert!(test.edit(&key, Edit::Name(&"x".repeat(201))).is_err());
            assert!(test.edit(&key, Edit::RemoveTag(" ")).is_err());
        }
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
    fn moving_one_copy_keeps_all_edits_after_restart() {
        for content in ["A1:one", "one"] {
            let mut test = Test::new("move replay");
            test.write("a.replay", content);
            test.write("copy.replay", content);
            let key = test.list()["a.replay"].clone().unwrap();
            for change in [
                Edit::Favorite(true),
                Edit::Name("Final"),
                Edit::Note("Overtime"),
                Edit::AddTag("League"),
            ] {
                test.edit(&key, change).unwrap();
            }
            let original = test.replays.join("a.replay");
            let renamed = test.replays.join("new.replay");
            let generation = test.library.recordings().0;
            test.library
                .relocate(generation, original.to_str().unwrap(), &renamed)
                .unwrap();
            assert!(!original.exists());
            test.write("a.replay", "B2:other");
            assert_eq!(
                test.notes(),
                pairs(&[("copy.replay", "Overtime"), ("new.replay", "Overtime")])
            );

            let archive = test.folder.join("archive");
            fs::create_dir(&archive).unwrap();
            let moved = archive.join("new.replay");
            let generation = test.library.recordings().0;
            test.library
                .relocate(generation, renamed.to_str().unwrap(), &moved)
                .unwrap();
            assert!(!renamed.exists());
            assert_eq!(fs::read_to_string(&moved).unwrap(), content);
            assert_eq!(
                fs::read_to_string(test.replays.join("copy.replay")).unwrap(),
                content
            );
            test.replays = archive;
            test.library = Library::default();
            test.database = Database::default();
            let key = test.list()["new.replay"].clone().unwrap();
            let found = test.edits().unwrap();
            let Found::Saved(saved) = &found[&key] else {
                panic!("missing edits")
            };
            assert!(saved.favorite);
            assert_eq!(saved.name, "Final");
            assert_eq!(saved.note, "Overtime");
            assert_eq!(saved.tags, ["League"]);
            test.end();
        }
    }

    #[test]
    fn a_move_refuses_collisions_old_lists_and_replaced_files() {
        let test = Test::new("refuse move");
        test.write("a.replay", "one");
        test.write("b.replay", "two");
        test.list();
        let old = test.library.recordings().0;
        let a = test.replays.join("a.replay");
        let b = test.replays.join("b.replay");
        let c = test.replays.join("c.replay");
        let move_to =
            |generation, to: &Path| test.library.relocate(generation, a.to_str().unwrap(), to);
        assert!(move_to(old, &b).is_err());
        assert_eq!(fs::read_to_string(&a).unwrap(), "one");
        assert_eq!(fs::read_to_string(&b).unwrap(), "two");
        test.list();
        let current = test.library.recordings().0;
        assert!(move_to(old, &c).is_err());
        assert!(
            test.library
                .relocate(current, c.to_str().unwrap(), &a)
                .is_err()
        );
        let time = fs::metadata(&a).unwrap().modified().unwrap();
        fs::remove_file(&a).unwrap();
        test.write("a.replay", "new");
        File::options()
            .write(true)
            .open(&a)
            .unwrap()
            .set_modified(time)
            .unwrap();
        assert!(move_to(current, &c).is_err());
        assert_eq!(fs::read_to_string(&a).unwrap(), "new");
        assert!(!c.exists());
        test.end();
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

    #[test]
    fn all_copies_are_checked_before_a_recording_is_added() {
        for other in ["gone", "different", "changed"] {
            let test = Test::new("recordings copies");
            test.write("a.replay", "A1:a");
            let list = String::from_utf8(test.rocket()).unwrap();
            let list = list.replace("\"A1\"", "null").into_bytes();
            let key = test.list_with(|_| Ok(list))["a.replay"].clone().unwrap();
            test.edit(&key, Edit::Note("mine")).unwrap();

            let same = if other == "different" { "A1:b" } else { "A1:a" };
            test.write("b.replay", same);
            let keys = test.list();
            assert_eq!(keys["a.replay"], keys["b.replay"]);
            match other {
                "gone" => fs::remove_file(test.replays.join("b.replay")).unwrap(),
                "changed" => test.write("b.replay", "A1:changed"),
                _ => {}
            }
            let key = keys["a.replay"].as_ref().unwrap();
            assert_eq!(test.edit(key, Edit::Favorite(true)).unwrap(), 2, "{other}");
            assert_eq!(test.count(), 1);
            assert_eq!(test.notes()[0], ("a.replay".into(), "mine".into()));
            test.end();
        }
    }

    #[test]
    fn an_edit_waits_if_a_copy_can_not_be_checked() {
        let test = Test::new("recordings unchecked");
        test.write("a.replay", "A1:a");
        let list = String::from_utf8(test.rocket()).unwrap();
        let list = list.replace("\"A1\"", "null").into_bytes();
        let key = test.list_with(|_| Ok(list))["a.replay"].clone().unwrap();
        test.edit(&key, Edit::Note("mine")).unwrap();
        let key = test.list()["a.replay"].clone().unwrap();
        let away = test.folder.join("away");
        fs::rename(test.replays.join("a.replay"), &away).unwrap();
        assert!(test.edit(&key, Edit::Favorite(true)).is_err());
        assert_eq!(test.count(), 1);
        fs::rename(&away, test.replays.join("a.replay")).unwrap();
        let key = test.list()["a.replay"].clone().unwrap();
        assert_eq!(test.edit(&key, Edit::Favorite(true)).unwrap(), 2);
        test.end();
    }

    #[test]
    fn files_from_a_clock_that_is_ahead_need_a_second_list() {
        let test = Test::new("recordings clock");
        test.write("a.replay", "one");
        let later = SystemTime::now() + Duration::from_secs(3600);
        let file = File::options()
            .write(true)
            .open(test.replays.join("a.replay"));
        file.unwrap().set_modified(later).unwrap();
        let key = test.list()["a.replay"].clone().unwrap();
        let error = test.edit(&key, Edit::Note("mine")).unwrap_err();
        assert!(matches!(error, Error::Changed), "{error}");
        test.note("a.replay", "mine");
        assert_eq!(test.notes(), pairs(&[("a.replay", "mine")]));
        let from = test.replays.join("a.replay");
        let to = test.replays.join("b.replay");
        let generation = test.library.recordings().0;
        test.library
            .relocate(generation, from.to_str().unwrap(), &to)
            .unwrap();
        assert!(
            test.library
                .relocate(generation, to.to_str().unwrap(), &from)
                .is_err()
        );
        assert_eq!(test.notes(), pairs(&[("b.replay", "mine")]));
        test.end();
    }

    /// Windows doesn't let anyone move an open database.
    #[cfg(unix)]
    #[test]
    fn missing_open_database_is_not_an_empty_one() {
        let test = Test::new("recordings missing");
        test.write("a.replay", "A1:a");
        test.note("a.replay", "mine");
        let key = test.list()["a.replay"].clone().unwrap();
        let (data, away) = (test.path.parent().unwrap(), test.folder.join("away"));
        fs::rename(data, &away).unwrap();
        assert!(matches!(test.edits(), Err(Error::Missing)));
        let error = test.edit(&key, Edit::Note("lost")).unwrap_err();
        assert!(matches!(error, Error::Missing), "{error}");
        assert!(!data.exists());
        fs::rename(&away, data).unwrap();
        assert_eq!(test.notes(), pairs(&[("a.replay", "mine")]));
        test.note("a.replay", "again");
        assert_eq!(test.notes(), pairs(&[("a.replay", "again")]));

        // It comes back as a copy, which is another file. The second time, nobody noticed
        // that it was gone.
        for (noticed, note) in [(true, "copy"), (false, "other copy")] {
            fs::rename(data, &away).unwrap();
            if noticed {
                assert!(matches!(test.edits(), Err(Error::Missing)));
            }
            fs::create_dir(data).unwrap();
            for entry in fs::read_dir(&away).unwrap() {
                let entry = entry.unwrap();
                fs::copy(entry.path(), data.join(entry.file_name())).unwrap();
            }
            assert_eq!(test.notes().len(), 1);
            test.note("a.replay", note);
            assert_eq!(test.notes(), pairs(&[("a.replay", note)]));
            fs::remove_dir_all(&away).unwrap();
        }
        let store = Store::open(&test.path).unwrap();
        let found = store.find(REPLAY_ID, "A1").unwrap().unwrap();
        assert_eq!(store.annotations(found).unwrap().note, "other copy");
        drop(store);
        test.end();
    }

    #[test]
    fn edits_from_much_older_lists_are_refused() {
        let test = Test::new("recordings old lists");
        test.write("a.replay", "one");
        let key = test.list()["a.replay"].clone().unwrap();
        for _ in 0..4 {
            test.list();
        }
        test.edit(&key, Edit::Note("late")).unwrap();
        test.list();
        let error = test.edit(&key, Edit::Note("too late")).unwrap_err();
        assert!(matches!(error, Error::Unknown), "{error}");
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
        let listed = test.library.recordings().1[0].1.clone();
        let error = listed.checked_path().unwrap_err().to_string();
        assert!(error.contains("symbolic link"), "{error}");

        let key = test.list_with(|_| {
            let list = test.rocket();
            fs::remove_file(&link).unwrap();
            symlink(&second, &link).unwrap();
            Ok(list)
        })["a.replay"]
            .clone()
            .unwrap();
        assert!(matches!(listed.checked_path(), Err(Error::Changed)));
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
    fn drafts_follow_the_content_of_the_file() {
        let test = Test::new("recordings drafts");
        for (file, content) in [("a", "one"), ("b", "two"), ("c", "six"), ("d", "D1:d")] {
            test.write(&format!("{file}.replay"), content);
        }
        let old = test.list();
        let old = |file: &str| old[file].clone().unwrap();
        let files = ["a.replay", "b.replay", "c.replay", "d.replay"];
        for file in files {
            test.edit(&old(file), Edit::Note(file)).unwrap();
        }
        // `a` was moved, `b` is another recording now, `c` is gone, and `d` has an ID.
        let at = |file: &str| test.replays.join(file);
        fs::rename(at("a.replay"), at("moved.replay")).unwrap();
        fs::remove_file(at("c.replay")).unwrap();
        test.write("b.replay", "new");
        let new = test.list();
        let mut drafts: Vec<_> = files.iter().map(|file| old(file)).collect();
        drafts.push("r:unknown".into());
        let (moved, gone) = find_drafts(&test.library, drafts).unwrap();
        let expected = [(old("a.replay"), new["moved.replay"].clone().unwrap())];
        assert_eq!(moved, HashMap::from(expected));
        let edits = edits(&test.library, &test.database, &test.path, gone).unwrap();
        for file in ["b.replay", "c.replay", "d.replay"] {
            let found = edits.get(&old(file));
            assert!(matches!(found, Some(Found::Saved(saved)) if saved.note == file));
        }
        assert!(!edits.contains_key(new["b.replay"].as_ref().unwrap()));
        test.end();
    }

    #[test]
    fn only_safe_identities_are_used() {
        let before = Before::new([].iter(), &HashMap::new());
        let new = |id, path| Listed::new(id, path, None, &before);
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
        // Also right after the app has started.
        let start = std::time::Instant::now();
        let edits = edits(&test.library, &Database::default(), &test.path, Vec::new());
        assert_eq!(edits.unwrap().len(), 1);
        assert!(start.elapsed() < Duration::from_secs(1));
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
            "2026-02-99T00:00:00Z",
            "2026-02-01T24:00:00Z",
            "2026-02-01T00:60:00Z",
            "2026-02-01T00:00:-1Z",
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
