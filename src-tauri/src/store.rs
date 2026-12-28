//! What the user adds to recordings: stars, notes, names and tags, in a SQLite database.
//! It is the only copy, so nothing here may delete it or start again with an empty one.
//!
//! All functions wait for the disk, so don't call them on the thread of the window.

// `expect` also reports when this is no longer needed.
use std::{
    fmt, fs, io,
    path::Path,
    sync::{Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};

use rusqlite::{
    Connection, ErrorCode, OptionalExtension, Transaction, TransactionBehavior, config::DbConfig,
    ffi::SQLITE_READONLY_DBMOVED, params,
};
use serde::Serialize;

/// Each one brings a database from the version of its index to the next one. Don't
/// change one that was released, because databases that already have it skip it.
const MIGRATIONS: &[&str] = &["
    CREATE TABLE recordings (id INTEGER PRIMARY KEY AUTOINCREMENT) STRICT;
    -- One recording can have several, such as its ID and the fingerprint from before
    -- the ID could be read.
    CREATE TABLE identities (
        kind TEXT NOT NULL CHECK (kind <> ''),
        value TEXT NOT NULL CHECK (value <> ''),
        recording INTEGER NOT NULL REFERENCES recordings ON DELETE RESTRICT,
        PRIMARY KEY (kind, value)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX identities_recording ON identities (recording);
    CREATE TABLE annotations (
        recording INTEGER PRIMARY KEY REFERENCES recordings ON DELETE RESTRICT,
        favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
        note TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE recording_tags (
        recording INTEGER NOT NULL REFERENCES recordings ON DELETE RESTRICT,
        tag TEXT NOT NULL CHECK (tag <> ''),
        PRIMARY KEY (recording, tag)
    ) STRICT, WITHOUT ROWID;
"];

/// The longest texts, counted like `maxlength` in the window. Without a limit, the match
/// page could fill the disk, because Tauri can't tell it from the window on Linux.
const MAX_NOTE: usize = 10_000;
const MAX_NAME: usize = 200;
const MAX_TAG: usize = 50;
/// How many tags a recording can have.
const MAX_TAGS: usize = 50;

/// How long to wait for another running copy of the app.
const BUSY: Duration = Duration::from_secs(5);

#[derive(Debug)]
pub enum Error {
    /// A later version of the app wrote the database.
    Newer,
    Damaged(String),
    /// The folder's file system can't keep changes safe the way `open` needs it.
    Unsupported,
    ReadOnly,
    Folder(io::Error),
    Database(rusqlite::Error),
    /// The text has more than this many characters.
    TooLong(usize),
    TooManyTags,
    EmptyTag,
    /// The note or name is not the one that the caller saw.
    Replaced,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Newer => write!(
                f,
                "A newer version of Rocket Skybox saved the stars and notes. Update the app to use them"
            ),
            Self::Damaged(error) => {
                write!(
                    f,
                    "The file with the stars and notes is damaged, and was left as it is: {error}"
                )
            }
            Self::Unsupported => write!(
                f,
                "Stars and notes can't be saved safely on the drive of the app's data"
            ),
            Self::ReadOnly => write!(
                f,
                "The file with the stars and notes, or its folder, is write-protected"
            ),
            Self::Folder(error) => write!(
                f,
                "The folder for the stars and notes can't be used: {error}"
            ),
            Self::Database(error) => {
                write!(f, "The stars and notes can't be read or saved: {error}")
            }
            Self::TooLong(limit) => write!(f, "This is too long. The limit is {limit} characters"),
            Self::TooManyTags => write!(f, "A replay can have up to {MAX_TAGS} tags"),
            Self::EmptyTag => write!(f, "A tag can't be empty"),
            Self::Replaced => write!(
                f,
                "Another text was saved for this replay in the meantime. Try again to replace it"
            ),
        }
    }
}

impl std::error::Error for Error {}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        match error.sqlite_error_code() {
            Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase) => {
                Self::Damaged(error.to_string())
            }
            // The same code can also mean that the file was moved or deleted while open.
            Some(ErrorCode::ReadOnly)
                if error.sqlite_extended_error_code() != Some(SQLITE_READONLY_DBMOVED) =>
            {
                Self::ReadOnly
            }
            _ => Self::Database(error),
        }
    }
}

pub struct Store(Mutex<Connection>);

/// The key of a recording in the database. It never changes and is never used again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Recording(i64);

