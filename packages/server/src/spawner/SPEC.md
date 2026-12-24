---
id: submodule-server-spawner
type: submodule-design
status: active
title: spawner — one host per person under its own OS user
parent: module-server
references: [remote-access]
tags: [remote, public-surface-checked]
---

## Responsibility

A team server's gateway runs each person's own ThinkRail host under that person's own OS user, so one
person's agent cannot read another's files ([[remote-access]] Decisions 1 and 5: isolation is never
inside one host process). This module owns the `HostSpawner` contract every backend implements (the OS
user one now, containers later) and the Linux OS-user backend. It provisions and supervises processes;
it never routes requests, knows people beyond their id, or reads a person's data.

## Boundary

- **Owns:** `HostSpawner` (`kind`, idempotent `ensure(spec)` → `{ socketPath }`, `stop(personId)`,
  `status(personId)` → `running | stopped | missing`), `PersonHostSpec`, the OS-user backend
  (`createOsUserSpawner`), the person → OS user derivation (`osUserForPerson`) and runtime directory
  (`runtimeDirFor`).
- **Public surface:** `HostSpawner`, `PersonHostSpec`, `PersonHostStatus`, `createOsUserSpawner`,
  `OsUserSpawnerOptions`, `CommandRunner`, `CommandResult`, `SpawnerFs`, `SpawnerFileStat`,
  `osUserForPerson`, `runtimeDirFor`.
- **Allowed deps:** `@thinkrail/shared` (`CodedError`), `@thinkrail/contracts` (the codes), `node:crypto`,
  `node:fs`. Every side effect is injected: `run(argv)` (the gateway supplies it, prefixing `sudo -n`
  when it is not root), `fs`, `now`, `sleep`. A leaf: never `host`, `subprocess` or a feature module.
- **Forbidden:** shell strings or interpolation of any kind, creating or chowning a person's data
  directory, improvising on a system without systemd.

## OS-user backend

- **Who.** A person's OS user is derived, never chosen: `osUserForPerson(id)` = `tr-` + the first 24 hex
  digits of the id's SHA-256 (96 bits, so two people never share an account, ids differing only in case
  included). `ensure` refuses (`SPAWNER_INVALID_SPEC`) a spec whose `osUser` is not that name or does not
  match `^tr-[a-z0-9_-]{1,29}$` (the `useradd` grammar `[a-z_][a-z0-9_-]{0,31}` behind a `tr-` prefix),
  whose `socketPath` does not sit directly in `/run/thinkrail/<user>/`, whose `dataDir` is not an absolute
  normalized path, or whose `env` has a malformed name, a value with a newline, or `THINKRAIL_DATA_DIR`.
  Validation runs before any command. `stop` and `status` derive the same name, so they need no state and
  survive a gateway restart.
- **Support.** Linux only, with systemd as the service manager (`/run/systemd/system` exists) and a
  launchable `systemd-run`; anything else is `SPAWNER_UNSUPPORTED` from every method. Checked once per
  spawner.
- **`ensure`, in order:** `getent passwd <user>` (exit 2 = absent), else `useradd --create-home --shell
  /bin/bash --user-group <user>`; an account that resolves to uid 0 is refused. Then
  `install -d -m 0755 /run/thinkrail` and `install -d -m 0700 -o <user> -g <user> /run/thinkrail/<user>`
  (separately, so the shared parent is never owned by a person). Then `systemctl show
  thinkrail-host-<user> --property=ActiveState`; unless `active`/`activating`/`reloading`, a stale socket
  is unlinked and the host starts as `systemd-run --uid=<user> --gid=<user> --unit=thinkrail-host-<user>
  --collect --property=Restart=on-failure [--setenv=K=V, sorted]… --setenv=THINKRAIL_DATA_DIR=<dataDir>
  -- <thinkrailBinary> serve --socket <socketPath>`. `--collect` unloads a unit that gave up, so a later
  `ensure` can reuse its name. Finally it waits up to 15 s for the socket: an lstat'ed socket (never a
  followed symlink) owned by the person's uid with no group/other bits. On expiry the unit is stopped
  and `SPAWNER_START_TIMEOUT` thrown. Calls for one person are serialized, so concurrent `ensure`s
  provision once.
- **`status`:** no account → `missing`; otherwise the unit's state. **`stop`** runs `systemctl stop`
  only for a running unit.
- A command that exits non-zero or cannot be launched is `SPAWNER_COMMAND_FAILED`; the message names the
  command, exit code and the first stderr line (the gateway logs it). `run` must report the real exit
  code and `null` for a launch failure.
- The person's host (`thinkrail serve --socket`, [[remote-access]] Decision 3) creates its socket with
  mode 0600. The data directory belongs to the gateway's per-person layout (by default under the person's
  home, which the host creates as that user); one data directory never serves two people.

## Privileges

`getent`, `systemctl show` and `systemd-run --version` need none. `useradd`, both `install`s,
`systemd-run` and `systemctl stop` need root. Root is the supported deployment, because the readiness
lstat and the gateway's later connect reach into a 0700 directory owned by the person. A gateway that
delegates only the commands needs sudo ≥ 1.9.10 (anchored regular-expression arguments) and exactly:

```sudoers
Cmnd_Alias TR_PROVISION = \
  /usr/sbin/useradd ^--create-home --shell /bin/bash --user-group tr-[0-9a-f]{24}$, \
  /usr/bin/install -d -m 0755 /run/thinkrail, \
  /usr/bin/install ^-d -m 0700 -o tr-[0-9a-f]{24} -g tr-[0-9a-f]{24} /run/thinkrail/tr-[0-9a-f]{24}$, \
  /usr/bin/systemctl ^stop thinkrail-host-tr-[0-9a-f]{24}$, \
  /usr/bin/systemd-run ^--uid=tr-[0-9a-f]{24} --gid=tr-[0-9a-f]{24} --unit=thinkrail-host-tr-[0-9a-f]{24} --collect --property=Restart=on-failure( --setenv=[A-Za-z_][A-Za-z0-9_]*=[^ ]*)* -- /opt/thinkrail/bin/thinkrail serve --socket /run/thinkrail/tr-[0-9a-f]{24}/[^/ ]+$
thinkrail-gateway ALL=(root) NOPASSWD: TR_PROVISION
```

(adjust the binary path). The rule confines every command to `tr-` accounts and the ThinkRail binary;
it cannot tie `--uid`, `--gid` and the unit to the same account, and `--setenv` values must not contain
spaces under it. How a non-root gateway reaches a person's socket is the gateway's open question
(a setgid, group-traversable runtime directory with a group-writable socket is the candidate).
