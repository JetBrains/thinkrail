---
id: submodule-server-reviews
type: submodule-design
status: active
title: reviews — draft comments on files/diffs + review sessions
parent: module-server
depends-on: [module-contracts]
tags: [review]
---

## Responsibility

The review layer: GitHub-style **draft comments** anchored to a workspace's files and diffs, collected
without starting the agent, then sent — grouped **per file**, each file's comments into that file's one
review chat, or all of them into the one chat a send names — as a **structured context package**. Owns the per-workspace review store, anchor
re-anchoring, and package rendering.

## Model (mirrors the wire DTOs in `contracts`)

- **One open `Review` per workspace** (auto-created lazily on the first read/comment). Lazy creation
  awaits git (the pinned base resolves through the async scope resolver), so it is **single-flighted per
  workspace**: the unlocked `review.get` read and a locked mutation racing through that window would
  otherwise each save a distinct fresh review, the last silently replacing the other's (possibly
  already-mutated) snapshot. Clear joins that creation flight before resolving its replacement, so a
  first `review.get` can never save an unannounced snapshot over the one Clear published.
  `freshSnapshot` re-reads the workspace **after** its git await: removal throws before anything
  persists, while a changed diff identity (`worktreePath`, `baseBranch`, `diffBase`) retries base
  resolution rather than pinning the new review to the old target. Creation is the **only** await a
  snapshot pass may span: every load→mutate→persist over the open snapshot runs synchronously. Mutation
  helpers use an already-open snapshot immediately and await only when they must join lazy creation; they
  never wrap a loaded snapshot in `Promise.resolve` and yield with stale state. The unlocked read's
  re-anchor pass (`getReviewSnapshot`) follows the same rule. `addComment` resolves its immutable base-side
  ref *before* taking the snapshot, but captures a mutable worktree anchor only inside the final
  synchronous mutate/persist pass; `clearReview` resolves the fresh base
  *before* loading the active snapshot it archives — because the review lock covers only mutations, and
  a pass holding a snapshot across an await would save over whatever a concurrent writer (a locked
  mutation, `rollbackSend`, an agent resolve) persisted in the gap, silently deleting it. The one loss
  that discipline still allows is a locked mutation (whose snapshot predates its awaits) overwriting a
  re-anchor persist — benign: anchor state is derived from worktree content and recomputed on the next
  read. Wire
  **`review.close` is the Clear operation**: under the host's workspace review lock, `clearReview`
  first persists the current review's non-draft records as a closed snapshot under
  `reviews/archive/<workspaceId>/<reviewId>.json`, then replaces the active snapshot with a fresh open
  review and publishes only that fresh snapshot — clients never converge on an intermediate closed copy.
  Drafts are discarded; sent/resolved/dismissed records survive. There is no archive browser, but an
  in-flight agent can still resolve a sent archived comment by id. `Review.fileSessions` pins each review KEY to
  its chat (key → sessionId): one chat per file for the review's life — the file's first send creates
  it, every later send (single or batch) follows up into it. The key is the comment's path, or the
  **empty string** for anchorless whole-change-set remarks, pinned exactly like a file (`reviewSessionKey`)
  so a second overall remark continues that discussion instead of opening a chat nothing can follow up.
  `Review.doneFiles` (same keys) marks files whose review the user FINISHED: a fully-resolved file
  stays in the review until `markFileDone` (wire: `review.fileDone`, rejected while anything is
  unresolved) says "we're done here" — and a new comment on the file clears the mark (`addComment`),
  re-opening it.
  `Review.baseSha` pins **the original side of the reviewed diff** — the branch range's `originalRef`,
  i.e. the **fork point** (`merge-base` of the diff target and `HEAD`) — **to a full commit oid, once, at
  creation**. Not `diffBaseRef`'s tip: the branch diff shows fork-point-vs-worktree (merge-base
  semantics), so a target that advanced past a diverged workspace has a tip carrying upstream commits
  this review never displayed. Deliberately the BRANCH range whatever scope the Changes panel shows — a scope switch must
  not redefine what the review *is* (a comment made in another scope still quotes its own
  `anchor.baseRef`). Immutable for the same reason: the target is re-pointable mid-review and its branch
  can move. It degrades to the raw ref when that wouldn't resolve, so the review surface
  survives an unreadable base instead of vanishing with
  it. `reviewBaseRef` is how `host` reads it.
