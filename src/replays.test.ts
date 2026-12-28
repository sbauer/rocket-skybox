import { expect, test, vi } from "vitest";
import type { LibraryReplay, ReadableReplay } from "./library";
import { parseDate, search, sessions, sortRows, toRow, toRows } from "./replays";
import { unknownMatch } from "../tests/library";

function replay(fields: Partial<ReadableReplay> = {}): LibraryReplay {
  return {
    ...unknownMatch,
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

test("sessions use consecutive recorded times, including across midnight, not a fixed hour", () => {
  const games = ["11-00", "11-15", "11-30", "11-45", "12-10", "13-10", "23-59"]
    .map((time) => row({ date: `2026-12-20:${time}` }));
  const next = row({ date: "2026-12-21 00-58-59" });
  const unknown = row({ date: null });
  expect(sessions([unknown, ...games, next])).toEqual([
    [next, games[6]], [games[5]], games.slice(0, 5).reverse(), [unknown],
  ]);
});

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
    ...unknownMatch,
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
  ["fo\u0308rb", [1]],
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

test("match size, length and digits in player names are not days of the month", () => {
  const match = row({
    date: "2026-12-05 20-58-20",
    team_size: 2,
    length_seconds: 372,
    players: ["Nova20", "Mika 77", "42", "18 Comet", "★★"].map((name) => ({
      id: null, name, team: null, score: null, goals: null, assists: null, saves: null, shots: null, is_bot: false,
    })),
  });
  for (const query of ["dec 2", "dec 12", "dec 6", "dec 20", "dec 42", "dec 77", "77", "12", "0:12"]) {
    expect(search([match], query, "en-GB"), query).toEqual([]);
  }
  for (const query of ["2v2 dec 5", "2v", "6:12", "6:1", "~6:12", "nova20", "mika 7", "mika 77", "18 comet", "42", "★★"]) {
    expect(search([match], query, "en-GB"), query).toEqual([match]);
  }
});

test("a duration beside a full date is not mistaken for the time of day", () => {
  const wanted = row({ length_seconds: 729 });
  const clock = row({ date: "2026-12-20 12-09-00", length_seconds: 300 });
  const otherDay = row({ date: "2026-12-21 21-14-00", length_seconds: 729 });
  for (const query of ["20 Dec 2026 ~12:09", "~12:0 20 Dec 2026", "20 Dec 2026 21:14 ~12:09"]) {
    expect(search([clock, wanted, otherDay], query, "en-GB"), query).toEqual([wanted]);
  }
});

// These write the time as 20.58, 20:58 and 20 h 58.
test.each(["da-DK", "en-GB", "fr-CA"])("a day is not found in the time in %s", (locale) => {
  const time = toRow(replay({ date: "2026-12-05 20-58-20" }), locale);
  const day = toRow(replay({ date: "2026-12-20 21-14-00" }), locale);
  expect(search([time, day], "dec 20", locale)).toEqual([day]);
  expect(search([time, day], "dec 5", locale)).toEqual([time]);
});

// They differ in order, separators, digits, letters, calendars and the time.
const locales = `af am ar ar-EG az be bg bn bs ca cs cy da de el en-AU en-CA en-GB en-IN en-US es
  es-MX es-US et eu fa fi fil fr fr-CA fr-CH ga gl gu he hi hr hu hy id is it ja ka kk km kn ko ky
  lo lt lv mk ml mn mr ms my nb ne nl pa pl ps pt-BR pt-PT ro ru si sk sl sq sr sv sw ta te th tr
  uk ur uz vi yo zh-CN zh-TW zu`.split(/\s+/);

test.each(locales)("finds only this day and time as shown in %s", (locale) => {
  // Every month, with days, hours and minutes that are the same numbers.
  const months = Array.from({ length: 12 }, (_, month) => String(month + 1).padStart(2, "0"));
  const dates = months.flatMap((month) =>
    ["05 05-12", "05 20-08", "12 08-14", "12 12-12"].map((time) => `2026-${month}-${time}-00`),
  );
  const all = dates.map((date) => toRow(replay({ date }), locale));
  const format = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(parseDate(date)!);
  for (const [index, row] of all.entries()) {
    const [day, longDay, time] = [
      format(dates[index]!, { dateStyle: "medium" }),
      format(dates[index]!, { dateStyle: "long" }),
      format(dates[index]!, { timeStyle: "short" }),
    ];
    expect(row.details[0]).toBe(`${day}, ${time}`);
    const others = all.filter((other) => other !== row);
    for (const query of [`${day}, ${time}`, `${day} ${time}`, `${longDay} ${time}`]) {
      expect(search(all, query, locale), query).toEqual([row]);
      expect(search(others, query, locale), query).toEqual([]);
    }
  }
});

test.each([
  ["de-DE", "5.12. 21:14"],
  ["de-DE", "5. 21:14"],
  ["da-DK", "5. 21.14"],
  ["cs-CZ", "5.12.2026 21:14"],
])("a time after a period is a word of its own in %s: %j", (locale, query) => {
  const [wanted, ...others] = ["12-05", "12-06", "11-06"].map((day) =>
    toRow(replay({ date: `2026-${day} 21-14-00` }), locale),
  );
  expect(search([wanted!, ...others], query, locale)).toEqual([wanted]);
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

// Without the last period, and with the day and month swapped in another replay.
test.each([
  ["ko-KR", "2026. 12. 5"],
  ["ko-KR", "2026. 12. 5 online"],
  ["ko-KR", "12. 5"],
  ["cs-CZ", "5. 12"],
  ["cs-CZ", "5. 12. 2026"],
  ["cs-CZ", "online 5. 12, 21:14"],
  ["de-DE", "5. 12"],
])("the order of numbers in a date counts in %s: %j", (locale, query) => {
  const [wanted, ...others] = ["12-05", "05-12", "12-12"].map((day) =>
    toRow(replay({ date: `2026-${day} 21-14-00` }), locale),
  );
  expect(search([wanted!, ...others], query, locale)).toEqual([wanted]);
});

test("the month is not taken for the day at the end of a date", () => {
  const [fifth, twelfth] = ["05", "12"].map((day) =>
    toRow(replay({ date: `2026-12-${day} 21-14-00` }), "ko-KR"),
  );
  expect(search([fifth!, twelfth!], "2026. 12. 12", "ko-KR")).toEqual([twelfth]);
  expect(search([fifth!], "2026. 12. 12", "ko-KR")).toEqual([]);
});

test("numbers after a period in a name are found", () => {
  const named = row({ name: "Best of 5. 3 wins" });
  for (const query of ["5. 3", "5. 3 wins", "5. 3 w", "best 3"]) {
    expect(search([named], query, "en-GB"), query).toEqual([named]);
  }
});

// The short form in ar-EG has the day as ٠٥ and the long one as ٥.
test.each([
  ["ar-EG", "ديسمبر ٥"],
  ["ar-EG", "ديسمبر ٠٥"],
  ["ar-EG", "ديسمبر 5"],
  ["ar-EG", "2026-12-05"],
  ["mr", "डिसेंबर ५"],
])("digits of other scripts work the same in %s: %j", (locale, query) => {
  const [fifth, ...others] = ["05", "15", "20"].map((day) =>
    toRow(replay({ date: `2026-12-${day} 09-05-00` }), locale),
  );
  expect(search([fifth!, ...others], query, locale)).toEqual([fifth]);
});

test("a day in other digits is not found in the year", () => {
  const [fifth, twentieth] = ["05", "20"].map((day) =>
    toRow(replay({ date: `2026-12-${day} 09-05-00` }), "ar-EG"),
  );
  expect(search([fifth!, twentieth!], "ديسمبر ٢٠", "ar-EG")).toEqual([twentieth]);
});

test.each(["ARALIK", "aralık", "Aralik"])("finds the Turkish December by %j", (query) => {
  const [december, may] = ["12", "05"].map((month) =>
    toRow(replay({ date: `2026-${month}-20 21-14-00` }), "tr-TR"),
  );
  expect(search([december!, may!], query, "tr-TR")).toEqual([december]);
});

test.each(["ΑΥΓΟΥ", "ΑΥΓΟΥΣ", "αυγους", "ΑΥΓΟΥΣΤ", "Αυγούστου"])(
  "finds the Greek August by %j",
  (query) => {
    const [august, may] = ["08", "05"].map((month) =>
      toRow(replay({ date: `2026-${month}-20 21-14-00` }), "el-GR"),
    );
    expect(search([august!, may!], query, "el-GR")).toEqual([august]);
  },
);

test.each([
  ["en-US", "9:14pm"],
  ["en-US", "dec. 20"],
  ["en-US", "dec. 20 9:14pm"],
  ["fr-CA", "21h14"],
])("finds the day and time in %s by %j too", (locale, query) => {
  const [wanted, ...others] = ["12-20 21-14", "12-05 09-14", "12-05 20-20"].map((time) =>
    toRow(replay({ date: `2026-${time}-00` }), locale),
  );
  expect(search([wanted!, ...others], query, locale)).toEqual([wanted]);
});

test.each([
  ["en-US", "11:14 PM", "2026-12-20 13-14-00", "11:14 pm 1:14 pm"],
  ["fi-FI", "Match 15.12", "2026-12-05 05-12-00", "15.12 5.12.2026 5.12"],
])("a time inside a longer number stays there in %s", (locale, name, date, query) => {
  const named = toRow(replay({ name, date }), locale);
  expect(search([named], query, locale)).toEqual([named]);
});

test("a period is not found where there is none", () => {
  const [with_, without] = ["Mr. X", "Mr X"].map((name) => toRow(replay({ name }), "en-US"));
  expect(search([with_!, without!], ".", "en-US")).toEqual([with_]);
});

test("a search without numbers makes no dates", () => {
  const rows = [toRow(replay(), "en-US")];
  // Nothing else uses this language, so the first date needs a new format.
  const format = vi.spyOn(Intl, "DateTimeFormat");
  try {
    expect(search(rows, "", "nl-BE")).toEqual(rows);
    expect(search(rows, "sovereign", "nl-BE")).toEqual(rows);
    expect(format).not.toHaveBeenCalled();
    search(rows, "20", "nl-BE");
    expect(format).toHaveBeenCalled();
  } finally {
    format.mockRestore();
  }
});

test("keys stay the same in another list, and are unique for replays with the same path", () => {
  const same = { path: "/d/same.replay" };
  const before = [replay(), replay({ ...same, position: 2 }), replay({ ...same, position: 3 })];
  const after = [replay({ path: "/d/new.replay" }), ...before];
  const keys = toRows(before).map((row) => row.key);
  expect(new Set(keys).size).toBe(3);
  expect(toRows(after).map((row) => row.key).slice(1)).toEqual(keys);
});

test("sortRows sorts dates chronologically and keeps undated rows last in both directions", () => {
  const jan = row({ path: "/d/jan.replay", date: "2026-01-20 10-00-00" });
  const dec = row({ path: "/d/dec.replay", date: "2025-12-05 22-00-00" });
  const feb = row({ path: "/d/feb.replay", date: "2026-02-01 08-00-00" });
  const undated = row({ path: "/d/none.replay", date: null });
  const broken = toRow({
    ...replay(),
    ...unknownMatch,
    path: "/d/broken.replay",
    file: "broken.replay",
    status: "unreadable",
    error: "damaged",
    name: null,
    date: null,
    map: null,
    match_type: null,
    blue_score: null,
    blue_score_derived: false,
    orange_score: null,
    orange_score_derived: false,
  });
  const input = [broken, dec, undated, feb, jan];
  expect(sortRows(input, { column: "played", direction: "desc" }).map((r) => r.path)).toEqual([
    "/d/feb.replay", "/d/jan.replay", "/d/dec.replay", "/d/none.replay", "/d/broken.replay",
  ]);
  expect(sortRows(input, { column: "played", direction: "asc" }).map((r) => r.path)).toEqual([
    "/d/dec.replay", "/d/jan.replay", "/d/feb.replay", "/d/none.replay", "/d/broken.replay",
  ]);
});

test("sortRows sorts durations numerically, keeps missing last, and breaks ties newest first", () => {
  const fiveOld = row({ path: "/d/5-old.replay", date: "2026-12-10 10-00-00", length_seconds: 300 });
  const fiveNew = row({ path: "/d/5-new.replay", date: "2026-12-20 10-00-00", length_seconds: 300 });
  const nine59 = row({ path: "/d/959.replay", date: "2026-12-15 10-00-00", length_seconds: 599 });
  const ten00 = row({ path: "/d/1000.replay", date: "2026-12-12 10-00-00", length_seconds: 600 });
  const missing = row({ path: "/d/null.replay", date: null, length_seconds: null });
  const broken = toRow({
    ...replay(),
    ...unknownMatch,
    path: "/d/broken.replay",
    file: "broken.replay",
    status: "unreadable",
    error: "damaged",
    name: null,
    date: null,
    map: null,
    match_type: null,
    blue_score: null,
    blue_score_derived: false,
    orange_score: null,
    orange_score_derived: false,
  });
  const input = [broken, fiveOld, missing, nine59, fiveNew, ten00];
  expect(sortRows(input, { column: "length", direction: "desc" }).map((r) => r.path)).toEqual([
    "/d/1000.replay", "/d/959.replay", "/d/5-new.replay", "/d/5-old.replay", "/d/null.replay", "/d/broken.replay",
  ]);
  expect(sortRows(input, { column: "length", direction: "asc" }).map((r) => r.path)).toEqual([
    "/d/5-new.replay", "/d/5-old.replay", "/d/959.replay", "/d/1000.replay", "/d/null.replay", "/d/broken.replay",
  ]);
});

test("sortRows sorts replay titles naturally with custom names and keeps unreadable files last", () => {
  const g10 = row({ path: "/d/g10.replay", date: "2026-12-10 10-00-00", map: "Stadium_P" });
  const g2 = row({ path: "/d/g2.replay", date: "2026-12-11 10-00-00", map: "Park_P" });
  const accented = row({ path: "/d/acc.replay", date: "2026-12-12 10-00-00", map: "street_p" });
  const broken = toRow({
    ...replay(),
    ...unknownMatch,
    path: "/d/aaa.replay",
    file: "aaa.replay",
    status: "unreadable",
    error: "damaged",
    name: null,
    date: null,
    map: null,
    match_type: null,
    blue_score: null,
    blue_score_derived: false,
    orange_score: null,
    orange_score_derived: false,
  });
  const names = new Map<string, string>([
    ["/d/g10.replay", "Game 10"],
    ["/d/g2.replay", "game 2"],
    ["/d/acc.replay", "Förbidden"],
  ]);
  const titleOf = (r: ReturnType<typeof row>) => names.get(r.path) ?? r.title;
  const input = [broken, g10, accented, g2];
  expect(sortRows(input, { column: "replay", direction: "asc" }, { titleOf }).map((r) => r.path)).toEqual([
    "/d/acc.replay", "/d/g2.replay", "/d/g10.replay", "/d/aaa.replay",
  ]);
  expect(sortRows(input, { column: "replay", direction: "desc" }, { titleOf }).map((r) => r.path)).toEqual([
    "/d/g10.replay", "/d/g2.replay", "/d/acc.replay", "/d/aaa.replay",
  ]);
});

test("sortRows sorts results by outcome and keeps unknown and unreadable rows last", () => {
  const winOld = row({ path: "/d/w-old.replay", date: "2026-12-10 10-00-00" });
  const winNew = row({ path: "/d/w-new.replay", date: "2026-12-20 10-00-00" });
  const loss = row({ path: "/d/loss.replay", date: "2026-12-18 10-00-00" });
  const unknown = row({ path: "/d/unk.replay", date: "2026-12-22 10-00-00" });
  const broken = toRow({
    ...replay(),
    ...unknownMatch,
    path: "/d/broken.replay",
    file: "broken.replay",
    status: "unreadable",
    error: "damaged",
    name: null,
    date: null,
    map: null,
    match_type: null,
    blue_score: null,
    blue_score_derived: false,
    orange_score: null,
    orange_score_derived: false,
  });
  const outcomes = new Map<string, "win" | "loss" | null>([
    ["/d/w-old.replay", "win"],
    ["/d/w-new.replay", "win"],
    ["/d/loss.replay", "loss"],
    ["/d/unk.replay", null],
  ]);
  const outcomeOf = (r: ReturnType<typeof row>) => outcomes.get(r.path) ?? null;
  const input = [broken, unknown, winOld, loss, winNew];
  expect(sortRows(input, { column: "result", direction: "desc" }, { outcomeOf }).map((r) => r.path)).toEqual([
    "/d/w-new.replay", "/d/w-old.replay", "/d/loss.replay", "/d/unk.replay", "/d/broken.replay",
  ]);
  expect(sortRows(input, { column: "result", direction: "asc" }, { outcomeOf }).map((r) => r.path)).toEqual([
    "/d/loss.replay", "/d/w-new.replay", "/d/w-old.replay", "/d/unk.replay", "/d/broken.replay",
  ]);
});
