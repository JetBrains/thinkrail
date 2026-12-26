---
id: submodule-server-spawner
type: submodule-design
status: active
title: spawner — one host per person under its own OS user or in its own container
parent: module-server
references: [remote-access]
tags: [remote, public-surface-checked]
---

## Responsibility

A team server's gateway runs each person's own ThinkRail host under that person's own OS user, so one
person's agent cannot read another's files ([[remote-access]] Decisions 1 and 5: isolation is never
inside one host process). This module owns the `HostSpawner` contract every backend implements, the
Linux OS-user backend, the Docker/Podman container backend, and the factory the gateway's "Spawner:
OS users / containers" setting goes through. It provisions and supervises processes; it never routes
requests, knows people beyond their id, or reads a person's data.

## Boundary

- **Owns:** `HostSpawner` (`kind`, idempotent `ensure(spec)` → `{ socketPath }`, the gateway's own name for
  the socket and not the spec's (§ The held socket), `stop(personId)`, the optional
  `retire(personId)` (§ Removing a person),
  `status(personId)` → `running | stopped | missing`, and the optional `hostAddress()` → the address on
  this machine its hosts reach it at when they do not share its loopback), `PersonHostSpec` (`personId`, `osUser`,
  `socketPath`, `dataDir`, `gatewaySecretFile`, `env`), the OS-user backend (`createOsUserSpawner`), the
  container backend (`createContainerSpawner`) and its host image (`packages/server/spawner/Dockerfile`),
  the factory (`createSpawner`), the person → OS user derivation (`osUserForPerson`, also the container
  backend's per-person name) and runtime directory
  (`runtimeDirFor`).
- **Public surface:** `HostSpawner`, `PersonHostSpec`, `PersonHostStatus`, `createOsUserSpawner`,
  `OsUserSpawnerOptions`, `CommandRunner`, `CommandResult`, `SpawnerFs`, `SpawnerFileStat`,
  `nodeSpawnerFs`, `osUserForPerson`, `personQueue`, `runtimeDirFor`, `createContainerSpawner`,
  `ContainerSpawnerOptions`, `ContainerEngine`, `CONTAINER_HOME`, `createSpawner`, `SPAWNER_KINDS`, `SpawnerKind`, `isSpawnerKind`.
- **Allowed deps:** `@thinkrail/shared` (`CodedError`), `@thinkrail/contracts` (the codes), `node:crypto`,
  `node:fs`, `node:net` (`isIP`), `node:path`. Every side effect is injected: `run(argv)` (the gateway supplies it, running as
  root; § Privileges), `fs`, `now`, `sleep`. A leaf: never `host`, `subprocess` or a feature module. Its
  one user is [[submodule-server-gateway]].
- **Forbidden:** shell strings or interpolation of any kind, touching a person's home or data
  directory as root, improvising on a system without systemd (OS users) or a reachable engine (containers).

## OS-user backend

- **Who.** A person's OS user is derived, never chosen: `osUserForPerson(id)` = `tr-` + the first 24 hex
  digits of the id's SHA-256 (96 bits, so two people never share an account, ids differing only in case
  included). `ensure` refuses (`SPAWNER_INVALID_SPEC`) a spec whose `osUser` is not that name or does not
  match `^tr-[a-z0-9_-]{1,29}$` (the `useradd` grammar `[a-z_][a-z0-9_-]{0,31}` behind a `tr-` prefix),
  whose `socketPath` does not sit directly in `/run/thinkrail/<user>/`, whose `dataDir` or
  `gatewaySecretFile` is not an absolute normalized path, or whose `env` has a malformed name, a value with
  a newline, or `THINKRAIL_DATA_DIR`.
  Validation runs before any command. `stop` and `status` derive the same name, so they need no state and
  survive a gateway restart.
- **Support.** Linux only, with systemd as the service manager (`/run/systemd/system` exists) and a
  launchable `systemd-run`; anything else is `SPAWNER_UNSUPPORTED` from every method. A success is
  remembered; a failure is not saved: the next call checks again, at most once a second.
