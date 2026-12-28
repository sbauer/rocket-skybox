// What the list shows for each replay, and how it is searched. Everything here can
// come from files of other people, so show it only as text.
import type { LibraryReplay } from "./library";
import { mapName } from "./maps";

export interface RowPlayer {
  id: string | null;
  name: string;
  team: 0 | 1 | null;
  bot: boolean;
}

export interface RowTeam {
  label: string;
  team: 0 | 1 | null;
  names: string[];
  players: { id: string | null; label: string }[];
}

/** One row of the list. */
export interface Row {
  /** Unique in one list, and the same for this replay in the next one. */
  key: string;
  /** For `openListedReplay`. */
  path: string;
  /** For stars and notes, if the recording can be recognized. */
  recording: string | null;
  file: string;
  /** The map, or the file's name if the replay can't be read. */
  title: string;
  /** The name that the player gave the replay, if any. */
  name: string | null;
  /** Date and mode, as far as they are known. */
  details: string[];
  played: number | null;
  day: string;
  time: string;
  winner: 0 | 1 | null;
  savedBy: string | null;
  savedByTeam: 0 | 1 | null;
  forfeit: boolean;
  error: string | null;
  players: RowPlayer[];
  /** True when a damaged replay exceeded the bounded player roster. */
  rosterTruncated: boolean;
  teams: RowTeam[];
  score: { blue: string; orange: string } | null;
  readable: boolean;
  /**
   * What the search looks at, in the form that `plain` makes: one text with the short form
   * of the day and one with the long form. Keep other numbers apart from the day.
   */
  texts: string[];
  clock: string;
  isoDay: string;
  teamSize: string;
  duration: string;
  /** Estimated match length in seconds, or null when unknown/unreadable. */
  lengthSeconds: number | null;
  playerNames: string[];
}

export type SortColumn = "played" | "replay" | "result" | "length";
export type SortDirection = "asc" | "desc";
export type SortKey = `${SortColumn}:${SortDirection}`;

export interface SortOrder {
  column: SortColumn;
  direction: SortDirection;
}

export interface SortContext {
  titleOf?: (row: Row) => string;
  outcomeOf?: (row: Row) => "win" | "loss" | null;
}

export const DEFAULT_SORT_DIRECTION: Record<SortColumn, SortDirection> = {
  played: "desc",
  replay: "asc",
  result: "desc",
  length: "desc",
};

export function formatSortKey(order: SortOrder): SortKey {
  return `${order.column}:${order.direction}`;
}

export function parseSortKey(key: SortKey): SortOrder {
  const [column, direction] = key.split(":") as [SortColumn, SortDirection];
  return { column, direction };
}

/** Far more than fits in a row. Replays can contain texts of any length. */
const MAX_LENGTH = 200;
const MAX_PLAYERS = 32;

export function toRows(replays: LibraryReplay[]): Row[] {
  const seen = new Map<string, number>();
  return replays.map((replay) => {
    const row = toRow(replay);
    // In rare cases, two replays have the same path. The app opens neither.
    const number = (seen.get(row.path) ?? 0) + 1;
    seen.set(row.path, number);
    return { ...row, key: `${number} ${row.path}` };
  });
}