- **Paths are worktree-relative POSIX** (architecture Decision 22). `addComment` stores `anchor.path`
  through fs's `workspaceRelativePath`, so a finding citing an absolute or native path lands on the same
  key as the file's diff and `doneFiles` entry; outside the worktree is refused. `setReviewGuide` does the
  same for reading-order steps and keeps an outside path as written (the guide shows it disabled). File
  reads share that containment, so a name like `..env` is a file, not an escape.
- **`ReviewComment`**: `kind` inline/diff/file/review; `status` draft → sent → resolved (or
  dismissed); **`author`** — the human (default, absent) or `"agent"`: the plan's reviewer agent files
  findings through the same `addComment` (worktree-side anchors), badged in the panel and picked up by
  the same send machinery (the TODO fix package rides `buildSendPackage`, see [[submodule-server-todos]]
  §agent reviewer). A reviewer agent's finding outside plan steps carries **`loop`** (`id`, `round`,
  `childSessionId` — the run that filed it, [[submodule-server-host]] Review loops) and, once someone
  decided on it, **`triage`** (`fix` | `dismiss` | `escalate`, the reason, `agent` or `user`, when): the
  agent's through `resolve_comment`'s outcome, the user's through `overrideComment` or a manual resolve or
  dismiss (`updateComment`). The wire (`review.commentUpdate`) may only land the terminal manual outcomes
  (resolved/dismissed, from draft or sent); `draft`↔`sent` moves are owned exclusively by the send
  path (`markCommentsSent`/`rollbackSend`) — a client that could un-send a comment could rewrite or
  delete a remark whose id an agent chat already quotes;
  `sessionId` links the chat the comment was sent into — its file's review chat. **A comment is a
  record once SENT**: a draft — the user's own unsent scratch — can still be deleted
  (`review.commentDelete`, draft-only, rejected otherwise), but a sent comment is never deleted — Clear
  moves that record into the closed archive before replacing the active review — and the review offers no
  rollback of worktree changes (the old `git.revertFile` Reject is gone); the way
  to push back on a change is to say so in the comment.
- **`ReviewAnchor` = `path` + `side` + `contentHash` + an ordered `selectors` fallback chain**
  (`lineRange`, `textQuote` with exact/prefix/suffix, `structural` scheme+ref for a document node, `region`
  for normalized `0..1` geometry; Ask-agent populates `diffHunk` with the exact displayed hunk header,
  while `textQuote` carries re-anchoring). The
  `anchorState` axis (`anchored`/`moved`/`outdated`) is **orthogonal to `status`**: "was it discussed"
  and "is the anchor alive" never overwrite each other.
  **`contentHash` is sha-256 over the resource's bytes** (`fs.hashBytes`) and capture follows the
  resource, not the comment: a **text** side (`fs.classifyBytes` — no recognized binary magic number, no
  NUL byte in the first 8 KiB, and a strict UTF-8 decode; a BOM is text, an SVG is text)
  derives `textQuote` from `lineRange` as before, while a **byte-only** side hashes the bytes and keeps
  the renderer's selectors **as given**, never a derived quote — there is no text to quote. `addComment`
  **narrows the wire's selectors** before either capture — every element an object of a known `kind`
  with every declared field type-checked (`region` components finite and in `[0, 1]`, `page` a positive
  integer; `structural.ref` a non-empty string and `scheme` matching `/^[a-z][a-z0-9-]*$/`; `lineRange`
  integral, 1-based, non-inverted) — and stores *that* narrowed value, so an undeclared field cannot ride
  the wire into the store. It checks nothing beyond shape: an unknown structural scheme belongs to a
  renderer this host has never heard of and is preserved, not refused.
