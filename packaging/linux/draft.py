"""Verify the hosted build and attach three files to a new draft only."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from urllib.request import Request, urlopen

REPO = "watscho/sledstorm-browser"
BRANCH = "l4-linux-tests"


def digest(path):
    result = sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def outputs(root, version, expected):
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("Invalid version")
    names = [f"SledStorm-{version}-x86_64.AppImage", f"sled-storm_{version}_amd64.deb", "SHA256SUMS"]
    if root.is_symlink() or set(root.iterdir()) != {root / name for name in names}:
        raise ValueError("Unexpected outputs")
    hashes = {}
    for name in names:
        path = root / name
        if path.is_symlink() or not path.is_file() or not path.stat().st_size:
            raise ValueError("Invalid package")
        hashes[name] = digest(path)
    lines = "".join(f"{hashes[name]}  {name}\n" for name in names[:2])
    if hashes["SHA256SUMS"] != expected or (root / "SHA256SUMS").read_bytes() != lines.encode():
        raise ValueError("Build checksum mismatch")
    return {name: "sha256:" + value for name, value in hashes.items()}


def check_target(repo, tip, revision):
    if (repo["id"] != 1448534235 or repo["full_name"] != REPO or repo["visibility"] != "public"
            or repo["fork"] is not False or tip != revision):
        raise ValueError("Repository or branch tip changed")


def check_draft(release, revision):
    if (release["draft"] is not True or release["prerelease"] is not True
            or not release["id"] or release["target_commitish"] != revision):
        raise ValueError("Expected an unpublished Linux draft at the tested commit")


def check_assets(assets, hashes):
    if (len(assets) != len(hashes) or any(entry["state"] != "uploaded" for entry in assets)
            or {entry["name"]: entry["digest"] for entry in assets} != hashes):
        raise ValueError("Missing or altered upload")


def api(path, body=None, upload=False):
    domain = "uploads.github.com" if upload else "api.github.com"
    req = Request(f"https://{domain}/repos/{REPO}{path}", data=body, headers={
        "Authorization": "Bearer " + os.environ["GH_TOKEN"],
        "Accept": "application/vnd.github+json",
        "Content-Type": "application/octet-stream" if upload else "application/json",
    })
    with urlopen(req, timeout=120) as response:
        return json.load(response)


def main():
    if os.environ["GITHUB_REF"] != "refs/heads/" + BRANCH or os.environ["GITHUB_REPOSITORY"] != REPO:
        raise ValueError("Unexpected Linux ref")
    revision = os.environ["GITHUB_SHA"]
    version = Path("VERSION").read_text().strip()
    run = os.environ["GITHUB_RUN_ID"]
    root = Path(os.environ["RUNNER_TEMP"]) / "l4-results"
    hashes = outputs(root, version, os.environ["SUMS_SHA256"])
    summary = (f"### Linux x86-64 {version} at {revision}\n\n"
               "Both packages passed GTK startup, solo HTTP and clean shutdown twice. "
               "Both passed four Chrome seat returns, multiplayer restore refusal and exact synthetic solo recovery. "
               "DEB reinstall and removal preserved all four profile markers. No game disc was used.\n")
    def require_current():
        check_target(api(""), api("/git/ref/heads/" + BRANCH)["object"]["sha"], revision)

    require_current()
    release = api("/releases", json.dumps({
        "draft": True, "prerelease": True, "target_commitish": revision,
        "tag_name": f"v{version}-linux-ci.{run}", "name": f"Linux x86-64 {version} · test {run}",
        "body": Path("docs/linux.md").read_text(encoding="utf-8") + "\n" + summary,
    }).encode())
    check_draft(release, revision)
    path = "/releases/" + str(release["id"])
    for name, expected in hashes.items():
        require_current()
        check_draft(api(path), revision)
        asset = api(path + "/assets?name=" + name, (root / name).read_bytes(), upload=True)
        check_assets([asset], {name: expected})
    final = api(path)
    check_draft(final, revision)
    check_assets(final["assets"], hashes)
    require_current()
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as file:
        file.write(summary)
    print("Verified three uploaded SHA-256 digests on the unpublished Linux draft.")


if __name__ == "__main__":
    main()
