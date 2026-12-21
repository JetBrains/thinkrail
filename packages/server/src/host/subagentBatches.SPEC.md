---
id: submodule-server-host-subagent-batches
type: submodule-design
status: active
title: subagent batches — best-of-N compared blind, and parallel parts applied in order
parent: submodule-server-host
depends-on: [submodule-server-host, module-contracts, module-pi-subagents, submodule-server-workspaces]
references: [submodule-server-agent, submodule-server-git, submodule-server-projects, submodule-web-chat-batch]
tags: [host, subagents]
---

## Responsibility

Run one task as several candidates side by side and let the user apply the best (design B3, user-settled
2026-12-18; every candidate uses the chat's model unless the user picks another), and run one change as
parts that each own their files, applied in order and integrated by the chat (design B4, Parallel below).
The host owns the batch: its record, its candidates' launches, their checks and notes, the blind
projection, Apply winner, and a parallel batch's ordered apply, integration checks and result. Files:
`subagentBatches.ts` (the batch) and `checkRuns.ts` (project checks in a worktree). The record is
`SubagentBatch` ([[module-contracts]] Subagent batches, Parallel batches).

## Start

`subagentBatch.startBestOf` refuses a chat without a project (`ISOLATED_UNAVAILABLE`), a size outside 2–4,
check commands that are not the project's (`projects.projectCheckCommands`), and — as `BATCH_LIMIT` — more
candidates than the workspace runs at once (its subagent concurrency, at most 4) or than its free isolated
slots (`subagentIsolatedMax` − unapplied worktrees − other batches' members not yet started), and — before any
batch or plan decision exists — an agent the chat may not start isolated: agent's `checkUserSubagent` asks the
chat's owner for `{ agent, access: "isolated" }` against its effective allowance (its own profile ∩ the
Settings/workspace ceiling, [[module-pi-subagents]] User runs), so a read-only ceiling answers
`SUBAGENT_REFUSED` with the refusal and leaves the plan open. It shuffles
the labels A–D over the candidates (`shuffleLabels`, Fisher–Yates over an injectable random source), saves
the record (`subagent-batches.json`, every member's model kept) as `preparing`, publishes it and returns;
the members then start **one at a time in label order** through agent's `startUserSubagent` with
`access: "isolated"` and `batch: { id, kind, label, size }` ([[module-pi-subagents]] User runs › Batches):
one shared base snapshot (the batch id is the base key), one shared ledger (size × the preset's turns,
capped at the tree maximum), no launch message and no delivered result. Sequential starts follow the
measured copy-on-write cost (about 18 s per worktree on this repository, no faster in parallel); the
Compare tab says a candidate is preparing. A refused member is `refused` with the reason and the rest go
on. A plan (`plan: { childSessionId, planPath }`) goes through agent's `decidePlanForBatch`: the plan is
claimed and read fresh, its text is the task (`.thinkrail/context` is absent from worktrees), a chat that
could not take the decision's notice (reloading, or waiting on its open question) refuses before the batch
is recorded, and the chat then gets a non-waking `plan-decision` with `decision: "best-of"` and the batch
id through its subagent owner's notice queue (agent Plan decisions).

## Settle, checks, notes

The isolated settle (`subagentIsolation.settle`) hands each member's outcome to `noteBatchMemberSettled`:
status, usage, duration, the model it really ran on, its worktree summary and its changed files
(`git.treeFileChanges` base → head, all listed, the first 500 kept). A settle that could not record the worktree's changes still settles the
member (its worktree `interrupted`, the failure as its `error`), so the batch never waits on it. A member is
linked to its child at the worktree's `bind` (`noteBatchMemberBound`: a parallel part by its label, a best-of
candidate — whose base key is the batch id — as the one member `preparing`), so an outcome that arrives
before its launch returned finds it; nothing is held for runs that are not members. A member settled `ready` runs the batch's checks in its worktree (`runChecks`): one command after
another, **serial per workspace** (one queue per workspace id, so candidates never load the machine
together), each through the user's shell with stdout and stderr together, a 10-minute limit, the last 8 KB
of output and `passed` / `failed` / `timeout` / `error`. `runChecks` again (all settled members, or one)
replaces a member's results. `subagentBatch.reviewNotes` runs one hidden read-only reviewer per settled
member **in that member's worktree** (agent's `runReviewSubagent` with its `cwd`, `readOnly` — a read-only
profile, so the read-only bash guard keeps its bash from changing the checkout that checks and Apply read —
the review model and effort settings), told to judge the change against the task only and never to mention or compare other
implementations; its final text (4,000 characters at most) is the member's notes. When no member is
pending, preparing or running the batch is `settled`.

## Blind

