# Release 1.8.2 · handoff

This tree is version **1.8.2**. The [releases page](https://github.com/watscho/sledstorm-browser/releases) shows whether it is published. If not, follow the steps below.

**New** — The core draws the console's own picture with the SIMD renderer, which takes 8 to 10% less processor time per step in the browser. The original 4:3 picture, split screen and the menus look slightly different. See the [changelog](CHANGELOG.md). The game itself runs as before, and saved games keep working. Guests load the page and the core from the host, so only the host has to update. The renderer, the emulator assets and the licenses are the ones of 1.8.0.

**Checked** — All source tests, the native emulator tests and a complete Mac build with its smoke tests. The three Mac packages were also built from the pinned inputs, as the workflow does. The standalone Mac server then ran a room on the real disc with two test players on one computer, without its tunnel program. The new renderer was [compared with the old one](docs/verification.md#console-renderer-27-december-2026). The Windows and Linux packages are only built and checked by the release workflow. Not tested: a race with players on other computers.

**Publish**

1. Push the `release-inputs-1.8.2` branch. The workflow downloads the emulator core from its commit.
2. Push the prepared release commit to public `main` as the owner. The change to `VERSION` starts **Desktop release draft**. For fixes use a fresh workflow dispatch on main.
3. Verify the draft revision, the seven packages and SHA256SUMS as described in [the release guide](docs/desktop-release.md#publish-after-approval).
4. Publish only the verified draft when authorized. Check the tag and all eight downloads anonymously.
