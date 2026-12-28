// The app's commands for what the user adds to recordings. It is kept in a database of the
// app, never in the replays. A recording is known by the `recording` key in the list.
import { invoke } from "@tauri-apps/api/core";

export interface SavedEdits {
  favorite: boolean;
  /** Empty if there is none. The same goes for `name`. */
  note: string;
  name: string;
  /** Sorted, and each only once, also if only upper and lower case are different. */
  tags: string[];
  /** Every saved edit adds 1. */
  revision: number;
}

/**
 * Changes one thing. An empty note or name removes it. The app refuses more characters than
 * in `LIMITS`, and doesn't cut the text.
 */
export type Edit =
  | { favorite: boolean }
  | { note: string }
  | { name: string }
  | { addTag: string }
  | { removeTag: string };

/** For `maxlength`, and how many tags a recording can have. The same as in `store.rs`. */
export const LIMITS = { note: 10_000, name: 200, tag: 50, tags: 50 };

/** What both functions throw. Show the message only as text. */
export interface RecordingError {
  /**
   * With `outdated`, `listReplays` was called again. Ignore it, and ask again after that.
   * With `replaced`, the saved note or name is not the `before` of this edit.
   */
  kind: "outdated" | "replaced" | "other";
  message: string;
}

/**
 * Reads what was added to the replays in the current list, by their `recording`. One that is
 * missing has nothing. With `error`, or if this throws, that is not known, so don't show it
 * as nothing. This can take long, so show the list before. Throws a `RecordingError`.
 *
 * `drafts` are recordings with changes that are not saved. The result has these too, also if
 * they are not in the list anymore. A file without an ID gets a new key in every list, and
 * `moved` has the new ones of drafts, if a file with the same content is in the list.
 */
export function listEdits(drafts: string[]): Promise<{
  edits: Record<string, SavedEdits | { error: string }>;
  moved: Record<string, string>;
}> {
  return invoke("list_edits", { drafts });
}

/**
 * Saves an edit of a replay, also one from one of the last lists. Once it is on the disk,
 * returns all that the recording has now. A tag can come back with other upper and lower
 * case, if another replay already has it that way.
 *
 * Wait for it before the next edit of the same recording, because two at once can be saved
 * in any order. Throws a `RecordingError`, and then nothing was saved.
 *
 * `before` is the note or name that the user saw as saved. If there is another one now, it
 * is not replaced.
 */
export function editRecording(recording: string, change: Edit, before?: string): Promise<SavedEdits> {
  return invoke<SavedEdits>("edit_recording", { recording, change, before });
}