export function toRow(replay: LibraryReplay, locale?: string): Row {
  const { path, file } = replay;
  const key = path;
  if (replay.status === "unreadable") {
    const title = known(file) ?? file;
    const details = ["Can't be read"];
    const texts = [plain(title)];
    const others = { name: null, score: null, readable: false, clock: "", isoDay: "" };
    return {
      key, path, recording: null, file, title, details, players: [], rosterTruncated: false, teams: [], texts, ...others,
      played: null, day: "", time: "", winner: null, savedBy: null, savedByTeam: null,
      forfeit: false, error: replay.error, teamSize: "", duration: "", lengthSeconds: null, playerNames: [],
    };
  }
  const map = known(replay.map);
  const title = map === null ? "Unknown map" : mapName(map);
  const name = known(replay.name);
  const date = known(replay.date);
  const mode = known(replay.match_type);
  const time = date === null ? null : parseDate(date);
  const day = time === null ? (date ?? "Unknown date") : formatDay(time, locale);
  const clock = time === null ? "" : formatClock(time, locale);
  // Formatted at once, some web views put an "at" between them.
  const shownDate = clock === "" ? day : `${day}, ${clock}`;
  const details = mode === null ? [shownDate] : [shownDate, mode];
  const { team_size: size, length_seconds: seconds } = replay;
  const winner = replay.winner === 0 || replay.winner === 1 ? replay.winner : null;
  const savedBy = known(replay.saved_by);
  const savedByTeam =
    replay.saved_by_team === 0 || replay.saved_by_team === 1 ? replay.saved_by_team : null;
  const teamSize = size !== null && size > 0 ? `${size}v${size}` : "";
  const lengthSeconds = seconds !== null && Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  const duration = lengthSeconds === null ? "" : `${Math.floor(lengthSeconds / 60)}:${String(lengthSeconds % 60).padStart(2, "0")}`;
  const finish = replay.forfeit ? "Forfeit" : "";
  const blueTeam: RowTeam = { label: "Blue", team: 0, names: [], players: [] };
  const orangeTeam: RowTeam = { label: "Orange", team: 1, names: [], players: [] };
  const other: RowTeam = { label: "Unknown team", team: null, names: [], players: [] };
  const rawPlayers = replay.players.slice(0, MAX_PLAYERS);
  const players: RowPlayer[] = [];
  const playerNames: string[] = [];
  for (const player of rawPlayers) {
    const teamIndex = player.team === 0 ? 0 : player.team === 1 ? 1 : null;
    const team = teamIndex === 0 ? blueTeam : teamIndex === 1 ? orangeTeam : other;
    const playerName = known(player.name);
    const bot = player.is_bot === true;
    const id = typeof player.id === "string" && player.id !== "" ? player.id : null;
    if (playerName) playerNames.push(plain(playerName));
    const display = playerName && bot ? `${playerName} (bot)` : playerName ?? "?";
    players.push({ id, name: playerName ?? "", team: teamIndex, bot });
    team.names.push(display);
    team.players.push({ id, label: display });
  }
  const teams = [blueTeam, orangeTeam, other].filter((team) => team.names.length > 0);
  const rosterTruncated = rawPlayers.length < replay.players.length;
  if (rosterTruncated) {
    teams.push({
      label: "More players",
      team: null,
      names: ["…"],
      players: [{ id: null, label: "…" }],
    });
  }
  const { blue_score: blue, orange_score: orange } = replay;
  const score =
    blue === null && orange === null
      ? null
      : { blue: String(blue ?? "?"), orange: String(orange ?? "?") };
  // With the long form, "December" finds a replay too.
  const days = time === null ? [day] : [day, formatLongDay(time, locale)];
  const bot = players.some((p) => p.bot) ? "bot" : "";
  const others = [title, name, mode, finish, bot].map((text) => plain(text ?? ""));
  const searched = {
    teamSize, duration, lengthSeconds, playerNames,
    texts: days.map((day) => [...others, plain(day)].join("\n")),
    clock: plain(clock),
    isoDay: time?.toISOString().slice(0, 10) ?? "",
  };
  return {
    key, path, recording: replay.recording, file, title, name, details, players, rosterTruncated, teams, score, readable: true,
    ...searched, played: time?.getTime() ?? null, day, time: clock, winner, savedBy, savedByTeam,
    forfeit: !!replay.forfeit, error: null,
  };
}

