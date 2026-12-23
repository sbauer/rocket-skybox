<p align="center">
  <img src="assets/banner.png" alt="Rocket Skybox" width="640">
</p>

# Rocket Skybox

A desktop app to watch Rocket League replays in 2D and 3D.

The app lists the replays in the game's replay folder, newest first. If it doesn't find the folder, or you keep your replays elsewhere, pick it with **Choose folder...**. The app remembers it. Search by map, date, mode or the name you gave a replay, and select **Refresh** after saving a new one.

Select a replay to watch it, or open any other `.replay` file with **Open replay...** or by dragging it onto the window. The match starts right away. Press `V` or the **3D** button to switch between 2D and 3D, the space bar to pause, and the arrow keys to go back or forward 5 seconds. Hold the pointer over a control to see its key.

**Hide list**, or `Ctrl+B` (`Cmd+B` on macOS), gives the match the whole width. In the list, the up and down arrow keys move between the replays, and Enter opens one. The app remembers the size and position of its window, and whether the list is hidden.

The app is at an early stage. The [plan](https://github.com/sbauer/rocket-skybox/issues/1) shows what comes next.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/window-light.png">
  <img src="docs/window.png" alt="The replay list beside a match in 3D">
</picture>

## Build it yourself

You need:

- [Rust](https://rustup.rs). It picks the right version from `rust-toolchain.toml`.
- [Node.js](https://nodejs.org) 22 (from 22.22.2), 24 (from 24.15) or 26 and newer.
- [Go](https://go.dev/dl/) 1.24 or newer and [Git](https://git-scm.com). They build the `rocket` program, which reads the replays.
- The [system packages for Tauri](https://v2.tauri.app/start/prerequisites/): the Xcode command line tools on macOS, the C++ Build Tools on Windows, or WebKitGTK 4.1 and a few others on Linux.

Then, in this folder:

```sh
npm ci
npm run dev
```

This starts the app. The first time, it also downloads and builds `rocket`, which needs an internet connection. Changes to the window show up right away, and changes to the Rust code build and start it again. To make the app that others would run:

| System | Command | Result, in `src-tauri/target/release` |
| --- | --- | --- |
| Windows | `npm run build -- --no-bundle` | `rocket-skybox.exe` and `rocket.exe`, which belong in the same folder |
| macOS | `npm run build -- --bundles app` | `bundle/macos/Rocket Skybox.app` |
| Linux | `npm run build -- --bundles appimage` | `bundle/appimage/*.AppImage` |

## Builds from CI

Each [CI run](https://github.com/sbauer/rocket-skybox/actions/workflows/ci.yml) keeps the app for Windows (x64), macOS (Apple silicon) and Linux (x64) as artifacts, for testing. Downloading them needs a GitHub account.

Runs for pull requests keep artifacts too, and those contain code that may not have been reviewed. The builds are not signed by a registered developer, so nothing in the app itself shows who made it. Before you start one, check on the run's page that it ran for the `main` branch of this repository, and that its commit is the one you expect.

Windows and macOS warn about these builds or refuse to open them. The missing signature is one reason, but the warning doesn't tell you that it is the only one. If you are not sure about a build, make it yourself from a commit you trust, as described above.

- **Windows:** unpack the `.zip` file, and keep both programs in the same folder.
- **macOS:** unpack the `.tar.gz` file.
- **Linux:** make the file executable with `chmod +x`.

Rocket Skybox is unofficial and not affiliated with Psyonix or Epic Games.
