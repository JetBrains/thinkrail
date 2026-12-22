#!/usr/bin/env python3
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen


TECHNICAL_TAG = "desktop-updates"
DEFAULT_REPOSITORY = "JetBrains/thinkrail"
HASH_PATTERN = re.compile(r"^[a-z0-9]{1,13}$")
STABLE_VERSION = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
NIGHTLY_VERSION = re.compile(
    r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-nightly\.(0|[1-9][0-9]*)$"
)


@dataclass(frozen=True)
class Target:
    key: str
    platform: str
    arch: str
    macos: bool = False


TARGETS = (
    Target("macos-arm64", "macos", "arm64", True),
    Target("macos-x64", "macos", "x64", True),
    Target("win-x64", "win", "x64"),
    Target("linux-x64", "linux", "x64"),
    Target("linux-arm64", "linux", "arm64"),
)
DOWNLOADS = {
    "macos-arm64": ("darwin-arm64", "darwin-arm64.dmg"),
    "macos-x64": ("darwin-x64", "darwin-x64.dmg"),
    "win-x64": ("windows-x64.exe", "windows-x64.zip"),
    "linux-x64": ("linux-x64", "linux-x64.tar.gz"),
    "linux-arm64": ("linux-arm64", "linux-arm64.tar.gz"),
}


def channel_details(channel):
    if channel == "stable":
        return "stable", "ThinkRail"
    if channel == "nightly":
        return "canary", "ThinkRail-canary"
    raise ValueError(f"unsupported release channel: {channel}")


def version_key(channel, version):
    pattern = STABLE_VERSION if channel == "stable" else NIGHTLY_VERSION if channel == "nightly" else None
    if pattern is None:
        raise ValueError(f"unsupported release channel: {channel}")
    match = pattern.fullmatch(version)
    if match is None:
        raise ValueError(f"invalid {channel} release version: {version}")
    return tuple(int(part) for part in match.groups())


def manifest_name(channel, target):
    return f"{channel_details(channel)[0]}-{target.key}-update.json"


def raw_archive_name(channel, target):
    sdk_channel, app_name = channel_details(channel)
    extension = ".app.tar.zst" if target.macos else ".tar.zst"
    return f"{sdk_channel}-{target.key}-{app_name}{extension}"


def finalized_archive_name(channel, target, version):
    version_key(channel, version)
    raw = raw_archive_name(channel, target)
    extension = ".app.tar.zst" if target.macos else ".tar.zst"
    return f"{raw[:-len(extension)]}-{version}{extension}"


def regular_file(path):
    path = Path(path)
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"not a regular file: {path}")
    return path


def input_directory(path):
    path = Path(path)
    if path.is_symlink() or not path.is_dir():
        raise ValueError(f"not an input directory: {path}")
    return path


def empty_directory(path):
    path = Path(path)
    if path.is_symlink():
        raise ValueError(f"symlink output directory: {path}")
    path.mkdir(parents=True, exist_ok=True)
    if any(path.iterdir()):
        raise ValueError(f"output directory must be empty: {path}")
    return path


def read_json(path):
    path = regular_file(path)
    if path.stat().st_size > 1024 * 1024:
        raise ValueError(f"JSON document is too large: {path}")
    with path.open(encoding="utf-8") as handle:
        value = json.load(handle)
    if not isinstance(value, dict):
        raise ValueError(f"JSON document must be an object: {path}")
    return value


def validate_manifest(document, channel, target, version=None, finalized=False):
    actual_version = document.get("version")
    if not isinstance(actual_version, str):
        raise ValueError(f"{manifest_name(channel, target)} has no string version")
    version_key(channel, actual_version)
    if version is not None and actual_version != version:
        raise ValueError(
            f"{manifest_name(channel, target)} version is {actual_version}, expected {version}"
        )
    expected = {
        "schemaVersion": 1,
        "channel": channel_details(channel)[0],
        "platform": target.platform,
        "arch": target.arch,
    }
    for key, value in expected.items():
        if document.get(key) != value:
            raise ValueError(
                f"{manifest_name(channel, target)} {key} is {document.get(key)!r}, expected {value!r}"
            )
    for key in ("identifier", "hash"):
        if not isinstance(document.get(key), str) or not document[key]:
            raise ValueError(f"{manifest_name(channel, target)} has no string {key}")
    if not HASH_PATTERN.fullmatch(document["hash"]):
        raise ValueError(f"{manifest_name(channel, target)} has an unsafe hash")
    artifact = document.get("artifact")
    if not isinstance(artifact, dict) or not isinstance(artifact.get("file"), str):
        raise ValueError(f"{manifest_name(channel, target)} has no artifact.file")
    expected_file = (
        finalized_archive_name(channel, target, actual_version)
        if finalized
        else raw_archive_name(channel, target)
    )
    if artifact["file"] != expected_file:
        raise ValueError(
            f"{manifest_name(channel, target)} artifact.file is {artifact['file']!r}, expected {expected_file!r}"
        )
    return document


