---
id: module-cli
type: module-design
status: active
title: CLI host launcher
parent: architecture
depends-on: [module-server, module-shared, module-contracts, module-channel]
tags: [host]
references: [module-artifact-tests, remote-access, submodule-server-host, submodule-server-relay, submodule-cli-attach]
---

## Responsibility

The retained browser launcher and standalone rollback artifact: the `thinkrail` bin. It boots the engine
host in-process and opens the browser UI at its URL, or, as `thinkrail serve`, runs it headless for other
devices to reach ([[remote-access]]); as `thinkrail attach` it is a terminal client of a host
([[submodule-cli-attach]]). It is a thin sibling of `apps/desktop`; all engine and process-boot logic
lives in `packages/server`.

## Flow

1. Parse argv + env into options (`src/args.ts`, a pure function); `--help` prints usage and exits.
2. Resolve the static dir (`THINKRAIL_STATIC_DIR`, else the built web app shipped beside the bin) and
   warn if it is missing.
3. Await `bootHost({ portMode: "free", resolveShellEnv: true, … })`. The shared boot path installs crash
   logging, repairs the login-shell environment, initializes the current PI runtime/Central watcher,
   resolves a free serving port at or above the requested one, and embeds the host in this Bun process. Another CLI or desktop
   host using the same data directory does not block startup; each process serves its own endpoint.
4. On interactive stdout render the shared recursive ThinkRail startup mark with honest `host ready`
   status + the resolved endpoint, retain the parse-stable `thinkrail → <url>` line, and open the browser
   there (cross-platform: `open` / `start` / `xdg-open`, best-effort), unless `--no-open`. Exit-only
   commands and redirected output omit the mark. The printed and opened URL is `ownerUrl` over
   `openOrigin` — `http://127.0.0.1:<port>/?owner=<token>` for a bind that serves IPv4 loopback (the
   default `127.0.0.1`, `0.0.0.0`, `::`), else the bind host itself — with the host's owner token: the
   host exchanges it for an HttpOnly owner-session cookie ([[submodule-server-host]] § Access), so only
   someone who can read this terminal (or the 0600 `<dataDir>/access/owner-token`) opens the UI as the
   owner; the mark shows the bare endpoint. Never `localhost`: the session cookie for `127.0.0.1` is not
   sent to the `localhost:<port>` dev servers most tools print. A tab left open across a host restart
   is signed out (the session lived in that process) but keeps its page under a notice; opening the new
   printed link in the same browser signs it in again, with its typed text ([[submodule-web-access]] § Boot). The
   `thinkrail → <url>` line carries that owner URL; a reader that wants the endpoint takes its origin
   (the binary smoke does).
5. SIGINT / SIGTERM await the shared idempotent `server.shutdown()` before exit; they do not duplicate
   agent, analytics, or resource teardown.

## Interface

