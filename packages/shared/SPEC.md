---
id: module-shared
type: module-design
status: active
title: Shared server-side utilities
parent: architecture
depends-on: [module-contracts]
references: [central-integration]
tags: [host]
---

## Responsibility

Cross-cutting runtime utilities used by the engine host and its launchers. Server-side only — never
bundled into `apps/web`. Exposed through explicit subpath exports, not a barrel.

## Boundary

- **Owns:** host-side runtime helpers that are neither engine- nor transport-specific, and the native
  brand icon set both launchers ship (`assets/` and its generator, `scripts/generate-icons.ts`).
- **Public surface:** `@thinkrail/shared/shellEnv` → `resolveShellEnv()`, `repairShellEnv()`, `mergePath()`,
  `loginShellImports()`, `parseLoginShellEnv()`, `LOGIN_ENV_MARKER`, `localeRepair()`, `launchEnvKeys()`;
  `@thinkrail/shared/freePort` → `findFreePort()`, `isPortFree()`, `parsePort()`;
  `@thinkrail/shared/startupMark` → the static recursive wordmark plus the pure responsive/ANSI renderer
  and interactive-output gate used by every launcher;
  `@thinkrail/shared/version` → the baked `{ version, channel, commit }` release identity shared by CLI,
  desktop, and host provenance (with a committed `0.0.0-dev` source default);
  `@thinkrail/shared/windowsIdentity` → `windowsFileIdentity()`, the Windows file properties both
  launchers stamp on their executables, `windowsProductName()`, the per-channel product name alone, and
  `windowsIconPath`, the ICO they embed;
  `@thinkrail/shared/paths` → the worktree-relative path conventions (`WORKSPACE_INTERNAL_DIR`,
  `WORKSPACE_CONTEXT_DIR`, `WORKSPACE_TODOS_DIR`, `DELETE_CLAIM_PREFIX`);
  `@thinkrail/shared/artifactsDir` → `seedArtifactsDir(root)`, the one way anything in the host creates the
  artifacts folder: each path part is created non-recursively and must be a real directory (a link is
  refused, never followed), and the self-ignoring `*` `.gitignore` is written only when absent
  (exclusive create). `workspaces` seeds at session start, `artifacts` before a restore and before a
