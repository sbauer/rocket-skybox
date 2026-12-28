// The app's command for what the user adds to recordings. It is kept in a database of the
// app, never in the replays. A recording is known by the `recording` key in the list.
import { invoke } from "@tauri-apps/api/core";

export interface SavedEdits {
  favorite: boolean;
  /** Empty if there is none. The same goes for `name`. */
  note: string;
  name: string;
  /** Sorted, and each only once. */
  tags: string[];
  /** Every saved edit adds 1. */
  revision: number;
}

/** What `listEdits` throws. Show the message only as text. */
export interface RecordingError {
  /** With `outdated`, `listReplays` was called again. Ignore it, and ask again after that. */
  kind: "outdated" | "other";
  message: string;
}

/**
 * Reads what was added to the replays in the current list, by their `recording`. One that is
 * missing has nothing. With `error`, or if this throws, that is not known, so don't show it
 * as nothing. This can take long, so show the list before. Throws a `RecordingError`.
 */
export function listEdits(): Promise<Record<string, SavedEdits | { error: string }>> {
  return invoke("list_edits");
}
