export interface Replay {
  date: string;
  map: string;
  mode: string;
  size: string;
  seconds?: number;
  blue?: number;
  orange?: number;
  result?: "Win" | "Loss";
  finish?: "Overtime" | "Forfeit";
  teams?: string[][];
  unreadable?: boolean;
  favorite?: boolean;
  name?: string;
  tags?: string[];
  note?: string;
}

export function samples(): Replay[] {
  return [
    {
      date: "2026-12-26T21:48", map: "DFH Stadium", mode: "Online", size: "2v2",
      seconds: 372, blue: 3, orange: 2, result: "Win", finish: "Overtime",
      teams: [["You", "Alex"], ["Nova", "Pixel"]], favorite: true, name: "Great comeback",
      tags: ["Review"], note: "Watch Alex’s pass before the overtime winner.",
    },
    {
      date: "2026-12-26T21:39", map: "Mannfield", mode: "Online", size: "2v2",
      seconds: 331, blue: 1, orange: 4, result: "Loss", teams: [["You", "Alex"], ["Comet", "Juno"]],
    },
    {
      date: "2026-12-26T21:30", map: "Urban Central", mode: "Online", size: "2v2",
      seconds: 167, blue: 5, orange: 0, result: "Win", finish: "Forfeit",
      teams: [["You", "Alex"], ["Orbit", "Zed"]],
    },
    {
      date: "2026-12-24T18:05", map: "Champions Field", mode: "Private", size: "3v3",
      seconds: 440, blue: 2, orange: 3, result: "Loss", tags: ["Scrim"],
      teams: [["You", "Alex", "Mika"], ["Nova", "Juno", "Rex"]],
    },
    {
      date: "2026-12-24T17:53", map: "Beckwith Park", mode: "Private", size: "3v3",
      seconds: 343, blue: 3, orange: 1, result: "Win", tags: ["Scrim"],
      teams: [["You", "Mika", "Rex"], ["Orbit", "Juno", "Zed"]],
    },
    {
      date: "2026-12-24T17:41", map: "Forbidden Temple", mode: "Private", size: "3v3",
      seconds: 324, blue: 1, orange: 2, result: "Loss", tags: ["Scrim"], favorite: true,
      teams: [["You", "Rex", "Mika"], ["Nova", "Comet", "Zed"]],
    },
    { date: "2026-12-21T16:12", map: "new_map_p", mode: "Online", size: "1v1", blue: 2, seconds: 302 },
    { date: "2026-12-20T20:58", map: "", mode: "", size: "", unreadable: true },
    {
      date: "2026-12-19T20:35", map: "Beckwith Park", mode: "Offline", size: "1v1",
      seconds: 321, blue: 4, orange: 1, result: "Win", favorite: true, teams: [["You"], ["木星 · Bot"]],
    },
    {
      date: "2026-12-19T20:25", map: "Aquadome", mode: "Online", size: "2v2",
      seconds: 358, blue: 4, orange: 3, result: "Win", teams: [["You", "小さな流れ星"], ["Rex", "أفق"]],
    },
    {
      date: "2026-12-19T20:16", map: "Utopia Coliseum", mode: "Online", size: "2v2",
      seconds: 330, blue: 0, orange: 2, result: "Loss", teams: [["You", "Mika"], ["Comet", "Orbit"]],
    },
    { date: "2026-12-18T09:10", map: "Mannfield", mode: "Training", size: "", seconds: 90 },
  ];
}

export function olderMatches() {
  const examples = samples().slice(0, 6);
  return Array.from({ length: 500 - samples().length }, (_, i) => {
    const date = new Date(Date.UTC(2026, 11, 17 - Math.floor(i / 6), 21, 50 - (i % 6) * 10));
    return { ...examples[i % 6]!, date: date.toISOString().slice(0, 16), name: "", note: "", favorite: false };
  });
}

export const day = (r: Replay) => r.date.slice(0, 10);
export const time = (r: Replay) => r.date.slice(11);
export const title = (r: Replay) => r.unreadable ? "Unreadable replay" : r.map;
export const length = (seconds?: number) =>
  seconds == null ? "—" : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
export function label(r: Replay, full = false) {
  return new Date(r.date).toLocaleDateString("en-US", {
    weekday: full ? "long" : undefined, month: full ? "long" : "short", day: "numeric",
  });
}

export function sessions(replays: Replay[]) {
  const groups: Replay[][] = [];
  for (const r of replays) {
    const group = groups.at(-1);
    if (group && Date.parse(group.at(-1)!.date) - Date.parse(r.date) < 3_600_000) group.push(r);
    else groups.push([r]);
  }
  return groups;
}

// Fixture-only event times, in elapsed replay seconds.
export function goals(r: Replay) {
  if (!r.teams || !r.seconds || r.blue == null || r.orange == null) return [];
  const order = r.finish === "Overtime"
    ? [1, 1, 0, 0, 0]
    : [...Array<number>(r.blue).fill(0), ...Array<number>(r.orange).fill(1)];
  const tally = [0, 0];
  return order.map((team, i) => {
    const names = r.teams![team]!;
    const scorer = names[tally[team]! % names.length]!;
    tally[team]!++;
    const at = r.finish === "Overtime" ? [42, 118, 194, 283, 369][i]!
      : Math.floor(r.seconds! * (i + 1) / (order.length + 1));
    return { team, scorer, at, score: tally.join(" – ") };
  });
}
