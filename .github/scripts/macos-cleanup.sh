#!/usr/bin/env bash
set -euo pipefail

dir="${RUNNER_TEMP:?}/thinkrail-macos-signing"
keychain="$dir/signing.keychain-db"
status=0
if [[ -f "$keychain" ]]; then
  security delete-keychain "$keychain" || status=$?
fi
rm -rf "$dir"
exit "$status"
