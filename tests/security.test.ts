// Guards the safety rules in AGENTS.md that are settings rather than code.
import { expect, test } from "vitest";
import capability from "../src-tauri/capabilities/main.json";
import config from "../src-tauri/tauri.conf.json";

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
  expect(capability.permissions).toEqual(["core:app:allow-version"]);
});
