---
id: submodule-desktop-hosts
type: submodule-design
status: draft
title: Desktop hosts — saved hosts, their links and entry points, Add server
parent: module-desktop
references: [remote-access, submodule-channel-link, submodule-server-people, submodule-web-host-shell]
tags: [desktop, remote, security]
---

## Responsibility

The desktop's side of [[remote-access]] Decision 6 and 7: which hosts this window shows and how it
reaches each. `HostManager` keeps the saved hosts, opens one `openHostLink` and one `serveEntryPoint` per
remote host ([[submodule-channel-link]]), so every remote host's surface runs in a loopback origin of its
own, reports each host's status, pairs new hosts (Add server), and runs a mismatched host's update
action. The embedded local host is listed first as `LOCAL_HOST_ID` (`local`), always connected; its
surface is the local host's own origin. Nothing here imports Electrobun: the launcher wires the manager
to the shell window ([[module-desktop]] § Hosts and surfaces), and the browser suite runs it unchanged.

## Store

`HostStore` under `<userData>/hosts/`: `hosts.json` (version 1) lists `SavedHost { hostId, name,
fingerprint, kind: "link" | "ssh", route, ssh?: { alias, remotePort }, pins, addedAt }`, and each device
key lives in `keys/<hostId>.json` — the Ed25519 key (PKCS#8 PEM), its public key and the X25519 channel
secret. Both files are written 0600 through a temporary file and a rename; the key is written before the
entry that names it. An entry or key that does not validate (a route that is not an http(s) origin, an
alias that could be an option, a key file whose halves do not match) is left out, never repaired. The
pins are the host keys the pairing link named (below); a changed host key stops the link, and saving a
host never replaces an entry pinned to another key.

## Status

Each remote host's status follows its link: `connecting` (until the first failure), `connected` (open),
`unreachable` (waiting to retry, and while it retries), and the link's terminal stops: `revoked`
(`refused`: the device was revoked or its person removed), `identity-changed` (`identity_mismatch`) and
`needs-update` (`version_mismatch`, with both releases and `update: "host" | "client"` — the older side,
by version with a prerelease before its release, then by protocol). The shell mounts a surface only while
its host can serve one, so a host has none before its link first opens: a page loaded while the host is
off would stay an error page.

## Surface URL

A host's `surfaceUrl` is its entry point's URL plus the route its surface last showed (`routeFor`). The
route is read once per entry point, when its link first opens: the shell makes a surface anew when its URL changes, so a URL that
followed the saved route would reload the surface on the next state push after every navigation.

## Update action

For `update: "host"` the desktop calls `requestHostUpdate` ([[submodule-channel-link]] § Host update): the
host keeps a mismatched channel open for that one request, so the device never signs in over HTTP. It answers
when its install ended. When it restarts itself, or the channel closed before the answer, the link is reopened every
5 s (a host that is down is left to the link's own retry, and one that came back meanwhile keeps its link and page), at most 24 times, until the host answers with this
release or stops differently. Any other end is the host's `updateOutcome`, which the shell explains: `failed` (also a
host still on the old release after that wait), `unavailable` (no release it can install, or this person may not
ask), `restart` and `restart-port` (installed, but a person must start it there). Asking again after either of these only
reconnects: the outcome stays until the host answers with another release than the old one. For `update: "client"` it asks the desktop's own
update controller to check.

## Add server

- **Link.** A pasted claim or join link. Its `fp` gives the `hostId` (`hostIdOfDigest`), so a host that is
  already listed is refused before anything is sent; then `pairDevice` with a fresh device identity, which
  checks the host key against the link's `fp` before it pins anything ([[submodule-channel-link]]). A
  join that waits for approval shows its six digits. Cancel works until the host is saved, except that a claim once
  sent is finished and its host listed: the host gives its owner's seat only once, so dropping the key would lock
  the owner out. A finished add switches the window to its host; a cancelled one leaves the window where it is.
- **SSH.** A `Host` alias of `~/.ssh/config` and the files it `Include`s (patterns left out), read as OpenSSH reads them: quoted names work, a `#`
  starts a comment, and an `Include` of a missing file or folder is ignored. The system
  `ssh` runs with argv arrays only and never prompts (`BatchMode`). Every call opens a connection of its own
  (`ControlMaster=no`, `ControlPath=none`): with a shared one the tunnel's `ssh` would hand its port to the
  person's master and exit at once, and the master stays theirs. It looks first (`lookCommand`, which
  changes nothing): the installed version, the `serve --install` service, and a running host from its
  `serve.json` with its owner token, in the data directory the service names (decoded from the escapes of a systemd
  unit or a launchd plist). The server may serve other
  people, so what is there decides:

  | On the server | What happens |
  |---|---|
  | a running host | nothing: paired at the port it already uses |
  | a stopped service | started with its own settings |
  | ThinkRail of this release or newer, no service | `thinkrail serve --install` (port 24242) |
  | an older ThinkRail, no service | `update-needed`: replaced only when the person agrees, then as above |
  | nothing | `install.sh` pinned to this release, then `serve --install` |

  A user service ends with its user's last session, and the tunnel's session ends with the desktop. So before
  `serve --install` on a systemd server `lingerCommand` turns lingering on (`loginctl enable-linger`, which
  often needs no administrator for one's own user); where it stays off the result carries the exact `sudo`
  command (`keepRunning`), which the dialog shows. A check that did not run fails the add before there is a service,
  so the next attempt checks again. A host that was already there is not touched.

  Cancel works until the host is saved, pairing included: the attempt's abort signal kills the running `ssh`
  child, is checked before each step and once more before the save, so a cancelled host is never listed. Only
  `serve --install` runs to its end (at most 30 s), so the undo never works beside it. When the attempt began
  on a bare server, `undoCommand` then removes what it made: the service, `~/.local/bin/thinkrail` and
  `install.json`. Only a command of this attempt that reported success (`install.sh`, `serve --install`) makes
  something its own; what else is there may be another person's install. It never runs `thinkrail uninstall`, which also cleans up after other installs. Bare is what
  the look reports only when it finds no service, nothing at the binary's path (a broken program or a dangling link counts, for each of these files), no
  `install.json` (written for an install in any folder) and no `thinkrail` on the `PATH`; any other server is
  never undone. When in doubt something is left behind: the data directory and lingering stay, a cancel during
  the install leaves whatever `install.sh` already wrote, a service that appeared meanwhile keeps everything, and
  a service that could not be stopped keeps its files, the binary and the record. While the attempt unwinds, another Add server
  answers `busy`, not `failed`.

  `install.sh` gets `--channel`, `--version` and `--no-modify-path`; a development build has no release to
  install and stops there. A paired host of another release shows "Needs update", whose action asks as for
  any other host. Each remote command is `sh -c` over a constant script whose only values are that validated
  version, its channel and the port, never user input; the alias is one argv element after `--`. An
  `ssh -N -L 127.0.0.1:<free>:127.0.0.1:<port>` tunnel becomes the host's route, kept up while the host is
  saved (respawned on the same port when it exits). A host with its own certificate (`serve --public`) is
  asked through the tunnel with TLS checked against its `serverName`, then paired and saved as a `link` host
  at its public URL. Requests into the tunnel never use a proxy. Over the tunnel the owner token mints an owner link (`POST /access/owner-link`,
  [[submodule-server-people]]): the SSH user is the host's OS user, so this device joins the owner person.
  The token is never stored.

## Boundary

- **Public surface:** the `index.ts` barrel — `HostManager`, `HostManagerOptions`, `LOCAL_HOST_ID`,
  `LocalHost`, `SshRunner`, `systemSshRunner`.
- **Allowed deps:** `@thinkrail/channel` (keys) and `@thinkrail/channel/link` (pairing, links, the
  update request, entry points), `@thinkrail/contracts` (access and host-shell types),
  `@thinkrail/shared/secretFile`, Bun and Node built-ins.
- **Forbidden:** Electrobun, the server, the web app; storing an owner token; building a shell string
  from user input.

## Verification

`store.test.ts` (0600 files, reload, invalid entries), `ssh.test.ts` (config aliases through `Include`,
every argv with a fake runner, the look script run by a real shell over fixture homes, and which
commands each kind of server gets, the linger script against a stand-in `loginctl`) and `manager.test.ts` (a link pairs
with the host it names and no other, statuses from the link, the update action, the SSH flow against a
fake runner and a fake host). `e2e/host-shell.spec.ts` runs the manager against a second real host.
