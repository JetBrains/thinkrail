---
id: bun-compatibility
type: architecture-design
status: draft
title: Bun compatibility — host adaptations and upgrade removal gates
parent: architecture
references: [module-cli, module-desktop, module-shared, module-ci-release, module-pi-extensions, module-pi-session-insights, submodule-server-terminal, submodule-server-watch, submodule-server-locales, submodule-server-host, submodule-server-extensions-installed, submodule-server-environment, submodule-server-agent-packages, submodule-web-chat, submodule-web-panels, electrobun-compatibility, pi-compatibility]
tags: [bun, compatibility]
---

## Responsibility

The upgrade checklist for host code that compensates for a Bun defect, a missing Bun API, or a Bun
behavior the product depends on. Bun is the package manager, test runner, bundler, CLI compiler and the
runtime of the host in every build. Module specs own detailed rationale; this index records what an
upgrade must re-check and what would let us delete the adaptation. The installed version comes only from
the root `packageManager` field, not a second pin here.

## Last re-check

Bun 1.4.4 → 1.5.0 (through 1.4.5), every entry. Probes ran under both binaries on macOS arm64 and, for the
Linux entries, in the `oven/bun` images. Windows outcomes are source, issue and pull-request evidence only.

**Gates met, workaround removed** (see *Removed*): shared Linux watch paths (new watches only), `--outdir` for
one output file.

**Gate met, code kept by choice:** *account name*. `USER=fake` now prints the real account on both platforms;
the reasons to keep `id -un` are in [[submodule-server-terminal]], and it is no longer listed as a workaround.

