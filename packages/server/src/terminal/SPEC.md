---
id: submodule-server-terminal
type: submodule-design
parent: module-server
status: active
title: terminal — workspace PTYs
depends-on: [module-contracts]
---

## Responsibility

Workspace-scoped `bun-pty` terminals rooted in the worktree cwd, and the per-workspace catalog of terminal
identities. A tab's shell outlives every client that looks at it; each frontend independently references its
`tabKey` from local workspace-view placement, which this module never receives.

## Boundary

- **Owns:** the persisted per-workspace terminal catalog (stable existence/metadata order, not visual
  workbench placement) and the PTY behind each tab, keyed by
  `(workspaceId, tabKey)`; batched output on `terminal.data` plus `terminal.exit` / `terminal.detached`
  (addressed) and `terminal.tabs` (broadcast), via injected publishers; the bounded per-terminal output
  recorder replayed on attach; the working-directory lookup behind terminal links (`processCwd.ts`).
- **Public surface (barrel):** `reserveTerminal`, `attachTerminal`, `listTerminals`, `writeTerminal`,
  `resizeTerminal`, `closeTerminalTab`, `resumeClientTerminals`, `detachClientTerminals`, `closeWorkspaceTerminals`,
  `persistTerminalSessions`, `reviveTerminalSessions`, `closeAllTerminals`, `clearTerminalClient`,
  `resetTerminalState` (test seam), `setTerminalPublisher`,
  `setTerminalTabsPublisher`, `terminalWorkspaceId(id)` (a live terminal's workspace, for host
  authorization); an accepted `writeTerminal` returns its owning workspace id (a displaced
  caller returns `null`), so the host can attribute accepted input to a workspace, and its optional
  `admit(workspaceId)` runs before the PTY sees a byte, so the host can refuse the write by throwing (the
  settled-removal fence); focus-report-only and
  empty chunks still reach the PTY, while the host excludes them from workspace activity;
  **`terminalCwds(id, caller)`** — the PTY's workspace plus a lazy `cwds()` promise of the absolute directories
  a path it printed is most likely relative to (foreground program first, then the shell), or `null` for an
  unknown id *and* for a caller the PTY is not attached to — the same attached-client gate `writeTerminal`
  and `resizeTerminal` use, so another client learns nothing about the terminal's directories; the
  `TerminalDeliveryResult` type shared with the host publisher adapter.
- **Allowed deps:** `persistence`, `contracts` (`WS_CHANNELS`, `TerminalWindowsShell`), `bun-pty`,
  `Bun.which`, `Bun.spawnSync` (`id -un`), `Bun.spawn` (`ps`, `lsof` — argv only, never a shell command line),
  Node `fs` and `fs/promises` (`/proc`), `process.env`.
- **Forbidden:** `host`; sibling features. No WebSocket type crosses this boundary — clients are opaque keys.

## Decisions