/// All that the user added to a recording. Without anything, it is the default.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Annotations {
    pub favorite: bool,
    pub note: String,
    pub name: String,
    /// Sorted, and each only once, also if only upper and lower case are different.
    pub tags: Vec<String>,
    /// Every saved edit of the recording adds 1.
    pub revision: i64,
}

/// Changes one thing, so that it can't undo a change of another one.
pub enum Edit<'a> {
    Favorite(bool),
    /// An empty text removes it. The same goes for `Name`. Both are saved while someone
    /// types, so their spaces are kept: the window shows what was saved.
    Note(&'a str),
    Name(&'a str),
    /// Like `Note` and `Name`, but only if the first text is still the saved one. So an old
    /// text that is tried again can't replace a newer one that the user didn't see.
    NoteAfter(&'a str, &'a str),
    NameAfter(&'a str, &'a str),
    /// If any recording has this tag with other upper and lower case, that one is used, so
    /// that all recordings with it can be found together.
    AddTag(&'a str),
    RemoveTag(&'a str),
}

impl Edit<'_> {
    /// Checks the limits that don't depend on what is saved.
    pub fn check(&self) -> Result<(), Error> {
        match self {
            Self::Favorite(_) => Ok(()),
            Self::Note(note) | Self::NoteAfter(_, note) => limited(note, MAX_NOTE).map(drop),
            Self::Name(name) | Self::NameAfter(_, name) => limited(name, MAX_NAME).map(drop),
            Self::AddTag(tag) | Self::RemoveTag(tag) => clean_tag(tag).map(drop),
        }
    }
}

impl Store {
    /// Opens the database, and creates or upgrades it if needed. If this fails, what
    /// was saved is still there.
    pub fn open(path: &Path) -> Result<Self, Error> {
        Self::open_with(path, MIGRATIONS)
    }

    fn open_with(path: &Path, migrations: &[&str]) -> Result<Self, Error> {
        fs::create_dir_all(path.parent().unwrap_or(path)).map_err(Error::Folder)?;
        let mut db = Connection::open(path)?;
        // SQLite would read it, but leave read-only files beside it. With those, nothing
        // can be saved, even when the database can be written again.
        if db.is_readonly("main")? {
            return Err(Error::ReadOnly);
        }
        // Closing a database can write what a killed process left in its journal. Not
        // before it is sure that this version of the app may write.
        db.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
        db.busy_timeout(BUSY)?;
        // First, because choosing the journal already changes the file.
        if version(&db)? > migrations.len() {
            return Err(Error::Newer);
        }
        let check: String = db.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
        if check != "ok" {
            return Err(Error::Damaged(check));
        }
        // These are only for this connection. Without `fullfsync`, which other systems
        // ignore, macOS can leave a saved change in the memory of the drive.
        db.execute_batch(
            "PRAGMA synchronous = FULL;
             PRAGMA fullfsync = ON;
             PRAGMA checkpoint_fullfsync = ON;
             PRAGMA foreign_keys = ON;",
        )?;
        if use_wal(&db)? != "wal" {
            return Err(Error::Unsupported);
        }
        // Without this, reading would wait for another program that is saving.
        while version(&db)? != migrations.len() {
            let upgrade = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            // Another running copy of the app can have upgraded it by now.
            let version = version(&upgrade)?;
            if version > migrations.len() {
                return Err(Error::Newer);
            }
            let Some(migration) = migrations.get(version) else {
                break;
            };
            upgrade.execute_batch(migration)?;
            upgrade.pragma_update(None, "user_version", version as i64 + 1)?;
            upgrade.commit()?;
        }
        db.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, false)?;
        Ok(Self(Mutex::new(db)))
    }

    fn db(&self) -> MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Does all of `change` or, after an error, nothing. Returns when it is on the disk.
    fn write<T, E: Into<Error>>(
        &self,
        change: impl FnOnce(&Transaction) -> Result<T, E>,
    ) -> Result<T, Error> {
        let mut db = self.db();
        // Takes the lock for writing at once. Later, SQLite may not wait for it.
        let transaction = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = change(&transaction).map_err(Into::into)?;
        transaction.commit()?;
        Ok(result)
    }

    /// Finds the recording with this identity. `kind` says what `value` is, so that
    /// different kinds can't be mixed up.
    pub fn find(&self, kind: &str, value: &str) -> Result<Option<Recording>, Error> {
        Ok(find(&self.db(), kind, value, None)?)
    }

    /// Whether any recording has an identity of this kind, and none of the kind `without`.
    pub fn has_kind(&self, kind: &str, without: Option<&str>) -> Result<bool, Error> {
        Ok(self.db().query_row(
            "SELECT EXISTS (
                SELECT 1 FROM identities AS known WHERE kind = ?1 AND NOT EXISTS (
                    SELECT 1 FROM identities WHERE recording = known.recording AND kind = ?2
                )
            )",
            params![kind, without],
            |row| row.get(0),
        )?)
    }

    /// Finds the recording with this identity, a kind and a value. Without one, finds the
    /// recording with the `other` identity, which then has both. One that already has an
    /// identity of the first kind is not used, because that makes it another recording.
    pub fn link(
        &self,
        identity: (&str, &str),
        other: (&str, &str),
    ) -> Result<Option<Recording>, Error> {
        self.write(|db| find_or_link(db, identity, Some(other)))
    }

    /// Edits the recording that `link` finds or, without one, adds it. Returns all that
    /// the recording has once the edit is saved. After an error, nothing changed.
    pub fn edit(
        &self,
        identity: (&str, &str),
        other: Option<(&str, &str)>,
        edit: Edit,
    ) -> Result<Annotations, Error> {
        self.write(|db| -> Result<_, Error> {
            let id = match find_or_link(db, identity, other)? {
                Some(Recording(id)) => id,
                None => {
                    db.execute("INSERT INTO recordings DEFAULT VALUES", [])?;
                    let id = db.last_insert_rowid();
                    add_identity(db, id, identity)?;
                    id
                }
            };
            apply(db, id, edit)?;
            Ok(annotations(db, id)?)
        })
    }

    pub fn annotations(&self, Recording(id): Recording) -> Result<Annotations, Error> {
        let mut db = self.db();
        // So that the tags belong to the same revision.
        let db = db.transaction()?;
        Ok(annotations(&db, id)?)
    }
}