/** Group the recorded wall times, not file modification times or the filtered list. */
export function sessions(rows: Row[]): Row[][] {
  const groups: Row[][] = [];
  const dated = rows.filter((row) => row.played !== null);
  dated.sort((a, b) => b.played! - a.played!);
  for (const row of dated) {
    const group = groups.at(-1);
    if (!group || group.at(-1)!.played! - row.played! >= 3_600_000) groups.push([row]);
    else group.push(row);
  }
  const undated = rows.filter((row) => row.played === null);
  if (undated.length) groups.push(undated);
  return groups;
}

const titleCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareNullableNumber(a: number | null, b: number | null, dir: 1 | -1): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * dir;
}

/**
 * Sorts rows chronologically, numerically, alphabetically, or by viewer result.
 * Missing values always appear last regardless of direction, and ties fall back to
 * newest-first played time and then original order.
 */
export function sortRows(rows: readonly Row[], order: SortOrder, context: SortContext = {}): Row[] {
  const dir: 1 | -1 = order.direction === "asc" ? 1 : -1;
  const titleOf = context.titleOf ?? ((row: Row) => row.title);
  const outcomeOf = context.outcomeOf ?? (() => null);

  const keyed = rows.map((row, index) => ({
    row,
    index,
    title: order.column === "replay" ? titleOf(row) : "",
    outcome: order.column === "result" ? outcomeOf(row) : null,
  }));

  keyed.sort((a, b) => {
    let primary = 0;
    if (order.column === "played") {
      primary = compareNullableNumber(a.row.played, b.row.played, dir);
    } else if (order.column === "length") {
      primary = compareNullableNumber(a.row.lengthSeconds, b.row.lengthSeconds, dir);
    } else if (order.column === "replay") {
      if (a.row.readable !== b.row.readable) {
        primary = a.row.readable ? -1 : 1;
      } else {
        primary = titleCollator.compare(a.title, b.title) * dir;
      }
    } else if (order.column === "result") {
      const aRank = a.outcome === "win" ? 1 : a.outcome === "loss" ? 0 : null;
      const bRank = b.outcome === "win" ? 1 : b.outcome === "loss" ? 0 : null;
      if (aRank !== null || bRank !== null) {
        primary = compareNullableNumber(aRank, bRank, dir);
      } else if (a.row.readable !== b.row.readable) {
        primary = a.row.readable ? -1 : 1;
      }
    }
    if (primary !== 0) return primary;
    if (order.column !== "played") {
      const byDate = compareNullableNumber(a.row.played, b.row.played, -1);
      if (byDate !== 0) return byDate;
    }
    return a.index - b.index;
  });

  return keyed.map((item) => item.row);
}

/** Returns null for a text without anything to show. */
function known(text: string | null): string | null {
  return text?.slice(0, MAX_LENGTH).trim() || null;
}

/**
 * Reads the two formats in replays, `2026-12-20 21-14-00` and the older
 * `2015-09-28:20-01`. They have no time zone, so the result has the replay's clock
 * time as UTC. Returns null for anything else, and for days that don't exist.
 */
export function parseDate(date: string): Date | null {
  const match = /^(\d{4}-\d\d-\d\d)[ :](\d\d)-(\d\d)(?:-(\d\d))?$/.exec(date);
  if (match === null) return null;
  const [, day, hour, minute, second = "00"] = match;
  const iso = `${day}T${hour}:${minute}:${second}.000Z`;
  const time = new Date(iso);
  // February 30 would become a day in March.
  return !Number.isNaN(time.getTime()) && time.toISOString() === iso ? time : null;
}

// Creating these is slow, and the list has hundreds of dates.
const formats = new Map<string, Intl.DateTimeFormat>();

function format(time: Date, locale: string | undefined, options: Intl.DateTimeFormatOptions) {
  const key = JSON.stringify([locale, options]);
  let format = formats.get(key);
  if (format === undefined) {
    format = new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
    formats.set(key, format);
  }
  return format.format(time);
}

function formatDay(time: Date, locale?: string): string {
  return format(time, locale, { dateStyle: "medium" });
}

