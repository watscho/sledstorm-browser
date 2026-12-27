# Linux downloads and first launch

**Sled Storm Browser 1.7.0** is a free download for **Linux x86-64** on Intel and AMD desktops.
Choose one package. Both include the launcher, Node.js, emulator and local server.
Bring your own game files. The packages contain no game disc, external BIOS or saves.

| Download | Choose this if you want to… |
| --- | --- |
| **[AppImage](https://github.com/watscho/sledstorm-browser/releases/download/v1.7.0/SledStorm-1.7.0-x86_64.AppImage)** | Run the launcher from a single file without installing it. |
| **[DEB](https://github.com/watscho/sledstorm-browser/releases/download/v1.7.0/sled-storm_1.7.0_amd64.deb)** | Install on Ubuntu or Debian and launch from the application menu. |

[Release notes](https://github.com/watscho/sledstorm-browser/releases/tag/v1.7.0) · [SHA256SUMS](https://github.com/watscho/sledstorm-browser/releases/download/v1.7.0/SHA256SUMS)

## Before launch

Use a regular desktop account with system Python 3.9 or newer, PyGObject for GTK 3 and a current native Google Chrome or Chromium installation. The launcher checks `/usr/bin/google-chrome-stable`, `/usr/bin/google-chrome` and `/usr/bin/chromium`. Snap and Flatpak browser wrappers are untested. Keep the browser sandbox enabled.

## Verify your download

Both packages are unsigned. Save [SHA256SUMS](https://github.com/watscho/sledstorm-browser/releases/download/v1.7.0/SHA256SUMS) and your chosen package in the same folder. Open a terminal in that folder and run

~~~sh
sha256sum --ignore-missing -c SHA256SUMS
~~~

Continue only if the exact filename you downloaded reports **OK**.
If the check fails, discard the file and download it again from the release page.

## AppImage

On Ubuntu, install any missing GTK bindings with `sudo apt install python3-gi gir1.2-gtk-3.0`. In the download folder run

~~~sh
chmod +x SledStorm-1.7.0-x86_64.AppImage
./SledStorm-1.7.0-x86_64.AppImage
~~~

If your desktop cannot mount AppImages with FUSE, use the following command. This mode needs temporary disk space.

~~~sh
./SledStorm-1.7.0-x86_64.AppImage --appimage-extract-and-run
~~~

Remove the AppImage file to uninstall.

## Debian package

On Ubuntu or compatible Debian systems run

~~~sh
sudo apt install ./sled-storm_1.7.0_amd64.deb
sled-storm
~~~

Or open **Sled Storm** in the application menu. To uninstall, run `sudo apt remove sled-storm`.

## Profiles and updates

Both packages use the same settings and browser profiles in `~/.local/share/sled-storm` or `$XDG_DATA_HOME/sled-storm`. Close the launcher and its game windows before switching packages or updating. Removing the launcher leaves this folder in place.

## Start playing

1. Use **Choose** to select your own Sled Storm for PlayStation folder. For PAL SLES-02194, keep the CUE and all eleven referenced BIN tracks together with their original filenames.
2. Select a player profile. **Solo** can also load your files in the browser.
3. For up to four players on this computer, set the PAL options, click **Start room**, then **Join room** once per distinct player profile. Keep the launcher open. Use the same profile to reconnect or return after loading a save.
4. Save your progress before stopping the room. Export important saves from the game as a separate backup.

Since version 1.5.1, **Start room** also starts Cloudflare Tunnel. Once **Online multiplayer ready**
appears, use **Copy Invite**. Guests need their own game files. The room stays
available locally during automatic reconnection. After a failure, open
**Details** and use **Retry Connection** without restarting the game.
If the message says that Cloudflare refused an address, wait a while first.
Share the new link after the tunnel reconnects.

## Automated checks

The [Ubuntu 24.04 checks](desktop-release.md) use Google Chrome. For both formats they repeat startup, load the solo page, reconnect four players and compare restored synthetic state byte for byte. They verify that all four profile markers survive DEB reinstall and removal. The AppImage runs in extract-and-run mode. FUSE mounting, other distributions and racing with a real disc remain unverified.
