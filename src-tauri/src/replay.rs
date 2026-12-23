//! Opens replays: picks a file, lets `rocket` write its match page, and serves that page.

use std::{
    ffi::OsStr,
    fs, io, mem,
    path::{Path, PathBuf},
    process,
    sync::{Mutex, PoisonError},
    time::{Duration, SystemTime},
};

use tauri::{
    Emitter, Manager, Runtime, UriSchemeContext, WebviewWindow, Window,
    async_runtime::spawn_blocking,
    http::{Request, Response, StatusCode, header},
    ipc::Channel,
};
use tauri_plugin_dialog::DialogExt;

use crate::rocket;

/// The match page has its own address, `match://localhost` or, on Windows,
/// `http://match.localhost`. The content security policy allows only that in a frame.
pub const SCHEME: &str = "match";

/// The page of the open match. It is kept in memory, so that nothing outside of
/// this running copy of the app can change it.
#[derive(Default)]
pub struct MatchPage(Mutex<Option<Vec<u8>>>);

/// The files of the last drop on the window, until one of them is opened.
#[derive(Default)]
pub struct Dropped(Mutex<Vec<PathBuf>>);

/// Only an app that ends while `rocket` runs leaves a folder behind. After this
/// time, `rocket` is surely done with it.
const LEFTOVER_AGE: Duration = Duration::from_secs(24 * 60 * 60);