- **`ensure`, in order:** `getent passwd <user>` (exit 2 = absent), else `useradd --create-home --shell
  /usr/sbin/nologin --user-group <user>` (nobody logs in to the account; the host gets `SHELL=/bin/bash`, which
  its terminals use); an account that resolves to uid 0 is refused. Then their home and data directory are
  closed (§ Closed folders), then
  `install -d -m 0755 /run/thinkrail` and `install -d -m 0700 -o <user> -g <user> /run/thinkrail/<user>`
  (separately, so the shared parent is never owned by a person), then the person's own copy of their gateway
  link, refreshed on every `ensure`, which their host reads at start (§ The gateway link). Then `systemctl show
  thinkrail-host-<user> --property=ActiveState`; unless `active`/`activating`/`reloading`, a stale socket
  is unlinked and the host starts as `systemd-run --uid=<user> --gid=<user> --unit=thinkrail-host-<user>
  --collect --property=Restart=on-failure --setenv=SHELL=/bin/bash [--setenv=K=V, sorted]… --setenv=THINKRAIL_DATA_DIR=<dataDir>
  -- <thinkrailBinary> serve --port 0 --socket <socketPath> --gateway-secret-file
  /run/thinkrail/<user>.gateway/gateway-secret` (`--port 0`: every person's host also binds a free loopback port,
  never a shared fixed one). `--collect` unloads a unit that gave up, so a later
  `ensure` can reuse its name. Finally it waits up to 15 s to hold the person's socket at
  `/run/thinkrail/<user>.sock` (§ The held socket). On expiry the unit is stopped and
  `SPAWNER_START_TIMEOUT` thrown. Calls for one person are serialized, so concurrent `ensure`s
  provision once.
- **`status`:** no account → `missing`; otherwise the unit's state. **`stop`** runs `systemctl stop`
  unless the unit has ended (`inactive`, `failed`), so it also waits for one still shutting down: a `stop`
  that succeeds means nothing of the unit runs.
- A command that exits non-zero or cannot be launched is `SPAWNER_COMMAND_FAILED`; the message names the
  command, exit code and the first stderr line (the gateway logs it). `run` must report the real exit
  code and `null` for a launch failure.
- The person's host (`thinkrail serve --socket`, [[remote-access]] Decision 3) creates its socket with
  mode 0600. The data directory belongs to the gateway's per-person layout (by default under the person's
  home, created as that user); one data directory never serves two people.

## Closed folders

**Decision: every start closes the person's home and data directory to other accounts (0700).** `useradd`
takes the home's mode from `/etc/login.defs`, which leaves it readable by everybody on Debian 11 and 12 and
Ubuntu 20.04, and an account made before this rule may still be open. `setpriv --reuid=<user> --regid=<user>
--clear-groups install -d -m 0700 -- <home> <dataDir>` runs as the person, so a link in their home leads root
nowhere; it also creates the data directory, which holds their chats and worktrees. It runs on every
`ensure`, a running host included. When it fails, nothing starts and the error is `SPAWNER_HOME_OPEN`, which
the admin page names. An account whose host nobody starts keeps the mode it has. *Rejected:* a umask for the
host, which would also take read permission away inside files people build or deploy from there.

The container backend keeps the same promise without a step of its own: a person's home is their own named
volume, which no other container mounts and which the engine keeps below a directory other accounts cannot
enter, and `socketRoot` is 0700.

## Removing a person

**Decision: a removed person can run nothing on the server any more; their files stay.** Their agent could
have added an SSH key, a crontab or a lingering user service, so stopping the host is not enough. `retire`
runs every step below even when one fails, then throws the first failure, which the gateway shows the admin:

1. `usermod --expiredate 1 <user>` first: sshd, cron and user services then refuse the account, whatever
   is still in place.
2. Stop the host's unit; `loginctl disable-linger` and `terminate-user` (either may fail: not every account
   lingers or has a session).
3. `pkill --signal KILL --uid <user>` until none matches, at most 5 s.
4. `crontab -u <user> -r` when there is one.
5. `rm -f` of `~/.ssh/authorized_keys` and `authorized_keys2`, run as the person (`setpriv`), so a link in
   their home leads root nowhere.

An account that resolves to uid 0 is refused before any step, and a person without one is done. The container
backend has no `retire`: `stop` removes the container, and nothing of the person runs outside it. The gateway
remembers who was given an account, so a removal also closes that of a person who has since moved to
containers ([[submodule-server-gateway]] § State).

## The gateway link

**Decision: root never writes through a path the person controls.** Both backends install the person's link
in a directory of its own beside theirs, `install -d -m 0755 <user>.gateway` (root-owned) then
`install -m 0600 -o <owner> -g <owner> <gatewaySecretFile> <user>.gateway/gateway-secret`. The person owns
the file, so their host can read it, but every name on the way to it is an entry of a root-owned directory:
they cannot put a link there, which `install` would follow into a directory only root may write. A container
gets that directory as its own read-only mount, `/run/thinkrail-gateway`. *Rejected:* `install -T` into the
person's directory, which replaces a link instead of following it but still writes where they rule.

## The held socket

