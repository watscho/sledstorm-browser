# Sled Storm Server

The macOS app is a self-contained launcher for Apple Silicon with a
minimum of **macOS 15**. It bundles Node.js, Chromium and
`cloudflared`. Single Player runs in your browser. The Multiplayer server
runs a dedicated room with four controller seats for browser players.

## Downloads

The [1.4.0 release](https://github.com/watscho/sledstorm-browser/releases/tag/v1.4.0)
provides these Apple Silicon builds for macOS 15 or later.

| File | Use it for |
| --- | --- |
| `Sled-Storm-Server-1.4.0-macos-arm64.dmg` | Open the disk image and drag the app into **Applications**. |
| `Sled-Storm-Server-1.4.0-macos-arm64.zip` | Extract the ZIP and move **Sled Storm Server.app** into **Applications**. |
| `Sled-Storm-Server-1.4.0-sea-macos-arm64.zip` | Extract the standalone executable and its `resources/` folder together for [terminal hosting](#run-sea-from-the-terminal). |

Verify downloaded files by running `shasum -a 256 -c SHA256SUMS.txt` in the
folder containing the three builds and the checksum file. Compare the hash
of an individual download with its line in that file.

## First run

1. Open `Sled-Storm-Server-1.4.0-macos-arm64.dmg` and drag **Sled Storm
   Server** into **Applications**. Eject the disk image after copying.
2. Open **Sled Storm Server** from **Applications** and choose the folder
   holding the
   [PAL CUE and eleven BIN tracks](setup.md#add-the-game-files).
3. Select **Single Player** and click **Play** to open the game in your
   browser. The app works offline from the first launch. You can also
   choose CUE/BIN files or a ZIP when the game asks for them.
4. For **Multiplayer**, choose a [disc policy](#disc-policy) and a **Race
   view**, then click **Start Server**. The game opens in the default
   browser when the room is ready. Use **Join
   Room** to open it again and **Copy Invite** when the public link is ready.

The mode selector, game folder and controls stay in the same window.
Multiplayer adds the disc policy, progression and race view. **Quit server**
works in either mode. **Stop Server** stays visible while a room is running.

If macOS blocks the first launch with an unidentified-developer alert, you
can allow this copy in **System Settings → Privacy & Security → Open Anyway**
after confirming you trust its source. [Apple's first-launch instructions](https://support.apple.com/en-us/102445)

Closing the app window or pressing **⌘Q** stops the room, tunnel and local
game service before the app exits. If players are connected or have a
reserved controller, the app asks before disconnecting them. Cancel to
keep the window and room open. The control listener stays on loopback.
Keep the private game invitation within your group.

## Disc policy

| Policy | What guests can use |
| --- | --- |
| **Players use only their own game files** | Matching CUE/BIN or a saved ZIP. The public gateway blocks downloads of the host's disc. |
| **Players may download the game files from this server** | Matching files, a saved ZIP or a host download. Enable it for files you may distribute. |

Either policy keeps the dedicated room available. The emulator on the
host still uses the host's disc. The shared download checks 8 MiB chunks
and can resume at the same address if the browser stores progress.
On a new Quick Tunnel address, select the saved ZIP again. Change the
disc folder, policy or room options while the room is stopped.

## Manage the room

| Control | Effect |
| --- | --- |
| **Start Server** | Prepare the disc, open a room and start the public tunnel. If the tunnel is unavailable, play on the host still works and Start Server can retry the address. |
| **Stop Server** | Close the room and tunnel. Single Player remains available. Starting again creates new links. |
| **Quit server** | Stop the room, tunnel and local game service. The button is beside **Stop Server**. |

When a player is connected or has a reserved controller, the panel asks
for confirmation before interrupting the room. Room options include
progression and race view. With the verified PAL disc, the host chooses
personal cameras or split screen for everyone before starting the server.

## Run SEA from the terminal

Extract the standalone ZIP, keep `resources/` beside `SledStormServer`,
and run `./SledStormServer panel` from that folder. For a terminal-only
session, use `./SledStormServer serve`, then run the control commands
below from a second terminal with the same executable.

On Apple Silicon, [prepare the pinned emulator](setup.md#one-time-setup)
and run these commands from the repository root. If you already built the
macOS app from this checkout, the SEA executable is already in `dist/sea/`.

```sh
npm ci --prefix server
npm run build:sea --prefix server
```

Open the browser panel with `./dist/sea/SledStormServer panel`. In the
panel, choose the game folder and disc policy, click **Start Server**,
and copy the invitation when the public address is ready.

To host from the terminal, point `configure` at the folder containing
your PAL CUE and BIN files. This example uses `game/` and asks each
guest to provide their own copy.

```sh
./dist/sea/SledStormServer configure --game-folder "$PWD/game" --disc-policy local-only
./dist/sea/SledStormServer panel
./dist/sea/SledStormServer start
./dist/sea/SledStormServer status
./dist/sea/SledStormServer invitation
```

The `panel` command starts the server in the background. Closing the
terminal or browser tab leaves it running. Click **Quit server** beside
**Stop Server**, or run `./dist/sea/SledStormServer quit`. If you set
`SLED_SERVER_HOME` at launch, use the same value when running `status`
or `quit`. To keep the process in a terminal, use `serve` in place of
`panel`, then run `start` from a second terminal. Press **Ctrl+C** in
the first terminal to shut it down.

## Diagnostics and updates

Run the bundle executable from a terminal to check the status, export the
app's JSON report or open the advanced server panel. Review the report
before sharing. Adjust the example path if the app lives somewhere else.

```sh
"/Applications/Sled Storm Server.app/Contents/MacOS/SledStormServer" status
"/Applications/Sled Storm Server.app/Contents/MacOS/SledStormServer" diagnostics
"/Applications/Sled Storm Server.app/Contents/MacOS/SledStormServer" panel
```

Other commands include `configure --game-folder <folder> --disc-policy
<shared-allowed|local-only>`, `start`, `invitation`, `new-game`, `stop`,
`quit` and `self-test`.
`invitation` prints private links. The CLI asks for `--force` to stop,
quit or start a new game while players occupy seats.

Stop and quit before replacing the app. For the standalone build, replace
the executable and its `resources/` folder together. Configuration, caches
and browser saves live separately from both packages.

| Location | Contents |
| --- | --- |
| `~/Library/Application Support/Sled Storm Server` | Configuration and the live instance record. |
| `~/Library/Caches/Sled Storm Server` | Prepared game-data information and emulator browser profiles. |
| `~/Library/Logs/Sled Storm Server` | Server log. |

Browser checkpoints belong to the browser and game address. Export a
`.sledsave` to back up or move a compatible checkpoint. The local game URL
`http://127.0.0.1:8000/` is also used by the Python workflow.

To remove the app, quit the server and move the app to the Trash.
Remove the three state folders only if you want to discard settings,
cache and logs. Manage browser saves separately.

## Build it

On Apple Silicon, prepare the pinned emulator using the
[source setup](setup.md#one-time-setup), then run:

```sh
npm ci --prefix server
npm run package:macos:release --prefix server
```

The app, DMG, both ZIPs and `SHA256SUMS.txt` are created under `dist/macos/`.
To build the DMG alone, run `npm run package:macos:dmg --prefix server`.
[Verification checklist](verification.md#release-checklist)