- **Shell selection is terminal-local**, and Windows' choice is additionally user-configurable
  (`AppConfig.terminalWindowsShell`, `apps/web/src/panels/TerminalSettings.tsx`'s Windows-only picker;
  [[task-windows-default-terminal-shell]]). Precedence, highest first: an explicit `SHELL` env var always
  wins (unchanged — the host does not invent a global `SHELL` on Windows, since it's a Unix login-shell
  convention and mutating it would affect the in-process agent and every unrelated child process merely to
  configure this module's PTY executable); then, on Windows only, `terminalWindowsShell`:
  - `"auto"` (default): `pwsh.exe` (PowerShell 7+) if `Bun.which` resolves it on PATH, else
    `powershell.exe`. No further fallback to `cmd.exe` — `powershell.exe` ships on every supported
    Windows release, so it is already the guaranteed floor. `defaultWhich` passes an explicit
    `{ PATH: process.env.PATH }` rather than calling `Bun.which` bare, the same trap `editors`'
    `pathWhich` guards against: `Bun.which` alone reads the PATH snapshotted at process start, not
    `resolveShellEnv()`'s later-repaired live `process.env.PATH`.
  - `"pwsh"` / `"powershell"` / `"cmd"`: literal pins to `pwsh.exe` / `powershell.exe` / `cmd.exe` — no
    existence check, no silent substitution. A pin that turns out to be missing fails to spawn the same
    way a stale custom `SHELL` already does, and the only mode with graceful substitution is `auto`.
    The synchronous PTY spawn is the authoritative availability check: its opaque native failure is wrapped
    in stable guidance derived from the selected shell source. The client receives no native error text,
    executable path, or raw `SHELL` value.
  - Non-Windows platforms are unaffected: `/bin/bash` regardless of `terminalWindowsShell`.
  `cmd.exe` was the unconditional prior default; `"auto"`'s baseline is `powershell.exe`, a plain
  fallback swap (ships on every supported Windows release, so no new dependency), because it is more
  functional than `cmd.exe` (line editing, tab completion, VS Code's own default) with no downside for the
  default install. **The Windows default deliberately never consults `ComSpec`/`COMSPEC`**: that variable
  is virtually always the OS's own `cmd.exe` path — it names the interpreter for `cmd /c`/batch-file
  invocations, not a documented "pick my interactive shell" knob — so honoring it ahead of `powershell.exe`
  would leave the default unchanged for nearly every install; a user who deliberately swapped their command
  interpreter already has the `SHELL` override, and a second, weaker override would just be dead code. VS
  Code's own default Windows terminal profile detection makes the same call.
- **Known, accepted limitation: PowerShell weakens busy-close detection.** `closeTerminalTab`'s busy check
  (`shellBusy.ts`) counts the shell's OS child processes. Many PowerShell cmdlets do their work in-process
  rather than shelling out — `sleep` is a built-in alias for `Start-Sleep`, which blocks inside
  `powershell.exe` itself and spawns zero children, unlike `cmd.exe`'s external `sleep.exe` — so a
  PowerShell terminal genuinely busy in a native cmdlet (`Start-Sleep`, `Invoke-WebRequest`, `Copy-Item`,
  a dot-sourced script) can read as idle and be force-closed without warning. Everyday dev-tool invocations
  (`git`, `npm`, `bun`, `python`, `docker`, `node`, ...) are still external executables and stay correctly
  detected — this is a real but narrow gap, same accepted-limitation category as `shellBusy.test.ts`'s
  "an unanswerable platform reports not busy" case. A user who hits it can pick **Command Prompt (cmd)**
  and get the exact prior, fully-detectable behavior back.
- **Not building a `listAvailableShells`-style host probe** to gray out an uninstalled pick in the Settings
  picker, unlike `editors`' `listAvailableEditors`: `auto` already gets the graceful substitution most users
  want, while a probe cannot prove ConPTY launchability and would duplicate the real spawn check. A failed
  launch instead stays recoverable through the client's Settings and Retry actions.
- **macOS PTYs start the user's shell in login mode (`-l`)** to match Terminal.app and the platform's
  terminal convention; other platforms keep a plain interactive shell. The PTY itself supplies
  interactivity, so no explicit `-i` is needed.
- **The PTY environment is the user's, not the launcher's** (`ptyEnv.ts`). The host inherits whatever
  started it — a terminal emulator, an IDE, `turbo`, Claude Code — and a verbatim copy handed every shell
  that context: `TERM_PROGRAM`/`TERMINAL_EMULATOR`/`ITERM_*`/`VSCODE_*`/`TMUX`/`CLAUDECODE` made tools adapt
  to a terminal that isn't there, and runner-set `FORCE_COLOR`/`CLICOLOR_FORCE`/`DEBUG_COLORS` could
  override a tool's own colour detection. Those, a launching pi's markers (`PI_CODING_AGENT`, `AI_AGENT`, and
  the bash tool's `PI_SESSION_ID`/`PI_SESSION_FILE`/`PI_PROVIDER`/`PI_MODEL`/`PI_REASONING_LEVEL`), the
  host's own variables (`THINKRAIL_*`, `ELECTROBUN_*`, `JITI_*`, `BUN_PTY_LIB`), per-shell bookkeeping (`PWD`, `OLDPWD`, `SHLVL`, `_`) and the
  parent terminal's `WINDOW`/`TERMCAP`/`COLUMNS`/`LINES` (bun-pty strips those itself only from its own
  `process.env` default, which a copied map bypasses) are dropped. VS Code's askpass overrides go with their
  support variables: a `VSCODE_GIT_ASKPASS_*` variable drops `GIT_ASKPASS`, a `VSCODE_SSH_ASKPASS_*` variable
  drops `SSH_ASKPASS`/`SSH_ASKPASS_REQUIRE` — otherwise the orphaned `askpass.sh` exits 0 with empty output
  and Git accepts blank credentials instead of prompting. A helper with no VS Code support variables is the
  user's own and is kept; the terminal identifies itself as `TERM=xterm-256color`, `COLORTERM=truecolor`,
  `TERM_PROGRAM=ThinkRail`. `NO_COLOR` is kept: it is the user's standing preference, not a runner's
  override. Other `PI_*` names are user pi configuration and are kept, never filtered by prefix:
  `PI_CODING_AGENT_DIR` set at launch or by Settings → Environment must reach a `pi` run in the terminal,
  or it would silently switch to `~/.pi/agent` (auth, models, settings, sessions) while the host uses the
  configured folder ([[submodule-server-environment]]). Dropping is safe on Unix because the shell re-sources the user's own startup files. The
  filtered map is the child's *whole* environment: bun-pty >= 0.5 does not merge it over the host's native
  environment (0.4 did, so a variable the host started with reached the shell whatever the filter said).
  On Unix, `USER` and `LOGNAME` are stamped from `id -un`, resolved once per process from a fixed system
  path (`/usr/bin:/bin:/run/current-system/sw/bin`, never the launcher's `PATH`) under a short timeout: the
  PTY registers no utmpx session, so a shell without them asks `getlogin()`, which reads a reused pty
  device's stale record and can report another user (#427). Bun's `os.userInfo().username` is not a substitute — it reads `$USER`
  and falls back to `unknown` instead of resolving the uid. When `id` fails, the inherited values are kept
  rather than replaced by a guess.
- **`bun-pty` is evaluated for the first terminal** (`ptyLibrary.ts`), because it loads its native library as it is
  evaluated: a command that opens no terminal (`thinkrail --version`, `claim-link`) neither needs a folder that may run
  programs nor prints why the library did not load. A launcher sets `BUN_PTY_LIB` before that. A terminal that fails
  because the library did not load says so and names `noexec`, instead of blaming the shell.
- **A shell is keyed by `(workspaceId, tabKey)`**, never by a socket, a client, or a component. `tabKey` is
  durable and client-supplied; PTY ids are per-run and **never persisted** (attaching to an id that outlived
  its process is Theia's `Couldn't attach - can't find terminal with id`).
- **Catalog reservation and PTY attachment are separate.** `reserveTerminal` idempotently records a
  client-minted tab identity without spawning. A new reservation is transactional: validate and insert,
  persist the complete catalog, then publish membership; persistence failure removes the in-memory insertion
  and publishes nothing. `attachTerminal` remains idempotent get-or-create and the only way a PTY is born.
  This is not a liveness split: a client still never holds the only pointer to a running shell.
- **The default terminal is a host-composed creation handshake, not layout seeding.** `host` sees the
  workspace's durable pending marker, calls `reserveTerminal` with its deterministic key, and asks
  `workspaces` to clear the marker only after catalog persistence succeeds. Retrying is idempotent; closing
  that terminal later cannot recreate it because the marker is already clear. This module never imports the
  workspace registry or chooses frontend placement.
- **Durable terminal identities are bounded.** A workspace catalog holds at most 256 tabs; a key is non-empty
  and at most 500 characters, and a title is non-empty and at most 1000 characters. Reservation and new attach
  share those checks. Revival truncates oversized catalogs, drops invalid keys, and repairs invalid titles
  before exposing host-authoritative membership.
- **Terminal input and grid sizes are validated before any PTY or catalog work.** Terminal input must be a
  string, because the PTY `write` turns a number into a raw `TypeError` and an array of numbers into raw bytes.
  Attach, when it supplies a size, and resize require `cols` and `rows` to be integers from 1 through 32,767.
  xterm's fit sends at least 2x1, and 32,767 is the largest value Windows ConPTY's signed 16-bit size field can
  hold, so real screens never hit either end. This is not a security bound: a client that can resize can also
  type commands.
- **Tracked-grid updates are change-only.** Each live entry tracks the grid applied at spawn or by the last
  successful resize. Attach and explicit resize advance that grid only when it changes, and failed calls do not
  advance it. A reattach may still perform a *transient* redraw nudge (below) that leaves the tracked grid
  untouched. Even a same-grid resize can wake the shell through `SIGWINCH`; a redraw emitted
  after the attach snapshot can overwrite freshly replayed rows.
- **Reattaching to an unchanged grid still nudges the foreground app** (`nudgePtyRedraw`, `ptyGrid.ts`):
  `TIOCSWINSZ` to the same size is a kernel no-op — no `SIGWINCH`, so a full-screen alt-screen app (vim,
  htop, an interactive CLI) left running behind a tab that was switched away and back gets no signal to
  repaint, and the recorder never captured its alt-screen content to replay in its place (see below) — the
  tab would otherwise show a frozen pre-alt-screen buffer. `attachTerminal`'s reattach branch resizes to
  `cols - 1` only when the real resize above was a no-op, forcing a genuine `SIGWINCH`; the restoring
  resize back to `cols` is **deferred** (`NUDGE_RESTORE_DELAY_MS`, `setTimeout`), not fired back to back
  with the first. Two `pty.resize()` calls in the same tick are, from the child's perspective, a single
  observable transition — its own event loop never gets scheduled between them — so an ncurses-style app
  ends up seeing "same size as before" and does its normal *incremental* refresh (diffing against what it
  last drew) instead of a full clear-and-redraw; that paints new content over whatever stale/blank buffer
  the client is currently showing rather than replacing it — visibly garbled, not merely stale, and worse
  than doing nothing. The deferred restore gives the child a real scheduling opportunity to observe — and
  fully redraw at — the intermediate size before the second resize lands. The restore checks liveness
  (`terminals.get(id) === entry`) before firing, since the tab may have closed or respawned in the
  interval, and it also checks that the tracked grid is still the one it captured: a real resize landing
  during the delay would otherwise be undone by the restore, leaving the PTY at the old size while the
  tracked grid says otherwise — and the change-only rule then makes retrying the new size a no-op. This is the same "redraw after the attach snapshot" class of race the bullet above already
  accepts, deliberately triggered every reattach instead of only incidentally.
- **Ownership is the host's owner, not the browser page.** Any client may attach; consistent with `history`,
  `todos` and `templates`, which already assume a single-owner host. Consequence: shells survive a reload, a
  closed browser and a different browser.
- **Attach is exclusive with takeover.** A PTY has one size, so a new attach becomes the recipient and the
  previous client gets `terminal.detached`. Mirroring is additive if ever wanted.
- **Only the attached client may drive a terminal.** `writeTerminal`/`resizeTerminal` take the caller and
  no-op otherwise: a displaced client keeps a valid PTY id and a reconnect replays its queued frames, which
  would land in whoever holds the tab now. Reclaiming is an explicit gesture, as in `tmux attach -d`. Such a
  caller is **re-told it is detached** — the original notice is fire-and-forget and can be lost (a client
  mid-reconnect during the takeover replays its attach and gets the cached success back), so learning on the
  first keystroke is what stops a tab looking live while nothing happens. The client also guards the reverse
  order with an attach generation, so a stale attach response can never clear a newer detach.
- **Output stays addressed**, never broadcast — a frame only ever reaches a client that attached. The tab
  *catalog* is the exception: which terminals exist is shared domain state (architecture #12), so every
  reservation or removal fans out on `terminal.tabs` as an idempotent per-workspace snapshot.
- **A shell dies from exactly five causes:** tab closed, workspace archived, natural exit, host stop, orphan
  sweep on attach. Unmounting a view kills nothing.
- **No idle culling.** Terminal "activity" can only mean last PTY I/O, so a quiet long-running command would be
  culled mid-flight (Jupyter's `cull_inactive_timeout` does exactly this). **No abandoned-client reap** either.
- **Revive, not reconnect, across a host restart.** Shells cannot survive it. **Membership is persisted on
  every change** (open / close / archive), not only at `stop()` — the host has no crash isolation, so an
  ungraceful exit is an ordinary path and a shutdown-only file would resurrect a closed tab and spawn a shell
  for it. `stop()` additionally captures a full set of recordings before `closeAllTerminals()`;
  `reviveTerminalSessions()` restores tabs whose first successful attach spawns a fresh shell showing the old
  picture. A failed spawn does not consume the pending recording, so correcting the shell and retrying the
  same tab still restores it. Recordings are best-effort, so an unclean exit gives back the right tabs with
  blank screens.
- **Terminal links resolve against the program that printed them** (`processCwd.ts`). A relative path in
  output is relative to whatever program wrote it — `cd sub && pytest` prints `tests/x.py` relative to `sub`,
  not to the worktree. There is no shell integration (no injected rc file or OSC 7), so the host asks the OS:
  the *foreground* process is the deepest descendant of the PTY's `pid`, following the newest (highest-pid)
  child at each level, bounded to 16 levels and to pids not yet visited. `terminalCwds(id, caller).cwds()` answers
  `[foreground cwd, shell cwd]`, deduplicated, absent entries dropped; the worktree root is the caller's last
  resort. The cwd is sampled at hover time, not when the line was printed, so output of a program that has
  since exited resolves from the shell's directory. **Windows has no process-table lookup** (no cheap,
  argv-only cwd query for another process): `cwds()` answers nothing there, so a relative path resolves
  against the worktree root only.
- **The link probe never blocks the event loop.** It runs on every hover over a new row (no modifier needed)
  and the host loop also streams every agent session, so — unlike busy-close below — it is asynchronous and
  shares only the `/proc` path, pid check and pid-list parser with `shellBusy.ts`, never its synchronous
  walk. Each miss costs at most two child processes whatever the tree's depth: on Linux the walk reads
  `/proc/<pid>/task/<pid>/children` and `readlink /proc/<pid>/cwd` asynchronously (one `ps` snapshot if the
  children file is missing); on macOS one `ps -A -o pid=,ppid=` snapshot builds the whole tree and one
  `lsof -b -w -a -d cwd -Fpn -p <fg>,<shell>` names both directories (`-b` avoids blocking kernel calls on a
  stale mount). Every tool is resolved once from a fixed system `PATH`
  (`/usr/bin:/bin:/usr/sbin:/sbin:/run/current-system/sw/bin`), spawned with only that `PATH`, and killed after
  1 s; a timed-out, missing or failed tool answers nothing, which leaves the worktree root. Measured on a
  macOS host before this rule: 70–80 ms of synchronous stall per miss for an idle shell, ~270 ms four levels
  deep, ~390 ms six deep.
- **One probe per shell at a time, answers kept ~1 s after it settles.** The cache holds the in-flight
  promise per shell pid, so concurrent hovers share one probe; the window starts when the probe settles,
  so a slow probe is never duplicated, and a failed one answers no directories. A stale second at worst
  resolves a path from the directory the program just left. This module only *names* directories —
  ownership, existence and the decision that no directory is needed because every printed path is absolute
  or `~/`-anchored belong to `host` (`terminal.resolvePaths`, which calls `cwds()` only when needed). The
  deepest descendant is a heuristic for the foreground job: a newer background job can win over the program
  in front; reading the terminal's foreground process group (`tpgid`) is the refinement if that ever matters.
- **Not tmux.** Would buy restart survival at the cost of a dep we can't assume on Windows, a competing tab
  model, env-propagation breakage, and `capture-pane` polling. We already accept no crash isolation.

## Restrictions

- **`attachTerminal` and its handler must stay synchronous.** Lookup and insert in one tick is what makes
  attach atomic on Bun's single event loop; an `await` between them reintroduces double-spawn.
- **`closeTerminalTab` checks `busy` and kills in the same synchronous pass.** A separately-asked question
  lets a process started in between die unannounced.
- Recorder rules: raw bytes (not a serialized grid); never replay resize events; re-emit observed private
  modes **except mouse tracking (1000/1002/1003/1006)** — those belong to a live foreground program, and a TUI
  that exits without its own `DECRST` leaves the last observed value stuck at `on`, so re-emitting it into a
  fresh xterm at a bare prompt turns every mouse move into an SGR report the shell echoes back as garbage;
  **never record the alt screen**, tracking it as a *stream* since a switch can split across PTY reads
  and both screens can appear in one; **never record a mode sequence itself** (replaying `?1049h` would flip
  the fresh terminal to the alt screen); applied in one write on bind. **`restore()` parses what it is handed
  instead of copying it** — the persisted string is a `snapshot()`, so a verbatim copy moves its mode preamble
  into the body, where it stops being a re-derivable summary and becomes literal bytes that every later
  snapshot replays and re-persists: one bad mode then outlives the run that observed it, across restarts.
- Attach hands back the recording and then **discards** held batcher output — the replay already contains it.
- Pending output is capped in UTF-16 code units. Trimming the oldest output must drop an entire surrogate
  pair when the boundary bisects it, so the delivered tail never gains an orphaned low surrogate.

## Validation

- `outputRecorder.test.ts` — bounds, line/escape-safe trimming, alt-screen exclusion (incl. a switch split
  across reads and enter+exit in one read), mode restoration, mouse tracking never restored, and `restore()`
  keeping mode sequences out of the body (incl. a recording persisted by a host that still replayed them).
- `outputBatcher.test.ts` — batching, backpressure, Unicode-safe truncation, `reset`.
- `shellBusy.test.ts` — child detection, including that an unanswerable platform reports *not* busy.
- `processCwd.test.ts` — multi-pid `lsof -Fpn` and `ps` table parsing; the deepest-newest walk, its depth
  bound and a cycle; `[foreground, shell]` ordering with duplicates and unanswerable lookups dropped; an
  injected tool runner showing a six-level tree costs one `ps` and one `lsof`, a failed snapshot still names
  the shell's cwd, a timed-out probe names nothing, and Windows runs nothing; the cache sharing one in-flight
  probe between concurrent asks, not expiring a running probe, expiring on an injected clock after it
  settles, and answering nothing for a failed probe; a real tool killed at its timeout; and a real `sh` whose
  child runs in a subdirectory resolving to it.
- `shellArgs.test.ts` — shell executable precedence across Unix and Windows plus platform-specific
  arguments; `auto`'s pwsh-then-powershell resolution via an injected `WhichFn`; every explicit preference
  is a literal pin regardless of what `which` reports; `ComSpec`/`COMSPEC` no longer influence the result.
- `ptyEnv.test.ts` — launcher identity (incl. a launching pi's markers), colour forcing and host-internal
  variables are dropped while the user's own variables (incl. `NO_COLOR`, `PI_CODING_AGENT_DIR` and other
  pi configuration) survive; parent-terminal `WINDOW`/`TERMCAP`/`COLUMNS`/`LINES` are
  dropped; VS Code's askpass overrides leave with their support variables, per pair, while standalone
  helpers stay; `USER`/`LOGNAME` come from the account on Unix only and are kept when no account
  resolves; the resolved name maps back to the host uid; a real PTY spawned by a host *started* with
  leaked variables and no `USER` sees only the filtered environment, its account checked through `id -u`
  rather than the implementation's own lookup.
- `terminalManager.test.ts` — transactional durable reservation without spawn, catalog bounds, rejection
  of malformed write data and out-of-range or non-integer grid sizes on resize and attach, attach
  idempotency (incl. concurrent), takeover, displaced-client rejection, tab-list broadcast, close/busy,
  `terminalCwds` naming the directory a real shell `cd`'d into (and `null` for an unknown id),
  revive, and a real shell whose `USER`/`LOGNAME` map back to the host uid despite a leaked `LOGNAME=root` and
  which still sees the host's `PI_CODING_AGENT_DIR`.
  Replay-persistence and natural-exit cases use bounded publisher-observed data/exit conditions as
  readiness edges, never elapsed time; their expected output marker never appears contiguously in the command
  input, so terminal echo cannot impersonate command execution. "Any output" is not a replay readiness edge:
  a shell's first frame may be mode-only (bash's `ESC[?2004h`), which the recorder never stores, so a revive
  test persists only after its printed marker arrives and asserts the replay contains it. A non-forced close
  that expects "not busy" also waits for a printed marker first: until startup finishes, rc files run short
  child processes (`$(groups)`, `lesspipe`, `dircolors`) that correctly make the shell read as busy.
  Every test that waits on a real shell carries the file's terminal budget, not Bun's 5 s default (a
  developer's dotfiles alone can take seconds to start one). Shells get a temp `HISTFILE` and `ZDOTDIR`:
  macOS's `/etc/zshrc` rebuilds `HISTFILE` from `ZDOTDIR`, so a temp `HISTFILE` alone still appended to the
  developer's real history.
- `e2e/terminals.spec.ts` — the rapid re-entry regression, reload survival, second-client takeover,
  cross-client tab convergence, addressed-output isolation, and terminal links: a printed location opens its
  file at the line (again for an open tab, and Markdown in the Source view), a missing path and a plain click
  do nothing, a relative path resolves from the shell's `cd`, a folder (a compacted one too) reveals in
  Files, a URL opens a window. Its output markers likewise never appear
  contiguously in the typed command: keystroke echo reaches the screen first, split across output batches.
