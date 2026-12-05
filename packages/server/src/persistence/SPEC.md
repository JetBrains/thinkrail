---
id: submodule-server-persistence
type: submodule-design
status: active
title: persistence — JSON app state
parent: module-server
depends-on: [module-contracts]
---

## Responsibility

Group owner records (`Project.kind: "group"`) and their `Workspace.kind: "group"` records partition
into `group-contexts.json` (version 1), alongside the existing stores. Reads merge these contexts into
the domain lists; writes preserve the other half of that document. Repository JSON never contains
them, so an older host cannot mistake a group folder for a repository. Malformed or newer group stores
fail closed on writes, preserving the original file.

Durable host state—projects, workspaces, cross-frontend app config, terminal catalogs, session completion receipts, installation identity, and server-only acquisition state—as JSON under the data dir, plus the one way a feature watches a user-filled data folder (`locales`, `themes`, `fonts`). Current workbench frame and workspace placement are frontend-local and have no host persistence.

## Boundary

- **Owns:** `dataDir()` (`THINKRAIL_DATA_DIR` — a supported, documented override that relocates all app state, also used for dev/e2e isolation; blank counts as unset and a leading `~` is the home directory — else this fork's own `~/.oh-my-thinkrail`, never upstream's `~/.thinkrail`, so fork and installed builds keep separate state; always resolved to an absolute path — a relative override would otherwise land managed worktrees in two places: `mkdirSync` resolves it against the host's cwd, `git -C <project>` against the project); project/workspace/config load-save operations and fieldwise validation over `DEFAULT_CONFIG` while preserving unknown top-level extension fields; versioned atomic `session-lifecycle.json` (latest observed settled completion + explicit-cancel run id), `session-receipts.json` (first-install baseline complete + session→handled completion id) and `turns.json` (per-workspace agent-run change sets, owned by `turns`); server-only `installation.json` (`{ id, appInstalled?: true }`) and campaign-only `attribution.json`; `repeat-hints.json` (`{ muted: { fingerprint, shingles }[] }` — the repeat hint's muted and already-saved prompts as hashes only, never words, newest kept up to `REPEAT_HINT_MUTED_LIMIT`; `loadRepeatHintMuted` / `saveRepeatHintMuted`); the structural load/save of `environment.json` (`loadHostEnvironment` / `saveHostEnvironment`, atomic, mode `0600`, semantics owned by [[submodule-server-environment]]). The non-rotating install UUID never crosses the wire.
- **Data folders:** `listDataFolder` (sorted, dot-files skipped, filtered by the owner), `fileStatSignature`, and
  `watchDataFolder`, the once-a-second folder-signature poll [[submodule-server-locales]] explains: it creates
  the folder once at start (reporting a failure to the owner), nudges once per changed listing, and never
  re-creates the folder. The owners keep their parsing and their own file rules.
