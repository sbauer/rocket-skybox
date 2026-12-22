//! Opens replays: picks a file, lets `rocket` write its match page, and serves that page.

use std::{
    ffi::OsStr,
    fs::{self, File, TryLockError},
    io,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use tauri::{
    AppHandle, Manager, Runtime, UriSchemeContext, UriSchemeResponder, WebviewWindow,
    async_runtime::spawn_blocking,
    http::{Request, Response, StatusCode, header},
    ipc::Channel,
};
use tauri_plugin_dialog::DialogExt;

use crate::rocket;

/// The match page has its own address, `match://localhost` or, on Windows,
/// `http://match.localhost`. The content security policy allows only that in a frame.
pub const SCHEME: &str = "match";

/// The match page of this running copy of the app. Claimed when it is first needed.
#[derive(Default)]
pub struct MatchPage(Mutex<Option<Claim>>);

/// A numbered folder in the cache that only one running copy of the app uses.
struct Claim {
    page: PathBuf,
    /// The system unlocks it when the app ends, even after a crash, so that a
    /// later copy uses the folder again.
    _lock: File,
}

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
        let name = replay
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        loading
            .send(name.clone())
            .map_err(|error| error.to_string())?;
        write_page(&replay, &page_path(window.app_handle())?)?;
        Ok(Some(name))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Answers every request to the page's address with the page, whatever the request says.
pub fn serve_page<R: Runtime>(
    context: UriSchemeContext<R>,
    _request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = context.app_handle().clone();
    spawn_blocking(move || {
        let page =
            page_path(&app).and_then(|path| fs::read(path).map_err(|error| error.to_string()));
        responder.respond(response(page));
    });
}

fn page_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let state = app.state::<MatchPage>();
    let mut claim = state.0.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(claim) = &*claim {
        return Ok(claim.page.clone());
    }
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("The cache folder was not found: {error}"))?;
    let new = claim_page(&cache.join("matches"))
        .map_err(|error| format!("The cache folder could not be used: {error}"))?;
    Ok(claim.insert(new).page.clone())
}

/// Claims the first folder that no other running copy uses. So there are never
/// more folders than copies that ran at the same time.
fn claim_page(folder: &Path) -> io::Result<Claim> {
    let mut number = 1;
    loop {
        let folder = folder.join(number.to_string());
        fs::create_dir_all(&folder)?;
        // Not the page itself, because `rocket` replaces that file.
        let lock = File::create(folder.join("lock"))?;
        match lock.try_lock() {
            Ok(()) => {
                let page = folder.join("match.html");
                return Ok(Claim { page, _lock: lock });
            }
            Err(TryLockError::WouldBlock) => number += 1,
            Err(TryLockError::Error(error)) => return Err(error),
        }
    }
}

fn write_page(replay: &Path, page: &Path) -> Result<(), String> {
    // `rocket` would take other values for an option or a match in its own library.
    if !replay.is_absolute() {
        return Err("The replay has no full path".into());
    }
    page.parent()
        .map_or(Ok(()), fs::create_dir_all)
        .map_err(|error| format!("The cache folder could not be made: {error}"))?;
    let args = [
        OsStr::new("cast"),
        OsStr::new("-o"),
        page.as_os_str(),
        replay.as_os_str(),
    ];
    rocket::run(args).map_err(|error| error.to_string())?;
    Ok(())
}

fn response(page: Result<Vec<u8>, String>) -> Response<Vec<u8>> {
    let (status, content_type, body) = match page {
        Ok(page) => (StatusCode::OK, "text/html; charset=utf-8", page),
        Err(error) => (
            StatusCode::NOT_FOUND,
            "text/plain; charset=utf-8",
            format!("The match page could not be read: {error}").into_bytes(),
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

    /// An empty folder for a test, with a name that a shell or a URL would change.
    fn folder(test: &str) -> PathBuf {
        let name = format!("skybox {test} é 日本 & 'x' %20 {}", std::process::id());
        let folder = std::env::temp_dir().join(name);
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn running_copies_have_their_own_page() {
        let folder = folder("copies");
        let first = claim_page(&folder).unwrap();
        let second = claim_page(&folder).unwrap();
        fs::write(&first.page, "first").unwrap();
        fs::write(&second.page, "second").unwrap();
        assert_eq!(fs::read(&first.page).unwrap(), b"first");
        assert_eq!(fs::read(&second.page).unwrap(), b"second");
        drop((first, second));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn folders_of_closed_copies_are_used_again() {
        let folder = folder("reuse");
        let first = claim_page(&folder).unwrap();
        let second = claim_page(&folder).unwrap();
        let page = first.page.clone();
        drop(first);
        for _ in 0..5 {
            assert_eq!(claim_page(&folder).unwrap().page, page);
        }
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 2);
        drop(second);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn unusable_cache_folder_is_an_error() {
        let folder = folder("unusable");
        let file = folder.join("matches");
        fs::write(&file, "").unwrap();
        assert!(claim_page(&file).is_err());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn damaged_replay_is_an_error_and_keeps_the_last_page() {
        let folder = folder("damaged");
        let replay = folder.join("kaputt ü.replay");
        fs::write(&replay, "not a replay").unwrap();
        let page = folder.join("match.html");
        fs::write(&page, "last match").unwrap();

        let error = write_page(&replay, &page).unwrap_err();
        // The message is about this file, so the path reached `rocket` as it is.
        assert!(error.contains("kaputt ü.replay"), "{error}");
        assert!(error.contains("header data"), "{error}");
        assert_eq!(fs::read(&page).unwrap(), b"last match");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn missing_replay_is_an_error_and_the_cache_folder_is_made() {
        let folder = folder("missing");
        let page = folder.join("new").join("cache").join("match.html");
        let error = write_page(&folder.join("gone.replay"), &page).unwrap_err();
        assert!(error.contains("gone.replay"), "{error}");
        assert!(page.parent().unwrap().is_dir());
        assert!(!page.exists());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_full_paths_are_given_to_rocket() {
        let folder = folder("relative");
        for replay in ["latest", "1", "--help", "a/b.replay", ""] {
            let error = write_page(Path::new(replay), &folder.join("match.html")).unwrap_err();
            assert_eq!(error, "The replay has no full path", "{replay}");
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn page_is_sent_unchanged_and_never_cached() {
        let page = b"<script>1</script>\xff".to_vec();
        let response = response(Ok(page.clone()));
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()["content-type"],
            "text/html; charset=utf-8"
        );
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(response.body(), &page);
    }

    #[test]
    fn missing_page_is_explained_as_text() {
        let response = response(Err("<b>gone</b>".into()));
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            response.headers()["content-type"],
            "text/plain; charset=utf-8"
        );
        let body = String::from_utf8(response.into_body()).unwrap();
        assert_eq!(body, "The match page could not be read: <b>gone</b>");
    }
}
