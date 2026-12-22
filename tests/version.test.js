import assert from "node:assert/strict";
import test from "node:test";
import { showVersion } from "../ui/version.js";

test("shows the version", async () => {
  const element = {};
  await showVersion(element, async () => "1.2.3");
  assert.equal(element.textContent, "Version 1.2.3");
});

test("shows why the version could not be read", async () => {
  const element = {};
  await showVersion(element, async () => {
    throw new Error("not allowed");
  });
  assert.equal(element.textContent, "The version could not be read: Error: not allowed");
});

test("shows an error when Tauri is missing", async () => {
  const element = {};
  await showVersion(element, () => undefined.app);
  assert.match(element.textContent, /^The version could not be read: TypeError/);
});
