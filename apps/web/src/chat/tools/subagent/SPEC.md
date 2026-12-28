---
id: submodule-web-chat-tools-subagent
type: submodule-design
status: active
title: subagent renderers (Agent / get_subagent_result / delegate_parallel) and run-detail helpers
parent: submodule-web-chat-tools
depends-on: [module-contracts]
references: [module-pi-subagents]
tags: [chat, subagents]
---

## Responsibility

Presentational renderers for the **`pi-subagents`** capability, joined by tool name: `AgentCard` (the
`Agent` tool — also registered for `get_subagent_result`, whose result carries the same
`DelegationRunDetails`), and the pure `runDetails` module (defensive `DelegationRunDetails` readers,
usage/token/cost/duration formatters, the collapsed-header summary line, and the completion-report
helpers). The `subagent-completion` custom message a detached run injects is **not** rendered here: it is
a background result row owned by the parent chat (`BackgroundResult.tsx` over `resources`' `ResultRow`,
see [[submodule-web-chat]]), which consumes `usageCounters`, `completionReport` and `reportTeaser`. Run *liveness* is deliberately not
derived here: the transcript pane reads the host's registry `status` off each
`subagent.getTranscript` response (rationale: the parent chat SPEC's transcript-view seam).

## The rendering convention (user-settled, 2026-08, research-backed)

Surveyed: Claude Code (collapsed one-liner whose row ticks live — `Running… 45s · 12 tool uses · 30k
tokens` → `Done (…)`; detail opt-in), Codex (pinned live runtime panel + short completion notices),
OpenCode (compact clickable box → opens the child session; one-line background-completion notice).
Adopted:

- **`Agent` is a primary `ToolCard` in the frameless `row` frame — collapsed by default, but its header
  summary IS the live line** (frame user-settled 2026-12, round 5, mockup variant A: a boxed card read as a
  grey box on the grey canvas; the row reads like the transcript's bash/read steps, its expanded body
  indented behind a hairline): `role · N turns · X tok · $c · elapsed · current-step`, re-derived from each
  `partialResult.details` REPLACE snapshot. Expanded: task, live activity line, the run's model label
  (`RunModelLabel`: catalog name + effort, raw `provider/id` tooltip) beside the usage counters,
  Open-transcript action, and the final report behind a fold once terminal; a result whose details carry
  `plan` adds the parent chat's `PlanCard` and "plan ready" to the summary (design B1); one whose details
  carry `reviewLoop` adds the parent chat's `ReviewLoopStrip` and "review round n of N" (design B2); a run
  whose Resources summary carries `isolated` adds `resources`' `IsolatedChanges` from the parent chat's
  `IsolatedChangesContext` (step 8). Errors auto-expand
  (existing chrome). **Failed runs keep the transcript action**: an error outcome's thrown tool
  result still carries the run's final details — `pi-subagents` re-injects them via its
  `tool_result` override (its SPEC, PR #304 review finding) — so the `details.childSessionId` gate
  lights on both the live and hydrated paths (hydrate-pinned).
- **A background run's tool card freezes at its ack** (pi ignores `onUpdate` after the tool promise
  settles) — deliberate: the card says "started in the background", the message box's subagent bubble and Resources carry the live
  phase, and the parent chat's **result row** is the terminal signal (OpenCode's notice pattern). Its
  state uses the Resources vocabulary — an aborted (e.g. turn-capped) run reads Stopped, never success
  (PR #304 review finding).
- `completionReport` strips pi-subagents' `Subagent "<role>" (<id>) <status>:` header (the join on that
  exact content format is deliberate; an unmatched text passes through whole); `reportTeaser` is the
  report's first readable line with Markdown block markers and emphasis removed.
- `get_subagent_result` stays **routine** (folds into activity) with the same body + summary, except that
  the parent chat renders a pull of a finished run as that run's background result row
  ([[submodule-web-chat]], first receipt only).

## Breakdown card

`delegate_parallel` ([[module-pi-subagents]] Parallel parts, design B4) registers **bare, primary and
`interactive`** (not docked: the card is long and lives where the model proposed it). `BreakdownCard` reads
the call's arguments defensively (`breakdownModel.readProposal`) and, while the call is open (not streaming,
undecided, not superseded or ended), asks the host for the evaluation through
`ChatActions.checkBreakdown(args, edits)` — debounced, keyed by the edits, so the card and the tool see one
breakdown. It shows the goal, the contract, each part's label, title, agent and model (or "the chat's model"),
turn budget, owned globs and how many files they own now, every **overlap** ("B and C both own
src/shared.ts and 2 more") and the **budget projection** ("Turns: 4 × 80 = 320 > 200, this request's subagent
budget", `budgetFormula`; the turns already used when any). Actions, only while the host's `needsInput`
names this call (`interaction.state.accepting`): **Approve** (disabled while parts overlap, the check failed
or is pending), **Approve and raise budget to N** when over a limit the maximum can raise (`raiseTarget`:
what the parts need, at most the maximum), **Edit** (each part's globs as one per line, Remove part down to
two; `breakdownEdits` sends only a real change) and **Reject…** with an optional reason. The response is the
contract's `BreakdownResponse`. Decided, it shows the decision and **Open integration**
(`ChatActions.openParallelBatch(toolCallId)`, which finds the batch by its `toolCallId`); a refused call shows
the tool's text, a superseded one that the user replied in chat.

## Boundary

- **Owns:** `AgentCard`, `BreakdownCard` (+ the pure `breakdownModel`), `runDetails` (pure, unit-tested),
  and their registration (`register.ts`, side-effect imported by the parent `tools/register`).
- **Public surface:** the side-effect `register`; `runDetails`'s pure helpers (the parent chat's
  `BackgroundResult` reads the usage and report helpers).
- **Allowed deps:** parent chat primitives (`toolRegistry`, `ChatActions`, `Markdown`, `foldState`,
  `ModelEffortLabel`, `PlanCard`, `ReviewLoopStrip`);
  sibling `Collapsible`; `@thinkrail/extension-api/web` (render contracts + pure helpers);
  `contracts` (type-only + the `SUBAGENT_COMPLETION_CUSTOM_TYPE` guard family); `@remixicon/react`; `lib`.
- **Forbidden:** value-importing any `pi` package, `pi-subagents`, or `pi-delegation`; `store`/
  `transport` (renderers stay presentational — the transcript opens as the parent chat's resource tab,
  reached only through `ChatActions.openSubagentTranscript`).

## Get right

- **Render defensively:** `DelegationRunDetails` arrives as untyped `result.details` — narrow via
  `readRunDetails` (childSessionId/status/task present), never trust the shape; fall back to `args`
  (`subagent_type`, `task`) before the first update lands.
- A `relation: "peer"` call's result carries `details.peer` (`sessionId`, `title`, …) instead of run details:
  the card shows the result text and an **Open peer chat** action through `ChatActions.openChat`.
- A user's package may own these tool names. Its result has no `DelegationRunDetails`, so the card shows
  its text as is, with no counters and no transcript action.
- `partialResult` is **REPLACE** — every snapshot is complete; nothing accumulates renderer-side.
- Tool names `Agent` / `get_subagent_result` must match the `pi-subagents` capability exactly {D} the
  name is the join key.
- Token-utility styling only (no raw hex / inline `style`).
