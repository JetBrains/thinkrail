---
id: module-pi-subagents
type: module-design
status: active
title: pi-subagents — the Agent tools over the delegation core
parent: architecture
depends-on: [module-pi-delegation]
tags: [pi-extension, subagents]
---

## Responsibility

`pi-subagents` is the **first consumer of [[module-pi-delegation]]** and the extensibility proof of
that framework: the LLM-facing subagent capability. It owns exactly what is subagent-specific —
the `Agent` + `get_subagent_result` tools, agent definitions (discovery / precedence / trust), the
definition → spawn mapping, and background-completion delivery. It contains **zero private
child-assembly code**: everything session-shaped goes through the core's `SessionOptions`. How each
choice was settled: the decision log below.

## Public surface (the barrel, `index.ts`)

- **default export** — the zero-config pure-pi extension entry (the `pi` manifest points here);
  builds its own `DelegationService` with default bindings, projecting the parent off the tool
  `ExtensionContext` at spawn time. The projection includes the public `modelRegistry`, allowing
  the core's self-created runtime to mirror provider registrations made by other extensions before
  each child spawn without inspecting their configuration or relying on pi's private runtime field.
  It also carries `isProjectTrusted`, so a pure-pi child inherits its session's project trust
  instead of pi's trusted default.
  **The fallback service is session-scoped in lifetime**: on `session_shutdown` the extension
  awaits `disposeChildrenOf(parent)` and drops the service, so a
  vanilla-pi background child never outlives its parent session burning tokens with an
  undeliverable completion (PR #302 review finding). An embedder-injected service is deliberately
  untouched — its lifecycle belongs to the embedder (ThinkRail cascades in `removeSession`).
  Default and legacy factories own their completion lifetime per factory invocation: reload ends that
  lifetime, while parent-turn abort does not. Late tool updates are dropped by Pi after the tool returns.
- `createSubagentsExtension(options?)` — the compatible runner-scoped extension factory. Options include
  `service?`, `delegationRoot?`, `scope?`, `isEnabled?`, `isAgentEnabled?(name)`, `canDeliverCompletion?`,
  `defaults?(name)` (portable `AgentDefaults`, captured at `turn_start` for each advertised definition), and
  `availableModels?(ctx)` (optional host model-list projection for `Agent` model resolution; absent
  reads `ctx.modelRegistry.getAvailable()`).
- `createSubagents(options: SubagentsExtensionOptions & { service: DelegationService })` — an explicitly
  retained, portable parent owner exposing only `extension`, `flushCompletions({ atTurnEnd? })` and
  synchronous `dispose()`. Its injected service remains embedder-owned. One immutable parent identity is established
  at first `session_start`; reusing the owner for another parent rejects. The current sender, pending
  completion claims, flush guard and permanent closed flag live outside reinvoked extension callbacks.
  Reload shutdown only identity-safely unbinds the old sender; the next `session_start` binds the new
  sender and flushes retained outcomes. Other shutdown reasons and explicit disposal permanently close
  delivery, clear pending claims and ignore future outcomes; rebinding cannot reopen it. Embedders must
  explicitly dispose the owner because Pi's `AgentSession.dispose()` emits no extension shutdown event.
  The foreground error-details stash remains runner-local.
- `isEnabled` controls tool availability and launch, independently of completion delivery. It defaults
  to enabled, removes both tools from the active set at `session_start` when false and is rechecked before
  child assembly and after asynchronous setup, immediately before `runQueued`. A late disable disposes
  that unstarted child before rejecting. `canDeliverCompletion` defaults to true and temporarily gates
  both transcript append and automatic wake-up, without closing the owner or losing pending outcomes.
  An embedder flushes after a provisional deletion rolls back or registration becomes addressable.
- `isAgentEnabled(name)` defaults to true. It filters the per-turn advertised definition snapshot and is
  checked live before assembly, after asynchronous child setup (a newly disabled unstarted child is
  disposed) and when a run leaves the concurrency queue (its first `onUpdate`, the `running` transition):
  a disabled role is then cancelled through `ChildHandle.abort` with reason `Subagent "<name>" is
  disabled.` before any provider work — a foreground call rejects with that message, a background run
  completes `aborted` with it as `abortReason`. Every refusal uses that message. Definition/model pins
  remain snapshotted; availability is live. Running children and completion delivery are unaffected.
- `SUBAGENT_COMPLETION_MESSAGE` — the custom-message type the web's background result row keys on;
  `SubagentCompletionDetails` (the run's `DelegationRunDetails` plus `delivery: CompletionDelivery` —
  `wake` | `run` | `appended`, see Result delivery), mirrored into `@thinkrail/contracts`.
- Definitions: `AgentDefinition`, `discoverAgentDefinitions`, `parseAgentDefinition`,
  `BUILTIN_AGENTS`.
- Mapping: `toSpawnMapping`, `resolveModelRef`, `resolveDefinitionThinking`, `buildChildSystemPrompt`, `RECURSION_GUARD_TOOLS`.

## The tools

| Tool | Behavior |
| --- | --- |
| `Agent({ subagent_type, task, model?, run_in_background? })` | Snapshots definitions before each parent model turn (editable mid-session), then maps the named one plus the optional invocation model to `SessionOptions` and spawns via `createChild` + `runQueued`; the description and execution closure use that same snapshot, so a mid-session edit cannot make advertised model policy disagree with execution. Model precedence is definition pin → invocation model → host defaults → live parent; a definition pin silently wins over a supplied invocation value, and the available-agent description advertises each definition's model pin or call/default selection and any explicit thinking policy before use. The description also states that subagents cannot call MCP tools — children never load an MCP engine (the curated child set has none, in pi and in ThinkRail), so the parent calls them itself and passes results in the task — and that a background report arrives on its own, so the model ends its turn to wait instead of polling or sleeping. Foreground: awaits the outcome and rides the tool signal; `error` outcomes throw (tool error, reason-first) — and the error tool result **still carries the run's final `details`**: pi replaces a thrown tool error's result with `{content, details: {}}`, so the extension stashes the outcome details by `toolCallId` before throwing and re-injects them via a `tool_result` hook override (the stash is swept on `turn_end` — after finalization — and on `session_shutdown`, so a turn aborted before tool finalization cannot strand entries); a failed run's card keeps its child session id and the transcript stays openable (PR #304 review finding). Background: **never rides the parent turn's abort signal** (a detached run survives a parent abort — core-spec semantics, test-pinned); records `info.detached` so an embedder's resource summaries can tell it from a foreground run; returns `{childSessionId}` text immediately; the terminal outcome becomes a `subagent-completion` custom message delivered once under Result delivery below. Live `onUpdate` details flow to `partialResult` (REPLACE). Results bounded to 50k chars — the full text stays in the child transcript. |
| `get_subagent_result({ session_id })` | **Lineage-checked**: a child whose `record.parentSessionId` is not the calling session takes the unknown-id error path — with a shared (workspace-scoped) service, one tab must not read or mark-collected another parent's child (PR #302 review finding). Reads the core registry via `findChild` + `collectResult`: terminal → final text + details through the **same reason-first, 50k-bounded shaping** as a foreground result (marks collected, which suppresses the pending push — Result delivery; an errored run reports its `errorMessage` first — core decision #24 — and an aborted one its status and reason, so the pull never hides what the push would have said); running → status snapshot whose text says the report arrives on its own; unknown id → error naming the restart-loss case + the derived transcript path. |

Both tools register inside `session_start` (emitted by `bindExtensions`). `Agent` additionally
re-registers in `before_agent_start` for the first provider turn and at each `turn_end` for the next
one to prepare the advertised tool list. Pi captures the declaration **before** `turn_start`; never
rediscover or re-register there. Even after auto-retry backoff, execute against the advertised
definitions. At `turn_start` snapshot only host defaults for those roles, so preparation/backoff
settings changes apply but mid-turn changes do not. Clear prior snapshots first. Resolve and clone each
role independently: with a resolver configured, a missing snapshot (including resolution or clone
failure) rejects only that role before child creation. A successful `undefined` or no resolver means
inheritance, not failure. The description names the default selection
policy, not the current settings or whether a particular role has an override. Registration remains
intact while an embedder deactivates the tools: same-session re-enable and detached completion delivery
do not require extension reload or replacement.

## Result delivery

A detached outcome reaches the parent **exactly once, at the parent's next step** — through whichever
channel comes first: the push (`subagent-completion`) or the pull (`get_subagent_result`). The owner
holds outcomes itself (the `pending` set added by the detached `run.then` continuation only — no
child scanning, no second transcript or registry) and never hands one to pi's steer/follow-up queues:
pi drains follow-ups only when the run would otherwise stop, offers no per-message dequeue, and keeps
queued messages across an abort, which is how a pulled result came back as an "already handled" turn
minutes to hours later (89 % of completions in a 2026-10 log sample). Delivery points:

- **Busy parent, at a step boundary** — an eligible `turn_end` (assistant `stop`/`toolUse`, signal not
  aborted; `length`/`error` turns are left to pi's recovery) or `agent_before_settle`: every held
  outcome goes out with `sendMessage({ triggerTurn: false })` into pi's pending-custom list, which pi
  appends after the turn's tool results and before the next request, and the boundary returns
  `continue` when one should wake the parent. An embedder whose `turn_end` listener opens a gate
  calls `flushCompletions({ atTurnEnd: true })` there; a wake delivered that way is requested at the
  next `agent_before_settle` unless a later turn already carries it.
- **Idle parent** (the `ctx.isIdle()` probe bound with the sender; a stale probe holds): the held
  outcomes go out as **one batch**, the last waking outcome sent last and alone carrying
  `triggerTurn`, so a batch starts at most one run and a failed trigger send leaves the wake with an
  outcome that is still pending. This covers arrival, a flush scheduled a macrotask after `agent_settled`
  (after the host's round closer), after `session_compact`/`session_compact_failed`/`session_tree`
  (pi still counts as compacting inside those events), and an embedder's `flushCompletions()`.
  A host flush while the parent is busy does nothing; boundaries deliver. Arrival never waits for a
  pending scheduled flush, so a waking outcome has started its run before its own tick ends and an
  embedder republishing on the same change sees that run, not an idle parent with no work left
  (gating arrival on the flush was the 2026-10 spurious-unread race). The one hold is a wake pi
  defers: requested inside `agent_settled`, it leaves the parent reading idle and each deferred
  request later starts its own run, so later outcomes wait for that run's next step (released at
  `turn_start` or by the next scheduled flush, whichever comes first — a safety valve, so a settle
  emission longer than one macrotask can still queue a second wake).
- **Pull claims the push**: every delivery point drops outcomes whose child snapshot is `collected`.

`delivery` records what happened for the web's round layout: `wake` — the result started the
parent's run (the first of a waking batch); `run` — it joined a run already going; `appended` — it was
shown without waking anyone. Message shaping stays reason-first and 50k-bounded. Each send is claimed
before synchronous Pi acceptance, reentrant flushes cannot duplicate it, and a synchronous send
failure restores the claim unless disposal occurred; exactly-once means synchronous acceptance by
Pi's fire-and-forget API, not an eventual provider response. No host completion queue is involved.

## Definitions: discovery, precedence, trust

First-name-wins in trust order — **builtins → personal (`<agentDir>/agents/*.md`) → project
(`<cwd>/.pi/agents/*.md`, `<cwd>/.agents/agents/*.md`)** — so a worktree definition can never
shadow a built-in or personal name (decision 6 below), and project definitions load only when
`ctx.isProjectTrusted()`. Built-ins are **TS constants** (`builtins.ts`: scout / planner / worker /
reviewer — user-settled), not `.md` files, so they survive `bun build --compile` and get
typechecked; the `worker` alone can mutate files, and its prompt forbids history/index git
(`commit`/`add`/`stash`/`reset`/`push`): a child shares the parent's worktree and branch, so a
self-commit fragments the parent's history and detaches the work from whatever tracks it (in
ThinkRail, the per-plan-step commit map); the parent/host owns
committing, git-read stays open. User-authored definitions keep the community `.md` + frontmatter convention
(`name`, `description`, `tools`, `model`, `thinking`, `max_turns`, `inherit_project_context`,
`skills`, `extensions`; body = system prompt). Malformed files are skipped, never fatal. All four
builtins set `extensions: true` (the embedder's curated child set — inert under pure-pi
zero-config) with the spec READ tools (`spec_search`/`spec_grep`/`spec_get`/`spec_graph`) allowlisted for the
read-only roles and web tools (`web_search`/`fetch_content`) for the scout. The reviewer alone opts
into project context: its judgment depends on repository guidance, and its prompt admits only
material, reachable, unmitigated findings attributed to the named target. It must falsify candidate
findings, complete the target, deduplicate by root cause, and end with one explicit verdict; GitHub
review and thread semantics stay outside this portable role.

## The mapping (policy, not mechanism)

`toSpawnMapping`: definition + optional invocation model → `SessionOptions` + `RunOptions.maxTurns`.
The effective reference follows definition pin → invocation model → host defaults → parent inheritance. A pin discards
the invocation reference, including its thinking suffix, without resolving it. Definition and invocation share one
resolver over the session's available models; no provider substitution, custom model synthesis or
parent fallback is permitted for an unresolved explicit selection.

Resolution tiers, the first with any candidate deciding (never falling through to a looser one):
qualified exact `provider/id` → exact id → id prefix → informal word match. The text before the
first `/` qualifies only when it names an available provider (any case); otherwise it is part of a
bare id, so openrouter-style `vendor/model` ids resolve, and such an exact bare id beats a word match
inside the provider its prefix happens to name. The word match exists because callers name models
informally ("opus", "Opus 4.5", "gpt5") while real ids lead with the vendor (`claude-opus-…`): the
reference's words (lowercased, split at non-alphanumerics and letter↔digit transitions) must equal a
contiguous run of the id's words, the last one by prefix. Text containing `:` skips it, so the
colon stays the thinking delimiter and `opus:` / `opus:turbo` keep the suffix hint.

Several candidates are narrowed by family, never by registry order: they group by provider and family
(the id's non-numeric parts; a size such as `8b`, `70b` or `32k` belongs to the family) and each
group keeps its newest — highest version, then the undated alias over a dated snapshot
(`20251101`, `2024-11-20`, `0613`, `08-2024`, trailing `02-15`), then the latest date; dates of
different formats are incomparable and stay ambiguous. One survivor resolves ("opus" → the
newest Claude Opus, user-settled 2026-11: `getAvailable()` lists every catalog model of a signed-in
provider, so a strict rule would make every family name fail). Otherwise the reference is ambiguous:
different providers, families or sizes are never chosen between.

`inherit` and `parent` bypass host defaults for every unpinned field. With a definition model pin,
the model stays pinned but thinking inherits directly unless fixed by definition `thinking` or the pin’s suffix. `default` and blank values use the role defaults just like omission.
These invocation words are case insensitive and never looked up: a word cannot name a model, and `""` cannot prefix-match
every model and fail as ambiguous (#1352). Other invocation values are looked up as sent, surrounding
whitespace included. A definition pin is never read as a parent word; the frontmatter parser drops a
blank `model`.

Both definition and invocation model references accept one final `:<thinking>` suffix: `off`,
`minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Whole-reference resolution always comes first:
existing literal colon IDs and unique prefixes keep their meaning, and ambiguity fails without trying
a stripped reference. Only a missing whole reference permits suffix parsing; its nonempty base must
resolve under the same rules, with no recursive stripping. Unknown suffixes remain literal unresolved
references, with a syntax hint rather than silent default thinking. Missing and ambiguous selections
have distinct diagnostics. An ambiguous selection lists its first 20 survivors (newest per family)
as `provider/id` and asks for a retry with one of them, so a caller can recover or ask the user
without guessing. A missing selection lists the first 20 available `provider/id` refs, and a
missing invocation reference also explains how to request the parent model, so the next call can succeed. The exported
`resolveModelRef` remains identity-only and does not interpret suffixes. `resolveDefinitionThinking`
shares spawn's whole-reference-first lookup for catalog previews: explicit thinking always wins;
otherwise only a successfully resolved suffix fixes effort.

Thinking precedence is explicit definition `thinking` → suffix on the winning reference → host defaults → live parent.
Host defaults are optional; without them both fields inherit. The host projects implicit choices and
explicit new-chat values. Resolve each remaining field independently through role → global → parent.
Only a selected default model is checked, strictly by provider and id. On a miss, `stop` rejects before
assembly; `fallback` discards the entire failed layer (including effort), retrying global after a role
miss and parent after a global miss. Preserve higher-priority pins and call fields. Report fallback in
Agent text and `details.modelWarning`, including live updates, failures, detached acknowledgement,
queued/running status checks and final push/pull results. Bound failed reports after assembling the
reason, warning and any partial output, in that order. A foreground dequeue refusal also retains the
aborted run details and places any warning after the disabled reason. The warning belongs to the tool, not the delegation core or child transcript.
`createSubagentsExtension` keeps only this metadata across runner reloads, weakly keyed by child
within the factory, so pulls for surviving injected-service children retain their warnings.
Pi clamps the requested level to the selected model's capabilities; the extension neither duplicates
that policy nor changes parent state. This is syntax compatibility, not adoption of Pi's CLI resolver:
its substring/display-name matching across families, lexicographic tie-breaking and custom-ID
fallback would violate this package's ambiguity/availability contract; the only tie-break here is
newest-within-one-provider-and-family. A separate per-call thinking argument is not part of this surface.

Child system prompt = definition body → subagent bridge → env block (cwd, git branch, platform) —
**stable material first** for KV-cache prefix reuse. The
recursion guard (`excludeTools: ["Agent", "get_subagent_result"]`) is unconditional.
`extensions: true` passes through to the core's curated-set opt-in (core decision #25) — which
extensions that set holds is the **embedder's** choice, never this package's.

## Boundary

- **Allowed deps:** `pi-delegation` (through its barrel only); the pi SDK + `typebox` as
  **peerDependencies**; `node:*`.
- **Forbidden:** any `@thinkrail/*` package (must work under vanilla pi); `@earendil-works/pi-tui`
  (the pure-pi bar is default rendering); `pi-delegation/src/*` internals.
- The web card / transcript view are the *presentation* side, joined by tool name
  (`registerToolRenderer("Agent", …)`) — they live in `apps/web` (`chat/tools/subagent`), never here.

## User stop

Detached completion uses the final outcome's `details.abortReason` from [[module-pi-delegation]], not
a second stopped-child registry or UI-generated message. When it is `"user"`, the outcome is delivered
without waking the parent (`triggerTurn: false`, no boundary `continue`): it neither wakes an idle
parent, aborts a working parent nor disables later delegation.

Stopping the **parent** works the same way for outcomes held at that moment: an aborted
`agent_settled` marks them non-waking, they are shown (`appended`) once the gate allows, and the mark
survives a closed gate or a reload until the next accepted user prompt. Outcomes that finish after the
stop wake the parent as usual (user-settled, 2026-10: Stop stops the current run, not later results).
After a provider error ends a run, held outcomes wake it once, together, through
`agent_before_settle`. Permanent session shutdown suppresses delivery entirely; retained-owner reload
only pauses delivery. Standalone Pi behavior is unchanged unless its caller explicitly supplies the
user reason.

## Verification

Unit suites in-package (`bun test`) pin literal-ID/suffix precedence, informal-name tiers, the
newest-in-family tie-break (dates and sizes), ambiguity with listed candidates, definition thinking,
Pi-clamped child thinking, parent isolation and failures before child creation, including a two-extension regression where one extension
registers a synthetic provider and the zero-config subagents extension delegates through it. Public Pi
session tests check the actual retry request against the executed pin and refreshed defaults, and pin gated replay, real reload gaps, permanent closure, synchronous send failures,
reentrant flushing and default/legacy runner isolation, and Result delivery: a pulled result is never
pushed (also across Stop and the next prompt), next-step delivery on tool and final turns within one
run, several outcomes in one request, one run per idle batch, a same-tick idle wake while the
post-settle flush is pending, one run for outcomes landing inside `agent_settled`, no wake after a
parent stop, one wake after a provider error. End to end: `e2e/subagents.live.spec.ts` (`@agent` — the real host driving real children: foreground
fan-out, background completion, transcript reads). The core SPEC's pure-pi bar: **`bun run
smoke:subagents`** — this extension with default bindings under the repo-pinned vanilla pi CLI, in
an isolated throwaway agent dir; on-demand only (needs pi auth, spends real tokens), never a
commit/CI gate.

## Decision log (settled with the user, 2026-08)

0. **Own-build over third-party adoption.** Third-party pi subagent extensions were surveyed twice
   and one adoption was attempted and rolled back; the surveyed options kept mismatching our
   multi-session embedded host, compiled binary, and web renderers (subprocess spawning in some,
   process-wide registries/discovery, TUI management) — though the in-process spawn pattern two of
   them prove (pi SDK as peerDependency) is exactly what the core reuses (core decision #17). Our
   per-session-discovery fix survives upstream as tintinweb/pi-subagents PR #223 (no longer a
   dependency).
1. **Portable workspace package** — a pure-pi extension (pi SDK as a `peerDependency`) consuming
   `pi-delegation`. ThinkRail's server embeds the factory per session, handing it the host-bound
   `DelegationService`; under vanilla pi the extension constructs the service with default
   bindings. It must load and work in pure pi (the core SPEC's pure-pi bar). *Supersedes the original "host-owned bundled extension" decision — reversed in the PR #261
   review round; research + rationale: core decision log #17–21.*
2. **Tool naming: Claude Code style** — `Agent` (spawn; models are trained on the convention) +
   `get_subagent_result` (collect detached results). No `steer_subagent`.
3. **Scope: foreground + parallel fan-out + background runs.** Parallel fan-out = several
   `Agent` calls in one message (pi runs a batch's tool calls concurrently; the core's semaphore
   paces them) — no `tasks[]`/chain DSL, the model sequences chains itself.
4. **Transcripts persisted, openable anytime** — children are hidden pi sessions on disk; the web
   card links a read-only transcript view that works during the run, after completion, and after a
   host restart. Background completion delivery (Result delivery and the User stop policy above)
   is lost on host restart and suppressed once its session is shutting down —
   accepted; the transcript survives regardless.
5. **Built-in agents: a small curated set** tuned to ThinkRail's spec-first workflow (roster +
   TS-constant form: Definitions above); personal + worktree definitions add more.
6. **Precedence/trust: worktree definitions can never shadow built-in or personal names** (mirrors
   the skills invariant; community libs order it the other way — that enabled the "repo ships
   `Explore.md`" attack). Worktree defs ride the project's existing trust posture (same as
   pi-native `.pi` resources); no separate admission gate (earlier user decision).
7. **Child context: narrow by default, per-definition opt-ins.** A child sees the definition body
   + the env block (contents: The mapping above) + the task; opt-ins: `inherit_project_context`
   (worktree AGENTS.md), `skills:` (explicit list). No parent-conversation inheritance;
   fork-mode inheritance is the recorded growth path (core `origin: fork`). Basis (2026-08,
   source-verified): the reference implementations split between narrow-by-default with opt-ins
   (nicobailon — most adopted at 3.1k★ / 56k dl/wk — gotgenes-replace, tintinweb) and
   project-aware (pi example, gotgenes-append); nicobailon's narrow model was chosen as the
   cleanest base for a multi-pattern system, with gotgenes' KV-cache prompt ordering (stable
   material first) adopted within our own layout.
8. **Per-call models are an unpinned-definition fallback.** `Agent.model` lets the parent choose any
   unambiguous model available in its retained runtime generation when the definition has no `model`,
   by full ref or informal name (The mapping above).
   A definition pin silently wins over a supplied call value (user-settled) rather than failing or
   becoming overrideable; the tool's available-agent list exposes that pin so precedence is visible.
   Definition discovery is snapshotted per parent model turn, preventing a live edit from splitting
   the advertised pin from the execution closure. With neither source set, host defaults may override parent inheritance.
9. **Detached results are held by the owner and delivered at the next step** (2026-10, user-settled
   after cross-provider design review). Follow-up delivery let the model poll during a run and then
   re-deliver the pulled result at run end (or after the next prompt, following an abort). Rejected:
   dedupe only at run end (the model keeps polling with `sleep`), steering at `turn_end` (one-at-a-time
   lane, survives aborts, leaves a pull window), boundary `custom_message` drafts (pi drops the whole
   chain when any extension's draft is invalid, so a claimed outcome could vanish), prompt-only
   guidance and web-only hiding (the extra turn and context growth stay).
