"""Verify the platform builds and prepare one unpublished desktop release."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import sys

REPO = "watscho/sledstorm-browser"
REF = "refs/heads/main"


def version_of(version, package, lock):
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version) or not (
            version == package["version"] == lock["version"] == lock["packages"][""]["version"]):
        raise ValueError("VERSION and server manifests must match")
    return version


def packages(version):
    mac = f"Sled-Storm-Server-{version}"
    win = f"SledStorm-{version}-win-x64"
    return {
        "macos": [mac + "-macos-arm64.dmg", mac + "-macos-arm64.zip", mac + "-sea-macos-arm64.zip"],
        "windows": [win + "-portable.zip", win + "-setup.exe"],
        "linux": [f"SledStorm-{version}-x86_64.AppImage", f"sled-storm_{version}_amd64.deb"],
    }


def check_owner(env, repo, revision, tip):
    expected = dict(GITHUB_REPOSITORY=REPO, GITHUB_REPOSITORY_ID="1448534235", GITHUB_REF=REF,
                    GITHUB_ACTOR="watscho", GITHUB_TRIGGERING_ACTOR="watscho", GITHUB_RUN_ATTEMPT="1",
                    RUNNER_ENVIRONMENT="github-hosted",
                    GITHUB_WORKFLOW_REF=f"{REPO}/.github/workflows/desktop-release.yml@{REF}")
    if (any(env.get(k) != v for k, v in expected.items()) or
            env.get("GITHUB_EVENT_NAME") not in ("push", "workflow_dispatch") or
            repo["id"] != 1448534235 or repo["full_name"] != REPO or repo["visibility"] != "public"
            or repo["fork"] is not False or tip != revision):
        raise ValueError("Unexpected owner, event, repository or superseded commit")


def check_draft(release, number, tag, revision):
    if (release["draft"] is not True or release["prerelease"] is not True or
            release["target_commitish"] != revision or release["id"] != number or release["tag_name"] != tag):
        raise ValueError("Release identity or visibility changed")


def digest(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size == 0:
        raise ValueError(f"Missing or invalid package file {path.name}")
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def verify_files(root, names, sums):
    hashes = {name: digest(root / name) for name in names}
    rows = sums.read_text(encoding="ascii").splitlines()
    if sorted(rows) != sorted(f"{val}  {key}" for key, val in hashes.items()):
        raise ValueError("The package checksums do not match")
    return hashes


def verify_uploads(assets, hashes):
    actual = {asset["name"]: asset["digest"] for asset in assets}
    if (len(assets) != len(hashes) or any(a["state"] != "uploaded" or a["size"] <= 0 for a in assets)
            or actual != {name: "sha256:" + value for name, value in hashes.items()}):
        raise ValueError("Missing or altered release uploads")


def api(path, payload=None, file=None):
    domain = "uploads.github.com" if file else "api.github.com"
    headers = {"Authorization": "Bearer " + os.environ["GH_TOKEN"], "User-Agent": "sled-storm-release",
               "Accept": "application/vnd.github+json"}
    connection = http.client.HTTPSConnection(domain, timeout=300)
    endpoint = "/repos/" + REPO + path
    try:
        if file:
            headers.update({"Content-Type": "application/octet-stream", "Content-Length": str(file.stat().st_size)})
            with file.open("rb") as contents:
                connection.request("POST", endpoint + "/assets?name=" + file.name, contents, headers)
        elif payload:
            headers["Content-Type"] = "application/json"
            connection.request("POST", endpoint, json.dumps(payload).encode(), headers)
        else:
            connection.request("GET", endpoint, headers=headers)
        response = connection.getresponse()
        if response.status not in (200, 201):
            raise RuntimeError(f"GitHub returned {response.status} for {path}")
        return json.load(response)
    finally:
        connection.close()


def output(key, value):
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as stream:
        stream.write(f"{key}={value}\n")


def platform_files(platform, version, run):
    temp = Path(os.environ["RUNNER_TEMP"])
    if platform == "windows":
        folder = temp / "w1-results"
        report = folder / "verified-summary.md"
        if digest(report) != os.environ["REPORT_SHA256"] or not report.read_text(encoding="utf-8").startswith(
                f"### Windows x64 {version} at " + os.environ["GITHUB_SHA"] + "\n"):
            raise ValueError("Unverified Windows test results")
        root = folder / f"SledStorm-{version}-win-x64-{run}-1"
    elif platform == "linux":
        root = temp / "l4-results"
    else:
        root = Path("dist/macos")
    sums = root / ("SHA256SUMS.txt" if platform == "macos" else "SHA256SUMS")
    if digest(sums) != os.environ["SUMS_SHA256"]:
        raise ValueError("Changed build summary")
    return root, verify_files(root, packages(version)[platform], sums)


def main(action):
    env = os.environ
    revision = env["GITHUB_SHA"]
    run = env["GITHUB_RUN_ID"]
    version = version_of(Path("VERSION").read_text().strip(), json.loads(Path("server/package.json").read_text()),
                         json.loads(Path("server/package-lock.json").read_text()))
    tag = f"v{version}-ci.{run}"

    def current():
        check_owner(env, api(""), revision, api("/git/ref/heads/main")["object"]["sha"])

    current()
    if action == "prepare":
        notes = Path("packaging/release/notes.md").read_text(encoding="utf-8")
        notes = notes.replace("@VERSION@", version).replace("@RUN@", run).replace("@SHA@", revision)
        draft = api("/releases", {"draft": True, "prerelease": True, "target_commitish": revision,
                                  "tag_name": tag, "name": f"Sled Storm Browser {version}", "body": notes})
        check_draft(draft, draft["id"], tag, revision)
        output("draft", draft["id"])
        print("Created unpublished draft", draft["id"], "at", revision)
        return

    number = int(env["DRAFT_ID"])
    path = f"/releases/{number}"

    def assets():
        draft = api(path)
        check_draft(draft, number, tag, revision)
        return draft["assets"]

    def upload(file, expected):
        current()
        assets()
        verify_uploads([api(path, file=file)], {file.name: expected})
        print("Verified", file.name, expected)

    groups = packages(version)
    if action in groups:
        root, hashes = platform_files(action, version, run)
        for name, expected in hashes.items():
            upload(root / name, expected)
        output("hashes", json.dumps(hashes, separators=(",", ":")))
    elif action == "finish":
        hashes = {}
        for platform, names in groups.items():
            receipt = json.loads(env[platform.upper() + "_HASHES"])
            if set(receipt) != set(names) or not all(re.fullmatch("[0-9a-f]{64}", h) for h in receipt.values()):
                raise ValueError("Invalid platform receipt")
            hashes.update(receipt)
        verify_uploads(assets(), hashes)
        checksums = Path(env["RUNNER_TEMP"]) / "SHA256SUMS"
        checksums.write_bytes("".join(f"{hashes[n]}  {n}\n" for n in sorted(hashes)).encode("ascii"))
        hashes[checksums.name] = digest(checksums)
        upload(checksums, hashes[checksums.name])
        verify_uploads(assets(), hashes)
        current()
        with open(env["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as report:
            print(f"Verified draft {number} for {version} at {revision}\n", file=report)
            print("~~~\n" + checksums.read_text() + "~~~", file=report)
        print("Confirmed seven packages and SHA256SUMS on unpublished draft", number)
    else:
        raise ValueError("Unknown desktop release action")


if __name__ == "__main__":
    main(sys.argv[1])