fn annotations(db: &Connection, id: i64) -> rusqlite::Result<Annotations> {
    let found = db.query_row(
        "SELECT favorite, note, name, revision FROM annotations WHERE recording = ?1",
        [id],
        |row| {
            Ok(Annotations {
                favorite: row.get("favorite")?,
                note: row.get("note")?,
                name: row.get("name")?,
                tags: Vec::new(),
                revision: row.get("revision")?,
            })
        },
    );
    let mut annotations = found.optional()?.unwrap_or_default();
    annotations.tags = db
        .prepare("SELECT tag FROM recording_tags WHERE recording = ?1")?
        .query_map([id], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    annotations.tags.sort_by_cached_key(|tag| without_case(tag));
    Ok(annotations)
}

/// Skips a recording that has an identity of the kind `without`.
fn find(
    db: &Connection,
    kind: &str,
    value: &str,
    without: Option<&str>,
) -> rusqlite::Result<Option<Recording>> {
    let sql = "SELECT recording FROM identities AS known
        WHERE kind = ?1 AND value = ?2 AND NOT EXISTS (
            SELECT 1 FROM identities WHERE recording = known.recording AND kind = ?3
        )";
    let params = params![kind, value, without];
    let found = db.query_row(sql, params, |row| row.get(0).map(Recording));
    found.optional()
}

fn find_or_link(
    db: &Connection,
    (kind, value): (&str, &str),
    other: Option<(&str, &str)>,
) -> rusqlite::Result<Option<Recording>> {
    let found = find(db, kind, value, None)?;
    let (None, Some((other_kind, other))) = (found, other) else {
        return Ok(found);
    };
    let found = find(db, other_kind, other, Some(kind))?;
    if let Some(Recording(id)) = found {
        add_identity(db, id, (kind, value))?;
    }
    Ok(found)
}

fn add_identity(db: &Connection, id: i64, (kind, value): (&str, &str)) -> rusqlite::Result<()> {
    let sql = "INSERT INTO identities (kind, value, recording) VALUES (?1, ?2, ?3)";
    db.execute(sql, params![kind, value, id])?;
    Ok(())
}

fn apply(db: &Connection, id: i64, edit: Edit) -> Result<(), Error> {
    db.execute(
        "INSERT INTO annotations (recording) VALUES (?1) ON CONFLICT DO NOTHING",
        [id],
    )?;
    let edit = match edit {
        Edit::NoteAfter(before, note) => {
            let saved = annotations(db, id)?.note;
            if saved != before && saved != note {
                return Err(Error::Replaced);
            }
            Edit::Note(note)
        }
        Edit::NameAfter(before, name) => {
            let saved = annotations(db, id)?.name;
            if saved != before && saved != name {
                return Err(Error::Replaced);
            }
            Edit::Name(name)
        }
        edit => edit,
    };
    match edit {
        Edit::NoteAfter(..) | Edit::NameAfter(..) => unreachable!("handled above"),
        Edit::Favorite(favorite) => db.execute(
            "UPDATE annotations SET favorite = ?2 WHERE recording = ?1",
            params![id, favorite],
        )?,
        Edit::Note(note) => db.execute(
            "UPDATE annotations SET note = ?2 WHERE recording = ?1",
            params![id, limited(note, MAX_NOTE)?],
        )?,
        Edit::Name(name) => db.execute(
            "UPDATE annotations SET name = ?2 WHERE recording = ?1",
            params![id, limited(name, MAX_NAME)?],
        )?,
        Edit::AddTag(tag) => add_tag(db, id, tag)?,
        Edit::RemoveTag(tag) => match same_tag(db, &clean_tag(tag)?)? {
            Some(tag) => db.execute(
                "DELETE FROM recording_tags WHERE recording = ?1 AND tag = ?2",
                params![id, tag],
            )?,
            None => 0,
        },
    };
    db.execute(
        "UPDATE annotations SET revision = revision + 1 WHERE recording = ?1",
        [id],
    )?;
    Ok(())
}

/// Line breaks and extra spaces in a tag don't show, so they are not kept.
fn clean_tag(tag: &str) -> Result<String, Error> {
    let tag = tag.split_whitespace().collect::<Vec<_>>().join(" ");
    if tag.is_empty() {
        return Err(Error::EmptyTag);
    }
    limited(&tag, MAX_TAG)?;
    Ok(tag)
}

fn add_tag(db: &Connection, id: i64, tag: &str) -> Result<usize, Error> {
    let tag = clean_tag(tag)?;
    let tag = same_tag(db, &tag)?.unwrap_or(tag);
    let added = db.execute(
        "INSERT INTO recording_tags (recording, tag) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
        params![id, tag],
    )?;
    let count = "SELECT count(*) FROM recording_tags WHERE recording = ?1";
    let count: i64 = db.query_row(count, [id], |row| row.get(0))?;
    if added > 0 && count > MAX_TAGS as i64 {
        return Err(Error::TooManyTags);
    }
    Ok(added)
}

/// Finds how a tag is written that any recording has. SQLite itself only knows upper and
/// lower case for English letters.
fn same_tag(db: &Connection, tag: &str) -> rusqlite::Result<Option<String>> {
    let tag = without_case(tag);
    let mut all = db.prepare("SELECT DISTINCT tag FROM recording_tags")?;
    for other in all.query_map([], |row| row.get::<_, String>(0))? {
        let other = other?;
        if without_case(&other) == tag {
            return Ok(Some(other));
        }
    }
    Ok(None)
}

/// Some letters, such as σ and ς, are only the same in upper case, and others, such as İ,
/// only after they were in lower case.
fn without_case(text: &str) -> String {
    text.to_lowercase().to_uppercase()
}

fn limited(text: &str, limit: usize) -> Result<&str, Error> {
    if text.encode_utf16().count() > limit {
        return Err(Error::TooLong(limit));
    }
    Ok(text)
}

/// Returns the journal that the database has now. SQLite doesn't wait here while another
/// copy of the app does the same, so this waits instead.
fn use_wal(db: &Connection) -> rusqlite::Result<String> {
    let start = Instant::now();
    loop {
        let journal = db.query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0));
        match &journal {
            Err(error)
                if error.sqlite_error_code() == Some(ErrorCode::DatabaseBusy)
                    && start.elapsed() < BUSY =>
            {
                thread::sleep(Duration::from_millis(10));
            }
            _ => return journal,
        }
    }
}

