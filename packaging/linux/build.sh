#!/usr/bin/env bash
# Run only on the approved standard hosted runner. No downloaded install scripts.
set -euo pipefail
if [[ ${SLED_DESKTOP_RELEASE:-} == 1 ]]; then
    [[ $GITHUB_REF == refs/heads/main &&
       $GITHUB_WORKFLOW_REF == watscho/sledstorm-browser/.github/workflows/desktop-release.yml@refs/heads/main &&
       ( $GITHUB_EVENT_NAME == push || $GITHUB_EVENT_NAME == workflow_dispatch ) ]]
else
    [[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == refs/heads/l4-linux-tests ]]
fi
[[ $GITHUB_ACTIONS == true && $RUNNER_ENVIRONMENT == github-hosted && $RUNNER_OS == Linux &&
   $RUNNER_ARCH == X64 &&
   $GITHUB_REPOSITORY == watscho/sledstorm-browser && $GITHUB_REPOSITORY_ID == 1448534235 &&
   $GITHUB_ACTOR == watscho && $GITHUB_TRIGGERING_ACTOR == watscho && $GITHUB_RUN_ATTEMPT == 1 ]]
unset NODE_PATH NODE_OPTIONS
umask 022
work=$(mktemp -d "$RUNNER_TEMP/l4.XXXXXXXX")
out="$RUNNER_TEMP/l4-results"
mkdir "$out"
version=$(cat VERSION)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
image="$out/SledStorm-$version-x86_64.AppImage"
deb="$out/sled-storm_${version}_amd64.deb"

fetch() {
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
        --retry 4 --retry-all-errors --max-time 120 -o "$work/$1" "$2"
    printf '%s  %s\n' "$3" "$work/$1" | sha256sum -c -
}
fetch node.tar.xz https://nodejs.org/dist/v26.13.1/node-v26.13.1-linux-x64.tar.xz \
    5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864
fetch runtime https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64 \
    617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46
fetch AppImage-LICENSE.txt https://raw.githubusercontent.com/AppImage/type2-runtime/fedfad51acc2860b2916a1eef32ba4a500ff31ef/LICENSE \
    aa154fc9070614bbe7921f89db11efd1dba7a1f3a41685958110e2230f9c0ca1
tar -xJf "$work/node.tar.xz" -C "$work" --strip-components=2 node-v26.13.1-linux-x64/bin/node
node="$work/node"
"$node" -e 'if(process.arch !== "x64" || process.version !== "v26.13.1") process.exit(1)'
ws=https://registry.npmjs.org/ws/-/ws-8.23.2.tgz
curl -fsSL --proto '=https' --proto-redir '=https' --retry 4 --retry-all-errors --max-time 60 "$ws" -o "$work/ws.tgz"
"$node" packaging/windows/verify-ws.mjs "$work/ws.tgz" "$ws"
tar -xzf "$work/ws.tgz" -C "$work"
"$node" --test server/test/linux-package.test.mjs web/{launch-mode,retroarch-pacing,retroarch-netplay,room-restore}.test.mjs
/usr/bin/python3 -B packaging/linux/test_launcher.py
/usr/bin/python3 -B packaging/linux/test_draft.py

"$node" packaging/linux/payload.mjs "$work"
payload="$work/payload"
chmod 755 "$payload/node" "$payload/AppRun"
desktop-file-validate "$payload/sled-storm.desktop"
# Qualify a separate copy with fixtures. Neither package includes test data.
tests="$work/tests"
cp -a "$payload" "$tests"
mkdir "$tests/server/test"
cp server/test/{fixtures,windows-launcher.test}.ts "$tests/server/test/"
cp research/network/{retroarch-relay.test,fake-browser}.mjs "$tests/research/network/"
"$node" --test "$tests/server/test/windows-launcher.test.ts" "$tests/research/network/retroarch-relay.test.mjs"

if [[ ${SLED_DESKTOP_RELEASE:-} == 1 ]]; then
    cp server/test/live-tunnel.mjs "$tests/server/test/"
    "$node" "$tests/server/test/live-tunnel.mjs" "$payload"