def validate_app_identity(app_path, manifest_path, channel, version):
    app = Path(app_path)
    if app.is_symlink() or not app.is_dir():
        raise ValueError(f"not a finalized application directory: {app}")
    manifest_path = Path(manifest_path)
    matches = [
        target for target in TARGETS
        if target.macos and manifest_path.name == manifest_name(channel, target)
    ]
    if not matches:
        raise ValueError(f"not a macOS {channel} update manifest: {manifest_path.name}")
    target = matches[0]
    expected_name = f"{channel_details(channel)[1]}.app"
    if app.name != expected_name:
        raise ValueError(f"finalized application is {app.name}, expected {expected_name}")
    manifest = validate_manifest(read_json(manifest_path), channel, target, version)
    identity = read_json(app / "Contents" / "Resources" / "version.json")
    for key in ("identifier", "channel", "version", "hash"):
        if identity.get(key) != manifest.get(key):
            raise ValueError(
                f"finalized application {key} is {identity.get(key)!r}, metadata has {manifest.get(key)!r}"
            )
    return identity


def stage(cli, installer, manifest, archive, channel, version, output_path):
    cli, installer, manifest, archive = map(regular_file, (cli, installer, manifest, archive))
    target = next((t for t in TARGETS if manifest.name == manifest_name(channel, t)), None)
    if not target:
        raise ValueError(f"unexpected release manifest: {manifest.name}")
    cli_suffix, installer_suffix = DOWNLOADS[target.key]
    if cli.name != f"thinkrail-{cli_suffix}" or installer.name != f"thinkrail-desktop-{installer_suffix}":
        raise ValueError(f"unexpected downloads for {target.key}")
    document = validate_manifest(read_json(manifest), channel, target, version)
    if archive.name != document["artifact"]["file"]:
        raise ValueError(f"wrong archive for {target.key}")
    output = empty_directory(output_path)
    document["artifact"]["file"] = finalized_archive_name(channel, target, version)
    for path in (cli, installer):
        shutil.copyfile(path, output / path.name)
    shutil.copyfile(archive, output / document["artifact"]["file"])
    (output / manifest.name).write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")


def collect_local_assets(directory, channel, version):
    root = input_directory(directory)
    documents = {}
    manifests = {}
    archives = {}
    for target in TARGETS:
        path = regular_file(root / manifest_name(channel, target))
        document = validate_manifest(read_json(path), channel, target, version, finalized=True)
        manifests[target] = path
        documents[target] = document
        archives[target] = regular_file(root / document["artifact"]["file"])
    expected = set(manifests.values()) | set(archives.values())
    for cli, installer in DOWNLOADS.values():
        expected.add(regular_file(root / f"thinkrail-{cli}"))
        expected.add(regular_file(root / f"thinkrail-desktop-{installer}"))
    if set(root.iterdir()) - {root / "SHA256SUMS"} != expected:
        raise ValueError("unexpected release assets")
    return {"documents": documents, "manifests": manifests, "archives": archives}


def promotion_targets(current_documents, candidate_documents, channel):
    if set(candidate_documents) != set(TARGETS):
        raise ValueError("candidate promotion does not contain all desktop targets")
    candidate_versions = {document.get("version") for document in candidate_documents.values()}
    if len(candidate_versions) != 1:
        raise ValueError("candidate desktop manifests do not share one version")
    candidate_version = candidate_versions.pop()
    candidate_key = version_key(channel, candidate_version)
    replace = []
    for target in TARGETS:
        candidate = candidate_documents[target]
        current = current_documents.get(target)
        if current is None:
            replace.append(target)
            continue
        current = validate_manifest(current, channel, target, finalized=True)
        current_key = version_key(channel, current["version"])
        if current_key > candidate_key:
            raise ValueError(
                f"stale {channel} promotion {candidate_version}: "
                f"{target.key} already advertises {current['version']}"
            )
        if current_key == candidate_key:
            if current != candidate:
                raise ValueError(
                    f"{target.key} already advertises {candidate_version} with different metadata"
                )
        else:
            replace.append(target)
    return replace


