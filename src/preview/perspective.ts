import type { Player, Replay } from "./replays";

export function playersIn(rows: Replay[]) {
  const players = new Map<string, Player>();
  for (const r of rows) {
    for (const player of r.teams?.flat() ?? []) {
      if (!player.bot) players.set(player.id, player);
    }
  }
  const all = [...players.values()];
  return all.map(player => {
    const namesakes = all.filter(p => p.name === player.name);
    const label = namesakes.length > 1 ? `${player.name} (${namesakes.indexOf(player) + 1})` : player.name;
    return { ...player, label };
  });
}

export function perspective(r: Replay, viewer: string) {
  const teams = r.teams;
  if (!teams || !viewer || teams.flat().filter(p => p.id === viewer).length !== 1) {
    return { side: null, result: null, teammates: [] };
  }
  const side = teams[0].some(p => p.id === viewer) ? 0 : 1;
  const teammates = teams[side].filter(p => p.id !== viewer);
  const { blue, orange } = r;
  const winner = blue == null || orange == null || blue === orange ? null : blue > orange ? 0 : 1;
  const result = winner === null ? null : winner === side ? "Win" : "Loss";
  return { side, result, teammates };
}

export function records(rows: Replay[], viewer: string) {
  const totals = new Map<string, { wins: number; losses: number; matches: Set<Replay> }>();
  for (const r of rows) {
    const { result, teammates } = perspective(r, viewer);
    if (!result) continue;
    for (const p of teammates) {
      if (p.bot) continue;
      const record = totals.get(p.id) ?? { wins: 0, losses: 0, matches: new Set<Replay>() };
      if (record.matches.has(r)) continue;
      record.matches.add(r);
      if (result === "Win") record.wins++;
      else record.losses++;
      totals.set(p.id, record);
    }
  }
  return [...totals].sort(([, a], [, b]) => b.matches.size - a.matches.size);
}