- **Chats store:** the Chats container (`Project.kind: "chats"`) and chat workspaces (`Workspace.kind: "chat"`)
  live in a separate **`chats.json`** (`PersistedChats` v1, written atomically). `loadProjects` /
  `loadWorkspaces` merge it in; `saveProjects` / `saveWorkspaces` **partition on save by kind** for both
  legacy files, so every writer that rewrites `projects.json` / `workspaces.json` wholesale (activity
  stamps, slug backfill, review stamps…) keeps a chat or container record out of them — an older host
  (the CLI is the supported rollback artifact) never sees a chat and its reclaim path can never `rm -rf`
  a chat folder. The store is **schema-validated** (the container's and every chat's required fields,
  each chat in that container, ids unique). Only a file that is not JSON, or is not a valid version-1
  store and names no newer version, is set aside as `.corrupt-<epoch>`: it loads as empty and chat writes
  are refused until restart. A store whose integer `version` is newer is **left untouched** (an older
  host must not destroy a newer host's chats): it loads as empty and refuses writes. Any other read
  failure (`EBUSY`, `EPERM`, a directory in its place) renames nothing and is not remembered — that load
  answers empty and refuses writes, the next one reads again. `chatsStoreProblem()` names which
  (`set-aside` / `newer` / `unreadable`, or `null`), and `workspaces` turns it into
  `CHATS_STORE_UNAVAILABLE`. The parsed store is **cached** while `chats.json` keeps the identity
  (inode, size, mtime) it was read or written at — a write replaces the cache, an outside change or a
  deleted file is read again — and every load hands out a copy. A partitioning save builds only on that
  cached store, never on a fresh read, so a save after a failed load cannot overwrite the chats the load
  missed; the legacy files keep saving either way. `chatsRoot()`
  (`<dataDir>/chats`) names the reserved folder: `isUnderChatsRoot()` is the lexical test for spellings
  ThinkRail stored or pi recorded, `landsInChatsRoot()` the door policy for a path someone typed or picked
  (lexical, or canonical through the nearest existing ancestors — [[submodule-server-projects]]).
- **Public surface (barrel):** `dataDir`, `chatsRoot`, `isUnderChatsRoot`, `landsInChatsRoot`, `loadChats`, `chatsStoreProblem` (+ `ChatsStoreProblem`),
  `isChatsContainer`, `isChatWorkspace`, `PersistedChats`, `CHATS_FILE_VERSION`, the data-folder helpers above, project/workspace/config and terminal-catalog load-save operations, session receipt load-save operations, `ensureInstallation()` returning only `{ id }`, narrow install/browser claim operations, and strict acquisition read/save. Initial ID creation publishes a complete sibling temp via atomic no-overwrite hard link and rereads a concurrent winner; malformed existing records are preserved. An exclusive install-claim marker elects one packaged host across processes. The complete installation JSON is atomically replaced; caught replacement failures remove the marker and temp for retry, while a crash after claiming may consume the event without emission. Legacy installed records remain claimed.
- **Browser attempt:** `attribution.json` exclusively creates its first `{ browserClaimAttempted: true }` marker with `wx`. Redeem atomically replaces it with strict first/last touch fields (bounded UTM values, referrer class, timestamp, and policy version); failed network or replacement work leaves the attempt terminal. Retention is 30 days after `last_touch`: expired or invalid records become terminal. The persisted schema rejects claim/verifier/challenge/URL, journey/bridge IDs, IP, and user agent. Other state has no cross-process lock.
- **Allowed deps:** `contracts` (`Project`, `Workspace`, `AppConfig`, `HostEnvironment`, `LayoutPreset`, `DEFAULT_CONFIG`,
  `isTerminalWindowsShell`); Node `fs`/`os`/`path`.
- **Forbidden:** importing feature siblings or `host`; deriving session state; storing transcript content, cached running/input state, or local activation; combining lifecycle metadata with read receipts; persisting a current frame/view, selection/focus, or frontend-surface identity; reading alternate config keys or old schemas; or reading, rewriting, or deleting old host layout snapshots.

Project and workspace loads return `Project.path` / `Workspace.worktreePath` in the host's resolved spelling
(architecture Decision 22). A record stored in another spelling — git's `C:/…`, an unresolved segment, a
file an older host wrote — heals on read and is persisted by the next save of that file; loads never write
a record, and a value that is not absolute on this host stays as stored. Saves do not normalize: the producers resolve
at their own doors, so an object a create call returns never differs from what it stored.

Every JSON save is a complete-copy replacement: write a sibling temp file, fsync it, rename it over the
target. A crash, power loss, or full disk mid-save therefore leaves the previous file whole, never an
empty or torn one. A rename replaces the file's inode, so the replacement carries the permissions
explicitly instead of inheriting the process umask: an existing file keeps its exact mode, a new file is
owner-only (`0600`), and `environment.json` is always `0600`. Otherwise one launch under a looser umask
could turn a private `terminals.json`, which holds recorded shell output, world-readable. The registry and
config loads (`projects`, `workspaces`, `workspace-creations`, `terminals`, `config`, `environment`) tell a
missing file (its empty default) apart from an unreadable one: an I/O error, a parse failure, or the wrong
top-level shape (array vs object) renames the file to `<file>.corrupt-<epoch-ms>` (best effort) and loads
the empty default (`DEFAULT_CONFIG` for config). The next save then cannot overwrite the only copy of the
user's projects and workspaces; the set-aside file is the diagnosis, since `persistence` sits below `log`.
Shape checks stop at the top level, and record-level validation stays with each loader. `chats.json` keeps
the stricter store rules above.

Session metadata writes are complete-copy temp-file replacements. Lifecycle persists only facts a transcript
cannot prove—`agent_settled` outcome and explicit Stop—keyed to the active run/completion ids; stale records
never apply to a newer turn. Loads report each file as loaded, missing, or set aside. Unless both files
load, the owner runs one pre-serving baseline of existing completion ids so history does not light up;
unresolved input is never baselined. An unreadable file (I/O, parse, or schema failure) never blocks host
startup: it is renamed to `<file>.corrupt-<epoch-ms>` for diagnosis (best effort) and treated as missing, so
the re-baseline marks existing completions read. Trading possibly-unseen attention for a bootable host is
deliberate: a v0.2.0-nightly.16 host refused to start on a bad `session-receipts.json` until the user deleted
it. Write failures stay conservative: they may resurface or retain attention but never record unseen work as
read.

Analytics config preserves a saved boolean preference and a valid `analyticsConsentConfirmed` boolean
independently; absent/malformed values default false. A preference-only write never implies completion.
Settings owns initial preference priming and preference-plus-confirmation writes.

Every config save stamps `configVersion` (currently `1`); load strips it, so it never reaches `AppConfig`
or the wire. A config without it was written before version 1, and version 1's one step loads its stored
question panel height 60 (the old default) as 70 ([[submodule-server-settings]]); the next save stamps the
version, so a 60 chosen later stays. A later value migration bumps the version and adds its own step. A
newer host's higher version is not kept: this host stamps its own.

An absent `otherAgentSkills` defaults by install age: `true` in a stored config that lacks it, since only a host
from before the switch writes one (it loaded other agents' skills, #1210), and `false` with no readable config.
Every config this host saves carries the field, so the default never flips later; an old install that never
saved a config gets the new default.

Config validation normalizes `disabledSubagents` like `disabledExtensions`: absent/non-array → `[]`, malformed entries dropped, non-blank names deduped, unknown names retained.

The font fields normalize through the contracts' `normalizeFontSettings`, each to its own default; an absent or
malformed `terminalFontSize` loads as `null` (follow the code size). That field is additive, so no config
version step: an older host that loads a newer config keeps it as an unknown extension field and saves it back.

Config validation normalizes the closed theme mode plus complete opaque system pair, the closed
composer-growth preference, the closed Windows terminal-shell preference (invalid/absent →
`DEFAULT_CONFIG.terminalWindowsShell`), the question panel height (whole `40–100` percent), chat/file line
widths plus their pane-bound switches, and the
JetBrains quota boolean + whole `1–3600` second cadence over their defaults, and the `keybindings` map
(chords failing `isKeybindingChord` dropped, an entry left with none dropped, unknown ids and stored `[]`
kept); it accepts only the current bounded
`customLayoutPresets` catalog as synchronized layout data. Current/default preset ids, group limits, and
chat message order are not config fields; retired config shapes are stripped rather than upgraded or
preserved as extensions. Historical `layouts/` files remain untouched and inert.

## Group store adapter

`groupContexts.ts` privately owns the version-1 group document validation and partitioning.
The persistence facade supplies lazy data-dir reads and its existing atomic writer, and only
composes the returned lists with repository/Chats stores. No filesystem format or migration changes.
Group saves preserve the document's other half; malformed or newer stores refuse partitioning
before any ordinary project/workspace write. No feature module imports this private adapter.
