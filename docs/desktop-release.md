# Desktop releases

The [desktop workflow](../.github/workflows/desktop-release.yml) prepares one GitHub draft per run.
A push by the owner changing `VERSION` on public `main` starts the workflow.
For a corrected build, use **Actions → Desktop release draft → Run workflow** on
`main`. An old job rerun or a different branch will fail the release checks.
The workflow uses standard hosted runners and GitHub Releases. It does not
publish automatically or retain extra Actions artifacts.

## Update a version

1. Set the same numeric version in `VERSION`, `server/package.json` and both
   version fields of `server/package-lock.json`. Update the changelog,
   download links, package filenames and [notes template](../packaging/release/notes.md).
2. Keep the approved core, native metadata, renderer, emulator assets and
   notices pinned in [inputs.mjs](../packaging/release/inputs.mjs). The workflow
   loads those 16 files from one reviewed commit and checks the full list,
   individual SHA-256 values and native source pins. It does not compile a core.
   For a changed core follow [New emulator inputs](#new-emulator-inputs) first.
3. Run `python3 -B packaging/release/test_release.py` and
   `node --test server/test/desktop-release.test.mjs` before submitting changes.
   Review the source diff and use the repository owner's authorized push process.

## New emulator inputs

Changes to `tools/prepare-emulator-native.py`, `research/emulator/` or
`emulator.lock.json` need a new core.

1. In a fresh clone or worktree without `.cache`, run
   `python3 tools/build-emulator.py` and then
   `python3 tools/prepare-emulator.py --native`. The second step alone is
   enough for `research/emulator/retroarch-socket.js`. It adds that code to
   the core archive, and Mac builds refuse an archive with other socket code.
   Two builds of the same sources differ only in their build time.
2. Commit the 16 files under `inputs/` to a new `release-inputs-<VERSION>`
   branch. Take the unchanged ones from the previous inputs commit.
3. Set the commit and the list digest in `packaging/release/inputs.mjs`, the
   core and `native-build.json` digests in `server/scripts/stage-resources.mjs`
   and the patch tool digest in `packaging/windows/payload.mjs`. Update
   their tests.
4. With approval, push that branch before the version change reaches `main`.
   The workflow downloads the files from GitHub by commit.

## Check the draft

| Runner | Required checks |
| --- | --- |
| macOS 15 arm64 | Pinned Node.js and Chromium, release inventory and notices, ad-hoc signatures, read-only DMG mount with Applications link, ZIP extraction, app helper version and SEA self-tests. |
| Windows Server 2025 x64 | Dependency sources, hashes and Authenticode checks, Portable and Setup launches, four Edge profiles, exact synthetic recovery, idle process report and data retention across reinstall and removal. |
| Ubuntu 24.04 x64 | AppImage extract-and-run and DEB installation, repeat GTK launches, solo HTTP, four Chrome profiles and exact synthetic recovery, reinstall and removal. |

Each native build runs a temporary Cloudflare Tunnel against a synthetic room.
The test keeps a loopback host connected during simulated launch failures,
retries with the staged binary, verifies HTTPS and WSS, then joins a guest
through the public address and checks binary delivery. No disc is used.

Every job checks its local hashes before attaching only the expected files to
the draft. The last job compares seven digests with GitHub, generates one
`SHA256SUMS`, verifies its upload and rechecks the branch tip. A failure can
leave a partial draft. Keep it unpublished. Use a fresh successful run
after correcting the failure.

## Publish after approval

Compare the successful run's revision with the current main tip. Verify the
draft ID, version, seven filenames and all eight SHA-256 digests. Check that
the target tag is unused. With release approval, change the draft tag to
`v<VERSION>`, target the verified revision and publish as a stable release.
Check the tag and all download links without signing in.

Current builds include Cloudflare Tunnel for internet invitations. Windows and
Linux files are unsigned. The macOS app has no Developer ID signature or
notarization. The synthetic checks do not replace testing a real disc, a
physical controller, a clean Mac installation or Linux FUSE mounting.
