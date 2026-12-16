# Devices and browsers

The **host** starts the room and sends an invitation. Every **player** opens
the invitation in a desktop browser. A group can use one Apple Silicon Mac
to host and a mix of desktop devices to play.

| Device | Play in a browser | Host a room |
| --- | --- | --- |
| Apple Silicon Mac (M1 or later) | Use the invitation in a compatible desktop browser. | [macOS DMG, app ZIP or standalone SEA ZIP](sled-storm-server.md#downloads) on macOS 15 or later, or [build and launch from source](setup.md). |
| Intel Mac | Use the invitation in a compatible desktop browser. | [Try the Python source workflow](setup.md). Intel hosting qualification is open. |
| Linux desktop | Use the invitation in a compatible desktop browser. | [Download AppImage or DEB for x86-64](linux.md) to host on one PC, or [run from source](setup.md). |
| Windows desktop | Use the invitation in a compatible desktop browser. | [Download Portable or Setup for Windows 10 and 11 x64](windows.md). This preview hosts on one PC. |
| Phone, tablet or Chromebook | Mobile and Chromebook coverage remains open. Use a desktop setup for a planned multiplayer session. | These devices are outside the hosting matrix. |

## Browser and hardware

- Use a desktop browser with **WebAssembly SIMD** and **WebGL 2**. Chrome
  on macOS has the broadest gameplay coverage. Safari 27.2 reached LIVE
  with local files, a ZIP and a loopback download in Private Browsing.
  Firefox, broader cross-browser coverage and physical gamepads remain open.
- A modern four-core CPU and 8 GB of RAM are a starting point for a player.
  For a host running a dedicated room and playing on the same computer,
  start with six cores and 16 GB. A source checkout also needs several GB
  for the toolchain, disc and cache. These are estimates.
- Use a stable connection and keep the host awake. Shared downloads use
  host upload bandwidth until each guest has the game data. Choose
  **Balanced** or **Performance** if the game stutters.

## Choose a host workflow

The [Windows launcher](windows.md#play-on-one-pc) supports solo play and
local rooms with up to four separate Edge profiles. It cannot generate a
public invitation. A full four-player Windows race remains unverified.

The [Linux launcher](linux.md#start-playing) supports solo play and up to
four profiles on one PC. Ubuntu 24.04 tests used Chrome and synthetic game
state. A full race with a real disc remains unverified. Public invitations
are unavailable in the Linux preview.

The **macOS app** bundles the server, emulator browser and tunnel tool.
Its window combines the mode selector, game folder, room settings, live
player count and controls for starting, stopping and joining the room. The
operator can leave every seat to browser players.
Both disc policies support the dedicated room. Quitting the app stops the
room and asks for confirmation if players are connected or reserved.

The **Python launcher** gives you a source checkout and control over the
emulator build. It uses a terminal and separately installed tools. Its
local-file mode uses the creator's browser to run the room, so keep that tab
open. Use the source workflow for local development or to try a host
architecture outside the packaged app.

[Join and race](multiplayer.md) · [Exact test coverage](verification.md)