A batch is blind until the user reveals it or applies. The wire projection (`projectBatch`, every read
and push) drops members' models; the chat's Resources summaries (agent's `setSubagentBatchViews`) carry
`batch: { id, kind, label }` and no `model` or `thinkingLevel`; `subagent.getTranscript` blanks a blind
member's assistant `provider`, `model` and `api` (`blindTranscript`). Costs stay visible, so prices can
hint; candidates may name themselves in their text. Blindness steers the comparison, it is not secrecy.

## Apply and discard

Apply (best-of and parallel) and Discard are **one decision per batch**: they run one at a time per batch
(`withBatchDecision`, `reviewLock`'s `createKeyedLock`) and check the batch's state inside, so of two
concurrent Applies one lands and the other answers `This batch is already decided.`; a conflict or a stop
returns and frees the batch for the next try. `subagentBatch.apply` needs a settled batch, a member with a worktree record and a chat that can take the
result's notice (agent's `assertHostNoticeReady`: not reloading, no open question — else it refuses with
nothing revealed or written); it reveals the batch, then
applies through `workspaces`' isolated apply (`apply`, or `markers` after a conflict). A conflict writes
nothing, discards nothing and answers the member's `conflict` summary, so the Compare tab opens the
isolated conflict dialog; so does a `markers` apply while a conflicted file cannot hold markers (`unmarkable`). Only after a clean apply are the other members' worktrees discarded (a failure is
logged and leaves that one), checks and notes stopped, the batch `applied` with its `winner`, and the chat
given one `subagent-batch` message through its subagent owner's notice queue (`Subagents.notify`, never
waking, so a question opened during the apply delays it rather than dropping it): the winner, each
candidate's model, status, size and checks, and the task. Apply is always the user's: it ignores the
chat-applies setting. `subagentBatch.discard` (settled only) discards every unapplied worktree;
`subagentBatch.stop` stops launching and stops every running member (they settle `aborted`, still
applicable); a parallel part still preparing ends `aborted` without starting (Parallel › Open). Deleting
the chat or archiving its workspace drops its batches with the worktrees.

## Parallel

The chat's model proposes a breakdown with `delegate_parallel` and the user approves it on its card
([[module-pi-subagents]] Parallel parts, [[submodule-web-chat-batch]]); the parts are the chat's own depth-1
children, so pi-subagents starts them (one at a time) and the host only records and applies.

- **Open.** `parallelBatchRefusal` answers the evaluation: a chat without a project, more parts than the
  workspace runs at once (its subagent concurrency, at most 4) or than its free isolated worktrees (as for
  best-of) — refused as the tool's text. `openParallelBatch` saves a `parallel` batch as `preparing` (the
  goal as `task`, the `contract`, the `toolCallId`, `order` = the approved labels, each part's `title`,
  `owns` and model, `checks` = the project's check list for integration) and hands back the handle: a part
  that did not start becomes `refused` (or `aborted` once the batch was stopped), and its `signal` is
  aborted by Stop batch: pi-subagents skips the parts not started, cancels the preparing part's worktree
  setup with it and rechecks it before launch, so a part stopped while preparing never runs (its worktree
  abandoned, the part `aborted`). The part's worktree marks it `preparing` (`IsolationRequest.batch`) and
  its `bind` links the child (`running`, the base tree), so its settle and its Resources row find the batch.
- **Settle.** As for best-of, plus: `outOfBounds` = the changed files (all of base → head) its `owns` do not
  match (`outOfBounds`, pi-subagents' matcher through agent; the first 500 kept), and `report` = the first 2,000 characters of its final
  text. No per-part checks run. When the batch settles with something to apply and the chat may apply
  (`subagentIsolatedAgentApply`), the chat gets a **waking** `subagent-batch` message (`applied: []`): every
  part's line and report, and that it may apply the batch with `apply_subagent_changes` and the batch id.
- **Apply in order** (`applyParallel`, the user's `subagentBatch.apply` with `labels` or `"all"`, or the chat's
  `apply_subagent_changes(<batch id>)` when the setting allows): the parts left (not applied, with changes, in
  `order`) go one by one through `workspaces`' isolated apply — a fresh snapshot of the workspace, merge-tree,
  then the working tree — and it stops at the first conflict (the member's `conflict` summary; the tab opens
  the isolated conflict dialog, whose markers apply that part alone) or at a part with files outside its
  `owns` that is not confirmed (`confirmOutOfBounds`; the chat can never confirm). Before anything is written,
  every part to apply is checked against its **complete** base → head diff (a head the restart recovered
  too, which never settled through the batch): a part with strays stops the apply — its `outOfBounds`
  recorded, so the tab shows them — unless the request confirms and its strays were already shown; a listing
  that fails refuses the whole apply (`BATCH_OWNERSHIP_UNCHECKED`, nothing written). A chat's apply of one
  part's own session id is refused toward the batch id, so parts land in order.
- **Finish.** Once nothing is left to apply (or Discard drops the rest after some were applied), the rest's
  worktrees are discarded (a part not applied whose record is gone reads `discarded`), the batch is
  `applied`, and the project's checks run **in the chat's workspace** (`integration`, through `checkRuns`,
  serial per workspace). Then the chat gets one **waking**
  `subagent-batch` message (`sendHostMessageToSession`): who applied what in order, each part's line
  (status, size, owns, strays), the integration checks with a failing one's output tail, the advice to add an
  "Integrate parts" TODO step and write the glue no part could, and the parts' reports (20,000 characters at
  most).

