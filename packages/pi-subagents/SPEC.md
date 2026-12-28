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
  `availableModels?(ctx)` (optional host model-list projection for `Agent` model resolution and the tiers,
  `TierCandidate`s with optional `reasoning` and `cost`; absent reads `ctx.modelRegistry.getAvailable()`),
  `modelTier?(ctx, request)` (the embedder's tier policy, Model tiers below; absent = `pickTierModel` over
  the available models), `checks?(ctx)` (the project's check commands a `verify` subagent may run, read at
  each spawn; absent = none), `planDir?(ctx)` (where the pure-pi fallback service's children write plans;
  default `<agentDir>/plans`), and the capability options of Capabilities below:
  `ceiling?()` (the user's live ceiling, read at every spawn and turn, including its `tree` budget; absent =
  the pure-pi ceiling), `readOnlyTools?` (the embedder's extra read-only tool names),
  `readOnlyBashGuard?` (the injected service's children load `createReadOnlyBashGuard`; absent or false,
  read-only subagents get no bash), `findingsContract?()` (the embedder's `FindingsContract` for `report:
  findings` agents, read at each spawn and resume; Review loops below; absent = none), `node?`
  (`SubagentNode`: set only for the owner a child loads — its session id, frozen profile, depth, ledger id
  and run signal; Nesting below), `peerHost?` (`PeerHost`, the embedder's peer chats; absent =
  `relation: "peer"` is refused as unavailable; Peers below), `peer?` (`PeerNode`: set only for the owner
  of a peer chat — its spawner, role and frozen profile, which cap what it starts), `isolation?`
  (`IsolationProvider`, the embedder's isolated workspaces; absent = `access: "isolated"` is refused;
  Isolation below) and `approveBreakdown?` (`BreakdownApprover`, the embedder's breakdown card for
  `delegate_parallel`; absent = the session's `ctx.ui.confirm`; Parallel parts below).
- `createSubagents(options: SubagentsExtensionOptions & { service: DelegationService })` — an explicitly
  retained, portable parent owner exposing only `extension`, `flushCompletions({ atTurnEnd? })`,
  `startForUser({ agent, task, model?, access?, batch? })` and `checkForUser({ agent, access? })` (User runs
  below), `checkBreakdown(input, edits?)` (Parallel parts below), `notify(notice)` and synchronous
  `dispose()`. `notify` takes an embedder's non-waking message (`OwnerNotice`: `customType`, `content`,
  `details`) into the owner's notice queue — the one the budget and `subagent-user-run` messages use —
  so it lands at once when the parent is idle and `canDeliverCompletion` allows, otherwise at the next
  delivery point, and is dropped on disposal; it never throws, so an embedder can record work it already
  started (ThinkRail's plan decisions and best-of results). Its injected service remains embedder-owned. One immutable parent identity is established
  at first `session_start`; reusing the owner for another parent rejects. The current sender, pending
  completion claims, flush guard and permanent closed flag live outside reinvoked extension callbacks.
  Reload shutdown only identity-safely unbinds the old sender; the next `session_start` binds the new
  sender and flushes retained outcomes. Other shutdown reasons and explicit disposal permanently close
  delivery, clear pending claims and ignore future outcomes; rebinding cannot reopen it. Embedders must
  explicitly dispose the owner because Pi's `AgentSession.dispose()` emits no extension shutdown event.
  The foreground error-details stash remains runner-local.
- `subagentsChildAttachment(options)` — `(ctx: ChildAttachmentContext) => ChildAttachment | undefined` for
  [[module-pi-delegation]]'s `attachChild`: a child whose frozen profile has `spawn.depth > 0` or an `ask`
  other than `none` gets a retained owner bound as its `node` (its spawn tools, its question tool, the holder
  of its children's questions), delivering only while that child's run is live, disposed on `close`. The
  pure-pi fallback service binds it too.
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
- `SUBAGENT_BUDGET_MESSAGE` (`subagent-budget`) — the top-level chat's budget-reached notice, its
  `LedgerState` in details; `TreeBudget` is the ceiling's `tree` field.
- `SUBAGENT_COMPLETION_MESSAGE` — the custom-message type the web's background result row keys on;
  `SubagentCompletionDetails` (the run's `DelegationRunDetails` plus `delivery: CompletionDelivery` —
  `wake` | `run` | `appended`, see Result delivery — `startedBy: "user"` for a user run, `plan` for a
  run that wrote one, Plan file below, and `reviewLoop` (`SubagentReviewLoop`) for a review loop round,
  Review loops below), mirrored into `@thinkrail/contracts`.
- Review loops: `FindingsContract` (`instruction`, `rounds()`, `onReport(report)`), `FindingsReport` and
  `SubagentReviewLoop` (`id`, `round`, `rounds`, `costs`).
- User runs: `SUBAGENT_USER_RUN_MESSAGE` (`subagent-user-run`) with `SubagentUserRunDetails`
  (`childSessionId`, `roleName`, `task`), `UserRunRequest`, `UserRunAdmission`, `UserRunBatch` and `batchTreeBudget` (Batches
  below), `SubagentStartError` (`code`: `refused` | `not-ready`, the refusal text as its message) and
  `USER_RUN_CREATED_BY` (the child's `info.createdBy`).
- Definitions: `AgentDefinition`, `discoverAgentDefinitions`, `parseAgentDefinition`,
  `BUILTIN_AGENTS`; the one parser `inspectAgentDefinition(markdown, source?, filePath?)` →
  `AgentInspection` (`definition?`, `problems: AgentProblem[]` — `code` (`AgentProblemCode`), `key`,
  `value`, English `message`), `parseAgentDefinition` being its `definition`; `agentDefinitionDirs(options)`
  (`AgentDefinitionDir`, the folders in trust order), `listAgentDefinitions(files: AgentFile[])` →
  `AgentListing[]` (every definition with its problems and `shadowedBy`), `MAX_AGENT_FILE_BYTES` and
  `TOO_LARGE_PROBLEM` (Authoring below).
- Authoring (Authoring below): `AgentDraft`, `AGENT_NAME_PATTERN`, `agentNameProblem`, `draftOf`,
  `normalizeDraft`, `formatAgentDefinition(draft, existing?)`, `authorAgentDefinition(draft, existing?)` →
  `AgentAuthoring`, `describeAgentSchema()`, `AGENT_TEMPLATES`, `translateClaudeAgent(markdown, fileName?)`
  → `ClaudeAgentImport` (`DroppedField`), and `previewSubagent(definition, options)` → `SubagentPreview`
  (`PreviewOptions`, `PreviewModel`, `LoweredField`, `LoweredValue`).
- Mapping: `toSpawnMapping`, `resolveModelRef`, `buildChildSystemPrompt`, `RECURSION_GUARD_TOOLS` (an
  alias of `SUBAGENT_TOOLS`, kept for embedders that read the old name).
- Capabilities: the `CapabilityProfile` / `NodeProfile` / `Ceiling` / `Allowance` types (with `Access`,
  `Ask`, `Relation`, `AgentNames`), `definitionProfile`, `rootAllowance`, `childAllowance`,
  `resolveProfile`, `deriveTools`, `isNodeProfile`, `READ_ONLY_TOOLS`, `SUBAGENT_TOOLS`; the read-only bash guard
  `createReadOnlyBashGuard(findChild)` (a tool-less `tool_call` hook for the embedder's child base set)
  and its pure checker `readOnlyCommandViolation(command, { checks? })`.
- Child tools for the embedder's child base set (Plan file and Clone below): `createPlanTool({ planDir,
  onWritten? })` with the `SubagentPlan` / `PlanWrite` / `PlanToolOptions` types, and `createCloneRepoTool(options?)` with
  its pure URL check `cloneRepoUrlViolation(url)` and `CloneRepoToolOptions`.
- Peers (Peers below): `PeerHost` (`start`, `send`, `status`, `onOutcome`), `PeerStart`, `PeerTask`,
  `PeerStatus`, `PeerReport`, `PeerReportDetails`, `PeerNode`, `PeerNotify` / `PEER_NOTIFY_POLICIES`,
  `PeerOutcome`, `PeerState`, `PEER_REPORT_MESSAGE` (`peer-report`), `MAX_PEER_REPORT_CHARS` and
  `peerReportText`; for an embedder that enforces a peer's rights itself, `createProfileBashGuard(profileOf)`
  (the read-only bash guard keyed by a session's profile; `createReadOnlyBashGuard` is it over child
  records), `armTimeLimit` and `BACKGROUND_COMMAND_TOOL`.
- Questions (Questions below): `questionBookFor(service)` → `QuestionBook` (`ask`, `answer`, `respond`,
  `forwardFrom`, `attachHolder`, `setUserChannel`, `get`, `questionsOf`, `awaitingUser`, `inSubtree`,
  `watchWaiting`, `subscribe`), `SubagentQuestion`, `SubagentQuestionDetails`, `UserChannel`, `UserReply`,
  `QuestionOrigin`,
  `QuestionAsk` / `QuestionRoute` / `QuestionState` / `QuestionAnswerer`, `SubagentQuestionError` (`code`:
  `closed` | `unknown`), `SUBAGENT_QUESTION_MESSAGE` (`subagent-question`), `NO_ANSWER_TEXT`,
  `MAX_QUESTION_OPTIONS`, and from Capabilities `ASK_TOOLS` and `ANSWER_SUBAGENT_TOOL`.
- Isolation (Isolation below): `IsolationProvider` (`prepare`, `agentMayApply?`, `applyForAgent?`,
  `batchRefusal?`, `openBatch?`), `IsolationRequest` (with `batch?` for a parallel part), `IsolatedWorkspace`
  (`cwd`, `bind`, `settle`, `abandon`, `resume?`), `IsolatedBatch`, `IsolatedBatchHandle` (`refused`,
  `signal`), `AgentApplyRequest`, `APPLY_CHANGES_TOOL`, `createIsolationGuard(findChild)` (a tool-less
  `tool_call` hook for the embedder's child base set) and its pure check `writesInside(path, cwd)`; from
  Capabilities `ACCESS_LEVELS` and `writes(access)`.
- Parallel parts (Parallel parts below): `DELEGATE_PARALLEL_TOOL`, `PARALLEL_PARTS`, `PARALLEL_LABELS`,
  `ParallelInput` / `ParallelPartInput`, `ParallelBreakdown` (`BreakdownPart`, `BreakdownOverlap`,
  `BreakdownBudget`), `BreakdownEdit`, `BreakdownResponse`, `BreakdownOutcome`, `BreakdownApprover`, the pure
  `readParallelInput`, `readBreakdownResponse`, `findOverlaps`, `outOfBounds`, `parallelAvailable(ceiling)`
  (whether a top-level chat is offered the tool: depth > 0 and access `isolated` or wider), and the glob
  matcher's `matchesGlob` and `globProblem`.
- Model tiers: `modelVendor(model)`, `pickTierModel(request, available)` and the `ModelTier` /
  `ModelVendorPreference` / `TierRequest` / `TierChoice` / `TierCandidate` types.

## The tools

| Tool | Behavior |
| --- | --- |
| `Agent({ subagent_type?, task, model?, run_in_background?, relation?, access?, spawn_depth?, spawn_agents?, background_commands?, max_turns?, max_minutes?, thoroughness?, resume?, tree_budget_turns?, notify_parent? })` | `relation: "peer"` with `notify_parent` starts a peer chat instead (Peers below), and `resume` and a pull also reach the caller's peers. The capability parameters, their refusals and the fork origin are under Capabilities below; `thoroughness` under Presets; a call with none of them behaves as before, its preset clamped to the allowance. `subagent_type` is required unless `resume` sends one of the caller's own children back (Nesting below); `tree_budget_turns` raises the request's budget. The schema is the same at every depth, so it stays cache-stable. Snapshots definitions before each parent model turn (editable mid-session), then maps the named one plus the optional invocation model to `SessionOptions` and spawns via `createChild` + `runQueued`; the description and execution closure use that same snapshot, so a mid-session edit cannot make advertised model policy disagree with execution. Model precedence is definition pin → invocation model → the definition's tier (Model tiers) → live parent; a definition pin silently wins over a supplied invocation value, and the available-agent description advertises each definition's model pin or call/parent selection and any explicit thinking policy before use. The description also states that subagents cannot call MCP tools — children never load an MCP engine (the curated child set has none, in pi and in ThinkRail), so the parent calls them itself and passes results in the task — and that a background report arrives on its own, so the model ends its turn to wait instead of polling or sleeping. Foreground: awaits the outcome and rides the tool signal; `error` outcomes throw (tool error, reason-first) — and the error tool result **still carries the run's final `details`**: pi replaces a thrown tool error's result with `{content, details: {}}`, so the extension stashes the outcome details by `toolCallId` before throwing and re-injects them via a `tool_result` hook override (the stash is swept on `turn_end` — after finalization — and on `session_shutdown`, so a turn aborted before tool finalization cannot strand entries); a failed run's card keeps its child session id and the transcript stays openable (PR #304 review finding). Background: **never rides the parent turn's abort signal** (a detached run survives a parent abort — core-spec semantics, test-pinned); records `info.detached` so an embedder's resource summaries can tell it from a foreground run; returns `{childSessionId}` text immediately; the terminal outcome becomes a `subagent-completion` custom message delivered once under Result delivery below. Live `onUpdate` details flow to `partialResult` (REPLACE). Results bounded to 50k chars — the full text stays in the child transcript. |
| `write_plan({ content })`, `clone_repo({ url })` | Child-only tools a definition opts into by listing them (Plan file and Clone under Presets). |
| `ask_parent` / `ask_user({ question, options?, context?, approval? })` | The one question tool of a child whose `ask` is `parent` / `user` (none for `ask: none`); at most 4 options. Fixed text and schema, registered once per child, so it is cache-stable. Waits inside the call for the answer (Questions below). |
| `answer_subagent({ question_id, answer? \| forward? \| decline? })` | A parent's reply to a question it holds; exactly one of the three. Granted with the spawn tools (`spawn.depth > 0`) and registered by every owner. Lineage-checked: only the holder answers. |
| `apply_subagent_changes({ session_id })` | A top-level chat's way to apply its isolated child's clean changes itself — or, given a `delegate_parallel` batch id, every part in order — active only while the provider's `agentMayApply()` answers true (re-read at `session_start` and each `turn_end`; an embedder may switch it at once — Isolation below). |
| `delegate_parallel({ goal, contract, parts: [{ title, subagent_type?, task, owns, model? }] })` | A top-level chat splits one change into 2–4 parts that isolated workers implement at once; the user approves the breakdown first (Parallel parts below). Offered only with an isolation provider and a ceiling that spawns (`depth > 0`) at `isolated` or above; fixed text and schema. |
| `/agent <name> <task>` (command) | The pure-pi door to a user run (User runs below): starts the named agent detached and notifies its id or the refusal. Registered by a top-level owner only. |
| `get_subagent_result({ session_id })` | **Lineage-checked**: a child whose `record.parentSessionId` is not the calling session takes the unknown-id error path — with a shared (workspace-scoped) service, one tab must not read or mark-collected another parent's child (PR #302 review finding). Reads the core registry via `findChild` + `collectResult`: terminal → final text + details through the **same reason-first, 50k-bounded shaping** as a foreground result (marks collected, which suppresses the pending push — Result delivery; an errored run reports its `errorMessage` first — core decision #24 — and an aborted one its status and reason, so the pull never hides what the push would have said); running → status snapshot whose text says the report arrives on its own; unknown id → error naming the restart-loss case + the derived transcript path. |

In ThinkRail a user's package that registers either name replaces both tools
([[submodule-server-agent]] § Sub-agent tool owner); this package does not know about it.

Both tools register inside `session_start` (emitted by `bindExtensions`). `Agent` additionally
re-registers in `before_agent_start` for the first provider turn and at each `turn_end` for the next
one; pi replaces the same-name tool immediately, so each turn receives one definition snapshot for
both its description and execution while edits remain live without `/reload`. Registration remains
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
reviewer / advisor / researcher — user-settled, profiles in the Presets table below), not `.md` files, so
they survive `bun build --compile` and get typechecked. The read-only and verify roles keep `bash` for
inspection (the advisor and planner have none) and their prompts say what it may run — the guard
enforces it. The `worker` alone can mutate files, and its prompt forbids history/index git
(`commit`/`add`/`stash`/`reset`/`push`): a child shares the parent's worktree and branch, so a
self-commit fragments the parent's history and detaches the work from whatever tracks it (in
ThinkRail, the per-plan-step commit map); the parent/host owns
committing, git-read stays open. User-authored definitions keep the community `.md` + frontmatter convention
(`name`, `description`, `tools`, `model`, `thinking`, `max_turns`, `inherit_project_context`,
`skills`, `extensions`; body = system prompt), plus the flat capability keys `relation` (`worker`,
`fork` or `auto`), `relations` (the list a call may choose from), `access` (`read-only`, `verify`,
`isolated`, `edit`), `ask`, `spawn_depth`, `spawn_agents` (a list or `all`), `background_commands` and `max_minutes`
(`max_turns` is `budget.turns`), the model keys `model_tier` (`fast` | `strongest`), `model_vendor`
(`other`) and `max_per_request`, `model_invocable` (`false` makes an agent user-only: User runs
below; any other value leaves it model-invocable) and `report: findings` (the embedder files the agent's
findings: Review loops below; any other value is ignored). `inspectAgentDefinition` reports each such value
as a problem (`invalid-value`, or `reserved-value` for `peer`) saying what happens instead, and
`no-frontmatter` / `missing-name` / `missing-description` / `missing-prompt` for a file that cannot load. A
file over 256 KiB (`MAX_AGENT_FILE_BYTES`) is skipped like a malformed one. An invalid capability value takes the most restrictive setting
(`worker`, `read-only`, `none`, depth 0, background off, `relations: [worker]`; the reserved
`peer` counts as invalid) and never skips the file; invalid budgets, tiers, vendors and caps
are ignored, like `max_turns`. A definition without
`access` keeps its tool list exactly while its effective access is the one inferred from it
(read-only when it lists none of edit, write, bash, powershell; no list infers edit; a list of only
`+name` / `-name` entries changes the default tools, so it infers edit while a default write tool is left); spawns default
to 0, background to off and relation to worker. Malformed files are skipped, never fatal. Every
builtin sets `extensions: true` (the embedder's curated child set — inert under pure-pi
zero-config) with the spec READ tools (`spec_search`/`spec_grep`/`spec_get`/`spec_graph`) allowlisted for the
local read-only roles and web tools for the scout and researcher. The reviewer alone opts
into project context: its judgment depends on repository guidance, and its prompt admits only
material, reachable, unmitigated findings attributed to the named target. It must falsify candidate
findings, complete the target, deduplicate by root cause, check up to 5 claims from the request
(Verified / Refuted / Unverifiable with evidence, running the checks where it can), and end with one
explicit verdict; GitHub review and thread semantics stay outside this portable role.

## Authoring

The agent editor's half of definitions (ThinkRail's Settings › Agents; user-settled 2026-12-18, step 6 of
the editor design). One parser and one writer, so what the editor saves is what discovery loads.

- **Listing.** `listAgentDefinitions` takes the files of `agentDefinitionDirs` in trust order (an embedder
  reads them with its own file rules) and returns the built-ins, then every file — a file that cannot load
  keeps its frontmatter name or file name and its problems, and never claims a name; a loading one that
  loses to an earlier same-named definition carries `shadowedBy`. `discoverAgentDefinitions` is that listing's
  winners over the same folders.
- **Writing.** `formatAgentDefinition(draft, existing?)` writes the known keys in a fixed order (lists
  comma-separated, a scalar quoted when it would otherwise read differently, newlines in the description
  folded); over an existing text it rewrites each known key in place — the first occurrence, with a
  top-level key's indented or `- ` continuation lines, later duplicates dropped — keeps every other line,
  comment and key in its order and the file's line ending, and appends new keys at the end. The body is the
  draft's prompt. `authorAgentDefinition` normalizes the draft (`normalizeDraft`: trimmed text, deduplicated
  lists, the defaults `modelInvocable: true`, `inheritProjectContext: false`, `extensions: false` dropped),
  formats it, inspects the text and adds a `round-trip` problem for every key whose value reads back
  differently without a parser problem of its own; a writer refuses to save while any problem remains.
- **Names.** A new or renamed agent's name matches `AGENT_NAME_PATTERN` (`^[a-z0-9][a-z0-9-]{0,63}$`,
  `agentNameProblem`); existing files keep whatever name they have.
- **Templates** (`AGENT_TEMPLATES`, decision 12's specialists): debugger (worker, edit, asks its parent,
  starts scouts, background commands, 60 turns / 20 minutes, thinking high), security-auditor (read-only,
  never asks, starts scouts, 40 / 15, strongest tier), docs-writer (edit inferred from its tools, no bash,
  asks its parent, 30 / 10, the parent's model) and test-runner (verify, never asks, 20 / 10, fast tier).
- **Claude Code import** (`translateClaudeAgent`, a one-time copy): `name` (lowercased into the name rule,
  else the file name), `description` (folded to one line), the body, `tools` (Read → read, Grep → grep, Glob
  → find, LS → ls, Edit and MultiEdit → edit, Write → write, Bash → bash, WebFetch → fetch_content, WebSearch
  → web_search; Task / Agent → `spawn_depth: 1` with any agent), `disallowedTools` (subtracted from the
  listed tools, or from all of them when none are listed), `model` (haiku → fast tier, opus → strongest,
  inherit → the parent's, sonnet → the parent's with a note, anything else pinned), `permissionMode: plan` →
  read-only, `maxTurns`, `skills`. Dropped with a reason: `mcp__*` tools, other tools, `mcpServers`,
  `hooks`, `memory`, `background`, `color`, other permission modes and any unknown key; `isolation:
  worktree` → `access: isolated` (dropped under `permissionMode: plan`, which stays read-only, and for any
  other value). It reads the subset of YAML those files use (quoted and block scalars, flow and
  block lists).
- **Preview.** `previewSubagent(definition, { ceiling, availableModels, parent?, tierModel?,
  readOnlyTools?, guardedBash? })` is what a chat starting the agent would get: the preset at depth 0
  clamped to `rootAllowance(ceiling)`, each lowered field (`lowered`: from → to; the root allowance's limits
  are all the settings'; background commands count only when the ceiling turns them off — when a lowered
  access takes them away, the access is what was lowered), the tools through the same derivation as the mapping (`definitionTools`), the
  model (a pin resolved like The mapping's, with `missing` / `ambiguous`; a tier through the embedder's
  `tierModel` or `pickTierModel`, with its note; else the parent's), the thinking and whether the ceiling
  allows peer chats.

## The mapping (policy, not mechanism)

`toSpawnMapping`: definition + optional invocation model → `SessionOptions` + `RunOptions.maxTurns`.
The effective reference follows definition pin → invocation model → the tier's model (`tierModel`, asked
only when neither applies; Model tiers below) → parent inheritance. A pin discards
the invocation reference, including its thinking suffix, without resolving it. Both sources share one
resolver over the session's available models; no provider substitution, custom model synthesis or
parent fallback is permitted for an unresolved selection.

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

The invocation words `inherit`, `parent` and `default` (any case) are the parent-inheritance spelling
models carry over from Claude Code. They and a blank value (empty or whitespace only) count as no
invocation model and are never looked up: a word cannot name a model, and `""` cannot prefix-match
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
missing invocation reference also says that leaving `model` out uses the parent's model, so the next call can succeed. The exported
`resolveModelRef` remains identity-only and does not interpret suffixes.

Thinking precedence is explicit definition `thinking` → suffix on the winning reference → live parent.
Pi clamps the requested level to the selected model's capabilities; the extension neither duplicates
that policy nor changes parent state. This is syntax compatibility, not adoption of Pi's CLI resolver:
its substring/display-name matching across families, lexicographic tie-breaking and custom-ID
fallback would violate this package's ambiguity/availability contract; the only tie-break here is
newest-within-one-provider-and-family. A separate per-call thinking argument is not part of this surface.

Child system prompt = definition body → the embedder's findings instruction for a `report: findings`
definition (Review loops) → subagent bridge (plus, for a fork, one paragraph saying the
conversation before the task is the parent's) → for a `verify` child with checks, `## Checks you may run`
listing them → env block (cwd, git branch, platform) — **stable material first** for KV-cache prefix
reuse. Per-call text (thoroughness) goes into the task message, notes (the vendor fallback) into the
result; neither enters the system prompt. The tool set and `maxTurns` come from the effective
profile (Capabilities below), not an unconditional recursion guard. `extensions: true` passes through
to the core's curated-set opt-in (core decision #25) — which extensions that set holds is the
**embedder's** choice, never this package's. The user's own extensions load in every child of a host
that projects them, whatever `extensions` says; a definition's `tools` and the access below then limit
their tools (core decision #32): a `read-only` or `verify` child gets none of their new ones.

## Capabilities

Each spawn composes a `CapabilityProfile` (`profile.ts`) — `relation` (`worker` | `fork`), `access`
(`read-only` < `verify` < `isolated` < `edit`; `writes(access)` for the two that change files), `ask` (`none` < `parent` < `user`; Questions below),
`spawn` (`depth` = levels it may start below itself, `agents` = names or `all`), `backgroundCommands`
and `budget` (`turns`, `minutes`); model and thinking stay with The mapping. Authority never grows down
the tree: the **allowance** for a spawn is the spawner's own profile intersected with the live user
`Ceiling` (lowest access/ask wins, child depth = min(spawner depth − 1, ceiling depth − child's
depth), agent lists intersect, background ANDs, budgets take the minimum), and every limit records who
set it (`parent` or `settings`). A top-level chat's own profile is the ceiling (`rootAllowance`);
`childAllowance` serves a child that spawns. The effective profile is deep-frozen into the child's
opaque `ChildInfo.profile`, which the core stores and never reads.

- **Call values above the allowance are refused, preset defaults are clamped.** A call value over its
  limit throws `Refused: <field> <value> exceeds this agent's allowance (<limit>, set by your parent |
  the user's settings). Do not retry with a higher value; use <limit> or do the step yourself.` before
  any child exists; silently clamping a call would let the model believe it holds access it lacks. The
  preset's own defaults were not asked for, so they are lowered silently. A call may grant more than the
  preset, up to the allowance. `access: "isolated"` needs the embedder's provider (Isolation below);
  `relation: "peer"` is a peer chat (Peers below), refused as not available in
  this host without a `PeerHost`; `ask` is not a call parameter, so a child asks as its preset allows within
  the allowance.
- **Tools derive from the profile** (`deriveTools`), failing closed. `read-only` and `verify` keep only
  the definition's tools that are in `READ_ONLY_TOOLS` (read, grep, find, ls, the spec read tools, the web
  read tools) or the embedder's `readOnlyTools`, plus `bash` when the read-only bash guard is bound;
  unknown and mutating tools, `+`/`-` modifiers and patterns are dropped, and a definition without a
  tool list gets exactly that allowlist. `edit` and `isolated` add read, edit, write and bash to a listed
  set, or keep pi's defaults when none is listed. `Agent` + `get_subagent_result` are added only when
  `spawn.depth > 0`, `background_command` only for an `edit` or `isolated` profile with background commands, and
  `write_plan` / `clone_repo` at any access only when the definition lists them, `answer_subagent` with the
  spawn tools, and `ask_parent` or `ask_user` by `ask`; whatever is not granted
  goes to `excludeTools`. A read-only or verify profile never has background commands (they would run
  unguarded shell).
- **`verify`** is read-only plus the project's check commands: its bash guard also allows a segment that
  starts with one of the checks word for word, with extra arguments only if none starts with `-` (so no
  `-u` / `--update-snapshots`) and none is an unquoted glob. The checks come from the embedder's
  `checks()` at spawn and are frozen into the child's `NodeProfile.checks`, so the guard and the prompt's
  `## Checks you may run` agree and a resume keeps them. A ceiling of `read-only` lowers a verify preset
  silently and refuses a verify call; a `verify` ceiling lowers `edit` presets the same way.
- **Read-only bash is enforced in code**, not by prompt: `createReadOnlyBashGuard(findChild)` is a
  `tool_call` hook that looks up the calling child's record and, for a read-only profile, blocks every
  bash call `readOnlyCommandViolation` rejects with a tool error that names the reason, lists what is
  allowed and says not to retry. The allowlist: read-only git subcommands (status, diff, log, show,
  blame, rev-parse, ls-files, ls-tree, grep, …; `branch` only listing; `-C` and `--no-pager` before the
  subcommand, any other global option such as `-c` rejected), `rg`, `grep`, `ls`, `cat`, `head`,
  `tail`, `wc`, `find`, `sort`, `uniq`, `cut`, `diff`, `jq`, `cd`, `echo`, `gh` view/list/diff/checks/
  status and search, `gh`/`glab` `api` GET reads (only `-X`/`--method GET`, headers, `--jq`,
  `--paginate` and similar read flags; `-f`, `-F`, `--input` and any other method refused), `glab` mr/
  issue/release/repo/ci view/list/diff/status, and similar plain readers. Segments may be joined by `|`, `&&` and `||` when every
  segment is allowed. Rejected: `;` and newlines, a lone `&`, `|&`, `$(`, backticks, `$` expansions,
  subshells, input redirection, output redirection except to `/dev/null` and fd duplication (`2>&1`),
  leading environment assignments, `git --output` / `git grep -O`, `find -exec`/`-execdir`/`-ok`/
  `-delete`/`-fprint*`/`-fls`, `rg --pre`, `sort -o`/`--compress-program`, `uniq` with an output file,
  and unquoted wildcards or braces for the commands with dangerous options (git, rg, find, sort, uniq,
  gh), because their expansion could produce an option. The pure-pi fallback service always binds the
  guard; an embedder binds it in `childBaseExtensionFactories` and passes `readOnlyBashGuard`.
- **Fork** (`relation: "fork"`): the child starts from the core's `fork-captured` origin, captured with
  the `before-tool-call` cut of the `Agent` call, so the in-flight assistant message — the whole tool
  batch, including sibling calls — never reaches the child; the core removes Anthropic-signed thinking
  that cannot be replayed. A fork does not share the parent's prompt cache, because its system prompt
  and tools differ.
- **Time limit** (`budget.minutes`): when the run leaves the queue a timer starts; at the limit the
  child is steered to wrap up and, 60 s later, aborted with reason `time-limit`. The timer is cleared
  when the run settles. `budget.turns` is the core's existing turn cap.
- **The ceiling takes effect as given**: a child spawns down to `depth` levels below the chat and gets
  background commands when the ceiling allows them; refusals name whoever set the limit. A call asking a
  read-only subagent for background commands is refused rather than silently dropped. The pure-pi default
  ceiling (`access: edit`, depth 1, background off) keeps vanilla behaviour.
- **The description** keeps a cache-stable order: the fixed text and one fixed paragraph about the
  capability fields, thoroughness and refusals, then the per-turn definition snapshot — each line `[model
  (pin, tier and vendor, or parent)…; relation (fork, auto, or a single allowed one); access; spawns;
  background commands; per-request cap; tools]`, from the preset before clamping and
  filtered by the allowance's agent list — and last a single `Your allowance for a subagent: …` line,
  the only part a ceiling change alters; the top-level chat's line ends with the request budget (turns,
  how far `tree_budget_turns` may raise them, the cost cap) — limits only, never spend, so it stays stable.

## Presets

The built-in roster (round 8, from the agent-types research; user-settled 2026-12):

| | scout | planner | worker | reviewer | advisor | researcher |
|---|---|---|---|---|---|---|
| relation | worker | auto | worker | worker only (`relations: [worker]`) | fork | worker |
| access | read-only | read-only + `write_plan` | edit | verify | read-only, no bash or web | read-only + web + `clone_repo` |
| ask | none | parent | parent | none | none | none |
| spawns | none | 1 level: scout | 1 level: scout, researcher, advisor | 1 level: scout | none | none |
| background | off | off | on | off | off | off |
| budget (turns / minutes) | 30 / 10 | 40 / 15 | 80 / 30 | 40 / 15 | 6 / 5, 3 per request | 30 / 10 |
| model | fast tier | parent, thinking high | parent | strongest, other vendor, thinking high | strongest, other vendor, thinking max | fast tier |
| report | prose | prose | prose | `findings` (Review loops) | prose | prose |

- **`relation: auto`** forks when the spawner is a top-level chat (depth 0) and starts a worker at any
  deeper level (`definitionProfile(definition, spawnerDepth)`). **`relations`** is the set a call may
  choose; a call outside it is refused before any child exists: `Refused: relation "fork" is not available
  for "reviewer" (it allows only "worker"; a worker starts with a clean context). Do not retry…`.
- **`max_per_request: n`** counts spawns and resumes of that type in the request's ledger (Nesting), peer
  starts and resumes included (Peers), so a worker's advisors count against the chat's three; at the cap
  the call is refused before any child exists, and the next user prompt opens a new ledger.
- **`thoroughness`** (`quick` | `medium` | `very thorough`) scales the preset's turn and minute budget ×½
  / ×1 / ×2 before the allowance clamps it silently; an explicit `max_turns` / `max_minutes` wins and is
  still checked against the allowance. It appends one line to the task message (never the system
  prompt). The design table's quick 10/3 for the scout was superseded by the plain ×½ rule.
- **Plan file** (`planArtifact.ts`): `write_plan({ content })` writes `<planDir>/<child session id>.md`,
  replacing it on every call, so a child has exactly one plan; the planner prompt writes it once and
  returns the path with a 10-line summary. Each write records `{ path, writtenAt }` (`SubagentPlan`; the
  file's rounded mtime right after the write, so a later mtime means someone edited it) in a small
  in-process registry keyed by the child's session id (the latest 256), and `onWritten` fires
  synchronously with it (ThinkRail credits the file to the root chat there). Every result of that run —
  the foreground `Agent` result, a pulled `get_subagent_result` and the `subagent-completion` — carries it
  as `details.plan`, so the embedder can show the plan beside the report (design B1).
- **Clone** (`cloneRepo.ts`): `clone_repo({ url })` accepts only a plain `https://` URL — no
  credentials, query, fragment, whitespace, backslash or `::` form, so `ext::`, `file://`, ssh, scp-style
  and local paths are refused before git runs — and runs `git -c protocol.allow=never -c
  protocol.https.allow=always clone --depth=1 --single-branch --no-tags --quiet -- <url> <tmp dir>` with
  prompts off and a 2-minute deadline. Clones live under `<os tmp>/pi-clone-repo`, are removed at the
  child's `session_shutdown` (the core emits it on dispose) and swept after 12 hours. `fetch_content`
  stays the fast path for GitHub; the researcher's prompt says so.
- Both tools are loaded in the child base set (the pure-pi fallback service adds them; an embedder adds
  them itself) and withheld from every child that does not list them.

## Model tiers

`modelTiers.ts` owns the portable policy; an embedder may replace the choice with `modelTier()`, never
the precedence (pin → invocation model → tier → parent).

- **Vendor** (`modelVendor`): the first word of the model's family, not its provider, so routed ids name
  the maker: the text after the last `/` (OpenRouter, Fireworks, Workers AI), Bedrock's region and
  vendor prefixes (`us.anthropic.claude-…` → anthropic), Vertex's `@date`; the word maps through a family
  table (claude → anthropic, gpt/o3 → openai, gemini → google, kimi → moonshot, glm → zhipu, …) and an
  unknown word is its own vendor.
- **Pure pi** (`pickTierModel`): `strongest` is the priciest reasoning model, `fast` the cheapest priced
  one (none priced = the parent). Without a vendor preference the spawner's provider is preferred, then
  any. `model_vendor: other` looks among vendors other than the spawner's and, when there is none, falls
  back to the whole pool with a note the spawner reads in the result (`No model from a vendor other than
  anthropic is available, so "advisor" ran on …`).
- A tier changes only which model runs, so a fork on another vendor replays the parent's history on that
  provider; the core already strips thinking a provider cannot replay.

## Nesting

A child spawns through its own retained owner (`subagentsChildAttachment`): the allowance is
`childAllowance(its frozen profile, the live ceiling, its depth)`, a spawned child's profile records
`depth` and `ledgerId`, and `Agent` / `get_subagent_result` are lineage-checked against that child as
parent. The core keeps storage flat and cascades stop and teardown ([[module-pi-delegation]] Nesting).

- **Admission.** Before anything is claimed or prepared, `spawnNode` admits every origin — the `Agent`
  tool, a user run, a parallel part — against the spawner itself: its own frozen `spawn.depth > 0` (a chat's
  own is the ceiling), the new child's depth within the live ceiling, and the allowance's agent list. The
  tool's refusals name their source (`Refused: a subagent started here would sit <n> levels below the user's
  chat, beyond this agent's spawn depth (set by your parent | the user's settings)…`, or the spawn_agents
  refusal); a user run's are worded for the user (`This chat cannot start subagents: the chat that started
  it allowed it none.`, `…deeper than your settings allow (<n>).`, `This chat cannot start "<name>": the
  chat that started it allowed only …`). `model_invocable: false` is not part of admission, so a user-only
  agent stays startable by the user wherever the list allows it.

- **Join before settle.** A child's background subagents must not outlive its run. At
  `agent_before_settle` the child's owner, while any of its background runs is live, awaits the first to
  settle, or a question from its subtree to arrive (or the run signal from the attachment — Pi's
  `ctx.signal` is unset there), delivers it, and returns `continue` for a waking result or question; a
  non-waking one (user-stopped) keeps it waiting for the rest.
  Pi awaits an async boundary handler, and a cancellation while waiting returns at once (verified on the
  faux provider: the subtree is stopped with the same reason and the child settles `aborted`). The
  top-level chat never joins: its results wake it as before. A child's owner delivers only while its run
  is live, so a late result never starts a run in a finished child; the core's cancel-at-run-end is the
  backstop.
- **Tree ledger** (`ledger.ts`). The top-level chat owns one ledger per user-started request (a new one at
  each user prompt, opened lazily at its first spawn); spawns and resumes from anywhere in that tree charge
  it, and background children keep the ledger of the turn that started them. One lifecycle subscription per
  service adds each node's run turns and cost. Limits are read live from `ceiling().tree`: `turns` (`null` /
  absent = off), `turnsMax`, `costUsd`. At 100 % of either limit new spawns and resumes charged to it are
  refused — a spawn is checked again right before launch, after its asynchronous preparation, since the
  hard stop below reaches only children already queued or running — every running node in it is steered
  to wrap up, and the top-level chat — the ledger's owner, not the node that crossed it — gets one `subagent-budget` notice through its delivery path (never waking it;
  it reads the notice at its next step or with the next result). At 125 % the ledger's live nodes are
  stopped with reason `budget` (the subtree stop covers the rest).
- **Raise and resume.** Only the top-level chat raises the turn budget, with `tree_budget_turns`, up to
  `turnsMax` (the user's setting, never below a workspace's raised budget); a child asking is refused, and
  the cost cap has no raise. `resume: <session id>` runs one of the caller's own finished or stopped
  children again — the same session, its conversation kept — with the new task, charged to the current
  ledger. Its frozen capabilities must still fit the caller's live allowance (else refused, naming the
  source); `max_turns` / `max_minutes` may be raised within the allowance; capability, model and relation
  parameters are refused on a resume. A running, foreign or registry-lost child is refused.

## User runs

The user starts an agent directly (ThinkRail's `@name task` in the composer, pure pi's `/agent name task`):
`startForUser({ agent, task, model? })` on the retained owner, or the command, runs the same `spawnNode` path as
the `Agent` tool with origin `user`, and never asks the chat's model for a turn (user-settled 2026-12,
design A).

- **Profile.** The preset ∩ the owner's allowance (`rootAllowance(ceiling)` for the user's chat, a peer
  chat's own for a peer) with no call values, so every limit is clamped silently; refusals (unknown or
  disabled agent, subagents off, an empty task, Admission under Nesting, a spawn failure) reject with
  `SubagentStartError("refused", text)` before any child exists; an owner that is disposed or has no live
  session context rejects `not-ready`. The child is recorded with `info.createdBy: "user"`
  (`USER_RUN_CREATED_BY`), one level below the owner, always detached.
- **Admission alone.** `checkForUser({ agent, access? })` (`UserRunAdmission`) runs the same refusals as a
  launch up to the profile — subagents off, a disabled or unknown agent, Admission under Nesting, the preset
  ∩ the allowance with the call's `access`, `isolated` without a provider — and starts nothing, so an
  embedder can refuse before it records anything (ThinkRail's Best of N, before its batch and plan
  decision). It rejects like `startForUser`.
- **Own ledger.** Each launch opens its own tree ledger (closed when its run settles), so neither the
  chat's request budget nor its per-request caps refuse it; a budget notice still goes to the chat.
- **Fork at the last settled leaf.** A fork (or `auto` at depth 0) captures the chat with an `at-entry` cut:
  the live leaf while the chat is idle, otherwise the leaf remembered at the current run's
  `before_agent_start` (or the last `agent_settled` / `session_start`), so a half-finished turn is never
  copied; the core's fork-captured path drops Anthropic-signed thinking as for every fork.
- **Messages.** At launch the chat gets one `subagent-user-run` message (`display`, never a turn) through the
  notice queue the budget notice uses, so it lands immediately when idle and at the next step boundary when
  busy; it names the child id, so the chat may `get_subagent_result` or `resume` it. The completion follows
  Result delivery unchanged with `startedBy: "user"`: held to the chat's next step while it works, waking
  it when idle (Answers 2026-12-18 superseded "appended, never waking") — except a plan, below.
- **`model_invocable: false`** hides the agent from `Agent`'s list and refuses it there by name and on
  `resume` (`Refused: "<name>" can only be started by the user …`); only user runs start it.
- **`model`** (a model reference) is the run's invocation model under The mapping's precedence, so a pinned
  definition still wins; the embedder uses it for a worker the user hands a plan to.
- **Batches** (design B3, best-of-N). A request with `batch: { id, kind, label, size }` (`UserRunBatch`) is
  one member of an embedder's batch: the child records `info.batch` (`{ id, kind, label }`), an isolated
  member's `prepare` gets `baseKey: id`, so every member starts from one snapshot, and the members share
  one ledger — opened by the first, closed when the last running one settles — whose turn budget is
  `batchTreeBudget`: `size` × the preset's `max_turns`, capped at the tree's `turnsMax` (a budget that is
  off stays off). A member posts no `subagent-user-run` message and its completion is never delivered to
  the chat (no push, no wake; a pull still reads it): the embedder owns the batch's one result, from the
  isolated settle it observes. The embedder starts members one at a time, since each prepares a worktree;
  a member that settles before the next starts may close the ledger early, and the next opens a fresh one.
- **A plan waits for the user.** A user run whose result carries a plan never wakes the chat: its
  completion goes out like a user-stopped one (`appended`, or `run` when it joins a run already going) and
  its text ends with `The plan is in <path>. The user decides what happens to it: do not start implementing
  it until they tell you to.` (a pull of such a run says the same). A plan the chat's model asked for follows
  Result delivery unchanged: the model may act on it, and the embedder still offers the user the choice
  (user-settled 2026-12, design B1).

## Questions

A child whose `ask` allows it stops to ask instead of guessing (sub-step 4, user-settled 2026-12-18 with the
design's defaults). The portable **question book** (`questions.ts`, one per service through
`questionBookFor(service)`, built like `ledgerBookFor`) holds every question; transcripts stay the durable
record and the book is in-memory (the latest 512 closed questions are kept, open ones never dropped).

- **Asking.** `ask_parent` routes to the child's parent, `ask_user` to the user. The child waits inside the
  call on the tool signal: no turns are used, the child keeps its concurrency slot (answering needs none, so
  this cannot deadlock), and the time limit stands still while it waits (`armTimeLimit`'s pause watch, fed
  by `watchWaiting`). The result text is the answer (`Your parent answered: …`, `The user answered: …`), a
  decline with the instruction to state assumptions, or `NO_ANSWER_TEXT` when no route reaches anyone. The
  child's bridge names its tool; with `ask: none` it keeps the "never ask; note assumptions" bridge. The
  question's `path` is the asker's lineage below the chat (role names, outermost first, `worker › scout`),
  so a label reads the same however the question travelled.
- **Delivery.** Every owner attaches itself to the book as the **holder** for its session. A held question
  joins the held-item path of results: a `subagent-question` message at the parent's next step (always
  waking; `details` is `SubagentQuestionDetails` with `delivery`), an idle parent woken, and a node joining
  at `agent_before_settle` released by the arrival and continuing. An owner that cannot take a question
  (closed) passes it on as below.
- **Foreground yield.** A foreground run rides a per-run `AbortController` linked to the tool signal. When
  a question from its subtree reaches its parent, the `Agent` call returns at once with the question
  (`stopped to ask you a question…`), the link is cut and the run continues as a background run whose
  report is delivered under Result delivery, so a later parent Stop does not kill it. A user-routed
  question does not yield: the parent's turn waits like any tool call.
- **Replies.** `answer` reaches the child at once; `decline` lets it continue on assumptions; `forward`
  follows the holder's own `ask` — the top-level chat forwards to the user, a subagent with `parent` one
  level up (the next holder), `user` to the user, and `none` is refused. An **approval** question
  (`approval: true`) cannot be answered by a parent, only forwarded or declined, so a parent never approves
  on the user's behalf.
- **Escalation.** At `agent_settled` a holder forwards every question it saw but did not answer; a stopped
  holder, a node whose run ended and a disposed owner forward every question they hold. A forward with no
  route resolves `NO_ANSWER_TEXT`.
- **The user.** The embedder supplies a `UserChannel` (`setUserChannel`); `ask(question)` returning true
  means the user now has it (`awaitingUser(root)` lists those, oldest first). Without one, or when it
  declines, the top-level owner asks through its session's `ctx.ui` (`select` over the options, else
  `input`) — pure pi's dialogs, ThinkRail's extension prompt — and with no UI there is no route.
  `respond(id, reply, { override? })` is the user's answer: it wins over a parent that has not answered yet;
  with `override` it replaces a parent's answer — a running child is steered (`The user overrides your
  parent's answer…`), a finished one's answering parent gets a waking `subagent-question` message
  (`details.kind: "override"`) suggesting a resume. Anything else on a closed question throws
  `SubagentQuestionError("closed")`.
- **User runs.** A user-started node whose preset asks its parent asks the user (`ask: user` in its frozen
  profile, when the allowance allows it), since the chat never asked for it.
- **Peers.** A peer chat's `ask_parent` passes a `QuestionOrigin`, since a peer is not a delegation child:
  its spawner holds the question and is its root (Peers above).
- **Stop, budget, restart.** Stopping the child (the user, the ledger's 125 % stop, a subtree stop) aborts
  the wait and marks the question `cancelled`. Nothing survives a host restart; the embedder archives the
  question with its run.

## Peers

A peer is a visible chat of the embedder's, not a hidden child (sub-step 5, user-settled 2026-12-18 with the
design's defaults and one change: peers start peers). The package owns the request, the rights and the
reports' delivery; the embedder owns the chat through its `PeerHost` (`start`, `send`, `status`,
`onOutcome`). Without one, `relation: "peer"` is refused: `Refused: relation "peer" is not available in this
host…`.

- **Who may start one.** A chat — the user's or a peer chat — never a subagent (`Refused: a subagent cannot
  start a peer chat; only a chat can…`), and only while the ceiling's `peers` is on (`peer chats are off, set
  by the user's settings`; the allowance line ends `relation peer allowed | off` for an owner with a host).
  The request takes the `Agent` path's checks (`subagent_type`, enabled, the allowance's agent list,
  model-invocable) and a preset's `max_per_request`: a start and a resume each claim one run on the
  spawner's request ledger, given back when `PeerHost.start` / `send` fails; it is always detached, so
  `run_in_background` is ignored. A peer works in the user's workspace, so `access: "isolated"` is refused for it and an isolated preset or ceiling lowers it to `verify`.
