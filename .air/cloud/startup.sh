#!/usr/bin/env bash
# Air cloud environment: toolchain, dependencies and browsers for ThinkRail. Safe to re-run.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

if [ "${AIR_STARTUP_MODE:-}" = warmup ]; then WARMUP=1; else WARMUP=; fi
LOGS=$(mktemp -d /tmp/thinkrail-startup.XXXXXX)

log() { printf '[startup +%ss] %s\n' "$SECONDS" "$*"; }
trap 'log "failed at line $LINENO: $BASH_COMMAND"' ERR

retry() {
	local attempt
	for attempt in 1 2 3; do
		"$@" && return 0
		log "attempt $attempt failed: $*"
		sleep 5
	done
	return 1
}

# The image maps localhost to ::1 as well, but has no routable IPv6: servers bind ::1 while clients dial
# 127.0.0.1. /etc/hosts is read-only, so make the resolver stop at its first match (127.0.0.1).
fix_localhost() {
	grep -qx 'multi off' /etc/host.conf 2> /dev/null || echo 'multi off' | sudo tee /etc/host.conf > /dev/null
}

install_bun() {
	local version arch dir
	version=$(sed -nE 's/.*"packageManager": "bun@([^"]+)".*/\1/p' package.json)
	if [ "$(bun --version 2> /dev/null || true)" = "$version" ]; then return 0; fi
	case "$(uname -m)" in
		x86_64) arch=x64 ;;
		aarch64) arch=aarch64 ;;
		*) log "unsupported architecture $(uname -m)"; return 1 ;;
	esac
	log "installing bun $version"
	dir=$(mktemp -d)
	# bun.sh is outside the network allowlist; GitHub releases are inside it.
	local base="https://github.com/oven-sh/bun/releases/download/bun-v$version"
	retry curl -fsSL "$base/bun-linux-$arch.zip" -o "$dir/bun-linux-$arch.zip"
	retry curl -fsSL "$base/SHASUMS256.txt" -o "$dir/SHASUMS256.txt"
	(cd "$dir" && grep " bun-linux-$arch.zip\$" SHASUMS256.txt | sha256sum -c -)
	python3 -I -m zipfile -e "$dir/bun-linux-$arch.zip" "$dir/out"
	sudo install -m 755 "$dir/out/bun-linux-$arch/bun" /usr/local/bin/bun
	sudo ln -sf bun /usr/local/bin/bunx
	rm -rf "$dir"
}

install_system_packages() {
	local lists=(.github/actions/apt-packages/webkit.txt .github/actions/apt-packages/desktop.txt)
	local stamp packages
	stamp="$HOME/.cache/thinkrail-apt-$({ cat "${lists[@]}"; bunx playwright --version; } | sha256sum | cut -c1-16)"
	if [ -f "$stamp" ]; then return 0; fi
	mapfile -t packages < <(cat "${lists[@]}")
	export DEBIAN_FRONTEND=noninteractive
	retry sudo apt-get update
	retry sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${packages[@]}"
	retry bunx playwright install-deps chromium
	mkdir -p "$HOME/.cache"
	touch "$stamp"
}

install_browsers() {
	export PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1
	retry bunx playwright install --only-shell chromium
	retry bunx playwright install webkit
}

prepare_electrobun() { .github/scripts/prepare-electrobun.sh; }

build_web() { bun run build:e2e; }

# Runs the named functions concurrently; prints each one's log and fails if any failed.
run_parallel() {
	local name failed=0
	local -A pids=()
	for name in "$@"; do
		log "$name: started"
		(set -Eeuo pipefail; "$name") > "$LOGS/$name.log" 2>&1 &
		pids[$name]=$!
	done
	for name in "$@"; do
		if wait "${pids[$name]}"; then
			log "$name: done"
			tail -n 5 "$LOGS/$name.log"
		else
			log "$name: FAILED"
			tail -n 100 "$LOGS/$name.log"
			failed=1
		fi
	done
	return "$failed"
}

# Boots the real host on the built UI and drives it over the wire in Chromium and WebKit. Playwright owns
# waiting for the host. The host has no login of its own, so nothing here listens on a public port.
healthcheck() {
	log "healthcheck: browser smoke (host + Chromium + WebKit)"
	THINKRAIL_E2E_SKIP_BUILD=1 bun run e2e e2e/host.spec.ts e2e/settings-search.spec.ts
	log "healthcheck: passed"
}

fix_localhost
install_bun
log "bun $(bun --version), node $(node --version)"
retry bun install --frozen-lockfile

steps=(install_system_packages install_browsers prepare_electrobun)
if [ -n "$WARMUP" ]; then steps+=(build_web); fi
run_parallel "${steps[@]}"

if [ -n "$WARMUP" ]; then healthcheck; fi
log "environment ready"
