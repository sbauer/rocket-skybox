import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, expect, test } from "vitest";
import { chooseReplayFolder, listReplays, openListedReplay, replayFolder, resetReplayFolder, type LibraryError } from "./library";

afterEach(clearMocks);

test("the commands get what the app expects, and nothing else", async () => {
  const calls: [string, unknown][] = [];
  const library = { directory: "/d", replays: [] };
  const answers = new Map<string, unknown>([
    ["list_replays", library],
    ["replay_folder", "/d"],
    ["choose_replay_folder", true],
    ["reset_replay_folder", true],
    ["open_listed_replay", null],
  ]);
  mockIPC((command, payload) => {
    calls.push([command, payload]);
    return answers.get(command);
  });
  expect(await listReplays()).toEqual(library);
  expect(await replayFolder()).toBe("/d");
  expect(await chooseReplayFolder()).toBe(true);
  expect(await resetReplayFolder()).toBe(true);
  await openListedReplay("/d/a.replay");
  expect(calls).toEqual([
    ["list_replays", {}],
    ["replay_folder", {}],
    ["choose_replay_folder", {}],
    ["reset_replay_folder", {}],
    ["open_listed_replay", { path: "/d/a.replay" }],
  ]);
});

test("errors reach the caller unchanged", async () => {
  const error: LibraryError = { kind: "folder", message: "<b>none</b>" };
  mockIPC(() => {
    throw error;
  });
  await expect(listReplays()).rejects.toEqual(error);
});
