//! Runs the bundled `rocket` program, which does all the work with replays.

use std::{env, ffi::OsStr, fmt, io, path::PathBuf, process::Command};

/// Why `rocket` has no result.
#[derive(Debug)]
pub enum Error {
    /// It could not be started.
    Start(io::Error),
    /// It reported an error.
    Failed {
        /// The exit status, or `None` if the system stopped it.
        status: Option<i32>,
        /// What it wrote to stderr. Can contain names from a replay, so show it only as text.
        message: String,
    },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Start(error) => write!(f, "rocket could not start: {error}"),
            Self::Failed { message, .. } if !message.is_empty() => f.write_str(message),
            Self::Failed {
                status: Some(status),
                ..
            } => write!(f, "rocket failed with exit status {status}"),
            Self::Failed { status: None, .. } => f.write_str("rocket was stopped"),
        }
    }
}

impl std::error::Error for Error {}

/// Runs `rocket` and returns what it wrote to stdout.
///
/// The arguments reach it unchanged, because no shell is involved. This waits
/// until it is done, so don't call it on the main thread.
pub fn run<S: AsRef<OsStr>>(args: impl IntoIterator<Item = S>) -> Result<Vec<u8>, Error> {
    run_command(Command::new(program().map_err(Error::Start)?).args(args))
}

/// Runs `rocket` as if this was the user's home folder. On Windows, that doesn't
/// change where it looks for replays.
#[cfg(all(test, unix))]
pub fn run_at_home(home: &std::path::Path, args: &[&OsStr]) -> Result<Vec<u8>, Error> {
    let mut command = Command::new(program().map_err(Error::Start)?);
    command.env_remove("ROCKET_REPLAY_DIR").env("HOME", home);
    run_command(command.args(args))
}

fn run_command(command: &mut Command) -> Result<Vec<u8>, Error> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Otherwise, a console window shows up for a moment.
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let output = command.output().map_err(Error::Start)?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(Error::Failed {
            status: output.status.code(),
            message: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        })
    }
}

/// The bundled program. Tauri puts it next to the app's own, on every system.
fn program() -> io::Result<PathBuf> {
    // Without links, so that a link to the app still finds the right folder.
    let mut app = env::current_exe()?.canonicalize()?;
    // Cargo puts test programs into a folder inside `build`, which is next to the app.
    if cfg!(test) {
        while app.file_name().is_some_and(|name| name != "build") {
            app.pop();
        }
    }
    Ok(app.with_file_name(format!("rocket{}", env::consts::EXE_SUFFIX)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_program_is_the_pinned_version() {
        let commit = include_str!("../../rocket-cli.commit");
        let version = String::from_utf8(run(["--version"]).unwrap()).unwrap();
        assert_eq!(version.trim(), format!("dev-{}", &commit[..7]));
    }

    #[test]
    fn errors_have_the_message_and_status() {
        // A shell would change most of this.
        let command = "no such $HOME %PATH% & 'command' *";
        let error = run([command]).unwrap_err();
        assert!(error.to_string().contains(command), "{error}");
        let Error::Failed { status, message } = error else {
            panic!("{error:?}");
        };
        assert_eq!(status, Some(2));
        assert_eq!(message, message.trim());
    }

    #[test]
    fn missing_program_is_an_error() {
        let path = program().unwrap().with_file_name("no-such-program");
        let error = run_command(&mut Command::new(path)).unwrap_err();
        assert!(matches!(error, Error::Start(_)), "{error:?}");
    }

    #[test]
    fn errors_without_a_message_are_explained() {
        for (status, expected) in [
            (Some(3), "rocket failed with exit status 3"),
            (None, "rocket was stopped"),
        ] {
            let message = String::new();
            assert_eq!(Error::Failed { status, message }.to_string(), expected);
        }
    }
}
