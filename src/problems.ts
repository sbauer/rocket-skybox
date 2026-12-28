// Explains in the window why there is no list. The messages of `rocket` are for a
// terminal, and name options that the window doesn't have.
import type { LibraryError } from "./library";

export interface Problem {
  title: string;
  /** Can contain names of files, so show it only as text. */
  message: string;
  /** Whether choosing a folder can help. */
  folder: boolean;
}

/** Returns null for an error to ignore, because a newer list replaced this one. */
export function explain(error: unknown): Problem | null {
  if (!isLibraryError(error)) return other(String(error));
  if (error.kind === "outdated") return null;
  if (error.kind === "other") return other(error.message);

  // `rocket` doubles the backslashes of Windows paths, but only in quotes.
  const message = error.message.replace(/"(?:[^"\\]|\\.)*"/g, (quoted) =>
    quoted.replaceAll("\\\\", "\\"),
  );
  if (message.includes("no replay library detected;")) {
    return {
      title: "Where are your replays?",
      message:
        "No Rocket League replay folder was found on this computer. Choose the folder with your replays. The game's own is called Demos, inside TAGame.",
      folder: true,
    };
  }
  const several = /multiple replay libraries detected: \[(.*)\]; choose one with --dir/s.exec(message);
  if (several !== null) {
    return {
      title: "Which folder has your replays?",
      message: `Several were found. Choose one of them:\n${several[1]!.replaceAll('" "', '"\n"')}`,
      folder: true,
    };
  }
  return {
    title: "The replay folder can't be opened",
    message: `Reconnect the drive and retry, or open Settings to change the replay location.\n\n${message
      .replace(/^rocket: /, "")
      .replace(/; use --dir or ROCKET_REPLAY_DIR$/, "")}`,
    folder: true,
  };
}

function other(message: string): Problem {
  return { title: "The replays can't be listed", message, folder: false };
}

/** An error can also come from Tauri itself, which throws texts. */
function isLibraryError(error: unknown): error is LibraryError {
  return typeof error === "object" && error !== null && "kind" in error && "message" in error;
}