/// How many of the migrations the database has.
fn version(db: &Connection) -> Result<usize, Error> {
    let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    usize::try_from(version).map_err(|_| Error::Damaged(format!("it has version {version}")))
}

#[cfg(test)]
mod tests {
    use std::{
        env,
        io::{BufRead, BufReader},
        path::PathBuf,
        process::{Command, Stdio},
    };

    use super::*;
    use crate::test_folder;

    fn start(test: &str) -> (PathBuf, PathBuf) {
        let folder = test_folder(test);
        // The app's data folder doesn't exist at first.
        let path = folder.join("data").join("library.sqlite3");
        (folder, path)
    }

    fn edit(store: &Store, value: &str, edit: Edit) -> Result<i64, Error> {
        let saved = store.edit(("test", value), None, edit)?;
        Ok(saved.revision)
    }

    fn saved(store: &Store, value: &str) -> Annotations {
        let found = store.find("test", value).unwrap();
        store.annotations(found.unwrap()).unwrap()
    }

    #[test]
    fn edits_are_kept() {
        let (folder, path) = start("store edits");
        let store = Store::open(&path).unwrap();
        assert_eq!(store.find("test", "a").unwrap(), None);
        let note = "'); DROP TABLE annotations; --\n🚀 é";
        let edits = [
            Edit::Favorite(true),
            Edit::Note(note),
            Edit::Name("Final"),
            Edit::AddTag("save"),
            Edit::AddTag("clutch"),
            Edit::AddTag("save"),
        ];
        for (n, change) in edits.into_iter().enumerate() {
            assert_eq!(edit(&store, "a", change).unwrap(), n as i64 + 1);
        }
        drop(store);

        let store = Store::open(&path).unwrap();
        assert_eq!(store.find("other", "a").unwrap(), None);
        assert_eq!(store.find("test", "b").unwrap(), None);
        let expected = Annotations {
            favorite: true,
            note: note.into(),
            name: "Final".into(),
            tags: vec!["clutch".into(), "save".into()],
            revision: 6,
        };
        assert_eq!(saved(&store, "a"), expected);

        for change in [
            Edit::Favorite(false),
            Edit::Note(""),
            Edit::Name(""),
            Edit::RemoveTag("save"),
            Edit::RemoveTag("clutch"),
        ] {
            edit(&store, "a", change).unwrap();
        }
        drop(store);
        let cleared = Annotations {
            revision: 11,
            ..Default::default()
        };
        let store = Store::open(&path).unwrap();
        assert_eq!(saved(&store, "a"), cleared);
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    /// The test below can't notice if one of these is missing: the system keeps the
    /// changes of a killed process. They matter when the power fails.
    #[test]
    fn connection_waits_for_the_disk() {
        let (folder, path) = start("store settings");
        // The second time, the database exists.
        for _ in 0..2 {
            let store = Store::open(&path).unwrap();
            let db = store.db();
            let get = |name: &str| {
                db.query_row(&format!("PRAGMA {name}"), [], |row| {
                    row.get::<_, rusqlite::types::Value>(0)
                })
                .unwrap()
            };
            assert_eq!(get("journal_mode"), "wal".to_string().into());
            for (name, value) in [
                ("synchronous", 2),
                ("fullfsync", 1),
                ("checkpoint_fullfsync", 1),
                ("foreign_keys", 1),
            ] {
                assert_eq!(get(name), value.into(), "{name}");
            }
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn saved_edits_survive_a_killed_process() {
        const PATH: &str = "SKYBOX_TEST_STORE";
        // This test starts itself again as the process to kill.
        if let Some(path) = env::var_os(PATH) {
            let store = Store::open(Path::new(&path)).unwrap();
            for change in [
                Edit::Favorite(true),
                Edit::Note("first"),
                Edit::AddTag("clutch"),
            ] {
                edit(&store, "a", change).unwrap();
            }
            for change in [
                Edit::Favorite(true),
                Edit::Note("gone"),
                Edit::Favorite(false),
                Edit::Note(""),
            ] {
                edit(&store, "b", change).unwrap();
            }
            let _ = store.write(|db| -> rusqlite::Result<()> {
                db.execute("UPDATE annotations SET note = 'half', favorite = 0", [])?;
                db.execute("DELETE FROM recording_tags", [])?;
                println!("\nready");
                thread::sleep(Duration::from_secs(60));
                Ok(())
            });
            return;
        }
        let (folder, path) = start("store killed");
        let name = "store::tests::saved_edits_survive_a_killed_process";
        let mut child = Command::new(env::current_exe().unwrap())
            .args(["--exact", name, "--nocapture"])
            .env(PATH, &path)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let ready = lines.any(|line| line.is_ok_and(|line| line == "ready"));
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(ready);

        let store = Store::open(&path).unwrap();
        let expected = Annotations {
            favorite: true,
            note: "first".into(),
            tags: vec!["clutch".into()],
            revision: 3,
            ..Default::default()
        };
        assert_eq!(saved(&store, "a"), expected);
        let cleared = Annotations {
            revision: 4,
            ..Default::default()
        };
        assert_eq!(saved(&store, "b"), cleared);
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn upgrades_keep_everything_even_if_they_fail() {
        let (folder, path) = start("store upgrade");
        let store = Store::open(&path).unwrap();
        edit(&store, "a", Edit::Note("keep")).unwrap();
        drop(store);

        let mut migrations = MIGRATIONS.to_vec();
        migrations.push("DELETE FROM annotations; SELECT * FROM missing;");
        assert!(Store::open_with(&path, &migrations).is_err());
        let store = Store::open(&path).unwrap();
        assert_eq!(saved(&store, "a").note, "keep");
        drop(store);

        migrations.pop();
        migrations.push("ALTER TABLE annotations ADD COLUMN later TEXT;");
        for _ in 0..2 {
            let store = Store::open_with(&path, &migrations).unwrap();
            assert_eq!(version(&store.db()).unwrap(), migrations.len());
            assert_eq!(saved(&store, "a").note, "keep");
        }

        // Now it is too new for this version of the app.
        let before = fs::read(&path).unwrap();
        assert!(matches!(Store::open(&path), Err(Error::Newer)));
        assert_eq!(fs::read(&path).unwrap(), before);
        let store = Store::open_with(&path, &migrations).unwrap();
        assert_eq!(saved(&store, "a").note, "keep");
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn newer_databases_of_a_killed_process_are_left_alone() {
        let (folder, path) = start("store newer");
        let mut migrations = MIGRATIONS.to_vec();
        migrations.push("ALTER TABLE annotations ADD COLUMN later TEXT;");
        let newer = Store::open_with(&path, &migrations).unwrap();
        edit(&newer, "a", Edit::Note("keep")).unwrap();
        // While the database is open, its files are as a killed process leaves them.
        let names = ["library.sqlite3", "library.sqlite3-wal"];
        for name in names {
            fs::copy(path.with_file_name(name), folder.join(name)).unwrap();
        }
        drop(newer);

        let read = || names.map(|name| fs::read(folder.join(name)).unwrap_or_default());
        let before = read();
        assert!(!before[1].is_empty());
        let path = folder.join("library.sqlite3");
        assert!(matches!(Store::open(&path), Err(Error::Newer)));
        assert!(read() == before, "the files were changed");
        let store = Store::open_with(&path, &migrations).unwrap();
        assert_eq!(saved(&store, "a").note, "keep");
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn damaged_databases_are_left_alone() {
        let (folder, path) = start("store damaged");
        let store = Store::open(&path).unwrap();
        edit(&store, "a", Edit::Note(&"é".repeat(MAX_NOTE))).unwrap();
        drop(store);
        let good = fs::read(&path).unwrap();
        let mut broken = good.clone();
        broken[4096..8192].fill(0xAA);
        let text = b"not a database ".repeat(500);
        for content in [broken, text] {
            fs::write(&path, &content).unwrap();
            let error = Store::open(&path).err().unwrap();
            assert!(matches!(error, Error::Damaged(_)), "{error}");
            assert_eq!(fs::read(&path).unwrap(), content);
        }
        fs::write(&path, good).unwrap();
        Store::open(&path).unwrap();
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn failed_edits_change_nothing_and_can_be_repeated() {
        let (folder, path) = start("store failed");
        let store = Store::open(&path).unwrap();
        edit(&store, "a", Edit::Note("before")).unwrap();
        let unchanged = || {
            let found = saved(&store, "a");
            assert_eq!((&*found.note, found.revision), ("before", 1));
        };

        // Another program has the database.
        store.db().busy_timeout(Duration::ZERO).unwrap();
        let other = Connection::open(&path).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        assert!(edit(&store, "a", Edit::Note("after")).is_err());
        unchanged();
        other.execute_batch("ROLLBACK").unwrap();

        // The disk is full.
        let limit = |pages: i64| {
            let sql = format!("PRAGMA max_page_count = {pages}");
            let set = store.db().query_row(&sql, [], |row| row.get::<_, i64>(0));
            set.unwrap();
        };
        limit(1);
        assert!(edit(&store, "a", Edit::Note(&"é".repeat(MAX_NOTE))).is_err());
        unchanged();
        limit(1_000_000);

        // The file or its folder became write-protected.
        let protect = |on| store.db().pragma_update(None, "query_only", on).unwrap();
        protect(true);
        let error = edit(&store, "a", Edit::Note("after")).unwrap_err();
        assert!(matches!(error, Error::ReadOnly), "{error}");
        unchanged();
        protect(false);

        // Only the commit itself fails.
        let result = store.write(|db| {
            db.execute_batch("PRAGMA defer_foreign_keys = ON")?;
            db.execute("UPDATE annotations SET note = 'after'", [])?;
            db.execute("INSERT INTO annotations (recording) VALUES (999)", [])
        });
        assert!(result.is_err());
        unchanged();

        assert!(edit(&store, "a", Edit::AddTag("")).is_err());
        // These would add a recording.
        for identity in [("test", ""), ("", "b")] {
            assert!(store.edit(identity, None, Edit::Favorite(true)).is_err());
        }
        assert!(edit(&store, "b", Edit::AddTag("")).is_err());
        let count = "SELECT count(*) FROM recordings";
        let count = store.db().query_row(count, [], |row| row.get::<_, i64>(0));
        assert_eq!(count.unwrap(), 1);
        unchanged();
        assert_eq!(edit(&store, "a", Edit::Note("after")).unwrap(), 2);
        assert_eq!(saved(&store, "a").note, "after");
        drop((store, other));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn unusable_files_are_errors() {
        let (folder, path) = start("store unusable");
        fs::write(folder.join("data"), "a file, not a folder").unwrap();
        assert!(matches!(Store::open(&path), Err(Error::Folder(_))));

        let path = folder.join("library.sqlite3");
        let store = Store::open(&path).unwrap();
        edit(&store, "a", Edit::Note("keep")).unwrap();
        drop(store);
        let writable = fs::metadata(&path).unwrap().permissions();
        let mut read_only = writable.clone();
        read_only.set_readonly(true);
        fs::set_permissions(&path, read_only).unwrap();
        assert!(matches!(Store::open(&path), Err(Error::ReadOnly)));
        fs::set_permissions(&path, writable).unwrap();
        let store = Store::open(&path).unwrap();
        assert_eq!(saved(&store, "a").note, "keep");
        assert_eq!(edit(&store, "a", Edit::Note("after")).unwrap(), 2);
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn copies_of_the_app_can_start_and_save_at_once() {
        let (folder, path) = start("store copies");
        thread::scope(|scope| {
            for copy in 0..4 {
                let path = &path;
                scope.spawn(move || {
                    let store = Store::open(path).unwrap();
                    for n in 0..10 {
                        let tag = format!("{copy} {n}");
                        edit(&store, "a", Edit::AddTag(&tag)).unwrap();
                    }
                });
            }
        });
        let store = Store::open(&path).unwrap();
        let found = saved(&store, "a");
        assert_eq!((found.tags.len(), found.revision), (40, 40));
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn tags_with_other_upper_and_lower_case_are_the_same() {
        let (folder, path) = start("store tags");
        let store = Store::open(&path).unwrap();
        let change = |value, change| store.edit(("test", value), None, change).unwrap().tags;
        assert_eq!(
            change("a", Edit::AddTag("Émile's  Clutch\n")),
            ["Émile's Clutch"]
        );
        assert_eq!(
            change("a", Edit::AddTag("émile's clutch")),
            ["Émile's Clutch"]
        );
        assert_eq!(
            change("b", Edit::AddTag("ÉMILE'S CLUTCH")),
            ["Émile's Clutch"]
        );
        assert_eq!(change("b", Edit::AddTag("a")), ["a", "Émile's Clutch"]);
        assert_eq!(change("b", Edit::AddTag("B")), ["a", "B", "Émile's Clutch"]);
        assert_eq!(change("a", Edit::RemoveTag("émile's Clutch")), [""; 0]);
        assert_eq!(change("a", Edit::RemoveTag("unknown")), [""; 0]);
        change("a", Edit::AddTag("ΣΑΣ"));
        for same in ["σας", "σασ", " Σας\n"] {
            assert_eq!(change("a", Edit::AddTag(same)), ["ΣΑΣ"]);
        }
        assert_eq!(change("a", Edit::RemoveTag(" σας\n")), [""; 0]);
        // Nobody uses it now, so it can be written in another way.
        change("b", Edit::RemoveTag("Émile's Clutch"));
        assert_eq!(
            change("a", Edit::AddTag("émile's clutch")),
            ["émile's clutch"]
        );
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_text_replaces_only_what_was_seen() {
        let (folder, path) = start("store replaced text");
        let store = Store::open(&path).unwrap();
        for after in [
            Edit::NoteAfter as fn(_, _) -> Edit<'static>,
            Edit::NameAfter,
        ] {
            edit(&store, "a", after("", "one")).unwrap();
            // The answer to the same edit was lost.
            edit(&store, "a", after("", "one")).unwrap();
            edit(&store, "a", after("one", "two")).unwrap();
            let before = saved(&store, "a");
            let error = edit(&store, "a", after("one", "old")).unwrap_err();
            assert!(matches!(error, Error::Replaced), "{error}");
            assert_eq!(saved(&store, "a"), before);
            assert!(edit(&store, "new", after("one", "old")).is_err());
            assert_eq!(store.find("test", "new").unwrap(), None);
        }
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn edits_have_limits() {
        let (folder, path) = start("store limits");
        let store = Store::open(&path).unwrap();
        // The window counts this as 2 characters.
        let text = |length: usize| "🚀".repeat(length / 2);
        for (longest, limit) in [
            (Edit::Note as fn(_) -> Edit<'static>, MAX_NOTE),
            (Edit::Name, MAX_NAME),
            (Edit::AddTag, MAX_TAG),
        ] {
            let (fits, long) = (text(limit).leak(), text(limit + 2).leak());
            edit(&store, "a", longest(fits)).unwrap();
            let before = saved(&store, "a");
            let error = edit(&store, "a", longest(long)).unwrap_err();
            assert!(
                matches!(error, Error::TooLong(it) if it == limit),
                "{error}"
            );
            assert_eq!(saved(&store, "a"), before);
        }
        for tag in ["", " \n\t"] {
            let error = edit(&store, "a", Edit::AddTag(tag)).unwrap_err();
            assert!(matches!(error, Error::EmptyTag), "{error}");
        }
        for n in 1..MAX_TAGS {
            edit(&store, "a", Edit::AddTag(&n.to_string())).unwrap();
        }
        let before = saved(&store, "a");
        assert_eq!(before.tags.len(), MAX_TAGS);
        let error = edit(&store, "a", Edit::AddTag("one more")).unwrap_err();
        assert!(matches!(error, Error::TooManyTags), "{error}");
        assert_eq!(saved(&store, "a"), before);
        for tag in ["x".repeat(MAX_TAG + 1), " ".into()] {
            assert!(edit(&store, "a", Edit::RemoveTag(&tag)).is_err());
            assert!(edit(&store, "b", Edit::RemoveTag(&tag)).is_err());
        }
        assert_eq!(saved(&store, "a"), before);
        assert_eq!(store.find("test", "b").unwrap(), None);
        // The same as "İ", which fits, but longer.
        let long = "i\u{307}".repeat(MAX_TAG);
        edit(&store, "c", Edit::AddTag(&"İ".repeat(MAX_TAG))).unwrap();
        assert!(edit(&store, "c", Edit::AddTag(&long)).is_err());
        // It has this one already.
        edit(&store, "a", Edit::AddTag("1")).unwrap();
        // A refused edit doesn't add a recording.
        assert!(edit(&store, "b", Edit::Name(&text(MAX_NAME + 2))).is_err());
        assert_eq!(store.find("test", "b").unwrap(), None);
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn identities_stay_with_their_recording() {
        let (folder, path) = start("store link");
        let store = Store::open(&path).unwrap();
        for value in ["a", "b"] {
            edit(&store, value, Edit::Note(value)).unwrap();
        }
        let find = |kind, value| store.find(kind, value).unwrap();
        let (a, b) = (find("test", "a"), find("test", "b"));
        assert_eq!(store.link(("id", "1"), ("test", "a")).unwrap(), a);
        assert_eq!(find("id", "1"), a);
        // Another running copy of the app has linked it by now.
        assert_eq!(store.link(("id", "1"), ("test", "b")).unwrap(), a);
        // It already has another ID.
        assert_eq!(store.link(("id", "2"), ("test", "a")).unwrap(), None);
        assert_eq!(find("id", "2"), None);
        let new = Edit::Note("new");
        let edited = store.edit(("id", "2"), Some(("test", "a")), new);
        assert_eq!(edited.unwrap().revision, 1);
        assert_ne!(find("id", "2"), a);
        assert_eq!(find("test", "a"), a);
        assert_eq!(find("test", "b"), b);
        assert_eq!(saved(&store, "a").note, "a");
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn recordings_with_edits_can_not_be_deleted() {
        let (folder, path) = start("store delete");
        let store = Store::open(&path).unwrap();
        edit(&store, "a", Edit::Favorite(true)).unwrap();
        for sql in [
            "DELETE FROM recordings",
            "DELETE FROM identities; DELETE FROM recordings",
        ] {
            assert!(store.write(|db| db.execute_batch(sql)).is_err());
        }
        assert!(saved(&store, "a").favorite);
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }
}
