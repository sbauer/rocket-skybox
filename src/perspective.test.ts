import { afterEach, expect, test } from "vitest";
import type { LibraryPlayer, LibraryReplay, ReadableReplay } from "./library";
import {
  isValidViewer,
  loadViewer,
  perspective,
  playersIn,
  SAVER_VIEWER,
  saveViewer,
  sessionSummary,
} from "./perspective";
import { toRow } from "./replays";
import { unknownMatch } from "../tests/library";

afterEach(() => localStorage.clear());

function player(fields: Partial<LibraryPlayer> = {}): LibraryPlayer {
  return {
    id: null,
    name: null,
    team: null,
    score: null,
    goals: null,
    assists: null,
    saves: null,
    shots: null,
    is_bot: false,
    ...fields,
  };
}

function row(fields: Partial<ReadableReplay> = {}) {
  const replay: LibraryReplay = {
    ...unknownMatch,
    position: 1,
    path: "/d/a.replay",
    file: "a.replay",
    modified: null,
    status: "ok",
    error: null,
    name: null,
    date: "2026-12-20 21-14-00",
    map: "street_p",
    match_type: "Online",
    blue_score: 3,
    blue_score_derived: false,
    orange_score: 2,
    orange_score_derived: false,
    ...fields,
  };
  return toRow(replay, "en-GB");
}

test("playersIn ranks frequent non-bot savers first and disambiguates shared names", () => {
  const sky = player({ id: "a:sky", name: "Sky", team: 0 });
  const alex1 = player({ id: "a:alex1", name: "Alex", team: 0 });
  const alex2 = player({ id: "a:alex2", name: "Alex", team: 1 });
  const nova = player({ id: "a:nova", name: "Nova", team: 1 });
  const bot = player({ id: "a:bot", name: "Bot", team: 1, is_bot: true });
  const nameless = player({ id: null, name: "Ghost", team: 0 });

  const options = playersIn([
    row({ saved_by: "Nova", saved_by_team: 1, players: [sky, alex1, nova, bot, nameless] }),
    row({ saved_by: "Nova", saved_by_team: 1, players: [sky, alex2, nova] }),
    row({ saved_by: "Sky", saved_by_team: 0, players: [sky, alex1] }),
  ]);

  expect(options.map((option) => [option.id, option.label, option.saves, option.games])).toEqual([
    ["a:nova", "Nova", 2, 2],
    ["a:sky", "Sky", 1, 3],
    ["a:alex1", "Alex (1)", 0, 2],
    ["a:alex2", "Alex (2)", 0, 1],
  ]);
});

test("playersIn keeps saver matching ambiguous with ID-less namesakes and orders ties deterministically", () => {
  const alexA = player({ id: "a:001", name: "Alex", team: 0 });
  const alexB = player({ id: "a:002", name: "Alex", team: 0 });
  const alexIdless = player({ id: null, name: "Alex", team: 0 });

  // Ambiguous saved_by between an ID-bearing and ID-less teammate awards no save.
  const ambiguous = playersIn([
    row({ saved_by: "Alex", saved_by_team: 0, players: [alexA, alexIdless] }),
  ]);
  expect(ambiguous).toMatchObject([{ id: "a:001", saves: 0, games: 1 }]);

  // Tied name/saves/games disambiguate identically regardless of replay list order.
  const firstOrder = playersIn([
    row({ path: "/d/1.replay", players: [alexB] }),
    row({ path: "/d/2.replay", players: [alexA] }),
  ]);
  const reversedOrder = playersIn([
    row({ path: "/d/2.replay", players: [alexA] }),
    row({ path: "/d/1.replay", players: [alexB] }),
  ]);
  expect(firstOrder.map((option) => [option.id, option.label])).toEqual([
    ["a:001", "Alex (1)"],
    ["a:002", "Alex (2)"],
  ]);
  expect(reversedOrder.map((option) => [option.id, option.label])).toEqual(
    firstOrder.map((option) => [option.id, option.label]),
  );

  // Generated disambiguation labels never collide with an existing player's real name.
  const realAlex1 = player({ id: "a:003", name: "Alex (1)", team: 1 });
  const collided = playersIn([row({ players: [alexA, alexB, realAlex1] })]);
  expect(collided.map((option) => [option.id, option.label])).toEqual([
    ["a:001", "Alex (2)"],
    ["a:002", "Alex (3)"],
    ["a:003", "Alex (1)"],
  ]);
});

test("truncated damaged rosters stay unknown for player perspectives", () => {
  const sky = player({ id: "a:sky", name: "Sky", team: 0 });
  const padding = Array.from({ length: 32 }, (_, i) =>
    player({ id: `a:p${i}`, name: `Pilot${i}`, team: i % 2 }),
  );
  const conflictAfterCap = player({ id: "a:sky", name: "Sky", team: 1 });
  const damaged = row({
    winner: 0,
    players: [sky, ...padding, conflictAfterCap],
  });
  expect(damaged.rosterTruncated).toBe(true);
  expect(perspective(damaged, "a:sky")).toEqual({ side: null, outcome: null, label: "" });
});

