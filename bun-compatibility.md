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

Baseline at Bun 1.4.4, when this registry was created. Entries were collected from the module specs; the
probes named below were run on macOS arm64 and in the `oven/bun` Linux image. Windows entries are
source and CI evidence only.

## Upgrade contract

Every Bun upgrade checks each entry by running its probe under the **old and the new binary**, not from
release notes or an issue's state. The upgrade's verification summary names the adaptations removed,
retained with evidence, or changed. A new workaround adds an entry here and rationale in its owning spec;
its removal deletes both. A regression test that states the product contract stays when the adaptation
goes. The step-by-step procedure is the repo skill `.agents/skills/upgrading-core-dependencies`
(`playbooks/bun.md`); this registry stays the list of what it re-checks.

## Runtime

- **Account name from `id -un`.** Owner [[submodule-server-terminal]], `ptyEnv.ts`. `os.userInfo().username`
  reads `$USER`, so it repeats a wrong inherited value. **Removal gate:** `userInfo()` resolves the uid.
  Probe: `USER=fake bun -p 'os.userInfo().username'` prints the real account on macOS and Linux. Verify
  `ptyEnv.test.ts`.
- **Linux watchers never share a path.** Owner [[submodule-server-watch]], `tree.ts`. A second `fs.watch`
  joins an open watcher by path, so a folder deleted and made again while an old watcher holds it gets a
  dead watch. **Removal gate:** a watch opened on a recreated path reports events while the old watcher is
  still open. Verify `tree.test.ts` on Linux. The locales poll ([[submodule-server-locales]]) cites the same
  defect, but a watcher there would still need reattach logic.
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

- **`--outdir` plus `--entry-naming` for one file.** Owner [[module-desktop]], `preBuild.ts`. `bun build`
  refuses an external source map with `--outfile`. **Removal gate:** `--outfile` with
  `--sourcemap=external` writes both files.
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

## Not temporary workarounds

`realpathSync.native` on Windows, `windowsHide` on every spawn, refusing cmd.exe metacharacters in `.cmd`
arguments, and `EPERM` on a directory `fsync` follow Node. The explicit WebSocket limits
(`maxPayloadLength`, the outbound buffer), per-socket sends instead of `server.publish`, rolldown in the
extension SDK (authors may not have Bun), and compiling without minification are product decisions. An
upgrade does not remove them silently.
