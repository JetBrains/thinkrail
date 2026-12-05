---
id: submodule-server-projects
type: submodule-design
status: active
title: projects — git repos as projects
parent: module-server
depends-on: [module-contracts]
tags: [public-surface-checked]
---

## Responsibility

Keep one stable registry of known git repositories, expose its open and recent views, and open/close a
project without breaking its workspace identity. For a folder that is not a repo yet, classify it and
bootstrap it into one so it can be opened.

## Boundary

- **Owns:** resolve every external project-folder input against the **host filesystem** before inspecting
  or mutating it: host-absolute paths pass, exact `~` and `~/…` (on Windows also `~\…`) expand against the host account, and every
  other relative path is rejected rather than interpreted against the host process cwd. The same resolved
  path feeds `openProject`, `inspectProjectPath`, `initProject`, and `createProject`, so their classifications and actions
  cannot disagree. It then validates a path is a repo (`git rev-parse --show-toplevel`; a non-repo rejects
  with the named `NOT_GIT` code), records the root in the host's resolved spelling (git prints `C:/…` on
  Windows; architecture Decision 22), dedupes by root,
  and assigns a stable unique readable `slug`; `getProjects` returns all known records with slug backfill,
  `listProjects` returns open records in the user's order (`compareProjectRank`), and `listRecentProjects`
  returns open + closed records by `lastOpened`, synchronously dropping only *closed* records whose folder the last completed check
  found definitively gone (missing, or no longer a directory). Open records are never checked, so a
  temporarily unmounted drive loses nothing; other filesystem errors do not prove deletion, and a record
  not yet checked stays listed. **`refreshRecentProjectFolders(budgetMs)`** re-stats closed records'
  folders asynchronously and resolves once they finish or the budget elapses; a still-pending check
  keeps running, and later refreshes join it instead of piling a second stat onto a hung mount. The
  filter is display-only: stored records are untouched. A persisted
  optional **`Project.closed: true`** is the entire membership state: absence means open, so existing
  records migrate as open. **`openProject`** finds a known root even when closed, clears `closed`, bumps
  `lastOpened`, preserves its id, persists, and publishes the full snapshot; a new or reopened project
  gets a `rank` above every open repository, so it lands on top, while reopening one already open pins
  its current rank, so an open never moves a project the user arranged.
  **`moveProject(id, targetId, "before" | "after")`** is the one order mutation, over open repositories
  only (the Chats container and closed records are unknown to it; self and no-op moves change nothing):
  the moved record takes the midpoint of its new neighbours' ranks (one rank past the edge at either
  end), so a move persists and publishes that one record; only when the neighbours leave no
  representable room (equal ranks, or a gap halved to nothing) are all open repositories renumbered,
  each changed record published. **`closeProject`** marks that
  same record closed and publishes it without deleting the project, repository, workspace records, or
  live runtimes. **`renameProject`** replaces only the display `name` (whitespace-collapsed, trimmed,
  1–100 chars) and publishes the record; the folder-derived `slug`, `path`, and id never change, so
  workspace paths and identity are unaffected and a reopen keeps the chosen name. **One cwd, one ThinkRail identity:** `openProject` rejects (named `ALREADY_OPEN`) a root already held as some
  workspace's `worktreePath` — pi keys chat transcripts by *directory*, so a second identity on an owned
  folder would serve that workspace's chats as its own and have them purged when either side is archived.
  Compared **canonically** (a managed worktree's stored path is composed, `--show-toplevel` answers
  symlink-resolved) and only **after** the reopen above, whose own Default workspace legitimately holds the
  project folder. The workspace-side half of the same door is `openExistingWorktree`
  ([[submodule-server-workspaces]]); reading the workspace records for it stays within the `persistence`
  dep — this module still never imports its sibling. `setProjectPublisher` is the host-injected push seam; this module never imports `host`.
  **`setProjectPathGuard(fn)`** is the host-injected veto on project folders: every door that adopts or writes
  a folder — `openProject` and `initProject` on the resolved path (after `~` expansion), `createProject` on
  the new folder and `inspectCloneDestination` on the clone target, each before anything is written — calls
  it, so the host can refuse a folder `workspaces` is still creating without this module importing it.
  It also owns **`inspectProjectPath`** (classify a path — `repo` / `initable` / `missing` /
  `notDirectory` — so the UI picks between opening, an init offer, or an error) and **`initProject`**
  (bootstrap a plain directory: `git init` + `git add -A` + an **allow-empty** initial commit — committing
  the folder's contents, or an empty commit when it is empty, so the repo gets a HEAD and `git worktree
  add` works; an already-a-repo path short-circuits to `openProject`; a missing / non-dir path rejects; a
  timed-out top-level probe rejects with `GIT_TIMEOUT` rather than classifying a slow repo as `initable`; a
  top-level probe git refuses with "dubious ownership" (e.g. a WSL share opened from Windows) rejects with
  git's stderr rather than offering `git init` inside what may be an existing repo; a
  timed-out `user.name`/`user.email` probe rejects rather than committing as ThinkRail; a failed
  init/add/commit rejects with git's stderr — a timed-out one with `GIT_TIMEOUT` — and removes `.git` only
  when this call created it). **The bootstrap's `init`, `add -A` and `commit` run through `gitAsync`, off
  the host event loop:** a synchronous `add` over a large folder froze the whole app for minutes (#1032),
  and a quit meanwhile left a process with no window, since shutdown runs on the same loop. `add` and
  `commit` take the index-writer deadline `INDEX_WRITE_TIMEOUT_MS` ([[submodule-server-git]]: 5 minutes,
  none on Windows, where a killed git leaves `index.lock`); an expired one is killed with its process group
  before the `.git` this call created is removed. The commit passes `-c maintenance.auto=false -c
  gc.auto=0`, so the first commit of a big tree cannot start an automatic `gc`/maintenance that outlasts
  it. The identity and top-level probes stay short synchronous reads. **A bootstrap reserves its folder**
  (keyed by canonical path) from before `git init` until its open — or, after a failure, its `.git` and
  folder cleanup — has finished, and releases it however it ends. An `initProject` or `createProject` of a
  reserved folder waits for it, then re-evaluates from scratch: it opens the finished repository, or
  bootstraps again (making the folder again) after a failure cleaned up. `openProject` stays synchronous for
  its many callers, so for a reserved folder — or a path git resolves to one — it rejects with
  `PROJECT_BOOTSTRAPPING` instead. Nothing can adopt, or commit into, a repository that a failing bootstrap
  is about to delete.
  **`createProject(parentPath, name)`** is the start-from-nothing path: `name` must be one plain folder
  name (no separators, not `.`/`..`), the resolved parent is created when missing, the target folder is
  made — an existing **empty** folder is reused, a non-empty one or a file rejects — and then gets the same
  bootstrap as `initProject`, run in that folder even when it sits inside an enclosing repository (a
  dotfiles repo in `~` must not swallow the new project); a failed bootstrap or open removes the folder
  this call made only while it is still empty (anything written into it meanwhile survives), and always the
  `.git` it added. An optional display name — what the user typed, before slugging — is passed through to
  `openProject` and becomes the project name (whitespace-collapsed, trimmed) in the one record it publishes,
  so creation emits a single project event rather than a folder-named one followed by a rename.
  The commit supplies a **fallback `user.name`/`user.email` only for a field git has none configured for**,
  so a real global identity is never overridden. ("Does the project have specs?" is **not** computed here
  — `host` answers the lazy `project.hasSpecs` query via `spec.projectHasSpecs`, keeping this module free
  of any spec dependency.) Project records also own the persisted project-level skill-admission state:
  trust is granted explicitly and revocably; the grant snapshots the currently discovered project aliases
  as acknowledged so later arrivals remain pending; and disabled skill/group sets form the project baseline
  beneath any workspace override. The host composes discovery with these mutation operations; this module
  stores no skill catalog and imports no agent code. Project records also carry the pi-level trust state
  `piResourceTrust` (trust for the project's native `.pi/` resources — settings, extensions, skills,
  prompts, themes, `SYSTEM.md`, subagent definitions — distinct from the alias-skill grant). A newly added
  project starts `untrusted`, or `granted` when pi itself already trusts its path; that answer arrives
  through the host-injected `setPiTrustSeed` (this module imports no pi code). There is **no
  grandfathering**: a record that predates the field is left as stored and reads as untrusted, so a project
  added before pi-level trust existed asks once through the trust notice instead of keeping code-running
  resources nobody consented to (user decision, PR #690 review). pi-level trust never enables MCP by itself:
  the record also carries `mcpApprovals` (repo-defined MCP server name → fingerprint of the whole original
  project-file entry), `mcpOverrides` (per-project enablement/exposure of user-level servers, kept out of
  the tracked `.pi/mcp.json`) and `mcpToolGrants` (per server, the "Always allow" tools and the `target` of
  the entry they were granted for — out of the repository so it can never ship pre-granted).
  `grantProjectMcpTool(id, name, target, tool)` appends a tool, starting the list over when `target`
  changed; `revokeProjectMcpTool` drops one and removes the server, then the field, once empty. Both store
  server names as own properties, so a server named `__proto__` is just a name. `setProjectMcpOverride` synchronously merges only supplied fields into the
  latest stored override, so overlapping enablement and exposure patches do not lose each other. An empty
  patch is a no-op; `null` clears the override. It rejects non-boolean enablement and exposure outside
  `deferred`, `direct`, `hidden` before persistence. `setProjectTrust(id, trusted, acknowledged?,
  { resources? })` keeps the two grants separate because they consent to different things: pi-level
  resources include code (extensions, settings packages), so only a surface that names them asks for them.
  `trusted: true` sets the alias grant and sets `piResourceTrust: "granted"` only with `resources: true`,
  leaving it untouched otherwise; `trusted: false` revokes both. A trust change persists and publishes the
  record, so every client shows the persisted trust even when the host request that made it then fails
  (an open chat could not reload).
## Project groups

**Working context (v136).** `openProjectGroupContext(groupId)` materializes one `kind: "group"`
context in the existing project store, identified by the membership id and rooted at its verified
folder. It is excluded from repository selection and never carries membership itself. Reopening reuses
its trust and sessions. A group root that is itself Git still has a separate ordinary repository member;
opening that repository never returns its group context. Removing a group closes its working context
without removing its files, workspace or sessions.

A **project group** is several repositories imported together from one folder; it is membership data on
ordinary project records, not a second registry. `Project.projectGroup` (`{ id, name, root, path }`) is
written by `setProjectGroupMembership(id, membership | null)`, which persists and publishes the record like
every other project mutation, so `project.updated` carries it.

- **`scanProjectGroup(path, options?)`** resolves the input like every other door (`~` expansion, absolute
  only) and realpaths it. A folder is a candidate when it holds a real `.git` directory, a `.git` symlink
  to a git directory (the `repo` tool links each project's `.git` into `.repo/projects/…`), or a gitfile
  that is neither a submodule (`…/modules/…`) nor a linked worktree (`…/worktrees/…`) — gitfiles into a
  `.repo/` store (`repo init --worktree`) always count. The root itself is included when it qualifies —
  usually it does not: a group folder is typically a plain folder (`repo`/`west` style), which is
  first-class, and neither scan nor import ever writes to it. **`repo` fast path:** a root
  `.repo/project.list` seeds the result with every listed project that holds a `.git` (relative paths
  only; `..`, hidden and over-deep entries are dropped); the walk below still runs for ad-hoc clones the
  manifest does not list. **Walk:** plain folders are read breadth-first (16 at a time) with async fs
  reads. A repository's tracked tree is never walked: `git ls-files -z --others --directory` (untracked
  *and* ignored, wholly untracked folders collapsed) names the folders its index does not track, and only
  those are walked on, so repositories nested in `vendor/`, ignored or untracked folders are still found.
  That enumeration is deferred until every plain folder is done, so one huge repository never starves its
  siblings; when git cannot answer, the repository's folders are read like plain ones, still deferred.
  The walk never follows symlinks, never enters hidden folders (so `.git`, `.repo` and `.worktrees` too) or
  `node_modules`, `bower_components`, `dist`, `build`, `out`, `target`, `coverage`, `venv`,
  `__pycache__`. `vendor/` is walked: a repository kept there is usually a deliberate member, and the
  confirm step can drop one that is not. It stops at depth `PROJECT_GROUP_SCAN_DEPTH` (10) silently and at
  50 000 directories read, `PROJECT_GROUP_MAX_REPOSITORIES` (500) or 20 s with `truncated: true`. Results
  are `/`-separated root-relative paths, shallow-first. The last scan of each root is kept for 10 minutes
  so an import can reuse it.
- **`importProjectGroup({ root, paths, name? })`** checks the paths against the root's last scan (at most
  10 minutes old; otherwise, or when a path is missing from it, a fresh scan) and refuses (`RANGE_INVALID`)
  a path the scan does not find, so a client cannot name an arbitrary folder. Each kept path is opened through
  `openProject` (path guard and `ALREADY_OPEN` unchanged), must resolve to that exact repository root, and
  gets the membership; a per-path failure lands in `failed` and does not undo the others. Re-importing the
  same root reuses its group id and adds members; a given name renames the whole group, so every member
  (including ones this import did not touch) carries the same name. A re-scan of an imported root offers
  the group's current name. A project belongs to at most one group (the latest import wins). Import grants
  no trust.
- **`projectGroupMembers(id)`** lists the other open members, shallow-first — the host's default Issue
  repository selection reads it. **`projectGroupProjects(groupId)`** lists a group's open members,
  shallow-first — the group home's reads and fetch walk it.
- **`removeProjectGroup({ groupId, close })`** dissolves a group: every member record, open or closed,
  loses its membership (`setProjectGroupMembership(id, null)`), and with `close` each open member is also
  closed through `closeProject`. It changes project records only — never a folder, repository,
  worktree or workspace record — and an unknown group (no record carries it) throws.

Submodules (gitlinks) are out of scope.

## The reserved Chats root

Chats without a project keep their folders under `<dataDir>/chats` ([[submodule-server-workspaces]]),
which is never a repository. **One policy refuses it at every door** that would make a project or
workspace of a folder — `inspectProjectPath`, `openProject`, `initProject`, `createProject`,
`inspectCloneDestination` (so `cloneProject` refuses before it reserves a folder or Git downloads
anything) and, through this barrel, `workspaces`' existing-worktree admission: `assertOutsideChatsRoot`
throws `CHATS_CONTAINER` before any filesystem or Git side effect. Containment is persistence's
`landsInChatsRoot` — the lexical check plus canonical containment, the nearest existing ancestor of the
path and of the root each resolved through `realpath`, so an alias spelling (`/tmp` for `/private/tmp`,
a symlink, a folder that does not exist yet) cannot slip past. The check only answers; the path the door
records keeps its resolved spelling (architecture Decision 22).

## Repository cloning

`inspectCloneDestination` returns the validated absolute destination for the UI preview without reserving
it; clone repeats that check before claiming the folder. `cloneProject` accepts a repository URL, host parent path, one folder name and optional positive integer
history depth. HTTP(S), SSH, Git, SCP-style SSH and local `file:` URLs are accepted; remote helpers,
embedded passwords, HTTP userinfo, query strings, fragments and backslashes are rejected. Backslashes
are ambiguous between the web URL parser and Git, so validation never accepts one spelling while Git
executes another. Git uses the host's existing
credential helpers and SSH configuration; no credentials are collected by ThinkRail. A missing parent is
created by the clone (as `createProject` does), never by the preview: `inspectCloneDestination` answers the
would-be path for it, so a default projects folder that does not exist yet previews cleanly; an existing
parent that is not a directory rejects. Every existing destination (including an empty directory or symlink) rejects.
An exclusive mkdir reserves the destination before Git starts. Failures and cancellation clean only that
reservation, checking its filesystem identity before deletion; a replacement entry is never removed.
Clone is asynchronous, has a 30-minute deadline, and cancellation waits for process teardown before
cleanup. Successful cloning is followed by `openProject`; an opening failure preserves the checkout for
recovery. No agent starts and no trust is granted implicitly.

`startProjectClone` / `cancelProjectClone` pair a client-owned operation id with an AbortController only
while the request is active. Cancellation is owner-scoped and idempotent, and the original clone response
reports cancellation only after cleanup. Socket reconnect uses host request replay, not a new operation.
Git diagnostics are redacted before truncation: user-configured URL rewrites can introduce credentials,
and truncating first can separate a secret suffix from the URL prefix needed to recognize it.
Every host-worded clone refusal carries its `WsErrorReasons` reason (and the embedded path as `params`)
beside the unchanged English message, as does `openProject`'s `NOT_GIT`, so the client words it in its
language ([[module-contracts]]); Git's own clone failure and the cleanup failure carry none.

- **Public surface (barrel):** `cloneProject`, `validateCloneUrl`, `inspectCloneDestination`, `startProjectClone`, `cancelProjectClone`, `openProject`, `listProjects`, `listRecentProjects`,
  `assertOutsideChatsRoot`,
  `refreshRecentProjectFolders`, `closeProject`, `renameProject`, `moveProject`,
  `getProjects`, `setProjectPublisher`, `setProjectPathGuard`, `resolveProjectPath`, `inspectProjectPath`, `initProject`, `createProject`, `setProjectTrust`,
  `setProjectSkillEnabled`, `setProjectGroupEnabled`, `acknowledgeProjectSkills`,
  `approveProjectMcpServer`, `setProjectMcpOverride`, `grantProjectMcpTool`, `revokeProjectMcpTool`,
  `setPiTrustSeed`, `setProjectGroupMembership`, `scanProjectGroup`, `importProjectGroup`,
  `projectGroupMembers`, `projectGroupProjects`, `openProjectGroupContext`, `removeProjectGroup`, `PROJECT_GROUP_SCAN_DEPTH`,
  `ProjectGroupScanOptions`.
- **Allowed deps:** `persistence`; the `git` sub-module (shared `git()` runner, which now owns the
  environment its children spawn under — this module passes none); `contracts` (`Project`, `ProjectPathStatus`);
  `shared/codedError` (the named open and bootstrap failures); Node/Bun.
- **Forbidden:** `host`; sibling features other than `git` (`workspaces` depends on `projects`, never the
  reverse).
