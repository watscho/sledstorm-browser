# Linux launcher · x86-64

Free unsigned test build for 64-bit Intel and AMD desktops. Tested configuration is Ubuntu 24.04 with Google Chrome. The AppImage and DEB include the same launcher, Node.js, emulator and local server. Choose one package. A game disc, external BIOS and saves are not included.

## Before launch

Use a normal desktop account with system Python 3.9 or newer, PyGObject for GTK 3 and a current native Google Chrome or Chromium installation. The launcher checks /usr/bin/google-chrome-stable, /usr/bin/google-chrome and /usr/bin/chromium. Sandboxed Snap and Flatpak browser wrappers are untested. Keep the browser sandbox enabled.

Download your package and **SHA256SUMS** to the same folder. Run **sha256sum --ignore-missing -c SHA256SUMS** there. Check that the selected filename reports **OK**. Stop on any mismatch.

## AppImage

No system installation of the launcher is needed. On Ubuntu, install any missing GTK bindings with **sudo apt install python3-gi gir1.2-gtk-3.0**. In the download folder run

~~~sh
chmod +x SledStorm-1.4.0-x86_64.AppImage
./SledStorm-1.4.0-x86_64.AppImage
~~~

If your desktop cannot mount AppImages with FUSE, use **./SledStorm-1.4.0-x86_64.AppImage --appimage-extract-and-run**. This mode needs temporary disk space. Remove the AppImage file to uninstall.

## Debian package

On Ubuntu or compatible Debian systems run

~~~sh
sudo apt install ./sled-storm_1.4.0_amd64.deb
sled-storm
~~~

Or open **Sled Storm** in the application menu. To uninstall, run **sudo apt remove sled-storm**. Both packages retain the same settings, saves and profile directories in **~/.local/share/sled-storm** or **$XDG_DATA_HOME/sled-storm**. Close the launcher and its game windows before switching packages or updating.

## Start playing

1. Use **Choose** to select your own Sled Storm for PlayStation folder. For PAL SLES-02194, keep the CUE and all eleven referenced BIN tracks together with their original filenames.
2. Select a player profile. **Solo** can also load your files in the browser.
3. For up to four players on this computer, set the PAL options, click **Start room**, then **Join room** once per distinct player profile. Keep the launcher open. Use the same profile to reconnect or return after loading a save.
4. Save your progress before stopping the room. Export important saves from the game as a separate backup.

Public invitations require an approved internet service and are unavailable in this preview. Local sessions require no tunnel. The automated four-profile test uses synthetic state. It does not measure race performance.