- **Rights ≤ the spawner, depth bounded.** The peer's profile is the preset ∩ the spawner's allowance and the
  call's capability fields, exactly as for a child (refused above, clamped from the preset), with relation
  `worker` (a peer starts fresh; a definition's `relations` does not apply) and `depth` = the spawner's depth +
  1: the user's chat is depth 0, its peer 1, a peer's peer 2. Each peer hop is one level of the ceiling's depth,
  so a peer may start anything only while its own frozen `spawn.depth > 0` (refused as set by your parent) and
  the new peer's depth fits the live ceiling (refused as set by the user's settings); a peer's own subagents
  sit below it the same way, so a chain of peers and subagents never exceeds the ceiling below the user's chat.
  The profile is frozen and handed to `PeerHost.start` with its role, title (`Worker: <task's first line>`),
  task, brief, notify policy and model (the mapping's pin → invocation → tier, else the host's choice).
- **The brief.** The first message's text (`peerBrief`): `Task from "<spawner title>":`, the task, one fixed
  paragraph saying it is a visible peer chat the user may write to and that each run's final message is
  reported back, then `## Your role: <name>` with the definition body. A resume's text is `peerTaskText`.
- **A peer chat's owner** gets `peer` (`PeerNode`): its allowance is `childAllowance(frozen profile, ceiling,
  its depth)`, so its subagents, its user runs (`@agent`) and its peers stay within its rights; `relation:
  auto` still forks from it (it is a chat). With `ask: parent` it registers `ask_parent`, which asks the
  spawner through the question book with a `QuestionOrigin` (holder = the spawner, path = the role, root = the
  spawner); the spawner answers with `answer_subagent` and a forward from a chat goes to the user. `ask: user`
  leaves the embedder's own question tool, `ask: none` neither.
- **Reports.** `onOutcome(spawner, listener)` is subscribed by every chat owner at `session_start` and closed
  on dispose. A `PeerReport` (`outcome`, the text, `wakes`) joins the held-item batch of results and
  questions: a `peer-report` message (`PeerReportDetails` with `delivery`; the text bounded to 10k by
  `peerReportText`, ending with the resume hint) at the next step, an idle spawner woken unless `wakes` is
  false (a user Stop, or a peer waiting for the user). Which outcomes are reported is the embedder's notify
  policy.
- **Resume and pull.** `Agent({ resume: <peer id>, task })` reaches a peer the caller started (`status` returns
  it) and sends the task (`PeerHost.send`, which the embedder queues behind a running run); capability, model,
  relation and budget fields are refused on it. `get_subagent_result(<peer id>)` reads `status` — working,
  waiting for the user or idle, the policy and the last message — and drops that peer's held reports.
- **Not subagents.** Peers are no ledger's spend (their own turn budget is separate; only the per-request cap
  above counts them), no review loop's round and no child of the delegation core: subtree and Stop all
  never reach them, and they outlive the spawner's run.

## Isolation

`access: "isolated"` runs a child in its own workspace — in ThinkRail a git worktree of the spawner's
workspace whose changes the user (or, by setting, the chat) applies after the run (user-settled 2026-12-18,
step 8 of the editor design with its answers). The package owns the spawn path; the embedder's
`IsolationProvider` owns the workspace and every merge-back.

- **Prepare, bind, settle.** For a profile whose effective access is `isolated`, `spawnNode` calls
  `prepare({ parentSessionId, parentCwd, roleName, signal?, baseKey? })` after the claims and before
  `createChild` (a refusal or failure releases them), creates the child with the core's
  `workspace: { cwd }`, then `bind(childSessionId)`. A failed creation calls `abandon()`. Between creation
  and `bind` one pre-launch gate rechecks what the asynchronous preparation may have outlived — subagents
  and the agent still enabled, a part's batch not stopped, the ledger not used up — and a refusal releases
  the claims, disposes the child and calls `abandon()`. `baseKey` is the spawner's session and turn, so the calls of one tool batch share one base, and a user run's batch id
  (User runs › Batches), so a best-of batch's candidates do. At each run's
  end `settle(outcome)` runs before the result is delivered, and its note is appended to every form of the
  report — the foreground result, the completion and a pull — through the review-loop report path, ahead
  of a findings note. A `settle` that throws is never swallowed: the note becomes `Its workspace could not
  be settled: <message>`.
- **The system prompt** of an isolated child carries a `## Your worktree` section (before the checks and
  the environment block, whose working directory is the workspace): change files only there and leave them
  uncommitted.
