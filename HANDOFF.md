# Release 1.8.0 · handoff

This tree is version **1.8.0**. The [releases page](https://github.com/watscho/sledstorm-browser/releases) shows whether it is published. If not, follow the steps below.

**New** — The project is licensed under the [GNU AGPL-3.0](LICENSE) instead of MIT, and the lobby links to the source code. See the [changelog](CHANGELOG.md). Nothing in the game, the launchers or multiplayer changed, and solo saves keep working. The new license lines need new release inputs: the emulator core differs from the one of 1.6.0 and 1.7.0 only in its build time, and the renderer only in its license line.

**Checked** — All source tests and a complete Mac build with its smoke tests. The Windows and Linux packages are only built and checked by the release workflow. Not tested: a race with the new core on a real disc.

**Publish**

1. Push the `release-inputs-1.8.0` branch. The workflow downloads the emulator core from its commit.
2. Push the prepared release commit to public `main` as the owner. The change to `VERSION` starts **Desktop release draft**. For fixes use a fresh workflow dispatch on main.
3. Verify the draft revision, the seven packages and SHA256SUMS as described in [the release guide](docs/desktop-release.md#publish-after-approval).
4. Publish only the verified draft when authorized. Check the tag and all eight downloads anonymously.
