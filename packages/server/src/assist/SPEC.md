---
id: submodule-server-assist
type: submodule-design
status: active
title: assist — ad-hoc one-shot tasks
parent: module-server
depends-on: [submodule-server-agent]
tags: [pi, oneshot, public-surface-checked]
---

## Responsibility

Small, **best-effort** agentic helpers that run a single cheap-model completion — the "ad-hoc one-shot
task service." Each task owns its prompt, output parsing/guards, and graceful-degrade fallback; it never
blocks or crashes its caller. The current task drafts a completed plan's summary when the agent wrote
none. Naming chats and workspaces is **not** an assist task: the main agent names them through
`set_title` (see [[submodule-server-agent]]), because every helper-model naming scheme produced names
users wanted to fix. PR descriptions are the second task, agent definitions for the agent editor the third. The tasks are a **library
surface** — no wire method; consumers are host-side flows.

## Boundary

- **Owns:**
  - The task catalog + their prompts, output guards, and fallbacks. Always time-boxed
    (`AbortSignal.timeout`) and bounded (`maxTokens`).
  - `setOneShotRunner(fn)` — a test seam swapping the one-shot runner (default = `agent.completeOnce`) so
    tasks unit-test against a fake with no pi/auth/network.
  - `suggestPlanSummary(steps)` \u2192 a short **Markdown** handoff note for a COMPLETED plan, drafted from its
    finished steps (`{ title, summary?, verification? }[]`, built by the caller \u2014 assist reads no store),
    through the same tool-free cheap-model path, or `null` (best-effort: `null`, never throws, on no auth /
    timeout / no usable steps / empty output). `toPlanSummary(raw)` is the pure output guard (strip a code
    fence and a leading `Summary:` label, clamp length, then reshape into `## Summary` / `## Changes` /
    `## Testing` — a missing section gets a placeholder, and a missing Summary takes the text before the
    first heading; `null` when empty). The host persists the result
    only when non-null; it never overwrites an agent-authored `plan.summary`.
  - `suggestPrDescription(input)` → a Markdown PR/MR description drafted from the caller-built input
    (`{ branch, base, commits, diffStat, plan?, template? }`, already bounded by `pr`), or `null` on the same
    best-effort terms. With a `template` the draft keeps the template's headings and checklist and fills
    their bodies; `toPrDescription(raw)` is the output guard (strip a code fence, clamp length, `null` when
    empty).
  - `draftAgentDefinition(input)` → the text of an agent definition file drafted from the user's
    description for the agent editor's Generate, or `null` on the same best-effort terms. The caller builds
    the input (`{ description, schema, allowance, agents, tools, examples }` — pi-subagents' key list, the
    live ceiling, the existing agents, the tool names and two templates as examples); it is one call on the
    **default** tier (a definition needs judgement, not the cheap model), 3000 tokens, 60 s.
    `toAgentDefinitionText(raw)` is the guard (strip a code fence and any preamble before the first `---`,
    clamp length, `null` without a closed frontmatter block). The host parses the result and returns it
    unsaved; a `null` is the one place the caller reports an error, since the user asked for the draft.
- **Public surface (barrel):** `setOneShotRunner`, `suggestPlanSummary`, `toPlanSummary`,
  `suggestPrDescription`, `toPrDescription`, `draftAgentDefinition`, `toAgentDefinitionText`,
  `OneShotRunner`, `PlanSummaryStep`, `PrDescriptionInput`, `AgentDraftInput`.
- **Allowed deps:** `agent` (the `completeOnce`/`OneShotRequest`/`OneShotResult` primitive, via its
  barrel); Node.
- **Forbidden:** `host`; **`@earendil-works/pi-ai` / `pi-coding-agent` directly** (model access + dispatch
  belong to `agent`); reaching into another feature's internals.

## Get right

- Every task **degrades to `null`** — a failure must never block its caller or surface as an error. Wrap
  the runner call; the caller decides what (if anything) to write instead.
- Never trust model formatting: cap `maxTokens`, then normalize/clamp the text yourself.
- These are stateless, side-effect-free `fetch`es on the shared loop (no disk, no tools) — safe to run in
  parallel; no manager/registry needed.
