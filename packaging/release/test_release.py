import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import release


class DesktopRelease(unittest.TestCase):
    def test_owner_main_only(self):
        env = dict(GITHUB_REPOSITORY="watscho/sledstorm-browser", GITHUB_REPOSITORY_ID="1448534235",
                   GITHUB_ACTOR="watscho", GITHUB_TRIGGERING_ACTOR="watscho", GITHUB_EVENT_NAME="push",
                   GITHUB_REF="refs/heads/main", GITHUB_RUN_ATTEMPT="1", RUNNER_ENVIRONMENT="github-hosted",
                   GITHUB_WORKFLOW_REF="watscho/sledstorm-browser/.github/workflows/desktop-release.yml@refs/heads/main")
        repo = dict(id=1448534235, full_name="watscho/sledstorm-browser", visibility="public", fork=False)
        release.check_owner(env, repo, "a", "a")
        for key in env:
            with self.assertRaises(ValueError):
                release.check_owner({**env, key: "another"}, repo, "a", "a")
        for bad in [dict(fork=True), dict(visibility="private"), dict(id=0)]:
            with self.assertRaises(ValueError):
                release.check_owner(env, {**repo, **bad}, "a", "a")
        with self.assertRaises(ValueError):
            release.check_owner(env, repo, "old", "new")

    def test_draft_identity(self):
        draft = dict(id=8, draft=True, prerelease=True, tag_name="v1.8.2-ci.2", target_commitish="sha")
        release.check_draft(draft, 8, "v1.8.2-ci.2", "sha")
        for change in (dict(id=9), dict(draft=False), dict(target_commitish="other"), dict(tag_name="old")):
            with self.assertRaises(ValueError):
                release.check_draft({**draft, **change}, 8, "v1.8.2-ci.2", "sha")

    def test_local_and_remote_bytes(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            names = release.packages("1.8.2")["linux"]
            hashes = {}
            for name in names:
                (folder / name).write_bytes(name.encode())
                hashes[name] = hashlib.sha256(name.encode()).hexdigest()
            sums = folder / "SHA256SUMS"
            sums.write_text("".join(hashes[n] + "  " + n + "\n" for n in names))
            self.assertEqual(release.verify_files(folder, names, sums), hashes)
            (folder / names[0]).write_bytes(b"bad")
            with self.assertRaises(ValueError):
                release.verify_files(folder, names, sums)
            (folder / names[0]).unlink()
            with self.assertRaises(ValueError):
                release.verify_files(folder, names, sums)
            assets = [dict(state="uploaded", name=n, digest="sha256:" + h, size=1) for n,h in hashes.items()]
            release.verify_uploads(assets, hashes)
            for bad in [assets[1:], assets + assets[:1], [{**assets[0], "digest": "incorrect"}, assets[1]]]:
                with self.assertRaises(ValueError):
                    release.verify_uploads(bad, hashes)

    def test_reject_replaced_windows_package_even_if_sums_were_rewritten(self):
        with tempfile.TemporaryDirectory() as work, patch.dict(os.environ, RUNNER_TEMP=work, GITHUB_SHA="abc"):
            directory = Path(work) / "w1-results"
            root = directory / "SledStorm-1.8.2-win-x64-42-1"
            root.mkdir(parents=True)
            report = directory / "verified-summary.md"
            report.write_bytes(b"### Windows x64 1.8.2 at abc\n")
            os.environ["REPORT_SHA256"] = release.digest(report)
            names = release.packages("1.8.2")["windows"]
            sums = root / "SHA256SUMS"

            def write_sums():
                sums.write_text("".join(f"{release.digest(root / n)}  {n}\n" for n in names))

            for name in names:
                (root / name).write_bytes(b"checked")
            write_sums()
            os.environ["SUMS_SHA256"] = release.digest(sums)
            self.assertEqual(release.platform_files("windows", "1.8.2", "42")[0], root)
            (root / names[0]).write_bytes(b"replacement")
            write_sums()
            with self.assertRaisesRegex(ValueError, "Changed build summary"):
                release.platform_files("windows", "1.8.2", "42")

    def test_automatic_draft_only(self):
        job = (Path(__file__).resolve().parents[2] / ".github/workflows/desktop-release.yml").read_text()
        for text in ["branches: [main]", "paths: [VERSION]", "github.actor == 'watscho'",
                     "github.event.repository.private == false", "github.repository_id == '1448534235'",
                     "macos-15", "windows-2025", "ubuntu-24.04", "needs: [prepare, macos, windows, linux]",
                     "persist-credentials: false", "release.py finish"]:
            self.assertIn(text, job)
        self.assertNotRegex(job, r"upload-artifact|self-hosted|continue-on-error|pull_request|gh release edit")
        self.assertEqual(job.count("SUMS_SHA256: ${{ steps.build.outputs.sums }}"), 3)

    def test_macos_packages_with_the_locked_target_runtime(self):
        job = (Path(__file__).resolve().parents[2] / ".github/workflows/desktop-release.yml").read_text()
        mac = job.split("  macos:\n", 1)[1].split("  windows:\n", 1)[0]
        self.assertIn('import { pinnedNode } from "./server/scripts/fetch-node.mjs"', mac)
        self.assertIn('console.log((await pinnedNode()).path)', mac)
        self.assertIn('"$runtime" server/scripts/macos-release.mjs --all', mac)
        self.assertNotIn("node server/scripts/macos-release.mjs --all", mac)

    def test_release_links_and_common_checksums(self):
        root = Path(__file__).resolve().parents[2]
        version = (root / "VERSION").read_text().strip()
        groups = release.packages(version)
        names = sum(groups.values(), [])
        prefix = "https://github.com/watscho/sledstorm-browser/releases/download/v" + version + "/"
        for path, required in [("packaging/release/notes.md", names), ("docs/README.md", names),
                               ("README.md", groups["windows"] + groups["macos"][:1] + groups["linux"]),
                               ("docs/sled-storm-server.md", groups["macos"]),
                               ("docs/windows.md", groups["windows"]), ("docs/linux.md", groups["linux"])]:
            guide = (root / path).read_text(encoding="utf-8").replace("@VERSION@", version)
            for name in required + ["SHA256SUMS"]:
                self.assertIn("(" + prefix + name + ")", guide, path + " " + name)

    def test_final_job_checks_all_seven_remote_digests_before_upload(self):
        version = Path("VERSION").read_text().strip()
        details = {p: {n: hashlib.sha256(n.encode()).hexdigest() for n in group}
                   for p, group in release.packages(version).items()}
        all_files = {name: h for group in details.values() for name, h in group.items()}
        uploaded = [dict(state="uploaded", name=n, digest="sha256:" + h, size=1) for n, h in all_files.items()]
        calls = []

        def fake_api(path, file=None):
            if not path:
                return dict(id=1448534235, full_name=release.REPO, visibility="public", fork=False)
            if path == "/git/ref/heads/main":
                return {"object": {"sha": "abc"}}
            self.assertEqual(path, "/releases/77")
            if file:
                calls.append(file.read_text())
                uploaded.append(dict(state="uploaded", name=file.name, digest="sha256:" + release.digest(file), size=1))
                return uploaded[-1]
            return dict(id=77, tag_name=f"v{version}-ci.123", target_commitish="abc", draft=True,
                        prerelease=True, assets=uploaded)

        with tempfile.TemporaryDirectory() as work, patch.object(release, "api", fake_api), patch.dict(
                os.environ, GITHUB_SHA="abc", GITHUB_RUN_ID="123", DRAFT_ID="77", RUNNER_TEMP=work,
                GITHUB_STEP_SUMMARY=work + "/summary", GITHUB_REPOSITORY=release.REPO, GITHUB_REPOSITORY_ID="1448534235",
                GITHUB_ACTOR="watscho", GITHUB_TRIGGERING_ACTOR="watscho", GITHUB_EVENT_NAME="push",
                GITHUB_REF=release.REF, GITHUB_RUN_ATTEMPT="1", RUNNER_ENVIRONMENT="github-hosted",
                GITHUB_WORKFLOW_REF=release.REPO + "/.github/workflows/desktop-release.yml@" + release.REF,
                **{k.upper() + "_HASHES": json.dumps(v) for k, v in details.items()}):
            last = uploaded.pop()
            with self.assertRaises(ValueError):
                release.main("finish")
            self.assertEqual(calls, [])
            uploaded.append(last)
            release.main("finish")
            self.assertEqual(calls, ["".join(f"{all_files[n]}  {n}\n" for n in sorted(all_files))])

    def test_version(self):
        lock = {"version": "1.8.2", "packages": {"": {"version": "1.8.2"}}}
        self.assertEqual(release.version_of("1.8.2", {"version": "1.8.2"}, lock), "1.8.2")
        for invalid in ("v1.8.2", "1.5", "1.4.0", "1.8.2-rc.1", "1.8.2/path"):
            with self.assertRaises(ValueError):
                release.version_of(invalid, {"version": "1.8.2"}, lock)
        lock["packages"][""]["version"] = "1.4.0"
        with self.assertRaises(ValueError):
            release.version_of("1.8.2", {"version": "1.8.2"}, lock)

    def test_inventory(self):
        files = release.packages("1.8.2")
        self.assertEqual(set(files), {"windows", "linux", "macos"})
        self.assertEqual(len(set(sum(files.values(), []))), 7)
        self.assertIn("Sled-Storm-Server-1.8.2-sea-macos-arm64.zip", files["macos"])
        self.assertIn("SledStorm-1.8.2-win-x64-setup.exe", files["windows"])
        self.assertIn("sled-storm_1.8.2_amd64.deb", files["linux"])


if __name__ == "__main__":
    unittest.main()
