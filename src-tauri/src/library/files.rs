//! File actions use the current listing, never the history kept for late edits.

use std::{
    io,
    path::{Path, PathBuf},
    sync::Arc,
};

use tauri::{Manager, Runtime, WebviewWindow, async_runtime::spawn_blocking};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use super::{Library, Listed, recordings};

const STALE: &str = "This replay is no longer in the current list. Refresh and try again";

/// With a name, rename in place. Otherwise only the native picker can supply a folder.
/// Even a rename needs native confirmation: a match frame can call this on Linux.
#[tauri::command]
pub async fn move_replay<R: Runtime>(
    window: WebviewWindow<R>,
    generation: u64,
    path: String,
    name: Option<String>,
) -> Result<Option<PathBuf>, String> {
    spawn_blocking(move || {
        let library = window.state::<Library>();
        let file = library.listed().source(generation, &path)?;
        let source = file.checked_path().map_err(|error| error.to_string())?;
        let (action, destination) = if let Some(name) = name {
            ("Rename", renamed(source, &name)?)
        } else {
            let Some(folder) = window
                .dialog()
                .file()
                .set_parent(&window)
                .blocking_pick_folder()
            else {
                return Ok(None);
            };
            let folder = folder.into_path().map_err(|error| error.to_string())?;
            ("Move", folder.join(source.file_name().ok_or(STALE)?))
        };
        let to = destination
            .to_str()
            .ok_or("The destination has unreadable characters")?;
        if destination == source {
            return Err("This file is already there".into());
        }
        let confirmed = window
            .dialog()
            .message(format!("From:\n{path}\n\nTo:\n{to}"))
            .title(format!("{action} replay file?"))
            .parent(&window)
            .buttons(MessageDialogButtons::OkCancelCustom(
                action.into(),
                "Cancel".into(),
            ))
            .blocking_show();
        if !confirmed {
            return Ok(None);
        }
        library.relocate(generation, &path, &destination)?;
        Ok(Some(destination))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn renamed(source: &Path, name: &str) -> Result<PathBuf, String> {
    let invalid = "Enter a single valid filename ending in .replay";
    let (stem, extension) = name.rsplit_once('.').ok_or(invalid)?;
    let device = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if !extension.eq_ignore_ascii_case("replay")
        || stem.is_empty()
        || stem.trim() != stem
        || stem.ends_with('.')
        || stem.contains([
            '/',
            '\\',
            ':',
            '*',
            '?',
            '"',
            '<',
            '>',
            '|',
            char::REPLACEMENT_CHARACTER,
        ])
        || stem.chars().any(char::is_control)
        || matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || matches!(
            device.as_bytes(),
            [b'C', b'O', b'M', b'1'..=b'9'] | [b'L', b'P', b'T', b'1'..=b'9']
        )
    {
        return Err(invalid.into());
    }
    Ok(source.with_file_name(name))
}

impl Listed {
    fn source(&self, generation: u64, path: &str) -> Result<Arc<recordings::Listed>, String> {
        if generation != self.current || generation != self.started {
            return Err(STALE.into());
        }
        let file = self.files.get(path).ok_or(STALE)?;
        file.as_ref()
            .filter(|_| !path.contains(char::REPLACEMENT_CHARACTER))
            .cloned()
            .ok_or_else(|| "This path has unreadable characters".into())
    }
}

impl Library {
    pub(crate) fn relocate(&self, generation: u64, path: &str, to: &Path) -> Result<(), String> {
        let mut list = self.listed();
        let file = list.source(generation, path)?;
        let source = file.checked_path().map_err(|error| error.to_string())?;
        rename_exclusive(source, to).map_err(move_error)?;
        list.files.remove(path);
        // Rename changes ctime, and even mtime can be ahead of the local clock.
        // A failed metadata read must not turn a completed move into a reported failure.
        if let Ok(Some(stamp)) = recordings::Stamp::new(to) {
            list.moved.insert(to.to_path_buf(), stamp);
        }
        Ok(())
    }
}

fn move_error(error: io::Error) -> String {
    let kind = match error.raw_os_error() {
        #[cfg(target_os = "macos")]
        Some(libc::ENOTSUP) => io::ErrorKind::Unsupported,
        #[cfg(target_os = "linux")]
        Some(libc::EINVAL) => io::ErrorKind::Unsupported,
        _ => error.kind(),
    };
    match kind {
        io::ErrorKind::AlreadyExists => "A file with that name already exists".into(),
        io::ErrorKind::CrossesDevices => {
            "Skybox can't move a replay between drives. The original is unchanged".into()
        }
        io::ErrorKind::Unsupported => {
            "This drive can't guarantee a rename without overwriting another file. The original is unchanged".into()
        }
        _ => format!("Couldn't move the replay: {error}"),
    }
}

// An existence check followed by std::fs::rename could overwrite a file created in between.
#[cfg(unix)]
fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let from = CString::new(from.as_os_str().as_bytes())?;
    let to = CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: both pointers are live, NUL-terminated paths for the duration of the call.
    let result = unsafe {
        #[cfg(target_os = "macos")]
        {
            libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL)
        }
        #[cfg(target_os = "linux")]
        {
            libc::renameat2(
                libc::AT_FDCWD,
                from.as_ptr(),
                libc::AT_FDCWD,
                to.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        }
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }

    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let (from, to) = (wide(from), wide(to));
    // SAFETY: both paths are live and terminated. No replace or copy-across-volumes flags.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn unsupported_exclusive_rename_explains_why_the_file_was_not_moved() {
        #[cfg(target_os = "macos")]
        let code = libc::ENOTSUP;
        #[cfg(target_os = "linux")]
        let code = libc::EINVAL;
        let message = move_error(io::Error::from_raw_os_error(code));
        assert!(message.contains("overwriting"), "{message}");
        assert!(message.contains("original is unchanged"), "{message}");
    }

    #[test]
    fn rename_only_changes_the_filename() {
        let source = Path::new("games/1.replay");
        assert_eq!(
            renamed(source, "Final 2.0.replay").unwrap(),
            Path::new("games/Final 2.0.replay")
        );
        assert_eq!(
            renamed(source, "Final.replay.REPLAY").unwrap(),
            Path::new("games/Final.replay.REPLAY")
        );
        for name in [
            "",
            ".replay",
            "..replay",
            "...replay",
            " .replay",
            "other.txt",
            "../other.replay",
            "a/b.replay",
            r"a\b.replay",
            r"C:other.replay",
            "NUL.replay",
            "com1.txt.replay",
            "two\nlines.replay",
            "a\0b.replay",
        ] {
            assert!(renamed(source, name).is_err(), "{name:?}");
        }
    }
}
