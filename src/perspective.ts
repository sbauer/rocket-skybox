// Player perspective logic shared across results, session totals, filters and details.
// All player names come from replay files, so show them only as text.
import type { Row } from "./replays";

/** Explicit perspective using whoever saved each replay rather than a chosen player. */
export const SAVER_VIEWER = "saver";

export type Team = 0 | 1;
export type Outcome = "win" | "loss";
export type ResultFilter = "" | "Win" | "Loss" | "Unknown";

export interface ViewerOption {
  id: string;
  name: string;
  label: string;
  saves: number;
  games: number;
}

export interface MatchPerspective {
  side: Team | null;
  outcome: Outcome | null;
  label: string;
}

const VIEWER_KEY = "viewer";
const VIEWER_LABEL_KEY = "viewer-label";

/** Non-bot identifiable players across the library, ranking frequent savers first. */
export function playersIn(rows: Row[]): ViewerOption[] {
  const byId = new Map<string, { name: string; saves: number; games: number }>();
  for (const row of rows) {
    if (!row.readable) continue;
    const seen = new Set<string>();
    const saverMatches = row.savedBy
      ? row.players.filter(
          (player) =>
            !player.bot &&
            player.name === row.savedBy &&
            (row.savedByTeam === null || player.team === row.savedByTeam),
        )
      : [];
    const saverId = saverMatches.length === 1 ? saverMatches[0]!.id : null;
    for (const player of row.players) {
      if (player.bot || player.id === null || seen.has(player.id)) continue;
      seen.add(player.id);
      const name = player.name || "Unnamed";
      const existing = byId.get(player.id);
      if (existing) {
        if (existing.name === "Unnamed" && name !== "Unnamed") existing.name = name;
        existing.games += 1;
        if (player.id === saverId) existing.saves += 1;
      } else {
        byId.set(player.id, { name, saves: player.id === saverId ? 1 : 0, games: 1 });
      }
    }
  }
  const ranked = [...byId.entries()]
    .map(([id, info]) => ({ id, ...info }))
    .sort(
      (a, b) =>
        b.saves - a.saves ||
        b.games - a.games ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
  const counts = new Map<string, number>();
  for (const item of ranked) counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  const usedLabels = new Set(ranked.map((item) => item.name));
  const nextIndex = new Map<string, number>();
  return ranked.map((item) => {
    if ((counts.get(item.name) ?? 0) <= 1) return { ...item, label: item.name };
    let index = (nextIndex.get(item.name) ?? 0) + 1;
    let label = `${item.name} (${index})`;
    while (usedLabels.has(label)) {
      index += 1;
      label = `${item.name} (${index})`;
    }
    nextIndex.set(item.name, index);
    usedLabels.add(label);
    return { ...item, label };
  });
}

/**
 * Derives the viewer's team and win/loss outcome for one replay.
 * Missing, ambiguous, truncated or undecided matches stay unknown rather than loss.
 */
export function perspective(row: Row, viewer: string): MatchPerspective {
  if (!row.readable || !viewer) return { side: null, outcome: null, label: "" };
  if (viewer === SAVER_VIEWER) {
    const side = row.savedByTeam;
    const outcome =
      side === null || row.winner === null ? null : row.winner === side ? "win" : "loss";
    const label = outcome === "win" ? "Saver: win" : outcome === "loss" ? "Saver: loss" : "";
    return { side, outcome, label };
  }
  if (row.rosterTruncated) return { side: null, outcome: null, label: "" };
  const matches = row.players.filter((player) => !player.bot && player.id === viewer);
  if (matches.length === 0) return { side: null, outcome: null, label: "" };
  const teams = new Set<Team>();
  for (const match of matches) {
    if (match.team !== 0 && match.team !== 1) return { side: null, outcome: null, label: "" };
    teams.add(match.team);
  }
  if (teams.size !== 1) return { side: null, outcome: null, label: "" };
  const side = [...teams][0]!;
  const outcome = row.winner === null ? null : row.winner === side ? "win" : "loss";
  const label = outcome === "win" ? "Win" : outcome === "loss" ? "Loss" : "";
  return { side, outcome, label };
}

interface TeammateRecord {
  id: string;
  label: string;
  wins: number;
  losses: number;
  matches: Row[];
}

/** Count the same filtered rows that opening a record will show. */
export function teammateRecords(
  rows: Row[],
  viewer: string,
  players: ViewerOption[],
  views: ReadonlyMap<string, MatchPerspective>,
): TeammateRecord[] {
  if (!viewer || viewer === SAVER_VIEWER) return [];
  const totals = new Map<string, TeammateRecord>();
  for (const row of rows) {
    const view = views.get(row.key);
    if (!view?.outcome || view.side === null) continue;
    // A repeated ID is only a teammate if every slot agrees on the side.
    const excluded = new Set<string>([viewer]);
    for (const player of row.players) {
      if (!player.bot && player.id && player.team !== view.side) excluded.add(player.id);
    }
    for (const { id, bot } of row.players) {
      if (bot || !id || excluded.has(id)) continue;
      excluded.add(id);
      let record = totals.get(id);
      if (!record) {
        record = { id, label: "", wins: 0, losses: 0, matches: [] };
        totals.set(id, record);
      }
      record.matches.push(row);
      if (view.outcome === "win") record.wins++;
      else record.losses++;
    }
  }
  // Keep the viewer menu's disambiguation even if a filter hides a namesake.
  for (const player of players) {
    const record = totals.get(player.id);
    if (record) record.label = player.label;
  }
  return [...totals.values()].sort(
    (a, b) =>
      b.matches.length - a.matches.length ||
      b.wins - a.wins ||
      a.label.localeCompare(b.label) ||
      a.id.localeCompare(b.id),
  );
}

/** Session win/loss tally for the chosen perspective, or empty when none are decided. */
export function sessionSummary(
  group: Row[],
  viewer: string,
  views?: ReadonlyMap<string, MatchPerspective>,
): string {
  if (!viewer) return "";
  let wins = 0;
  let losses = 0;
  for (const row of group) {
    const { outcome } = views?.get(row.key) ?? perspective(row, viewer);
    if (outcome === "win") wins += 1;
    else if (outcome === "loss") losses += 1;
  }
  if (wins === 0 && losses === 0) return "";
  const tally = `${wins}W · ${losses}L`;
  return viewer === SAVER_VIEWER ? `Saver: ${tally}` : tally;
}

export function isValidViewer(value: string): boolean {
  return value === "" || value === SAVER_VIEWER || /^a:[0-9a-zA-Z_-]{1,64}$/.test(value);
}

/** Loads the remembered opaque viewer key and display label from window storage. */
export function loadViewer(): { id: string; label: string } {
  const id = localStorage.getItem(VIEWER_KEY) ?? "";
  if (!isValidViewer(id)) return { id: "", label: "" };
  const label =
    id && id !== SAVER_VIEWER ? (localStorage.getItem(VIEWER_LABEL_KEY) ?? "") : "";
  return { id, label };
}

/** Remembers the chosen opaque viewer key locally without storing raw account IDs. */
export function saveViewer(id: string, label: string): void {
  if (!id || !isValidViewer(id)) {
    localStorage.removeItem(VIEWER_KEY);
    localStorage.removeItem(VIEWER_LABEL_KEY);
    return;
  }
  localStorage.setItem(VIEWER_KEY, id);
  if (id === SAVER_VIEWER || !label) localStorage.removeItem(VIEWER_LABEL_KEY);
  else localStorage.setItem(VIEWER_LABEL_KEY, label);
}
