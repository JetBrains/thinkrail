#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob dotglob

die() { echo "$*" >&2; exit 1; }

verify_identity() {
  local path=$1 arch=${2:-} role=${3:-} details
  local flags='^CodeDirectory .* flags=0x([[:xdigit:]]+)'
  details=$(codesign --display --verbose=4 ${arch:+--arch "$arch"} "$path" 2>&1)
  if ! grep -Fxq 'TeamIdentifier=R2J7UPFH59' <<< "$details" ||
     ! grep -Fxq 'Authority=Developer ID Application: JETMINDS UK HUB LIMITED (R2J7UPFH59)' <<< "$details" ||
     ! grep -q '^Timestamp=.' <<< "$details"; then
    die "Expected timestamped JetMinds signature: $path $arch"
  fi
  if [[ $arch ]]; then
    local directory
    directory=$(grep '^CodeDirectory ' <<< "$details") || die "Missing CodeDirectory: $path $arch"
    if ! [[ $directory =~ $flags ]] || ! (( 16#${BASH_REMATCH[1]} & 0x10000 )); then
      die "Missing hardened runtime: $path $arch"
    fi
  fi
  if [[ $role == cli ]]; then
    grep -Fxq 'Identifier=ai.thinkrail.cli' <<< "$details" || die "Wrong CLI identifier: $path $arch"
  fi
}

verify_native() {
  local path=$1 role=${2:-} arch archs
  archs=$(lipo -archs "$path")
  [[ $archs == *[![:space:]]* ]] || die "No Mach-O architectures: $path"
  for arch in $archs; do
    verify_identity "$path" "$arch" "$role"
    if [[ $role ]]; then
      codesign --display --arch "$arch" --entitlements - --xml "$path" |
        plutil -convert json -o - - | jq -e --arg role "$role" '
          .["com.apple.security.cs.allow-jit"] == true and
          .["com.apple.security.cs.disable-library-validation"] == true and
          ($role == "cli" or (.["com.apple.security.cs.allow-unsigned-executable-memory"] == true and
                              .["com.apple.security.device.audio-input"] == true))
        ' >/dev/null || die "Missing boolean entitlements: $path $arch"
    fi
  done
}

verify_app() {
  local app path target magic role launcher='' bun=''
  [[ -d $1 && ! -L $1 ]] || die "Expected expanded app: $1"
  app=$(realpath "$1")
  codesign --verify --deep --strict --all-architectures "$app"
  plutil -convert json -o - "$app/Contents/Info.plist" | jq -e '
    .CFBundleExecutable == "launcher" and (.NSMicrophoneUsageDescription | test("\\S"))
  ' >/dev/null || die "Expected launcher and microphone usage text: $app"

  find "$app" \( -type f -o -type l \) -print0 > "$work/files"
  while IFS= read -r -d '' path; do
    if [[ -L $path ]]; then
      target=$(realpath "$path")
      [[ $target == "$app" || $target == "$app/"* ]] || die "Symlink escapes app: $path"
      continue
    fi
    # Thin and universal Mach-O headers, both widths and byte orders.
    magic=$(od -An -N4 -tx1 "$path")
    case ${magic// /} in
      feedface|cefaedfe|feedfacf|cffaedfe|cafebabe|bebafeca|cafebabf|bfbafeca) ;;
      *) continue ;;
    esac
    role=
    case $path in
      "$app/Contents/MacOS/launcher") launcher=true; role=app ;;
      "$app/Contents/MacOS/bun") bun=true; role=app ;;
    esac
    codesign --verify --strict --all-architectures "$path"
    verify_native "$path" "$role"
  done < "$work/files"
  [[ $launcher && $bun ]] || die "Missing native launcher or Bun: $app"
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=2 "$app"
}

verify_apps() {
  local mount=$1 update=$2 manifest=$3 name metadata file size
  case $4 in
    stable) name=ThinkRail.app ;;
    nightly) name=ThinkRail-canary.app ;;
    *) die "Unsupported release channel: $4" ;;
  esac

  local apps=("$mount"/*.app) entries=("$update"/*)
  [[ ${#apps[@]} == 1 && ${apps[0]} == "$mount/$name" &&
     ${#entries[@]} == 1 && ${entries[0]} == "$update/$name" ]] || die "Expected one matching $name"
  verify_app "$mount/$name"
  verify_app "$update/$name"
  metadata="$name/Contents/Resources/version.json"
  for file in "$manifest" "$update/$metadata" "$mount/$metadata"; do
    [[ -f $file && ! -L $file ]] || die "Expected regular file: $file"
    size=$(stat -f %z "$file")
    (( size <= 1048576 )) || die "Oversized metadata: $file"
  done
  cmp "$mount/$metadata" "$update/$metadata" || die 'DMG and update disagree on version metadata'
  jq -es --slurpfile app "$update/$metadata" '
    def identity: {identifier, channel, version, hash};
    length == 1 and ($app | length == 1) and (.[0] | identity) == ($app[0] | identity)
  ' "$manifest" >/dev/null || die "Mismatched app identity: $manifest"
}

[[ $# == 5 ]] || die 'usage: macos-verify.sh CLI DMG ARCHIVE MANIFEST CHANNEL'
cli=$1
dmg=$2
codesign --verify --strict --all-architectures --check-notarization "$cli"
verify_native "$cli" cli
codesign --verify --strict "$dmg"
verify_identity "$dmg"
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
zstd -dc "$3" | tar -xf - -C "$work/update"
hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$work/mount"
mounted=true
verify_apps "$work/mount" "$work/update" "$4" "$5"
