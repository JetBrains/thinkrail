---
id: submodule-server-git
type: submodule-design
status: active
title: git — runner + worktree status/diff
parent: module-server
depends-on: [module-contracts]
tags: [public-surface-checked]
---

## Responsibility

Git plumbing: the low-level `git` runner (sync + async) plus a worktree's changed files and diffs over a
**diff scope**, that scope's single definition (the range resolver), a project repo's branch list for the
branch pickers, the workspace branch's own commit list, and a background prefetch that warms a remote base
ref off the workspace-create critical path.

## Boundary

Untracked-file listings for `gitStatus` and `gitUncommittedPaths`, and the untracked half of
`snapshotWorktree`'s turn snapshots, exclude `.DS_Store` at every path depth in addition to Git's
standard ignore rules. Finder metadata must not flood changed-file
views or TODO work windows when a repository has no matching ignore rule. Tracked edits and staged
additions remain visible; the host never rewrites the user's repository or global ignore configuration.

- **Owns:** `git(cwd, args)` (spawn git *sync*, capture trimmed stdout/stderr + ok; `opts.raw` keeps
  decoded stdout untrimmed) and its module-internal `gitBytes(cwd, args, opts?)` twin (sync,
  byte-preserving, retained for `reviews`' synchronous snapshot pass). **Every sync call has a deadline**
  (`opts.timeoutMs`, default 10s): a sync spawn holds the host's single event loop for as long as git
  runs, so an unbounded one turned a hung git (a stuck fsmonitor, a dead network mount, a held lock) into
  a frozen host. On expiry git gets `SIGTERM` (so it removes its `.lock` files; a `SIGKILL` would leave
  `index.lock` and lock the repo for every later write) and the call **throws** (see below), with the same
  `timed out after <n>s — …` wording as the async runners; the rest of git's process group is
  then killed, so hooks, filters and credential helpers do not outlive it. `worktree remove` and whole-tree
  reads (`gitUncommittedPaths`' tracked diff and untracked listing) pass **`SLOW_GIT_TIMEOUT_MS`** (5 minutes)
  instead, so a large but healthy repository still finishes. Index writers (`gitCommitPaths`' add and commit,
  and through `gitAsync` the initial `add -A` + `commit` of `projects`' bootstrap) pass
  **`INDEX_WRITE_TIMEOUT_MS`**: the same 5 minutes, but `null` (no deadline) on Windows, where the timeout
  kill is `TerminateProcess` and git cannot remove `index.lock`; an async caller spells that `null` as an
  unbounded `timeoutMs`. `renameWorkspace`'s `branch -m` also passes `null`: a kill between deleting the old ref and
  creating the new one leaves the worktree without a branch, and nothing here can recover it. Known gap: a Windows read that refreshes the index (`status`, `diff`) and hits its deadline
  can still leave `index.lock` behind. **A timeout is not an answer, so sync git throws on it by default,** and the async range, commit-list and
  divergence reads raise the same error through `throwOnTimeout`:
  `git`/`gitBytes` throw a **`GitTimeoutError`** (`CodedError("GIT_TIMEOUT")`, so error tracking tells a
  hung git apart without message text) worded `Could not <opts.action>: timed out …` (default action
  `run git <subcommand>`; `opts.consequence` appends a sentence). Most sync callers read `!ok` or empty
  output as a fact ("no remotes", "identity unset", "unborn HEAD"); a killed git returning that would make
  them create a workspace from a local decoy ref, push with the wrong SSH command, or commit as ThinkRail.
  **`opts.onTimeout: "return"`** opts out and returns `ok: false`, `failure: "timeout"` — only for a caller
  that must act on the timeout itself or for which any failure is a soft skip: `gitCommitPaths`' staging
  and commit (they must restore the index or inspect HEAD first), `readBlobAt` (optional review context),
  `workspaces`' `recordWorkspaceHead` (a background activity sample), `renameWorkspace`'s publication
  inspection (keeps the branch and reports an unverified state while setting the label), and `reclaimWorktree`'s
  `worktree remove` / `prune` (cleanup that falls back to `rm` + prune). The async runners still return the
  timeout; their fact readers pass it through **`throwOnTimeout(result, action, consequence?)`**. `setSyncGitTimeoutForTests(ms)` shortens the 10s default so hang tests finish
  fast; `undefined` restores it. `gitAsync(cwd, args, opts?)` and
  **`gitAsyncBytes(cwd, args, opts?)`** are the bounded async twins over `subprocess.runBounded`; the latter
  preserves stdout as `Uint8Array`, while stderr remains decoded diagnostics. They keep network-bound ops
  like `fetch`, **request-path historical reads** and `projects`' repository bootstrap off the event loop:
  this module owns only the
  git-shaped 55s budget and stalled/stderr wording, never child-lifetime mechanics. `opts.env` lets a
  caller run prompt-free with its own environment and pins blob diagnostics to English; the captured runners'
  optional `opts.redactStderr` transforms diagnostics before any truncation or timeout wording (clone uses
  it for credential-bearing URL rewrites). `opts.network`
  marks fetch/push solely so a no-output timeout can name the remote. `gitAsync` alone also passes
  `opts.idleTimeoutMs` (a silence deadline that output resets) and `opts.onStderr` (live stderr chunks)
  through to the runner — the shape of `workspaces`' long `checkout --progress`, which may run for hours but
  must not hang silently. **`gitRunHook(cwd, hook, args,
  opts?)`** runs a repository hook the way git itself would: `git hook run --ignore-missing`, so
  `core.hooksPath` and git's hook environment apply. Git older than 2.36 has no `hook` command; a
  `git hook -h` probe under `LC_ALL=C` recognises it by the untranslated `'hook' is not a git command`, and only
  then is the executable script that `rev-parse --git-path hooks/<hook>` names run directly through the same
  bounded runner (with the caller's deadlines). **A timeout keeps whatever git wrote
  before the kill**: the runner drains continuously, so on
  expiry its `err` already holds the real diagnosis — a publickey rejection, a proxy's refusal, `remote:`
  progress proving a large transfer was simply still running. When git wrote *nothing*, an explicitly
  networked operation gets the conditional ssh-key hint; a local `diff`/`log`/ref read gets only the
  observed fact that git did not exit — never a fabricated remote cause. Both async runners carry
  `failure: "timeout" | "launch" | "aborted"` for execution failures; a normal nonzero Git exit carries no
  execution failure, so semantic probes can distinguish "ref absent" from "Git never answered".
  Both accept `opts.signal` and delegate cancellation to `runBounded`: pre-cancellation launches nothing,
  and in-flight cancellation returns only after the direct child has exited. Cancelled results preserve
  captured stdout (with the usual text/raw or bytes handling), prefix bounded stderr with an explicit
  `git operation cancelled` diagnosis, and never report a timeout or SSH hint. `gitAsyncStream` does not
  accept this option; its consumers cancel the stdout stream. The
  reads take that same 55s default (`opts.timeoutMs` overrides it): a local read that has to be *bounded*
  at all is a wedged git, and every one of them was unbounded before it moved off the loop;
  **`remoteTrackingRef(ref, remotes)`** → `refs/remotes/<ref>` when the ref begins with one of the
  repository's configured remote names (`remoteNameOf`, fed by `listRemotes`), else `null` — **the one
  place that spelling is built**, so the probe below and `workspaces`' `worktree add` cannot drift apart.
  Matching chooses the longest remote prefix because Git permits `/` in a remote name (`team/upstream`);
  first-component parsing would fetch the wrong remote. Remote-ness is decided against the actual remote
  list, never the string's shape: `upstream/main` and a local `feature/main` are the same shape. So
  `listBranches` enumerates all of `refs/remotes` (every symbolic alias, including each remote's `HEAD`, is
  skipped) and reads `git remote` in the same async fan-out to attach authoritative ownership as optional
  `BranchList.remoteGroups`. An ownership-read failure rejects the catalog rather than making the browser
  guess; a tracking ref with no configured owner is retained under a `null` group. `prefetchBranch` fetches
  from whichever configured remote the ref names, and `workspaces` fetches and checks out that same
  fully-qualified tracking ref.
  **`resolveDefaultBranch` keeps its sync spawn budget** — it is called by every Default-workspace
  `folderTruth`, so a spare spawn is shared-event-loop time every workspace listing pays. Origin's HEAD
  stays a lone `symbolic-ref` (the only read that sees it while dangling), followed by one `for-each-ref`
  over full `refs/remotes/…` names. Only refs whose full name ends in `/HEAD` may supply another remote's
  default; arbitrary symbolic aliases are ignored, and the exact full-name check for
  `refs/remotes/origin/main` cannot be confused by a local branch literally named `origin/main`. A dangling
  non-origin HEAD remains invisible to `for-each-ref` and degrades to the existing guess. Its
  reach is **creation only**, and `resolveDiffRange` is the named survivor: `diffBaseRef` hands git the
  `origin/<b>` shorthand recorded in `baseBranch`, so in the very setup create now guards against — a local
  branch literally named `origin/main` — the worktree is cut from `refs/remotes/origin/main` while the diff
  is measured against the decoy. Left alone because `diffBase` is separately user-settable and may name any
  ref, so qualifying it is a change to what a *pinned* base means, not a spelling fix;
  **`remoteRefOid(repoPath, ref)`** → the oid `refs/remotes/<ref>` resolves to, or `null` — **the one way
  to ask whether a remote-tracking ref is present**, shared by `prefetchBranch` (which compares oids to
  report `moved`) and `workspaces`' create fallback. It
  gates on `isSafeRef` rather than the remote list, because whether the tracking ref *resolves* is the
  whole of what it answers and such a ref outlives the remote's configuration. It
  probes the **full** `refs/remotes/` path behind
  `--end-of-options`: the `origin/<b>` shorthand goes through git's disambiguation and can resolve to a
  tag or a local branch of that name, so the call sites would have raced over different objects. "One way"
  is literal — no caller re-spells the `rev-parse` by hand;
  **`nonInteractiveGitEnv(base = process.env)`** — the default environment both runners spawn under (`git`'s options are only
  `raw` and `timeoutMs`; `gitAsync` alone accepts an `opts.env` override, e.g. `pr`'s non-interactive push, which layers its
  own SSH batch-mode settings): the supplied environment plus `GIT_TERMINAL_PROMPT=0` and
  `GCM_INTERACTIVE=never`. Git's terminal-prompt switch does not disable Git Credential Manager's GUI
  authentication or account picker; the GCM-specific switch makes background fetches fail when login
  would require interaction instead of opening repeated dialogs. `never` is recognized by both legacy
  and current GCM. Cached credential lookup remains enabled, inherited interactive flags are overridden,
  and the caller's environment is not mutated. It reads no config and rewrites none of the user's SSH setup;
  interactive commands the user runs in a terminal retain that terminal's own environment;
  **Request-path reads run through `gitAsync`** — `resolveDiffRange` (its `resolvedOriginalOid` too),
  `gitStatus` (its live branch too), `gitDiffFile`, `listCommits`,
  `listBranches`, `prefetchBranch`, `countPushDivergence`, the host's branch-status `published` probe
  (`remoteRefOidAsync`, the async spelling of `remoteRefOid`) and the workspace badge fan-out are async, so a
  multi-spawn read can never freeze the host's single cooperative event loop (profiled at 119–246ms of
  frozen loop per `workspace.list` before the migration). The sync runner stays for **writers** (their
  load→mutate→save atomicity depends on not interleaving — `gitCommitPaths`' index snapshot/restore, the
  short `workspaces` writers; a workspace's creation is the exception, because its checkout can take
  minutes: it runs entirely through `gitAsync` as a persisted background job, see
  [[submodule-server-workspaces]]) and for **micro-plumbing leaf helpers** shared with those writers
  (`currentBranch`/`tryCurrentBranch`/`resolveDefaultBranch`/`resolveCommitOid`/`readBlobAt`/`gitHeadSha`
  — single fast local ref reads), plus `gitUncommittedPaths`, the deliberate lifecycle exception that
  snapshots a TODO work window before the agent can continue past its `in_progress` tool end;
  **`snapshotWorktree(worktreePath)`** → the tree oid of the worktree as git sees it right now (tracked
  edits and untracked files, ignored files and untracked `.DS_Store` excluded: `add -u` stages tracked
  paths, then `add -A` with a `:(exclude,glob)**/.DS_Store` pathspec adds the rest), written through a scratch copy of the index under
  `GIT_INDEX_FILE` so the user's real index, `HEAD`, and reflog never move — the `turns` module's
  before/after fence around an agent run; it returns `null` instead of throwing because a missed
  snapshot only costs a receipt. A file git cannot read is skipped, not fatal: `add --ignore-errors`
  still exits 1 after writing everything else, so only a `fatal:` or a timeout/launch failure voids it;
  **the scope→range resolver** — `resolveDiffRange(ws, scope?)` → `Promise<DiffRange>` (async — and
  deliberately kept the *single* implementation: its `reviews` consumers went async with it rather than
  keeping a drift-prone sync twin) — **the one definition of what
  a `GitDiffScope` means** (`branch`: `git diff <merge-base(base, HEAD)>` + untracked, sides = **fork
  point** ↔ worktree — what the workspace changed *since diverging*, so a base that advanced underneath it
  (a fetch moving `origin/main`, upstream work landing) never surfaces as phantom changes; while the base
  hasn't diverged the merge-base *is* its tip, and a normal nonzero `merge-base` (missing base, unrelated
  histories) falls back to the raw ref, keeping the old error surfaces — and keeping the
  file list ancestry-consistent with `listCommits`' `base..HEAD`; an **unborn `HEAD`** whose base names no
  commit (and `uncommitted` on one) diffs from the empty tree instead, add-style like a root commit; a
  timeout or launch failure throws
  instead of impersonating that semantic outcome. The same distinction keeps a timed-out commit probe
  from becoming `UNKNOWN_COMMIT`, and a timed-out parent probe from becoming a root commit;
  `uncommitted`: `git diff HEAD` + untracked, sides = `HEAD` ↔ worktree; `commit`: `git diff <sha>^ <sha>`, no
  untracked, both sides from history — a **root** commit degrades to `git show --format=` with an empty
  original, the same add-style degradation an absent path already gets; `pinned`: `git diff <oid>` +
  untracked, sides = the given immutable commit ↔ worktree — the review sidebar's base-side
  navigation, validated exactly like a `commit` sha, same `UNKNOWN_COMMIT` rejection; `turn`: `git diff
  <baseTree> <headTree>`, no untracked, both sides the **tree** snapshots the `turns` module took around
  one agent run — each oid shape-checked and verified as `^{tree}`, a pruned snapshot rejected with the
  same `UNKNOWN_COMMIT` so the client resets the scope the same way; `isolated`: the same tree-to-tree read
  over an isolated subagent's base and latest snapshot, which live in the repository's shared object store
  and are kept from gc by `workspaces`' `refs/thinkrail/isolated/*`). Both reads build their argv from it
  through `changedFileArgs(range, mode)`, so the file list and a file's two sides can never disagree on the
  range — and that argv brackets its revs on **both** sides: **`--end-of-options`** ahead of them (no ref can be
  re-parsed as a git option) and a trailing **`--`** after them (a rev that also names a path on disk — a branch
  called `docs` — is read as a rev instead of failing the command as an "ambiguous argument"). A **failed**
  `git diff`, untracked `ls-files`, or `git show` **throws**; only Git's explicit path-absent diagnostics
  produce an empty file side, so a broken read is never reported as no changes or as an add/delete. A
  `commit` scope's `sha` is validated **twice** — shape (hex-oid regex, so a crafted value can never
  reach a git argument as an option or a path) then existence (`rev-parse --verify`, whose full oid is what is
  then used) — and a vanished commit throws a **`CodedError("UNKNOWN_COMMIT")`** (`@thinkrail/shared/codedError`),
  which the host puts on the wire as `WsResponse.errorCode` and the client turns into "reset the scope, with a
  toast" — *only* for that named failure, never for a timeout or an unnamed host failure;
  **`isSafeRef(ref)` / `assertSafeRef(ref)`** — the shape check every **user/repo-supplied ref** passes at its
  mutation door (`workspaces`' `createWorkspace` base — the **resolved** one, including the value read off the
  repo's own `HEAD` — + `setWorkspaceDiffBase` target). The rule set is `git check-ref-format`'s, reproduced
  in-process (no spawn on a validation path): non-empty, no leading `-`, no whitespace/control chars, no `..`,
  no revision metacharacters (`~ ^ : ? * [ \`), no `@{` and no bare `@`, no empty path component, no component
  starting with `.`, no `.lock` suffix, no trailing `.` or `/`. A name git itself refuses is never one we accept
  — and, symmetrically, **no length cap**: `check-ref-format` has none, so a long hierarchical branch the repo
  really has (and `for-each-ref` really lists) stays selectable; length is not a safety property, and the real
  limits (filesystem component cap, argv size) fail loudly as a read error instead of "malformed". The threat is an **untrusted
  repository**, not a malicious client: `git update-ref` accepts a name like `refs/heads/--output=x` (only the
  `git branch` porcelain refuses it), `listBranches` reads refs with `for-each-ref`, so an option-shaped
  branch reaches the picker of any repo the user opens — and browsing someone's repo is the product's job;
  **`diffBaseRef(ws)`** — `diffBase ?? baseBranch`, the single collapse of a workspace's two base meanings
  (creation provenance vs review target), consumed by the resolver and `listCommits` (the `workspaces`
  module's `diffStats` reaches it *through* the resolver — see Get right);
  **`resolveCommitOid(worktreePath, ref)`** — the full commit oid a ref names right now, or `null`. The one
  place a symbolic ref is FROZEN, and every caller that must still mean the same thing later goes through
  it: the review's `baseSha`, a base-side comment's `baseRef`. A scope's
  `originalRef` is not already immutable (`uncommitted` is the literal `HEAD`; a `branch` scope degrades to
  the raw base ref when `merge-base` fails), so storing one verbatim lets the content move under whoever
  stored it. A `DiffRange` carries that frozen form as **`resolvedOriginalOid`** (frozen through
  `resolveCommitOid`, `null` when the original side has no commit — a root commit, an unborn `HEAD`, a base ref that
  no longer resolves): a caller that must read the *same* original side twice — the `changes` module's
  load→verify→write pass, the host's immutable `/blob` URL — addresses it by oid rather than by a ref
  whose meaning a commit can change mid-request;
  `gitStatus(workspaceId, scope?)` — changed files over the range plus untracked (only when the range ends at
  the worktree), with tracked statuses and per-file `added`/`removed` line counts read together through
  one `--raw --numstat -z` diff per range. Both NUL-delimited sections resolve a rename or copy to its
  destination path; binary changes retain their status and omit counts. Untracked files count their whole
  content as added only when `fs.classifyBytes` agrees it is text; an untracked symlink counts its
  target-path bytes, read with `readlink` and charged to the budget, without following the target,
  matching the diff. Invalid UTF-8, NUL-bearing, and
  magic-typed untracked files omit counts exactly as their `ResourceMeta` does) for the Changes tree's `+/−` badges.
  Untracked files are read asynchronously in 64 KiB chunks, at most 2MB each and 32MB per call in path
  order, plus one overflow byte to detect growth after the size check. The total budget charges bytes
  actually read, including files that grow past a cap; files past either cap omit their count, so a
  worktree full of unignored output cannot stall the read;
  `gitDiffFile(workspaceId, path, scope?)` → `{ original, modified, originalOid, meta: { original, modified } }` — `originalOid` is the range's resolved immutable start (or `null`) and both
  sides of one file's change for the center diff tab (`original` = the file at the range's start ref, raw,
  empty when absent there —
  untracked/added, a renamed file's new path, or a root commit — degrading to an add-style diff; `modified` =
  the worktree file (empty when deleted) for a range ending there, else the commit's own tree; the path is
  checked through `fs.resolveWorktreeEntry` against lexical escapes, `.git`, and escaping parent links.
  A worktree symlink contributes its target-path bytes, just like Git's symlink blob, without reading
  the target; dangling, looping and directory links therefore remain readable changes. Regular files
  still pass `fs.resolveWorktreeFile` before their contents are read. That read is
  `readWorktreeEntryBytes` (absent, or replaced by a directory that is not a submodule checkout → `null`),
  which Git-scoped review anchors reuse so they hash the bytes the diff shows. A historical side does not
  follow the current leaf; it uses bounded async `git cat-file blob` with deterministic English
  diagnostics. Only Git's explicit path-absent result, or a tree confirmed by `cat-file -t`
  (`treeIsAbsent`, which only the diff passes), becomes an empty side. Commits, gitlinks, ordinary nonzero
  failures, timeouts and launch failures all throw.) **Both sides are read as BYTES and carry a
  `ResourceMeta`** (`fs.resourceMeta` — sha-256, byte length, textness, sniffed mime): a side is decoded
  only when it is text, so a byte-only side travels as `""` plus its metadata and the client fetches the
  bytes over the host's `/files`/`/blob` routes instead of rendering replacement characters. Commit-scope
  sides are read concurrently through `gitAsyncBytes`, retaining byte identity without blocking the event
  loop or spawning a second decoded read; **`gitUncommittedPaths(workspaceId)`** → the synchronous
  tracked + untracked path set reserved for the TODO baseline boundary above, read with NUL delimiters and
  raw output so legal leading/trailing whitespace (or newlines) in a filename is identity, never trim.
  Before the first commit, its tracked comparison uses the repository format's empty tree, matching the
  uncommitted diff scope, so TODO work windows can capture their baseline in an unborn repository;
  `gitStatus` uses the same NUL-safe path treatment for its tracked/untracked rows; **`listCommits(workspaceId)`** → `{ commits: GitCommit[] }` —
  `git log <diff base>..HEAD`, newest first and capped, one `--format` line per commit whose fields are separated
  by a **NUL byte** and read at **fixed arity** (the leading four positionally, everything after them joined back
  as the subject). NUL is the one byte the repository-controlled text cannot smuggle in: an author ident carries
  neither NUL nor newline, so no crafted `%an` can shift `%cI` or truncate itself, and a `%s` that carried one
  would land in the tail anyway. (`%an` is free text *between* the structured fields and the subject, which is
  why "structured fields first" was never enough — an author named `a<sep>2020-01-01T00:00:00Z` shifted the
  subject one field over.) Free-text fields are then stripped of control characters **and of invisible
  deception** — bidi overrides/isolates, zero-width and format characters — before they go on the wire, while
  ordinary international text and emoji survive;
  an unreadable range (deleted base, unborn HEAD) that makes Git exit normally degrades to an empty list
  so the scope menu still offers its other scopes; a timeout or launch failure throws instead of erasing a
  previously valid list; **`countPushDivergence(worktreePath, branch, {fetch?})`** (async — the sync twin would block the shared
  event loop on every window-focus refetch) → `{ ahead, behind }` via one `rev-list --left-right --count
  origin/<branch>...HEAD`: **`ahead`** = local commits origin lacks (unpushed), **`behind`** = commits on
  origin the branch lacks. `behind > 0` means the branch **diverged** — a plain push is non-fast-forward and
  the histories must be reconciled (the plan page treats this as a sync conflict, not a force cue). `null` only when the remote ref doesn't exist (never pushed);
  timeout/launch failures throw, and a normal nonzero with a still-present ref throws instead of
  impersonating absence. With **`fetch`** it best-effort refreshes `origin/<branch>` first so `behind` reflects
  the *real* remote (offline falls back to the last-known ref rather than failing the whole lookup); the host's
  `workspace.openReview` passes `fetch` **only on a fresh lookup** (focus / explicit refresh, not a cached
  activation) and composes `ahead`→`unpushedCommits` and `behind`→`behindCommits` onto an open review (in
  parallel with the gh lookup, not after it) so the plan page can flag commits the PR doesn't have yet and
  the diverged sync-conflict state; **`originUrls(worktreePath)`** (async) → origin's configured `{ fetch, push }`
  URLs (`push` = `remote.origin.pushurl`, else the fetch URL; unexpanded, `null` without an origin);
  **`countPushTargetDivergence(worktreePath, branch, pushUrl)`** (async) → `{ published: false }` or
  `{ published: true, ahead?, behind? }` measured against the **push** repository for an origin whose push URL
  differs from its fetch URL: the remote-tracking `origin/<branch>` mirrors the fetch repository there (a
  fetch overwrites what the push wrote; git's own `@{push}` resolves to the same ref), so it reads the push
  target's tip with `ls-remote`, fetches that tip's objects when they are missing (`--no-write-fetch-head`,
  no ref written — on every read, cached ones included, since the `ls-remote` already went to the network
  and the fetch-side ref must never stand in for it), and compares it to HEAD; a tip that stays unavailable
  leaves the counts unknown, and only a failed `ls-remote` throws;
  **`commitsAheadOf(worktreePath, baseRef)`** (async) → `rev-list --count
  <base>..HEAD`, `0` for an unsafe or unresolvable base, never a throw — the `origin/` here is the second
  deliberate survivor of the all-remotes sweep, because it asks where *this* workspace's own branch was
  pushed, not which remote a base was branched from; `listBranches(projectId)` → `{ local, remote,
  remoteGroups?, defaultBranch }` (local `refs/heads`; canonical `remote` = every direct full ref under
  `refs/remotes` with symbolic aliases omitted; additive `remoteGroups` = host-owned remote/branch metadata
  for presentation; default = origin's `HEAD`→another remote's `HEAD`→`origin/main`→repo `HEAD`; any ref-list
  or ownership-list failure throws, never a successful partial catalog),
  **`resolveDefaultBranch(repoPath)`** — that default-branch
  resolution factored out (named once), shared by `listBranches` and the `workspaces` module's
  Default-workspace ensure (its `baseBranch`); its last fallback is `currentBranch`, so an unborn `HEAD`
  resolves to the branch name it will become, never the literal `"HEAD"` (which would persist into a
  user-visible `baseBranch`); **`currentBranch(repoPath)`** — the branch a checkout currently has out
  (`symbolic-ref --short HEAD`, unborn-safe; detached → literal `HEAD`), consumed by the `workspaces`
  module for a user-owned workspace's folder-truth `branch`, with **`tryCurrentBranch`** its fallible form
  (`null` when the path is not a readable worktree root, so a refresh never persists an I/O failure as a
  detach); **`headBranchAt(worktreePath)`** (`head.ts`) — the checked-out branch read from
  files with no spawn: `<worktreePath>/.git` is the gitdir, or a gitfile `gitdir: <path>` (relative to the
  worktree), and that gitdir's own `HEAD` (per-worktree, so `commondir` never matters) reading
  `ref: refs/heads/<x>` gives `x` (unborn included); a sha or anything else is `null` (detached), and so is
  a missing or unreadable `.git` in the worktree itself, so an enclosing repo's branch is never answered.
  A reftable repo writes the stub `ref: refs/heads/.invalid` to every `HEAD`, so that text alone falls back
  to `git symbolic-ref -q HEAD`, which needs no path compare because discovery
  stops at the `.git` already found. The gitfile parse mirrors `watch`'s `resolveExternalGitDir` on
  purpose: the two modules have no sibling edge. Consumed by `workspaces` for managed workspaces;
  **`canonicalPath(path)`** — the symlink-resolved form any path compared against git output must
  take (git resolves symlinks, a caller's path does not), shared with `workspaces`' worktree-identity
  checks; `prefetchBranch(projectId, ref, signal?)` — best-effort background
  `git fetch` of a configured remote ref (via `gitAsync`; an aborted `signal` — Stop on `start_workspace`
  — kills it), so a later `createWorkspace` branches off a
  fresh tip without the network round-trip on its critical path (local/unknown ref or offline → no-op).
  Its ref is
  **wire-supplied and passes the same `isSafeRef` gate `createWorkspace` uses** before it reaches git:
  `--` separates *options*, not refspecs, so `--`-after-`fetch` alone stopped a `-`-prefixed name and
  nothing else — `origin/+main:refs/heads/victim` would have arrived as a **refspec** and let any client
  force-overwrite or create arbitrary local branches in every open project (an unsafe ref → the same
  `{ ok: false, moved: false }` no-op, never a throw, because this path is fire-and-forget). Its result also says whether the
  fetch **`moved`** the local remote-tracking ref (first appearance included; the post-fetch oid is
  probed even when fetch reports failure, because Git may update the ref before a later failure/timeout;
  compared on the fully-qualified `refs/remotes/…` — the exact ref a fetch updates — so a local branch literally named
  `origin/<b>` can't shadow the check via git's DWIM order): a moved ref *may* change what a sibling
  workspace's branch-scope diff means (its merge-base can move), and it is invisible to the `watch` module
  (the write lands in the project repo's shared `.git`, outside every watched location) — so the
  `git.prefetch` handler uses `moved` to fan out the host's pathless `fsChanged` nudge (`host`'s fsNudge
  seam; an unaffected re-read is an idempotent no-op). `moved` is host-internal; the wire response stays
  `{ ok }`;
  **`readBlobAt(worktreePath, ref, path)`** → the file's UTF-8-**decoded** content at a ref, or `null`
  when the read produced none (the diff sides degrade that to `""`; the `reviews` module renders a
  base-side anchor's text fragment through it);
  **`readBlobBytesAt(worktreePath, ref, path)`** → the same read kept **byte-exact** (`Uint8Array`) and
  synchronous solely for `reviews`' snapshot pass; **`readBlobBytesAtAsync`** is the bounded request-path
  primitive used by `changes`, whose reads must be whole to be hashed. Both run `git cat-file blob`. They
  return `null` only for Git's explicit path-absent diagnostic and throw for a non-blob object and for
  every other failure, so timeout/launch can never masquerade as absence. The exception is a tree read
  with `readBlobBytesAtAsync`'s `treeIsAbsent`, which only `gitDiffFile` passes: it returns `null` once
  `cat-file -t` confirms a tree. **`readBlobStreamAtAsync`** is the same read
  for the host's `/blob` route, which must not hold a blob in memory: it awaits only the first
  `CONTENT_SNIFF_BYTES` (the `head` the route classifies) and hands the rest over as a `body` stream
  that re-emits the head and then relays `git cat-file`'s stdout as it arrives — absence and failure are
  decided from the exit the first read observes, with the same `null`/throw contract, while a failure
  *after* the head has been handed over errors the stream rather than closing it, so a consumer sees an
  aborted transfer, never a silently truncated blob. An optional `signal` (the HTTP request's) cancels
  the read at any point — including while the head is still awaited, before any response body exists
  to cancel — and the cancellation kills the `git` child instead of letting it wait out the relay
  deadline. **`readBlobSizeAtAsync`** performs the same
  bounded, strict-miss read through `git cat-file -s` before the host admits an immutable blob response;
  **`readPathModeAtAsync`** reads one path's tree mode with bounded `git ls-tree` so `changes` can reject
  symlinks and restore Git's executable bit without deriving tree metadata itself. Every `<ref>:<path>`
  object name these reads form uses `/`. Git reads a Windows `\` there as part of the name and reports the
  file absent, so on win32 the path's `\` becomes `/`; on POSIX a backslash is a legal file-name character
  and is kept (architecture Decision 22);
  **`gitCommitPaths(workspaceId, message, paths)`** → `{ sha } | null` — commit **exactly `paths`** as one
  commit for the TODO change-set feature (see [[submodule-server-todos]]): stage them (`git add -A --
  <paths>`, so a deletion stages as one), then `git commit --no-verify -- <paths>` (the host's commit must
  not run/fail the user's hooks; author/committer stay the user's git config — it's their branch), and
  return the new sha. **Only the named paths** — never "whatever is dirty now": the caller passes the set
  it proved belongs to the item (and, being its filtered delta, it never contains `.thinkrail/`), so dirt
  that appears between the caller's `gitStatus` and this call cannot be swept in, and the user's other
  staged work stays staged rather than riding along. The paths are **literal filenames, never pathspecs**:
  every path-consuming command runs `--literal-pathspecs`, so a tracked file whose *name* is pathspec
  magic or a glob (`:(top)*`) can't expand beyond the proved delta and defeat the exact-path guarantee or
  the `.thinkrail/` exclusion. **The index is preserved across failure:** the
  checkout's real index **file** (`rev-parse --git-path index` — per-worktree in a linked worktree) is
  snapshotted byte-for-byte before staging and written back on every failure path where HEAD did not
  move, so a skipped commit leaves the user's staging area exactly as it was — *including index-only state a tree round-trip would
  drop* (an intent-to-add entry from `git add -N` has no tree representation, so a `write-tree`/`read-tree`
  snapshot would silently unstage it). Staging succeeds but committing is fallible (an unset identity, an
  unavailable signing key), and a best-effort feature must not leave the user's next commit carrying files
  they never staged. An index with unmerged entries (a conflicted merge in flight) bails out untouched; a
  half-merged worktree is nothing to auto-commit anyway. A commit that **landed** before git reported
  failure (a `post-commit` hook killed at the deadline: HEAD moved to a child of the old HEAD) is kept and
  its sha returned. **The index is restored only when HEAD is proven unchanged** (the post-commit read
  succeeded and equals the pre-staging HEAD): if HEAD moved to a commit that is not provably ours (a
  `prepare-commit-msg` hook rewrote the subject, another writer committed), the index is kept and `null`
  returned — restoring there would stage a reversal of that commit; at worst the paths stay staged.
  Returns `null` for an empty path set, when those paths had nothing to commit
  (`git diff --cached --quiet -- <paths>`), or on a git failure — the caller (`todos/artifacts`) treats
  that as "fall back to path-list artifacts". A **timeout throws `GIT_TIMEOUT`** instead (after restoring
  the index when HEAD is unchanged), and the caller's reconcile catch keeps its baselines so the next
  settle retries or adopts a commit that landed. The exception is a commit that timed out after HEAD moved
  to a commit that is not ours: it returns `null` with the index kept, like any other failure there. It is
  the one git primitive that **writes** the user's branch; the caller serializes it per workspace.
  **`gitHeadSha(workspaceId)`** → `string | null` — `rev-parse HEAD` (`null` on an unborn HEAD), recorded
  into the todos baseline sidecar at `in_progress`. **`headShaAt(repoPath, opts?)`** is the same read for a caller
  that already holds the workspace record, so it never re-resolves an id another writer may have removed;
  `opts` pass through to `git` (a background caller passes `onTimeout: "return"` and reads `null`).
  **`readCommitSubject(workspaceId, sha)`** → `string | null` — a commit's subject line (`null` when the
  sha is malformed or unresolvable), the sync read behind the todos module's adopted-commit review
  resolver (`base..HEAD` commits owned by no plan item).
  **`listCommitsSince(workspaceId, sinceSha)`** → `{ sha, subject }[]` for `sinceSha..HEAD`,
  **oldest-first** (`git log --reverse`, capped at `COMMIT_LIST_MAX`), for the todos module's
  work-window commit adoption ([[submodule-server-todos]]): commits a subagent/user landed while an
  item was `in_progress`, so a `done` item claims them instead of leaking them to `adoptedCommits`.
  `sinceSha` is the item's own baseline head (`gitHeadSha` at `in_progress`); a null/unborn head or a
  non-hex value yields `[]`, and the sha is bracketed by `--end-of-options` regardless. A timeout/launch
  failure throws; an unreadable range that exits normally degrades to `[]`.
  **`resolveListedCommit(workspaceId, sha)`** → `string | null` — the **canonical OID** of `sha` iff it is
  in the **same capped `base..HEAD` set `listCommits` emits** (same `COMMIT_LIST_MAX` + range), else
  `null`. Returning the canonical sha lets the adopted-commit review resolver reject an abbreviated /
  non-canonical id, and the shared cap guarantees it never accepts a commit past the newest
  `COMMIT_LIST_MAX` — for which no adopted item is ever emitted. Kept in lock-step with `listCommits`.
  **`ignoredPaths(worktreePath, paths)`** → the subset git ignores (tracked files never count, and a path
  inside an ignored folder does). Every path is passed as `./<path>`, so `:!x` is never read as pathspec
  magic, which would fail the run (`check-ignore` refuses `--literal-pathspecs`). One `--no-index` run
  reads every path from `--stdin -z`; only its matches get the index check, which takes them as arguments
  (one index pass per run, about 3× faster than `--stdin`, which rescans the index per path) in batches
  of at most 512 paths and 24,000 characters, four at a time, each with its own 10 s deadline. That
  check's output C-quotes a name with a `"`, `\` or control character (`-z` needs `--stdin`), so each
  line is unquoted before use. A sparse checkout skips the `--no-index` run, which doesn't read a
  `.gitignore` that exists only in the index (skip-worktree); its mark is `info/sparse-checkout` in the
  worktree's git dir, which `git sparse-checkout disable` leaves behind, costing only speed. The host uses
  it to mark `fs.readDir` nodes `gitignored`, so the Files tree can dim them. It never throws: a non-repository, a failure or a
  timeout adds only what git printed before it stopped, so a path git refuses (inside a submodule, beyond
  a symlink) drops its whole index batch. Known limit: the index check still reads glob characters, so
  `a*` is not reported while a tracked `ab` exists.
- **Owns (`mergeTrees.ts`, isolated subagents):** **`snapshotCommit(worktreePath, message, parent?)`** —
  `snapshotWorktree`'s tree committed with `commit-tree` on `parent` (HEAD when absent, none on an unborn
  HEAD) under a fixed ThinkRail identity, so it works without the user's identity and never touches the
  index, HEAD or reflog; **`commitTree(repo, tree, parents, message)`** (the same identity, any parents —
  `workspaces` records what an isolated Apply wrote with it); **`updateRef(repo, ref, oid | null)`** (null
  deletes); **`mergeCommits(repo, base, ours, theirs)`** → `{ tree, conflicts, unmarkable }` — `git merge-tree
  --write-tree --messages -z --merge-base=<base>`, exit 1 read as conflicts (the tree then holds conflict
  markers where Git could write them), anything else thrown. `unmarkable` keeps the conflicts' types: a
  conflicted path holds markers only when its stages 2 and 3 are regular files and every `CONFLICT` message
  naming it is `CONFLICT (contents)`; a binary, modify/delete, symlink, file/directory, rename or submodule
  conflict (or one with no message) is unmarkable; **`treeDiffStats(repo, from, to)`** (`--numstat`, binary files counted as files);
  **`treeFileChanges(repo, from, to, limit)`** (each changed file's status and line counts, binary files
  without counts, the first `limit` — a best-of candidate's file list);
  **`applyTreeDiff(worktree, from, to)`** — `git diff-tree -p --binary --full-index` piped to `git apply -` in
  the worktree: the working tree only, never the index, all hunks or none. The patch is plumbing with
  `--src-prefix=a/ --dst-prefix=b/ --no-renames --no-ext-diff --no-textconv --no-color`, so the user's
  `diff.noprefix`, `diff.mnemonicPrefix`, `diff.external`, `diff.renames`, textconv drivers or colour can
  never change the paths `apply`'s one stripped component lands on (with `diff.noprefix` a porcelain patch
  wrote `src/done.txt` to `done.txt`); **`supportsTreeMerge()`** (git ≥ 2.40,
  probed once) and **`GitTooOldError`** (`CodedError("ISOLATED_GIT_TOO_OLD")`). *Decided:* an older git
  refuses isolated access by name rather than falling back to a scratch-index `apply --3way` — one merge
  engine, the one Changes and Apply agree on, and 2.40 shipped in 2023-03. Every command takes a worktree or a
  common git dir (`git -C <.git>` works for both).
- **Public surface (barrel):** `git`, `gitAsync`, `gitAsyncBytes`, `gitAsyncStream`, `gitRunHook`, `nonInteractiveGitEnv`, `SLOW_GIT_TIMEOUT_MS`, `INDEX_WRITE_TIMEOUT_MS`, `throwOnTimeout`,
  `setSyncGitTimeoutForTests`,
  `remoteRefOid`, `remoteRefOidAsync`, `remoteTrackingRef`, `gitStatus`,
  `gitUncommittedPaths`, `gitDiffFile`, `readWorktreeEntryBytes`,
  `readBlobAt`, `readBlobBytesAt`, `readBlobBytesAtAsync`, `readBlobStreamAtAsync`, `readBlobSizeAtAsync`,
  `readPathModeAtAsync`, `readCommitSubject`, `commitsAheadOf`, `originUrls`, `countPushTargetDivergence`,
  `PushTargetStatus`,
  `gitCommitPaths`, `gitHeadSha`, `headShaAt`, `headBranchAt`, `listCommits`,
  `listCommitsSince`,
  `resolveDiffRange`, `changedFileArgs`, `diffBaseRef`, `resolveCommitOid`, `DiffRange`, `isSafeRef`,
  `assertSafeRef`, `listBranches`, `resolveDefaultBranch`, `tryCurrentBranch`, `currentBranch`,
  `canonicalPath`, `resolveListedCommit`, `prefetchBranch`, `countPushDivergence`, `listRemotes`, `remoteNameOf`,
  `snapshotWorktree`, `ignoredPaths`, `snapshotCommit`, `SnapshotCommit`, `commitTree`, `updateRef`, `mergeCommits`,
  `treeDiffStats`, `treeFileChanges`, `applyTreeDiff`, `supportsTreeMerge`, `GitTooOldError`.
- **Allowed deps:** `persistence` (workspace + project lookup), `log`; `fs` (`resourceMeta`/`decodeText` —
  the one content classification, so a diff side's metadata cannot disagree with `fs.readFile`'s);
  `contracts` (`Git*`/`BranchList`/`ResourceMeta` types, and `SLOW_GIT_TIMEOUT_MS`, defined there so a client can
  outwait it and re-exported here);
  `subprocess` (`runBounded`, the bounded child behind both async runners);
  `@thinkrail/shared/codedError` (naming a failure for the wire); `@thinkrail/shared/spawn`
  (`spawnSyncCaptured` / `spawnSyncCapturedBytes`, the sync runners with `windowsHide`).
- **Forbidden:** `host`; sibling features.

## Get right

- **A scope is defined once.** Any new read that has to know what "the diff" is goes through
  `resolveDiffRange` — never its own `git diff <base>` line — and any read of the base ref goes through
  `diffBaseRef`, so `diffBase ?? baseBranch` exists in exactly one place in the codebase.
- **A commit scope validates that the commit *exists*, not that it is still reachable** from the branch. A
  rebase or reset can rewrite history out from under a selection; the object is still there, and showing its
  diff is *more* useful than silently resetting the user to "All changes". Which commits are *offered* is the
  scope menu's job (`listCommits`), not the read's — so no read pays for a `merge-base --is-ancestor` pair.
- **A failed read is an error, never "no changes".** `gitStatus` honours the combined diff's exit
  code: a diff that could not run throws, so the panel keeps its last good list and says the refresh failed
  instead of rendering an empty change set. The `workspaces` module's `diffStats` follows the same rule from
  the other end — it returns *no* stats (and logs why) rather than a fabricated `+0 −0`. A review surface that
  calls a dirty worktree clean is the worst failure this product can have.
- `gitStatus` reports the **live** current branch for a user-owned (`kind: "default" | "external"`)
  workspace, whose branch moves out-of-band (a terminal `git checkout`) and the Changes header must not lag.
  A managed workspace's branch moves out-of-band too; `gitStatus` deliberately reports its **stored**
  branch, which converges through `workspaces`' `syncWorkspaceBranch` (repo-metadata nudge, list, rename,
  push), so between a terminal switch and that nudge the header may show the old branch.
- **A network git call is bounded by us, not talked out of waiting.** A `fetch` whose remote wants a
  passphrase blocks on `/dev/tty` forever, and the only thing that ever ended that wait was the *client's*
  60s request timeout (`transport.ts` `DEFAULT_TIMEOUT_MS`, not overridden for `workspace.create`) — which
  by construction carries no cause, so the user got `request "workspace.create" timed out` (issue #209).
  `gitAsync` therefore races the child against a **55s budget** (`opts.timeoutMs` overrides; the tests
  drive it at 500ms): on expiry it kills the child and resolves with `timed out after <actual>s — the
  remote never answered`, which `workspaces` carries into the create failure.
  **The budget is set as high as the client's 60s allows, on purpose.** Any budget below the client's turns
  a *slow but healthy* operation that used to finish into a hard failure — the first fetch of a large
  repository over a slow link is the real case. That window is **not closed, only narrowed** to roughly
  55–58s, and it cannot be closed: a budget at or above the client's would hand the race back to the
  causeless `request … timed out` this bullet exists to remove. The remaining ~5s is what the throw needs
  to travel back and still beat the client; if a blocked loop overshoots it, the client's generic timeout
  fires — the pre-fix behaviour, a degradation rather than a new failure. The ordering itself is **pinned
  by nothing**: `transport.ts`'s 60s and this 55s are hand-kept numbers in two independently-shipped
  artifacts, correct by agreement rather than by construction. Deriving one from the other belongs in
  `contracts`, and is deliberately out of this change's scope.
  **The message never names a cause we did not observe.** All we know on expiry is that the remote did not
  answer; an unloaded SSH key is offered as *a* likely cause, conditional on the remote using SSH, because
  asserting it outright mis-diagnosed every `https://` stall and every slow-link fetch as an auth problem.
  Elapsed seconds are floored at 1: `Math.round` renders a sub-500ms wait as `0s`, which reads as a bug.
  **It is a lower bound, not a ceiling.** `setTimeout` cannot fire while the loop is blocked, and the
  *sync* runner blocks it by design (`spawnSyncCaptured`), so the real wait is the budget plus whatever
  sibling `git()` calls hold the loop for — measured at 6× the budget under a deliberate storm (each of
  those calls now has its own deadline, so the overshoot is bounded too, not closed). Hence the
  message reports the **elapsed** time rather than the configured budget: the number the user reads is
  never a fiction. Closing the gap would mean moving git off the loop entirely, which this ticket does not
  buy. The timer is `unref`'d: it exists to *bound* a wait, so it must never itself be the reason the host
  stays alive — an in-flight fire-and-forget `prefetchBranch` would otherwise hold shutdown open for up to
  the full budget.
  **`boundedStderr` cuts the middle, not the tail.** git's own words are always last, and a tail cut hid
  them: `git.ts`'s `exists on disk, but not in` probe sits *after* the path, so losing it turned an
  ordinary miss into a `console.warn` storm. Residual, unfixed, and inherent to any fixed-size cut — a
  message long enough to push that phrase into the elided middle (a ~2000-character path *and* a
  ~800-character ref) still loses it, and moving the head/tail split only moves the window.
  **The wait ends when git exits, not when git's pipes do.** That distinction is `subprocess`'
  (`runBounded`) to keep, and getting it wrong inverted this feature: a grandchild `ssh` — a
  `ControlMaster`, a credential-cache daemon, a corporate wrapper — inherits `stderr` and outlives git, so
  reading to EOF never returns *even when the fetch succeeded*. With the read as the completion signal, a
  fetch that finished in milliseconds was reported as a full-budget authentication failure.
  Verified both ways by `gitExec.test.ts`: a `core.sshCommand` that backgrounds a stderr-holding child and
  exits 0 yields git's own `Could not read from remote repository` in well under a second, and yielded the
  stalled message after the full budget before the fix.
- **We never touch the user's ssh client — that was tried and withdrawn.** Appending `-o BatchMode=yes` to
  their effective ssh command (`GIT_SSH_COMMAND`, else `core.sshCommand`, else `ssh`) fixes #209 for the
  common setup, and cannot be made safe. Two of its failures are unfixable
  in principle, not merely unfixed: `BatchMode` suppresses `SSH_ASKPASS`, so every user whose desktop
  passphrase dialog *worked* loses it — the dialog **is** a wait for a human, so forbidding the wait
  forbids the dialog; and delivering a *per-repo* option through `GIT_SSH_COMMAND`, a *process*-scoped
  variable that outranks `core.sshCommand`, inverts priority for every other repo touched under that env —
  a submodule with its own deploy key gets the parent's client. Four further defects followed from having to
  rewrite a command we must first parse the way git does (`split_cmdline`) — a quoted plink path slipping the
  non-OpenSSH bail-out, corporate wrappers rejecting the `-o`, `GIT_SSH` bailing out with the hang left
  unfixed, and a `spawnSync` config read per `git()`. The budget above needs none of it: it is blind to which
  ssh client, which variant, which wrapper, and whether an askpass exists.
- **The env layers over `process.env`, never replaces it.** `boot`'s `resolveShellEnv()` repairs `PATH`/`LANG`
  by *mutating* `process.env`; a bare env object would drop that repair and `SSH_AUTH_SOCK` with it, and a
  live agent socket is what lets the user who did load their key fetch without any prompt at all.
