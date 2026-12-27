# Release 1.7.0 · handoff

This tree is version **1.7.0**. The [releases page](https://github.com/watscho/sledstorm-browser/releases) shows whether it is published. If not, follow the steps below.

**New** — Guests stay in the race when the main internet route drops. See the [changelog](CHANGELOG.md) and [multiplayer guide](docs/multiplayer.md#reconnect-or-stop). The emulator core is the one of 1.6.0, so solo saves keep working and no new release inputs are needed. Guests load the game page from the host, so only the host has to update.

**Checked** — All source tests and a complete Mac build with its smoke tests. On one Mac two guests in a dedicated room kept playing over real Cloudflare links while the main tunnel was frozen or killed. The Windows and Linux packages are only built and checked by the release workflow. Not tested: a dropped route during a race between two networks, physical controllers and a race on Windows or Linux.

**Publish**

1. Push the prepared release commit to public `main` as the owner. The change to `VERSION` starts **Desktop release draft**. For fixes use a fresh workflow dispatch on main.
2. Verify the draft revision, the seven packages and SHA256SUMS as described in [the release guide](docs/desktop-release.md#publish-after-approval).
3. Publish only the verified draft when authorized. Check the tag and all eight downloads anonymously.
