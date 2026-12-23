import { expect, test } from "vitest";
import { mapName } from "./maps";

test.each([
  ["street_p", "Sovereign Heights"],
  ["Stadium_P", "DFH Stadium"],
  // Replays have both of these.
  ["CHN_Stadium_P", "Forbidden Temple"],
  ["chn_stadium_P", "Forbidden Temple"],
  ["Haunted_TrainStation_P", "Urban Central (Haunted)"],
  // Unknown ones stay as they are.
  ["New_Arena_P", "New_Arena_P"],
  ["constructor", "constructor"],
  ["<b>street_p</b>", "<b>street_p</b>"],
])("%s is %s", (internal, name) => {
  expect(mapName(internal)).toBe(name);
});