`bin` = `./src/index.ts` (bun runs the TS source directly). A leading `update`, `uninstall`, `serve`,
`claim-link`, `relay`, `relay-token`, `gateway` or `attach` positional is a **subcommand** (`thinkrail update [--channel stable|nightly]
[--version X.Y.Z|X.Y.Z-nightly.N|latest]`,
`thinkrail uninstall [--remove-data|--keep-data] [-y]`, `thinkrail serve …`, `thinkrail claim-link
[--url <origin>]`, `thinkrail relay …`, `thinkrail relay-token`, `thinkrail gateway …`, `thinkrail attach [<host> |
--pair <link> | --url <origin>]`) intercepted before the launch flags — see *Self-update* / *Uninstall* /
*Headless host* / *Relay* / *Team gateway* below and [[submodule-cli-attach]]. The set lives in `args.ts`
(`parseSubcommand`, `bootsHost`) because the compiled entry needs it too: only a launch, `serve` (without `--install`) and
`gateway` (which serves the web build's admin page) stage the assets, so the others must not pay for (or,
in `uninstall`'s case, re-create) the staged asset cache. `attach` parses its own options
(`src/attach/args.ts`). Otherwise the launch args: `--port` (stable default 24242,
scans upward to the next free port on collision), `--host` (default `127.0.0.1`: Bun binds `localhost` to `::1` alone on macOS, which
`127.0.0.1` would not reach), `--no-open`,
`--no-analytics` (**per-run suppression of additional analytics only** — basic events remain on;
the durable additional-data choice is Settings → Privacy, see [[submodule-server-analytics]]),
`--verbose` (debug-level logging — threaded to `bootHost` as `verbose: true`; the log files under
`<dataDir>/logs` and their env switch `THINKRAIL_LOG_LEVEL` belong to `submodule-server-log`, whose
module is that variable's single reader — same pattern as `THINKRAIL_NO_ANALYTICS`, so `dev.ts` honors
it too),
`-v`/`--version` (print the baked version and exit), `-h`/`--help`, and one positional `project-dir` (a
git repo to open as a project on boot, best-effort). Env defaults: `THINKRAIL_PORT` / `THINKRAIL_HOST` /
`THINKRAIL_STATIC_DIR` (flag > env > default). `THINKRAIL_NO_ANALYTICS` is documented in `--help` but
deliberately **not** parsed here — the host's analytics module is its single reader (see below) — and so
is `THINKRAIL_ALLOWED_HOSTS`, the extra host names a `--host` beyond loopback is reached by, read by the
host's request guard ([[submodule-server-host]]). Ports must be plain decimals 0-65535: an empty or non-decimal `--port`, or an empty `--host`, throws; an empty or invalid `THINKRAIL_PORT` / `THINKRAIL_HOST` is ignored and the default is used.

## Update advisory

A compiled `stable`/`nightly` binary in the supported `<prefix>/bin/thinkrail[.exe]` layout supplies `bootHost`
with one optional periodic update-notice producer; source and `dev` identities and manually placed binaries do
not expose the capability. After the host is ready it performs a bounded lookup
immediately and every six hours on the baked channel with the same GitHub rules as the installers, reading the
release list through `https://install.thinkrail.ai/releases`: stable reads `releases/latest`, while nightly selects the first `vX.Y.Z-nightly.N` tag from `releases?per_page=20`. Only a
strictly newer version produces `{ currentVersion, availableVersion, channel }` state; discovery failure and
no-update are silent. A different newer release may replace available or failed state, but successful execution
latches until host restart so the still-running old process can neither rediscover nor install another release.

The shared update surface offers **Run Update** for a compiled host and retains fixed `thinkrail update`
guidance for older clients/hosts or a failed run. The action invokes this same installed binary's parameterless
update subcommand asynchronously; the browser cannot select a command, path, channel, version, or URL. Bounded
running/succeeded/failed state converges every client, and success requires the user to restart the
host manually rather than aborting active work. A device of another release cannot use the host at all, so its
update request does include the restart where one is possible (`restartAfterUpdate`, *Headless host*). Discovery and execution remain absent from
`update`/`uninstall`/help/version exits and all source/dev launches.

## Headless host (`thinkrail serve`)

`src/serve.ts` boots the same host through `bootHost` with `portMode: "exact"` (a service keeps its
port) and never opens a browser or signals attribution readiness. It prints the startup mark, the
parse-stable `thinkrail serve → <origin>` line, `fingerprint: …`, each `public URL: …` and, while the host
has no owner, `claim → <origin>/claim#k=<token>` with its expiry and a terminal QR (`src/qr.ts`, ported
from OLavrik's #1090 draft, over `qrcode`), or, for a loopback link no other device can open, one line saying so and no QR. It never prints the owner token: a service's stdout ends up in
journald or a log file. Modes (`parseServeArgs`, `servePlan`, both pure):

- **local** (default): `127.0.0.1:<port>` (24242), for an SSH tunnel; no public URL.
- **`--public`**: `bootHost({ acme })` serves https on `--port` (443) with a Let's Encrypt certificate for
  the `--ip` / `--domain` identifiers, else the address `detectPublicIp` finds on the interfaces (none
  behind NAT: the command refuses and asks for `--ip` / `--domain`), plus port 80 for http-01 and the
  https redirect ([[submodule-server-host]] § Listeners). It binds `::`, which takes IPv4 too, for an
  IPv6 identifier, and for a domain on a machine with an IPv6 address, since the domain may resolve to either
  family; else `0.0.0.0` (`publicBindAddress`, `src/bindAddress.ts`). Ports 0 and 80 are refused: one changes at every
  start, the other answers the certificate check. `THINKRAIL_ACME_DIRECTORY` replaces the CA (Let's Encrypt staging for a trial run). Public
  URLs are `https://<identifier>[:port]`, IPv6 bracketed.
- **`--behind-proxy`**: `127.0.0.1:<port>`, trusting the loopback proxy's `X-Forwarded-*`; `--domain`
  names the proxy's public origin (`https://<domain>`), which also admits that name past the host's
  request guard. Without it there is no public URL, links use the page's own origin, and the proxied name
  must be listed in `THINKRAIL_ALLOWED_HOSTS`.
- **`--socket <path>`** adds a 0600 unix-socket listener (resolved to an absolute path).
- **`--relay`** (with `--public`) also serves the relay role (*Relay* below) on the host's certificate:
  `--relay-port` (8443, since the host keeps 443) and one port per paired host from
  `--relay-host-ports` (8444–8543). `serve` prints the relay URL, its fingerprint and a pairing token.
- **`--relay-url <url>` [`--relay-token <t>`]** keeps the host reachable through that relay
  ([[submodule-server-host]] § Relay), in any mode — typically the local default on a Mac behind NAT.
  The token is needed until the relay first admits the host; after that the host returns to the
  remembered link on every start. When the link opens, `serve` prints `through the relay → <browser
  URL>`, the installed clients' URL and, while the host has no owner, a claim link on the relay's
  origin; a refusal, a relay that is not the pinned one, or another ThinkRail with this data folder that took
  the link over is said on stderr. So is a relay that cannot be reached: once, after the link was down for
  5 s, not on each retry; when it opens again `serve` says so in one line (`src/relayReport.ts`), or prints the
  addresses again when either changed. The addresses
  come from the relay, so their control characters are taken out before the terminal shows them.
- **`--gateway-secret-file <path>`** (needs `--socket`) makes it a team gateway's person host
  ([[submodule-server-host]] § Gateway): the file's person is its owner from boot and the gateway's signed
  principal counts on the socket only. The gateway's spawner runs it as `serve --port 0 --socket …
  --gateway-secret-file …`; with `--port 0` the printed and recorded origin carries the port it got.
- **`--install`** writes a user service that runs the same options (`serveArgv`, restating the parsed
  options with the absolute socket path) with `THINKRAIL_DATA_DIR` / `THINKRAIL_STATIC_DIR` /
  `THINKRAIL_ACME_DIRECTORY` / `THINKRAIL_ALLOWED_HOSTS` passed through where the user set them (`serviceEnvironment`; each start
  of the service serves its own release's web app), and starts it (`src/service.ts`: `installUserService`, over
  the pure `serviceDefinition` of a role — `serve` here, `relay` for `thinkrail relay --install` — then
  `installService`): a systemd user unit (`~/.config/systemd/user/thinkrail.service`, words escaped
  for systemd's `%`, `$` and quoting; `daemon-reload`, `enable --now`) on Linux, a launchd agent
  (`~/Library/LaunchAgents/ai.thinkrail.serve.plist`, `KeepAlive`; `bootout` then `bootstrap`) on macOS,
  nothing elsewhere. The service manager starts the host again whenever it ends (`Restart=always`, `KeepAlive`),
  and `--service`, which only `--install` writes, tells the host so: after an update a device asked for it ends
  itself with `SIGTERM`'s orderly shutdown. An argument, not an environment variable, because the host's own
  terminals and agents would inherit that. Without the flag, or when the process binds a port below 1024 only by
  the program's file capability (which the update dropped, so the new program could not start), it keeps running
  and the device is told what a person must run: the lost capability first, on a service and on a host started by
  hand alike. The relay flags are restated too, the one-time token included (the service's
first start pairs with it; later starts send it and the relay ignores it). With `--public`, `--service` also
makes a failed first certificate wait for its retry ([[submodule-server-tls]] § Certificate manager) where a
person's run fails with the reason: ending would only have the service manager ask the CA again within seconds. On Linux it prints `loginctl enable-linger` and, for a port below 1024,
  `setcap cap_net_bind_service=+ep <program>` — a user manager cannot grant the capability itself, and a
  `thinkrail update` that replaces the binary drops it.

While it runs, `serve` keeps `<dataDir>/serve.json` (`{ pid, url, serverName? }`: a loopback origin and,
for https, the identifier its certificate is checked against) and removes it on exit.

## Relay (`thinkrail relay`, `thinkrail relay-token`)

`src/relay.ts` runs the relay role alone through the server's `bootRelay` ([[submodule-server-relay]],
[[remote-access]] Decision 5): on a server the user owns, a home host behind NAT keeps a link to it,
installed clients reach the host through it end to end and browsers open the host at its own relay
port. Options (`parseRelayArgs`, pure): `--ip` / `--domain` (certified, as `serve --public`; the
detected public IP by default, and the command refuses behind NAT), `--port` (443: the hosts' links and
installed clients), `--host-ports <a>-<b>` (8443–8542, one per paired host, kept across restarts),
`--verbose`, and `--install`, which writes and starts a user service running the same options
(`relayArgv`) exactly as `serve --install` does (`installUserService`, `--service` included), under names of its own
(`thinkrail-relay.service`, `ai.thinkrail.relay`), so a host and a relay can both be services; its lowest
port is the smallest of `--port`, 80 and the host ports; port 80 answers http-01 and redirects. It binds as
`serve --public` does, refuses the same ports, and honours `THINKRAIL_ACME_DIRECTORY`. It prints `thinkrail relay → <relay URL>` (the
fragment is the relay's key, which the host pins), `fingerprint: …`, each paired host's browser URL and
`pairingText`: a one-time pairing token (an hour) with the exact `thinkrail serve --relay-url … --relay-token …`
line and the Settings alternative. The token is printed like the claim link: it grants pairing a host
with this relay, not access to anything. While it runs, `<dataDir>/relay.json` (`{ pid, url }`) names the
relay; `thinkrail relay-token` mints the next token into `<dataDir>/relay/` (the running relay reads it on
the next pairing) and prints it with that URL. Without a running relay it mints none and says to start one,
since a relay mints its own token at start, which replaces any other.

## Team gateway (`thinkrail gateway`)

`src/gateway.ts` runs the gateway role ([[submodule-server-gateway]]) through `bootGateway`. It listens
like `serve` (`parseGatewayArgs` reuses `parseServeArgs` and `servePlan`, but refuses `--port 0`: its links name the port before it listens): local on `127.0.0.1:24240`,
`--public` on 443 with a Let's Encrypt certificate (`--ip` / `--domain`, `THINKRAIL_ACME_DIRECTORY`), or
`--behind-proxy [--domain]`; `--host-ports <a>-<b>` (8443–8942) are the ports people's hosts get one
each, as their own origins on the same certificate (open them in the firewall; behind a proxy, the proxy
serves each as itself), `--llm-port` (24241) is the loopback model proxy people's hosts call, and
`--binary` the thinkrail executable their hosts run (the running binary when compiled, required from
source). Under OS users it must be open to every user of the machine, which the installer's default `~/.local`
usually is not: the gateway refuses to start otherwise and names the closed file or folder
([[submodule-server-gateway]] § Runtime), and the README installs it with `--prefix /opt/thinkrail`. `--spawner os-user|container` (with `--container-image <ref>`, and `--container-engine
docker|podman` (docker) and `--container-network <name>`, which need it) replaces the stored Spawner setting
for this and every later start, once its backend builds (a refused one exits 1); without it the stored one
counts. It refuses to run unless it is root (the gateway's SPEC § Runtime says why), prints the startup
mark (`gateway ready`), `thinkrail gateway → <origin>/gateway/`, the fingerprint, public URLs, host-port
range and spawner, and, while nobody administers it (after that, `claim-link` prints one), the claim link `<origin>/gateway/claim#k=<token>&fp=<fingerprint>`
with a terminal QR. `--socket`, `--install`, `--gateway-secret-file` and the `--relay*` flags are `serve`'s
only.

## Claim link (`thinkrail claim-link`)

Without `--url` it first asks the team server running on this data dir (`requestGatewayAdminLink`,
[[submodule-server-gateway]] § The way back in, over the gateway's own socket) and prints that link; only the user
the gateway runs as can. When none answers, it asks the host:

`src/claimLink.ts` asks the running host for a link for its owner: `POST /access/owner-link` with the data
dir's owner token as a bearer (`storedOwnerToken`) and the access request header (hand-rolled, like the
smoke's frames). The host comes from `--url`, else `serve.json` while its pid
lives. The token only ever goes to this machine: `localOriginOf` refuses a `--url` that is not loopback, for
`attach` too, no redirect is followed and no `HTTP_PROXY` is used (`ownerRequest`); an https record is reached at loopback with TLS verified against `serverName`, so a host behind a
1:1 NAT need not reach its own public address. The link's origin is the host's first public URL from
`whoami`, else the origin asked; the link carries the token and the answer's `linkFingerprint` in its
fragment (`ownerLinkUrl`), so a client checks the host key before it pins it; it prints the same block as
`serve`. While nobody owns the host the link claims it; after that it is a join link that adds a device for the
owner without approval, so an owner who lost their last browser gets back in from the host itself. Whoever can
run the command can read the owner token already, so the link gives nothing new.

## Self-update (`thinkrail update`)

`src/update.ts` ports the old repo's `thinkrail upgrade` (renamed): it re-invokes the **published
installer** for the binary's channel — `install.sh` on macOS/Linux, `install.ps1` on Windows — so the
installer stays the single source of the download → checksum → replace → PATH logic. For an installed binary,
the running `<prefix>/bin` layout is authoritative; an explicit channel flag wins, then metadata from that same
installation, then its baked channel. A source invocation without a running binary layout may use
`~/.config/thinkrail/install.json` and falls back to `stable` / `~/.local`.

- **Unix:** `curl` the script, feed it to `bash -s -- --channel … --prefix … [--version …]`.
- **Windows:** fetch `install.ps1`, write it to a temp `.ps1`, and run it through the first available
  PowerShell host (`powershell.exe`, else `pwsh.exe`) as
  `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File <tmp> -Channel … -Version … -Prefix …`.
  `-File` (not `irm | iex`, which needs a shell to pipe through, and not `-Command`, whose quoting is a
  minefield) hands the installer's own params through argv. All three params are passed **always**,
  including `-Version latest`: install.ps1's params *default from the `THINKRAIL_*` env vars*, which the
  child would inherit, so being explicit is what makes an update deterministic for a user who has one
  set. Replacing the *running* exe works because install.ps1's `Install-ThinkRailBinary` renames a locked
  `thinkrail.exe` aside to `thinkrail.exe.<rand>.old` (Windows refuses to *delete* a running image but
  permits *renaming* it) and drops the fresh one in; the next install sweeps the leftover.

Any Windows failure (fetch, no PowerShell host, installer non-zero) falls back to *printing* the manual
per-shell command (`windowsManualUpdateMessage`) with the releases page under it: cmd's `set "X=v" &&`
and PowerShell's `$env:X='v';` are not interchangeable. Update planning binds metadata to the running
`<prefix>/bin/thinkrail[.exe]` before trusting its prefix or channel; stale/unrelated metadata cannot update a
different copy. Missing metadata falls back to that running layout, including normalized legacy Git-Bash
`/c/...` and `/cygdrive/c/...` prefixes. Prefix representability follows [[module-ci-release]] rather than an
ASCII-only path policy: Unicode and benign punctuation remain valid. A manual binary outside the representable
layout—including a directly run release asset such as `thinkrail-linux-x64`—fails closed with manual guidance
rather than installing under `.local`; that preflight also withholds the host update capability. Version/channel
combinations are validated after resolution. The planning functions remain pure and unit-tested; only installer
fetch and execution touch IO.
Every update address in the binary is on `install.thinkrail.ai`, so a repository move cannot strand an installed
CLI ([[module-ci-release]] § CLI installation). `THINKRAIL_INSTALL_SCRIPT_URL` / `THINKRAIL_INSTALL_PS1_URL`
override the installer URLs (testing / forks). See `module-ci-release` for the installers themselves.

## Uninstall (`thinkrail uninstall`)

`src/uninstall.ts` is the inverse of the installers, and only of them: it removes **the executable, the
PATH edit the installer made, `install.json`, and the binary's staging cache** — then *asks* about the
user's app state (the data dir), which is **kept by default** because it holds the workspace git
worktrees and any uncommitted work in them. pi's own state (`~/.pi`) is never touched: it is not ours.

- **Plan, then confirm, then act.** `resolveUninstallTargets` is pure (platform + home + install
  metadata + `process.execPath` → the paths); an inspection pass narrows it to what actually exists (and
  which rc files really carry the installer's block) so the printed plan is *true*; then the prompts;
  then the removals, each reported as `removed` / `kept` / `not found` / `failed` (any `failed` → exit 1).
- **Prompts** (`node:readline/promises`): the data-dir question (default *keep*), then a final confirm.
  `-y`/`--yes` skips both and `--keep-data`/`--remove-data` answers the first one non-interactively; with
  no TTY and no `--yes` the command refuses rather than guessing.
- **Which executables:** `<prefix>/bin/thinkrail[.exe]` from the install metadata (else the installers'
  `~/.local` default) **plus `process.execPath` when it is itself a `thinkrail` binary** — that covers a
  custom prefix whose `install.json` is gone. Nothing else is ever deleted, whatever the metadata says.
- **The PATH edit, per platform seam:** on Unix the installer's block is *self-identifying*
  (`# >>> thinkrail PATH >>>` … `# <<< thinkrail PATH <<<`), so `stripRcPathBlock` removes it from every
  candidate rc file that carries it (bash/zsh/`$ZDOTDIR`/`.profile`, and the fish `conf.d` file is
  deleted when nothing but the block was in it) — and refuses to touch a file whose block has no end
  marker rather than truncating it. On Windows the registry entry is *opaque* (nothing marks it as ours),
  so install.ps1 **records whether it added the entry** (`install.json`'s `path_entry_added`, sticky across
  re-installs of the same prefix — an update sees `already` precisely because an earlier run of ours added
  it) and the uninstaller removes it **only for that flag, and only for the prefix it was recorded
  against**. Being installed is not the same as having added the entry: `-NoModifyPath`, an entry that was
  already present, a failed registry write and a Git-Bash `install.sh` install all record an install
  without touching the Windows PATH, and legacy metadata predates the flag — all of those are *not ours*,
  so the PATH is left alone and the user is told which dir to check. Both sides read `/` and `\` in an entry as the same separator, so a
  user's own `C:/…/bin` entry counts as already present: install never appends a duplicate it would then
  record as its own, which the uninstaller would remove together with the user's entry. The edit itself runs
  as an embedded PowerShell script —
  the exact inverse of install.ps1's `Add-ThinkRailToUserPath` (same `HKCU\Environment` handling,
  preserving the value's `REG_EXPAND_SZ` kind, comparing entries raw *and* `%VAR%`-expanded, then
  broadcasting `WM_SETTINGCHANGE`) — because round-tripping a raw PATH value through a pipe would risk
  mangling non-ASCII entries in the console code page.
- **Deleting the running program:** Unix unlinks a running binary happily. Windows cannot, so the exe is
  renamed to the same `thinkrail.exe.<rand>.old` name install.ps1's cleanup already recognizes, and a
  detached PowerShell retries the delete for a few seconds after we exit; the report says which happened.
  Stale `.old`/`.new` leftovers in the bin dir are swept too.
- `src/powershell.ts` is the shared seam for both Windows paths (find a host, run a script text through
  it, `psQuote` a value into a single-quoted literal). `src/paths.ts` owns the *installed* layout —
  `install.json` (read by `update` + `uninstall`) and the staging cache root (written by
  `compiled-entry`, deleted by `uninstall`) — so those three agree by construction.

## Version stamping (release seam)

`@thinkrail/shared/version` exports `{ version, channel, commit, posthogProjectKey }` with a permanent
from-source default (`0.0.0-dev`, empty key). The release pipeline overwrites that one module in the
throwaway CI checkout before building CLI and desktop, so both report identical identity and only
release builds carry an analytics key. `bootstrap.ts` prints the shared version for `--version`, passes
it into `bootHost` for `server.welcome.appVersion`, and threads the key, channel, `build: "binary" | "source"`, and the per-run additional-data suppression into analytics. When normal opening is enabled it also supplies the existing `openBrowser` launcher callback for the packaged binary's one-shot attribution claim, opens the local UI first, then explicitly signals `server.startAttributionClaim()`. `--no-open` omits that capability and never signals readiness, so it does not consume an attempt. Source runs remain ineligible.

## Launch entries + build provenance

`src/bootstrap.ts` owns the launch sequence (argv → subcommand or host boot → open browser) and exports
`launch(build: BuildKind)`, which carries the single error-exit path. The two entries differ *only* in the
provenance they declare, and each knows its own by construction rather than by inspecting the runtime:

- `src/index.ts` — the `bin`, i.e. run **from source**: `launch("source")`.
- `src/compiled-entry.ts` — the **compiled binary**'s entry (staging + pi registrations first):
  `launch("binary")`.

`build` rides analytics as a plain property, so `channel = dev` runs are still separable into a locally
compiled binary vs a source run (see `submodule-server-analytics`). Deliberately *not* sniffed from Bun's
`/$bunfs/` module paths: that's an implementation detail a Bun bump can change, and it would mislabel
silently. `src/args.ts` parses `--no-analytics` into `CliOptions.noAnalytics` but does **not** read
`THINKRAIL_NO_ANALYTICS` — the host's analytics module is that variable's single reader, so every
entrypoint honors it for additional data (including `packages/server/src/dev.ts`, which parses no argv).
Neither spelling suppresses basic events; both help entries disclose that scope rather than promising
zero analytics traffic. CI/test suppression remains host-owned and covers both tiers.

## Single-file binary (`build:binary`)

The binary embeds its source map (`--sourcemap`, ~+17 MB on top of the bytecode build; Bun's `--compile`
embeds a map whenever it emits one, so no upload path avoids the size) so Bun resolves error stacks
on-device, bytecode included; the build deletes the external `.map` it also writes, refuses to embed web
`.map` files, and compiles from `BINARY_SOURCE_MAP_BASE` (`apps/cli`), which the launcher passes as
analytics `remapBase` for binary builds because remapped frames are relative to that directory.

`bun run build:binary` produces a **standalone `thinkrail` executable** — one self-contained file per
platform — via `bun build --compile`. Bun bundles the host *and* transparently embeds the `bun-pty` native
lib (on Linux staged like the rest, below); the extra steps are the **web UI** (a directory the host normally serves), the **bundled pi
extensions** (which the server path-loads out of `node_modules` in dev — impossible inside a binary),
and `trash`'s **native helper sidecars** (which macOS/Windows must execute from real filesystem paths):

- `scripts/build-binary.ts` consumes `@thinkrail/server/build-support`, writes three **transient** generated modules, runs
  `bun build --compile --no-compile-autoload-bunfig --bytecode --format=esm --sourcemap --target=<host|--target>` on
  `src/compiled-entry.ts`, then deletes them (so the artifact cannot execute a project-local
  `bunfig.toml` preload before ThinkRail boots, and the working tree + `tsc` stay clean); each generated
  module has a committed `.d.ts` type contract `tsc` resolves against
  when the `.ts` is absent:
  - `src/web-assets.generated.ts` — enumerates `apps/web/dist`: a Bun file-attribute import per asset +
    a `{ route, data }[]` manifest + a content-hash version.
  - `src/bundled-extensions.generated.ts` — **value-imports the three bundled pi-package entries**
    (`pi-spec-graph`, `pi-thinkrail-workflow`, `pi-todos`), resolved from the
    *server package's* module context (absolute paths — they aren't deps of `cli`), so Bun compiles the
    raw `.ts` and their real deps (`yaml`, …) into the binary. ThinkRail extensions listed in the server
    registry ([[submodule-server-extensions]]) get no generated entry — `@thinkrail/server` imports them
    statically, so `bun build --compile` carries them (and their deps such as `linkedom`, or
    `pi-web-access` with `unpdf`) through the normal server graph. Plus every `BuildRuntimeSources.skillRoots`
    entry (`pi-spec-graph`/`pi-thinkrail-workflow`/`pi-todos` `skills/` and the server's own host skills in
    `packages/server/skills` under the `host/` route; each registry extension's `skillPackages` roots under
    `extensions/<name>/`, so a switched-off extension's folder can be left out of pi's skill inputs) embedded like web assets
    (matching what dev wires via `additionalSkillPaths` — parity, not a superset). Its `.d.ts` types the
    factories via the server's exported `BundledExtensionFactory`, so `cli` still never imports
    `@earendil-works/pi-coding-agent`.
  - `src/runtime-assets.generated.ts` — embeds `trash`'s `macos-trash` and `windows-trash.exe` helper
    binaries, resolved from the server package's dependency context, as a content-hashed manifest, and a Linux
    target's `bun-pty` library (`embeddedPtyLibrary`, null elsewhere).
- `src/compiled-entry.ts` is the binary's entry: on startup it stages the embedded web + skills +
  runtime-helper files to per-build cache dirs (`$XDG_CACHE_HOME`/`~/.cache`/temp; files written straight into the versioned dir,
  then a sibling `<dir>.complete` marker written **last** — readiness is gated on the marker, so a killed
  first run leaves an incomplete cache that's re-extracted next launch. **No stage-then-rename**: Bun's
  `renameSync` of a fresh non-empty dir `EPERM`s on Windows, so the marker replaces the directory-rename
  publish), makes the macOS helper executable, hands the staged web app to `launch` (never through
  `THINKRAIL_STATIC_DIR`, which holds only what the user set, because terminals and an installed service inherit it), then **awaits** the server's
  **`registerBundledRuntime`** seam — which injects the factories + staged skills dir + real trash-helper
  paths **and** performs pi's binary-only registrations (the
  statically-bundled OAuth flows + the Bedrock provider module, replacing pi's binary-hostile dynamic
  imports — see the server agent SPEC) — then hands off to `index.ts`. (**No photon wasm** — the agent's read tool is set to send images raw, server-side.
  Skills must be staged to the *real* filesystem: pi reads `SKILL.md` via plain fs and embeds the path in
  the system prompt.)
- **Terminal library** (`src/ptyLibrary.ts`, Linux). Bun unpacks an embedded library to the temporary folder, and a
  hardened server, or Docker's `--tmpfs /tmp`, mounts that `noexec`, so no terminal could open there. A Linux build
  also embeds `bun-pty`'s library in `src/runtime-assets.generated.ts`, and a launch that boots a host puts it in
  the cache root as `pty/<content hash>/<name>` and names it in `BUN_PTY_LIB`, as the desktop does.
  - *Why not `exec` on the container's `/tmp`:* it would fix one of the two cases and take a restriction away; the
    person's own cache, where they may already run programs, needs nothing loosened.
  - The library runs inside the host, so nobody else may be able to replace it: it is written `0600` through a
    temporary file and a rename (another launch may have the old one mapped), its bytes are compared on every launch, and
    it counts only when every folder above it belongs to this user or root and is not writable by a group or by others (a sticky
    folder is fine, and so is a group-writable one below a folder that lets nobody else through, such as `~/.cache` in
    a `0700` home; who is in a group cannot be told from its id). The real path is checked and named, not a link to it. So root that kept another user's `HOME` does not load from there.
  - When it cannot be used, or does not load (a `noexec` home), `BUN_PTY_LIB` stays as it was and Bun unpacks its own copy
    as before. macOS and Windows always do that.
- **Bytecode.** `--bytecode` embeds JSC bytecode next to the bundle, so a launch skips parsing the
  ~25MB host graph: `/health` is ready about 0.3s sooner on darwin-arm64 and about 0.7s sooner on
  linux-x64. `--format=esm` is required because `compiled-entry.ts` uses top-level `await`; without it
  `--bytecode` emits CJS, which rejects it. The cost is size: about +41MB on linux-x64 and about +42MB
  on darwin-arm64. This relies on the root Bun pin being 1.4.1+: Bun 1.4.0 embedded about +109MB on
  linux-x64 and crashed cross-target bytecode builds at launch (oven-sh/bun#18416). The runtime that reads
  the bytecode is the Bun that wrote it, so a version mismatch cannot silently disable it. Bun 1.4.3
  also optimizes bytecode at build time; if a build aborts there (oven-sh/bun#44926), add
  `--no-optimize-bytecode`. Minification is not applied: it renames identifiers that stack frames and
  `constructor.name` checks read.
- Cross-compile with `--target=bun-darwin-arm64|bun-linux-x64|bun-windows-x64|…`; each bundles that
  platform's matching `bun-pty` lib. The binary is platform-specific and self-extracts a few MB on first run.
- **Windows identity.** A compiled exe otherwise inherits everything from `bun.exe`: Bun's icon and
  its VERSIONINFO ("Bun"/"Oven", Bun's version). So Explorer, Task Manager, Properties and the firewall
  prompt would all name Bun. For a Windows target the build therefore passes Bun's `--windows-icon`,
  `-title`, `-description`, `-publisher`, `-copyright` and `-version` flags.
  - The strings come from [[module-shared]]'s `windowsFileIdentity`. Task Manager shows the description,
    so it equals the product name.
  - The icon is [[module-shared]]'s `windowsIconPath`, from the native icon set both launchers ship.
  - Bun applies these flags only on a Windows host. The release and CI Windows builds run on Windows; a
    cross-compile from macOS/Linux skips them with a warning and keeps Bun's identity.
  - Bun keeps its own named `IDI_MYICON` group, which the shell picks before numbered groups, and maps
    it to icon #1 only (oven-sh/bun#32428). The ICO must therefore list its 256 frame first; the shell
    downsamples it for smaller sizes.
  - The output file is deleted before compiling, because writing metadata into an existing exe can fail
    (oven-sh/bun#24079).
  - Post-editing the exe is not an option: `pe-library`/`resedit` refuse the `.bun` section Bun places
    after `.rsrc`.
- **Verify by booting the artifact** (not just building it): extension wiring regressions surface only at
  runtime — e.g. path-loading broke silently for every extension added after the binary build first landed.
  [[module-artifact-tests]]'s CLI smoke (root: `bun run smoke:binary`, after `build:binary`) boots the built binary
  against throwaway data/agent/cache dirs. Its CLI adapter runs the shared
  test workspace's shared host assertions also used by desktop; CLI-only assertions additionally
  prove the staged-cache and command-line shape. Together they assert: a project-local `bunfig.toml` preload does **not**
  execute, `/health` answers, `/` serves the staged UI, the bundled skills staged to the cache dir,
  **an external synthetic PI extension loads by absolute path** through the compiled artifact's public PI
  loader with no `pi` executable on `PATH`, under both the default and a custom `PI_CODING_AGENT_DIR`
  (test-owned source only; no Central-generated artifact is committed, copied, read, or snapshotted),
  **an OAuth sign-in reaches its auth URL** (a WS
  `provider.loginStart` for the Codex provider must answer the method select and push an `authUrl`
  frame — offline and credential-free, since pi's flow only does PKCE + a local callback server before
  notifying the URL; this pins the statically-registered OAuth flows, which can only break inside the
  artifact — the frames are hand-rolled JSON, keeping `contracts` out of the cli), **moves a seeded pi
  transcript through `session.delete` into the OS trash** (pinning the static `processMountinfo` parser
  inclusion that `trash`'s Linux implementation otherwise reaches through a binary-opaque CommonJS
  require; the fixture is seeded at the **host-reported `worktreePath`**, never the smoke's own temp path,
  because the host stores git's symlink-resolved root — macOS `/var` → `/private/var`, Windows' 8.3 `TEMP`
  — so a fixture written at an unresolved path lands in an encoded session dir the host never scans, and
  the delete then truthfully no-ops while the file stays put; its header cwd is `resolve(worktreePath)`, as
  pi writes one, so a stored directory spelled unlike pi's header, #766, fails the probe instead of matching
  itself), creates an offline session so every bundled
  factory is evaluated, verifies both macOS/Windows helpers were staged from the artifact, and SIGTERM
  exits 0. CI builds + smokes the binary on **ubuntu and windows** (each its host target): windows on every PR that
  touches the app, ubuntu with `e2e:binary` on every merge group and on PRs whose change can affect artifacts (see
  `module-ci-release`); macOS binary coverage stays release-matrix-only. The Windows leg is not optional
  polish: the host reaches that extension only when its Central inspection says *installed and supported*,
  so the whole assertion is Windows-executable-shaped, and an ubuntu-only smoke let #255 ship a release
  matrix that failed for two days while publishing nothing (see `module-ci-release`). It does not prompt a
  provider; real turn behavior stays in `e2e:agent`. The smoke's **broad-net sibling** is `bun run e2e:binary` (root
  `e2e/playwright.binary.config.ts`): the whole no-agent e2e suite executed against this binary — in CI on
  those same runs. And `bun run check:seams` (root `scripts/check-binary-seams.ts`) is the build-time canary
  for the seam class: it fails when a pi bump introduces a new bundler-opaque dynamic import the server's
  `registerBundledRuntime` doesn't statically register. The scan **excludes `pi-coding-agent/dist/bundle/`**
  (recorded as a skipped dir in the script, stale-checked like the allowlist): pi ≥ 0.84.3 ships a bundled
  runtime there for its own CLI `bin` and `./rpc-entry` export — the only two ways to reach it — while the
  in-process library import (`.` → `dist/index.js`) stays on the modular runtime, so the bundle's opaque
  imports (content-hashed chunk duplicates of the allowlisted modular seams) are dead code in ThinkRail and
  allowlisting them by chunk name would churn on every pi release.
- **The smoke's fixtures are host-OS-shaped, not POSIX-shaped.** Every one of them was a Windows failure
  in a green-on-Linux suite:
  - The **fake Air CLI is compiled** (`bun build --compile` into `air`/`air.exe`), not written
    as a `#!/bin/sh` script: the host only feeds the synthetic extension to PI when `inspectJbcentral`
    resolves *and spawns* an `air` reporting a supported version, and Windows can neither resolve an
    extensionless file as an executable nor `CreateProcess` a shell script. A `.cmd` shim was rejected —
    `Bun.spawn` cannot launch a batch file without a `cmd.exe` wrapper, and it splits the fixture per shell
    dialect. Its argv surface stays the reviewed one: `--version` prints a synthetic `air <semver> (commit: …)` signature line,
    everything else exits non-zero (so the background `status` probe stays an `unknown` observation).
  - The **pi-free `PATH` is derived from the live `PATH`** by dropping the entries that hold a `pi`
    executable, then prepending the fake bin dir — never a hardcoded `/usr/bin:/bin` skeleton, which on
    Windows leaves the host without `git.exe` or System32 (`project.open` shells out to bare `git`). The
    smoke still asserts no `pi` is reachable, and additionally that `git` survived the filter.
  - **`HOME` *and* `USERPROFILE` point at the smoke's temp home** in every spawned host, because
    `homedir()` — which pi's `getAgentDir()` uses — reads `USERPROFILE` on Windows and ignores `HOME`.
    Without it the default-agent-dir probe writes into the runner's (or a Windows developer's) real
    `%USERPROFILE%\.pi\agent` instead of the sandbox.
  - **Every spawned host's env is built by `hostEnv`, which drops the inherited case-variants of the keys
    it overrides.** Windows env names are case-insensitive and the runner's is spelled `Path`, so the
    familiar `{...process.env, PATH: x}` ships *both* keys and the child reads the inherited one — the host
    then ran with the machine's real PATH, saw no fake `air`, reported `absent`, and never loaded the
    extension while the fixture itself was provably fine.
  - **Both legs require `provider.status`'s `jbcentral` to be `configured`**, not just the model to be
    present: the artifact sits inside the *default* agent dir, so a leg that only checks `model.list` could
    in principle pass through pi's own agent-dir discovery instead of the Central-fed absolute path this
    gate exists to pin. The status read waits out a transient `configuring` (a boot-time watcher event).
  - **The two hosts run one at a time**: the default-agent probe boots, asserts and exits before the
    custom-agent host is spawned. They load the *same* on-disk extension, and a concurrent initial load
    races on the loader's transpile cache — harmless on POSIX, an EPERM-class failure on Windows, where the
    loser silently falls back to a runtime without the extension (`prepareInitialRuntime`'s plain-runtime
    path). A failed *rebuild* keeps the loaded generation, so only the boot load can lose the provider this
    way — which is why the assertion reports `provider.status`'s `jbcentral` state on failure: `load-failed`
    names that cause, `absent` names a fixture that never ran.

## Boundary

- **Owns:** `src/args.ts` (pure `parseArgs(argv, env) → CliOptions` + `parseSubcommand` + `bootsHost` +
  `USAGE`, and `serve` / `claim-link` / `relay` / `gateway`'s `parseServeArgs`, `publicUrlsOf`, `serveArgv`,
  `parseClaimLinkArgs`, `parseRelayArgs`, `parseGatewayArgs` and usage), `src/serve.ts`, `src/gateway.ts`,
  `src/service.ts`, `src/claimLink.ts` (with `<dataDir>/serve.json` and `runningServe`), `src/relay.ts`
  (with `<dataDir>/relay.json`), `src/relayReport.ts`, `src/qr.ts`, `src/attach/` ([[submodule-cli-attach]]),
  `src/index.ts` (the run-from-source `bootstrap()`: shell env → server → browser open → signal handlers),
  and the binary build (`scripts/build-binary.ts`,
  `scripts/artifactName.ts` — exposed as `@thinkrail/cli/artifact` and the one place the artifact filename
  rule lives, including the `.exe` Bun appends for a Windows target, so the build's output path and the
  smoke's default input cannot disagree the way they did on Windows. It also holds the Windows-target
  rule. The release action re-derives the same name in bash because it is also the published-asset
  contract, see `module-ci-release`),
  `src/compiled-entry.ts`, `src/web-assets.generated.*`, `src/bundled-extensions.generated.*`,
  `src/runtime-assets.generated.*`),
  `src/update.ts` (the `update`
  subcommand plus same-channel GitHub release discovery for the host advisory), `src/uninstall.ts` (the
  `uninstall` subcommand), `src/paths.ts` (the installed layout:
  `install.json` + the staging cache root), `src/ptyLibrary.ts` (the staged terminal library), and `src/powershell.ts` (the Windows PowerShell seam). Central
  integration remains a server/auth feature; the launcher has no Central subcommand or protocol implementation.
- **Allowed deps:** `@thinkrail/server` (`bootHost`, `registerBundledRuntime`, build-support, `dataDir` — the
  uninstaller has to name the app state dir, and must name the *same* one the host uses —, `ownerUrl`,
  `claimUrl`, `detectPublicIp`, `storedOwnerToken`, `bootRelay`, `mintPairingToken`, `bootGateway`,
  `gatewayLinkUrl`, `requestGatewayAdminLink`), `qrcode` (the terminal QR); `@thinkrail/contracts` (the wire `src/attach/` speaks, and the
  routes, addresses and relay status `args.ts`, `claimLink.ts` and `relayReport.ts` read);
  `@earendil-works/pi-tui` (the terminal UI of `src/attach/`, and `replaceControlCharacters` in
  `relayReport.ts`); for `src/attach/` only, `@thinkrail/channel` and its `./link` (pairing and the link to a
  paired host);
  `@thinkrail/shared/startupMark` (the shared boot
  signature renderer) + `@thinkrail/shared/version` (the shared release identity) +
  `@thinkrail/shared/loopback` (where an owner token may go) +
  `@thinkrail/shared/windowsIdentity` (the Windows file properties and ICO the build stamps), Bun/Node;
  the generated build module may
  value-import the bundled extension packages' entries (resolved via the server package — build-time
  only, deleted after compile).
- **Forbidden:** product feature/domain logic; reaching into the server's internals (use only its public
  surface); importing the web or desktop layers; `@earendil-works/pi-coding-agent` directly; importing
  the artifact test workspace. Its smoke adapter and shared probes belong to
  [[module-artifact-tests]]. An ordinary product feature must not need a CLI implementation.

## Get right

- A stable default port is friendlier than `port:0` for a CLI you re-run, but you must know the resolved
  port to open the URL — so scan upward from the requested port to the first free one, then open the
  resolved origin. (`Bun.serve` won't surface `EADDRINUSE` for a busy port, so the free port is found by
  probing, not by catching a bind error — see `@thinkrail/shared/freePort`.)
- The browser is a first-class client, not a fallback — the same UI can point at a remote host.
- The agent runs in this process — a fatal fault takes the app down (the accepted in-process tradeoff).
- `resolveShellEnv()` runs once, before any `AgentSession`.
- The startup mark is a presentation of the resolved launch result, never a second readiness signal:
  `bootHost` must return first, and the parse-stable `thinkrail → <url>` line remains unchanged beneath it.

## Later

The shipped desktop sibling swaps "open a browser" for "open a native webview" over the same `bootHost()`
lifecycle.
