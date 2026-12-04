---
id: submodule-server-editors
type: submodule-design
status: active
title: editors — host editor/IDE integration
parent: module-server
tags: [public-surface-checked]
---

## Responsibility

Detect which editors/IDEs the host actually has installed, launch one detached at a worktree, and reveal a
worktree in the host's file manager — the workspace row's "Open in" menu.

## Boundary

- **Owns:** `listAvailableEditors()` — probes a fixed candidate list via `Bun.which` (VS Code `code`, Emacs
  `emacs`, Vim `vim`, and a JetBrains priority list of per-product launcher shims — `idea`, `webstorm`,
  `pycharm`, `goland`, `rider`, `clion`, `phpstorm`, `rubymine` — Toolbox creates one of these on PATH per
  installed product; there is no single "jetbrains" binary, so the first one found becomes the menu's one
  `"jetbrains"` entry, labeled for whichever product it is). Never a fixed client-side list: an editor that
  isn't on PATH is simply absent from the result, so the menu can't offer a dead entry. Concurrent callers
  share one in-flight discovery; nothing is cached past it, so a later call sees installs and uninstalls.
  `openEditor(id, worktreePath)` resolves the id back to its binary (re-checking PATH — cheap insurance against an
  uninstall between `list` and click) and spawns it detached (`@thinkrail/shared/spawn`'s `spawnDetached`,
  matching `apps/cli`'s `openBrowser`); throws when the id is unknown or no longer installed. `revealInFileManager
  (worktreePath)` opens the OS's own file manager there: `open` (macOS), `explorer` (Windows), `xdg-open`
  (Linux desktop default) — fire-and-forget, so `explorer`'s well-known nonzero-on-success exit is never
  inspected. Because that exit can't signal failure, it throws up front when the folder is missing (so the
  client's failure toast fires instead of Explorer falling back to Documents), hands `explorer` a
  backslash-normalized path (it also opens Documents for a forward-slash path) quoted and passed verbatim
  (`windowsVerbatimArguments`; libuv quotes only arguments with a space, so `explorer` split a bare path at
  a comma and opened Documents), and launches with `windowsHide: false` — `explorer` applies the hide flag
  to the folder window it opens.
  `revealItemInFileManager(path)` opens the containing folder with the entry (file or folder) **selected**:
  `open -R` (macOS); `explorer /select,"<path>"` (Windows — the backslash-normalized path is explicitly
  quoted and passed verbatim so Explorer treats commas as part of the path; a Windows name cannot hold
  `"`); on Linux one detached `sh -c` asks the session's
  `org.freedesktop.FileManager1.ShowItems` (Nautilus, Dolphin, Nemo, …) through `dbus-send --print-reply`
  and `exec`s `xdg-open <parent>` when no file manager answers — still fire-and-forget, with commas in the
  file URI percent-encoded because `dbus-send` splits `array:string:` on them. Same up-front throw for a
  missing entry, checked with `lstat` so a dangling link the Files tree lists is still revealed, and the same
  visible-window launch.
  `openWithDefaultApp(path)` hands a file to the OS's default application for its type, in place:
  `open` (macOS), `explorer "<file>"` (Windows, which launches the file's association; quoted and verbatim like
  the folder launch), `xdg-open` (Linux). It is the file sibling of the two reveal functions: same up-front
  throw for a missing file, same visible-window launch. What actually opens depends on the user's
  associations, so it never promises a particular application.
- **Vim is `kind: "terminal"`, not launched here.** It has no GUI window of its own — spawning it detached
  with no attached TTY would just print "Warning: Output is not to a terminal" and exit. The **client**
  handles that case itself: open/focus the clicked workspace's embedded terminal and run `vim .` there
  (see `apps/web/src/panels/SPEC.md`), never calling into this module for it.
- **`Bun.which(bin)` alone reads the PATH snapshotted at process start, not the live `process.env.PATH`**
  (the same trap `shared`'s jbcentral notes) — `resolveShellEnv()` re-resolves PATH at host boot, so every
  lookup here passes an explicit `PATH` derived from `process.env.PATH` (`pathWhich`), or the fixed-up PATH
  would never be seen and an installed-but-not-on-the-snapshotted-PATH editor would wrongly read as absent.
- **PATH is never walked synchronously on the event loop.** `Bun.which` is synchronous, and under WSL a
  Windows-inherited PATH puts dozens of DrvFS (`/mnt/c/...`) directories on it, each miss costing a slow
  cross-filesystem `stat`: one `editor.list` blocked the host for ~1 s, and a burst for tens of seconds
  (#1142). `pathWhich` first lists each PATH directory with async `readdir` (bounded concurrency), then
  hands `Bun.which` only the directories whose listing has an entry named `bin` or `bin.<ext>`
  (case-insensitive). Directories it can't list for any reason other than `ENOENT`/`ENOTDIR` stay in. That
  filter only drops directories `Bun.which` could never match in, so its answer, including the returned
  path text, is unchanged; a missing editor costs no main-thread syscalls at all. DrvFS entries are not
  skipped: an editor installed only on the Windows side is still found.
- **`WhichFn`/`SpawnFn` are injectable seams**, not mocks of `Bun.which`/`Bun.spawn`:
  `listAvailableEditors`/`openEditor` take an optional `which`, and `openEditor`/`revealInFileManager` an
  optional `spawn` (defaulting to `pathWhich` over the live PATH and `@thinkrail/shared/spawn`'s
  `spawnDetached` respectively) — so unit tests can fake which
  binaries "exist" and assert what would launch, without depending on what's installed on the machine
  running the tests or actually spawning a process. `revealInFileManager` also takes an optional
  `platform` (default `process.platform`), the same testable-parameter pattern `dialog`'s `pickersFor`
  uses, so its darwin/win32/linux branches are each asserted directly rather than only on whichever OS
  runs the test; `revealItemInFileManager` and `openWithDefaultApp` take the same `spawn` and `platform`
  seams.
- **Public surface (barrel):** `listAvailableEditors`, `openEditor`, `openWithDefaultApp`, `revealInFileManager`,
  `revealItemInFileManager`, `WhichFn`, `SpawnFn`.
- **Allowed deps:** `Bun.which`, `node:fs/promises` (`readdir`), `@thinkrail/shared/spawn` (`spawnDetached`),
  `node:fs` (`existsSync`, `lstatSync`), `node:path` (`win32.normalize`, `dirname`), `node:url` (`pathToFileURL`),
  `process.env`/`process.platform`,
  `contracts` (the `EditorInfo` wire type).
- **Forbidden:** `host`; sibling features (`workspaces` resolves `worktreePath` before calling in — this
  module never looks up a workspace itself).
