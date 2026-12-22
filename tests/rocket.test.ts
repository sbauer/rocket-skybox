// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildRocket, checkOut, describeTarget, environmentOutsideRepository, parseCommit } from "../scripts/rocket.ts";

const missing = "0123456789abcdef0123456789abcdef01234567";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "rocket-test-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
});

test("the committed pin is a full SHA", () => {
  const pin = readFileSync(join(import.meta.dirname, "..", "rocket-cli.commit"), "utf8");
  expect(parseCommit(pin)).toBe(pin.trim());
});

test.each(["", "main", "b5b9dcc", missing.toUpperCase(), `${missing}\n${missing}`, `--${missing.slice(2)}`])(
  "the pin can't be %j",
  (text) => {
    expect(() => parseCommit(text)).toThrow("one full commit SHA");
  },
);

test("programs are named as Tauri expects", () => {
  expect(describeTarget("x86_64-pc-windows-msvc")).toEqual({
    go: { GOOS: "windows", GOARCH: "amd64" },
    fileName: "rocket-x86_64-pc-windows-msvc.exe",
  });
  expect(describeTarget("aarch64-apple-darwin")).toEqual({
    go: { GOOS: "darwin", GOARCH: "arm64" },
    fileName: "rocket-aarch64-apple-darwin",
  });
});

test.each(["", "universal-apple-darwin", "../x86_64-apple-darwin"])("%j is no target", (triple) => {
  expect(() => describeTarget(triple)).toThrow("not supported");
});

// Runs many Git commands, which can take longer than the usual 5 seconds on Windows.
test("only commits of the main branch are checked out, even in a Git hook", { timeout: 30_000 }, () => {
  // Stands in for the repository with the hook. Nothing here may change it.
  const hooked = join(directory, "hooked");
  execFileSync("git", ["init", "--quiet", hooked], { env: environmentOutsideRepository() });
  const settings = readFileSync(join(hooked, ".git", "config"), "utf8");
  vi.stubEnv("GIT_DIR", join(hooked, ".git"));
  vi.stubEnv("GIT_INDEX_FILE", join(hooked, ".git", "index"));

  const origin = join(directory, "origin");
  mkdirSync(origin);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
      cwd: origin,
      env: environmentOutsideRepository(),
      encoding: "utf8",
    }).trim();
  const commit = (content: string) => {
    writeFileSync(join(origin, "file"), content);
    git("add", "file");
    git("-c", "commit.gpgsign=false", "commit", "--quiet", "--message", "Change");
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet", "--initial-branch=main");
  git("config", "core.autocrlf", "false");
  const pinned = commit("pinned\n");
  git("-c", "tag.gpgsign=false", "tag", "--annotate", "--message", "Release", "v1");
  const tag = git("rev-parse", "v1");
  commit("newer\n");
  git("checkout", "--quiet", "-b", "other");
  const other = commit("other\n");

  // As an address, because Git copies even unreachable commits from a path.
  const address = pathToFileURL(origin).href;
  checkOut(pinned, join(directory, "pinned"), address);
  expect(readFileSync(join(directory, "pinned", "file"), "utf8")).toBe("pinned\n");
  for (const [name, sha] of Object.entries({ missing, other })) {
    expect(() => checkOut(sha, join(directory, name), address)).toThrow(`has no commit ${sha}`);
  }
  expect(() => checkOut(tag, join(directory, "tag"), address)).toThrow(`points to ${pinned}`);

  expect(readFileSync(join(hooked, ".git", "config"), "utf8")).toBe(settings);
  expect(existsSync(join(hooked, ".git", "index"))).toBe(false);
  expect(git("--git-dir", join(hooked, ".git"), "for-each-ref")).toBe("");
});

test("a program is only kept for the commit it was built from", () => {
  const triple = "x86_64-unknown-linux-gnu";
  const program = join(directory, `rocket-${triple}`);
  writeFileSync(program, "built before");
  writeFileSync(join(directory, `rocket-${triple}.commit`), missing);
  buildRocket(missing, triple, directory);
  expect(readFileSync(program, "utf8")).toBe("built before");

  // Without Git and Go, another commit can't be built.
  vi.stubEnv("PATH", "");
  expect(() => buildRocket("f".repeat(40), triple, directory)).toThrow("Is it installed?");
  expect(existsSync(program)).toBe(false);
});
