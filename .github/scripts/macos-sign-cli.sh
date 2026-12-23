#!/usr/bin/env bash
set -euo pipefail

cli=${1:?usage: macos-sign-cli.sh <cli-path>}
test -f "$cli"
work=$(mktemp -d "${RUNNER_TEMP:?}/thinkrail-cli.XXXXXXXX")
trap 'rm -rf "$work"' EXIT

codesign --force --sign "${ELECTROBUN_DEVELOPER_ID:?}" --identifier ai.thinkrail.cli \
  --options runtime --timestamp --entitlements "$(dirname "$0")/macos-cli-entitlements.plist" "$cli"

ditto -c -k --keepParent "$cli" "$work/cli.zip"
xcrun notarytool submit "$work/cli.zip" --wait --output-format json \
  --key "${ELECTROBUN_APPLEAPIKEYPATH:?}" --key-id "${ELECTROBUN_APPLEAPIKEY:?}" \
  --issuer "${ELECTROBUN_APPLEAPIISSUER:?}" > "$work/submission.json"
if [[ $(plutil -extract status raw -o - "$work/submission.json") != Accepted ]]; then
  cat "$work/submission.json" >&2
  exit 1
fi
codesign --verify --strict --all-architectures --check-notarization "$cli"
