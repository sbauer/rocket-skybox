// Guards the safety rules in AGENTS.md that are settings rather than code.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("the content security policy has no remote or unsafe sources", async () => {
  const { app } = JSON.parse(await read("src-tauri/tauri.conf.json"));
  assert.equal(app.security.devCsp, undefined);
  const policy = new Map(
    app.security.csp.split(";").map((directive) => {
      const [name, ...sources] = directive.trim().split(/\s+/);
      return [name, sources];
    }),
  );
  assert.deepEqual(policy.get("default-src"), ["'none'"]);
  // ipc: and http://ipc.localhost are how the window reaches the app itself.
  const local = ["'none'", "'self'", "ipc:", "http://ipc.localhost"];
  for (const [name, sources] of policy) {
    for (const source of sources) {
      assert.ok(local.includes(source), `${name} allows ${source}`);
    }
  }
});

test("the window has only the permissions the app uses", async () => {
  const { app } = JSON.parse(await read("src-tauri/tauri.conf.json"));
  assert.deepEqual(app.security.capabilities, ["main"]);
  const capability = JSON.parse(await read("src-tauri/capabilities/main.json"));
  assert.equal(capability.remote, undefined);
  assert.deepEqual(capability.windows, ["main"]);
  assert.deepEqual(capability.permissions, ["core:app:allow-version"]);
});
