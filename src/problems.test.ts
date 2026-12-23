import { expect, test } from "vitest";
import { explain } from "./problems";

const folder = (message: string) => explain({ kind: "folder", message });

test("a newer list is no problem", () => {
  expect(explain({ kind: "outdated", message: "A newer list was started" })).toBeNull();
});

// These are messages of the pinned `rocket`.
test.each([
  "rocket: no replay library detected; specify --dir or ROCKET_REPLAY_DIR with your TAGame/Demos directory",
  'rocket: multiple replay libraries detected: ["/a/Demos" "/b/Demos"]; choose one with --dir or ROCKET_REPLAY_DIR',
  'rocket: read replay directory "/a": open /a: no such file or directory; use --dir or ROCKET_REPLAY_DIR',
])("folder problems don't mention the options of rocket: %s", (message) => {
  const problem = folder(message)!;
  expect(problem.folder).toBe(true);
  expect(problem.message).not.toMatch(/--dir|ROCKET_REPLAY_DIR|rocket:/);
});

test("folder problems name the folders", () => {
  const several = folder(
    String.raw`rocket: multiple replay libraries detected: ["C:\\a b\\Demos" "D:\\Demos"]; choose one with --dir or ROCKET_REPLAY_DIR`,
  );
  expect(several?.message).toContain(String.raw`"C:\a b\Demos"` + "\n" + String.raw`"D:\Demos"`);
  const gone = folder(
    'rocket: read replay directory "/a": open /a: no such file or directory; use --dir or ROCKET_REPLAY_DIR',
  );
  expect(gone?.message).toMatch(/\nread replay directory "\/a": open \/a: no such file or directory$/);
  const network = folder(
    String.raw`rocket: read replay directory "\\\\nas\\Demos": open \\nas\Demos: not found; use --dir or ROCKET_REPLAY_DIR`,
  );
  expect(network?.message).toContain(String.raw`"\\nas\Demos": open \\nas\Demos: not found`);
  const settings = folder("The remembered folder could not be read: it has no full path");
  expect(settings?.message).toContain("it has no full path");
});

test.each([
  [{ kind: "other", message: "rocket was stopped" }, "rocket was stopped"],
  ["list_replays not allowed", "list_replays not allowed"],
  [null, "null"],
])("choosing a folder doesn't help with other problems: %j", (error, message) => {
  expect(explain(error)).toMatchObject({ message, folder: false });
});
