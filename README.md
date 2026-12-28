<p align="center">
  <img src="assets/banner.png" alt="Rocket Skybox" width="640">
</p>

# Rocket Skybox

A desktop app to watch Rocket League replays in 2D and 3D.

The app opens on **Sessions** with no replay selected. A break of an hour or more between games starts a new session. Switch to **Table** for a compact list. Search and filters work across both views without splitting sessions.

**Settings → Replay library** shows the full folder path and whether Skybox found it automatically or you chose it. Use **Choose folder...** to remember a custom folder, or **Use automatic location** to go back to discovery, which respects `ROCKET_REPLAY_DIR`. Neither action moves files or changes where the game saves replays.

If a custom folder is unavailable, reconnect the drive and select **Retry**, or open Settings to change the location. Skybox won't switch folders on its own. Select **Refresh** after saving a new replay.

Search by map, date, mode, replay name or player. When recorded, the list also shows team size, estimated length and forfeits. Use **Viewing as** to choose a player (or **Replay saver**) to see wins, losses and session records from that perspective, then try `2v2 win` or `forfeit` to narrow the list.

Choose a specific player and open **Teammate records** to see wins and losses together within the current search and filters. Select a teammate to show just the games counted, not games against them or games with an unknown result. The filter stays on across Sessions, Table and playback. Remove it with the **With** button or change players.

Select a replay to see its score and result. **Players** shows the stats recorded for each team. A dash means the stat is missing, not zero. **Goals** shows player totals, not goal times. **Notes** shows your note.

Use the star on a replay to mark it as a favorite. Choose the pencil in its details to give it a name, tags and a note. Changes are saved as you type, and the search finds them. The star next to **Filters** shows only favorites, and **Filters** can also show one tag. Skybox keeps all of this in its own data folder on your computer, never in the replay files.

The name under **Your notes** only changes the title in Skybox. Under **File**, use **Rename file...** or **Move to folder...** to change the actual file location. Check both paths before confirming. Your edits follow the replay, even without an embedded ID. Moving it out of the library leaves the library folder setting unchanged.

Skybox never overwrites another file or moves files between drives. If the file system can't guarantee that a rename won't overwrite another file, Skybox leaves the original in place. This includes exFAT and FAT32 drives on macOS.

Select a replay to see its details, then choose **Play replay**. Double-click or press Enter to play directly. You can also open any `.replay` file with **Open replay...** or by dragging it onto the window. Press `V` or the **3D** button to switch between 2D and 3D, the space bar to pause, and the arrow keys to go back or forward 5 seconds. Hold the pointer over a control to see its key.

During playback, **Hide list**, or `Ctrl+B` (`Cmd+B` on macOS), gives the match the whole width. Press `Esc` or choose **Library** to return to browsing. The app remembers the window size and position and whether the playback list is hidden.

The app is at an early stage. You can [try a test build](#try-a-test-build) or [build it yourself](#build-it-yourself). The [plan](https://github.com/sbauer/rocket-skybox/issues/1) shows what comes next.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/window-light.png">
  <img src="docs/window.png" alt="The Rocket Skybox library at launch, with replay cards grouped by session">
</picture>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/details-light.png">
  <img src="docs/details.png" alt="Selected replay showing the score, result, team stats and tags">
</picture>

## Try a test build

Download the file for your computer from the [nightly release](https://github.com/sbauer/rocket-skybox/releases/tag/nightly). It is built from the latest `main` each night that `main` changes, and you don't need a GitHub account. Its files have the same names as the files below, with `nightly` in them. The app is called **Rocket Skybox Nightly**. It installs next to a release and keeps its own settings and data.

You can also sign in to GitHub, open a successful [CI run](https://github.com/sbauer/rocket-skybox/actions/workflows/ci.yml) for `main` and download the artifact for your computer. Unzip it before following the steps below. You don't need Go, Rust or a separate copy of `rocket`.

| System | Artifact | How to install |
| --- | --- | --- |
| Windows (x64) | `rocket-skybox-windows-x64-installer` | Run the `-setup.exe` file. If WebView2 is missing, setup needs an internet connection to download and install it. |
| macOS (Apple silicon) | `rocket-skybox-macos-arm64-installer` | Open the `.dmg`, drag the app to Applications and eject the disk image. |
| Linux (x64, experimental) | `rocket-skybox-linux-x64` | In the unzipped folder, run `chmod +x *.AppImage`. Move the `.AppImage` to a folder of your choice and open it. |

These are test builds, not published releases. Check the repository and commit on the run page. Pull request builds can contain unreviewed changes. If you aren't sure about a build, build it yourself from a commit you trust.

Each of these artifacts includes `SHA256SUMS`. The nightly release has one `SHA256SUMS` for all its files; download it next to your file. To check for a damaged file, open a terminal in the folder with both files (the unzipped folder for an artifact) before installing:

- **Windows (PowerShell)** - Compare `(Get-FileHash *-setup.exe -Algorithm SHA256).Hash` with the hash for that file in `Get-Content SHA256SUMS`, ignoring letter case.
- **macOS** - Run `shasum -a 256 -c --ignore-missing SHA256SUMS`.
- **Linux** - Run `sha256sum -c --ignore-missing SHA256SUMS`.

The checksum comes from the same download. It doesn't tell you who built the app.

Rocket Skybox works offline after installation. For a portable Windows build, `rocket-skybox-windows-x64` requires WebView2 to be installed already. Keep both programs in the same folder. On macOS, `rocket-skybox-macos-arm64` contains the app in a `.tar.gz` file.

### First start

Only proceed past an unidentified publisher warning if you trust the build. If the system says the file is damaged or harmful, don't run it.

- **Windows** - The installer is unsigned. If SmartScreen says the app is unrecognized, select **More info** and then **Run anyway** if offered.
- **macOS** - The app has an ad-hoc signature, not a Developer ID signature or notarization. If Gatekeeper can't verify the developer, try opening the app from Applications once. Then go to **System Settings > Privacy & Security** and follow [Apple's instructions for Open Anyway](https://support.apple.com/en-us/102445#openanyway) if available.
- **Linux** - This build is experimental: the app and its 3D view haven't been tried on Linux yet. If something doesn't work, or if it all does, please say so in [the Linux issue](https://github.com/sbauer/rocket-skybox/issues/20), with your distribution and graphics card.

Use **Open replay...** to play a `.replay` file. This checks that the bundled `rocket` program can run too, not just that the window opens.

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
| Windows | `npm run build -- --bundles nsis` | `bundle/nsis/*-setup.exe` |
| macOS | `npm run build -- --ci --bundles app,dmg` | `bundle/macos/Rocket Skybox.app` and `bundle/dmg/*.dmg` |
| Linux | `npm run build -- --bundles appimage` | `bundle/appimage/*.AppImage` |

CI also builds the packages on pull requests, manual runs and tags like `v0.1.0` or `v0.1.0-test.1`. The version inside the app comes from `src-tauri/Cargo.toml`, not the tag. CI checks the bundled `rocket` from each package and saves the files as workflow artifacts. It doesn't create a GitHub release.

Rocket Skybox is unofficial and not affiliated with Psyonix or Epic Games.

## License

[MIT](LICENSE)
