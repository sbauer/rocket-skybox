// Guards the safety rules in AGENTS.md that are settings rather than code.
import { expect, test } from "vitest";
import capability from "../src-tauri/capabilities/main.json";
import config from "../src-tauri/tauri.conf.json";
import nightly from "../src-tauri/tauri.nightly.conf.json";

const { security } = config.app;

test("the content security policy has no remote or unsafe sources", () => {
  const policy = new Map(
    security.csp.split(";").map((directive): [string, string[]] => {
      const [name = "", ...sources] = directive.trim().split(/\s+/);
      return [name, sources];
    }),
  );
  expect(policy.get("default-src")).toEqual(["'none'"]);
  // ipc: and http://ipc.localhost are how the window reaches the app itself.
  const local = ["'none'", "'self'", "ipc:", "http://ipc.localhost"];
  // Only frames may show the match page, which has its own address.
  expect(policy.get("frame-src")).toEqual(["match:", "http://match.localhost"]);
  policy.delete("frame-src");
  for (const [name, sources] of policy) {
    for (const source of sources) {
      expect(local, `${name} allows ${source}`).toContain(source);
    }
  }
});

test("the window has only the permissions the app uses", () => {
  expect(security.capabilities).toEqual(["main"]);
  expect(capability).not.toHaveProperty("remote");
  expect(capability.windows).toEqual(["main"]);
  expect(capability.permissions).toEqual([
    "core:app:allow-version",
    // To hear about a dropped file. The command that opens it takes no path.
    "core:event:allow-listen",
    // After the last changes to stars and notes are saved.
    "core:window:allow-destroy",
    "allow-open-replay",
    "allow-open-dropped-replay",
    // These take no folder, and no path that is not in the library's list.
    "allow-list-replays",
    "allow-replay-folder",
    "allow-choose-replay-folder",
    "allow-reset-replay-folder",
    "allow-open-listed-replay",
    "allow-move-replay",
    "allow-list-edits",
    "allow-edit-recording",
  ]);
});

test("the nightly differs only in its name and the folder of its data", () => {
  const { $schema: _, ...changes } = nightly;
  expect(Object.keys(changes).sort()).toEqual(["identifier", "productName"]);
  expect(nightly.identifier).not.toBe(config.identifier);
  expect(nightly.productName).not.toBe(config.productName);
});