- **Guard.** `createIsolationGuard(findChild)` blocks an isolated child's `edit` and `write` whose path,
  resolved like pi's tools (`~`, `@`, relative to the cwd) and with links followed, lands outside its cwd,
  and for a parallel part outside the globs it owns (Parallel parts). `bash` is not fenced: isolation is
  coordination, not a sandbox.
- **Nesting.** A child whose own access is `isolated` prepares no workspace for its children: its allowance
  caps them at `isolated`, so they run in its workspace (the core's owned-child projection hands them its
  cwd) under the same guard. A spawner with `edit` that starts an isolated child gets a fresh workspace.
- **Resume** calls the handle's `resume()` after the resume's claims: a refusal releases them (ThinkRail
  refuses once the changes were applied or the worktree is gone), else the workspace is in use again. **User runs** take `access: "isolated"` as a call value (ThinkRail's plan card "In a
  worktree"), checked against the ceiling like a model's call.
- **Agent apply.** A provider with `applyForAgent` and `agentMayApply` gives a top-level chat
  `apply_subagent_changes`; the owner activates it at `session_start` and each `turn_end` while
  `agentMayApply()` answers true (a change in `before_agent_start` would reach only the run's second
  request, since pi has composed the first one's tools by then) and refuses a still-running child; the
  provider checks lineage and applies only clean changes.
- **Without a provider** (pure pi) an effective `isolated` profile is refused before any child exists:
  `Refused: access "isolated" is not available in this host. Do not retry with it; use "read-only",
  "verify" or "edit".`

## Parallel parts

`delegate_parallel` is design B4 (user-settled 2026-12-18): **the model proposes, the user approves**. One
evaluator (`planBreakdown`) serves the tool and the embedder's card (`checkBreakdown`), so both see the same
breakdown.

- **Evaluation.** The input is read fail-closed (`readParallelInput`: a goal, a contract, 2–4 parts each with
  a title, a task and at least one relative glob; `globProblem` refuses absolute, `..`, bracket/brace and
  whole-workspace globs). Each part's agent (default `worker`) must be enabled, inside the allowance's agent
  list, model-invocable and an editing preset; its profile is the preset ∩ the allowance with the call
  `{ relation: "worker", access: "isolated" }`, so the usual refusals apply; its model and turn budget come
  from The mapping. Parts are labelled A–D by position. The user's edits (`BreakdownEdit`: the kept parts in
  order, each with its globs; removing parts down to fewer than two is refused) replace the proposal's
  owns. The provider's `batchRefusal` answers the fan-out and free-workspace limits. **Overlaps** are found by
  expanding every part's globs against the base file list (`listBaseFiles`: `git ls-files --cached --others
  --exclude-standard` in the spawner's cwd, i.e. what the snapshot holds — every path, uncapped; a listing
  that fails or overflows its 256 MB buffer refuses the evaluation, never reads as an empty base, since a
  partial list let two globs own one file unseen), plus the same glob in two parts and a literal path one
  part names that another's globs match (new files the base lacks). Only the examples shown are capped (five
  per pair). The **budget** is the
  parts' turns against the request ledger (turns used, its limit and the maximum it may be raised to).
- **Approval.** Nothing spawns before it. `approveBreakdown(ctx, toolCallId, breakdown, signal)` returns the
  response (`{ decision, parts?, reason?, raiseTo? }`), a deferral (the user typed instead: the tool returns
  the pending marker `{ kind: "ack" }` and ends the turn) or abandonment. Without an approver, a breakdown
  with overlaps is refused and the session's `ctx.ui.confirm` asks (no edits); without a UI it is refused.
  An approval is evaluated again with its edits and refused (as the tool's text) if parts still overlap; a
  `raiseTo` raises the request's budget through the `tree_budget_turns` path (≤ its maximum). The tool
  result's `details` is the response itself.
- **Execution.** The approved parts start one at a time in the background (each worktree copy takes a
  while) as depth-1 children of the chat, charged to the request's ledger: `spawnNode` with origin `part`,
  `info.batch = { id, kind: "parallel", label }` and `createdBy: "tool:delegate_parallel"`; an isolated
  workspace prepared with `baseKey` = the batch id (one snapshot) and `batch: { id, label }`; the profile
  freezes `owns`. Each task is `partTask`: the title, the goal and the contract **word for word**, the part's
  files and its siblings', then its own task. Parts ask their parent as their preset allows (questions work
  as for any child).
- **Ownership.** `createIsolationGuard` also blocks an isolated child's `edit`/`write` whose workspace-relative
  target (links followed) no owned glob matches. Bash is not fenced; the embedder flags changed files outside
  `owns` (`outOfBounds`) when a part settles.
- **The embedder's batch.** With `openBatch`, the provider records the approved batch and returns a handle;
  a part that cannot start is reported with `refused(label, reason)`, and its `signal` is the batch's Stop:
  aborted, it skips the rest, cancels the preparing part's `prepare` (its `signal`) and is rechecked by the
  pre-launch gate, so a part stopped while preparing never starts and is refused with `The batch was stopped
  before this part started.` The parts' completions are then **not delivered one by one** (no push, no
  wake; a pull still reads them): the embedder owns the batch's result. Without `openBatch`, each part's report is delivered under Result
  delivery like any background child.
- **Glob matcher** (`glob.ts`, no dependency): workspace-relative `/` paths; `**` spans folders (`**/x`,
  `a/**/b`, `a/**`), `*` and `?` stay within one, a trailing `/` owns a folder, and a glob without wildcards
  owns that path and everything below it.

## Review loops

A definition with `report: findings` (the built-in reviewer, or a user's agent) hands its report to the
embedder's `FindingsContract`, so its findings can be filed and triaged where the user reviews code
(user-settled 2026-12, design B2 with its answers). Without a contract — pure pi — the key does nothing:
the agent writes its prose report and no JSON instruction reaches its prompt, since nobody would read the
JSON.

- **Instruction.** The contract's `instruction` (ThinkRail's: end with one fenced `PlanReviewResult` json
  block) joins the system prompt right after the definition body, so it is stable material for the cache
  and a resume keeps it.
- **Loop and rounds.** Each run of such an agent — a spawn or a resume — is a round of a review loop: a
  fresh spawn joins the loop of the request's ledger (Nesting; a user run's own ledger), a resume continues
  the loop of the child it resumes, so the chat re-checking a user's `@reviewer` stays in that loop. The
  count lives in a per-service book next to the ledgers (`reviewLoop.ts`, the latest 256 loops) and the
  limit is `rounds()`, read at each claim (ThinkRail's Review fix rounds setting, shared with plan-step
  review). At the limit the call is refused before any child exists: `Refused: "<name>" has run N times
  in this review loop, the limit the user's Review fix rounds setting allows. Report the remaining
  findings to the user; do not retry.` A claim is released when the spawn fails before its run starts.
- **Report.** When the run ends, the book records its cost and `onReport` receives the spawner's session
  id, whether the spawner is the top-level chat, the child, its status and final text, the loop (`id`,
  `round`, `rounds`, the costs of every round so far) and `startedBy`. The note it returns is appended to
  the report the spawner reads — the foreground `Agent` result, the `subagent-completion` and a pull alike
  — and every one of those results carries `reviewLoop` in its details. A background result is held
  until the note is ready, so a child joining its own background reviewer before it settles reads it too;
  a throwing contract leaves the report plain.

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

Unit suites in-package (`bun test`) pin the capability intersection, refusal versus clamp, legacy
inference, fail-closed parsing and tool derivation, verify between read-only and edit, `relation: auto`,
the relations refusal and thoroughness scaling (`profile.test.ts`), the read-only command allowlist, the
checks with their no-option rule, `gh`/`glab` api GET reads and the guard (`readOnlyBash.test.ts`), the
vendor table over Bedrock / Vertex / OpenRouter ids and the tier picks (`modelTiers.test.ts`), the plan
file (`planArtifact.test.ts`), the clone URL guard and argv (`cloneRepo.test.ts`), every key's format →
inspect round-trip, unknown keys and comments kept in place, the parser's problems, the name rule, the
templates and the preview's clamp, tools and models (`authoring.test.ts`), the Claude Code translation and
what it drops (`claudeImport.test.ts`), the problems, the listing's shadowed and invalid files and the size
cap (`definitions.test.ts`), the presets on the
faux provider (`presets.test.ts`: a fourth advisor refused and the next prompt starting over, a reviewer
fork refused, the planner forking from the chat and starting as a worker below it with one plan file,
thoroughness in the task and the turn cap, the tiers and the vendor note, a verify reviewer running a
check while a write is blocked, the plan in the `Agent` result's details, a user's planner whose completion
carries its plan without waking the chat while the chat's own background planner wakes it, a user run on a
named model, and Review loops: the contract's instruction before the bridge, the note after each report,
the loop's rounds refusing a resume and a new request starting a new loop, no instruction or loop without
a contract, a user's reviewer reporting with the note to a pull as well, a nested reviewer reported as not
top-level), user runs on the faux provider (`userLaunch.test.ts`: started idle and
while the chat streams with no chat turn, clamped to the ceiling, an own ledger per launch, a user-only
agent refused through `Agent` and on resume, refusals and not-ready, `checkForUser` answering the allowance,
the provider and the agent without a child, a peer chat's run admitted by its spawn
depth, the live ceiling and its agent list (a user-only agent on the list started), a fork cut at the last
settled leaf without the in-flight prompt or signed thinking, the report held to the turn's end or waking an idle chat,
`/agent` in pure pi, a batch's members sharing one base key and one ledger with no launch message and
no delivered result, with `batchTreeBudget`'s cap, and an embedder's `notify` held while the gate is shut,
landing without a turn once it opens and dropped after disposal), the time limit under fake timers (`timeLimit.test.ts`), isolation on the faux provider and a fake provider
(`isolation.test.ts`: two isolated workers of one batch in their own workspaces with one base key, the
worktree section and cwd in their prompt and the settle note on each report; a throwing settle reported in
the note; the guard refusing a write
outside; a worker whose workspace is ready after the budget ran out refused, disposed and abandoned; a failed
creation abandoning the workspace and the refusal without a provider; a nested child
working in its parent's workspace and a settled-away child not resumed; the apply tool following
`agentMayApply` at start and after a turn), parallel parts on the faux provider and a fake provider
(`parallel.test.ts`: the glob matcher and its problems, overlaps from base files, shared globs and literals,
an overlap past 200,000 base paths and a failed listing refused,
nothing spawned before approval and a rejection's text, an overlap shown to the approver and an approval that
keeps it refused, approved parts started one at a time from one base with `owns` frozen, the contract and
goal in every task, `info.batch`, no delivered completion and the guard blocking a write outside `owns`,
Stop batch while a part prepares abandoning its workspace and starting nothing, the tool offered only with a provider and an isolated-or-wider spawning ceiling, `checkBreakdown` with edits),
the access order and the isolated ceiling (`profile.test.ts`),
questions through public Pi sessions on the faux provider (`questions.test.ts`: a background child's
question waking its idle parent and the answer reaching it at once, a foreground child's `Agent` call
yielding while the child finishes in the background, a parent Stop after a yield keeping the child and
forwarding its question to the user, an approval question refused to the parent and granted by the user, an
unanswered question forwarded at settle and `NO_ANSWER_TEXT` with no route, an override steering a running
child and waking the parent of a finished one, a user or budget stop cancelling the question, a grandchild's
question reaching its joining parent and climbing with its path, the cache-stable question tool granted only
by `ask`, a user run asking the user, the wait reported to the time limit; the clock's pause is pinned under
fake timers in `timeLimit.test.ts`),
peers through public Pi sessions on the faux provider and a fake `PeerHost` (`peers.test.ts`: refused without
the seam, a frozen profile within the allowance with the brief, refused and advertised off by the ceiling,
reports waking an idle spawner and a user stop appended, resume sending a task and a pull reading the state,
starts and resumes counted against `max_per_request` with a failed start giving its claim back, a
peer starting a peer one level deeper and refused at the depth limit, a subagent refused, a peer's
`ask_parent` answered by its spawner),
nesting through public Pi sessions on the faux provider (`nesting.test.ts`: join before settle and a
cancellation while joining, the ledger's wrap-up steer, chat notice and 125 % stop, the budget raise capped
at its maximum, resuming only one's own child, refusals naming their source, a spawn refused under a ceiling
lowered mid-run, no spawn tools at the depth limit),
and through public Pi sessions the stable description with the allowance last, refusals before any
child exists, the fork cut excluding the in-flight tool batch, and a blocked mutating bash in a
read-only child; they also pin literal-ID/suffix precedence, informal-name tiers, the
newest-in-family tie-break (dates and sizes), ambiguity with listed candidates, definition thinking,
Pi-clamped child thinking, parent isolation and failures before child creation, including a two-extension regression where one extension
registers a synthetic provider and the zero-config subagents extension delegates through it. Public Pi
session tests pin gated replay, real reload gaps, permanent closure, synchronous send failures,
reentrant flushing and default/legacy runner isolation, and Result delivery: a pulled result is never
pushed (also across Stop and the next prompt), next-step delivery on tool and final turns within one
run, several outcomes in one request, one run per idle batch, a same-tick idle wake while the
post-settle flush is pending, one run for outcomes landing inside `agent_settled`, no wake after a
parent stop, one wake after a provider error. End to end: `e2e/subagents.live.spec.ts` (`@agent` — the real host driving real children: foreground
fan-out, background completion, transcript reads) and `e2e/subagent-presets.live.spec.ts` (`@agent`; the
researcher's clone also `@network`, so `--grep-invert @network` skips it offline). The core SPEC's pure-pi bar: **`bun run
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
   (worktree AGENTS.md), `skills:` (explicit list). Parent-conversation inheritance is the explicit
   `relation: "fork"` (Capabilities; core `fork-captured` history cut before the `Agent` call), never a
   default. Basis (2026-08,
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
   the advertised pin from the execution closure. With neither source set, the core preserves
   parent-model inheritance.
9. **Detached results are held by the owner and delivered at the next step** (2026-10, user-settled
   after cross-provider design review). Follow-up delivery let the model poll during a run and then
   re-deliver the pulled result at run end (or after the next prompt, following an abort). Rejected:
   dedupe only at run end (the model keeps polling with `sleep`), steering at `turn_end` (one-at-a-time
   lane, survives aborts, leaves a pull window), boundary `custom_message` drafts (pi drops the whole
   chain when any extension's draft is invalid, so a claimed outcome could vanish), prompt-only
   guidance and web-only hiding (the extra turn and context growth stay).
10. **Capabilities are composed per spawn, capped by the parent and the user** (2026-12, user-settled;
    technical design in the task's context folder). A preset gives defaults, a call may override any
    field up to the allowance, and the effective profile is the spawner's own ∩ the user's ceiling ∩
    the request. The rules live here, not in the embedder, so vanilla pi enforces them too; the host
    only supplies the ceiling. Rejected: call values that may only narrow (the product chose override up
    to the allowance), silently clamping call values (the model would think it has access it lacks),
    read-only by prompt or by a tool denylist (unknown tools must fail closed), an approval card for a
    refused request (later), and `isolated` access then (it needed a workspace provider, merge-back and
    restart cleanup — decision 19).
11. **Nesting with a per-request budget** (2026-12, user-settled; sub-step 2). Children spawn down to the
    ceiling's depth and run background commands, a child joins its background subagents before settling,
    and one ledger per user request bounds the tree: wrap-up and a notice to the top-level chat at 100 %,
    a stop at 125 %. The chat may raise the turn budget up to the Settings maximum and send a finished or
    stopped child back (`resume`), so authority still never grows past the user's ceiling. Rejected:
    charging each node's cost or budget to its direct parent (writes into hidden sessions, double
    counting), a separate raise/resume tool (one more schema in every prompt), and auto-raising on resume
    (the raise is the parent's explicit decision).
12. **Round-8 presets** (2026-12, user-settled). The roster grows to six — advisor and researcher join,
    planner, reviewer and scout are sharpened (Presets above) — through definition fields rather than
    code paths: `relation: auto` and `relations`, `access: verify` with the project's checks, model tiers
    with an other-vendor preference, `max_per_request`, `thoroughness`, and two opt-in child tools
    (`write_plan`, `clone_repo`). The host supplies data (checks, tier models, the plan folder), never
    policy. Rejected: a verify level enforced by prompt (the guard reads the frozen checks), a guarded
    `git clone` inside bash (options and transports are hard to fence in a shell line), cloning over ssh
    or with credentials, specialists (debugger, security auditor, docs writer, test runner) as built-ins
    (they are agent-editor templates), and an Orchestrator preset (the chat already orchestrates).
13. **The user starts agents directly** (2026-12, user-settled; design A plus its answers). `@name task` in
    ThinkRail and `/agent` in pure pi run the `Agent` path with a user origin and no turn by the chat's model,
    under the Settings ceiling only (silently clamped), on a ledger of their own, always detached; the report
    follows the standard delivery rule, and `model_invocable: false` keeps an agent for the user alone.
    Rejected: asking the chat's model to call `Agent` (a turn the user did not ask for, and the model may
    reword the task), charging the chat's request budget (one user run could starve the chat), and never
    waking the chat with the report (superseded by the answers: the chat acts on it like any result).
14. **A plan rides the run's details and waits for its user** (2026-12, user-settled; design B1). `write_plan`
    records the plan with its write time, every result of the run carries it, and a plan from a user run is
    delivered without waking the chat, so the user decides (implement, hand to a worker, set aside) before the
    chat acts; a plan the model asked for wakes as usual. Decisions themselves are the embedder's (ThinkRail's
    plan card). Rejected: scanning the child transcript at completion for the last `write_plan` (a file read
    per result), deriving the plan from the plan folder (the owner would need the embedder's folder too), and
    holding every planner result until the user decides (the model's own plans are its working material).
15. **A reviewer's findings go where the user reviews code** (2026-12, user-settled; design B2 with its
    answers). `report: findings` hands a run's report to the embedder, which files the findings and returns
    a note on how to triage them; each run is a round of a review loop, bounded by the embedder's
    `rounds()` (ThinkRail: the Review fix rounds setting, not a reviewer-specific `max_per_request: 2`).
    Pure pi keeps the prose report: the JSON instruction is the embedder's, so vanilla users never see raw
    JSON. Rejected: parsing findings in this package (the contract is ThinkRail's `PlanReviewResult`),
    counting rounds per request only (a chat resuming a user's `@reviewer` would restart the count) and a
    host-side counter (the refusal must happen in the spawn path, before a child exists).
16. **Children ask instead of guessing** (2026-12-18, user-settled; sub-step 4 with the design's defaults).
    One question tool chosen by `ask`, answers through `answer_subagent`, delivery on the held-item path of
    results, forwarding by each holder's own `ask`, the user reached through the embedder's channel or the
    session's dialogs; a parent's answer reaches the child at once, a user override steers a running child
    or tells the parent of a finished one, a foreground child that asks yields its call and continues in the
    background, an unanswered question is forwarded when its holder settles or stops, a question to the user
    has no timeout, and a waiting child keeps its slot. Rejected: giving children `ask_user_question` (an
    extension dependency, a questionnaire a parent cannot fill in, and a hidden child hanging on it), steering
    the question into the parent or polling a mailbox (the held-item path already delivers exactly once), and
    a question card only in an embedder's resource view (no attention, no notification).
17. **Peers are visible chats of the embedder** (2026-12-18, user-settled; sub-step 5 with the design's
    defaults and one change). `relation: "peer"` asks the embedder's `PeerHost` for a real chat the user talks
    to, with a frozen profile capped by the spawner exactly like a child's, reports delivered on the
    held-item path and resumes as new tasks. Peers may start peers (the user's change); subagents may not, and
    each peer hop counts as one level of the ceiling's depth, so chains stay within it. Rejected: a `listed`
    delegation child (its storage lies outside chat sessions, it would need a new index and it would stop with
    its parent — [[module-pi-delegation]] decision 34), only top-level chats starting peers (the design's
    default, superseded by the answers), and a separate depth budget for peers (two ceilings for one tree).
18. **The user edits agents in ThinkRail's Settings** (2026-12-18, user-settled; step 6 of the editor
    design with its answers). One parser reports problems instead of a silent skip, one writer keeps
    unknown keys and refuses a value that would not read back, the specialists ship as templates, and a
    Claude Code agent is translated once with what does not carry over listed. A built-in is customized by
    duplicating it under a new name (decision 6 stands: no file shadows a built-in). Rejected: a second
    parser in the editor (the two would drift), rewriting the whole file (it loses other tools' keys and
    comments), shadowing a built-in with a same-named file (the "repo ships `Explore.md`" attack), and
    syncing `.claude/agents` continuously (two sources of one agent).
19. **Isolated access is a child in the embedder's workspace** (2026-12-18, user-settled; step 8 of the
    editor design with its answers). `isolated` sits between `verify` and `edit` — it writes, but only in its
    own workspace — so a ceiling of `isolated` turns every editing preset into an isolated one. The package
    prepares, binds and settles through an `IsolationProvider` and guards edit and write; the embedder owns
    the workspace, the review and the merge-back, and decides whether the chat may apply clean changes itself.
    Rejected: merge-back in this package or the core (it needs the host's git and its review surface),
    nested worktrees for an isolated child's children (one review per isolated run), settling in the core's
    teardown (a child runs again and every run's report must say what changed), fencing bash (a shell cannot
    be fenced by path; this is coordination, not a sandbox) and running an isolated agent in the shared
    workspace when no provider exists (it would write where the user asked it not to).
20. **Parallel parts are proposed by the model and approved by the user** (2026-12-18, user-settled; design
    B4). `delegate_parallel` evaluates the breakdown once for the tool and the card, nothing spawns before
    approval, each part is an isolated worker on one snapshot with its globs frozen and guarded, and the
    embedder owns the batch's apply and its one result. Rejected: comparing glob strings alone (`src/**/*.ts` and
    `src/*.ts` overlap only through real files), an integrator agent, swarms and a DAG engine (not shipped),
    delivering every part's report on its own when the embedder owns the batch (the chat would act on parts
    before they are applied), fencing bash (a shell cannot be fenced by path; strays are flagged instead), a
    glob dependency (three wildcards need forty lines).
