from hashlib import sha256
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import draft


class Release(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.version = (Path(__file__).resolve().parents[2] / "VERSION").read_text().strip()
        self.filenames = [f"SledStorm-{self.version}-x86_64.AppImage", f"sled-storm_{self.version}_amd64.deb"]
        for name in self.filenames:
            (self.root / name).write_bytes(b"package")
        self.sums = "".join(sha256(b"package").hexdigest() + "  " + name + "\n"
                            for name in self.filenames).encode()
        (self.root / "SHA256SUMS").write_bytes(self.sums)
        self.digest = sha256(self.sums).hexdigest()

    def verify(self):
        return draft.outputs(self.root, self.version, self.digest)

    def test_exact_package_set(self):
        self.assertEqual(list(self.verify()), self.filenames + ["SHA256SUMS"])
        (self.root / "game.bin").touch()
        with self.assertRaises(ValueError):
            self.verify()

    def test_tampering(self):
        (self.root / self.filenames[0]).write_bytes(b"corrupt")
        with self.assertRaises(ValueError):
            self.verify()
        (self.root / "SHA256SUMS").write_bytes(self.sums.replace(sha256(b"package").hexdigest().encode(),
                                                             sha256(b"corrupt").hexdigest().encode(), 1))
        with self.assertRaises(ValueError):
            self.verify()

    def test_stale_tip_and_wrong_repo(self):
        repo = dict(id=1448534235, full_name="watscho/sledstorm-browser", visibility="public", fork=False)
        draft.check_target(repo, "current", "current")
        with self.assertRaises(ValueError):
            draft.check_target(repo, "old", "new")
        for bad in [dict(id=123), dict(visibility="private"), dict(fork=True), dict(full_name="a/b")]:
            with self.assertRaises(ValueError):
                draft.check_target({**repo, **bad}, "current", "current")

    def test_draft_only_and_digest(self):
        release = dict(draft=True, prerelease=True, target_commitish="sha", id=17)
        draft.check_draft(release, "sha")
        for bad in [dict(draft=False), dict(target_commitish="old"), dict(id=None)]:
            with self.assertRaises(ValueError):
                draft.check_draft({**release, **bad}, "sha")
        assets = [dict(name=name, digest=digest, state="uploaded") for name, digest in self.verify().items()]
        draft.check_assets(assets, self.verify())
        for bad in [assets[1:], assets + assets[:1], [{**assets[0], "digest": "bad"}, *assets[1:]]]:
            with self.assertRaises(ValueError):
                draft.check_assets(bad, self.verify())

    def test_new_push_during_upload_blocks_success(self):
        release = dict(draft=True, prerelease=True, target_commitish="tested", id=17, assets=[])

        def fake_api(path, body=None, upload=False):
            if not path:
                return dict(id=1448534235, full_name=draft.REPO, visibility="public", fork=False)
            if path.startswith("/git/ref/"):
                return {"object": {"sha": "new" if len(release["assets"]) == 3 else "tested"}}
            if upload:
                asset = dict(state="uploaded", name=path.split("=")[1], digest="sha256:" + sha256(body).hexdigest())
                release["assets"].append(asset)
                return asset
            return release

        out = self.root / "l4-results"
        out.mkdir()
        for name in self.filenames + ["SHA256SUMS"]:
            (self.root / name).rename(out / name)
        with patch.dict(os.environ, GITHUB_REF="refs/heads/" + draft.BRANCH, GITHUB_REPOSITORY=draft.REPO,
                        GITHUB_RUN_ID="1", GITHUB_SHA="tested", RUNNER_TEMP=str(self.root),
                        GITHUB_STEP_SUMMARY=str(self.root / "summary"), SUMS_SHA256=self.digest), \
                patch.object(draft, "api", fake_api):
            with self.assertRaisesRegex(ValueError, "branch tip changed"):
                draft.main()
        self.assertEqual(len(release["assets"]), 3)

    def test_owner_workflow(self):
        source = (Path(__file__).resolve().parents[2] / ".github/workflows/linux.yml").read_text()
        for guard in ["branches: [l4-linux-tests]", "runs-on: ubuntu-24.04", "github.actor == 'watscho'",
                      "github.repository_id == '1448534235'", "github.event.repository.private == false",
                      "github.triggering_actor == 'watscho'", "github.run_attempt == '1'",
                      "github.ref == 'refs/heads/l4-linux-tests'", "persist-credentials: false"]:
            self.assertIn(guard, source)
        self.assertNotRegex(source, "workflow_dispatch|pull_request|upload-artifact|self-hosted|--no-sandbox")
        self.assertLess(source.index("gh api"), source.index("actions/checkout@"))
        self.assertLess(source.index("bash packaging/linux/build.sh"), source.index("draft.py"))


if __name__ == "__main__":
    unittest.main()
