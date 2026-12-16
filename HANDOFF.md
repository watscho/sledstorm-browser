# Desktop invitations · release handoff

The public release is still **1.5.0**. Start from the latest GitHub `main` in a clean clone. Suggested patch version **1.5.1**. No release was started for these changes.

**Implemented** — Cloudflare Tunnel for macOS arm64, Windows x64 and Linux x64. Launchers show connection status, Copy Invite, Details and Retry Connection. Local play continues while reconnecting. Windows and Linux share the pipe host in `server/src/windows-launcher.ts` and require guests to bring their own disc files.

**Checked** — Local server and launcher tests on macOS, a Mac build, and a real Cloudflare HTTPS/WebSocket probe against a synthetic endpoint. The Windows and Linux launchers and installers still need native checks. A local download was interrupted during antivirus alerts. Keep protection enabled and verify all binary and license hashes. Use tracked files from Git, including `packaging/linux/AppRun` and release tests. No local caches or disc files are needed for CI.

**Next steps**

1. Read [the release guide](docs/desktop-release.md). Run the release tests, typecheck and launcher tests using Node 26. Check the version assertions in `packaging/release/test_release.py` during the bump.
2. On each platform verify Copy Invite from launcher and browser, a remote guest join, automatic reconnect and manual retry with the local player still connected. Check solo, missing tunnel, clipboard failure and process cleanup on quit. Fix regressions and add tests.
3. Update versions, changelog, download links and release notes. Push the version change to public main as the owner. Watch **Desktop release draft** through all jobs. For fixes use a fresh workflow dispatch on main.
4. Verify the draft SHA, seven packages and SHA256SUMS. Publish only the verified draft when authorized. Check the tag and all eight downloads anonymously.
