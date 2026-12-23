import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

// One of these keeps the whole window blank in the web view of an older macOS, because
// WebKit only reads them since Safari 16.4, and Vite doesn't replace them.
test("the window has no lookbehind in regular expressions", () => {
  const sources = readdirSync("src").filter((file) => /\.(ts|vue)$/.test(file));
  expect(sources).toContain("App.vue");
  for (const file of sources) {
    expect(readFileSync(`src/${file}`, "utf8"), file).not.toMatch(/\(\?<[=!]/);
  }
});
