# Sled Storm Browser

<p align="center">
  <img src="docs/images/sled-storm-pal-cover.jpg" alt="Sled Storm PlayStation PAL cover art" width="320">
</p>

Play the original **Sled Storm** (PlayStation, 1999) on your computer. Race
solo or with up to four players, on one computer or over the internet.

## Download

| Your computer | Download | How to open |
| --- | --- | --- |
| **Windows** 10 or 11 | **[Setup EXE](https://github.com/watscho/sledstorm-browser/releases/download/v1.8.1/SledStorm-1.8.1-win-x64-setup.exe)** | Run it, then open **Start → Sled Storm**. |
| | [Portable ZIP](https://github.com/watscho/sledstorm-browser/releases/download/v1.8.1/SledStorm-1.8.1-win-x64-portable.zip) | Extract all files, then run `SledStorm.exe`. |
| **macOS** 15 or later, Apple Silicon | **[DMG](https://github.com/watscho/sledstorm-browser/releases/download/v1.8.1/Sled-Storm-Server-1.8.1-macos-arm64.dmg)** | Drag **Sled Storm Server** into **Applications** and open it. |
| **Linux** x86-64 | **[AppImage](https://github.com/watscho/sledstorm-browser/releases/download/v1.8.1/SledStorm-1.8.1-x86_64.AppImage)** | [Make it executable and run it](docs/linux.md#appimage). |
| | [DEB](https://github.com/watscho/sledstorm-browser/releases/download/v1.8.1/sled-storm_1.8.1_amd64.deb) | [Install it](docs/linux.md#debian-package), then open **Sled Storm** from the application menu. |

Windows needs Microsoft Edge and .NET Framework 4.8. Linux needs Chrome or
Chromium, Python 3 and GTK 3. The Mac app brings everything with it.

Your system may warn you on first launch, because Windows and Linux files are
unsigned and the Mac app is not notarized by Apple. To check a file before
opening it, compare it with
[SHA256SUMS](https://github.com/watscho/sledstorm-browser/releases/download/v1.8.1/SHA256SUMS):
[Windows](docs/windows.md#check-a-download) ·
[macOS](docs/sled-storm-server.md#downloads) ·
[Linux](docs/linux.md#verify-your-download).

## Play

1. Get your [game files](#game-files) ready in one folder.
2. Open the launcher and choose that folder.
3. Start the game:

| | Solo | With friends |
| --- | --- | --- |
| **Windows** | **Play solo** | **Start room**, then **Join room** |
| **macOS** | **Single Player**, then **Play** | **Multiplayer**, then **Start Server** |
| **Linux** | **Solo** | **Start room**, then **Join room** |

To invite friends over the internet, wait for **Online multiplayer ready**,
click **Copy Invite** and send them the link.

**Got an invitation?** You don't need to install anything. Open the link in a
desktop browser, choose your game files and join.

## Game files

The game is not included. You need your own copy of this exact version:

- **Sled Storm (Europe) (En,Fr,De,Es)** for PlayStation, PAL, **SLES-02194**
- One CUE file and all eleven BIN tracks, in one folder, with their original names

The USA version, the demo, and ISO or CHD images are not supported.
[How to check your files](docs/setup.md#add-the-game-files)

## Help

- [Windows](docs/windows.md) · [macOS](docs/sled-storm-server.md) · [Linux](docs/linux.md)
- [Playing with friends](docs/multiplayer.md)
- [Controls, graphics and saves](docs/browser-lobby.md)
- [Supported devices and browsers](docs/platforms.md)
- [What's new](CHANGELOG.md) · [Earlier releases](https://github.com/watscho/sledstorm-browser/releases)
- For developers: [build and run from source](docs/setup.md) · [all documentation](docs/README.md)

## Credits

Copyright (c) 2026 Vacho Aivazov. Released under the [GNU AGPL-3.0](LICENSE);
versions up to 1.7.0 used the MIT license. See the
[third-party notices](THIRD_PARTY_NOTICES.md). Cover scan from
[PSX Data Center](https://psxdatacenter.com/images/hires/P/S/SLES-02194/SLES-02194-F-ALL.html).