- **The two diff sides are two anchor spaces.** A `side: "worktree"` anchor is captured from the
  worktree file. A Git diff's `scope` is also saved on its worktree anchors, including whole-file
  comments: capture, re-anchoring and package context read a leaf symlink's target-path bytes, matching
  the Git diff, while ordinary file views and file comparisons (no Git scope) keep reading the target.
  Git-scoped reads go through `git.readWorktreeEntryBytes`, the same read the diff's modified side uses,
  so the hashed bytes cannot drift from what the diff shows. A `side: "base"` anchor is captured from the blob the diff's ORIGINAL editor is
  showing — the host resolves it from the tab's `scope` (`resolveDiffRange(...).originalRef`), **pins that ref to a
  full commit oid** (`git.resolveCommitOid`) and stamps it on the anchor as **`baseRef`**, so the fragment
  and its context stay readable — and stay the SAME — for the review's life. The pin is the load-bearing
  part: a scope's `originalRef` is symbolic for `uncommitted` (the literal `HEAD`) and degrades to the raw
  base ref when `merge-base` fails, so storing it verbatim means the user's next commit re-points it and
  the package reads today's content at yesterday's line numbers. A ref that names no commit is refused
  outright rather than anchored to something that moves.
  Both sides are read as **bytes** at capture (`git.readBlobBytesAt` for the base, as the worktree side
  already does), since a decoded read would hash replacement characters for an image and drop a BOM the
  worktree side keeps.
  A base selection is **never translated into worktree line numbers**: the two sides say different
  things at the same numbers, so a remark on a deleted or rewritten line would end up attached to
  whatever now occupies that spot — and *that* is what the send package would show the agent. A base
  anchor whose path isn't in the base at all is rejected up front, never silently re-pointed.

## Re-anchoring (the file changed under a comment)

