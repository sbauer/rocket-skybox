import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repository = "https://github.com/sbauer/rocket-cli";

/** Rust's names of the systems the app can be built for, with Go's names. */
const targets = new Map([
  ["aarch64-apple-darwin", { GOOS: "darwin", GOARCH: "arm64" }],
  ["aarch64-pc-windows-msvc", { GOOS: "windows", GOARCH: "arm64" }],
  ["aarch64-unknown-linux-gnu", { GOOS: "linux", GOARCH: "arm64" }],
  ["x86_64-apple-darwin", { GOOS: "darwin", GOARCH: "amd64" }],
  ["x86_64-pc-windows-msvc", { GOOS: "windows", GOARCH: "amd64" }],
  ["x86_64-unknown-linux-gnu", { GOOS: "linux", GOARCH: "amd64" }],
]);

/** Reads the pin. Only a full SHA always means the same commit. */
export function parseCommit(text: string): string {
  const commit = text.trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(`rocket-cli.commit must contain one full commit SHA, not "${commit}"`);
  }
  return commit;
}

/** Go's settings and the file name that Tauri expects for a target triple. */
export function describeTarget(triple: string) {
  const go = targets.get(triple);
  if (!go) {
    throw new Error(`${triple} is not supported. Use one of: ${[...targets.keys()].join(", ")}`);
  }
  return { go, fileName: `rocket-${triple}${go.GOOS === "windows" ? ".exe" : ""}` };
}

/**
 * Puts the source at a commit into an empty directory. Only commits of the main
 * branch count: GitHub also hands out commits of forks when asked for their SHA.
 */
export function checkOut(commit: string, directory: string, from = repository): void {
  // Git for Windows would change the line endings of the files rocket embeds.
  const settings = ["--config", "core.autocrlf=false", "--config", "core.eol=lf"];
  const branch = ["--branch", "main", "--single-branch"];
  run("git", ["clone", "--quiet", "--no-checkout", ...settings, ...branch, from, directory]);
  try {
    run("git", ["checkout", "--quiet", "--detach", commit], { cwd: directory });
  } catch (error) {
    throw new Error(`the main branch of ${from} has no commit ${commit}`, { cause: error });
  }
  // Git also takes the ID of a tag, and then checks out the commit it points to.
  const env = environmentOutsideRepository();
  const head = start("git", ["rev-parse", "HEAD"], { cwd: directory, env, stdio: "pipe" }).trim();
  if (head !== commit) {
    throw new Error(`${commit} is not a commit, but points to ${head}`);
  }
}

/** Builds rocket into a directory, unless that commit is already there. */
export function buildRocket(commit: string, triple: string, directory: string): void {
  const { go, fileName } = describeTarget(triple);
  const program = join(directory, fileName);
  // Says which commit the program is from, so that only the first build needs a network.
  const stamp = join(directory, `rocket-${triple}.commit`);
  if (existsSync(program) && existsSync(stamp) && readFileSync(stamp, "utf8") === commit) {
    console.log(`${fileName} is up to date`);
    return;
  }

  // First, so that a failed build can't leave an old program for the app to use.
  rmSync(stamp, { force: true });
  rmSync(program, { force: true });
  mkdirSync(directory, { recursive: true });

  const source = mkdtempSync(join(tmpdir(), "rocket-cli-"));
  try {
    console.log(`Building ${fileName} from rocket-cli ${commit}`);
    checkOut(commit, source);
    // The same settings as scripts/release.sh in rocket-cli.
    const version = `github.com/sbauer/rocket-cli/internal/cli.version=dev-${commit.slice(0, 7)}`;
    const flags = ["-mod=readonly", "-trimpath", "-buildvcs=false"];
    const linkerFlags = `-ldflags=-s -w -buildid= -X ${version}`;
    run("go", ["build", ...flags, linkerFlags, "-o", program, "./cmd/rocket"], {
      cwd: source,
      env: { ...go, CGO_ENABLED: "0", GOFLAGS: "", GOWORK: "off" },
    });
    writeFileSync(stamp, commit);
  } finally {
    rmSync(source, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * The environment without the variables that tie Git to one repository. Git sets
 * them for hooks, and they win over the folder that a command runs in.
 */
export function environmentOutsideRepository(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of start("git", ["rev-parse", "--local-env-vars"], { stdio: "pipe" }).split(/\s+/)) {
    delete env[name];
  }
  return env;
}

/** Runs a program, with some variables added to the environment. */
function run(program: string, args: string[], { cwd, env }: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  start(program, args, { cwd, env: { ...environmentOutsideRepository(), ...env }, stdio: "inherit" });
}

function start(program: string, args: string[], options: SpawnSyncOptions): string {
  const { error, status, stdout } = spawnSync(program, args, { ...options, encoding: "utf8" });
  if (error) {
    throw new Error(`${program} did not start. Is it installed? (${error.message})`, { cause: error });
  }
  if (status !== 0) {
    throw new Error(`${program} ${args[0]} failed`);
  }
  return stdout ?? "";
}
