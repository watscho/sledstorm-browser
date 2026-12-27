# Release checklist and verification

## Current status

**Sled Storm Browser 1.8.2** provides [seven desktop downloads](README.md#download-and-launch)
with a shared SHA256SUMS. The three desktop launchers use one pinned emulator core.
See the [desktop release procedure](desktop-release.md) for what the checks cover.

Guest steering was measured on 25 December 2026 on one Apple M5 Pro with
macOS 27.2.1, headless Chromium 158.0.8127.0, a dedicated PAL room under
`shared-allowed` and a simulated tunnel on loopback. With 120 key changes
per build at a round trip of 80 ms, the median from key to steering was
150 ms before and 73 ms after. A solo race took 72 to 75 ms. The 1.6.0 core
passed a shorter check with two and four players. In every compared step
the console memory of all players matched the room. A real Cloudflare link
between two computers and physical controllers remain untested. Version 1.7.0
uses the same core. The core of 1.8.0 differs only in its build time.

The takeover by the backup route was checked on 27 December 2026 on one Mac
with macOS 27.2.1, real Quick Tunnels and Chromium 158.0.8127.0. Two headless
guests played in a dedicated PAL room while the main tunnel was frozen for
6 seconds or killed. Nobody started a race. Both kept their controllers and
about 50 frames per second, with at most 53 ms without a frame.
`server/test/live-takeover.mjs` repeats the check without game files. A dropped
route in a race between two networks remains untested.

Earlier results below describe their original builds and environments.

## Release checklist

### Console renderer, 27 December 2026

The console's own picture moved from the `dfxvideo` renderer to the SIMD
[rasterizer](browser-emulator.md#cameras-progression-and-technical-settings).
Checked on one Apple M5 Pro with macOS 27.2.1, the PAL disc and local builds
of the released core and the new one. Remote players and the macOS app were
not tested.

Both cores ran in Node.js 24.18.1 with the same pads for 900 or 1,000 steps:
a solo race, a four-player race, the setup menu and the way from the track
choice into a race. Every 50 steps the saved states were compared.

- Outside video memory every state matched between the cores.
- With the new core, video memory matched too with and without personal,
  widescreen, Enhanced 2× and split-screen views, and after loading a
  checkpoint in the middle of a race or menu.
- Personal and widescreen pictures, with and without Enhanced 2×, were
  identical in both cores.
- The original picture changed. A level is one of 32 steps of a color channel.

| Original picture, nine frames each | Pixels that differ | By more than two levels |
| --- | ---: | ---: |
| Solo race 4:3 | 72.7% | 9.5% |
| Four-player split screen | 70.0% | 11.0% |
| Setup menu | 30.4% | 5.6% |

About nine in ten of the larger differences match a neighboring pixel of the
old frame: textures are sampled at slightly different places. Side by side,
the frames looked alike.

Headless Chromium 158.0.8127.0 with Metal then played the same solo race from
the source tree's page. Windows of 300 steps alternated between the builds.
The first window of each page and windows that did not restore the race are
excluded, which leaves two to four windows per value. **Console** is the time
until the personal view starts, on steps that have one.

| Preset | Main thread per step, old → new | Console, old → new |
| --- | ---: | ---: |
| Performance | 5.21 → 4.70 ms (−10%) | not measured |
| Balanced | 6.96 → 6.40 ms (−8%) | 6.81 → 5.41 ms (−21%) |
| Quality with WebGL 2 | 7.29 → 6.58 ms (−10%) | 6.13 → 5.05 ms (−18%) |

The wall time of whole steps, which includes waits for sound and display,
varied too much between windows to show a difference. In Node.js a step of the
four-player race took 3.24 instead of 3.59 ms.

Two headless browsers also played a two-player race in a dedicated room on
loopback with the new core. In 616 steps with steering from both players,
console memory differed on 25. On each of these one browser had guessed the
other player's pad, and its replay reached the same memory as the other
browser. The second player then reloaded the page in the middle of the race.
After that all 30 full states compared, video memory included, were equal.

Release 1.8.2 pins a core built from fresh sources. Its WebAssembly differs
from the measured one only in the build time, and its loader is the same.
The standalone Mac server was built from these inputs and ran a dedicated room
on the PAL disc. Two headless browsers joined and advanced 50 steps per
second without falling behind. Its tunnel program was removed for this check.

### Current release checks

- [x] Exercise the single-screen launcher, mode switching and the controls
  for a running room in a desktop Chromium viewport.
- [x] Exercise cancellation during Save a ZIP and join with a local
  synthetic transfer, and switch to another game-data method.
- [x] Join a loopback PAL split-screen room with two Chromium profiles.

### Earlier results

- [x] Build the SEA application and package it with pinned Chromium,
  `cloudflared`, the prepared emulator and the required notices.
- [x] Inspect a fresh ZIP extraction under RELEASE-01 and run the SEA
  self-test. Rehearse Hardened Runtime signing.
- [x] Check the real room lifecycle, Safari local play, app replacement
  with a compatible autosave, and synthetic resumable transfers over
  Quick Tunnel on one Mac.
- [x] Check offline first launch and checkpoint restore in Chromium.
  Join a local PAL room with four Chromium profiles using mixed race
  views and check the HUD in each split-screen pane.

### Additional compatibility checks

- [ ] Install a downloaded DMG on a clean Apple Silicon Mac. Check Finder
  launch and reopen, offline first open, and native selection of a folder
  in Documents. Record consent, cancellation,
  invalid-folder rejection and TCC behavior separately.
- [ ] Check stop, quit and replacement on that Mac. Exercise sleep/wake,
  startup and recovery without internet, logout after Finder launch,
  and persistence of config, cache and compatible saves.
- [ ] Complete races with two, three and four physical players, including
  separate internet connections and a server operator who uses no
  controller. Check independent input, camera and HUD, shared pause,
  in-race rejoin, ownership transfer and restoration of an older
  compatible `.sledsave`. Record both runtime load and audio behavior.
- [ ] Qualify Firefox, native browser writes to a full volume and
  interruption during shutdown. Check gameplay and room responsiveness
  while a guest on another network downloads.
- [ ] Check the bundled Chromium identifier alongside a separate Chromium
  installation.

For each manual run, record macOS and browser versions, device count,
browser profile, network topology, disc policy, and the exact build.
Use lawfully obtained local copies for physical-device races and synthetic
files for public transfer checks. Record console steps/s, browser
animation pacing, painted FPS and input latency as separate measurements.

## Build and verify the release files

Use Apple Silicon. Prepare the pinned emulator in the checkout using the
[source build steps](setup.md#one-time-setup), then run:

```sh
npm ci --prefix server
npm run verify --prefix server
npm run package:macos:release --prefix server
(cd dist/macos && shasum -a 256 -c SHA256SUMS.txt)
```

The builder mounts the DMG read-only and checks the Applications link and
the app bundle. It checks the app ZIP after extraction, then extracts the
standalone ZIP and runs the server's self-test. Both app checks cover the
file inventory, pinned runtime, notices and ad-hoc signatures. Publish the
DMG, both ZIPs and `SHA256SUMS.txt` from `dist/macos/` together with the
matching Git tag. Supply disc files separately.

## Node SEA macOS preview qualification

The recorded 1.1.0 candidate is from clean revision `c3449d6`, tested on one
Apple M1 Pro with macOS 27.2.1 (26B131). It passed all 11 checks in
`npm run verify --prefix server`, including 30 packaged smoke tests.
Both ZIP extractions passed RELEASE-01 and all five SEA self-tests.

| Archive suffix | Recorded SHA-256 |
| --- | --- |
| `-preview.zip` | `e19437a1e3adf678981dc33dab9cdeb6d64c3efd299b8d722e9e71f3c4a5762e` |
| `-rehearsal.zip` | `8c0aad980c96dbc35c6503360b7ed6699896916a182051a6171af3bdf1456943` |

The rehearsal validated 18 hardened signatures. Chromium in that
ad-hoc rehearsal hit a dyld Team ID restriction. The regular preview
ran Chromium for a real PAL room.

| Check | Result and scope |
| --- | --- |
| App lifecycle and saves | On the development Mac, LaunchServices reopened the same room with the admin tab closed. Stop and Quit released owned listeners and processes. Replacement kept config and cache. Safari restored a pre-replacement autosave and returned to LIVE. A manual save attempt reported a changed room state. |
| Safari and folder selection | Safari 27.2 Private Browsing reached LIVE on loopback with CUE/BIN, a stored ZIP and the server download. Canceling a second ZIP choice kept the checked ZIP. The native admin folder chooser opened and closed on Quit. Selection, cancellation and TCC on a clean Mac remain open. |
| Native rebuild and disk pressure | The pinned build compiled. Generated JS matched the candidate and WASM matched after normalizing four build timestamp strings. A full 24 MiB HFS+ test image produced `ENOSPC`; the ZIP helper kept the earlier file and memory archive through a filesystem adapter. |
| DATA-05 and DATA-06 | Across real HTTPS Quick Tunnel, Chromium reused two of nine parts after interruption and requested the other seven. After one saved part was corrupted, it requested only that part. The portable ZIP matched the manifest's SHA-256. |
| DATA-08 | A second HTTPS origin started with zero kept parts and accepted the exported ZIP without fetching chunks. |
| Public transfer limits | A 24-request burst returned HTTP 503 with `Retry-After: 2` on overflow. Metadata returned in 199 ms while the room stayed open. Separate checks confirmed four active slots and sixteen waiting. Injected 504s stopped at 2,601 ms with a 2,500 ms test budget. |

The synthetic public transfer used Chromium 158.0.8127.0 and
`cloudflared` 2026.10.7, one internet connection and a stand-in dedicated
worker. This establishes data transfer through a live tunnel. The
remaining gameplay and separate-device tests are listed above.

## 1.1.0 verification summary

The 1.1.0 source release was checked on one Mac. Browser logic, relay,
launcher HTTP, native viewport isolation and real IndexedDB checks
passed. Chrome restored real manual and automatic checkpoints in fresh
dedicated rooms. Graphics presets, diagnostics and the save library
were exercised. Browser and core timing were measured separately.

## 1.0.0 verification summary

Chrome on macOS exercised remembered ZIP handles and permission
renewal. Browser, Netplay, HTTP and native viewport tests passed.
The earlier verification record describes the hardware and network
limits of the source release.

## 0.9.0 verification summary

The 0.9-series record documents the original PAL multiplayer
qualification, including dedicated and browser-hosted Pine Valley runs
and follow-up fixes for personal-camera rendering during the opening
sweep, lap crossings and race finish. These runs do not establish current
cross-device coverage.

[Historical test reports and engineering plans](README.md#engineering-history)
remain available in Git.
