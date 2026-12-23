import { expect, test } from "vitest";
import type { LibraryReplay, ReadableReplay } from "./library";
import { parseDate, search, toRow, toRows } from "./replays";

function replay(fields: Partial<ReadableReplay> = {}): LibraryReplay {
  return {
    position: 1,
    path: "/d/a.replay",
    file: "a.replay",
    modified: "2026-12-20T21:14:00Z",
    status: "ok",
    error: null,
    name: null,
    date: "2026-12-20 21-14-00",
    map: "street_p",
    match_type: "Online",
    blue_score: 2,
    blue_score_derived: false,
    orange_score: 1,
    orange_score_derived: false,
    ...fields,
  };
}

const row = (fields?: Partial<ReadableReplay>) => toRow(replay(fields), "en-GB");

test.each([
  ["2026-12-20 21-14-05", "2026-12-20T21:14:05.000Z"],
  ["2015-09-28:20-01", "2015-09-28T20:01:00.000Z"],
  ["2024-02-29 00-00-00", "2024-02-29T00:00:00.000Z"],
])("reads the date %s", (text, iso) => {
  expect(parseDate(text)?.toISOString()).toBe(iso);
});

test.each(["", "2025-02-29 10-00-00", "2026-13-01 10-00-00", "2026-12-20 24-00-00", "2026-12-20", "x2026-12-20 21-14-00", "<b>"])(
  "doesn't guess the date %j",
  (text) => {
    expect(parseDate(text)).toBeNull();
  },
);

test("shows map, date, mode and score", () => {
  expect(row()).toMatchObject({
    title: "Sovereign Heights",
    name: null,
    details: ["20 Dec 2026, 21:14", "Online"],
    score: { blue: "2", orange: "1" },
  });
  // Neither format has a time zone, so the time stays as it is on any computer.
  expect(row({ date: "2015-03-28:20-01" }).details[0]).toBe("28 Mar 2015, 20:01");
});

test("shows what is known", () => {
  const nothing = { name: null, date: null, map: null, match_type: null };
  expect(row({ ...nothing, blue_score: null, orange_score: null })).toMatchObject({
    title: "Unknown map",
    name: null,
    details: ["Unknown date"],
    score: null,
  });
  expect(row({ name: " ", date: "", map: "", match_type: "" })).toMatchObject({
    title: "Unknown map",
    name: null,
    details: ["Unknown date"],
  });
  expect(row({ date: "yesterday" }).details[0]).toBe("yesterday");
  expect(row({ blue_score: 0, orange_score: null }).score).toEqual({ blue: "0", orange: "?" });
});

test("cuts texts that are far too long", () => {
  const { name, title, texts } = row({ name: "x".repeat(1e6), map: "y".repeat(1e6) });
  expect(name).toHaveLength(200);
  expect(title).toHaveLength(200);
  expect(texts.join().length).toBeLessThan(1000);
});

const rows = [
  row({ position: 1, name: "Förbidden <b>Final</b>" }),
  row({ position: 2, map: "Park_Night_P", date: "2026-12-05 20-58-20", match_type: "Private" }),
  row({ position: 3, map: "New_Arena_P", date: "2015-09-28:20-01" }),
  toRow({
    ...replay(),
    position: 4,
    file: "Broken.replay",
    status: "unreadable",
    error: "park",
    name: null,
    date: null,
    map: null,
    match_type: null,
    blue_score: null,
    blue_score_derived: false,
    orange_score: null,
    orange_score_derived: false,
  }),
];

test.each([
  ["", [1, 2, 3, 4]],
  ["  ", [1, 2, 3, 4]],
  // Name, without case and accents.
  ["FORBIDDEN", [1]],
  ["förb", [1]],
  ["<b>", [1]],
  // Map, by the name in the list.
  ["beckwith", [2]],
  ["park_night", []],
  ["new_arena", [3]],
  // Mode.
  ["online", [1, 3]],
  // Date.
  ["2026", [1, 2]],
  ["2026-12", [1, 2]],
  ["december", [1, 2]],
  ["20:58", [2]],
  ["dec 20", [1]],
  ["dec 5", [2]],
  ["dec 05", [2]],
  // Every word, in any order.
  ["private park dec", [2]],
  ["private sovereign", []],
  // Unreadable ones, by file name.
  ["broken", [4]],
  // Not a pattern.
  [".*", []],
  ["(", [2]],
])("searching for %j finds %j", (query, expected) => {
  expect(search(rows, query, "en-GB").map((found) => rows.indexOf(found) + 1)).toEqual(expected);
});

