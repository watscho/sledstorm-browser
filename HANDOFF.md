# Release 1.8.1 · handoff

This tree is version **1.8.1**. The [releases page](https://github.com/watscho/sledstorm-browser/releases) shows whether it is published. If not, follow the steps below.

**New** — The **Game files** tab names the disc version a player needs, above the choice of files or a ZIP. The README starts with the downloads for every platform. See the [changelog](CHANGELOG.md). Nothing in the game, the launchers or multiplayer changed, and solo saves keep working. The emulator core, the renderer and the other release inputs are the ones of 1.8.0.

**Checked** — All source tests and a complete Mac build with its smoke tests. The Windows and Linux packages are only built and checked by the release workflow. Not tested: a race on a real disc.

**Publish**

1. Keep the `release-inputs-1.8.0` branch on GitHub. The workflow downloads the emulator core from its commit.
2. Push the prepared release commit to public `main` as the owner. The change to `VERSION` starts **Desktop release draft**. For fixes use a fresh workflow dispatch on main.
3. Verify the draft revision, the seven packages and SHA256SUMS as described in [the release guide](docs/desktop-release.md#publish-after-approval).
4. Publish only the verified draft when authorized. Check the tag and all eight downloads anonymously.
