## Download Sled Storm Browser @VERSION@

Play solo, host a local room or invite friends online. Local play continues while the launcher reconnects. Use **Copy Invite** again after reconnecting. Choose **one** package. Bring your own PlayStation PAL SLES-02194 game folder with one CUE and eleven BIN tracks. The game, BIOS and saves are not included.

| System | Download | First launch |
| --- | --- | --- |
| macOS 15+ · Apple Silicon | [DMG](https://github.com/watscho/sledstorm-browser/releases/download/v@VERSION@/Sled-Storm-Server-@VERSION@-macos-arm64.dmg) · [App ZIP](https://github.com/watscho/sledstorm-browser/releases/download/v@VERSION@/Sled-Storm-Server-@VERSION@-macos-arm64.zip) | Drag **Sled Storm Server** into **Applications**. |
| macOS 15+ · Terminal | [Standalone SEA ZIP](https://github.com/watscho/sledstorm-browser/releases/download/v@VERSION@/Sled-Storm-Server-@VERSION@-sea-macos-arm64.zip) | Extract the whole folder and run `./SledStormServer panel`. |
| Windows 10 and 11 · x64 | [Portable ZIP](https://github.com/watscho/sledstorm-browser/releases/download/v@VERSION@/SledStorm-@VERSION@-win-x64-portable.zip) · [Setup EXE](https://github.com/watscho/sledstorm-browser/releases/download/v@VERSION@/SledStorm-@VERSION@-win-x64-setup.exe) | Extract Portable and open **SledStorm.exe**, or install Setup and open **Sled Storm**. Requires Edge and .NET Framework 4.8. |
| Linux · x86-64 | [AppImage](https://github.com/watscho/sledstorm-browser/releases/download/v@VERSION@/SledStorm-@VERSION@-x86_64.AppImage) · [DEB](https://github.com/watscho/sledstorm-browser/releases/download/v@VERSION@/sled-storm_@VERSION@_amd64.deb) | Make the AppImage executable or install the DEB. Requires system Python 3, GTK 3 with PyGObject, and native Chrome or Chromium. |

Check your chosen file against [SHA256SUMS](https://github.com/watscho/sledstorm-browser/releases/download/v@VERSION@/SHA256SUMS). Windows and Linux packages are unsigned. The Mac app uses an ad-hoc signature without Apple notarization. Keep device protections enabled.

**New in this version.** The game needs less processor time: 8 to 10% less per step in Chromium on an Apple M5 Pro. The original 4:3 picture, split screen and the menus look slightly different in shading and texture edges. Widescreen races and personal cameras look the same. Saved games keep working. For multiplayer only the host needs to update. The Mac ZIPs now also unpack cleanly with `unzip`.

**Multiplayer.** All three platforms create private internet invitations using Cloudflare Tunnel. Windows and Linux guests need their own game files. Export important saves before updating. See the [installation and profile guides](https://github.com/watscho/sledstorm-browser/blob/@SHA@/docs/README.md#download-and-launch).

The packages share the same verified emulator core, renderer and player synchronization code. Automated recovery checks use synthetic state. They do not qualify a real four-player race on every system.

[Source code](https://github.com/watscho/sledstorm-browser/tree/@SHA@) · [Build and tests](https://github.com/watscho/sledstorm-browser/actions/runs/@RUN@) · [Change log](https://github.com/watscho/sledstorm-browser/blob/@SHA@/CHANGELOG.md) · [Third-party notices](https://github.com/watscho/sledstorm-browser/blob/@SHA@/THIRD_PARTY_NOTICES.md)