// These write the time as 20.58, 20:58 and 20 h 58.
test.each(["da-DK", "en-GB", "fr-CA"])("a day is not found in the time in %s", (locale) => {
  const time = toRow(replay({ date: "2026-12-05 20-58-20" }), locale);
  const day = toRow(replay({ date: "2026-12-20 21-14-00" }), locale);
  expect(search([time, day], "dec 20", locale)).toEqual([day]);
  expect(search([time, day], "dec 5", locale)).toEqual([time]);
});

// They differ in order, separators, digits and the time.
const locales = [
  "en-US", "en-GB", "en-CA", "es-MX", "de-DE", "da-DK", "fi-FI", "fr-CA", "cs-CZ", "bg-BG",
  "ko-KR", "zh-TW", "ar-EG", "fa-IR", "th-TH",
];

test.each(locales)("finds only this day and time as shown in %s", (locale) => {
  // With days, months, hours and minutes that are the same numbers, and a map with an h.
  const dates = ["05-12", "12-05", "12-12", "12-15", "12-20", "12-25"].flatMap((day) =>
    ["05-12", "08-14", "18-14", "20-08", "20-14", "20-20"].map((time) => `2026-${day} ${time}-00`),
  );
  const all = dates.map((date) => toRow(replay({ date }), locale));
  for (const row of all) {
    expect(search(all, row.details[0]!, locale)).toEqual([row]);
    const others = all.filter((other) => other !== row);
    expect(search(others, row.details[0]!, locale)).toEqual([]);
  }
});

test.each([
  ["en-US", "dec 5, 2026"],
  ["en-US", "5 dec"],
  ["da-DK", "5. dec. 2026"],
  ["fi-FI", "5.12.2026"],
  ["de-DE", "5.12.2026"],
  ["ar-EG", "ديسمبر ٥"],
])("finds only this day in %s by %j", (locale, query) => {
  const [fifth, ...others] = ["05", "15", "25"].map((day) =>
    toRow(replay({ date: `2026-12-${day} 20-05-00` }), locale),
  );
  expect(search([fifth!, ...others], query, locale)).toEqual([fifth]);
});

test.each([
  ["da-DK", "21.14"],
  ["fr-CA", "21 h 14"],
  ["en-US", "9:14"],
  ["en-US", "online 9:14 pm dec"],
])("finds the time in %s by %j", (locale, query) => {
  const [wanted, other] = ["21-14", "20-58"].map((time) =>
    toRow(replay({ date: `2026-12-20 ${time}-00` }), locale),
  );
  expect(search([wanted!, other!], query, locale)).toEqual([wanted]);
});

test("a day is not found in the month of the ISO date", () => {
  const [fifth, twelfth] = ["05", "12"].map((day) =>
    toRow(replay({ date: `2026-12-${day} 20-05-00` }), "en-US"),
  );
  expect(search([fifth!, twelfth!], "Dec 12, 2026", "en-US")).toEqual([twelfth]);
  // Also when no replay is from that day.
  expect(search([fifth!], "Dec 12, 2026", "en-US")).toEqual([]);
  expect(search([fifth!, twelfth!], "2026-12-05", "en-US")).toEqual([fifth]);
});

// The short form in German is 05.12.2026.
test.each([
  ["de-DE", "12. Dezember 2026"],
  ["de-DE", "Dezember 12"],
  ["fi-FI", "12. joulukuuta"],
  ["en-GB", "December 12"],
])("a day is not found in the month beside its name in %s by %j", (locale, query) => {
  const [fifth, twelfth] = ["05", "12"].map((day) =>
    toRow(replay({ date: `2026-12-${day} 20-05-00` }), locale),
  );
  expect(search([fifth!, twelfth!], query, locale)).toEqual([twelfth]);
  expect(search([fifth!], query, locale)).toEqual([]);
});

test("a day in other digits is not found in the year", () => {
  const [fifth, twentieth] = ["05", "20"].map((day) =>
    toRow(replay({ date: `2026-12-${day} 09-05-00` }), "ar-EG"),
  );
  expect(search([fifth!, twentieth!], "ديسمبر ٢٠", "ar-EG")).toEqual([twentieth]);
});

test("keys stay the same in another list, and are unique for replays with the same path", () => {
  const same = { path: "/d/same.replay" };
  const before = [replay(), replay({ ...same, position: 2 }), replay({ ...same, position: 3 })];
  const after = [replay({ path: "/d/new.replay" }), ...before];
  const keys = toRows(before).map((row) => row.key);
  expect(new Set(keys).size).toBe(3);
  expect(toRows(after).map((row) => row.key).slice(1)).toEqual(keys);
});