/// Asks for a replay file and makes its match page, which replaces the one before.
///
/// Returns the file's name, or `None` if no file was picked. `loading` gets the
/// name before the work starts. The caller can't choose the file, because on Linux
/// that could be the match page instead of the window.
#[tauri::command]
pub async fn open_replay<R: Runtime>(
    window: WebviewWindow<R>,
    loading: Channel<String>,
) -> Result<Option<String>, String> {
    // Both the dialog and `rocket` block.
    spawn_blocking(move || {
        opening(&window, || {
            let Some(file) = window
                .dialog()
                .file()
                .set_parent(&window)
                .add_filter("Rocket League replays", &["replay"])
                .blocking_pick_file()
            else {
                return Ok(None);
            };
            let replay = file.into_path().map_err(|error| error.to_string())?;
            open_named(&window, &replay, &loading).map(Some)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Remembers the files dropped on the window, and tells the window to open one with
/// `open_dropped_replay`.
pub fn drop_files<R: Runtime>(window: &Window<R>, files: &[PathBuf]) {
    if files.is_empty() {
        return;
    }
    let state = window.state::<Dropped>();
    *state.0.lock().unwrap_or_else(PoisonError::into_inner) = files.to_vec();
    // The window learns that there is a file, but not which one.
    let _ = window.emit_to(window.label(), "replay-dropped", ());
}

/// Makes the match page of the first dropped replay, as `open_replay` does for a picked
/// one. Returns `None` if nothing was dropped, or if it was opened before.
///
/// The caller can't choose the file, for the same reason as in `open_replay`.
#[tauri::command]
pub async fn open_dropped_replay<R: Runtime>(
    window: WebviewWindow<R>,
    loading: Channel<String>,
) -> Result<Option<String>, String> {
    spawn_blocking(move || {
        opening(&window, || {
            let files = take_dropped(&window);
            let Some(first) = files.first() else {
                return Ok(None);
            };
            // Folders and pipes can have such a name too, and `rocket` could wait for a
            // pipe forever. For a file that can't be found, it says so.
            let mut replays = files.iter().filter(|file| is_replay(file));
            let replay = replays
                .clone()
                .find(|file| file.is_file())
                .or_else(|| replays.find(|file| file.metadata().is_err()));
            let Some(replay) = replay else {
                return Err(format!("{} is not a .replay file", file_name(first)));
            };
            open_named(&window, replay, &loading).map(Some)
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Runs `work`, which opens a replay. The window ignores what is dropped meanwhile, so
/// that is forgotten, also after an error. Otherwise, a later call could open it.
pub fn opening<R: Runtime, T>(window: &WebviewWindow<R>, work: impl FnOnce() -> T) -> T {
    let result = work();
    take_dropped(window);
    result
}

/// Returns the files of the last drop, and forgets them.
fn take_dropped<R: Runtime>(window: &WebviewWindow<R>) -> Vec<PathBuf> {
    let state = window.state::<Dropped>();
    mem::take(&mut *state.0.lock().unwrap_or_else(PoisonError::into_inner))
}

fn is_replay(file: &Path) -> bool {
    file.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("replay"))
}

fn file_name(file: &Path) -> String {
    // Only a whole drive or `/` has no name.
    let name = file.file_name().unwrap_or(file.as_os_str());
    name.to_string_lossy().into_owned()
}

/// Opens a replay and returns its name, which `loading` gets before the work starts.
fn open_named<R: Runtime>(
    window: &WebviewWindow<R>,
    replay: &Path,
    loading: &Channel<String>,
) -> Result<String, String> {
    let name = file_name(replay);
    loading
        .send(name.clone())
        .map_err(|error| error.to_string())?;
    open(window, replay)?;
    Ok(name)
}

/// Makes the match page of a replay, which replaces the one before. A command must
/// not pass on a path from its caller. This blocks.
pub fn open<R: Runtime>(window: &WebviewWindow<R>, replay: &Path) -> Result<(), String> {
    let cache = window
        .path()
        .app_cache_dir()
        .map_err(|error| format!("The cache folder was not found: {error}"))?;
    let page = make_page(replay, &cache.join("matches"))?;
    let state = window.state::<MatchPage>();
    *state.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(page);
    Ok(())
}

/// Answers every request to the page's address with the page, whatever the request says.
pub fn serve_page<R: Runtime>(
    context: UriSchemeContext<R>,
    _request: Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let state = context.app_handle().state::<MatchPage>();
    let page = state.0.lock().unwrap_or_else(PoisonError::into_inner);
    response(page.clone())
}

/// Returns the match page of a replay. `rocket` writes it to a file in `folder`.
fn make_page(replay: &Path, folder: &Path) -> Result<Vec<u8>, String> {
    // `rocket` would take other values for an option or a match in its own library.
    if !replay.is_absolute() {
        return Err("The replay has no full path".into());
    }
    remove_leftovers(folder, LEFTOVER_AGE);
    through_file(folder, |page| {
        let args = [
            OsStr::new("cast"),
            OsStr::new("-o"),
            page.as_os_str(),
            replay.as_os_str(),
        ];
        rocket::run(args).map_err(|error| error.to_string())?;
        Ok(())
    })
}

/// Returns what `write` puts into a file. The file is in a folder of its own,
/// which nothing else uses, now or later, and which is removed afterwards.
fn through_file(
    folder: &Path,
    write: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<Vec<u8>, String> {
    let now = SystemTime::UNIX_EPOCH.elapsed().unwrap_or_default();
    let own = folder.join(format!("{}-{}", process::id(), now.as_nanos()));
    fs::create_dir_all(folder)
        // This fails if it exists.
        .and_then(|()| fs::create_dir(&own))
        .map_err(|error| format!("The cache folder could not be used: {error}"))?;
    let file = own.join("match.html");
    let content = write(&file).and_then(|()| {
        fs::read(&file).map_err(|error| format!("The match page could not be read: {error}"))
    });
    // If this fails, a later replay removes it.
    let _ = fs::remove_dir_all(&own);
    content
}

/// Removes what is older than `age`. Leftovers are no reason not to show a match,
/// so errors are ignored.
fn remove_leftovers(folder: &Path, age: Duration) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let modified = entry.metadata().and_then(|metadata| metadata.modified());
        let elapsed = modified.and_then(|time| time.elapsed().map_err(io::Error::other));
        if elapsed.is_ok_and(|elapsed| elapsed >= age) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn response(page: Option<Vec<u8>>) -> Response<Vec<u8>> {
    let (status, content_type, body) = match page {
        Some(page) => (StatusCode::OK, "text/html; charset=utf-8", page),
        None => (
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            b"No match is open".to_vec(),
        ),
    };
    let mut response = Response::new(body);
    *response.status_mut() = status;
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static(content_type),
    );
    // The next match has another page.
    headers.insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_folder as folder;

    fn is_empty(folder: &Path) -> bool {
        fs::read_dir(folder).unwrap().next().is_none()
    }

    #[test]
    fn pages_made_at_the_same_time_stay_apart() {
        let folder = folder("apart");
        let mut late = None;
        let first = through_file(&folder, |first| {
            fs::write(first, "first").unwrap();
            let second = through_file(&folder, |second| {
                late = Some(second.to_owned());
                fs::write(second, "second").map_err(|error| error.to_string())
            });
            assert_eq!(second.unwrap(), b"second");
            // A `rocket` that is still running after its app ended can't reach this one.
            let late = late.as_ref().unwrap();
            fs::create_dir_all(late.parent().unwrap()).unwrap();
            fs::write(late, "late").map_err(|error| error.to_string())
        });
        assert_eq!(first.unwrap(), b"first");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn files_are_removed_after_success_and_failure() {
        let folder = folder("removed").join("new");
        let page = through_file(&folder, |file| {
            fs::write(file, "page").map_err(|error| error.to_string())
        });
        assert_eq!(page.unwrap(), b"page");
        assert!(is_empty(&folder));

        let error = through_file(&folder, |file| {
            fs::write(file, "half a page").unwrap();
            Err("failed".into())
        });
        assert_eq!(error.unwrap_err(), "failed");
        assert!(is_empty(&folder));

        let error = through_file(&folder, |_| Ok(())).unwrap_err();
        assert!(error.contains("could not be read"), "{error}");
        assert!(is_empty(&folder));
        fs::remove_dir_all(folder.parent().unwrap()).unwrap();
    }

    #[test]
    fn only_old_leftovers_are_removed() {
        let folder = folder("leftovers");
        remove_leftovers(&folder.join("none"), Duration::ZERO);
        let leftover = folder.join("1-2");
        fs::create_dir(&leftover).unwrap();
        fs::write(leftover.join("match.html"), "page").unwrap();
        remove_leftovers(&folder, LEFTOVER_AGE);
        assert!(leftover.join("match.html").exists());
        remove_leftovers(&folder, Duration::ZERO);
        assert!(is_empty(&folder));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_replay_files_are_opened_when_dropped() {
        for name in ["/a.replay", "/A.REPLAY", "/ü b.c.replay"] {
            assert!(is_replay(Path::new(name)), "{name}");
        }
        for name in ["/a.txt", "/replay", "/.replay", "/a.replay.zip", "/", ""] {
            assert!(!is_replay(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn names_are_never_empty() {
        assert_eq!(file_name(Path::new("/d/a.replay")), "a.replay");
        assert_eq!(file_name(Path::new("/")), "/");
        #[cfg(windows)]
        assert_eq!(file_name(Path::new(r"C:\")), r"C:\");
    }

    #[test]
    fn unusable_cache_folder_is_an_error() {
        let folder = folder("unusable");
        let file = folder.join("matches");
        fs::write(&file, "").unwrap();
        let error = make_page(&folder.join("a.replay"), &file).unwrap_err();
        assert!(error.contains("cache folder could not be used"), "{error}");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn damaged_and_missing_replays_are_errors() {
        let folder = folder("damaged");
        let replay = folder.join("kaputt ü.replay");
        fs::write(&replay, "not a replay").unwrap();
        let cache = folder.join("cache");

        let error = make_page(&replay, &cache).unwrap_err();
        // The message is about this file, so the path reached `rocket` as it is.
        assert!(error.contains("kaputt ü.replay"), "{error}");
        assert!(error.contains("header data"), "{error}");
        assert_eq!(fs::read(&replay).unwrap(), b"not a replay");

        let error = make_page(&folder.join("gone.replay"), &cache).unwrap_err();
        assert!(error.contains("gone.replay"), "{error}");
        assert!(is_empty(&cache));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_full_paths_are_given_to_rocket() {
        for replay in ["latest", "1", "--help", "a/b.replay", ""] {
            // The folder is not used, because the path is checked first.
            let error = make_page(Path::new(replay), Path::new("unused")).unwrap_err();
            assert_eq!(error, "The replay has no full path", "{replay}");
        }
    }

    #[test]
    fn page_is_sent_unchanged_and_never_cached() {
        let page = b"<script>1</script>\xff".to_vec();
        let response = response(Some(page.clone()));
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()["content-type"],
            "text/html; charset=utf-8"
        );
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.body(), &page);
    }

    #[test]
    fn without_a_match_there_is_no_page() {
        let response = response(None);
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            response.headers()["content-type"],
            "text/plain; charset=utf-8"
        );
        assert_eq!(response.body(), b"No match is open");
    }
}