Recomputed on every snapshot read and before any send (`reanchorWorkspace`), against the worktree:
1. `contentHash` (sha-256 of the file's bytes) unchanged → `anchored`.
2. Else search `textQuote.exact` (disambiguated by prefix/suffix) → exactly one match → update
   `lineRange`, state `moved` (silent re-pin). **`moved` is sticky**: the re-pin refreshes the
   anchor's `contentHash`, so the very next pass would otherwise see a hash match and silently
   downgrade it to `anchored` — losing the "drifted since creation" fact the state records.
3. No/ambiguous match or file gone → `outdated`; the comment keeps its creation-time snapshot
   (`textQuote.exact`) so it stays meaningful and sendable (the package marks it outdated).
4. **No `textQuote` to search at all** (a byte-only resource, or a renderer that anchored without text):
   a **positioned** anchor — any `lineRange`/`structural`/`region` selector — is `outdated`, because a
   re-pin needs evidence and a changed image or notebook offers none; a **whole-file** anchor (no
   selectors, the `file` comment kind) stays `moved` with a refreshed hash, because the remark is about
   the file and not a position in it. This is deliberate, and it is strict on purpose: a re-encoded or
   metadata-touched PNG with the same dimensions *probably* still has the remark's subject under the same
   normalized region, but "same dimensions" is not evidence that the pixels there are the same, and
   the whole point of `outdated` is "look again before you trust this position". A
   dimensions-preserved → `moved` rule was considered and rejected because the host would be asserting
   a visual fact it cannot check — the diff viewer (2-up, swipe, onion, difference) is where that check
   belongs, and an `outdated` thread is still drawn at its region, still sendable, and still carries its
   creation-time snapshot. The client's UI copy names the reason (`outdatedReason`): text that was not
   found again, bytes that changed under a position, or a file that is gone.
`side: "base"` anchors are never re-anchored: `baseRef` is a commit oid, so the blob it names is
immutable and there is nothing to drift — and re-anchoring them against the *worktree* would be the very re-pointing the
per-side capture exists to prevent.

## Send flows & the context package

`review.sendComment` / `review.sendBatch` are **composed in `host`'s handlers** (this module never
imports `agent`): reanchor → render the package (one structured user message with stable comment ids,
fragment + surrounding context per comment — or, for a position named by geometry or document node rather
than by lines (a raster or SVG region, a notebook cell), a `<locator>` line naming the region geometry or
the `<scheme> <ref>` node, since there is no line span to quote; every comment
carries `anchor-kind` (`region`/`structural`/`line`/`file`) so the agent reads geometry as geometry —
never the full diff. **Every dynamic attribute and locator value is entity-escaped** (`& < > "`, CR/LF
as numeric references), because a repo path or a renderer's node ref is untrusted text that could
otherwise close a tag and forge a comment the user never wrote; fragments, context and body stay
verbatim, since they are the content the agent is meant to read as-is — and the web card parses the
same escaping back (see `apps/web/src/chat/SPEC.md`). The agent reads the worktree with its
own tools; **each comment reads its own content** — its worktree source (Git scope or file view) for
worktree anchors, even when both kinds share a path in one package, and the anchor's
`baseRef` blob for base ones, since base line numbers index the pre-change file) →
`agent.createSession` (or `followUp` into the client's **last open chat** when the send names one —
the conversation already on the user's screen — else the chat already pinned for that KEY, **re-attached
from disk when it isn't live**, since review state and pi transcripts both survive a host restart; a
batch spanning several keys sends each group separately and answers with all of them, so none is left
running unseen; whatever received the package becomes the key's pin) → `markSent` → prompt. `markSent`
requires every requested id to still name a draft in the active snapshot — it never silently marks a
partial set after lifecycle drift. The whole sequence is **serialized per workspace together with every
review mutation** (`host`'s `withReviewLock`): the draft/session check
happens *before* the awaited session creation, so in that gap two concurrent sends would both see
"drafts, no session" and fork the review — and a concurrent `review.close` Clear would invalidate the
package already built, leaving the agent with comment ids no open review contains.
**The prompt is fired DETACHED** (`fireReviewPrompt`): the handler returns the
moment the session exists so the client opens the chat immediately — awaiting the ack meant sitting
out pi's 10s acceptance window on every send. Because `markSent` is awaited inside the lock, before the
turn is known-accepted — it must be, so the key's pin exists inside the lock and a concurrent send can't
fork the chat — a pre-turn rejection (bad model, missing/expired key) both surfaces INSIDE the just-opened chat
as an extension-UI notice AND **rolls the comments back to `draft`**. Direct rejection, staged preflight failure and withdrawal
before claim (row removal, Stop, composer drain or disposal) share one `rollbackSend` callback. Pi admission, not an `ackSend` timeout or staging
acknowledgement, determines acceptance: provider validation can finish after either. Remove the failed package from the queue when returning its comments to drafts, so
there is only one retry path. A review the agent never received stays retryable instead of
stranding as `sent` with its send/edit/delete actions gone, and a chat spun up solely for that failed
send is unpinned unless another comment still backs it. A fault AFTER acceptance is a real turn fault
(the package *was* delivered) and rides the event stream, leaving the `sent` state correct. The
rollback runs DETACHED (after the send's lock released) and fully synchronously, so — like
`reanchorWorkspace` — it stays correct unlocked, and it reads with `load` (never `ensureSnapshot`): a
`review.close` Clear that lands first makes it a clean no-op against the fresh review instead of
resurrecting the cleared comments. The **`resolve_comment`** capability is an agent-module custom tool
(`agent/reviewTool.ts`, registered on every session like `ask_user_question`) whose execution is
delegated back here through a host-installed seam — the agent module stays dependency-free. **Session-bound**:
the tool thread's `ctx.sessionManager.getSessionId()` through to `resolveCommentFromAgent`, and
`applyAgentResolution` only resolves a comment whose `status === "sent"` AND `sessionId` equals the
caller — the chat `markCommentsSent` recorded as the actual recipient. A `draft` comment is
unconditionally unresolvable through this tool (a comment resolves only the chat it was truly delivered
to can call it; nothing, agent or human, resolves its own unsent draft) — this is what keeps a reviewer
agent from filing a finding and immediately clearing it itself (see [[submodule-server-host]]'s approve
gate). Its **outcome** is `resolved` (the default), `dismissed` or `escalated`; the last two apply to loop
findings only and need a reason in the note. `resolved` and `dismissed` close the comment with the agent as
resolver and the note; `escalated` leaves it `sent` and records the question; on a loop finding each records
`triage` (`fix`, `dismiss`, `escalate`) by the agent. **`overrideComment`** is the user's counterpart, for
loop findings that were sent: `fix` reopens a resolved or dismissed one — or takes an escalated one — as
`sent` to its chat with the user's triage, `dismiss` closes an escalated one; it returns the record before
the override, and **`restoreOverride`** puts that record back (synchronously, with `load`, only while the
comment still holds that very override) when the host's re-send fails. Resolution
searches the active snapshots first, then closed archives, so a tool call already in flight when Clear
lands can still finish its record; archived updates persist without publishing an inactive snapshot.

## Boundary

- **Owns:** active `reviews/<workspaceId>.json` plus closed record archives at
  `reviews/archive/<workspaceId>/<reviewId>.json` under the data dir (via `persistence.dataDir`; ids
  become path segments, so every file touch refuses ids with path segments — `/^[\w-]+$/` — or a
  wire-supplied `../config`-style string would aim reads/writes/unlinks outside the reviews dir:
  defense in depth behind the handlers' own lookups), comment CRUD +
  status/lifecycle transitions, anchor capture + re-anchoring (pure, unit-tested `anchoring.ts`),
  package rendering (pure `packageRender.ts`), and the `review.changed` publisher seam
  (`setReviewPublisher`, installed by `host` — full-snapshot pushes, idempotent under last-value replay).
- **Public surface (barrel):** `getReviewSnapshot`, `addComment`, `updateComment`, `deleteComment`
  (draft-only), `clearReview`, `markCommentsSent`, `rollbackSend` (undo `markCommentsSent` on a
  pre-turn send rejection), `markFileDone`, `fileReviewSession` + `reviewSessionKey`/`REVIEW_LEVEL_KEY` (the
  per-key chat pin), `resolveCommentFromAgent`, `reanchorWorkspace`, `sendableComments`,
  `buildSendPackage`, `removeWorkspaceReviews`, `setReviewPublisher`, `overrideComment` +
  `restoreOverride` + `CommentOverride` (a loop finding's override and its compensation), `setReviewGuide` (the newest
  plan-step verdict's narrative — summary, suggested reading order, verdict, provenance — stored on the
  open review as `review.guide` and fanned out with the snapshot, so the Changes review tab can walk it
  without a second read; written by `host`'s verdict recorder, never by a client) (+ the pure
  anchoring/render helpers: `reanchor`, `buildTextQuote`, `hashContent`, `lineRangeOf`, `textQuoteOf`,
  `renderPackage`).
- **Allowed deps:** `contracts` (types), `persistence` (data dir), `log`, `workspaces` (worktree path lookup),
  `git` (the review's `baseSha` resolve, the diff range behind a base anchor's `baseRef`, and blob
  reads for the base side), `fs` (`classifyBytes`/`decodeText`/`hashBytes` — textness and the sha-256
  an anchor's `contentHash` *is* are decided once, there, so a comment's hash and a revert's expectation
  can never disagree about the same bytes), Node `fs`.
- **Forbidden:** importing `host`/`agent` or any pi package; publishing except through the seam.

## Get right

- **Statuses converge via the push, never optimism** — every mutation (UI edit, agent resolve, a
  reanchor that changed states) emits one full `review.changed` snapshot; clients fold it. Clear emits
  exactly the fresh open snapshot (never the archived review), so every connected client empties together.
  The closed archive is written first; a failure cannot replace the active review without preserving its
  non-draft records, and retrying is idempotent by review id.
- Sends **re-anchor first**, so the package's line numbers are true at send time — and are **serialized
  per workspace with every mutation**, so nothing can close or re-send out from under a
  check-then-mark. A package that quotes a comment id is a promise the id still exists.
- **A fragment is read from the side it was captured on.** Base anchors never read the worktree, and
  worktree anchors never read a blob: showing the agent the wrong side is indistinguishable, from its
  point of view, from the user having said something wrong. A base anchor also carries the **`scope`**
  it was captured in (next to the resolved `baseRef`) — the diff identity the Review sidebar reopens
  that remark's own surface by (see `panels/SPEC.md`).
- **Persistence never loses a review to a damaged file.** Writes are **atomic** (temp file + rename, so
  a host killed mid-write can't leave a truncated review), and the read treats **only `ENOENT`** as "no
  review": a file that doesn't parse — or that can't be read at all — **throws** and is left on disk,
  because the one caller acting on "absent" (`ensureSnapshot`) responds by writing a fresh empty review
  over it. The failure surfaces on `review.get` (the panel says so) instead of silently discarding every
  comment. The one exception is the cross-workspace scan behind an agent resolve: a damaged *sibling*
  is logged and skipped, never allowed to fail a resolve belonging to a healthy review.
- An **unknown/duplicate agent resolve fails loud** (error text back to the model), never silently. A
  resolve that arrives after Clear updates the archived record in place and emits no active-review push.
  An agent resolve accepts `sent` comments AND **agent-authored `draft`s**: with auto-fix off, a
  reviewer's findings are recorded but never sent, and the re-review package still tells the reviewer to
  resolve each finding the fix addressed — a sent-only gate would make that instruction unsatisfiable
  and strand the findings open under an approved item. Human drafts stay unresolvable by the agent
  (they're the user's unsent scratch).
- Workspace removal purges both the active review and its archive directory (`removeWorkspaceReviews`,
  called by the workspace-archive handler).
