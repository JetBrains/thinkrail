#!/usr/bin/env bash
set -euo pipefail

cli=$1
dmg=$2
archive=$3

codesign --verify --strict --all-architectures --check-notarization "$cli"
codesign --verify --strict "$dmg"
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"

work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/thinkrail-verify.XXXXXXXX")
mounted=false
cleanup() {
  if $mounted; then hdiutil detach "$work/mount"; fi
  rm -rf "$work"
}
trap cleanup EXIT
mkdir "$work/mount" "$work/update"
zstd -dc "$archive" | tar -xf - -C "$work/update"
hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$work/mount"
mounted=true
python3 "$(dirname "$0")/macos-verify.py" "$cli" "$dmg" "$work/mount" "$work/update" "$4" "$5" "$6"
