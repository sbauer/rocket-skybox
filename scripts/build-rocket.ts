// Builds the pinned rocket program for the app. Run it with `npm run rocket`,
// or `npm run rocket -- <target triple>` for another system.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRocket, parseCommit } from "./rocket.ts";

/** The system to build for. Tauri sets the variable when it runs this script. */
function targetTriple(): string {
  return (
    process.argv[2] ??
    process.env.TAURI_ENV_TARGET_TRIPLE ??
    execFileSync("rustc", ["--print", "host-tuple"], { encoding: "utf8" }).trim()
  );
}

try {
  const root = join(import.meta.dirname, "..");
  const commit = parseCommit(readFileSync(join(root, "rocket-cli.commit"), "utf8"));
  buildRocket(commit, targetTriple(), join(root, "src-tauri", "binaries"));
} catch (error) {
  console.error(`Could not build rocket: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