**Gate met upstream, Windows check pending:** *icon frame order*. 1.5.0 fixes oven-sh/bun#32428
([#50136](https://github.com/oven-sh/bun/pull/50136)): `IDI_MYICON` receives the whole icon. The frame order
stays until a Windows build's resources confirm it.

**Retained**, with the evidence:

- *Cooperative yield on a timer*: oven-sh/bun#46558 is closed by work in 1.5.0, but session insights is a
  published package and older Bun versions still run it. The bug has no minimal reproduction to probe.
- *One Linux watcher per directory*: 1.5.0's `fs.watch` lists no way to skip a directory.
- *First evaluation of a module path*: a second import of an edited path returned the old module under both.
  New in 1.5.0: a `file:` URL with a new query evaluates the file again, but not the modules it imports.
- *`process.env` writes*: libc `getenv` still returned null.
- *`homedir()`*: unchanged after a `process.env.HOME` write.
- *Deleted source map after compile*: `--compile --sourcemap` still writes the external file.
- *Output deleted before compile*: oven-sh/bun#24079 is open.
- *Windows identity*: a cross-compile still refuses the flags ("only available when compiling on Windows").
- *Skipped patches*: a key for another version still installs with exit code 0. All five patches were
  confirmed applied after the bump.
- *npm publishing*: `bun publish --provenance` is an error since 1.4.4, per its notes; not run.
- *Terminal latch reconciler* and *marker file*: not re-run (they need a macOS sleep and a Windows host).

**Upstream change decided by the user:** Bun's executable grew by 50 MB on macOS arm64, and the CLI and desktop
with it. `--trim` was measured and not adopted ([[module-cli]], Bytecode).

## Upgrade contract

Every Bun upgrade checks each entry by running its probe under the **old and the new binary**, not from
release notes or an issue's state. The upgrade's verification summary names the adaptations removed,
retained with evidence, or changed. A new workaround adds an entry here and rationale in its owning spec;
its removal deletes both. A regression test that states the product contract stays when the adaptation
goes. The step-by-step procedure is the repo skill `.agents/skills/upgrading-core-dependencies`
(`playbooks/bun.md`); this registry stays the list of what it re-checks.

## Runtime

- **One Linux watcher per directory.** Owner [[submodule-server-watch]], `tree.ts`. Bun's recursive watch
  puts an inotify watch on every directory, ignored ones included. **Removal gate:** `fs.watch` skips
  directories the caller ignores.
- **Cooperative yield on a timer.** Owner [[module-pi-session-insights]], `sliceYielder`. A microtask queued
  from a `setImmediate` callback can wait until some timer fires
  ([oven-sh/bun#46558](https://github.com/oven-sh/bun/issues/46558), from 1.4.3). It has no minimal
  reproduction. **Removal gate:** the issue is fixed in every Bun that can run this portable package.
- **Terminal latch reconciler.** Owner [[submodule-server-host]], `terminalSend.ts`. A WebSocket `drain`
  can be lost across a system sleep. **Removal gate:** none known; needs a sleep/wake run on macOS that
  delivers the `drain`.
- **A module path keeps its first evaluation.** Owners [[submodule-server-extensions-installed]] (a fresh
  folder per install), [[submodule-server-agent-packages]] (test file names). **Removal gate:** importing the
  same path after an edit evaluates the new file and its plain-JavaScript imports.
- **`process.env` writes do not reach native code.** Owner [[module-desktop]], `linuxWebKitRenderer.ts`
  (libc `setenv`; the need itself is in [[electrobun-compatibility]]). **Removal gate:** a libc `getenv`
  through `bun:ffi` sees a `process.env` write.
- **`homedir()` is fixed at start.** Owner [[submodule-server-environment]], which reserves `HOME` and
  `USERPROFILE`. **Removal gate:** `homedir()` follows a later `process.env.HOME` write.

## Bundler and compiler

- **Deleted source map after compile.** Owner [[module-cli]], `build-binary.ts`. `--compile --sourcemap`
  embeds the map and also writes it beside the binary. **Removal gate:** no external file is written.
- **Output deleted before compile.** Owner [[module-cli]], `build-binary.ts`. Writing Windows metadata into an
  existing exe can fail ([oven-sh/bun#24079](https://github.com/oven-sh/bun/issues/24079)). **Removal
  gate:** that issue is fixed. Verify the Windows artifact smoke.
- **Icon frames largest first.** Owners [[module-shared]], [[module-cli]]. Bun's named `IDI_MYICON` group
  maps only icon #1 ([oven-sh/bun#32428](https://github.com/oven-sh/bun/issues/32428)). **Removal gate:**
  that group carries every frame. Verify the Windows artifact resource checks.
- **Windows identity only on a Windows host.** Owner [[module-cli]]. **Removal gate:** a cross-compile
  accepts the `--windows-*` flags.
- **Marker file instead of a directory rename.** Owner [[module-cli]], `compiled-entry.ts`. `renameSync` of a
  fresh non-empty directory fails with `EPERM` on Windows. **Removal gate:** that rename succeeds on
  Windows.

## Package manager

- **A patch for another version is skipped silently.** Guards live with each patch: [[pi-compatibility]],
  [[submodule-web-chat]], [[submodule-web-panels]]. **Removal gate:** `bun install` fails when a
  `patchedDependencies` key matches no installed version.
- **npm publishes the packages.** Owner [[module-pi-extensions]]. `bun publish` has no OIDC trusted publishing
  or provenance. **Removal gate:** it has both.

## Removed

- **Linux watchers never share a path.** Through 1.4, a second `fs.watch` joined an open watcher by path and
  stayed on the old inode when the folder was deleted and made again. 1.5.0 joins only on the same inode
  ([oven-sh/bun#50001](https://github.com/oven-sh/bun/pull/50001)). That covers new watches only: one already
  open stays on a replaced directory, which is inotify behavior and not a Bun defect, so the host restarts a
  workspace whose root was replaced. The Linux tests in `tree.test.ts` and `watch.test.ts` stay as the
  contract ([[submodule-server-watch]]).
- **`--outdir` plus `--entry-naming` for one file.** Through 1.4, `bun build` refused an external source map
  with `--outfile`. 1.5.0 writes both files.

## Not temporary workarounds

`realpathSync.native` on Windows, `windowsHide` on every spawn, refusing cmd.exe metacharacters in `.cmd`
arguments, and `EPERM` on a directory `fsync` follow Node. The account name from `id -un`
([[submodule-server-terminal]]), the explicit WebSocket limits (`maxPayloadLength`, the outbound buffer),
per-socket sends instead of `server.publish`, rolldown in the extension SDK (authors may not have Bun), and
compiling without minification or `--trim` are product decisions. An upgrade does not remove them silently.
