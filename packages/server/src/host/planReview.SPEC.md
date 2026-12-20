---
id: submodule-server-host-plan-review
type: submodule-design
status: active
title: plan review — a hidden delegation subagent, not a reviewer chat
parent: submodule-server-host
depends-on: [submodule-server-host, submodule-server-todos, module-pi-delegation]
references: [submodule-server-todos, submodule-server-reviews, submodule-server-agent]
tags: [host, review]
---

## Responsibility

Review one completed plan step, independently of the agent that wrote it, and turn the outcome into
state: the item's review record, findings in the Review tab, and — when the fix budget allows — a fix
request delivered to the worker chat.

Files: `requestReview.ts` (the flow), `reviewerRole.ts` (the reviewer's prompt + output contract),
`planReviewQueue.ts` (per-plan serialization + per-item claim).

## Why a subagent and not a chat

The first implementation ran the reviewer as a **second visible pi session** pinned per plan, holding
its own tools (`add_review_comment`, `review_verdict`, `reflect_finding`). That shape cost more than it
bought:

- **A session is a lifetime to police.** A reviewer that crashed, aborted, or simply finished its turn
  without calling `review_verdict` left the item's `pending` mark set forever, spinning `Reviewing…` and
  deadlocking Review All. Recovering from that needed a settle tee, a reviewer→worker registry, a
  termination classifier, and a queue that advanced on settles rather than on results
  (`reviewerSessionMonitor`, `reviewQueue`) — roughly 400 lines whose only job was to notice that a
  session had stopped.
- **Tools made the verdict a mid-turn side effect.** `review_verdict` cleared the durable mark while the
  reviewer was still streaming, so every guard downstream had to distinguish "verdict recorded" from
  "turn over", and provenance had to be pinned in a `currentReview` map that could be clobbered by the
  next package.
- **The user never wanted the chat.** Its only affordance was watching the reviewer think.

A delegation child inverts all of it: `runReviewSubagent` returns a **promise**. Completion is the
resolution, failure is a rejection, and the whole recovery surface collapses into one `catch` that calls
`cancelTodoReview`. The reviewer needs no tools of ours — it reads the code with `read`/`grep`/`find`/
`ls`/`bash` and returns a fenced-JSON verdict the host parses and applies.

## Invariants

- **The reviewer uses the host's new-chat defaults with the repository's reviewer profile.** `runReview`
  resolves the child's model as the pinned `reviewModel`, else `resolveNewChatModel({})`: AppConfig's
  `defaultModel`, falling back to pi's `settings.json` default, then the preferred available model (or no model when none are available) — never
  the worker's silently inherited model. The reviewer's **effort** resolves the same way: the pinned
  `reviewEffort`, else AppConfig's `defaultEffort`, falling back to `medium`; the resolver clamps it for
  the selected model when one is available. `runReview` passes `thinkingLevel` **unconditionally** — an
  omitted level makes pi-delegation inherit the parent worker's effort, so an unset setting would silently
  run the reviewer at the worker's effort instead of the default. `runReviewSubagent` spawns the child
  with `contextFiles: true` and `extensions: true`, and `REVIEWER_TOOLS` carries `spec_search`/`spec_grep`/
  `spec_get`/`spec_graph` alongside `read`/`grep`/`find`/`ls`/`bash`, reproducing the built-in `reviewer` agent's
  context/tool policy so plan review follows repository guidance and can audit invariants. Only the
  system prompt + JSON output contract differ (the host parses the verdict).
- **The host owns the reviewer's role, the package owns only facts.** `reviewerRole.ts` holds the
  system prompt (review order, what counts as a finding, the JSON contract); `todos.renderReviewPackage`
  renders a change-set *reference* and the worker's claims, and names no tool. A package that instructs
  tools the reviewer does not have is a prompt that contradicts itself — the bug this split prevents.
- **Model output is untrusted.** `parseVerdict` is strict on the verdict word and validates every finding
  through contracts' `isPlanReviewResult`: each needs a non-empty `id` + `body`, a `kind` (if present) from
  the known enum, and a coherent positive line range (a line requires a path, an `endLine` requires a
  `startLine`, `endLine >= startLine`) — a malformed location would otherwise throw in `fileFinding`'s
  anchor resolution and drop the finding silently. Cardinality is enforced too: a `request_changes` with no
  finding is rejected (it would strand the worker with nothing to fix), while an `approve` may carry none.
  Any invalid output is a failed review, not a silent approve: the mark is cleared and the item returns to
  unreviewed. `parseVerdict` also **constructs the result explicitly** (verdict/summary/readingOrder/findings only — `readingOrder`
  is the reviewer's optional ordered `{ path, why }` list, capped at `REVIEW_READING_ORDER_LIMIT` by the
  contract validator; a backslash in any finding or reading-order path is read as a separator and turned
  into `/` here, since the model may write Windows paths on any host (architecture Decision 22); **every accepted verdict** replaces the workspace review's `guide` through
  `reviews.setReviewGuide` — summary and order empty when the reviewer gave none — in the SAME
  `withReviewLock` hold as its findings and successful verdict record. A queued Clear therefore removes
  guide and findings together, never only the guide before filing resumes. Rejected, filing/record-failed,
  and open-findings-blocked approvals leave the previous guide unchanged, never a new successful badge.
  Guide persistence remains best-effort after acceptance; a fix preparation/send failure retains the
  accepted request-changes guide and existing cycle/mark compensation. Worker delivery stays outside
  the lock) rather
  than spreading the model object, so a host-only field the model hallucinates — e.g. `blockedByOpenFindings`
  — can never survive to mislead the card; the host sets it solely from its own open-finding check.
- **The `reviewing` mark is set synchronously** at start/enqueue, so the panel pulses the instant the
  client re-reads the plan — before any await. An accepted button or auto-review also records workspace
  activity in the same synchronous step — a review is work on the workspace, like a chat turn, so it keeps
  the row off the Settled shelf.
- **A detached failure is published, not just logged.** `todo.startReview`/`todo.reviewAll` ack the moment
  the review is enqueued; the run then fails on a detached path (provider error, invalid output, abort) with
  no chat of its own to show it. `startPlanReview` clears the `reviewing` mark and calls
  `reviewFailedPublisher` (`ReviewFailedPayload`, broadcast on `review.failed`) so the plan page can raise a
  toast even if sidecar cleanup fails. Both detached and awaited failures and aborts defer cancellation
  of just that item's pending mark, replacement and done edge until the sidecar recovers. The payload carries the owning
  `sessionId` so only that plan's view toasts (not every plan in the workspace); split views of one session
  dedupe on the toast body. The awaited tool path needs no publish: it rejects to the worker. Pinned by the
  post-ack failure test in `planReview.test.ts`. Review All and automatic batches also publish a
  snapshot refusal for just the affected step, without counting it as started or skipping siblings.
  Other start errors propagate to the caller (logged at detached boundaries).
- **The round cap is configured, the counter is factual.** `autoCycles` counts fix rounds delivered
  (`AUTO_CYCLES_TERMINAL`, -1, once the human decides); `recordVerdict` grants another round while
  `reviewAutoFix` is on, the item is not terminal, and `spent < reviewAutoFixRounds` (default 3, read at
  verdict time). A terminal item stays terminal when the limit is later raised; a round already delivered
  still gets its re-review when the limit is lowered.
- **`autoCycles` must match what actually happened.** The optimistic `spent + 1` stands only when the worker
  really accepted the fix request; a dropped fix (even after `ackSend`), a rejected send or any preparation step
  (snapshot/package/mark) failing, or a refused fix latch records `AUTO_CYCLES_TERMINAL`, always after
  rolling the marked findings back to `draft`. Late drops terminate only their own round, never a
  subsequent review, and retain the verdict and original watermark. `deliverFixToWorker` wraps prepare+send in one catch precisely
  so a preparation failure cannot slip out as a throw and leave the optimistic round standing. Recording a
  round without a delivered request strands the item: the auto-re-review trigger waits for a delta that
  nothing will produce, and a later review reads the round as already spent. Pinned by the rejected-send and rejected-preparation tests in
  `planReview.test.ts`.
- **An approve is a verdict, not a settlement.** `recordVerdict` settles `reviewed` only when
  `itemOpenFindings` is empty; otherwise it clears the mark, leaves the record, and reports
  `approve-blocked` so the worker is told to resolve what it fixed. Round 2 of a fix cycle is a separate
  run from round 1, so nothing structural stops an approve from landing over an unresolved `sent`
  finding — only this check does. Under the review lock, drain artifact reconciliation **before**
  reading blockers (worker resolutions do not take this lock), then revalidate pending immediately
  before recording the decision.
- **The tool path awaits artifact reconciliation before it snapshots the change set.** `request_review`
  fires immediately after `todo_update`, while `maybeAttachChangeArtifacts` may still be committing the
  step's work. `handleRequestReview` awaits `settleChangeArtifacts` (the same barrier `listTodos` uses)
  before `startTodoReview`, so the reviewer never sees a step with no change set, nor snapshots a
  superseded artifact. The button path needs no such await — the user starts it on an already-reconciled
  plan. Pinned by the held-reconcile ordering test in `planReview.test.ts`.
- **A claim must not outlive the call that took it.** `handleRequestReview` claims the item, so every
  post-claim exit — including `startTodoReview` throwing on a step with no change set — has to run the
  release. Leaking it wedges that step as "already being reviewed" until the host restarts. Both are
  pinned in `planReview.test.ts`.
- **Both entry points share the cap.** The worker's `request_review` tool and the Start review button
  compute the same `canAutoFix`; the tool path reports it in the tool result text, the button path acts
  on it by sending the fix. Without a shared cap the tool path loops fix → review → fix forever.
- **The static tool guidance is policy-neutral; the tool result carries the next action.** `composeText`
  can say either “fix, resolve addressed comments and mark done for host re-review” or “do NOT fix now — report to the user” depending on
  `canAutoFix`. So `requestReviewTool`'s description/promptGuidelines must NOT hardcode “always fix and
  re-review” — they tell the worker to follow the tool result's stated next action, so a stronger
  system-level prompt can't override the configured stop.
- **The static tool guidance scopes the call to steps with a change set.** `reviewableItem` refuses a
  step with no `commit`/`change` artifact (`has no change set to review`), and a plan routinely holds
  steps that change no files — running checks, opening a PR, replying to a comment. Guidance that said
  "call it after every step you mark done" made the worker issue a call the host was certain to refuse
  on each of those, surfacing a failed tool card every time. So the description and promptGuidelines
  say to call it when the step changed files and to skip it otherwise; the refusal stays as the guard
  for a mis-scoped call. Pinned by the guidance test in `agent/requestReviewTool.test.ts`.
- **The worker-facing finding identity is the persisted comment, not the model's id.** `fileFinding`
  persists each finding as a new `rc_*` comment; the model's own ids (`f1`…) are transient. On the tool
  path the tool result *is* the delivery, so when the worker is asked to fix (`canAutoFix`), `recordVerdict`
  files and marks those `rc_*` comments `sent` to the invoking session as one `withReviewLock`
  transaction (before spending the cycle) and the result text/card names their canonical ids. Filing and
  marking must be atomic: a concurrent Review clear or a non-draft collision mid-flight would otherwise
  leave open findings whose canonical ids the worker never received, wedging a later approve behind
  drafts it cannot name — so a mark failure deletes the just-filed drafts and rejects the request. Otherwise `resolve_comment` — which only closes a `sent` comment
  assigned to this worker, by its persisted id — can never satisfy the open-finding gate, wedging
  request_changes → fix → approve. The terminal path ("do not fix") leaves them `draft` for the user.
  Filing itself is all-or-nothing on every path: `fileFindings` deletes the drafts it already persisted if
  a later write throws, and it always runs inside `withReviewLock` (the button and auto-fix-off paths take
  the lock around filing; the tool path already holds it) so a concurrent Review send can't mark one
  finding `sent` between two writes and defeat that compensation — an already-sent finding can't be
  deleted, and would strand undelivered. On the **button path** filing goes further: `deliverFixToWorker`
  files, records the cycle, selects the drafts, and marks them `sent` in ONE `withReviewLock` hold before
  the (necessarily unlocked) chat send, so no interleaved Review send can mark the just-filed drafts
  between filing and reservation — which would leave `itemFixFindings` (draft-only) empty and hand the
  worker a generic request with no canonical ids while still spending a cycle. Failure splits on whether
  filing completed: a *filing* failure throws (nothing recorded → the review cancels), any *post-filing*
  failure records the terminal mark and rolls marked findings to draft. The cycle-record
  write is itself part of the filing transaction on every path: if it throws after the findings are
  persisted, they are undone under the same lock — any `sent` assignment rolled back, then the drafts
  deleted (`unfileFindings`) — before the cancel propagates, so a sidecar failure never leaves an open
  finding whose id the worker never received. The record write is atomic in turn: `recordAgentChangesRequested`
  (and `approveTodoReview`) persist the item's record, its auto-cycle count, and its pending-mark clear
  as ONE snapshot write (`commitReviewTransition`), never three, so a partial failure can't strand the
  item `changes_requested` at a spent cycle with pending still set. Pinned by the tool-path
  finding-identity test, the interleaved-send / partial-persist / race-before-delivery / record-failure
  regression tests in `planReview.test.ts`, and the one-snapshot atomicity test in `reviewFlow.test.ts`.
- **The agent's in-session entry point is gated; the button is not.** The worker's `request_review` tool
  is always registered, but kept in a session's active tool set only while the `agentReviewEnabled` config
  flag is on. The host injects `setAgentReviewEnabledResolver(() => getConfig().agentReviewEnabled !== false)`
  so the agent module never takes a settings edge (see `agent/SPEC.md`), and toggling the setting calls
  `refreshAgentReviewTool()` to apply the change **live** to open sessions (idle sessions synchronously, a
  streaming session at its next `agent_settled`). Because `setActiveToolsByName` rebuilds the system prompt
  from only the active tools' guidelines, dropping the tool also drops its guidance — no stale "always
  request_review" instruction survives a disable. It gates only the tool: the Review button
  (`startPlanReview`) and its downstream auto-fix / auto-re-review are independent and always available.
- **The host owns follow-up after automatic fixes.** Only a done, reconciled revision triggers
  `maybeAutoReReview`. The tool-end hook considers only ids whose work windows just closed as
  done or whose deferred check just transitioned to done without a window. `todo.update` ends
  paused or demoted windows, retaining provisional live paths for reviewable steps. Only those
  still dirty at completion can add a delta. Only a review target closes its existing Git window on wire `done`;
  ensure the chat is attached before scheduling after the mutation. Never review old artifacts
  while the window remains unclosed. Re-check an outstanding delta even when the final window only
  verified a fix (the worker may have reopened it before delivery released the claim). A summary
  or unrelated edit never retries an unchanged failed review. Eligibility and claim are synchronous
  after the artifact barrier: awaiting Git decoration between them could start a second review on
  an obsolete snapshot. Revalidate eligibility on the successful automatic start snapshot before
  consuming demand: an unreadable earlier probe or a reverted edit cannot dispatch a duplicate.
  A fix that arrives
  while delivery still owns the claim schedules one item-specific eligibility check after release,
  not a retry for a tool waiting on reconciliation. If paused by then, retain only that check for
  the next done edge, even without a window. Also retain the check if a delivered fix pauses before
  its first completion. Revalidate the round, delta and verification normally: an edit to an owned
  live path can qualify, but the pause and direct `done` alone cannot verify a fix.
  Reopening a live-path step or changing its owned content invalidates an in-flight snapshot,
  including an initial review when the step goes straight from done to pending.
  A delivered round with findings also gets one follow-up without a file delta if the
  worker resolved those findings and completed a reopened work window. Human resolution or dismissal
  can remove the verdict but is neither a delta nor worker verification. Require actual agent resolutions,
  no outstanding blockers, and consume this evidence before dispatch. A summary alone never qualifies.
  Mark automatic origin on the pending snapshot, including a tool-won follow-up. Reopening invalidates
  it even if verification alone changes and the step is done again before settlement. A commit beyond
  the pending watermark (not the prior verdict's watermark) also supersedes it; explicit commit reviews
  keep start-time semantics.
  Drain artifact work and check pending immediately before spawning the child and again
  when it settles (including failure). Recheck after the barrier under the review lock before recording
  either verdict. Skip superseded children/results. On release recheck eligibility. If the step
  is still open, its single replacement request survives until the next done transition, even before
  the first fix round. Starting the replacement consumes that request, not a fix cycle.
  Allow only one immediate replacement per explicit start or completed work window. If that too is
  superseded, publish `review.failed` and retain demand until another start or completion, rather than
  continuously paying for children on a changing file. Caller cancellation or an aborted child wins
  over supersession, including during settlement. An immediate replacement queued behind another
  step still honors the caller’s cancellation before dispatch.
  The independent child gets prior findings for this session and step, including delivered findings archived by Clear and resolved or outdated anchors, as
  historical evidence, not as open blockers. It verifies the fixes and checks for regressions.
  A competing tool call returns a non-verdict `reviewStatus: pending`
  immediately, without joining, releasing the claim, or delivering a second fix. If the tool wins
  the claim it returns the sole verdict normally. After either a tool-won or detached automatic
  verdict, even a sequential duplicate on that done revision returns `reviewStatus: completed`,
  never a replay of the verdict or fix. If the receipt snapshot remains unreadable after retry,
  fail the call rather than starting another review. The original instructions still apply. Failed and
  blocked reviews do not stamp completion. For initial tool verdicts only, deduplicate on the same pi
  assistant entry, plan session, step and revision; later intentional requests and buttons remain explicit.
  Record `review_decided` only after persisting either verdict under the lock, not for discarded results.
- **One review per plan at a time, one claim per step.** Both entry points serialize on the plan's chain
  (`planReviewQueue.onPlanChain`): the button path via `enqueuePlanReview` (fire-and-forget), the worker's
  `request_review` tool by awaiting `onPlanChain` for its result. The chain keeps Review All — and a tool
  request racing a button review of a different step — from opening two provider streams at once; the
  per-item claim keeps two verdicts from racing onto one record.

## Boundary

- **Owns / public surface:** `startPlanReview(workspaceId, sessionId, itemId, runSubagent?, autoReReviewed?, batch?)`,
  `maybeAutoReReview(workspaceId, sessionId, runSubagent?, completed?, replacement?)` and its detached
  `scheduleAutoReReview` wrapper, `installRequestReviewSeam()`,
  `setReviewFailedPublisher(fn)`, and the pure `parseVerdict` / `composeText`; `planReviewQueue`'s `enqueuePlanReview` / `onPlanChain` / `claimItemReview` /
  `releaseItemReview` / `onItemReviewReleased` / `itemReviewActive` / `planReviewRunning`.
- **Allowed deps:** `agent` (`runReviewSubagent`, `sendReviewFixToSession`, `getSessionWorkspaceId`,
  `notifyExtUi`), `todos`, `reviews`, `settings`, `workspaces` (sidecar root + activity),
  and host siblings `ackSend` / `reviewLock` / `todoReview` (the fix latch + finding scoping) / `runAnalytics` (`runObservation.send` marks
  automatic fixes as internal and preserves the submission grant through staged delivery).
- **Forbidden:** importing `requestReview` from `todoReview` (the dependency runs one way, so
  `planReviewQueue` — which has no imports at all — is where both sides read the in-flight state);
  reaching into `todos/reviews.ts` or `reviews/*` internals past their barrels.
- **Testing:** `planReview.test.ts` injects a stub runner through `startPlanReview`'s last parameter and
  drives the real record → file-findings → deliver path against a faux-model worker session, so the
  verdict semantics are covered with no provider. One integration test omits the stub so the real
  `runReviewSubagent` creates a delegated child (faux model, scripted verdict) and exercises child
  creation → request_changes → canonical finding resolution → re-review → approve end to end.
  `requestReview.test.ts` pins the pure parsing/compose rules.
