---
id: submodule-web-chat-batch
type: submodule-design
status: active
title: Chat batch — the best-of dialog, the Compare and Integration tabs and the batch result row
parent: submodule-web-chat
depends-on: [module-contracts, submodule-web-chat-resources]
tags: [chat, subagents, public-surface-checked]
---

## Responsibility

The presentation of a **best-of batch** (design B3, user-settled 2026-12-18 with its answers): the
dialog that starts one, the Compare tab that shows its candidates side by side, and the transcript row
that records the applied winner; and of a **parallel batch** (design B4): the Integration tab that applies
its parts in order, and its result row. Everything here is props-driven; the parent chat owns the reads, the
pushes and the actions (`useBestOf.ts`, `useSubagentBatch.ts`, [[submodule-web-chat]] *Best of N*), and
the host owns the batch ([[submodule-server-host-subagent-batches]]).

## Boundary

- **Public surface:** `BestOfDialog`, `BestOfDialogProps`, `BestOfAgent`, `BestOfModel`, `BestOfSource`,
  `BestOfStart`, `SubagentBatchPane`, `SubagentBatchPaneProps`, `BatchAction`, `BatchResultTurn`,
  `IntegrationPane`, `IntegrationPaneProps`, `PartsApplyOptions`.
- **Owns:** `BestOfDialog.tsx` (the dialog and its private `BestOfForm`), `SubagentBatchPane.tsx` (the
  Compare tab body, its columns, check popovers, file matrix and Discard confirmation),
  `BatchResultTurn.tsx`, and the pure `compareModel.ts` (candidate state, ranking, the leading candidate,
  the file matrix, the likely-environment flag, what may be applied, reviewed or re-checked),
  `IntegrationPane.tsx` (the Integration tab body, its rows, the out-of-bounds confirmation) and the pure
  `integrationModel.ts` (the parts in apply order, each part's apply state, what is left to apply, which
  parts strayed).
- **Allowed deps:** contracts (types and `BEST_OF_CANDIDATES`), `@thinkrail/locales`, owned `@thinkrail/ui`
  primitives, Remix icons, and `resources`' barrel for `IsolatedConflictDialog` (the isolated conflict
  dialog, without its Discard: a candidate is discarded with its batch).
- **Forbidden:** store, transport, server packages, Pi value imports, workbench placement.

## Dialog

`/best-of [task]` in the composer and **Best of N…** on an undecided plan card open it (the parent decides
where it is offered: a v159 host, a chat with a project, subagents on, an agent that edits files). It asks
for the task — or names the plan, read fresh by the host — the agent (default `worker`, only agents whose
access is `edit` or `isolated`), how many candidates (2–4, default 3), a model per candidate (default the
chat's model, then starred and recent ones; "Candidate 1…N", never A–D, since labels are shuffled; an agent
that pins its model (`BestOfAgent.model`) shows the pin, disabled, on every candidate and sends no model,
since the host runs the pin whatever the request names), and
which project checks rank them (all on; none configured says where to add them). It shows the budget
("Up to N × 80 turns", the agent's `max_turns`) and that worktrees are prepared in turn, so the last
candidate starts later. A refusal (`BATCH_LIMIT`, a decided plan) stays in the dialog as the host's text.

## Compare tab

A `resource` tab of kind `batch` ([[submodule-web-shell-layout]]). The header names "Best of N", the
task's first line, whether it is **Blind** or **Revealed**, the batch's status and — once every candidate
settled — that the ranking is by checks passed, then finished runs, with no model's pick. Actions: Reveal
models (blind only), Reviewer notes and Run checks (settled, a worktree left), Stop batch (while any
candidate is live), Discard batch (settled, confirmed). One column per candidate, in label order: the
label and its rank (`#1`…, settled only), **Top** on the leader (`leadingCandidate`: ranked first with
changes, until the batch is decided), the state (waiting its turn, preparing its worktree — with the copy-time hint —, working,
finished, failed, stopped, interrupted, did not start with the host's reason), the model or "hidden",
changes (files and ±), cost, time, turns, checks passed, each check (✓ / ✕ / timeout / running / queued;
a finished one opens its last 8 KB of output in a popover), a ⚠ on a check every candidate failed the same
way ("more likely the environment"), reviewer notes, then Review changes (Changes on the candidate's
`isolated` scope, `candidate.label`), Compare with another candidate (the `A ↔ B` scope: base A's head),
its transcript and Run checks again. **Apply X** — primary on the leader — applies it as the winner; a
conflict opens the isolated conflict dialog (Apply with conflict markers, Decide later), and a conflicted
candidate's button reads Resolve X…. Below, the **file matrix**: every file any candidate changed, the
ones most candidates touched first, each cell the candidate's change (`+a −r`, `new +a`, deleted) or `·`.

*Decided here:* columns stay in label order and the rank is a number, so finishing checks never move a
column under the pointer; nothing ranks by model, and nothing preselects the winner.

## Integration tab

The same `batch` resource tab renders `IntegrationPane` for a `parallel` batch. The header names "Parallel ·
N parts", the goal, the status (starting one by one, working, ready to apply, nothing changed, applied and
the integration checks running, discarded) and the contract. Actions: **Apply all in order** (primary; "Apply
the rest in order" once some landed) while settled with something left, Stop batch while any part is live,
Discard batch ("Discard the rest" after a partial apply). One row per part **in apply order**: the label,
title, its run state (the Compare vocabulary), its apply state (applied, conflict, not applied yet,
discarded, nothing to apply), the globs it owns, files and ±, an out-of-bounds warning listing the files it
changed but does not own, Review changes (Changes on its `isolated` scope, labelled as an agent worktree),
Resolve… on a conflict, and its transcript. Apply all first asks to confirm when a part left to apply
strayed (the parts and their files; Apply all anyway sends `confirmOutOfBounds`); a conflict stops the
apply and opens the isolated conflict dialog, whose Apply with conflict markers applies that part alone.
Once applied, **Integration checks** list the project's checks run in the chat's workspace with the same
check rows and output popovers as Compare.

## Result row

`BatchResultTurn` renders the chat's `subagent-batch` message in the user's lane: "You → Applied
candidate B of best of 3", the winner's model and ±, and Open compare. It is an aside for rounds. A
parallel result reads "You (or Chat) → Applied 2 parts in order (A, B)" with whether the integration checks
passed, or "N parallel parts are ready to apply" for the chat's ready notice, and Open integration; it
wakes the chat, so it opens a round.
