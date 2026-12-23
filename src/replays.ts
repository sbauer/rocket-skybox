// What the list shows for each replay, and how it is searched. Everything here can
// come from files of other people, so show it only as text.
import type { LibraryReplay } from "./library";
import { mapName } from "./maps";

/** One row of the list. */
export interface Row {
  /** Unique in one list. */
  key: number;
  /** For `openListedReplay`. */
  path: string;
  file: string;
  /** The map, or the file's name if the replay can't be read. */
  title: string;
  /** The name that the player gave the replay, if any. */
  name: string | null;
  /** Date and mode, as far as they are known. */
  details: string[];
  score: { blue: string; orange: string } | null;
  readable: boolean;
  /** What the search looks at, in the form that `plain` makes. */
  text: string;
  /** The same without the clock time, for short numbers. */
  textWithoutTime: string;
}

/** Far more than fits in a row. Replays can contain texts of any length. */
const MAX_LENGTH = 200;

export function toRow(replay: LibraryReplay, locale?: string): Row {
  const { position: key, path, file } = replay;
  if (replay.status === "unreadable") {
    const title = known(file) ?? file;
    const details = ["Can't be read"];
    const text = plain(title);
    const texts = { text, textWithoutTime: text };
    return { key, path, file, title, name: null, details, score: null, readable: false, ...texts };
  }
  const map = known(replay.map);
  const title = map === null ? "Unknown map" : mapName(map);
  const name = known(replay.name);
  const date = known(replay.date);
  const mode = known(replay.match_type);
  const time = date === null ? null : parseDate(date);
  const day = time === null ? (date ?? "Unknown date") : formatDay(time, locale);
  const clock = time === null ? null : formatClock(time, locale);
  // Formatted at once, some web views put an "at" between them.
  const shownDate = clock === null ? day : `${day}, ${clock}`;
  const details = mode === null ? [shownDate] : [shownDate, mode];
  // So that "2026-12-20" and "December" find a replay too.
  const otherDates =
    time === null ? [] : [time.toISOString().slice(0, 10), longDate(time, locale)];
  const { blue_score: blue, orange_score: orange } = replay;
  const score =
    blue === null && orange === null
      ? null
      : { blue: String(blue ?? "?"), orange: String(orange ?? "?") };
  const textWithoutTime = plain([title, name, mode, day, ...otherDates].join("\n"));
  const text = `${textWithoutTime}\n${plain(clock ?? "")}`;
  const texts = { text, textWithoutTime };
  return { key, path, file, title, name, details, score, readable: true, ...texts };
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

function formatClock(time: Date, locale?: string): string {
  return format(time, locale, { timeStyle: "short" });
}

function longDate(time: Date, locale?: string): string {
  return format(time, locale, { dateStyle: "long" });
}

/** Without case and accents, so that "forbidden" finds "Förbidden". */
function plain(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Returns the rows that contain every word of the query, in the same order. */
export function search(rows: Row[], query: string): Row[] {
  const tests = plain(query).split(/\s+/).filter(Boolean).map(wordTest);
  return rows.filter((row) => tests.every((test) => test(row)));
}

function wordTest(word: string): (row: Row) => boolean {
  // A short number is mostly a day or a month. "dec 20" must not find all of
  // December because of the 20 in 2026 or in 20:58.
  if (/^\d{1,2}$/.test(word)) {
    const number = new RegExp(`(?<!\\d)0?${word}(?!\\d)`);
    return (row) => number.test(row.textWithoutTime);
  }
  return (row) => row.text.includes(word);
}
