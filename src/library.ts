// The app's commands for the replay library. All text in their results and errors
// can come from files of other people, so show it only as text.
import { invoke } from "@tauri-apps/api/core";

/** The replays directly in the library's folder, newest first. */
export interface Library {
  /** Identifies this scan, not the directory or any particular recording. */
  generation: number;
  /** The full path of the folder. */
  directory: string;
  /** Empty for a folder without replays. */
  replays: LibraryReplay[];
}

/**
 * One replay, as `rocket` lists it. The fields are explained in
 * https://github.com/sbauer/rocket-cli/blob/main/docs/json.md#library-json
 */
export type LibraryReplay = ReadableReplay | UnreadableReplay;

interface ReplayFile {
  /** Counts from 1, and is unique in this list. It can change with every list. */
  position: number;
  /**
   * The current full path, which `openListedReplay` takes.
   * Characters that are not Unicode are U+FFFD in it, so in rare cases two replays
   * have the same path.
   */
  path: string;
  /** The file's name, with `.replay`. */
  file: string;
  /** When the file was changed, such as `2026-12-20T21:14:00Z`, or null if that is unknown. */
  modified: string | null;
}

export interface LibraryPlayer {
  /** Opaque local key derived by Rust, or null for bots and unidentifiable players. */
  id: string | null;
  name: string | null;
  team: number | null;
  score: number | null;
  goals: number | null;
  assists: number | null;
  saves: number | null;
  shots: number | null;
  is_bot: boolean | null;
}

/** What the replay doesn't say is null, which is not the same as empty text or 0. */
export interface ReadableReplay extends ReplayFile {
  status: "ok";
  error: null;
  /** The recording's embedded Id, when present. It is not a match or player identifier. */
  replay_id: string | null;
  /**
   * The key of the recording, for `src/recordings.ts`. With an Id, copies share it and it
   * is the same in every list. Without one, it is another key in every list, but the ones
   * of the last few lists still belong to the file as it was then. It is null if the recording can't be
   * recognized for sure, because the path has U+FFFD and there is no Id. Then nothing can
   * be added to it.
   */
  recording: string | null;
  /** The name that the player gave it. Most have none. */
  name: string | null;
  /** As written in the replay, in more than one format and without a time zone. */
  date: string | null;
  /** The game's internal name, such as `street_p`. */
  map: string | null;
  match_type: string | null;
  team_size: number | null;
  /** Estimated match length, including time skipped in playback. */
  length_seconds: number | null;
  blue_score: number | null;
  /** Whether the score was worked out from the goals or the other score, not recorded. */
  blue_score_derived: boolean;
  orange_score: number | null;
  orange_score_derived: boolean;
  /** Blue is 0, Orange is 1. No winner and unknown winner are both null. */
  winner: 0 | 1 | null;
  winner_derived: boolean;
  forfeit: boolean | null;
  /** The player who saved the replay, not necessarily the viewer. */
  saved_by: string | null;
  saved_by_team: 0 | 1 | null;
  saved_by_team_derived: boolean;
  players: LibraryPlayer[];
}

export interface UnreadableReplay extends ReplayFile {
  status: "unreadable";
  /** Why it can't be read. */
  error: string;
  replay_id: null;
  recording: null;
  name: null;
  date: null;
  map: null;
  match_type: null;
  team_size: null;
  length_seconds: null;
  blue_score: null;
  blue_score_derived: false;
  orange_score: null;
  orange_score_derived: false;
  winner: null;
  winner_derived: false;
  forfeit: null;
  saved_by: null;
  saved_by_team: null;
  saved_by_team_derived: false;
  players: [];
}

/** What `listReplays` throws. */
export interface LibraryError {
  /**
   * With `folder`, no folder was found, or several, or the folder can't be read.
   * Show the message and offer `chooseReplayFolder`. With `outdated`, `listReplays`
   * was called again before this list was done. Ignore it: only the last call counts.
   * With `other`, choosing a folder doesn't help.
   */
  kind: "folder" | "outdated" | "other";
  message: string;
}

/**
 * Lists the chosen folder or, if none was chosen yet, the one that `rocket` finds.
 * This is the current list from then on. It can take seconds for hundreds of
 * replays, but a new call doesn't wait for the one before. Throws a `LibraryError`,
 * and then the current list is empty, unless the error is `outdated`.
 */
export function listReplays(): Promise<Library> {
  return invoke<Library>("list_replays");
}

/** The saved custom path, even when offline, or null for automatic discovery. */
export function replayFolder(): Promise<string | null> {
  return invoke<string | null>("replay_folder");
}

/**
 * Asks for the replay folder. The app remembers it, also after it ends. Returns
 * false if none was picked. Otherwise, call `listReplays` for the new list.
 * Throws a string.
 */
export function chooseReplayFolder(): Promise<boolean> {
  return invoke<boolean>("choose_replay_folder");
}

/** After native confirmation, clear only the override. List again on success. */
export function resetReplayFolder(): Promise<boolean> {
  return invoke<boolean>("reset_replay_folder");
}

/**
 * Makes the match page of a replay, given its `path` in the current list. The app
 * refuses any other path, and one with U+FFFD, because that can be another file's.
 * As with `open_replay`, the page is then at the match address and replaces the
 * one before, so don't open two at the same time.
 * Throws a string.
 */
export function openListedReplay(path: string): Promise<void> {
  return invoke<void>("open_listed_replay", { path });
}

/** Rename in place, or pick a folder if name is null. Returns null on cancellation. */
export function moveReplay(generation: number, path: string, name: string | null): Promise<string | null> {
  return invoke<string | null>("move_replay", { generation, path, name });
}
