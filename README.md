# Rocket Skybox

A desktop app to watch Rocket League replays in 2D and 3D.

The app is at an early stage: it starts, but can't open replays yet. The [plan](https://github.com/sbauer/rocket-skybox/issues/1) shows what comes next. To watch replays today, use [rocket-cli](https://github.com/sbauer/rocket-cli).

![The app's window, with its name and version](docs/window.png)

## Build it yourself

You need:

- [Rust](https://rustup.rs). It picks the right version from `rust-toolchain.toml`.
- [Node.js](https://nodejs.org) 22.12 or newer (not 23).
- The [system packages for Tauri](https://v2.tauri.app/start/prerequisites/): the Xcode command line tools on macOS, the C++ Build Tools on Windows, or WebKitGTK 4.1 and a few others on Linux.

Then, in this folder:

```sh
npm ci
npm run dev
```

This starts the app. Changes to the window show up right away, and changes to the Rust code build and start it again. To make the app that others would run:

| System | Command | Result, in `src-tauri/target/release` |
| --- | --- | --- |
| Windows | `npm run build -- --no-bundle` | `rocket-skybox.exe` |
| macOS | `npm run build -- --bundles app` | `bundle/macos/Rocket Skybox.app` |
| Linux | `npm run build -- --bundles appimage` | `bundle/appimage/*.AppImage` |

## Builds from CI

Each [CI run](https://github.com/sbauer/rocket-skybox/actions/workflows/ci.yml) keeps the app for Windows (x64), macOS (Apple silicon) and Linux (x64) as artifacts, for testing. Downloading them needs a GitHub account. They are not signed by a registered developer, so Windows and macOS warn about them.

- **macOS:** unpack the `.tar.gz` file. If macOS refuses to open the app, run `xattr -d com.apple.quarantine "Rocket Skybox.app"`.
- **Linux:** make the file executable with `chmod +x`.

Rocket Skybox is unofficial and not affiliated with Psyonix or Epic Games.