paste into the folder, and extensions
  through `WorkspaceFiles.ensureArtifactsDir` before saving — so recreating a folder someone cleaned never
  leaves files git would stage;
  `@thinkrail/shared/checkedJson` → `parseJson(text)` (`undefined` for text that is not JSON) and
  `keepValidFields(value, validator)`, the one tolerant reader of outside objects: a refused top-level field is
  dropped, a refused or missing required one gives `null`, and unknown fields stay (for an open schema);
  `fieldsOf<Owner>()(fields)` makes `typecheck` refuse a schema field that the owning package's type does not
  declare or types differently (`null` and optional are not compared: the reader drops them; a field the package types as `any`, such as
  GitHub's dates and URLs, is checked by name only);
  `@thinkrail/shared/codedError` → `CodedError` + `errorCodeOf()` + `errorDetailOf()`;
  `@thinkrail/shared/packageInstallError` → `packageInstallError()`;
  `@thinkrail/shared/stripAnsi` → `stripAnsi()`, `plainText()`;
  `@thinkrail/shared/toolHomes` → `toolHomeEnv(home)`, the environment that points every agent tool's
  config home (Claude Code, Codex, Gemini, Copilot, Kimi, Grok) under one sandbox home and clears the
  overrides that would reach outside it — the single list every hermetic host spawner (e2e, workflow
  harness, artifact probes) applies, so a new detection source cannot leak the developer's real sign-ins;
  `@thinkrail/shared/ambientCredentials` → `AMBIENT_PI_CREDENTIAL_ENV_NAMES` + `stripAmbientPiCredentials(env)`,
  PI's complete ambient provider/cloud credential environment surface (names matched case-insensitively) —
  the single list both the provider-backed e2e runner and the server unit-test preload strip, so neither
  sees a developer's exported keys;
  `@thinkrail/shared/removeTree` → `removeTree()`, the retrying recursive remove every teardown of a tree
  a child process ran from goes through;
  `@thinkrail/shared/spawn` → `spawnSyncCaptured()` + `spawnSyncCapturedBytes()` + `spawnDetached()`, the
  hidden-child-process seam every console child the host or CLI launches goes through;
  `@thinkrail/shared/jbcentral` → the native JetBrains Air CLI (`air`) adapter: verified absolute
  executable (`resolveJbcentralBin`, `readJbcentralVersion`)/version/status probing; the minimum supported version (`MINIMUM_AIR_VERSION`) and the global
  opaque PI-extension path; a one-directional auth verdict; an artifact-location watcher; `agents add pi` /
  `agents remove pi` / `login` / `update --install` / `gateway start` actions; and the per-OS official
  install plan. It checks the `limit --json` reply once with a private schema; a reply that fails it is `invalid-output`. It never edits PI model or credential configuration.
- **/spawn** — `spawnSyncCaptured()` (sync capture → `{ launched, exitCode, timedOut, stdout, stderr }`;
  `timeoutMs` runs the child in its own process group (POSIX), sends the child `SIGTERM` at the deadline
  and, once it exits, `SIGKILL`s the whole group, so grandchildren holding a hang (a hook, an ssh helper)
  die with it; `SIGTERM` first lets git remove its `.lock` files, which a `SIGKILL` would leave behind and
  so lock the repo for every later write; a direct child that ignores `SIGTERM` is not bounded; it sets
  `timedOut`, so a caller can name a hang rather than read it as an ordinary nonzero exit. A child in its
  own group misses the terminal's Ctrl-C, and the blocked host cannot run its `SIGINT` handler until the
  child exits, so when the host has a controlling terminal a small `/bin/sh` supervisor stays in the
  host's group, starts the command in a new group (`setsid`, else `set -m`) and turns Ctrl-C, a terminal
  hang-up or a quit into a group `SIGTERM`, so closing the terminal never orphans a hung command. Without a terminal the child is spawned detached directly, so the desktop host pays
  no extra fork),
  `spawnSyncCapturedBytes()` (the same launch and exit semantics with **`stdout` left as bytes**, for a
  caller reading binary child output the UTF-8 decoder would replace — stderr stays decoded text, since a
  diagnostic is only ever read as text) and
  `spawnDetached()` (fire-and-forget `unref`) over `Bun.spawnSync` / `Bun.spawn`, always
  `windowsHide: true` except where a `spawnDetached` caller passes `windowsHide: false` to launch a GUI
  app whose own window is the point (the file-manager reveal). Bun 1.4.0 maps that option to libuv
  `UV_PROCESS_WINDOWS_HIDE`; the seam prevents background console spawns from omitting it. The two bespoke
  bounded runners (`server/subprocess` `runBounded`, `jbcentral`'s version/quota runner) set it directly.
  `spawnDetached()` also accepts `windowsVerbatimArguments` for callers that quote their own Windows
  arguments, such as the `explorer` launches in `server/editors`.
- **Allowed deps:** Bun/Node runtime (`@types/bun`); `contracts` **types** (`JbcentralInstall`, the wire shape `jbcentralInstall`
  returns — kept in the wire so the server can carry it to the card verbatim);
  `@earendil-works/pi-schema`, which has no dependencies and no agent code; the icon generator's
  build-only `@resvg/resvg-js` and `resedit`.
- **Forbidden:** importing `server` / `web` / any other `pi` package; being imported by `web` (it carries
  Bun/Node code that must not reach the browser bundle).

## Contents

- **/shellEnv** — `resolveShellEnv()` (one cached async run per process; `repairShellEnv()` is the
  uncached worker that tests drive with an injected probe, and `loginShellProbe(timeout)` builds the
  default probe with a test-sized deadline): make the host's environment safe for the shells it spawns,
  because a GUI-launched host (Finder/Dock, launchd, a systemd unit, a container) inherits a
  stripped-down one. Four independent repairs:
  - **`PATH`** — always adopt the user's login PATH so the in-process agent's bash/tools and the git hooks
    they trigger find `git`/`node`/`bun`/etc., keeping whatever the launching terminal had added on top.
  - **login-shell environment** — import the rest of the user's login-shell environment once at startup,
    VS Code-style, because a GUI-launched host otherwise sees none of the variables that provider API keys
    and `models.json` / `mcp.json` `${VAR}` references (often copied from vendor docs) rely on. Skipped
    when `TERM` is set (a host launched from a terminal already carries the shell's environment). Variables
    already set for the process win; `PATH` keeps its own repair above; `PWD`/`OLDPWD`/`SHLVL`/`_` and
    `PI_*` / `THINKRAIL_*` are never imported (a pi config folder or `PI_*` variable the user wants comes
    from the stored host environment instead, [[submodule-server-environment]]). One marker-delimited `env -0` probe of the login shell
    (`-l -i`, then `-l`) serves both this import and the PATH repair; rc-file chatter before the marker
    (`LOGIN_ENV_MARKER`) is ignored. Trade-off recorded: the host, every process it spawns (stdio MCP
    servers included) and every `!command` resolution then see the secrets the shell exports — the user's
    own, as in a terminal, not isolation.
  - **locale** — set `LANG` to a UTF-8 locale when *no* locale is configured at all (`LC_ALL`, `LC_CTYPE`
    and `LANG` all unset). Without one, bash/readline is **byte**-oriented rather than character-oriented,
    so one backspace over a multi-byte character (Cyrillic, umlauts, CJK) deletes half of it and desyncs the
    line. Only `LANG` is set, never `LC_ALL`, so a user's per-category settings (`LC_NUMERIC`, `LC_TIME`, …)
    survive.
  - **`SSH_AUTH_SOCK`** (darwin only) — when absent, recover the launchd ssh-agent socket via
    `launchctl getenv SSH_AUTH_SOCK` (3s timeout, never throws, no-op when launchd reports none).
    Without it both the host's own git pushes (`pr`) and every embedded terminal lose the user's
    ssh-agent: `ssh-add` inside a ThinkRail terminal answers "Could not open a connection to your
    authentication agent", and a key loaded in Terminal.app never reaches the host's push.

  All repairs land on `process.env`, which is what makes them reach *every* shell the host spawns: the PTY
  terminals copy it (`server/src/terminal`), and so does the in-process agent's own bash.
- **/freePort** — `findFreePort(preferred, host?)`: the first free port at or above `preferred`, so a
  host can pick an open port instead of colliding with one already running. `isPortFree(port, host?)`:
  the underlying single-port check. `parsePort(value)`: strict port parse (plain decimal digits, 0-65535, else `undefined`), so an empty,
  `0x10`, `1e3` or out-of-range `THINKRAIL_PORT` is ignored instead of becoming port 0 or `NaN`.
- **/startupMark** — the launchers' one boot signature: a committed 42×20 `TR` silhouette built from a
  cyclic `THINKRAIL·` field, composed with the product identity, a caller-supplied honest status, and its
  resolved endpoint. At 72+ columns it is a right-hand lockup; from 42–71 it stacks, and below 42 it uses
  the identity/status alone rather than wrapping the artwork.
  Rendering is one synchronous write's worth of text: terminal-palette green + sparse bright signals +
  dim separators when ANSI is allowed, plain UTF-8 for `NO_COLOR`/`TERM=dumb`, and no mark at all for
  non-interactive stdout. The root dev runner calls it before spawning concurrent tasks (`starting`);
  the source/compiled CLI calls it after `bootHost` resolves the actual URL (`host ready`). SVG/image
  conversion is never a runtime concern.
- **/version** — the one permanent release-stamping seam. Source runs report `0.0.0-dev`; release CI
  overwrites this module in its throwaway checkout before building either artifact family so CLI
  `--version`, desktop package metadata, analytics, and `server.welcome.appVersion` cannot drift. It
  contains identity data plus the release-only public `posthogProjectKey` (empty in source, so
  unstamped builds never report) and has no launcher dependency.
- **/windowsIdentity** — `windowsFileIdentity({ version, channel })`: what Windows shows for a ThinkRail
  executable. The product name, which also serves as the file description Task Manager displays, is
  `ThinkRail` on stable, `ThinkRail Nightly` on nightly and `ThinkRail Dev` on unstamped builds. The
  publisher is `JetMinds UK Hub Limited`, matching the Windows signing certificate, and the copyright
  is `Copyright © 2026 JetMinds UK Hub Limited`. The version
  takes the four numeric parts Windows requires: `X.Y.Z` plus the prerelease's trailing number
  (`0.3.0-nightly.6` → `0.3.0.6`), else `.0`. An unknown channel or a part above 65535 throws, so a
  release build fails rather than ship wrong properties. The CLI compile, the desktop `postBuild` and
  both Windows smokes (CLI and desktop) derive from it, so they cannot disagree. The mapping is lossy
  by design: a stable `0.3.0.0` sorts below the nightlies `0.3.0.N` that preceded it, since four numbers
  cannot say "pre-release". That order is never compared: stable and nightly are separate installs that
  never replace each other's files, no MSI versioning is involved, each channel's own sequence is
  monotonic, and the product name already tells the channels apart. Encodings that force the order
  (`.65535` for stable, nightlies under the previous patch) only misreport the version, so they are
  rejected.
- **/assets** — the native icon set: the hand-authored `icon.svg` and the rasters generated from it.
  Never hand-edit a raster; regenerate them with `bun run --cwd packages/shared generate-icons`
  (`@resvg/resvg-js` rasterizes straight from the vector, `resedit` packs the ICO). The outputs are the
  macOS iconset, the Linux 512 px PNG, and the Windows ICO, whose path `windowsIconPath` exports.
  - **Artwork.** The mark keeps its rounded-square silhouette: the ThinkRail glyph in the dark-family
    brand green (`#8dff4f`) on a solid black tile. Translucent glass, highlights, and decorative edging
    are excluded so small taskbar frames stay crisp.
  - **ICO frames.** PNG-compressed at 256/128/80/72/64/56/48/40/36/32/28/24/20/16: Microsoft's
    documented minimum (16/24/32/48/256), plus 64/128 and every small and big icon size Windows asks for
    between 125% and 250% scaling. `LoadImage` picks the closest frame that does not exceed the requested
    size, so a missing size would be upscaled and blurry. An earlier 4-frame BMP ICO lacked the Windows
    11 taskbar's 24 px frame and read as blurry there.
  - **Frame order.** Frames are ordered largest first, because Bun's compiler keeps a named icon group
    that maps only icon #1 (oven-sh/bun#32428, [[module-cli]]).
- **/stripAnsi** — `stripAnsi(text)` + `plainText(value)`: the host's plain-text strip for extension
  display strings and session titles. A complete CSI, OSC, DCS, SOS, PM, APC, or two-byte escape (7-bit or
  8-bit C1) is removed; a sequence with no final byte loses only its control byte, so the rest stays
  readable. Text that merely looks like a code is unchanged; `plainText` maps a non-string to `""`. Built-ins do not fit: `util.stripVTControlCharacters`
  leaves OSC tails, `Bun.stripANSI` is missing under Node, and pi-tui's `stripTerminalSequences` keeps DCS
  strings. It lives here because `agent` and `history` both read session titles and neither may import the
  other.
- **/codedError** — `CodedError(code, message, detail?)` + `errorCodeOf(err)` / `errorDetailOf(err)`: an
  error carrying a wire `WsErrorCode`, so a failure a client must react to *specifically* travels as a name
  rather than a string to pattern-match. The optional `detail` is the `WsErrorDetail` a client words in its
  language ([[module-contracts]]); its type admits only a reason `WsErrorReasons` lists for that code, and
  the message stays the English fallback. It lives here because both ends of the seam need it and neither
  may import the other: the module that knows the failure throws it (today `server/src/git`, for a
  vanished commit scope) and the host's request handler reads it onto `WsResponse.errorCode` /
  `errorDetail`.
- **/packageInstallError** — `packageInstallError(error)`: a failed package install as a `CodedError`
  whose message is pi's text unchanged. npm's `E404` / "is not in this registry" in the captured output
  is `PACKAGE_NOT_FOUND`; a network failure (`ENOTFOUND`, `EAI_AGAIN`, `ECONNREFUSED`, `ECONNRESET`,
  `ETIMEDOUT`, `ENETUNREACH`, `EHOSTUNREACH`, "request to … failed") is `PACKAGE_REGISTRY_UNREACHABLE`;
  anything else is `PACKAGE_INSTALL_FAILED`. It lives here because pi's install (`server/src/agent`) and
  the installed-extension runtime (`server/src/extensions/installed`, which may not import `agent`) both
  install packages.
- **/removeTree** — `removeTree(path, options?)`: delete a tree that a child process ran from, and keep
  trying while the failure is one a short wait can resolve (`EBUSY`, `EMFILE`, `ENFILE`, `ENOTEMPTY`,
  `EPERM`, `EACCES`) — ten attempts with a linear 100 ms backoff by default. It exists because Windows
  releases executable handles asynchronously after a child exits, so a bare recursive remove of a
  smoke/e2e temp tree throws `EBUSY` *after* every assertion has already passed, and because **`rmSync`'s
  own `maxRetries`/`retryDelay` are inert under Bun** — nightly run 33166583594 threw `EBUSY` 252 ms after
  printing `installer smoke OK` under a policy that mandated seconds of backoff. `EACCES` joined the
  retryable set after nightly run 33949193053: the same not-yet-released handle surfaces as `EACCES` as
  often as `EBUSY` on Windows. The retry is teardown resilience, not error suppression: a tree still
  locked past the backoff throws, and a failure no delay can fix (`ENOTDIR`, …) throws on the first
  attempt. `options.remove` is the injected-remover seam the unit test drives; `attempts`/`delayMs` let a
  caller trade patience for speed.
- **/paths** — the worktree-relative path conventions ThinkRail owns, named once so current and future
  consumers agree (today: `workspaces` *creates* the scratch dir and git *ignores* it):
  `WORKSPACE_INTERNAL_DIR` (`.thinkrail` — the repo-local host-managed dir, today holding the ephemeral
  scratch, the intended home for future host files like a cached spec index; **not** hidden from the file
  tree), `WORKSPACE_CONTEXT_DIR` (its `context/` folder — the workspace's artifacts: temp docs and
  everything the agent produces for the user, kept until the user removes them, see
  [[submodule-server-artifacts]]), and `WORKSPACE_TODOS_DIR` (`context/todos/` — the chat TODO plans, one
  JSON per session; host state, not artifacts), and `DELETE_CLAIM_PREFIX` (`.thinkrail-delete-` — the folder
  `fs` moves an entry into when it claims it for the trash, which the artifacts scan must not mistake for a
  rename). The pi-free `pi-todos/core` can't import this package (it stays vanilla-`pi`-installable),
  so it keeps a local mirror of the todos path; this module is the host-side source of truth. Distinct
  from the *home* state dir `~/.thinkrail` (server `persistence`). (The `.gitignore` *body* the host seeds
  into the scratch dir — a lone `*` — is a one-off inlined at that call site, not a path, so it lives
  there, not here.)
- **/jbcentral** — the **single Central process/filesystem boundary**. "Central" names the integration (and
  its `jbcentral` identifiers); the CLI it drives is the **JetBrains Air CLI, `air`**, which the Central CLI
  was renamed to at 3.0.0. It resolves `air` by absolute path, parses a bounded `air --version` result
  (`air X.Y.Z (commit: …)`) into a compatibility verdict, exposes the global opaque artifact path
  (`~/.pi/agent/extensions/jetbrains-central.ts` — Air kept the name — and the `~/.local/bin/` installer
  fallback) and existence only, and invokes only the reviewed argv: `status`, `limit --json`,
  `agents add pi`, `agents remove pi`, `login`, `update --install`, and `gateway start --ensure-updated`.
  Support is a **minimum version only** (`MINIMUM_AIR_VERSION`, `3.0.0` — the installer's Central→Air
  cutover): anything at or above it is supported, lower versions require update, and a JetBrains version
  line whose version is not semver is `malformed-version`. Prerelease and build suffixes
  (`3.2.1-alpha.950`, `+meta`) are valid release-track builds: only the numeric core is compared and sent on
  the wire, so a 3.0.0 prerelease counts as 3.0.0. There is deliberately **no upper bound** — a newer Air
  is assumed forward-compatible with the argv this adapter invokes, and gating on it would strand users
  behind every release. **There is no legacy `central` support, by decision:** the adapter never looks up
  or runs `central`, so a host with only the old CLI (or only the `central` compatibility shim Air leaves
  behind) reads as `absent` and gets the Air install plan.

  **`air` is a shared command name, so identity is verified, never assumed.** Posit's R formatter and Go's
  live-reloader also install an `air`. A candidate is JetBrains Air only when `--version` prints the CLI's
  build signature, `air <version> (commit: …` — the one shape no other `air` was seen to print (verified
  against Air 3.2.0 and its documented output). Candidates are the PATH hit, then the official install
  path; an unrelated or failing PATH hit falls through, the first JetBrains candidate wins, and every later
  probe and action resolves the same way and runs that verified absolute path. With no JetBrains candidate
  only a failure *at the install path* stays `probe-failed` (that file is the installer's, so it is a broken
  Air); a failing `air` elsewhere is unidentifiable — Go's live-reloader exits non-zero on `--version` — so it
  reads as `absent` and the user still gets the install plan. Another product's `air` is never `outdated`
  and never receives `update --install`. Nothing caches the location — a long-running host must
  see installs and removals — so each action pays one extra bounded `--version` spawn.

  **Post-mortem — the rename broke the forward-compatibility assumption.** Air 3.0.0 replaced
  `~/.local/bin/central` with a shim that forwards only `proxy start` (→ `air gateway start`) and exits 2
  with a rename notice for everything else, and moved `add`/`remove` under `agents`, `proxy` under
  `gateway`, and `quota` to `limit`. The adapter still resolved `central`, so `--version` failed, status
  became `probe-failed`, and the extension stopped loading — JetBrains AI vanished for every auto-updated
  user. Forward compatibility holds only within one CLI surface; a renamed binary or command is a breaking
  upstream change that this adapter, its fakes, and the copy naming the CLI must follow together.

  **Auth and proxy health are separate, one-directional observations from one status probe.** `air status`
  exits 0 across these states and emits styled presentation rows. The `Auth` verdict therefore trusts only its single negative marker: `not connected`
  means **signed out**, every other rendering of the row (account, licence, managed-server, or wording we
  have not seen) means **connected**, and a missing row or failed probe means **unknown**. The `Proxy`
  verdict similarly trusts only the exact stopped marker as **stopped**; running, missing, or unrecognised
  presentation collapses to **unknown/not-stopped**. Only those positively observed negative facts may drive
  a recovery demand. This is the only place presentation output is read, and the shared observation never
  returns raw text, port, PID, URL, account, licence, company, server details, or diagnostics. Swapping to
  `air status --json` (shipped with Air, not yet adopted) remains internal to this boundary; every other command's output is still never parsed.
  The probe is expensive by Central's design (a proxy health check plus a network update check, ~1.3s, and one
  CLI analytics event per call), so `JBCENTRAL_STATUS_TTL_MS` bounds how long a caller
  may serve an observation before re-probing; nothing here polls.

  **Quota is a structured, numeric-only read.** `readJbcentralQuota()` resolves the same absolute executable
  and runs only `limit --json` with bounded stdout and a deadline. It parses JSON internally and admits only
  finite `tariff_quota.available` / `tariff_quota.maximum` values (numeric strings or numbers) as recurring
  `remaining` / `total`; all other fields are ignored. The keys are the CLI's real snake_case output
  (verified against Central 2.10.0 `quota --json` and Air 3.2.0 `limit --json`, which kept the
  shape); a camelCase `tariffQuota` is rejected, not a fallback — fixtures invented that shape once and
  hid that every real read failed, so test fixtures must mirror captured CLI output.
  Invalid JSON/shape/amount, timeout, oversized output, launch failure, or non-zero exit becomes a closed
  reason. There is no text-output fallback and no cache or
  polling here. Raw output plus account, plan, used, top-up, refill, and diagnostic data are discarded and
  never returned, logged, or persisted.

  **A spawned login is not a started login.** `air login` drives its browser handoff from a terminal UI,
  so with no TTY it exits immediately and no sign-in happens — while the spawn itself succeeds. The launch
  therefore waits a grace period for an early exit and reports `launch-failed` on any non-zero one, so a
  caller can offer the command to run on the host instead of promising a browser that never opened. An
  immediate *zero* exit is Central's "already signed in" short-circuit and counts as launched; a flow that
  really started is still running when the grace elapses, because it is waiting on browser consent. The
  dependency seam exposes only the child's exit — never its output.

  **A timeout bounds the wait, not just the child.** Killing a child does not close a pipe its own
  grandchildren still hold open — and Central spawns a proxy daemon — so the deadline resolves the call
  outright rather than firing a kill and then awaiting the read. This is load-bearing because the version
  probe sits on the host's boot path: an unbounded wait there means no port, no UI, and no error to show.
  Version stdout is bounded in memory; action stdout/stderr is ignored. No child output is logged or returned, and only exit success plus safe
  postconditions map to a closed adapter outcome. `watchJbcentralArtifact(onChange)` observes only that
  reviewed location and reports invalidation events for add, remove, and replacement; it handles a not-yet-
  existing extension directory by re-arming from the nearest existing parent, and an existence-only poll
  repairs dropped add/remove filesystem events. Each newly installed watch re-checks once: an artifact that
  appeared, or a deeper directory that now exists, while the watch was being moved emits no event for it, so
  the watcher invalidates or re-arms deeper right away instead of leaving it to the poll (a late poll hit
  re-ran the runtime rebuild after a first Connect had already settled). It never opens or fingerprints the
  generated file. The caller coalesces events and rechecks existence through the ordinary inspection API.

  **A directory event is not an artifact event.** `fs.watch` is per-directory, and the re-arm above means the
  watched directory is routinely an *ancestor* — when the artifact directory has not been created, the
  watcher may land on `~/.pi/agent`, pi's entire state directory. So invalidation is
  gated on the artifact itself: an event is forwarded only when it names the artifact entry inside the
  artifact's own directory, and named events from anywhere else (ancestor churn, a sibling extension) at most
  re-arm and re-check existence. Naming the entry — rather than stat-fingerprinting the file — is what keeps
  "replacement" observable without ever reading the generated artifact.

  **An event is classified against the watcher that emitted it, never the current one.** The watched
  directory is mutable state that re-arming changes, so a callback already queued by a watcher that has
  since been closed would otherwise be judged against its successor's directory — reading an ancestor's
  churn as an artifact replacement, or an artifact event as ancestor churn. Each `arm()` therefore binds its
  own directory and a monotonic generation into the callback it installs, and closing a handle retires that
  generation, so a superseded callback is dropped rather than reclassified.

  **An unnamed event is scoped, not uniformly trusted or dropped.** `fs.watch` may omit the filename, and a
  watcher error surfaces the same way, so `null` carries no information about *what* changed — only about
  where we were watching. On the artifact's own directory it is treated as a possible replacement: the handle
  is closed (it may be the dead watcher behind an error) and the caller is invalidated, because existence is
  unchanged for an in-place rewrite and the existence poll therefore cannot recover it. From an ancestor it
  falls back to existence only. That asymmetry is deliberate: trusting `null` from an ancestor would restore
  that livelock on any platform that omits filenames, while dropping it on the artifact directory would
  silently strand a stale Central runtime until restart.

  The cross-module liveness obligation and post-mortem live in [[central-integration]]; watcher mechanics are
  pinned by `packages/shared/src/jbcentral.test.ts`.

  The adapter deliberately has no migration path for the previous unpublished integration: it never reads or
  edits `models.json`, `auth.json`, backups, or any unrelated PI state.

  **Install guidance is per-OS and single-sourced:** `jbcentralInstall(platform)` returns the official host-OS
  plan carried to the card; a remote browser never guesses its own OS. **The server's `auth` module is the sole
  caller** and composes these host-local actions and watcher invalidations with `agent`'s runtime-generation
  seam.

## Get right (shellEnv)

- Runs **once at startup, before creating any `AgentSession`**.
- **Launch keys are snapshotted before any repair.** The first `resolveShellEnv()` call records the
  names already in `process.env` (same `Symbol.for` state, so bundled copies share it); `launchEnvKeys()`
  returns that set, or the current names when no repair ever ran. The stored host environment
  ([[submodule-server-environment]]) uses it so an explicit launch variable beats the stored record while
  a login-shell import or locale repair does not.
- **Async, one run per process, awaited before the first spawn.** `resolveShellEnv()` returns one
  promise cached on a `Symbol.for` global key, so every caller awaits that same run, even from a second
  bundled copy of the module (the desktop shell and its server bundle). A GUI launch pays for the login
  shell (~100 ms typical, seconds with nvm/conda), and a sync probe stalls the whole boot for it. The
  async probe lets a launcher overlap it with work that spawns nothing (bundle import, logging init) and
  await it before the first spawn.
  Gating each spawn site instead was rejected: the sites are many (git, PTY, editors, Central, pi tools,
  extensions), and a missed one silently gets the stripped PATH. The login-shell and `launchctl` probes
  run in parallel; the `launchctl` `SSH_AUTH_SOCK` applies only when the login-env import did not set it.
- **Output counts only up to its end marker.** The probe prints `LOGIN_ENV_END` after `env -0`, and output
  without it is a failed probe, so a cut-off read never applies a truncated `PATH` or silently drops
  variables. Bytes after the marker are drained and discarded until the shell exits, because an EXIT trap
  or logout file that writes more than the pipe buffer would otherwise block the shell until the deadline.
  Once the shell has exited with the marker read, the read is cancelled, so a background job that an rc
  file leaves holding the pipe cannot hold the run open. A 100ms bound after the exit only covers a shell
  that exits without the marker while such a job keeps the pipe open.
- **The deadline kills the whole probe.** The shell starts in its own process group, and at 5s the group
  gets SIGKILL: interactive zsh and bash ignore the default SIGTERM, and a hung rc command would outlive
  its shell.
- No-op on win32 (GUI processes already inherit the registry PATH). Elsewhere it **always** probes: spawn
  a login shell `[$SHELL||/bin/zsh, -l, -i, -c, <print LOGIN_ENV_MARKER>; env -0 && <print
  LOGIN_ENV_END>]` (retry without `-i` on non-zero exit) with PATH reset to the OS base dirs (so rc files
  compute their canonical PATH instead of layering onto whatever the launcher passed), 5s deadline, parse
  the `\0`-separated entries between the markers, then `mergePath(current, login)` — the login PATH,
  preceded by the current entries it lacks (an activated venv, `nix develop`, direnv) so a terminal
  launch keeps its explicit additions ahead. Never throws — on any failure it leaves PATH untouched.
- There is no "PATH already looks complete" short-circuit. One existed, keyed on user-dir markers, and
  `/usr/local/bin` was among them; it heads macOS `/etc/paths` and every Linux default PATH, so the probe
  never ran for Dock-launched hosts and every session lost Homebrew/bun (`command not found`, failing git
  hooks, stuck subagents). The one-time login-shell probe per app start is cheaper than guessing.

## Get right (jbcentral)

- **Detect + invoke Central by verified absolute path (`resolveJbcentralBin`), never by bare command.** Pass the live
  `process.env.PATH` to lookup and retain the official `~/.local/bin` fallback, because a long-running
  host must see a just-installed executable without restart. **The fallback names the file each OS's
  installer actually writes** — `air.exe` on Windows, `air` elsewhere (`install.ps1` installs
  `$HOME\.local\bin\air.exe`) — while the PATH lookup keeps the bare name, since `Bun.which` tries the
  Windows executable extensions itself and refuses extensionless files there. An extensionless fallback on
  Windows can never match a real install, which is precisely the case the fallback exists for: Central
  installed from the in-app guidance while the host is already running with a stale PATH. Its unit test
  pins the exact path, never an `exists` stub that answers true for everything.
- **`~` is `USERPROFILE` on Windows and `HOME` everywhere else** — read from the live env, per platform, with
  `homedir()` only as the fallback. This is the *same* home pi resolves for `getAgentDir()`, which is the
  whole point: the adapter and pi must name one artifact. Two rejected forms, both real bugs:
  `env.HOME ?? homedir()` (the original) silently loses on Windows, where `HOME` is ignored by pi but *is*
  set by Git Bash to an MSYS path — Central would be installed and configured and ThinkRail would report
  `absent`; and plain `homedir()` cannot be redirected in-process under Bun, which resolves it **once at
  startup** rather than per call (Node re-reads it), so the tests and e2e/smoke hosts that redirect a home
  would silently read the developer's real one. The platform is an injectable dependency (`platform`), so
  both branches are pinned by unit tests on any host OS.
- **Confidential-source-informed, public-surface-only.** Tracked artifacts contain only reviewed argv,
  compatibility bounds, the opaque path, typed outcomes, and independently authored fakes. Never copy or
  paraphrase Central source/output, and never read, parse, hash, snapshot, copy, log, upload, persist elsewhere,
  or serve the generated extension.
- **No standalone PI dependency.** Central writes global PI configuration; ThinkRail loads its path into the
  embedded PI runtime, including when `PI_CODING_AGENT_DIR` points elsewhere and no `pi` command exists.
  Watcher events are hints only: every rebuild re-inspects version + existence, and in-app actions explicitly
  request the same rebuild after their postcondition, so a dropped/coalesced filesystem event cannot lose a
  state transition.
- **Never return or throw raw child/loader data.** Adapter errors are closed codes with no free-form child
  text. Quota success carries only recurring `remaining` / `total` numbers; the caller may report generic
  guidance only.
- **No legacy migration.** This is the first supported native integration; the adapter never touches prior
  provider overrides or maintains backup/rollback machinery.

## Get right (freePort)

- Detect occupancy by **probing with a TCP connect**, not by catching a bind error: `Bun.serve` does not
  report `EADDRINUSE` for a busy `localhost` port on every platform (it can share the port via
  `SO_REUSEPORT`), so a bind-and-catch check is unreliable. A refused connection means free.
- `findFreePort` scans upward from `preferred` (predictable: `24242 → 24243 → …`) and falls back to an
  OS-assigned ephemeral port if the whole scan range is taken.
- Its answer is a snapshot: another process may bind the port before the caller does, and a later connect
  probe of an ephemeral-range port can self-connect. Callers bind promptly; tests never re-probe the result
  (that re-probe flaked under parallel package tests).