**Decision: root connects only to its own hard link of the person's socket, never inside a directory they
can write.** Both backends do this, below `/run/thinkrail` or `socketRoot`. The host binds
`<user>/host.sock` in the person's directory; once it is up, `ensure` (`holdSocket`) links that file at
`<user>.sock.new` beside the directory, checks the *link* there (a socket, owned by the person's uid or
`hostUid`, no group/other bits) and renames it to `<user>.sock`, the path it answers. The gateway uses that
path for everything: HTTP, WebSockets and the models push.

- **Why it is sound.** A unix connect finds its listener by inode, so the link reaches exactly the socket
  that was checked. Both names are entries of a root-owned directory (`/run/thinkrail`, 0755;
  `socketRoot`, 0700), so the person can neither replace, rename nor remove them, nor move their own
  directory away. A container mounts only the person's directory, never the one with the held names, and a
  link it leaves there would otherwise be resolved on the gateway's machine. `link(2)` does not
  follow a symlink: one left in the socket's place is linked as itself and refused, and a hard link to
  somebody else's socket is refused by its owner. Checking a name only root can write leaves no race, and
  `<user>.sock` is never an unchecked file, so a request that starts during an `ensure` meets the old socket
  or the new one.
- **What a person still controls** is which of their own sockets is held, and so who answers as them: that
  is their host anyway.
- **Restarts.** The link pins one inode, so a host that binds again (`Restart=on-failure`, `--restart on-failure`) leaves a dead link
  that refuses connections until the next `ensure` holds the new socket. The gateway therefore forgets a
  host when a connection to it fails or it ends a relayed WebSocket ([[submodule-server-gateway]] § Origins).
  A dead link never comes back to life: a bind always makes a new inode.
- **Constraint.** The person's directory and its parent are one mount, since a hard link cannot cross mounts.
- **Rejected:** `lstat` before each connect (a swap in between wins); a listening socket made by systemd and
  passed in (`Bun.serve` cannot serve an inherited descriptor, and Docker cannot pass one into a container);
  connecting through a helper with the person's uid (one more process per person, and a container's uid can
  be a real account on the machine, whose sockets it would then reach).

## Choosing a backend

The gateway's "Spawner: OS users / containers" setting (`<gatewayDir>/spawner.json`,
[[submodule-server-gateway]] § State) stores one of `SPAWNER_KINDS` (`os-user`, `container`: contracts'
`GATEWAY_SPAWNER_KINDS`, which the admin page shows; `isSpawnerKind` guards a stored value) and the gateway builds the backend through
`createSpawner(kind, options)` with that backend's options; options that do not fit the kind are
`SPAWNER_INVALID_SPEC`. The gateway builds the same `PersonHostSpec` shape for both, except where each
backend's paths live: the OS-user socket under `runtimeDirFor(user)` and a data directory in the person's
home, the container socket under `<socketRoot>/<user>/` and a data directory under `CONTAINER_HOME`.

## Container backend

`createContainerSpawner({ engine: "docker" | "podman", image, run, socketRoot, cpus?, memoryMiB?,
pidsLimit?, network?, hostUid?, userNamespace? })` runs each person's host in a container of its own.

- **Names and validation.** A person's key is `osUserForPerson(id)`; the container is
  `thinkrail-host-<user>`, its volume `thinkrail-home-<user>`, both labelled `ai.thinkrail.host=<user>`.
  Options are validated at construction (`SPAWNER_INVALID_SPEC`): the engine; an image reference (registry,
  port, path, tag, digest — no spaces, flags or shell syntax); `socketRoot` absolute, normalized, not `/`
  and only `[A-Za-z0-9._/-]` (it lands inside a `--volume src:dst`, so `:` and `,` are refused); positive
  limits; a plain network name other than `host`; a non-root `hostUid`. A spec is refused before any
  command when its `osUser` is not the derived one, its socket is not directly in `<socketRoot>/<user>/`
  with a plain name, its `dataDir` is not `CONTAINER_HOME` or under it, its `gatewaySecretFile` is not an
  absolute normalized path, or its `env` breaks the OS-user rules. Every command is an argv; `--env NAME=value` and `--volume` values are single entries.
- **Support.** Linux and a reachable engine (`<engine> version` exits 0); else
  `SPAWNER_UNSUPPORTED`. A success is remembered; a failure is not saved: the next call checks again, at most
  once a second, so an engine that starts late is used. A unix socket created inside Docker Desktop's VM is not reachable from the
  macOS host, so macOS is not supported.
