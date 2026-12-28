import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { LIMITS } from "./recordings";

it("has the limits of the app", () => {
  const store = readFileSync("src-tauri/src/store.rs", "utf8");
  const limit = (name: string) =>
    Number(new RegExp(`const ${name}: usize = ([\\d_]+);`).exec(store)?.[1]?.replaceAll("_", ""));
  expect(LIMITS).toEqual({
    note: limit("MAX_NOTE"),
    name: limit("MAX_NAME"),
    tag: limit("MAX_TAG"),
    tags: limit("MAX_TAGS"),
  });
});