fi

appdir="$work/AppDir"
mkdir "$appdir"
cp -a "$payload" "$appdir/sled-storm"
cd "$appdir"
ln -s sled-storm/AppRun AppRun
ln -s sled-storm/sled-storm.desktop sled-storm.desktop
ln -s sled-storm/sled-storm.png sled-storm.png
ln -s sled-storm.png .DirIcon
cd "$GITHUB_WORKSPACE"
mksquashfs "$appdir" "$work/app.squashfs" -noappend -all-root -comp gzip -no-progress
cat "$work/runtime" "$work/app.squashfs" > "$image"
chmod 755 "$image"

pkg="$work/debian"
mkdir -p "$pkg/DEBIAN" "$pkg/opt" "$pkg/usr/bin"
cp -a "$payload" "$pkg/opt/sled-storm"
ln -s /opt/sled-storm/AppRun "$pkg/usr/bin/sled-storm"
install -Dm644 "$payload/sled-storm.desktop" "$pkg/usr/share/applications/sled-storm.desktop"
install -Dm644 "$payload/sled-storm.png" "$pkg/usr/share/icons/hicolor/256x256/apps/sled-storm.png"
cat > "$pkg/DEBIAN/control" <<CONTROL
Package: sled-storm
Version: $version
Section: games
Priority: optional
Architecture: amd64
Maintainer: watscho <watscho@users.noreply.github.com>
Depends: python3 (>= 3.9), python3-gi, gir1.2-gtk-3.0, libc6 (>= 2.28), libstdc++6, libgcc-s1
Suggests: google-chrome-stable | chromium
Description: Sled Storm local launcher
 Play solo or host a local room with your own disc and a system Chrome or Chromium browser.
CONTROL
dpkg-deb --build --root-owner-group "$pkg" "$deb"
[[ $(dpkg-deb -f "$deb" Architecture) == amd64 && $(dpkg-deb -f "$deb" Version) == "$version" ]]
(cd "$work" && "$image" --appimage-extract > /dev/null)
app_root="$work/squashfs-root/sled-storm"
diff -qr "$payload" "$app_root"

export XDG_DATA_HOME="$work/Локальный профиль"
data="$XDG_DATA_HOME/sled-storm"
chrome=$(command -v google-chrome)
"$chrome" --version
check_launcher() {
    timeout 60s xvfb-run -a "$@" --smoke
    timeout 60s xvfb-run -a "$@" --smoke
    test -f "$data/launcher.lock"
    echo "GTK launched twice, served packaged solo and exited cleanly"
}
check_profiles() {
    local profiles
    profiles=$(mktemp -d "$work/browser.XXXXXXXX")
    timeout 165s "$1/node" packaging/linux/profiles.mjs "$1" "$chrome" "$profiles"
}
check_profiles_saved() {
    for number in 1 2 3 4; do
        [[ $(cat "$data/Player-$number/marker") == "profile $number" ]]
    done
}
check_launcher "$image" --appimage-extract-and-run
check_profiles "$app_root"
for number in 1 2 3 4; do
    mkdir -p "$data/Player-$number"
    echo "profile $number" > "$data/Player-$number/marker"
done
sudo dpkg -i "$deb"
diff -qr "$payload" /opt/sled-storm
desktop-file-validate /usr/share/applications/sled-storm.desktop
check_launcher /usr/bin/sled-storm
check_profiles /opt/sled-storm
check_profiles_saved
sudo dpkg -i "$deb"
diff -qr "$app_root" /opt/sled-storm
check_launcher /usr/bin/sled-storm
check_profiles_saved
sudo dpkg -r sled-storm
[[ ! -e /opt/sled-storm && ! -L /usr/bin/sled-storm && ! -e /usr/share/applications/sled-storm.desktop ]]
check_profiles_saved
echo "DEB install, reinstall, removal and profile persistence passed"
cd "$out"
sha256sum "$(basename "$image")" "$(basename "$deb")" > SHA256SUMS
sha256sum -c SHA256SUMS
echo "sums=$(sha256sum SHA256SUMS | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
