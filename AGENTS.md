# AGENTS.md

Repository-specific guidelines for working on `rocket-skybox`. The plan and the reasons behind it are in [issue #1](https://github.com/sbauer/rocket-skybox/issues/1).

## Layout

| Path | Content |
| --- | --- |
| `src/` | The window: [Vue](https://vuejs.org) 3 single-file components in TypeScript (`<script setup lang="ts">`). `main.ts` starts it, `App.vue` is the top component. |
| `src/*.test.ts` | Script tests, next to the file they test, with [Vitest](https://vitest.dev). |
| `tests/` | Script tests of the app's settings. |
| `index.html`, `vite.config.ts` | Entry page and settings of [Vite](https://vite.dev), which builds the window into `dist/` (not committed). |
| `tsconfig.json` | TypeScript settings, with strict mode on. |
| `src-tauri/src/` | The app, in Rust. |
| `src-tauri/tauri.conf.json` | Window, content security policy and packaging. |
| `src-tauri/capabilities/main.json` | What the window may ask the app to do. |
| `src-tauri/icons/` | Placeholder icon. Made from `icon.svg` with `npx tauri icon`, keeping only the listed sizes. |
| `.github/workflows/ci.yml` | Checks and builds on Windows, macOS and Linux. |

The app version is in `src-tauri/Cargo.toml` only. Replays are read by the `rocket` program from [rocket-cli](https://github.com/sbauer/rocket-cli); don't write replay code here.

## Checks

Run these before pushing. CI runs the same ones on all three systems.

```sh
npm ci
npm run typecheck
npm test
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
| `npm run typecheck` | Checks the types in components, scripts, tests and settings. Building and testing don't. |
| `npm test` | Runs the script tests once. `npx vitest` keeps running them. |
| `npm run ui:build` | Builds only the window. |

`npm run dev` doesn't apply the content security policy, because Vite serves the page. Check changes to the window in a build too.

Use `npm ci` to install. CI does so with `--engine-strict` on the oldest Node.js version that `package.json` allows. When a dependency needs a newer one, change `package.json`, `README.md` and `ci.yml` together. Commit `package-lock.json` when dependencies change. TypeScript stays on version 6 until `vue-tsc` runs with 7.

## Safety rules

Replays come from other people, so treat everything in them as untrusted, including player, replay and file names.

- **Show replay-derived text only as text.** Use `{{ }}` or `textContent`, never `v-html`, `innerHTML` or anything else that parses HTML. This includes error messages from `rocket`.
- **The window can't start programs.** Don't give it shell, process or opener permissions. Only Rust code starts `rocket`, with an argument list and never through a shell.
- **Each command checks its input.** On Linux, Tauri can't tell a frame's requests from the window's, so a command must be safe whoever calls it. Offer only the commands the window needs.
- **Commands need a permission.** By default, Tauri allows every command of the app itself. With the first one, list them in `src-tauri/build.rs` with [`AppManifest::commands`](https://v2.tauri.app/security/capabilities/), and allow each in `capabilities/main.json`.
- **Only the permissions the app uses,** and no remote sources, `unsafe-eval` or `unsafe-inline` in the content security policy. So import components instead of compiling templates while the app runs. `tests/security.test.ts` and the tests in `main.rs` check this; when a change needs a new permission or source, add it there and explain why in the pull request.
- **The app works offline** and sends nothing anywhere.

## Conventions

- Avoid new dependencies. Pin the ones used in workflows to a commit.
- Keep strict mode on, and don't get around the type check with `any` or `@ts-ignore`. Declare the result type of each Rust command where the window calls it.
- Test errors and unusual input, not only the normal case. Tests don't use the network.
- The repository is public: no personal details, and no real player names in code, fixtures or screenshots.

## Working rules

- Work on a topic branch and open a pull request against `main` with `Fixes #<issue>`.
- Add a screenshot when a change affects the window.
- No AI attribution lines in commits or pull requests.
- Do not merge. Report what you tested and what you could not test, including the systems you had no access to.