function formatLongDay(time: Date, locale?: string): string {
  return format(time, locale, { dateStyle: "long" });
}

function formatClock(time: Date, locale?: string): string {
  return format(time, locale, { timeStyle: "short" });
}

/** Without case, accents and invisible marks, so that "forbidden" finds "Förbidden". */
function plain(text: string): string {
  return (
    text
      .normalize("NFKD")
      // Only accents. Other marks are part of the letters, as the vowels in Thai.
      .replace(/[\u0300-\u036f\p{Cf}]/gu, "")
      .replace(/(?!\d)\p{Nd}/gu, asciiDigit)
      .replace(/\s+/g, " ")
      // Some languages write "5. 12. 2026". It stays one word, so the order counts. A time
      // such as 21:14 or 21.14 after a period is not a part of it.
      .replace(/(\d\.) (?=\d+(?!\d|[:.]\d))/g, "$1")
      .toLowerCase()
      // The capital of the Turkish ı is I, which becomes i.
      .replaceAll("ı", "i")
      // At the end of a word, the Greek Σ becomes ς, also when the word is only partly typed.
      .replaceAll("ς", "σ")
  );
}

/** Turns a digit such as ٥ into 5. In Unicode, the digits from 0 to 9 follow each other. */
function asciiDigit(digit: string): string {
  const code = digit.codePointAt(0)!;
  let zero = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
  return String((code - zero) % 10);
}

/**
 * Returns the rows that contain every word of the query, in the same order. A complete day,
 * short or long, or a time as in the list counts as one word, even with spaces. All words
 * must fit the same form of the day: "12. Dezember" must not find 05.12.2026, where 12 is
 * the month. `locale` is the one of the rows.
 */
export function search(
  rows: Row[],
  query: string,
  locale?: string,
  extra?: (row: Row) => string,
): Row[] {
  const tests: Test[] = [];
  const normalized = plain(query).trim();
  // A displayed length such as ~12:09 is never the replay's clock time.
  let rest = normalized.replace(/(^|[\s,])~(\d+:\d*)(?=$|[\s,])/g, (_, _separator, duration: string) => {
    tests.push((_text, row) => row.duration.startsWith(duration));
    return " ";
  });
  // Every day and time has a digit, so other searches don't need the lists of them.
  const hasDigit = /\d/.test(rest);
  const years = new Set(rows.map((row) => row.isoDay.slice(0, 4)).filter(Boolean));
  const day = (hasDigit ? [...years] : [])
    .flatMap((year) => daysOf(year, locale))
    .find((text) => contains(rest, text));
  if (day !== undefined) {
    tests.push((text) => contains(text, day));
    rest = rest.replace(whole(day), "$1 ");
  }
  // In Finnish, 5.12 is a time and also the start of a date. After a day, it is a time.
  const clock = (hasDigit ? clocks(locale) : []).find(
    (text) => (day !== undefined || text.includes(" ")) && contains(rest, text),
  );
  if (clock !== undefined) {
    const inText = clock.includes(" ");
    tests.push((text, row) => row.clock === clock || (inText && contains(text, clock)));
    rest = rest.replace(whole(clock), "$1 ");
  }
  const words = rest.split(/[\s,]+/).filter(Boolean);
  for (const [index, word] of words.entries()) {
    const general = wordTest(word);
    const match = matchTest(word, words[index - 1], words[index + 1], word === normalized);
    const outcome = outcomeTest(word);
    tests.push((text, row, extraWords) => general(text, row, extraWords) || match(row) || outcome(extraWords));
  }
  return rows.filter((row) => {
    const extraWords = extra
      ? plain(extra(row))
          .split(/\s+/)
          .flatMap((word) => (word.includes(":") ? [word, ...word.split(":")] : word))
          .filter(Boolean)
      : [];
    return row.texts.some((text) => tests.every((test) => test(text, row, extraWords)));
  });
}

const lists = new Map<string, string[]>();