## Restart

`sweepSubagentBatches` runs after the isolated sweep, on the batches on disk at boot only (`bootSubagentBatches`,
read before the sweeps start; the host serves requests meanwhile, so a batch started then is live): a running
member becomes `interrupted` (its worktree is kept and applicable), a member that never started becomes
`aborted`, unfinished checks are dropped (Run checks again; a parallel batch's unfinished integration checks
too, and its result is then not posted), running notes fail — except checks, notes and integration checks
this host already runs again — and the batch settles. Batches of removed workspaces go.

## Verification

Parallel (`subagentBatches.test.ts`, real chats on faux): the chat's `delegate_parallel` approved through the
tool-response mailbox, both parts in their worktrees from one base with their labels in Resources, a write
outside `owns` blocked and a bash stray flagged `outOfBounds`, nothing in the workspace before apply, Apply
all stopping at the unconfirmed stray after applying the first part, the confirmed rest applied, the
integration check passing in the workspace and the waking result (applied order, strays, the integrate
advice, the reports) followed by the chat's turn; with the chat allowed to apply, the settled batch waking it
with the ready message (`applied: []`, the batch id to apply); Apply all stopping at a conflict with nothing
after it written, a part's own id refused to the chat's apply and the batch id stopping at the conflict; Stop
batch aborting the handle's signal, so parts still preparing or pending end `aborted`.


`subagentBatches.test.ts` drives real chats on the faux provider with real git worktrees: two candidates
share one base, labels follow the injected random source, models are withheld from the projection, the
Resources summaries and the transcript until Reveal, checks pass and fail per worktree, Apply lands the
winner and discards the other with a non-waking result message; a chat waiting on its open question
refuses Best of N from a plan (no batch, the plan still open) and Apply (nothing written) until answered;
a conflicting winner writes and discards
nothing and Discard batch then removes every worktree; reviewer notes run in each worktree and their bash
cannot write there; the fan-out and free-slot limits answer `BATCH_LIMIT`; the restart sweep; Best of N from a
planner's plan under a read-only ceiling refused with no batch and the plan still open. Without a model
(`subagentIsolation.prepare` driven directly): a candidate bound at `bind`; the sweep leaving a batch started after boot live and a check
this host started; concurrent Applies (and a Discard) deciding a batch once, best-of and parallel; Discard rest
marking the dropped part `discarded`; a stray after 500 listed files flagged, a recovered head's stray
stopping the chat's apply, and a failed listing refusing with `BATCH_OWNERSHIP_UNCHECKED`.
`checkRuns.test.ts` pins order, output, timeout, the 8 KB tail, the per-workspace queue and abort.

## Decisions

- **Parallel parts are the chat's children, the batch the host's.** pi-subagents spawns them (they charge the
  request's ledger and ask the chat), the host records them through the isolation seam and owns their one
  result; their own completions are not delivered, so the chat acts on parts only after they are applied.
- **Strays need the user.** Bash is not fenced, so a part may change files it does not own; applying it needs
  the user's confirmation and the chat's apply stops there. The gate is the apply-time check of the whole
  diff, not the settle's record, which a restart can skip and a display cap would truncate.
- **One decision per batch.** Worktree writes are serialized per record and target, but a batch's decision
  spans several awaits; without the batch lock two Applies of one best-of batch both landed.
- **Integration checks run once, in the workspace, after the last part.** Checks per part would test half a
  change.

- **Candidates start one at a time.** Parallel copy-on-write measured no faster, and a later candidate
  starting later is shown rather than hidden.
- **No model ranks.** Checks passed, then finished before stopped or failed, then label; reviewer notes
  are per candidate and never comparative.
- **Notes are read-only; plan review is not.** A notes reviewer only reads the diff, so it gets a read-only
  profile; the plan reviewer runs the step's checks itself (`bun test`, typecheck), which the guard would
  block, so `runReviewSubagent` leaves it without one.
- **Stop or wait before applying.** Discarding needs settled worktrees, so Apply refuses a live batch
  rather than discarding mid-run.
- **Checks run only the project's list**, as configured for verify subagents, never a command from the
  request.
