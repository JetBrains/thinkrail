---
id: submodule-server-host-subagent-batches
type: submodule-design
status: active
title: subagent batches — best-of-N in isolated worktrees, compared blind
parent: submodule-server-host
depends-on: [submodule-server-host, module-contracts, module-pi-subagents, submodule-server-workspaces]
references: [submodule-server-agent, submodule-server-git, submodule-server-projects, submodule-web-chat-batch]
tags: [host, subagents]
---

## Responsibility

Run one task as several candidates side by side and let the user apply the best (design B3, user-settled
2026-12-18; every candidate uses the chat's model unless the user picks another). The host owns the batch:
its record, its candidates' launches, their checks and notes, the blind projection, and Apply winner.
Files: `subagentBatches.ts` (the batch) and `checkRuns.ts` (project checks in a worktree). The record is
`SubagentBatch` ([[module-contracts]] Subagent batches), shaped so the parallel batch of design B4 extends
it (`kind: "parallel"`, `order`, per-member ownership and out-of-bounds files).

## Start

`subagentBatch.startBestOf` refuses a chat without a project (`ISOLATED_UNAVAILABLE`), a size outside 2–4,
check commands that are not the project's (`projects.projectCheckCommands`), and — as `BATCH_LIMIT` — more
candidates than the workspace runs at once (its subagent concurrency, at most 4) or than its free isolated
slots (`subagentIsolatedMax` − unapplied worktrees − other batches' members not yet started). It shuffles
the labels A–D over the candidates (`shuffleLabels`, Fisher–Yates over an injectable random source), saves
the record (`subagent-batches.json`, every member's model kept) as `preparing`, publishes it and returns;
the members then start **one at a time in label order** through agent's `startUserSubagent` with
`access: "isolated"` and `batch: { id, kind, label, size }` ([[module-pi-subagents]] User runs › Batches):
one shared base snapshot (the batch id is the base key), one shared ledger (size × the preset's turns,
capped at the tree maximum), no launch message and no delivered result. Sequential starts follow the
measured copy-on-write cost (about 18 s per worktree on this repository, no faster in parallel); the
Compare tab says a candidate is preparing. A refused member is `refused` with the reason and the rest go
on. A plan (`plan: { childSessionId, planPath }`) goes through agent's `decidePlanForBatch`: the plan is
claimed and read fresh, its text is the task (`.thinkrail/context` is absent from worktrees), and the chat
records a non-waking `plan-decision` with `decision: "best-of"` and the batch id.

## Settle, checks, notes

The isolated settle (`subagentIsolation.settle`) hands each member's outcome to `noteBatchMemberSettled`:
status, usage, duration, the model it really ran on, its worktree summary and its changed files
(`git.treeFileChanges`, at most 500). An outcome that arrives before its launch returned is held until it
does. A member settled `ready` runs the batch's checks in its worktree (`runChecks`): one command after
another, **serial per workspace** (one queue per workspace id, so candidates never load the machine
together), each through the user's shell with stdout and stderr together, a 10-minute limit, the last 8 KB
of output and `passed` / `failed` / `timeout` / `error`. `runChecks` again (all settled members, or one)
replaces a member's results. `subagentBatch.reviewNotes` runs one hidden read-only reviewer per settled
member **in that member's worktree** (agent's `runReviewSubagent` with its `cwd`, the review model and
effort settings), told to judge the change against the task only and never to mention or compare other
implementations; its final text (4,000 characters at most) is the member's notes. When no member is
pending, preparing or running the batch is `settled`.

## Blind

A batch is blind until the user reveals it or applies. The wire projection (`projectBatch`, every read
and push) drops members' models; the chat's Resources summaries (agent's `setSubagentBatchViews`) carry
`batch: { id, kind, label }` and no `model` or `thinkingLevel`; `subagent.getTranscript` blanks a blind
member's assistant `provider`, `model` and `api` (`blindTranscript`). Costs stay visible, so prices can
hint; candidates may name themselves in their text. Blindness steers the comparison, it is not secrecy.

## Apply and discard

`subagentBatch.apply` needs a settled batch and a member with a worktree record; it reveals the batch, then
applies through `workspaces`' isolated apply (`apply`, or `markers` after a conflict). A conflict writes
nothing, discards nothing and answers the member's `conflict` summary, so the Compare tab opens the
isolated conflict dialog. Only after a clean apply are the other members' worktrees discarded (a failure is
logged and leaves that one), checks and notes stopped, the batch `applied` with its `winner`, and the chat
given one `subagent-batch` message (`appendHostNoticeToSession`, never waking): the winner, each
candidate's model, status, size and checks, and the task. Apply is always the user's: it ignores the
chat-applies setting. `subagentBatch.discard` (settled only) discards every unapplied worktree;
`subagentBatch.stop` stops launching and stops every running member (they settle `aborted`, still
applicable). Deleting the chat or archiving its workspace drops its batches with the worktrees.

## Restart

`sweepSubagentBatches` runs after the isolated sweep: a running member becomes `interrupted` (its
worktree is kept and applicable), a member that never started becomes `aborted`, unfinished checks are
dropped (Run checks again), running notes fail, and the batch settles. Batches of removed workspaces go.

## Verification

`subagentBatches.test.ts` drives real chats on the faux provider with real git worktrees: two candidates
share one base, labels follow the injected random source, models are withheld from the projection, the
Resources summaries and the transcript until Reveal, checks pass and fail per worktree, Apply lands the
winner and discards the other with a non-waking result message; a conflicting winner writes and discards
nothing and Discard batch then removes every worktree; reviewer notes run in each worktree; the fan-out
and free-slot limits answer `BATCH_LIMIT`; the restart sweep. `checkRuns.test.ts` pins order, output,
timeout, the 8 KB tail, the per-workspace queue and abort.

## Decisions

- **Candidates start one at a time.** Parallel copy-on-write measured no faster, and a later candidate
  starting later is shown rather than hidden.
- **No model ranks.** Checks passed, then finished before stopped or failed, then label; reviewer notes
  are per candidate and never comparative.
- **Stop or wait before applying.** Discarding needs settled worktrees, so Apply refuses a live batch
  rather than discarding mid-run.
- **Checks run only the project's list**, as configured for verify subagents, never a command from the
  request.
