# Windows downloads and first launch

**Sled Storm Browser 1.8.1** is a free download for **Windows 10 and 11 x64**.
Both downloads include the same launcher, emulator and local room server.
Choose one based on where you want to keep your profiles.

| Download | Best for | How to open |
| --- | --- | --- |
| **[Portable ZIP](https://github.com/watscho/sledstorm-browser/releases/download/v1.8.1/SledStorm-1.8.1-win-x64-portable.zip)** | A self-contained folder you can move | Right-click the ZIP, choose **Extract All** and run `SledStorm.exe` in the extracted folder. |
| **[Setup EXE](https://github.com/watscho/sledstorm-browser/releases/download/v1.8.1/SledStorm-1.8.1-win-x64-setup.exe)** | A Start menu shortcut on your PC | Run the installer for your Windows account, then open **Start → Sled Storm**. |

[Release notes](https://github.com/watscho/sledstorm-browser/releases/tag/v1.8.1) · [SHA256SUMS](https://github.com/watscho/sledstorm-browser/releases/download/v1.8.1/SHA256SUMS) · [Check a download](#check-a-download) · [macOS downloads](sled-storm-server.md#downloads)

> [!IMPORTANT]
> Both packages are unsigned. Windows may display a warning. Verify the
> [checksum](#check-a-download) before running the file. If your device blocks
> the launcher, leave its security protections enabled.

## Before you start

- Install Microsoft Edge in its standard Program Files location and make sure
  .NET Framework 4.8 is available. The launcher includes its own Node.js runtime.
- Bring your own **Sled Storm for PlayStation, PAL SLES-02194**. Put one CUE
  file and all eleven BIN tracks in the same folder. Keep the filenames
  referenced by the CUE. [Disc requirements](setup.md#add-the-game-files)
- The game, BIOS and saves are not included. Solo and local rooms work
  without an internet invitation or a tunnel.

## Play on one PC

1. Open the launcher and choose **Browse...**. Select the folder containing
   the CUE and BIN files.
2. **Solo** — choose **Play solo**. You can also select your game files
   in the browser when the game opens.
3. **Local multiplayer** — set the PAL room options, choose **Start room**,
   select a player profile and click **Join room**. Repeat **Join room**
   with a different profile for each additional player, up to four.
   Each profile opens a separate Edge window on the same PC.
4. Keep the launcher open during play. Use the same profile to rejoin.
   During a save restore, select the profile that loaded the save and
   choose **Reconnect**. If the local launch address expires after 30 seconds,
   click **Join room** again.

Since version 1.5.1, **Start room** also starts Cloudflare Tunnel. Once **Online multiplayer ready**
appears, use **Copy Invite**. Guests need their own game files. The room stays
available locally during automatic reconnection. After a failure, open
**Details** and use **Retry Connection** without restarting the game.
If the message says that Cloudflare refused an address, wait a while first.
Share the new link after the tunnel reconnects.
To join a room hosted elsewhere, [open its invitation in a desktop browser](multiplayer.md).
See [controls, graphics and saves](browser-lobby.md) to set up each player.

## Profiles and updates

| Format | Profile location | When updating |
| --- | --- | --- |
| Portable | `Data` beside `SledStorm.exe` | Extract the new ZIP into a writable folder and move your `Data` folder across. Keep `portable.flag` beside the executable. |
| Setup | `%LOCALAPPDATA%\Sled Storm\Profiles` | Reinstall with the same Windows account. Profiles survive reinstall and uninstall. |

Close the launcher and game windows first. The two formats keep separate
profiles. Export important saves before switching formats or computers.

## Check a download

Download [SHA256SUMS](https://github.com/watscho/sledstorm-browser/releases/download/v1.8.1/SHA256SUMS) and the package of your choice. In the download
folder, open PowerShell and run the matching command on the original file.

**Portable**

```powershell
Get-FileHash -Algorithm SHA256 .\SledStorm-1.8.1-win-x64-portable.zip
```

**Setup**

```powershell
Get-FileHash -Algorithm SHA256 .\SledStorm-1.8.1-win-x64-setup.exe
```

Compare the full hash with the line for your filename in `SHA256SUMS`.
Uppercase and lowercase letters are equivalent. If the values differ,
discard the file and download it again from the [release page](https://github.com/watscho/sledstorm-browser/releases/tag/v1.8.1).

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Portable cannot find a file or save a profile | Extract the entire archive to a writable folder. Keep all files together. |
| **Start room** is unavailable | Select a valid game folder first. Check that the CUE names every BIN correctly. |
| The local server cannot start | Close other launcher instances and check that local ports 8000 and 8006 are free. |

## Test coverage

The [desktop workflow](desktop-release.md) tests Portable and Setup on Windows Server with
four isolated Edge profiles, seat recovery, reinstall and profile preservation on uninstall.
A full four-player race on Windows 10 and 11 remains unverified.

[Release sources](https://github.com/watscho/sledstorm-browser/tree/v1.8.1) · [Third-party notices](../THIRD_PARTY_NOTICES.md)
