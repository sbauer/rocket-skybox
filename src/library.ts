// The app's commands for the replay library. All text in their results and errors
// can come from files of other people, so show it only as text.
import { invoke } from "@tauri-apps/api/core";

/** The replays directly in the library's folder, newest first. */
export interface Library {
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
   * The full path, which `openListedReplay` takes. It stays the same in every list.
   * Characters that are not Unicode are U+FFFD in it, so in rare cases two replays
   * have the same path.
   */
  path: string;
  /** The file's name, with `.replay`. */
  file: string;
  /** When the file was changed, such as `2026-12-20T21:14:00Z`, or null if that is unknown. */
  modified: string | null;
}

/** What the replay doesn't say is null, which is not the same as empty text or 0. */
export interface ReadableReplay extends ReplayFile {
  status: "ok";
  error: null;
  /** The name that the player gave it. Most have none. */
  name: string | null;
  /** As written in the replay, in more than one format and without a time zone. */
  date: string | null;
  /** The game's internal name, such as `street_p`. */
  map: string | null;
  match_type: string | null;
  /** 2 for 2v2. A damaged replay can have any number. */
  team_size: number | null;
  /** About how long the match took, with goal replays. So it plays in less time here. */
  length_seconds: number | null;
  blue_score: number | null;
  /** Whether the score was worked out from the goals or the other score, not recorded. */
  blue_score_derived: boolean;
  orange_score: number | null;
  orange_score_derived: boolean;
  /** Null if no team won, or if that is unknown. */
  winner: Team | null;
  /** Whether the winner was worked out from the scores, not recorded. */
  winner_derived: boolean;
  forfeit: boolean | null;
  /** The name of the player who saved the replay. That can be someone else than the user. */
  saved_by: string | null;
  saved_by_team: Team | null;
  /** Whether the team was found by the name in `players`, not recorded. */
  saved_by_team_derived: boolean;
  /** Empty if the replay doesn't record them. */
  players: Player[];
}

/** 0 is Blue, 1 is Orange. */
export type Team = 0 | 1;

export interface Player {
  name: string | null;
  /** As recorded, so it can also be another number than those of `Team`. */
  team: number | null;
  score: number | null;
  goals: number | null;
  assists: number | null;
  saves: number | null;
  shots: number | null;
  is_bot: boolean | null;
}

export interface UnreadableReplay extends ReplayFile {
  status: "unreadable";
  /** Why it can't be read. */
  error: string;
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

/**
 * Asks for the replay folder. The app remembers it, also after it ends. Returns
 * false if none was picked. Otherwise, call `listReplays` for the new list.
 * Throws a string.
 */
export function chooseReplayFolder(): Promise<boolean> {
  return invoke<boolean>("choose_replay_folder");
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
