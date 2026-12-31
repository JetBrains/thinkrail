---
id: submodule-server-workspaces
type: submodule-design
status: active
title: workspaces — git worktrees
parent: module-server
depends-on: [module-contracts]
tags: [public-surface-checked]
---

## Responsibility

A workspace is a `git worktree` on its own branch under the **managed-worktree root** — the anchor for files/git/terminals/
chats. The root is `<dataDir>/worktrees` unless the `worktreeDirectory` setting names another one for future
creations; existing worktrees never move. Its **display `name` is decoupled from its git `branch`**: `name` is a human-readable label
(Title Case, spaces) and `branch` is a kebab slug derived from it — they were once held equal, and still
coincide for the auto `workspace-N` placeholder, but a named workspace carries both distinctly.

Two kinds are **user-owned** — ThinkRail uses their cwd but never renames or reclaims them. Every project
carries **exactly one built-in Default workspace** (`kind: "default"`) whose `worktreePath` is the project
folder itself (git's *main working tree*) — the "just work in my project folder" anchor, ensured lazily,
**non-removable and non-renamable**. Any **existing worktree** the user explicitly attaches is recorded in
place as `kind: "external"` — outside the data dir, never created or mutated here.

A third kind is **ThinkRail-owned and never git**: a **chat without a project** (`kind: "chat"`) is its own
folder `<dataDir>/chats/<yyyy-mm-dd>-<short id>` (local date; the id extends on collision — no words from
the prompt, architecture Decision 8 stands) in the one built-in **Chats container** project
(`Project.kind: "chats"`, root `<dataDir>/chats`, slug `chats`, permanently untrusted, found or created by
kind with an opaque id, never closed). The record keeps the required wire fields with inert values
(`branch: ""`, `baseBranch: ""`, `name: "Chat"`, `renamed: true` so `set_title` names only the
conversation); `kind` is the only marker and every git consumer gates on it. `chats.ts` owns the container
and chat records: `ensureChatsContainer`, `createChatRecord`, `chatWorkspaces`, `getChatWorkspace`,
`markChatDeletionPending` (persisted before any destructive step so a crash leaves a visible
"deletion incomplete" chat, never a half-gone one), `recordChatContinuation` (the durable
`continuedTo: { projectId, workspaceId, sessionId }[]` link to the workspace a chat's summary went to —
it survives compaction of the transcript card), `dropChatRecord`, an in-memory chat-id cache for the
host's per-event push scoping (`isChatWorkspaceId` / `isChatsContainerId` — only this process writes the
store), and the refusal helpers (`assertNotChatsContainer`, `assertNotChatWorkspace`) the doors below use.
The session, the terminal and the teardown are composed in `host` (`host/chats.ts`): a chat owns exactly
one top-level session, a second one is a new chat, and deleting trashes the transcripts file by file, the
delegated conversations and then the folder (`trash` is not this module's dependency). Refused here: `renameWorkspace`, settle /
unsettle, `setWorkspaceDiffBase`, `forgetWorkspace` / `removeWorkspace` (delete the chat instead),
`workspaceDiffStats`; `reclaimWorktree`, `recordWorkspaceHead` and `setWorkspaceReview` are no-ops;
`listWorkspaces(container)` returns the chat rows without Default ensure, external refresh or diff stats;
`openProjectById` never hands the container to `createWorkspace` / `openExistingWorktree`, and a worktree
registered under the chats root is neither offered by `listExistingWorktrees` nor admitted by
`openExistingWorktree` (the projects barrel's reserved-root check, before any Git read).

A fourth kind of worktree is **ThinkRail-owned and hidden**: an **isolated subagent's worktree**
(`subagentWorktrees.ts`, below) — a detached checkout under `<dataDir>/isolated/<workspaceId>/<id>` that is
no workspace, never listed, never attachable, and removed when its changes are applied or discarded, its
chat deleted or its workspace archived.

## Isolated worktrees

`access: "isolated"` ([[module-pi-subagents]] Isolation) runs a subagent in its own git worktree whose
changes the user (or, by setting, the chat) applies afterwards (user-settled 2026-12-18, step 8 of the
editor design with its answers). This module owns the worktree, its records and every git step;
`host/subagentIsolation.ts` composes it with `agent`'s seam, so `agent` never imports this module.
Records live in `subagent-worktrees.json` (`persistence`' `SubagentWorktreeRecord`: ids, the chat at the
top of the tree (`rootSessionId`), the spawner, the child once bound, the role, the target worktree and its
common git dir, the worktree path, base and head commits and trees, the stats, conflicts and the
`unmarkable` ones, state, `appliedBy`, `applyDelta`, `worktreeRemoved`, `dependencies`).

- **Prepare** (`prepareSubagentWorktree`). Refused on git older than 2.40 (`GitTooOldError`) and when the
  workspace already keeps `limit` unapplied worktrees (`Refused: … Ask the user to apply or discard them; do
  not retry.`). The **base** is a snapshot of the target worktree — HEAD plus tracked edits and untracked,
  non-ignored files, the index untouched — committed on HEAD (`git`'s `snapshotCommit`); prepares that share
  a `baseKey` (one tool batch, or a best-of batch's candidates: the batch id) share one base (the latest 64
  keys). `git worktree add --detach` runs from the
  common git dir with hooks pointed at the empty hooks dir, so no `post-checkout` runs; the ref
  `refs/thinkrail/isolated/<id>` keeps the commits from gc and no branch is created. The worktree's
  `.thinkrail/context` is seeded self-ignoring, so an artifact the child writes there never rides an apply.
  Submodules are not checked out (as `worktree add` does), so a child's submodule changes are not captured;
  LFS files check out through the user's filters.
- **Dependencies.** The project's `isolatedCopyPaths` — seeded at the first prepare with the git-ignored
  `node_modules` folders down to 3 levels and the ignored `.env*` files of the target (walking past `.git`,
  `node_modules` and `.thinkrail`) — are copied **copy-on-write** (`cp -c -R` on macOS's APFS, `cp -R
  --reflink=always` on Linux, each within contracts' `ISOLATED_COPY_TIMEOUT_MS`), never symlinked, and never
  over something the checkout already has. When a
  copy fails (no copy-on-write, a file it cannot read) its partial copies are removed and the project's setup
  command runs in the worktree (the user's shell, `ISOLATED_SETUP_TIMEOUT_MS` = 15 minutes, 5 of silence —
  the deadlines the client's `SUBAGENT_LAUNCH_TIMEOUT_MS` covers; trusted projects only, the host
  passes `""` otherwise); without one, or when it fails, the record says `dependencies: "missing"`. Measured
  on this repository (1.2 GB, 75k files in the root `node_modules` plus 30 nested ones): see the step-8
  report.
- **Settle** (`settleSubagentWorktree`, at the end of each run): the worktree's snapshot committed on the
  base becomes the head (the ref moves to it), with `files` / `added` / `removed` against the base; state
  `ready`. When the snapshot, the ref or the stats fail (a git timeout), the run becomes `interrupted` — its
  worktree and any earlier head kept, so Discard and a resume (which snapshots again) work — and the settle
  throws `CodedError("ISOLATED_SETTLE_FAILED")`. `subagentWorktreeNote` is the spawner's note: `Changes are in its own worktree (5 files, +120
  −30), not in your workspace yet.`, `It changed no files in its own worktree.`, or that it is gone.
- **Apply** (`applySubagentWorktree(id, mode, by)`, serialized per target and per record): a fresh snapshot
  commit of the target, then `merge-tree` with the base as merge base. `apply` writes nothing on a conflict —
  state `conflict` with the files, and as `unmarkable` those Git cannot write markers into (`mergeCommits`:
  binary, modify/delete, links, file/directory, renames) — and otherwise writes the merged tree's difference
  from the snapshot into the target's working tree (`applyTreeDiff`: the index untouched). Right before
  writing the target is snapshotted again; a change since means one more merge, a second one
  `ISOLATED_TARGET_CHANGED`. `markers` writes a conflicting merge with its conflict markers — only when every
  conflicted file can hold them; otherwise it writes nothing and the run stays `conflict` with its worktree,
  so a best-of winner discards nothing. Apply records `applyDelta`: the snapshot it merged into and a commit
  of the tree it wrote (parents: that snapshot and the head), and the ref moves to that commit, keeping all
  three from gc. After an apply the worktree is removed (`worktreeRemoved`), the ref and record stay (state
  `applied`, `appliedBy` `user` | `agent`) until the chat is deleted, so **`undo`** can reverse exactly what
  Apply wrote (the written tree as base, the current workspace as ours, the pre-Apply snapshot as theirs),
  never a change the workspace already had — a conflict there (a later edit to a file Apply wrote) is
  refused — and the run is `ready` again (the ref back on the head; re-appliable from its commits, no longer
  resumable).
- **Discard** (`discardSubagentWorktree`) removes the worktree, the ref and the record; refused while the run
  works and for an applied run. `abandonSubagentWorktree` does the same for a child never created.
  `removeSubagentWorktrees({ workspaceId, rootSessionId? })` removes every state — the host calls it for a
  deleted chat and an archived workspace.
- **Restart** (`sweepSubagentWorktrees`, at boot): a run still `working` gets a head and becomes
  `interrupted` (still applicable); one still `preparing` is abandoned; a worktree that vanished without a
  head is `lost`, with a head it is `worktreeRemoved`; records of removed workspaces are removed; folders
  under the isolated root without a record are deleted; then every known repository runs `git worktree
  prune`.
- **Hidden.** `listExistingWorktrees` never offers a path under the isolated root and `openExistingWorktree`
  refuses one. Worktree and ref commands run against the common git dir, so a removed target worktree does
  not strand them.
- **States:** `preparing` → `working` → `ready` | `conflict` → `applied` | (record gone on discard);
  `interrupted` (a restart mid-run, or a settle that could not record the head), `lost`. A resume marks the record `working` again (`resumeSubagentWorktree`) while its
  worktree exists.

## Boundary

- **Owns:** **`previewRefPaths(project, ref, roots)`** — what a worktree cut from `ref` would hold at `roots`,
  without creating one, for the New Workspace dialog's skill/template preview. The ref resolves exactly as
  creation's start point does (a `<remote>/<branch>` through `refs/remotes/…`, never a same-named local
  branch; unsafe refs are refused), and only roots that exist at the commit are extracted. Extraction goes
  through a throwaway `GIT_INDEX_FILE` (`read-tree --prefix` per root + `checkout-index --prefix`), so the
  repo's own index and working tree are never touched, into `<dataDir>/cache/ref-previews/<projectId>/<sha>`,
  which is landed by atomic rename. It is keyed by commit, so it is immutable and a hit is free. The folder
  keeps an empty `.git` marker so pi's ancestor `.agents/skills` walk stops at the preview root, just as it
  stops at the project's git root. Concurrent requests for one commit share one extraction. A hit refreshes
  the folder's mtime; per project the 4 most recently used previews survive, and older ones and orphaned
  `.tmp-` staging folders are pruned only after 10 idle minutes, so a folder just handed to a reader is never
  deleted under it. Any failure answers `null` (logged), and the caller falls back to the current checkout.
  The root list is the caller's (host composes `agent`'s `PROJECT_SKILL_ROOTS` + `templates`'
  `PROJECT_TEMPLATE_ROOT`), so this module never learns what a skill is.
- **Worktree root.** The host injects `getConfig().worktreeDirectory` through `setWorktreeDirectoryResolver`
  (settings is not this module's dependency); an unset, blank or non-absolute value is `<dataDir>/worktrees`.
  Planning reads the root **once** and the creation record pins it, so a setting changed mid-creation affects
  only the next one, and Retry reuses the planned path. `managedWorktreeRoots()` is the default root plus the
  configured one, for consumers that place a cwd by root (host's extension session scope); a root configured
  earlier and changed since is not remembered. Because cleanup and removal delete folders under a root, a
  root is refused (`WORKSPACE_PATH_TAKEN`, or `CHATS_CONTAINER` for the Chats root) when `<root>/<slug>` lies
  in the reserved Chats root, inside a managed workspace (removal reclaims its folder, taking the nested
  checkouts with it), inside another creation's folder, or — for a **configured** root — inside a user's
  checkout: a project folder or an attached worktree. That last refusal keeps new checkouts out of folders
  the user works in, where they would show up as untracked content and could be deleted with it; it does not
  apply to the data-dir default, which a home-folder repository may legitimately contain. The checks run at
  planning, before any record exists, and again at `prepare` against the pinned root, so a retried or
  persisted creation is held to them before any Git or filesystem mutation. Paths are compared through
  their nearest existing ancestor's real path, so a symlinked spelling of a root does not escape the rules.
- **Owns:** `listExistingWorktrees(projectId)` (**async** — parses `git worktree list --porcelain -z` read
  through `gitAsync`, the same request-path-read rule `git/SPEC.md` states for `gitStatus`/`listCommits`:
  this is the Existing-Worktree dialog's populate call, so a slow/large registry must not freeze the host's
  event loop; each listed path is resolved, since git prints `C:/…` on Windows and the row's path becomes the
  stored `worktreePath` (architecture Decision 22); drop the project folder, prunable registrations, and every
  path already represented in ThinkRail — in-flight creation paths included; branch-backed rows are
  `available`, detached-HEAD ones `detached`),
  `openExistingWorktree(projectId, path)`
  (**async** for the same worktree-list read; revalidate against
  the Git registry at the mutation door, comparing canonicalized paths; same-project retries are
  idempotent, cross-project cwd reuse and a path still being created are rejected; persist + emit
  `created` with `kind: "external"`, a
  directory-basename display name, `renamed: true`, and the repo default as its initial review target —
  **no Git or checkout mutation**), a **managed create** — `startWorkspaceCreation` (below) or its
  start-and-await wrapper `createWorkspace` (**async**; off `baseRef` when given — branched with `worktree add
  --no-checkout -b` and populated by a separate `checkout`, never a detached
  remote checkout, and **`--no-track`**: a remote-tracking base would otherwise become the new branch's
  upstream (git's `autoSetupMerge` default), aiming the workspace terminal's `git push`/`git pull` at the
  *base* branch — the workspace branch's upstream is the user's to set on first push, never ours;
  off the repo `HEAD` otherwise; **remote-ref freshness is prefetched off this critical
  path** — the New-Workspace dialog `git.prefetch`es the base in the background, so create only `git
  fetch`es as a fallback when the local remote-tracking ref is missing entirely — that fallback runs
  via `gitAsync` (network must not block the event loop; bounding the wait and truncating the stderr are
  the runner's job, not this call site's) with the branch passed after `--`, and **a fallback fetch that does not land the ref
  fails the create**, naming the ref and carrying git's own stderr — including, when the remote simply
  never answered, the runner's own `timed out after <n>s …` in place of it. The configured remote is the
  longest matching prefix of the selected ref, because Git permits names such as `team/upstream`. The guard
  is the **ref**, not the exit code: a narrowed refspec (`remote add -t`, `--single-branch`, or an edited
  `remote.<name>.fetch`) can make `git fetch <name> -- <branch>` exit 0 without creating the expected
  `refs/remotes/<base>`, and keying off `!fetched.ok` let exactly that case fall through to the derived
  `fatal: invalid reference` this bullet claims to have removed. **The probe names
  `refs/remotes/<base>` in full**, exactly as `git`'s `prefetchBranch` does — a shorthand such as
  `origin/<b>` can also resolve a local branch literally named `origin/main`; the two sides of this race
  must ask about the same ref. **That full name is resolved to one commit OID, and the OID is what
  `worktree add` gets** — checking one ref and checking out another would leave Git's disambiguation to choose
  or reject the wrong object, and the OID is also what failure cleanup compares the new branch against.
  `baseBranch` still records the user-visible `<remote>/<branch>`. **The message splits on the same distinction**: a fetch that *failed* carries
  git's stderr, while a fetch that *succeeded* without landing the ref names the refspec instead — its
  stderr is a progress log (`* branch release -> FETCH_HEAD`), so pasting it after "Could not fetch"
  showed the user a successful fetch as the reason a fetch failed. It is the step that knows *why*
  the base is missing, and discarding its result left `worktree add` to report the derived `fatal: invalid
  reference: <remote>/<branch>` — or, when the fetch never returned at all, nothing until the client's
  request timeout (issue #209). The ref is **re-checked with `rev-parse` before throwing**: a concurrent `git.prefetch` may
  have landed it while the fetch was in flight, and a create that would have succeeded must not lose that race;
  `Workspace.baseBranch` records **creation provenance** — the ref the worktree was cut from, which never
  moves afterwards (what the diff is measured *against* is the separate, re-pointable `diffBase`; see
  `setWorkspaceDiffBase`); **branch names skip existing refs, worktree dirs, paths owned in the registry,
  and creation reservations.** Renaming frees the original branch name, but a registered workspace still
  owns its path even when the directory is missing (#1529). Managed creation takes one registry snapshot
  for allocation and applies the same per-path rule as the live creation guards (a path is **claimed** when
  it is or contains a workspace, a project or another creation's folder), and checks the root's
  `<root>/<slug>` folder once against the nesting rule below. A creation reserves its branch name from the first instant. Allocation
  lists heads once (`for-each-ref`, compared case-insensitively — a
  case-only twin is the same ref file on macOS/Windows) and stays synchronous so a name is reserved atomically
  (issue #1229: one `show-ref` per candidate blocked the event loop ~1 s at 100 `workspace-N` branches); path
  `<managed-worktree-root>/<project-slug>/<branch>` (**Worktree root** below); **seeds the per-workspace artifacts folder**
  (`WORKSPACE_CONTEXT_DIR`, with a self-ignoring `*` `.gitignore` — zero git footprint) in the
  new worktree, the home for temp docs and agent outputs ([[submodule-server-artifacts]]) that stay out of git yet remain
  scannable by the spec tools (the path convention lives in `@thinkrail/shared/paths`; see
  [[submodule-workflow-skills]]'s artifacts rules); a **user-supplied name is the display name** (casing +
  punctuation preserved via `toDisplayName`; the branch is derived from it) and **sets `renamed: true`** at
  create — the user already chose, so automatic naming never touches it; auto-`workspace-N` leaves it unset,
  where `name === branch`; **registration re-reads the registry after the checkout** and refuses a path a
  workspace or project already owns (`WORKSPACE_PATH_TAKEN`) — the pre-await snapshot is stale by then, and
  saving it would clobber a concurrent list's Default-ensure (same discipline as `renameWorkspace`'s re-load
  after its git subprocess)),
  **background creation** (`creations.ts` over the `creationRecords.ts` store; issue #874 — a sync
  `worktree add` of a large monorepo froze the host's only event loop for the whole checkout and outlived the
  client's 60s request): `startWorkspaceCreation(projectId, { name?, baseRef?, kickoff?, origin? })` plans the
  branch and path synchronously, persists a record in `workspace-creations.json` (`state: running`, `phase:
  preparing`, the full kickoff incl. images, the root it was planned under as a host-only `managedRoot` — a
  record from before the field is read as `<dataDir>/worktrees`, the only root that existed — and a host-only
  `origin: "agent"` for an agent's `start_workspace`, neither of which reaches the wire view) and returns its
  `WorkspaceCreation` view before any git runs. The job then
  (1) fetches a missing remote base, resolves the OID, and runs `worktree add --no-checkout` through `gitAsync`
  (no file writes, so it is quick), (2) moves to `phase: checking-out` and runs `git checkout --progress
  --no-recurse-submodules -f <branch> --` in the new worktree — the split exists because git reports checkout
  progress only with `--progress` (plain `worktree add` stays silent without a TTY), and a killed `worktree add`
  leaves its registration locked `initializing`. **The split must stay indistinguishable from plain
  `worktree add`**, which internally runs `reset --hard --no-recurse-submodules` and then `post-checkout <null
  oid> <new HEAD> 1`: the checkout therefore never recurses into submodules (with `submodule.recurse=true` a
  recursing checkout dies on the new worktree's missing `modules/` dir) and runs with hooks suppressed
  (`core.hooksPath` pointed at an empty dir under the data dir), after which `git`'s `gitRunHook` fires the
  user's `post-checkout` once with `<null oid> <baseOid> 1`, the arguments that let it detect a new worktree; a
  failing hook fails the create as it fails `worktree add`. The checkout runs under `LC_ALL=C`
  (git translates its progress label) and with `checkout.workers=0` unless the user configured
  `checkout.workers` (parallel checkout, ~2× on large trees). Progress (`Updating files` and `Filtering content:
  N% (x/y)`) is pushed at most every 250 ms, with a push still waiting on that throttle sent as soon as the
  checkout ends (so clients always see its last count, even for a checkout faster than one interval), and
  persisted only per 10% (the record can carry kickoff images), best-effort: a failing write or push is
  logged and never disturbs the checkout.
  **No overall deadline: the checkout and the hook run as long as they keep writing output; 10 minutes of
  silence (`idleTimeoutMs`) kills either as `WORKTREE_CHECKOUT_STALLED`.** Known limit: a single filter or
  hook that stays silent for longer (a huge LFS object) hits the same window on every retry; a configurable
  window is a follow-up. On success the
  record becomes the `Workspace` (same id) through `registerManagedWorkspace`, the injected **handoff**
  (`setWorkspaceCreationHandoff`, given the kickoff and the origin) runs, and the record is deleted with a
  `removed` event carrying the workspace plus the handoff's `sessionId` / `kickoffError`; the chat's model and
  effort the handoff also reports go only to the job's in-process caller. **On failure** (`WORKTREE_ADD_FAILED`,
  `WORKTREE_CHECKOUT_FAILED`, `WORKTREE_CHECKOUT_STALLED`, `WORKSPACE_PATH_TAKEN`; the message is git's
  stderr minus progress lines, for display only) the job cleans up **only what it provably created**. The
  ownership marker is the persisted `baseOid`, written only after the folder was confirmed absent, right
  before `worktree add`: a folder that appears at the reserved path earlier (e.g. during the fallback fetch)
  fails the create untouched, and a failed `worktree add` compare-and-deletes only the branch it may have
  made and drops the marker. With the marker, cleanup runs `worktree remove --force --force` (it also clears a
  missing or locked registration), removes a leftover directory (async, only once git no longer lists it and
  only when it is exactly `<managedRoot>/<slug>/<branch>` of the record's own pinned root — never under a root
  configured since, never the slug folder or deeper, never in the Chats root), then `update-ref -d refs/heads/<branch> <baseOid>`, which refuses a branch
  that moved. It reports whether nothing of ours remains (`clean`) and whether it removed anything; the record
  keeps `failed` with `cleanedUp: true` only when both hold, and keeps its marker — so Retry and Dismiss clean
  up again — whenever anything is left.
  **Cleanup never touches a folder ThinkRail has open** (`managedPathOwned`: the path is claimed, or lies inside
  a managed workspace or another creation), re-checked after every await before each destructive step, and the host's
  project-open door refuses a folder a creation still owns (`creationOwnsPath`), so nothing can adopt it
  mid-cleanup; a branch checked out in another worktree is left alone. **Host restart:** graceful shutdown
  aborts running jobs (`stopWorkspaceCreations`) and `interruptWorkspaceCreations` marks every leftover
  `running` record `interrupted` at start — never restarted on its own (the user decides). A record whose
  workspace already exists died mid-handoff: it stays, and `replayPendingHandoffs` (run by the host once its
  handoff is installed) hands it off again, so the held prompt is never silently lost — at worst, a crash
  between pi accepting the prompt and the record's deletion sends it twice. A record whose project is gone is
  dropped without git work. **Retry is cleanup plus a fresh run, never a resume in place**
  (`retryWorkspaceCreation`, for `interrupted` and `failed` alike): a killed checkout never writes the index, so
  re-running it in the half-written folder rewrites every file anyway (measured no faster than a fresh create),
  and an in-place resume would have to prove that a crashed host's detached git had exited before touching its
  `index.lock` — pid bookkeeping that cannot be made safe across reboots, pid reuse and Windows. A survivor
  instead fails safely: `worktree remove --force --force` cannot empty a folder git is still writing, cleanup
  reports not-done, and the record stays retryable. Retry refuses `WORKSPACE_PATH_TAKEN` (the folder is someone
  else's now). `dismissWorkspaceCreation` cleans up whatever the record still holds, drops it, and returns its
  full kickoff (Edit & retry prefills from it); an in-memory latch refuses a second dismiss or a retry while one
  runs. Projects resolve through `getProjects()`, so closing a
  project (a soft flag) never strands a creation.
  `createWorkspace` and **`createWorkspaceWithChat(projectId, opts, signal?)`** start a job and await it in
  process: a job that fails is discarded (the caller has the error), and the second returns the handoff's
  outcome. Its `signal` (Stop on `start_workspace`) aborts the job's git work and discards the record and
  anything the job cut, failing with `WorkspaceCreationStopped`; a cleanup that cannot finish (a folder
  git cannot remove) keeps the record, marked `interrupted` with its marker, so Retry and Dismiss clean up
  again, and the call fails saying what was left. Once the handoff runs the workspace is registered and
  the call completes regardless.
  `renameWorkspace` (**sync**; throws for Default/external before any Git read, then adopts the live managed
  branch like `syncWorkspaceBranch`, so it never acts on a stale stored branch;
  sets the sanitized, casing- and script-preserving display `name` and always
  sets `renamed: true`, so automatic naming never touches it again. **`opts.branch`** is the agent's English
  slug from `set_title`: when present, the branch becomes the slug's ASCII kebab form, clamped to 60 (the display name
  may be any script, so the branch is never derived from it), uniqued against refs + worktree dirs, and moved with
  `git branch -m`, while the **worktree dir never moves** (pi keys sessions and terminals/tabs by that exact
  cwd); a blank or sanitizes-to-nothing slug keeps the current branch. The move runs only when
  `branchMoveOwed(workspace, opts.by)` (not `renamed`, or `branchNamePending` equals the caller's
  `opts.by`) and only on the workspace's **own branch**: the branch the worktree was created on,
  derived as `basename(worktreePath)`. That is exact because the worktree dir is
  `<managed-worktree-root>/<slug>/<creation branch>` and never moves, ThinkRail branch names never contain `/`,
  and the only branch move gives a branch other than the basename. Otherwise the name is still set,
  `renamed: true` is still set, `branchNamePending = opts.by` (the naming chat's session id) records that
  the move is owed to that chat only, and
  the call returns `branchKept`: `"detached"` when `HEAD` is detached or unreadable (mid-rebase `-m` would
  corrupt the rebase's head-name), `"not-own"` when the worktree has a branch checked out outside ThinkRail.
  An own branch with a configured upstream is kept as `"published"`, including when a narrow fetch
  refspec or pruning leaves no tracking ref: the branch's `remote` and `merge` config still protect it.
  Otherwise an exact same-name remote-tracking ref on a configured remote counts only when its tip is
  the current branch tip or an ancestor of it. A fetched teammate branch or old squash branch with commits
  outside that history does not prevent naming. This is conservative local evidence, not proof of who
  pushed: a same-name ref at the shared base also counts, preserving a branch pushed before any own
  commit. The same rule keeps a reused name when an old same-name remote branch was merged with a
  merge commit and its tip remains in the new branch's history; if that remote branch has not been
  deleted, the next push continues it. A branch pushed without an upstream and later rewritten or
  advanced remotely cannot be identified reliably. No fetch or remote probe runs. In a partial clone (a promisor
  configured) the ancestry read passes `--no-lazy-fetch`; an ordinary clone omits the flag, so a Git older
  than 2.44, which rejects it, still reads the history there. An unsupported or failed read is unverified. Remote names containing `/` are supported; a remote branch
  with a different path but the same basename does not count. A failed metadata read
  keeps the branch as `"unverified"` while still setting the display name. Publication is final for naming:
  it clears `branchNamePending` instead of leaving an automatic move owed after a later unpublish/prune.
  An unverified read remains retryable by the same chat, like a detached or adopted branch.
  `renamed` locks only the display name: once `HEAD` is back on the own branch, a later call from the same
  chat with `opts.branch` moves it if its publication state is readable and it is still unpublished.
  Every call that does not temporarily keep a branch clears `branchNamePending`, so a
  manual rename cancels the owed move; a later chat never inherits it (its task would give a different slug,
  and the branch may already back a PR). `branchNamePending` is the one persisted naming field besides
  `renamed`. Returns `{ workspace, branchKept? }`. The branch-moving path
  re-points sibling records whose `baseBranch` or `diffBase` named the old branch, re-loads the registry
  after the Git subprocess so a concurrent removal is not resurrected, saves once, and emits `updated` for
  every changed record. Without `opts.branch` — the manual wire method — only the display label changes: `branch`,
  `worktreePath`, `baseBranch`, and `diffBase` stay untouched, no Git mutation runs, and one full-snapshot
  `updated` is emitted.
  **`name` and `branch` deliberately differ** after such a rename — the name is display-only and may repeat;
  the branch shown beneath it disambiguates (see [[submodule-web-panels]]). Unknown/default/external ids and
  invalid names still throw; callers decide presentation),
  `listWorkspaces(projectId, { includeDiffStats? })` (**async**; complete authoritative membership/order
  after Default ensure + user-owned folder-truth reconciliation — that sync prologue's load→mutate→save
  completes before the first await — managed rows adopt their live branch there too, one registry load and
  no Git spawn per row (`headBranchAt` reads the gitfile and `HEAD` from disk; only a reftable repo spawns
  Git), saved once; then the diff-stat badges resolve through `gitAsync`
  off the event loop (diff ranges never depend on `branch`), and **membership is re-read after the awaits** (the same stale-snapshot discipline
  as the writers): a workspace created while the badges resolved must appear in this response, because its
  `created` push may reach a client before this reply seeds that client's list, where a push into an
  unlisted project is deliberately not folded — a mid-flight row ships without stats until the next list.
  Cached stats attach to a fresh row **only when its diff-defining fields (`worktreePath`, `baseBranch`,
  `diffBase`) still match the snapshot they were computed from** — a `setDiffBase` landing while the
  badges resolved drops that row's badge the same way, never pairing the new ref with the old ref's
  totals. `workspaceDiffKey` is this identity's single public definition, shared with `reviews` so a
  review created across the same race retries against the new target instead of pinning the old one.
  Diff stats default **on** for compatibility, while `includeDiffStats: false` skips the per-workspace
  fan-out for cold navigation — an automatic reload on a shared host must not diff every worktree),
  `listWorkspaceRecords`
  (raw registry records without Default ensure, folder-truth reconciliation, or per-workspace git diffStats —
  for internal read-only paths like history scope mapping that must not block on git spawns) and its
  project-free sibling `listAllWorkspaceRecords` (every record, for host reads that must span workspaces
  without knowing which projects are open — the all-workspace `session.stateList` read),
  `workspaceDiffStats`, **`setWorkspaceSubagentsOverride(id, override)`** — persist `"on"` / `"off"`,
  or delete `Workspace.subagentsOverride` for `null` (inherit), then emit the authoritative full
  `workspace.updated` snapshot. It validates the closed value but never reads the global default or
  resolves effective agent policy; the host composes that across sibling boundaries;
  **`setWorkspaceSubagentMaxConcurrent(id, value | null)`** — the same contract for the numeric
  `Workspace.subagentMaxConcurrentOverride` (a `SUBAGENT_MAX_CONCURRENT` whole number, `null` deletes);
  **`setWorkspaceSubagentCeiling(id, patch)`** — the same contract field by field for
  `Workspace.subagentCeilingOverride`: a value must pass `isSubagentCeilingValue`, `null` deletes that
  field, an unknown key or invalid value rejects the whole patch unchanged, and an emptied override is
  removed;
  **`setWorkspaceDiffBase(id, ref | null)`** — re-point the ref this workspace's diff is
  measured against (`Workspace.diffBase`), `null` (or the creation base itself, which would be a redundant
  override) clearing it; persists + **broadcasts the updated record** so every client converges on the push,
  never optimistically (modelled exactly on `setWorkspaceSkillOverride`). Both **ref doors** — this one and
  `createWorkspace`'s `baseRef` — validate the ref's *shape* through the `git` module's `assertSafeRef`
  before it can reach a git argument (an option-shaped branch is reachable from any untrusted repo; see
  [[submodule-server-git]]). `createWorkspace` validates the **resolved** base *unconditionally*, not just a
  client-supplied one: with no base picked it comes from `rev-parse --abbrev-ref HEAD`, i.e. from the
  repository, and an untrusted checkout can have an option-shaped branch checked out (`git branch` refuses such
  a name, `symbolic-ref` does not) — both halves of the same door, closed by one check. **The two base meanings are two
  fields on purpose:** `baseBranch` = where the branch came from (for a user-owned workspace, whose
  provenance isn't ours to claim: the repo default as its *initial* review target, never labelled `from`),
  `diffBase` = what its review is measured
  against; collapsing them would make a re-pointed target lie about provenance (the `branch · from
  baseBranch` receipt). Every read of "the base" resolves through the `git` module, never inline —
  `diffStats` composes the git module's **branch-scope range** (`resolveDiffRange` +
  `changedFileArgs(…, "--shortstat")`), so the workspace aggregate measures exactly what the Changes panel
  shows (merge-base semantics included — upstream commits on the base never inflate it) and reaches git
  bracketed by `--end-of-options` … `--` like every other rev this app passes. `diffStats` yields **no stats at all** (logged) when git couldn't
  answer, rather than a fabricated `+0 −0` — a failed read must not paint a dirty worktree as clean; the
  `Workspace.diffStats` field is simply absent, and `workspaceDiffStats` rejects,
  `getWorkspace` (by-id lookup, throws on unknown — anchors a chat session's cwd),
  and the **archive** primitives, split so the fast record-drop
  and the slow git reclaim are separable (the host archives off the request's critical path):
  `forgetWorkspace(id)` (drop the persistence record, return the removed record or `null` — gone from
  `listWorkspaces` immediately), `reclaimWorktree(ws)` (the async slow half — `git worktree remove --force`,
  keeps the branch; asynchronous rm + `prune` if git fails, so reclamation never blocks the host's event
  loop; **refuses both user-owned kinds and,
  defense-in-depth, any record whose `worktreePath` resolves to the project folder** — the rm-fallback must
  never see the user's repo or an attached checkout, however a corrupt/hand-edited record got there), and
  `removeWorkspace(id)` (the awaited composition of the two, kept for callers/tests that want the whole
  archive in one call), and **`checkWorkspaceRemoval(ids)`** (async, four rows at a time: uncommitted
  files from `git status --porcelain`, untracked included (`null` when any index entry is assume-unchanged or
  skip-worktree, since those hide tracked edits from both status and `worktree remove`), and commits not on the push target — `null`
  unless HEAD is attached to the recorded branch (detached commits would be unreachable once the worktree
  and its reflog go) —
  `countPushDivergence`, else commits on no remote-tracking ref, `0` only when no remote is configured; for
  an origin whose push URL differs from its fetch URL, `countPushTargetDivergence` against the push target
  alone, `null` while that target lacks the branch or its tip is unavailable (a fetch-side ref or the local
  base's ancestry never clears a commit: a base cut from an unpushed local `main` contains the same
  unpublished commits as the branch); and `movable`, `false` when `git worktree move` would refuse the
  checkout for holding a submodule or being locked (`git worktree lock`, its `locked` file under the
  worktree's git dir) — git's own preconditions, read without moving anything: a `modules`
  directory under the worktree's git dir (`rev-parse --git-path modules`), or a gitlink in the index whose
  checkout has a `.git` (git also checks that this `.git` resolves, so the test errs toward keeping); an
  uninitialised gitlink moves fine, and an external checkout is never moved, so it is always `true`. One
  `ls-files --stage -v` read feeds both the index-flag and gitlink tests. Any git failure or unknown id is
  `null`, which callers treat as unsafe, never clean), and
  **`stageWorktreeRemoval(ws)`** (`git worktree move` to a sibling path, returning `restore()` — move back,
  checkout intact — and `discard()` — plain `git worktree remove`, so nothing is forced and there is no `rm`
  fallback; `discard` is `false` only while git still lists the staged checkout as live, not prunable (a refusal, such as a dirty
  checkout, deletes nothing; an unreadable list counts as one), and `true` once git has unregistered it, even
  when a file it could not unlink stopped the delete partway: that checkout cannot be moved back, so the
  leftover path is logged instead. `null` for Default, a record pointing at
  the project folder, or a failed move; an external workspace's checkout is never ours to delete, so its
  stage is a no-op). One per-workspace staging entry, raised synchronously before the first await, is both
  the path reservation (`listExistingWorktrees` hides the staged paths and `openExistingWorktree` rejects
  them) and the host's **removal fence**: **`assertWorkspaceAcceptsInput(id)`** throws `WORKSPACE_REMOVING`
  while it stands. A failed move or a successful `restore()` drops it; a successful `discard()` keeps it,
  because the archive follows, and `forgetWorkspace` drops it with the record. `restore()` refuses (`false`, checkout left at the staged path and logged) when the original path was recreated non-empty, since `git worktree move` would otherwise nest the checkout inside it).
- **Default workspace (`kind: "default"`):** exactly one per project. `listWorkspaces` **ensures** it
  — find-or-create by `projectId`+`kind` (id a plain `randomUUID`; the `kind` field is the marker,
  never an id convention), **collapsing duplicates** defensively if out-of-band state churn ever
  produced two — and returns it **pinned first**. The in-list ensure is a **deliberate CQS exception**:
  the query performs a registry write + lifecycle emit so that *any* caller self-heals out-of-band state
  churn (backfills projects opened before the feature; the e2e reset rewrites `workspaces.json` mid-run)
  — the write is to the app's registry under the data dir, never into the user's repo. No `git worktree
  add` (the folder already is the
  main working tree) and **no scratch-dir seeding at ensure** — merely listing a project must never
  write into the user's repo (see `ensureWorkspaceScratchDir`). Fields are folder-truth, refreshed at
  list time when drifted — **emitting `updated`** so every client's rail converges instead of one tab
  staying stale after a terminal `git checkout` (`renameWorkspace` uses the same channel for the same
  fields; the store's merge triggers no re-list, so there's no feedback loop): `branch` = the
  folder's current HEAD (`symbolic-ref --short`, unborn-safe; detached → literal `HEAD`), `baseBranch`
  = the repo's default branch via `git`'s `resolveDefaultBranch` (unborn-safe — its last fallback is
  `currentBranch`, so the literal `"HEAD"` never persists) — so Default's Changes measure like
  any workspace, degenerating to uncommitted work when the folder sits on the default branch itself.
  Drift is **not** only a list-time discovery: `syncWorkspaceBranch(workspaceId)` is the same
  re-sync **without** the diff-stat listing (an external workspace re-syncs only its `branch`, and an
  unreadable checkout is never persisted as a fake detached `HEAD`; nor is a git that timed out — a
  timeout is no answer, so the stored fields stay and only a warning is logged — unless the caller passes
  `{ strict: true }`, which rethrows instead (the `pr` push/PR/branch-action guards, which must not
  validate against a stale stored branch) — and an existing Default is returned as stored for the same reason.
  A managed workspace adopts the live symbolic `HEAD` via `headBranchAt` (a file read; only a reftable repo
  spawns `git symbolic-ref`, whose timeout keeps the stored branch, or rethrows under `strict`) — detached or
  unreadable keeps the stored branch — keeping `baseBranch` and the display name and dropping `review`; a
  rename never `git branch -m`s an adopted branch because it is not the own branch (see `renameWorkspace`),
  while `renamed` stays untouched so `set_title` can still name the workspace. Adoption never re-points
  siblings' `baseBranch`/`diffBase`: the old branch stays their base, and if it is gone they fail loudly rather
  than diff against an unrelated branch; unknown id / no drift → no save, no emit; returns nothing), which the
  host wires to `watch`'s **repo-metadata nudge** (host-mediated,
  `watch` has no `workspaces` edge — see [[submodule-server-watch]]). So a `git switch` in the Default
  workspace's terminal converges the rail, the top bar and the empty receipt live, instead of leaving
  them on the old branch until a manual project reload — including a switch that leaves the working tree
  byte-identical (`git switch -c`), which writes nothing outside `.git` (`gitStatus` reads its header branch live for
  the same reason — see [[submodule-server-git]]).
  First materialization emits `created` (idempotent for stores); a drift-free list emits nothing. Every
  ensure emit — `created`, `updated`, the collapse's `removed`s — happens **after** the save, matching
  the module's persist-then-publish order everywhere else. **Non-removable + non-renamable,
  enforced here, not just hidden in the UI:** `forgetWorkspace` and `renameWorkspace` **throw** on
  `kind: "default"` — forget would hand the archive teardown's `rm -rf` fallback the project folder,
  rename would `git branch -m` the user's real branch; the record carries `renamed: true` so
  `set_title` stays away as belt-and-suspenders.
- **Settled lifecycle facts (host-owned, never the partition itself).** The record carries `lastActiveAt`,
  `settledOverride` / `settledAt`, and the `review` snapshot described in [[module-contracts]]; which rows
  are live and which sit on the shelf is a *client* derivation over these facts plus session state, so
  this module never stores a "settled" boolean that could disagree with the rules. Writers:
  `recordWorkspaceActivity(id, at = now)` — stamps `lastActiveAt`, **clears any `settledOverride`** (an
  explicit park or pin is a statement about a quiet workspace; real work in it supersedes both), and
  **coalesces** writes to at most one per minute per workspace so a streaming agent does not rewrite
  `workspaces.json` per token — coalescing is only ever allowed when the skipped stamp could not change
  the partition: the clearing of an override is never coalesced away, and neither is a stamp on a row
  whose merged/closed review currently settles it (its previous stamp is not newer than the review's
  `changedAt`). Every observation also advances an in-memory high-water mark: if work lands while the
  stored review is still open and a later refresh first reveals that it had already merged, the review
  writer flushes that coalesced stamp in the same save, so learning the merge cannot put newer work on the
  shelf. `observedWorkspaceActivity(id)` reads that mark (`undefined` before any stamp this host lifetime),
  so a caller can tell a stamp the review writer later flushes from work that arrived after it looked;
  `backfillWorkspaceActivity(id, at)` — sets the stamp only when the record has none and touches
  no override (the upgrade path for records that predate the field); `recordWorkspaceHead(id)` — reads the
  record once (an out-of-band `workspaces.json` rewrite between two reads must not turn a removed
  workspace into a throw) and the worktree's `HEAD` sha and calls `recordWorkspaceActivity` when it differs from the last sha observed in
  this host lifetime (a HEAD move is the commit/pull/checkout proxy; the raw git-dir watcher fires on
  index refreshes too, which is why the sha, not the event, is the signal), with `seedWorkspaceHead(id)`
  observing HEAD **whenever a worktree watcher starts**: the first observation in a host lifetime seeds,
  while watcher recreation compares against the retained baseline and counts work performed while the
  watcher was absent. `settleWorkspace(id, questions?)` / `unsettleWorkspace(id)` — set `"settled"` / `"active"` with `settledAt`,
  retaining `settledQuestions` only for the lifetime of that specific manual settlement,
  **throw on `kind: "default"`** (the project folder is never shelved); `clearWorkspaceSettledOverride(id)` —
  drops only a `"settled"` override with its `settledAt`, leaving `lastActiveAt` and `"active"` pins untouched
  (no-op for unknown ids); `setWorkspaceReview(id, review |
  null, branch)` — persists the snapshot and emits `updated` only when it actually changed, so the periodic
  provider refresh is silent while nothing moves, and **only while the record is still on the branch the
  lookup was made for** — a provider answer is a fact about a branch, and an external worktree can be
  switched during the seconds a lookup takes; for the same reason every persisted branch transition drops
  the `review` snapshot — both folder-truth refresh (including a managed workspace adopting a branch
  checked out in a terminal) and the managed workspace's one-time branch rename — since a merged snapshot
  that outlived its branch would shelve the new branch and, being merged, never be refreshed passively. Every writer emits
  the full-snapshot `updated`.
  `createWorkspace` and `openExistingWorktree` stamp `lastActiveAt` at creation so a brand-new row is
  live by construction. **Migration:** the host backfills records without a stamp from the newest chat's
  file time, else the worktree's `.git` gitfile mtime (≈ `worktree add` time), else now — so after the
  upgrade a dormant backlog settles itself while anything with recent chats or an open PR stays live.
- **Initial-terminal provisioning is a durable host handshake.** Every workspace record first persisted by
  `createWorkspace`, `openExistingWorktree`, or Default ensure carries optional literal
  `initialTerminalPending: true`. `host` idempotently reserves the deterministic process-free terminal tab,
  then calls `completeInitialTerminalReservation(id)`, which clears the marker, persists, and publishes the
  updated workspace. Reservation failure leaves it pending for the host's boot/create recovery pass; success
  clears before any frontend placement. Only records created by the current code receive the marker; records
  without it are treated as complete and never backfilled, so an upgrade cannot resurrect a default terminal
  the user previously closed. No layout revision participates.
- **`ensureWorkspaceScratchDir(ws)`** — idempotent seed of the gitignored `WORKSPACE_CONTEXT_DIR`
  scratch dir (mkdir + self-ignoring `*` `.gitignore`, through `shared`'s `seedArtifactsDir`, which owns the
  hardening below; this function adds the missing-root check); the host calls it on **session create** for
  every workspace, so the Default workspace writes into the user's repo only when a chat actually
  starts there (worktree creation still seeds eagerly at create; this also self-heals a worktree
  whose scratch dir was deleted). Hardened, because in the Default workspace it runs against
  **repository-controlled content**: it **throws when the workspace root is missing** (an externally
  deleted worktree must fail the session loudly, not be resurrected as an empty non-git dir); it
  **refuses symlinked path components** (`lstat`, never followed — a malicious checkout can't redirect
  the seed outside the workspace); and the `.gitignore` write is **exclusive-create (`wx`) — only when
  the file is absent**: in the Default workspace that path is inside the user's own repo, where an
  existing (possibly tracked, possibly customized) file is theirs to keep. The leaf is `lstat`-checked
  first, so any entry already there, a (possibly dangling) symlink included, counts as present: POSIX
  `O_EXCL` refuses to follow a symlink, but Windows' exclusive create (`CREATE_NEW`) follows the reparse
  point and would write outside the checkout. Seeding fills the gap, never overwrites (pinned by
  regression tests, the symlink one wherever the host may create symlinks).
- **`resolveWorkspacePath(path)`** (**async**; the wire's `workspace.resolvePath`, v119) — the one answer to
  "which open workspace holds this absolute path" for any client holding a path from outside the app's own
  trees: desktop `thinkrail://` deep links now, terminal path links next, and they reuse it rather than
  match roots themselves. Stored roots keep their `path.resolve` spelling (architecture Decision 22), so a
  link spelled `/private/tmp/…` for a root stored as `/tmp/…`, or a real path a tool reports for a project
  opened through a symlinked folder, never matches as a string; the match is made on real paths instead.
  The target is `realpath`ed — when it does not exist, its nearest existing ancestor is and the rest is
  re-appended, so a missing file still names its workspace and the client reports the failed read — and so
  is each candidate root, once per call, all through `fs/promises`, so many workspaces never block the event
  loop; a root that fails `realpath` is skipped. Candidates are the records of every open project
  (`listProjects`: user-owned kinds and the Chats container's chats included, `deletionPending` excluded),
  plus the folder of an open repository project whose Default was never ensured, which `listWorkspaces`
  ensures only when it wins. Containment is a path prefix on the real root (never a same-prefix sibling);
  spellings that differ only in case match only when the root's file system folds case — realpath need not
  canonicalize case — probed by `stat`ing a case-swapped spelling of the root's deepest lettered component
  and comparing device and inode. The longest real root wins (a nested project or a worktree inside another
  folder over its parent); an exact tie keeps the first in open-project order. The answer is
  `{ workspaceId, projectId, relativePath }` with a POSIX `relativePath` under the real root, or `null` for a
  non-absolute path, any `..` segment (never followed), a path into `.git`, a root itself, or no containing
  open workspace. It reads no file and grants nothing: opening stays `fs.readFile`'s containment check.
  **`matchWorkspacePaths(paths)`** is the side-effect-free batch core both answers share: per path, in order,
  `{ project, workspace, relativePath }` (a `WorkspacePathOwner`; `workspace` is `null` for an open
  repository project whose Default was never ensured) or `null` under the same rules. A batch lists the
  candidates, `realpath`s each root and probes each root's case folding once, however many paths it holds.
  It never ensures, creates or provisions anything; `resolveWorkspacePath` is the one caller that ensures the
  Default it won. The terminal's link lookup (`terminal.resolvePaths`, composed by `host`) runs every path a
  printed candidate could mean through it and keeps only answers owned by the terminal's own workspace, so a
  deep link and a terminal link can never disagree about which workspace a path belongs to.
- **Lifecycle events:** every membership mutation — `createWorkspace` (`created`), `renameWorkspace`
  (`updated`, the agent's `set_title` included since it goes through it), `forgetWorkspace`
  (`removed`) — emits a `WorkspaceLifecycleEvent` through an **injected publisher** (`setWorkspacePublisher`,
  the same inversion `terminal`/`agent`/`auth` use; `null` in unit tests / the e2e reset → silent no-op).
  The module stays ignorant of WS channels: it emits a domain event (`created`/`updated` carry the record,
  `removed` carries `{ projectId, id }`) and the host maps `kind` → `workspace.*` channel. This makes the
  module the **single source of workspace lifecycle pushes** (the naming handler never pushes — rename
  self-publishes), so registry membership stays shared domain state across every client (architecture #9).
  Creations publish the same way through `setWorkspaceCreationPublisher` (`WorkspaceCreationEvent`:
  `changed` with the `WorkspaceCreation` view, `removed` with `WorkspaceCreationRemoved`); the host owns the
  handoff that turns a finished creation into a terminal and a chat, so this module never reaches `agent`.
- **Public surface (barrel):** `prepareSubagentWorktree`, `bindSubagentWorktree`,
  `settleSubagentWorktree`, `resumeSubagentWorktree`, `abandonSubagentWorktree`, `applySubagentWorktree`,
  `IsolatedApplyMode`, `discardSubagentWorktree`, `removeSubagentWorktrees`, `sweepSubagentWorktrees`,
  `subagentWorktreeOf`, `subagentWorktreeRecords`, `subagentWorktreeSummary`, `subagentWorktreeNote`,
  `createWorkspace`, `createWorkspaceWithChat`, `HandedOff`,
  `WorkspaceCreationStopped`, `startWorkspaceCreation`, `awaitWorkspaceCreation`,
  `listWorkspaceCreations`, `retryWorkspaceCreation`, `dismissWorkspaceCreation`,
  `interruptWorkspaceCreations`, `replayPendingHandoffs`, `stopWorkspaceCreations`,
  `setWorkspaceCreationHandoff`, `CreationHandoff`,
  `setWorkspaceCreationPublisher`, `WorkspaceCreationEvent`, `creationOwnsPath`, `listExistingWorktrees`,
  `openExistingWorktree`,
  `listWorkspaces`, `listWorkspaceRecords`, `listAllWorkspaceRecords`, `resolveWorkspacePath`, `previewRefPaths`,
  `matchWorkspacePaths`, `WorkspacePathOwner`, `forgetWorkspace`,
  `reclaimWorktree`, `removeWorkspace`, `checkWorkspaceRemoval`, `stageWorktreeRemoval`,
  `assertWorkspaceAcceptsInput`,
  `workspaceDiffStats`, `workspaceDiffKey`, `getWorkspace`, `renameWorkspace`, `syncWorkspaceBranch`, `branchMoveOwed`,
  `completeInitialTerminalReservation`, `ensureWorkspaceScratchDir`, `setWorkspacePublisher`,
  `WorkspaceLifecycleEvent`, `setWorkspaceDiffBase`, `setWorkspaceSkillOverride`,
  `setWorkspaceSubagentsOverride`, `setWorkspaceSubagentMaxConcurrent`, `setWorkspaceSubagentCeiling`,
  `recordWorkspaceActivity`,
  `observedWorkspaceActivity`, `backfillWorkspaceActivity`,
  `recordWorkspaceHead`, `seedWorkspaceHead`, `settleWorkspace`, `unsettleWorkspace`,
  `clearWorkspaceSettledOverride`, `setWorkspaceReview`,
  `managedWorktreeRoots`, `setWorktreeDirectoryResolver`,
  `chatsRoot`, `isUnderChatsRoot`, `isChatsContainer`, `isChatWorkspace`,
  `isChatsContainerId`, `isChatWorkspaceId`, `resetChatIdCache`, `ensureChatsContainer`,
  `createChatRecord`, `chatWorkspaces`, `getChatWorkspace`, `markChatDeletionPending`,
  `recordChatContinuation`, `dropChatRecord`, `setChatPublishers`, `assertNotChatsContainer`,
  `assertNotChatWorkspace`.
- **Allowed deps:** `projects` (repo lookup), `git` (the runner), `persistence`, `log`, `subprocess` (the
  isolated worktrees' copy-on-write copy and setup command); `contracts`;
  `@thinkrail/shared/artifactsDir` (the scratch-dir seeding), `@thinkrail/shared/codedError`; Node.
- **Forbidden:** `host`; reaching into another feature's internals (use its barrel).