def sha256(path):
    digest = hashlib.sha256()
    with regular_file(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def run_command(command):
    return subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def command_error(result):
    return result.stderr.decode(errors="replace").strip() or f"exit {result.returncode}"


def gh_json(arguments, missing_ok=False):
    command = ["gh", *arguments]
    result = run_command(command)
    if result.returncode != 0:
        error = command_error(result)
        if missing_ok and "HTTP 404" in error:
            return None
        raise RuntimeError(f"command failed: {' '.join(command)}: {error}")
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise RuntimeError(f"command returned invalid JSON: {' '.join(command)}") from error


def ensure_technical_release(repository, source_sha):
    endpoint = f"repos/{repository}/releases/tags/{TECHNICAL_TAG}"
    release = gh_json(["api", endpoint], missing_ok=True)
    if release is None:
        result = run_command([
            "gh", "release", "create", TECHNICAL_TAG,
            "--repo", repository,
            "--target", source_sha,
            "--title", "Desktop updates",
            "--notes", "Mutable technical release for Electrobun desktop update feeds.",
            "--prerelease", "--latest=false",
        ])
        if result.returncode != 0:
            raise RuntimeError(f"failed to create {TECHNICAL_TAG}: {command_error(result)}")
        release = gh_json(["api", endpoint])
    if release.get("tag_name") != TECHNICAL_TAG or release.get("draft") is not False:
        raise ValueError(f"{TECHNICAL_TAG} is not a published technical release")
    if release.get("prerelease") is not True:
        raise ValueError(f"{TECHNICAL_TAG} must remain a non-latest prerelease")
    if release.get("immutable") is not False:
        raise ValueError(
            f"{TECHNICAL_TAG} is immutable or its mutability cannot be confirmed; "
            "repository protections must not be disabled"
        )


def download_public_asset(repository, name, destination):
    destination = Path(destination)
    url = (
        f"https://github.com/{repository}/releases/download/{TECHNICAL_TAG}/"
        f"{quote(name)}?verify={time.time_ns()}"
    )
    request = Request(url, headers={"Cache-Control": "no-cache"})
    try:
        with urlopen(request, timeout=60) as response, destination.open("wb") as output:
            shutil.copyfileobj(response, output)
    except HTTPError as error:
        destination.unlink(missing_ok=True)
        if error.code == 404:
            return False
        raise RuntimeError(f"public download failed for {name}: HTTP {error.code}") from error
    except (OSError, URLError) as error:
        destination.unlink(missing_ok=True)
        raise RuntimeError(f"public download failed for {name}: {error}") from error
    return True


def public_asset_state(repository, local_path):
    local_path = regular_file(local_path)
    with tempfile.TemporaryDirectory(prefix="desktop-update-public-") as directory:
        downloaded = Path(directory) / local_path.name
        if not download_public_asset(repository, local_path.name, downloaded):
            return None
        return sha256(downloaded) == sha256(local_path)


def verify_public_asset(repository, local_path, attempts=4):
    last_error = "not found"
    for attempt in range(attempts):
        try:
            state = public_asset_state(repository, local_path)
            if state is True:
                return
            last_error = "not found" if state is None else "downloaded bytes differ"
        except RuntimeError as error:
            last_error = str(error)
        if attempt + 1 < attempts:
            time.sleep(2 ** attempt)
    raise RuntimeError(f"public verification failed for {Path(local_path).name}: {last_error}")


def upload_asset(repository, local_path, clobber=False):
    command = [
        "gh", "release", "upload", TECHNICAL_TAG, str(regular_file(local_path)),
        "--repo", repository,
    ]
    if clobber:
        command.append("--clobber")
    return run_command(command)


def ensure_archive(repository, local_path):
    local_path = regular_file(local_path)
    last_error = ""
    for attempt in range(3):
        state = public_asset_state(repository, local_path)
        if state is True:
            return
        if state is False:
            raise ValueError(
                f"immutable update asset {local_path.name} already exists with different bytes"
            )
        result = upload_asset(repository, local_path)
        if result.returncode == 0:
            verify_public_asset(repository, local_path)
            return
        last_error = command_error(result)
        if attempt < 2:
            time.sleep(2 ** attempt)
    raise RuntimeError(f"failed to upload immutable update asset {local_path.name}: {last_error}")


def replace_manifest(repository, local_path):
    local_path = regular_file(local_path)
    last_error = ""
    for attempt in range(3):
        result = upload_asset(repository, local_path, clobber=True)
        try:
            verify_public_asset(repository, local_path)
            return
        except RuntimeError as error:
            upload_error = "" if result.returncode == 0 else command_error(result)
            last_error = "; ".join(value for value in (upload_error, str(error)) if value)
        if attempt < 2:
            time.sleep(2 ** attempt)
    raise RuntimeError(f"failed to replace update manifest {local_path.name}: {last_error}")


def read_current_manifests(repository, local_manifests, directory):
    documents = {}
    exact_bytes = {}
    for target in TARGETS:
        local_path = local_manifests[target]
        public_path = Path(directory) / local_path.name
        if not download_public_asset(repository, local_path.name, public_path):
            continue
        documents[target] = read_json(public_path)
        exact_bytes[target] = sha256(public_path) == sha256(local_path)
    return documents, exact_bytes


def manifests_to_replace(repository, local, channel):
    with tempfile.TemporaryDirectory(prefix="desktop-update-manifests-") as temp:
        current, exact_bytes = read_current_manifests(repository, local["manifests"], temp)
    replace = set(promotion_targets(current, local["documents"], channel))
    for target in TARGETS:
        if target not in replace and not exact_bytes[target]:
            replace.add(target)
    return replace


def check_promotion(directory, channel, version, repository=DEFAULT_REPOSITORY):
    local = collect_local_assets(directory, channel, version)
    manifests_to_replace(repository, local, channel)
    for archive in local["archives"].values():
        if public_asset_state(repository, archive) is False:
            raise ValueError(f"immutable update asset {archive.name} already exists with different bytes")
    print(f"The {channel} desktop update feed accepts {version}.")


def read_advertised_manifest(repository, channel, target, directory, attempts=3):
    path = Path(directory) / manifest_name(channel, target)
    for attempt in range(attempts):
        try:
            if not download_public_asset(repository, path.name, path):
                return None
            return validate_manifest(read_json(path), channel, target, finalized=True)
        except RuntimeError:
            if attempt + 1 == attempts:
                raise
            time.sleep(2 ** attempt)


def advertised_versions(repository=DEFAULT_REPOSITORY):
    tags = []
    with tempfile.TemporaryDirectory(prefix="desktop-update-advertised-") as temp:
        for channel in ("nightly", "stable"):
            versions = [
                document["version"]
                for target in TARGETS
                if (document := read_advertised_manifest(repository, channel, target, temp))
            ]
            if versions:
                tags.append("v" + max(versions, key=lambda value: version_key(channel, value)))
    return tags


def promote(directory, channel, version, source_sha, repository=DEFAULT_REPOSITORY):
    local = collect_local_assets(directory, channel, version)
    ensure_technical_release(repository, source_sha)
    replace = manifests_to_replace(repository, local, channel)
    for target in TARGETS:
        ensure_archive(repository, local["archives"][target])
    for target in TARGETS:
        if target in replace:
            replace_manifest(repository, local["manifests"][target])
    print(f"Promoted {channel} desktop update feed to {version}.")


def main():
    parser = argparse.ArgumentParser(
        description="Validate, finalize, and publish Electrobun desktop update assets."
    )
    commands = parser.add_subparsers(dest="command", required=True)

    build = commands.add_parser("stage")
    for name in ("cli", "installer", "manifest", "archive", "output_path"):
        build.add_argument(name)
    build.add_argument("--channel", required=True)
    build.add_argument("--version", required=True)

    check = commands.add_parser("check")
    check.add_argument("directory")
    check.add_argument("--channel", required=True)
    check.add_argument("--version", required=True)
    check.add_argument("--repository", default=DEFAULT_REPOSITORY)

    advertised = commands.add_parser("advertised")
    advertised.add_argument("--repository", default=DEFAULT_REPOSITORY)

    publish = commands.add_parser("promote")
    publish.add_argument("directory")
    publish.add_argument("--channel", required=True)
    publish.add_argument("--version", required=True)
    publish.add_argument("--source-sha", required=True)
    publish.add_argument("--repository", default=DEFAULT_REPOSITORY)

    args = vars(parser.parse_args())
    command = args.pop("command")
    try:
        if command == "stage":
            stage(**args)
        elif command == "check":
            check_promotion(**args)
        elif command == "advertised":
            print("\n".join(advertised_versions(**args)))
        else:
            promote(**args)
    except (OSError, ValueError, RuntimeError, json.JSONDecodeError, subprocess.SubprocessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