/** Every day of a year, in the short form of the list and in the long one. */
function daysOf(year: string, locale: string | undefined): string[] {
  const start = Date.parse(`${year}-01-01T00:00:00Z`);
  return shown(`${year} ${locale}`, 2 * 366, (index) => {
    const time = new Date(start + (index % 366) * 86_400_000);
    return index < 366 ? formatDay(time, locale) : formatLongDay(time, locale);
  });
}

/** Every time of a day, as the list shows it. */
function clocks(locale: string | undefined): string[] {
  return shown(`${locale}`, 24 * 60, (minute) => formatClock(new Date(minute * 60_000), locale));
}

/** Makes a list only once, because formatting is slow. */
function shown(key: string, length: number, text: (index: number) => string): string[] {
  let list = lists.get(key);
  if (list === undefined) {
    list = Array.from({ length }, (_, index) => plain(text(index)));
    lists.set(key, list);
  }
  return list;
}

function contains(text: string, phrase: string): boolean {
  return text.includes(phrase) && whole(phrase).test(text);
}

/** Finds this phrase, but not as a part of longer numbers, as 8:58 in 18:58. */
function whole(phrase: string): RegExp {
  return new RegExp(`(^|\\D)${literal(phrase)}(?!\\d)`, "u");
}

/** A bare number isn't a size, a duration or part of a name unless the query names that player. */
function matchTest(word: string, before = "", after = "", alone: boolean): (row: Row) => boolean {
  if (/^\d+$/.test(word)) {
    if (alone) return (row) => row.playerNames.includes(word);
    const prefix = /\p{L}/u.test(before) ? `${before} ${word}` : "";
    const suffix = /\p{L}/u.test(after) ? whole(`${word} ${after}`) : null;
    return (row) => row.playerNames.some((name) =>
      (prefix !== "" && name.includes(prefix)) || suffix?.test(name),
    );
  }
  const size = /^\d+v\d*$/.test(word);
  const duration = /^\d+:\d*$/.test(word);
  const player = !/\d/.test(word) || /\p{L}/u.test(word);
  return (row) =>
    (size && row.teamSize.startsWith(word)) ||
    (duration && row.duration.startsWith(word)) ||
    (player && row.playerNames.some((name) => name.includes(word)));
}

/** Looks at one of the texts of a row, its clock time, ISO day, and outcome words. */
type Test = (text: string, row: Row, extraWords: string[]) => boolean;

/** Matches outcome words from the start so substrings like "now" don't match "unknown". */
function outcomeTest(word: string): (extraWords: string[]) => boolean {
  const prefix = word.replace(/(.)[.:]$/, "$1");
  return (extraWords) => extraWords.some((item) => item.startsWith(prefix));
}

function wordTest(word: string): Test {
  // A short number is mostly a day or a month, and some languages put a period after it.
  // "dec 20" must not find all of December because of the 20 in 2026 or in 20:58.
  // It can be typed with or without a zero, whatever the list shows.
  const short = /^0?(\d{1,2})\.?$/.exec(word);
  if (short !== null) {
    const number = new RegExp(`(?:^|\\D)0?${short[1]}(?!\\d)`, "u");
    return (text) => number.test(text);
  }
  if (/^\d/.test(word)) {
    // So that "5.12.2026" doesn't find the 25th.
    const start = new RegExp(`(?:^|\\D)0?${literal(word.replace(/^0(?=\d)/, ""))}`, "u");
    // A time can be typed without its spaces, as 9:14pm.
    return (text, { clock, isoDay }) =>
      start.test(text) || start.test(clock.replaceAll(" ", "")) || isoDay.startsWith(word);
  }
  // "dec." is a short form of "december".
  const letters = word.replace(/(.)\.$/, "$1");
  return (text, { clock }) => text.includes(letters) || clock.includes(letters);
}

/** For a regular expression that finds exactly this text. */
function literal(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}