test("perspective derives Blue and Orange outcomes without trusting roster order or saver", () => {
  const skyBlue = player({ id: "a:sky", name: "Sky", team: 0 });
  const novaOrange = player({ id: "a:nova", name: "Nova", team: 1 });
  const blueWin = row({
    winner: 0,
    saved_by: "Nova",
    saved_by_team: 1,
    // Nova is listed first, but is on Orange while Sky is on Blue.
    players: [novaOrange, skyBlue],
  });
  const orangeWin = row({
    winner: 1,
    blue_score: 1,
    orange_score: 4,
    saved_by: "Sky",
    saved_by_team: 0,
    players: [skyBlue, novaOrange],
  });

  expect(perspective(blueWin, "")).toEqual({ side: null, outcome: null, label: "" });
  expect(perspective(blueWin, "a:sky")).toEqual({ side: 0, outcome: "win", label: "Win" });
  expect(perspective(blueWin, "a:nova")).toEqual({ side: 1, outcome: "loss", label: "Loss" });
  expect(perspective(blueWin, SAVER_VIEWER)).toEqual({
    side: 1,
    outcome: "loss",
    label: "Saver: loss",
  });

  expect(perspective(orangeWin, "a:nova")).toEqual({ side: 1, outcome: "win", label: "Win" });
  expect(perspective(orangeWin, "a:sky")).toEqual({ side: 0, outcome: "loss", label: "Loss" });
  expect(perspective(orangeWin, SAVER_VIEWER)).toEqual({
    side: 0,
    outcome: "loss",
    label: "Saver: loss",
  });
});

test("missing players, conflicting duplicate teams and unknown winners stay unknown; same-team duplicates resolve", () => {
  const sky = player({ id: "a:sky", name: "Sky", team: 0 });
  const skyGuest = player({ id: "a:sky", name: "Sky (2)", team: 0 });
  const skyOtherTeam = player({ id: "a:sky", name: "Sky", team: 1 });
  const skyUnknownTeam = player({ id: "a:sky", name: "Sky", team: null });
  const unassigned = player({ id: "a:mika", name: "Mika", team: null });

  expect(perspective(row({ winner: 0, players: [sky] }), "a:other")).toEqual({
    side: null,
    outcome: null,
    label: "",
  });
  // Split-screen guests sharing an account ID on the same team still have an unambiguous side.
  expect(perspective(row({ winner: 0, players: [sky, skyGuest] }), "a:sky")).toEqual({
    side: 0,
    outcome: "win",
    label: "Win",
  });
  // Conflicting teams or any missing team among matching entries stays unknown.
  expect(perspective(row({ winner: 0, players: [sky, skyOtherTeam] }), "a:sky")).toEqual({
    side: null,
    outcome: null,
    label: "",
  });
  expect(perspective(row({ winner: 0, players: [sky, skyUnknownTeam] }), "a:sky")).toEqual({
    side: null,
    outcome: null,
    label: "",
  });
  expect(perspective(row({ winner: 0, players: [unassigned] }), "a:mika")).toEqual({
    side: null,
    outcome: null,
    label: "",
  });
  expect(perspective(row({ winner: null, players: [sky] }), "a:sky")).toEqual({
    side: 0,
    outcome: null,
    label: "",
  });
});

test("sessionSummary counts only decided games for the active perspective", () => {
  const sky0 = player({ id: "a:sky", name: "Sky", team: 0 });
  const sky1 = player({ id: "a:sky", name: "Sky", team: 1 });
  const group = [
    row({ winner: 0, saved_by_team: 0, players: [sky0] }),
    row({ winner: 1, saved_by_team: 0, players: [sky1] }),
    row({ winner: 0, saved_by_team: 1, players: [sky1] }),
    row({ winner: null, saved_by_team: 0, players: [sky0] }),
  ];

  expect(sessionSummary(group, "")).toBe("");
  expect(sessionSummary(group, "a:sky")).toBe("2W · 1L");
  expect(sessionSummary(group, SAVER_VIEWER)).toBe("Saver: 1W · 2L");
  expect(sessionSummary([row({ winner: null, players: [sky0] })], "a:sky")).toBe("");
});

test("id-less players sharing a name across matches are never merged and stay unknown", () => {
  const alexAccount = player({ id: "a:alex", name: "Alex", team: 0 });
  const idlessBlue = player({ id: null, name: "Alex", team: 0 });
  const idlessOrange = player({ id: null, name: "Alex", team: 1 });
  const firstIdless = row({ path: "/d/1.replay", winner: 0, players: [idlessBlue] });
  const secondIdless = row({ path: "/d/2.replay", winner: 1, players: [idlessOrange] });
  const identified = row({ path: "/d/3.replay", winner: 0, players: [alexAccount] });

  expect(playersIn([firstIdless, secondIdless])).toEqual([]);
  expect(playersIn([firstIdless, secondIdless, identified]).map((option) => option.id)).toEqual([
    "a:alex",
  ]);
  expect(perspective(firstIdless, "a:alex")).toEqual({ side: null, outcome: null, label: "" });
  expect(perspective(secondIdless, "a:alex")).toEqual({ side: null, outcome: null, label: "" });
  expect(perspective(identified, "a:alex")).toEqual({ side: 0, outcome: "win", label: "Win" });
});

test("persists opaque viewer keys and ignores invalid stored values", () => {
  expect(loadViewer()).toEqual({ id: "", label: "" });
  saveViewer("a:0123456789abcdef0123456789abcdef", "Sky");
  expect(loadViewer()).toEqual({
    id: "a:0123456789abcdef0123456789abcdef",
    label: "Sky",
  });
  saveViewer(SAVER_VIEWER, "ignored");
  expect(loadViewer()).toEqual({ id: SAVER_VIEWER, label: "" });
  saveViewer("", "");
  expect(loadViewer()).toEqual({ id: "", label: "" });

  localStorage.setItem("viewer", "raw-invalid-id");
  expect(isValidViewer("raw-invalid-id")).toBe(false);
  expect(loadViewer()).toEqual({ id: "", label: "" });
});
