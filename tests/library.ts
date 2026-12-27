import type { UnreadableReplay } from "../src/library";

export const unknownMatch = {
  replay_id: null,
  recording: null,
  team_size: null,
  length_seconds: null,
  winner: null,
  winner_derived: false,
  forfeit: null,
  saved_by: null,
  saved_by_team: null,
  saved_by_team_derived: false,
  players: [],
} satisfies Partial<UnreadableReplay>;
