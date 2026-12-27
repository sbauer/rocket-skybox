export interface Player {
  id: string;
  name: string;
  bot?: boolean;
}

const sky = { id: "sky", name: "Sky" };
const alex = { id: "alex", name: "Alex" };
const nova = { id: "nova", name: "Nova" };
const pixel = { id: "pixel", name: "Pixel" };
const comet = { id: "comet", name: "Comet" };
const juno = { id: "juno", name: "Juno" };
const orbit = { id: "orbit", name: "Orbit" };
const zed = { id: "zed", name: "Zed" };
const mika = { id: "mika", name: "Mika" };
const rex = { id: "rex", name: "Rex" };
const meteor = { id: "meteor", name: "小さな流れ星" };
const horizon = { id: "horizon", name: "أفق" };

export interface Replay {
  date: string;
  map: string;
  mode: string;
  size: string;
  seconds?: number;
  blue?: number;
  orange?: number;
  savedBy?: string;
  finish?: "Overtime" | "Forfeit";
  teams?: [Player[], Player[]];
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
      seconds: 372, blue: 3, orange: 2, finish: "Overtime", savedBy: "Nova",
      teams: [[sky, alex], [nova, pixel]], favorite: true, name: "Great comeback",
      tags: ["Review"], note: "Watch Alex’s pass before the overtime winner.",
    },
    {
      date: "2026-12-26T21:39", map: "Mannfield", mode: "Online", size: "2v2",
      seconds: 331, blue: 1, orange: 4, teams: [[alex, sky], [comet, juno]],
    },
    {
      date: "2026-12-26T21:30", map: "Urban Central", mode: "Online", size: "2v2",
      seconds: 167, blue: 5, orange: 0, finish: "Forfeit",
      teams: [[sky, alex], [orbit, zed]],
    },
    {
      date: "2026-12-24T18:05", map: "Champions Field", mode: "Private", size: "3v3",
      seconds: 440, blue: 2, orange: 3, tags: ["Scrim"],
      teams: [[mika, sky, alex], [nova, juno, rex]],
    },
    {
      date: "2026-12-24T17:53", map: "Beckwith Park", mode: "Private", size: "3v3",
      seconds: 343, blue: 3, orange: 1, tags: ["Scrim"],
      teams: [[sky, mika, rex], [alex, juno, zed]],
    },
    {
      date: "2026-12-24T17:41", map: "Forbidden Temple", mode: "Private", size: "3v3",
      seconds: 324, blue: 1, orange: 2, tags: ["Scrim"], favorite: true,
      teams: [[nova, comet, zed], [rex, mika, sky]],
    },
    {
      date: "2026-12-23T19:02", map: "Aquadome", mode: "Private", size: "2v2",
      teams: [[nova, pixel], [alex, sky]], seconds: 220,
    },
    { date: "2026-12-21T16:12", map: "new_map_p", mode: "Online", size: "1v1", blue: 2, seconds: 302 },
    { date: "2026-12-20T20:58", map: "", mode: "", size: "", unreadable: true },
    {
      date: "2026-12-19T20:35", map: "Beckwith Park", mode: "Offline", size: "1v1",
      seconds: 321, blue: 4, orange: 1, favorite: true, teams: [[sky], [{ id: "bot", name: "木星 · Bot", bot: true }]],
    },
    {
      date: "2026-12-19T20:25", map: "Aquadome", mode: "Online", size: "2v2",
      seconds: 358, blue: 4, orange: 3, teams: [[sky, meteor], [rex, horizon]],
    },
    {
      date: "2026-12-19T20:16", map: "Utopia Coliseum", mode: "Online", size: "2v2",
      seconds: 330, blue: 0, orange: 2, teams: [[sky, mika], [comet, orbit]],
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
    const player = names[tally[team]! % names.length]!;
    tally[team]!++;
    const at = r.finish === "Overtime" ? [42, 118, 194, 283, 369][i]!
      : Math.floor(r.seconds! * (i + 1) / (order.length + 1));
    return { team, scorer: player.name, scorerId: player.id, at, score: tally.join(" – ") };
  });
}