- **`ensure`, in order:** `install -d -m 0700 <socketRoot>` (root-only: no other host account reaches any
  person's socket), `install -d -m 0700 -o <hostUid> -g <hostUid> <socketRoot>/<user>`, the person's
  gateway link in `<socketRoot>/<user>.gateway/` (§ The gateway link); `volume inspect`,
  else `volume create`; `container inspect --format {{.State.Status}}` (`running`/`restarting` is running,
  `paused` paused, `stopping`/`removing` closing, the engines' other states stopped, an unknown one `SPAWNER_COMMAND_FAILED`, a "no such
  container / volume / object" answer missing, any other failure, such as an engine that went away,
  `SPAWNER_COMMAND_FAILED`). A running container is left alone and a paused one resumed (`unpause`), which keeps what
  runs in it; a closing one is stopped as by `stop`, a stopped one `rm --force`d, and both run again, so a restart
  picks up the current image; then a stale socket is unlinked and the host started:

  ```
  <engine> run --detach --name thinkrail-host-<user> --label ai.thinkrail.host=<user>
    --user 1000:1000 --read-only --tmpfs /tmp:rw,nosuid,nodev,size=1g --tmpfs /var/tmp:rw,nosuid,nodev,size=256m
    --cap-drop ALL --security-opt no-new-privileges --cpus=<n> --memory=<m>m --memory-swap=<m>m
    --pids-limit=<n> --restart on-failure [--network <name>] [--userns=auto]
    --volume thinkrail-home-<user>:/home/thinkrail[:idmap] --volume <socketRoot>/<user>:/run/thinkrail[:idmap]
    --volume <socketRoot>/<user>.gateway:/run/thinkrail-gateway:ro[,idmap] [--env K=V, sorted]… --env THINKRAIL_DATA_DIR=<dataDir> <image> serve --port 0
    --socket /run/thinkrail/<name> --gateway-secret-file /run/thinkrail-gateway/gateway-secret
  ```

  It waits up to 15 s to hold the socket, owned by `hostUid`, at `<socketRoot>/<user>.sock` (§ The held
  socket); on expiry the container is removed and `SPAWNER_START_TIMEOUT` thrown. Calls for one person are serialized.
- **Isolation.** No published port and never the host network: the socket is the only way in. Outbound
  traffic (providers, git remotes, package registries) goes through the engine's NAT network, or the
  `network` the admin names — a dedicated bridge with inter-container traffic off is the recommended one.
  The root filesystem is read-only; the person's home (and the data directory, workspaces, caches and the
  binary's staged assets in it) is the named volume, `/tmp` and `/var/tmp` are tmpfs, which Docker mounts `noexec`
  (the host loads its terminal library from the home, [[module-cli]] § Single-file binary). Swap counts against
  the memory limit.
- **User namespaces.** Podman gives each container a namespace of its own (`--userns=auto`) and mounts
  its volumes `:idmap`, so files keep the image user's on-disk ids (1000) across re-created containers,
  whichever range the namespace got. That needs a kernel and filesystem with idmapped mounts and a Podman
  that supports `idmap` on volumes; `userNamespace: false` turns both off. Docker's user namespace is a
  daemon setting (`userns-remap`), never per container; with it on, `hostUid` is the remapped id of uid
  1000 (the subordinate range's start + 1000).
- **`status`:** `running` while anything in the container is alive (paused and closing included), `stopped`
  once it ended or when only the volume exists, else `missing`. **`stop`**
  gives a host that has not ended 30 s to shut down (`<engine> stop -t 30`, after `unpause` for a paused one: SIGTERM, so it saves its sign-ins and
  recordings as under systemd), then removes the container whatever came of that (`rm --force`), and keeps the
  volume.
- **`hostAddress`:** the host side of the network the containers join — the engine's own (`bridge` for
  Docker, `podman` for Podman) or the admin's `network` — from `<engine> network inspect --format …
  <network>` (`{{range .IPAM.Config}}{{.Gateway}} {{end}}` / `{{range .Subnets}}{{.Gateway}} {{end}}`):
  its first IPv4 gateway, else an IPv6 one, never an unspecified or link-local address
  (`parseNetworkGateway`; none is `SPAWNER_COMMAND_FAILED`). Asked once per spawner and kept; a failure
  is asked again. The gateway binds its model proxy there ([[submodule-server-gateway]] § Model proxy).
- **The image** is `packages/server/spawner/Dockerfile`, built with `--build-arg THINKRAIL_VERSION=<the
  gateway's version>` (an exact `X.Y.Z` or `X.Y.Z-nightly.N`; `latest` is refused) and tagged with it, so
  a person's host always matches the gateway's release ([[remote-access]] Decision 9). On
  `node:22-bookworm-slim` it adds bash, git, python 3 (pip, venv), the build toolchain, ripgrep, jq and
  ssh, renames the base image's uid-1000 user to `thinkrail`, installs the binary with the published
  installer at that version's tag (checksum verified) into `/opt/thinkrail`, and runs as 1000:1000 with
  the binary as its entrypoint. Its steps are plain `sh`, since Podman's default image format ignores `SHELL`. A release pipeline pins the base by digest.

## Privileges

For the OS-user backend, `getent`, `systemctl show` and `systemd-run --version` need none. `useradd`, `retire`'s commands, the
four `install`s, closing the person's folders, `systemd-run`, `systemctl stop` and holding the socket need root. Root is the supported deployment, and
`thinkrail gateway` requires it ([[submodule-server-gateway]] § Runtime), because `ensure` links the socket
out of a 0700 directory owned by the person into a root-owned one, and the gateway then connects to a 0600
socket of theirs. A gateway that delegated only the commands would need sudo ≥ 1.9.10 (anchored
regular-expression arguments) and exactly:

```sudoers
Cmnd_Alias TR_PROVISION = \
  /usr/sbin/useradd ^--create-home --shell /usr/sbin/nologin --user-group tr-[0-9a-f]{24}$, \
  /usr/bin/install -d -m 0755 /run/thinkrail, \
  /usr/bin/install ^-d -m 0700 -o tr-[0-9a-f]{24} -g tr-[0-9a-f]{24} /run/thinkrail/tr-[0-9a-f]{24}$, \
  /usr/bin/install ^-d -m 0755 /run/thinkrail/tr-[0-9a-f]{24}\.gateway$, \
  /usr/bin/install ^-m 0600 -o tr-[0-9a-f]{24} -g tr-[0-9a-f]{24} /var/lib/thinkrail-gateway/gateway/links/tr-[0-9a-f]{24}\.json /run/thinkrail/tr-[0-9a-f]{24}\.gateway/gateway-secret$, \
  /usr/bin/systemctl ^stop thinkrail-host-tr-[0-9a-f]{24}$, \
  /usr/sbin/usermod ^--expiredate 1 tr-[0-9a-f]{24}$, \
  /usr/bin/loginctl ^(disable-linger|terminate-user) tr-[0-9a-f]{24}$, \
  /usr/bin/pkill ^--signal KILL --uid tr-[0-9a-f]{24}$, \
  /usr/bin/crontab ^-u tr-[0-9a-f]{24} -[lr]$, \
  /usr/bin/setpriv ^--reuid=tr-[0-9a-f]{24} --regid=tr-[0-9a-f]{24} --clear-groups install -d -m 0700 -- /home/tr-[0-9a-f]{24} /home/tr-[0-9a-f]{24}/\.thinkrail$, \
  /usr/bin/setpriv ^--reuid=tr-[0-9a-f]{24} --regid=tr-[0-9a-f]{24} --clear-groups rm -f -- /home/tr-[0-9a-f]{24}/\.ssh/authorized_keys /home/tr-[0-9a-f]{24}/\.ssh/authorized_keys2$, \
  /usr/bin/systemd-run ^--uid=tr-[0-9a-f]{24} --gid=tr-[0-9a-f]{24} --unit=thinkrail-host-tr-[0-9a-f]{24} --collect --property=Restart=on-failure( --setenv=[A-Za-z_][A-Za-z0-9_]*=[^ ]*)* -- /opt/thinkrail/bin/thinkrail serve --port 0 --socket /run/thinkrail/tr-[0-9a-f]{24}/[^/ ]+ --gateway-secret-file /run/thinkrail/tr-[0-9a-f]{24}\.gateway/gateway-secret$
thinkrail-gateway ALL=(root) NOPASSWD: TR_PROVISION
```

(adjust the binary path and the gateway's data directory, here `THINKRAIL_DATA_DIR=/var/lib/thinkrail-gateway`).
The rule confines every command to `tr-` accounts and the ThinkRail binary; it cannot tie `--uid`, `--gid`
and the unit to the same account, and `--setenv` values must not contain spaces under it. It covers
provisioning only: a non-root gateway still cannot open a person's socket, and the runner the gateway
supplies today calls every command directly, without `sudo`. A setgid, group-traversable runtime directory
with a group-writable socket, held in a directory of the gateway's own, is the candidate that would let it
([[submodule-server-gateway]] § Runtime).

The container backend needs the engine (Docker's socket is root-equivalent; rootful Podman is root) and
root for its `install`s, for holding the socket and for connecting to it in a root-only directory, so a
root gateway is its supported deployment too. Rootless Podman is not: its sockets would belong to a
subordinate uid the gateway's account cannot connect as.
