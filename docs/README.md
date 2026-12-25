# Documentation

## Download and launch

**Free desktop release 1.6.0** · [Release notes](https://github.com/watscho/sledstorm-browser/releases/tag/v1.6.0) · [SHA256SUMS](https://github.com/watscho/sledstorm-browser/releases/download/v1.6.0/SHA256SUMS)

Choose one file and verify its checksum. Solo and local rooms run on one computer.
Internet invitations use Cloudflare Tunnel. Supply your own game files. Windows and Linux packages
are unsigned. The Mac app uses an ad-hoc signature without notarization.

| Platform | Free downloads | Start here |
| --- | --- | --- |
| **Windows 10 and 11 x64** · 1.6.0 | [Portable ZIP](https://github.com/watscho/sledstorm-browser/releases/download/v1.6.0/SledStorm-1.6.0-win-x64-portable.zip) · [Setup EXE](https://github.com/watscho/sledstorm-browser/releases/download/v1.6.0/SledStorm-1.6.0-win-x64-setup.exe) | [Verify the download and start playing](windows.md) |
| **Linux x86-64** · 1.6.0 | [AppImage](https://github.com/watscho/sledstorm-browser/releases/download/v1.6.0/SledStorm-1.6.0-x86_64.AppImage) · [DEB](https://github.com/watscho/sledstorm-browser/releases/download/v1.6.0/sled-storm_1.6.0_amd64.deb) | [Verify the download and start playing](linux.md) |
| **macOS 15+** · Apple Silicon | [DMG](https://github.com/watscho/sledstorm-browser/releases/download/v1.6.0/Sled-Storm-Server-1.6.0-macos-arm64.dmg) · [App ZIP](https://github.com/watscho/sledstorm-browser/releases/download/v1.6.0/Sled-Storm-Server-1.6.0-macos-arm64.zip) · [Standalone ZIP](https://github.com/watscho/sledstorm-browser/releases/download/v1.6.0/Sled-Storm-Server-1.6.0-sea-macos-arm64.zip) | [Install and open the Mac app](sled-storm-server.md#downloads) |

**Windows quick start** — Extract the Portable ZIP and open `SledStorm.exe`,
or run Setup and choose **Start → Sled Storm**. Select your PAL game folder
with **Browse...**, then **Play solo**. Both packages are unsigned.
[Check SHA-256](windows.md#check-a-download) before launch.

**Linux quick start** — [Verify SHA-256](linux.md#verify-your-download).
Run the [AppImage](linux.md#appimage) or install the [DEB](linux.md#debian-package).
Select **Choose** to open your game folder, then **Solo** or **Start room**.
Both formats share the same four local player profiles.

**macOS quick start** — Open the DMG, drag **Sled Storm Server** to **Applications** and select your game folder.

## Play or host

| Guide | Use it for |
| --- | --- |
| [Devices and browsers](platforms.md) | Choose a setup on Apple Silicon, Intel Mac, Windows or Linux. |
| [Playing with friends](multiplayer.md) | Join, pick game data, start a race and reconnect. |
| [Controls, graphics and saves](browser-lobby.md) | Configure your player and manage checkpoints. |
| [macOS downloads and launcher](sled-storm-server.md#downloads) | Choose a DMG, app ZIP or standalone ZIP. Install, upgrade and host from the launcher. |
| [Windows launcher](windows.md#play-on-one-pc) | Start a local room, join with separate profiles and keep your saves when updating. |
| [SEA from the terminal](sled-storm-server.md#run-sea-from-the-terminal) | Run or build the standalone server and manage its room from the terminal. |
| [Python source setup](setup.md) | Install dependencies, build the emulator and run from the terminal. |

## Maintain or release

[Build and verify a desktop release](desktop-release.md)

| Reference | Use it for |
| --- | --- |
| [Release checklist and verification](verification.md) | Build the release files, check their digests and review compatibility coverage. |
| [Emulator and networking architecture](browser-emulator.md) | Trace the runtime, Netplay, rendering, game-data delivery and saves. |
| [PAL progression preset](unlocked-profile.md) | Look up the audited memory fields and write guards. |
| [Contributing](../CONTRIBUTING.md) | Run checks and prepare changes. |
| [Changelog](../CHANGELOG.md) | Review version history. |
| [Third-party notices](../THIRD_PARTY_NOTICES.md) | Review license terms, source pins and bundled notices. |

## Engineering history

Completed P0–P5 work and earlier P6 notes are preserved in Git at
`a54e3880cccd2720dc724256536590a767ae0f61`. Start with the current
[release checklist](verification.md#release-checklist) for outstanding work.

```sh
git show a54e388:docs/sea-server-plan.md
git ls-tree -r --name-only a54e388 docs/superpowers/plans/
git show a54e388:docs/superpowers/plans/2026-11-22-p6-release-package.md
git show a54e388:docs/verification.md
```
