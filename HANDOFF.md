# Release 1.6.0 · handoff

This tree is version **1.6.0**. The [releases page](https://github.com/watscho/sledstorm-browser/releases) shows whether it is published. If not, follow the steps below.

**New** — Guests steer without waiting for the host. See the [changelog](CHANGELOG.md) and [multiplayer guide](docs/multiplayer.md#steering-over-the-internet). Solo saves from earlier versions keep working. Guests load the game page from the host, so only the host has to update.

**Checked** — All source tests, the native emulator tests and a complete Mac build with the pinned inputs. Two and four simulated players agreed with the room at every compared step. The Windows and Linux packages are only built and checked by the release workflow. Not tested: a real Cloudflare link between two computers, physical controllers and a race on Windows or Linux.

**Publish**

1. Push the `release-inputs-1.6.0` branch. The workflow downloads the emulator core from its commit.
2. Push the prepared release commit to public `main` as the owner. The change to `VERSION` starts **Desktop release draft**. For fixes use a fresh workflow dispatch on main.
3. Verify the draft revision, the seven packages and SHA256SUMS as described in [the release guide](docs/desktop-release.md#publish-after-approval).
4. Publish only the verified draft when authorized. Check the tag and all eight downloads anonymously.
