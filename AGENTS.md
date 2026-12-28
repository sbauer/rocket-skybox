# AGENTS.md

Repository-specific guidelines for working on `rocket-skybox`. The plan and the reasons behind it are in [issue #1](https://github.com/sbauer/rocket-skybox/issues/1).

## Layout

| Path | Content |
| --- | --- |
| `src/` | The window: [Vue](https://vuejs.org) 3 single-file components in TypeScript (`<script setup lang="ts">`). `main.ts` starts it, `App.vue` is the top component and shows the match. |
| `src/ReplayLibrary.vue` | The list beside the match, with its search and its messages. `replays.ts` makes the text of each row and searches it, `perspective.ts` derives viewer options, results and session totals, `edits.ts` keeps the stars, names, tags and notes, `ReplayEdits.vue` is where they are edited, `maps.ts` has the readable map names, and `problems.ts` explains why there is no list. |
| `src/library.ts` | The commands for the replay library, with the types of their results. |
| `src/*.test.ts` | Script tests, next to the file they test, with [Vitest](https://vitest.dev). |
| `tests/` | Script tests of the app's settings. |
| `scripts/` | Builds the `rocket` program. |
| `rocket-cli.commit` | The commit of rocket-cli that `rocket` is built from. |
| `index.html`, `vite.config.ts` | Entry page and settings of [Vite](https://vite.dev), which builds the window into `dist/` (not committed). |
| `tsconfig.json` | TypeScript settings, with strict mode on. |
| `src-tauri/src/` | The app, in Rust. `replay.rs` has the command that opens a replay, and serves the match page. `library.rs` has the commands for the replay library. `store.rs` has the database for stars and notes, and `recordings.rs` finds which recording a replay belongs to. `rocket.rs` runs the `rocket` program. `shortcut.js` runs in the window and in the match's frame. |
| `src-tauri/binaries/` | The built `rocket` program (not committed). |
| `src-tauri/tauri.conf.json` | Window, content security policy and packaging. |
| `src-tauri/tauri.nightly.conf.json` | The nightly's own name and identifier, so that it doesn't share data with a release. Everything else comes from `tauri.conf.json`. |
| `src-tauri/capabilities/main.json` | What the window may ask the app to do. |
| `assets/` | Brand assets: README banners, GitHub social preview, square icons, favicons, and `app-icon-1024.png`. |
| `src-tauri/icons/` | Desktop app icons. Made from `assets/app-icon-1024.png` with `npx tauri icon`, keeping only the listed sizes. |
| `.github/workflows/ci.yml` | Checks and builds on Windows, macOS and Linux. |
| `.github/workflows/nightly.yml` | Each night that `main` changed, runs `ci.yml` and puts the installers in the `nightly` pre-release. |

The app version is in `src-tauri/Cargo.toml` only. Replays are read by the `rocket` program from [rocket-cli](https://github.com/sbauer/rocket-cli); don't write replay code here.

## Checks

Run these before pushing. CI runs the same ones on all three systems.

```sh
npm ci
npm run typecheck
npm test
npm run rocket
cd src-tauri
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the app, with the window served by Vite. Changes to `src/` show up right away. |
| `npm run build` | Builds the window, then the app and its packages. `README.md` has the options for each system. |
| `npm run rocket` | Builds `rocket`, unless the pinned commit is already built. The two commands above do this too, but Cargo alone doesn't, and fails without it. |
| `npm run typecheck` | Checks the types in components, scripts, tests and settings. Building and testing don't. |
| `npm test` | Runs the script tests once. `npx vitest` keeps running them. |
| `npm run ui:build` | Builds only the window. |

`npm run dev` doesn't apply the content security policy, because Vite serves the page. Check changes to the window in a build too.

Use `npm ci` to install. CI does so with `--engine-strict` on the oldest Node.js version that `package.json` allows. When a dependency needs a newer one, change `package.json`, `README.md` and `ci.yml` together. Commit `package-lock.json` when dependencies change. TypeScript stays on version 6 until `vue-tsc` runs with 7.

## The rocket program

The app contains `rocket` as a Tauri [sidecar](https://v2.tauri.app/develop/sidecar/), built from the commit in `rocket-cli.commit`. In Rust, `rocket::run` starts it. To update it:

1. Pick a commit of rocket-cli's `main` branch, and look at what changed since the pinned one: `https://github.com/sbauer/rocket-cli/compare/<old>...<new>`. Commits outside `main` are refused.
2. Write its full SHA to `rocket-cli.commit`. If rocket-cli's `scripts/release.sh` builds differently now, change `scripts/rocket.ts` too. If its releases use another Go version, change `ci.yml`, and `README.md` if `go.mod` needs a newer one.
3. Run `npm run rocket` and the checks above. A test compares the version of the built program with the pin.

`npm run rocket -- <target triple>` builds it for another system. To force a new build, delete `src-tauri/binaries/`.

## The match page

`open_replay` shows the file dialog and runs `rocket cast`, which writes the page to a one-time folder in the app's cache. The app reads the page into memory, removes the folder, and serves the page, unchanged, at its own address: `match://localhost`, or `http://match.localhost` on Windows. The window shows it in a frame with `sandbox="allow-scripts"`, so the page can't reach the window or its storage. Its keys only work while the frame has the focus, so the window gives it the focus.

Keys pressed in the frame don't reach the window. So the app adds `shortcut.js` to both, which passes on the shortcut that hides the list, and nothing else. The match page uses no keys together with Ctrl or Cmd. A new shortcut must have one of them, and belongs in that file.

A file dropped on the window goes to the Rust code, which remembers its path and sends the event `replay-dropped`, without the path. The window then calls `open_dropped_replay`.

## The replay library

`list_replays` runs `rocket replays list --format json` and keeps the paths it returns as the current list. `src/library.ts` documents the library commands for the window. [`docs/json.md`](https://github.com/sbauer/rocket-cli/blob/main/docs/json.md#library-json) in rocket-cli describes the JSON. The app refuses a `schema_version` it doesn't know. When a new `rocket` has another one, change `library.rs` and `library.ts` together.

The chosen folder is in `settings.json` in the app's configuration folder, and replaces the one that `rocket` would find. `player-key.secret` next to it holds a per-installation random secret used in Rust to key opaque player IDs without exposing raw account identifiers to the window (deleting it resets the remembered viewer). The window's size and position are next to it in `.window-state.json`, which `tauri-plugin-window-state` writes. Whether the list is hidden and the chosen viewer's opaque key and display label are in the window's `localStorage`.

`library/files.rs` moves or renames a single file from the current scan, never all copies of a recording. The window waits for saves first. Rust chooses the destination folder through a native picker, requires native confirmation, rechecks the file and uses a no-overwrite rename. Never substitute `std::fs::rename`, which can replace an existing file.

## Stars and notes

`recordings.rs` recognizes a recording by the ID in the replay or, without one, by the SHA-256 of the whole file. Never use a path, `MatchGUID`, size or time for that: they only help to notice that a file changed. The first edit adds a recording to the database, a list never does. Without an ID, a replay that something rewrites is another recording. `src/recordings.ts` documents the commands. `src/edits.ts` keeps what the window shows of them. It saves each change at once, one at a time for each recording, and keeps a text that could not be saved until it is saved or discarded. After a refresh, `list_edits` says which new key such a text belongs to, and a text is never saved over another one that the window didn't show. Before the window closes, `App.vue` waits for the last changes. On macOS, `mac_menu.rs` replaces Tauri's own Quit item, which ends the app without closing the window. The limits for texts and tags are in `store.rs`, and in `recordings.ts` for the window. Change them together.

`store.rs` keeps what the user adds to recordings in a SQLite database, `library.sqlite3` in the app's local data folder. This is the only copy, so the app never deletes the database or replaces it with an empty one: if it can't be opened, that is an error to show. To change the tables, add a migration to the end of `MIGRATIONS`, and never change a released one. `rusqlite` builds its own SQLite, which needs a C compiler.

## Safety rules

Replays come from other people, so treat everything in them as untrusted, including player, replay and file names.

- **Show replay-derived text only as text.** Use `{{ }}` or `textContent`, never `v-html`, `innerHTML` or anything else that parses HTML. This includes error messages from `rocket`.
- **The window can't start programs.** Don't give it shell, process or opener permissions. Only Rust code starts `rocket`, with an argument list and never through a shell.
- **Each command checks its input.** On Linux, Tauri can't tell a frame's requests from the window's, so a command must be safe whoever calls it. For example, `open_replay` takes no path: the file comes from the dialog. Neither does `open_dropped_replay`, which opens the file that was dropped. `open_listed_replay` takes a path, but only one that is in the current list. Offer only the commands the window needs.
- **Commands need a permission.** List each command in `src-tauri/build.rs` with [`AppManifest::commands`](https://v2.tauri.app/security/capabilities/), and allow it in `capabilities/main.json`. Without that list, Tauri allows every command of the app itself.
- **Only the permissions the app uses,** and no remote sources, `unsafe-eval` or `unsafe-inline` in the content security policy. So import components instead of compiling templates while the app runs. `tests/security.test.ts` and the tests in `main.rs` check this; when a change needs a new permission or source, add it there and explain why in the pull request.
- **The app works offline** and sends nothing anywhere.

## Conventions

- Avoid new dependencies. Pin the ones used in workflows to a commit.
- Keep strict mode on, and don't get around the type check with `any` or `@ts-ignore`. Declare the result type of each Rust command where the window calls it.
- Test errors and unusual input, not only the normal case. Tests don't use the network.
- The repository is public: no personal details, and no real player names in code, fixtures or screenshots.

## Working rules

- **Claim an issue as you begin it.** First check its comments, the open pull requests and recent branches, so that your work doesn't overlap with someone else's. Then assign the issue to the GitHub account you work as (`gh issue edit <number> --add-assignee @me`), and comment on it that you are working on it, with the name of your branch. If it is already claimed, don't start another version.
- **Post pull request reviews with `gh-review`.** When reviewing a pull request (and `gh-review` is available on `PATH`), post the review via `gh-review` so it appears as `rocket-suite-reviewer[bot]` separately from the author. Never request changes (`REQUEST_CHANGES` / `--request-changes`): leave feedback as a `COMMENT` review without approving when changes are needed, and `APPROVE` only when the pull request is clean. Start every review body with the reviewing provider (for example `**Reviewer: Claude Code**` or `**Reviewer: Antigravity**`) so reviews posted through the shared bot account stay distinct; the no-AI-attribution rule below still applies to commits and pull request descriptions. Keep using plain `gh` for opening pull requests, replying to threads, resolving threads and claiming issues.
- Work on a topic branch and open a pull request against `main` with `Fixes #<issue>`.
- Add a screenshot when a change affects the window.
- No AI attribution lines in commits or pull requests.
- Do not merge. Report what you tested and what you could not test, including the systems you had no access to.
