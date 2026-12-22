"""Verify release identities and both expanded apps, including native code in resources."""

import plistlib
import re
import stat
import subprocess
import sys
from pathlib import Path

from desktop_updates import validate_app_identity

TEAM = "R2J7UPFH59"
IDENTITY = f"Developer ID Application: JETMINDS UK HUB LIMITED ({TEAM})"
MACHO = {
    bytes.fromhex(magic)
    for magic in (
        "feedface", "cefaedfe", "feedfacf", "cffaedfe",
        "cafebabe", "bebafeca", "cafebabf", "bfbafeca",
    )
}
CLI_ENTITLEMENTS = (
    "com.apple.security.cs.allow-jit",
    "com.apple.security.cs.disable-library-validation",
)
APP_ENTITLEMENTS = CLI_ENTITLEMENTS + (
    "com.apple.security.cs.allow-unsigned-executable-memory",
    "com.apple.security.device.audio-input",
)


def check_identity(path, arch=None, identifier=None):
    command = ["codesign", "--display", "--verbose=4"]
    if arch:
        command.extend(["--arch", arch])
    details = subprocess.check_output([*command, path], stderr=subprocess.STDOUT, text=True)
    lines = details.splitlines()
    if f"TeamIdentifier={TEAM}" not in lines or f"Authority={IDENTITY}" not in lines:
        raise ValueError(f"unexpected signing identity: {path} ({arch})")
    if not any(line.startswith("Timestamp=") for line in lines):
        raise ValueError(f"missing secure timestamp: {path} ({arch})")
    if identifier and f"Identifier={identifier}" not in lines:
        raise ValueError(f"expected identifier {identifier}: {path} ({arch})")
    if arch:
        flags = re.search(r"^CodeDirectory .*\bflags=0x([0-9a-fA-F]+)\b", details, re.MULTILINE)
        if not flags or not int(flags[1], 16) & 0x10000:
            raise ValueError(f"missing hardened runtime: {path} ({arch})")


def check_native(path, entitlements=(), identifier=None):
    archs = subprocess.check_output(["lipo", "-archs", path], text=True).split()
    if not archs:
        raise ValueError(f"no Mach-O architectures: {path}")
    for arch in archs:
        check_identity(path, arch, identifier)
        if entitlements:
            xml = subprocess.check_output([
                "codesign", "--display", "--arch", arch, "--entitlements", "-", "--xml", path,
            ])
            values = plistlib.loads(xml)
            for key in entitlements:
                if values.get(key) is not True:
                    raise ValueError(f"expected boolean true for {key}: {path} ({arch})")


def native_files(app):
    pending = [app]
    while pending:
        for path in pending.pop().iterdir():
            mode = path.lstat().st_mode
            if stat.S_ISLNK(mode):
                if not path.resolve().is_relative_to(app):
                    raise ValueError(f"symlink escapes app: {path}")
            elif stat.S_ISDIR(mode):
                pending.append(path)
            elif stat.S_ISREG(mode):
                with path.open("rb") as source:
                    if source.read(4) in MACHO:
                        yield path


def verify_app(app):
    if app.is_symlink() or not app.is_dir() or app.name not in ("ThinkRail.app", "ThinkRail-canary.app"):
        raise ValueError(f"expected expanded ThinkRail app: {app}")
    app = app.resolve()
    subprocess.run(["codesign", "--verify", "--deep", "--strict", "--all-architectures", app], check=True)
    files = set(native_files(app))
    contents = app / "Contents"
    info = plistlib.loads((contents / "Info.plist").read_bytes())
    usage = info.get("NSMicrophoneUsageDescription")
    if not isinstance(usage, str) or not usage.strip():
        raise ValueError(f"missing microphone usage description: {app}")
    # The bundle's code signature and entitlements live on its main executable.
    launcher = contents / "MacOS" / "launcher"
    bun = contents / "MacOS" / "bun"
    if info.get("CFBundleExecutable") != launcher.name or not {launcher, bun} <= files:
        raise ValueError(f"missing native launcher or Bun: {app}")
    for path in sorted(files):
        subprocess.run(["codesign", "--verify", "--strict", "--all-architectures", path], check=True)
        check_native(path, APP_ENTITLEMENTS if path in (launcher, bun) else ())
    subprocess.run(["xcrun", "stapler", "validate", app], check=True)
    subprocess.run(["spctl", "--assess", "--type", "execute", "--verbose=2", app], check=True)
    return (contents / "Resources" / "version.json").read_bytes()


def main(cli, dmg, mount, update, manifest, channel, version):
    check_native(cli, CLI_ENTITLEMENTS, "ai.thinkrail.cli")
    check_identity(dmg)
    apps = list(mount.glob("*.app"))
    if len(apps) != 1 or list(update.iterdir()) != [update / apps[0].name]:
        raise ValueError("expected one matching app in the DMG and update archive")
    validate_app_identity(update / apps[0].name, manifest, channel, version)
    installed = verify_app(apps[0])
    archived = verify_app(update / apps[0].name)
    if installed != archived:
        raise ValueError("DMG and update archive disagree on version metadata")


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:6]), *sys.argv[6:])
