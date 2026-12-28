---
id: module-pi-delegation
type: module-design
status: active
title: pi-delegation — the session fabric (portable delegation core)
parent: architecture
references: [module-pi-subagents, pi-compatibility]
tags: [pi-package, delegation, subagents]
---

## Responsibility

`pi-delegation` is the **portable, pure-pi delegation core**: the session fabric for controlled
children owned by either live parent sessions or independent resources. One creation primitive
(`createChild`) with orthogonal axes; a handle that owns the run loop (per-parent FIFO pacing, turn
caps, usage aggregation); lineage as the storage layout; an in-memory run registry; and lifecycle
events. The contract itself lives on
the barrel (`src/types.ts`, every type documented in place); this SPEC records the semantics, the
boundary, and the decision log.

The session-parent path supports hidden, non-interactive children with explicit `SessionOptions`,
consumed by [[module-pi-subagents]]. The approved resource extension adds a resource owner and
`fork-captured` history alongside fresh origins, using the same assembly and run owner. Other
predeclared combinations remain **loud-rejected** with typed `DelegationError`s (scope & readiness
rules below).

## Approved resource-owned extension

The durable DAG consumer [[module-pi-dag]] adds an independent resource owner alongside session
parents. No dummy parent session or live-parent lookup is required for resource children. This revises
the parent-only workflow assumption and decision #9 below for this additional ownership path; existing
parent APIs, defaults, collection, events and cascades retain their semantics. This extension is
implemented; parent-only descriptions below continue to document the session-parent path.

The service exposes `registerResource` and provider-independent `captureHistory`. Resource handles own
prepared execution context, local concurrency and curated factories; they expose `validateModels`,
`createChild`, `reopenChild` and `release`. Child handles expose identity/record, `runQueued`, literal
active-only `steer`, `abort` and `dispose`, not raw sessions or a second run loop. `resolveParent` is
optional for resource-only construction. Release settles pending assembly/children/extensions and
never disposes an externally borrowed runtime or unrelated parent-owned children.

Capture accepts a trusted read-only pi manager with explicit entry/before-tool-batch cut, or a settled
stored resource child with its saved boundary. It returns canonical branch JSONL plus identity,
boundary, digest and size. The consumer retains bytes; core validates/captures/forks without a second
history store. `fork-captured` adds immutable input while existing live-source fork/seeded placeholders
remain rejected. Empty cuts are explicit, tool-incomplete/corrupt captures fail, compaction and labels
are preserved, and source history is never mutated. Resource transcript lookup is strict and shared
by capture/reopen, not an arbitrary file importer.

`reopenChild` consumes the saved immutable birth record excluding its path, plus saved declarative
session configuration. It validates owner/scope/file identity and preserves birth metadata, resolving
only a new access path. Missing files never create replacement sessions. A crash-dangling final tool
batch receives generic error results before pi replay; a non-tail or malformed gap fails closed because
no positional repair is safe. Fork assembly persists the actual model and pi-clamped thinking in the
child branch; source metadata/global defaults stay intact.
Pi reloads opted-in resources on reopen; saved configuration is not a frozen rendered prompt.

`RunOutcome` gains invocation-local `stopReason` and terminal `historyEntryId`. Finalized-message
observation survives compaction; usage remains pi-stat deltas. Resource prompts bypass command and
skill/template expansion. Resource steering synchronously targets only the active invocation through
pi's queue; enqueue is not consumption. Cancellation covers preflight/queued work and cleans residual
queues before admitting another run. All settlement stays inside the existing run owner.

Owners supplying a runtime guarantee its lifetime; registry-based retention reuses opaque provider
replay without reloading source extensions or resynchronizing from later chats. Missing models or
unsupported runtime-only auth paths fail explicitly, not by substitution. Neither kind of retained
object is a credential snapshot or an ownership lease. Regression coverage must include later child
creation after source-chat disposal, unchanged parent behavior, and zero-worker retention.

### Resource implementation decisions and verification

- Resource transcripts use `<delegationRoot>/<scope>/.resources/<resourceId>/<pi-file>.jsonl`.
  Scope/resource/session segments are validated; capture and reopen share an identity-checked
  locator that rejects ambiguous files, symlinks, non-regular files and malformed v3 history.
  Reopen never uses a caller-supplied path, never manufactures a missing transcript, and treats
  the saved birth record as authoritative for delegation metadata not present in pi's header. It
  repairs only replay-safe missing results at the active tail before constructing the session.
- Registration reserves the identity immediately, prepares context before returning, and does
  not create a session. Duplicate registration fails with `resource-exists`. Effective model
  references must resolve exactly (`model-unavailable`); resource creation never falls back to
  an arbitrary SDK model. Registry inputs replay opaque configured/native provider registrations
  once, without rerunning source extensions. Public auth-source metadata detects runtime-only
  credentials and unavailable stored-auth replay (`unsupported-auth`), without extracting secrets.
  This static check cannot certify opaque provider-private state or future remote authentication.
- Resource concurrency defaults to the service's parent limit (4 unless bound otherwise), with
  independent FIFO slots per resource. Resource-local factories augment the service curated set;
  the existing `session.extensions` opt-in and tool allowlist still apply. Resource handles and
  records never appear in parent lookups, collections, events or disposal cascades. Child specs,
  model refs and nested configuration are detached before admission can await; records and their
  `info` values are frozen copies.
- Release closes all admission synchronously, signals every child before awaiting any teardown,
  settles in-flight assembly, shuts each child session down, then removes registration/context/pacing
  references. Concurrent release/disposal
  share their existing settlement promises; borrowed runtimes are never disposed.
- Capture serializes one v3 header and exactly the selected ancestor path. `null` is an explicit
  empty branch (`[]`, not `getBranch(null)`). Validation checks identity, shape, ancestry, cuts,
  SHA-256/UTF-8 length, current v3 system/usage/context-edit records and compaction references,
  including retain-none compactions and label entries. Pi's public `buildSessionContext` supplies
  compaction-aware replay; `scanReplayTools` supplies tool closure
  checks and the host repair path's unchanged conservative trailing repair candidates. Failed and
  aborted assistant attempts do not invent missing successful results. Capture never repairs.
  Stored capture reads validated bytes directly and invokes no runtime or mutable SDK file open.
- Forks use an internal private temporary seed with native `SessionManager.forkFrom`, cleaning
  that seed on either result. Before changing prompt, tools or model, the child appends context edits
  that hide Anthropic/Claude signed or redacted thinking: those signatures bind the preceding prefix
  and are not portable to a new child. Canonical captured bytes and raw entries remain unchanged;
  unsigned and other-provider reasoning remains visible. Actual child model and clamped thinking
  changes are appended without changing source history or global settings. Captured strings are
  consumer-retained immutable input, not a core history store. Capture materializes the branch; no
  byte quota is added in this bounded extension. Admission-limit policy remains a follow-up.
- Resource prompt preflight uses literal extension-source input; guarded steering synchronously
  calls public `session.agent.steer` with the unchanged user message. A prompt whose run was
  cancelled during preflight is dropped by an internal `input` handler that every child loads after
  its own extensions, so the user message is never written and no request is made; cancellation is
  reapplied at agent start for the remaining window. Pi 1.2 counts the session busy from
  `before_agent_start` on and runs `preflightResult` inside that busy span, so throwing from it (the
  pre-1.2 mechanism) would leave the child busy forever. Queues are cleared before cancellation and again before settlement/admission of another run.
  `abort()` on a resource handle awaits the invocation's full settlement, including queued work.
- `RunOutcome.stopReason` and final text are the last finalized assistant observation in that
  invocation, retained through retries/compaction; cancellation intent cannot overwrite that
  stop evidence. Usage is still pi cumulative-stat deltas. `historyEntryId` is the settled leaf,
  including metadata/compaction entries, not proof of successful completion.

Regression suites use only local synthetic providers. They cover parent compatibility and captured
parent forks; zero-worker/borrowed/registry/native-provider retention; strict stored capture/reopen
with crash-tail repair and non-tail rejection;
canonical cuts, current v3 entries, digest/closure/compaction validation; source-independent fan-out
with provider-bound thinking sanitization; detached admission inputs; resource-local factories and FIFO
isolation; literal steering and stale-queue cleanup; queued/preflight cancellation; pending assembly/
shutdown release barriers; and finalized outcomes after a shrinking compaction.

## Public surface (the barrel, `index.ts`)

- `createRunLimiter(slots)` — the resizable host-wide run limiter an embedder shares across services
  (`DelegationBindings.runLimiter`; Nesting below).
- `createDelegationService(bindings)` — the service (`DelegationService`): `createChild` /
  `setMaxConcurrentPerParent` / `findChild` / `childrenOf` / `onLifecycle` / `disposeChildrenOf`, plus `registerResource` /
  `captureHistory`. Resource, birth and captured-history contract types are exported from the
  actual package barrel. `scanReplayTools` is the shared pure replay scanner for capture and host
  transcript repair; repair policy and synthesized tool results remain host-owned.
- `DelegationBindings` — everything host-specific: `resolveParent` (optional for resource-only services; parent creation requires it and a live result; returns
  `ParentContext` — `Pick<ExtensionContext, "cwd" | "model" | "thinkingLevel">` plus optional
  `isProjectTrusted`, `modelRuntime`, `modelRegistry` and `extensionPaths` fields
  (`extensionPaths`: the extension files the parent has loaded, which every child loads too,
  decision #32). `isProjectTrusted` is the pi-level
  project trust a child's settings manager receives (asked at creation and again at the revalidation
  below): trust is part of the context a child derives from its parent, so a child never loads more of
  the project than its parent — pure pi's `ctx` carries the session's own trust, ThinkRail answers its
  parent's loaded trust AND the current `Project.piResourceTrust`; absent → trusted, pi's own
  `SettingsManager` default. A resource context (`ResourceContextInput`) takes the same optional field. The parent's own retained `modelRuntime` is preferred
  over every fallback: an embedder whose sessions each retain their creation-time runtime generation
  (ThinkRail) must give a child its *parent's* generation, or a parent kept alive on a Central-only
  model after a disconnect would delegate into a runtime lacking its provider (PR #303 review
  follow-up). `modelRegistry` is the public pure-pi compatibility path: when neither a parent nor
  service runtime is bound, the core mirrors its opaque extension-provider registrations into the
  self-created runtime before each child is resolved, including removing registrations that have
  disappeared. ThinkRail projects the manager's live session incl. the entry's generation runtime;
  pure pi passes the extension's own `ctx`, including its registry), `delegationRoot`, `scope`,
  `modelRuntime` (a `ModelRuntime` value **or a live provider** `() => ModelRuntime |
  Promise<ModelRuntime>`, resolved **per `createChild`**: an embedder's runtime can be generational
  — ThinkRail swaps runtime generations on Central connect/disconnect — and a value captured at
  service creation would pin every later child to the first generation while new parent chats move
  on (PR #303 review finding); absent → the service self-creates one runtime **per parent lineage**
  and caches it until `disposeChildrenOf(parent)` — a service may resolve parents backed by different
  registries, so one mutable fallback must never synchronize provider state across them),
  `maxConcurrentPerParent`, `childBaseExtensionFactories` (the hook-only set EVERY child loads) and
  `childExtensionFactories` (the curated set a child MAY load) — both decision #25 — and
  `childInstalledExtensionFactories` (third-party factories an opted-in child loads last), all pi
  `InlineExtension`s, so an embedder passes bare factories or `{ name, factory }` and keeps the name
  in pi diagnostics — `buildChildSettings` (decision #31), and optional `isModelAllowed(model)` (host
  model-admission predicate enforced on explicit, inherited, pi-auto-picked and resource-child models;
  absent allows every runtime model), optional `attachChild(ctx)` (per-child host attachments) and
  `runLimiter` (the shared host-wide limiter) — both under Nesting below, `onExtensionError` (decision #32) and `childUi` (decision #36).
- Storage helpers: `defaultDelegationRoot` / `delegationSessionDir` / `deriveChildSessionFile`
  (post-restart transcript reads) / `DEFAULT_SCOPE`.
- The contract types themselves (incl. `DelegationError`/`DelegationErrorCode`) — enumerated and
  documented in place in `src/types.ts`, not restated here.

## Boundary

- **Allowed deps:** the pi SDK (`@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`) as
  **peerDependencies** — the loading runtime supplies them; `node:*`.
- **Forbidden:** any `@thinkrail/*` package (this package must work under vanilla pi);
  `@earendil-works/pi-tui` (headless by design — rendering is the embedder's);
  importing another workspace package's internals.
- `DelegationRunDetails` is **authored here and mirrored into `@thinkrail/contracts`** (never
  imported from it, never re-exported by it) — the `pi-todos` DTO posture. Its `model`
  (`provider/id`) and `thinkingLevel` come together from the current run's latest finalized assistant
  response, including failed or aborted responses. Before that run has a response, both come from the
  child session's selection. The session keeps its virtual selection; dispatched responses identify
  the physical model and pi-clamped effort, while failed routing can report the virtual selection.
  A response without `thinkingLevel` leaves it absent,
  never paired with the selection's effort. Progress and terminal snapshots use the same projection;
  observations survive compaction and never carry over to a successor run.
- Consumers import **through the barrel only**; `src/` is internal.
- The raw child `AgentSession` never crosses the barrel — `ChildHandle` is the sole control path.

## Patterns = axis combinations

| Pattern | Spec | Driven by |
|---|---|---|
| **Subagent** | `{origin: fresh \| fork-captured (cut before the Agent call), visibility: hidden, interactive: false, info: {createdBy: "tool:Agent", roleName, roleSource, profile}, session: from definition + profile}` | `runQueued(task)` — awaited (foreground) or not (background) |
| Interactive subsession | `{origin: fresh \| fork, visibility: listed, interactive: true, info: {createdBy: "user"}}` | the user, via the manager — never a run method |
| Branch | `{origin: fork(current, entryId), visibility: listed, interactive: true, info: {createdBy: "user"}}` (no `session`) | the user |
| Workflow step | `{interactive: false, info: {createdBy: "workflow:<name>"}}` | `runQueued`/`runNow` by an engine |
| Workflow human gate | `{interactive: true, visibility: listed, info: {createdBy: "workflow:<name>"}}` — engine-*created*, human-*driven*: expressible because behavior and provenance are separate fields | the user; engine awaits its conclusion |

## Semantics

### Interactive vs non-interactive (the one behavior split the core enforces)

| | `interactive: false` | `interactive: true` |
|---|---|---|
| Who prompts | the spawner (tool call / engine) | the human (composer) |
| WS prompt input | rejected | accepted (requires `listed`; `hidden + interactive` rejects) |
| Semaphore | `runQueued` waits for a slot; `runNow` bypasses | n/a — the run methods reject |
| `RunOptions.maxTurns` | applies (cap → steer → abort) | n/a |
| Completion | terminal events + `finalText`; delivery (tool result / completion message) is the consumer's | no `finalText` — a "conclude" action when subsessions land |

### Run lifecycle

Every `runQueued` run passes through `queued` — `run-queued` is emitted even when a slot is free
and `running` follows immediately (a uniform event stream is simpler for consumers than a
conditional first state; the diagram's direct `running` entry remains the semantic for `runNow`
when it lands). Entering `queued` initializes matching `RunSnapshot.status` and
`RunSnapshot.details.status`; the transition to `running` updates both fields and the run's
`onUpdate` callback together before `run-started` is emitted, so consumers never observe
contradictory in-flight status surfaces. While a parented run is running, every in-run update (child
`tool_execution_start` and `turn_end`) is also emitted as `run-progress` with the details object the
snapshot just stored, so an embedder can follow live usage without owning the run's `onUpdate`; a
queued run that never starts emits none, and resource-owned children emit no lifecycle events.

```mermaid
stateDiagram-v2
    [*] --> queued: runQueued — semaphore full
    [*] --> running: runQueued (slot free) · runNow
    queued --> running: slot freed
    queued --> aborted: caller signal · handle abort (released immediately)
    running --> completed: child final output
    running --> error: child/provider failure
    running --> aborted: caller signal · handle abort · turn-cap steer→abort
    completed --> [*]: awaited outcome · completion message · get_subagent_result
    error --> [*]
    aborted --> [*]
```

### Waiting & control

| Mechanism | Behavior |
|---|---|
| Foreground | `await child.runQueued(task)`. pi executes a batch's tool calls concurrently (verified: `pi-agent-core` `executeToolCallsParallel`), so N `Agent` calls = N children in flight — no `tasks[]`/chain DSL needed. |
| Per-run outcome | A `RunOutcome`'s `finalText`, `stopReason` and `details.usage` belong to **that run alone**: the run captures a session-stat baseline before `prompt()`, observes finalized assistant `message_end` events for text/stop evidence (never a shrinking message-array index), and reports usage/cost/token **deltas** against the baseline — never the child session's cumulative totals. A reusable child running sequential tasks would otherwise return the previous run's text after a preflight failure and double-count usage (PR #302 review finding). `contextTokens` stays a point-in-time snapshot by design. |
| Concurrency | Semaphore **per parent session**, default 4; FIFO. Why: the model decides how many spawns to emit — each child is a full LLM session, so unbounded spawn multiplies token spend, provider 429 pressure, and load on the one shared event loop (no crash isolation). Resource governance, not correctness. The limit is **live**: `setMaxConcurrentPerParent(n)` resizes every existing parent semaphore and the default for later ones — growth admits queued runs at once (FIFO), shrinking never stops running children and only admits below the new limit. Resource semaphores keep their registration-time slots. The embedder owns the policy (ThinkRail: global setting + workspace override). A child that spawns gets its own semaphore, so the limit is per node. Host-wide: the optional shared `runLimiter` (Nesting below). |
| Background | Don't await the promise. Completion → `run-terminal` event; the subagent tool layer additionally injects a `subagent-completion` custom message into the parent. |
| Result collection | Registry snapshot via `findChild(id)`: terminal → final output + details, marks `collected`; running → status snapshot (not an error); unknown id → error naming the restart-loss case + the derived transcript path. The subagent layer treats `collected` as "the parent already has it" and drops the pending completion message. |
| Join / wait-all | **Not core.** Engine control flow over `run-terminal` events / run promises: join = `Promise.all` over run outcomes; fan-out = spawns sharing a dependency (the semaphore paces them); fail-fast = one shared `AbortController` across sibling `RunOptions.signal`s. |
| Turn cap | `RunOptions.maxTurns`: on cap, `steer()` a wrap-up instruction, then `abort()`. No wall-clock timeout (provider retries are pi's job). |
| Abort / dispose | `signal` in `RunOptions` (tool abort, engine fail-fast) and `ChildHandle.abort()` both cancel the active run through one run-scoped signal. The handle path must cancel a run that is still **queued**, not merely call `abort()` on its idle pi session: queued cancellation resolves immediately while the eventual slot grant is handed straight back, and no provider work starts (PR #302 review finding, regression-pinned). A running cancellation aborts the pi session. `ChildHandle.dispose()` first marks the child disposed, cancels through that same signal, and awaits the run's terminal settlement before disposing the pi session and removing the child; a queued run therefore cannot hang behind a sibling or emit terminal lifecycle work after `child-disposed` (follow-up PR #302 review finding, regression-pinned). Every child owns one shared teardown promise: concurrent handle disposal and parent disposal both await it, so `disposed` means admission is closed rather than teardown is already complete. Parent dispose → `disposeChildrenOf` cascade, which includes already-disposing children still registered to that parent, then **marks every captured child disposed and signals every active run synchronously before awaiting any shared teardown**; it cannot return while child work is still settling (second follow-up PR #302 review finding, regression-pinned). **Shutdown:** every child session, parent- or resource-owned, registered or abandoned during preparation, gets exactly one `session_shutdown` before disposal, so extensions release the timers and connections they hold per session. Its handlers share a 2 s budget, inside the embedder's own shutdown budget; a handler that never settles loses its context and cannot hold the cascade. Aborting a running child frees its semaphore slot, and an unmarked or uncancelled queued sibling could otherwise issue provider work or remain pending during the cascade. A mid-turn parent abort kills only awaited (foreground) runs via their signals; detached runs survive turn aborts. |
| Restart | Foreground dangling toolCalls → healed by the embedder's generic transcript repair (ThinkRail: `repairDanglingToolCalls`). Registry is in-memory: detached runs are lost (accepted); transcripts remain on disk and stay openable. |

A parent id has a replaceable in-memory lifetime. `disposeChildrenOf(parent)` rotates that lifetime
synchronously, detaches its child set, semaphore and fallback runtime, signals every admitted child,
and awaits both those children and child preparations that started in the retired lifetime. A later
parent with the same id receives a fresh lifetime immediately; cleanup from the retired one cannot
remove or admit children into the replacement. A preparation rechecks its captured lifetime when its
load turn comes, before it binds extensions and after assembly, and disposes the unregistered session
before rejecting when stale. The cascade waits at most the 2 s shutdown budget for preparations, since
extension code may never settle; a later one still rejects itself.

`ChildHandle.retire()` ends the child's pi session (one `session_shutdown`, then disposal) but keeps the
child listed with its last snapshot, so an embedder can stop its extensions while its report stays
collectable. It admits no further run; `dispose()` later removes the child without a second shutdown.

`ChildHandle.abort(reason?)` installs cancellation intent synchronously, including for queued work;
its promise may remain pending while Pi settles an active provider/tool run. Callers that acknowledge
intent rather than settlement may detach that promise, but must attach a rejection handler and continue
to treat lifecycle snapshots as terminal authority.

### Storage & lineage

- **Hidden children persist under the embedder-bound delegation root, never pi's default sessions
  root:** `<delegationRoot>/<scope>/<parentSessionId>/<child>.jsonl` via
  `SessionManager.create(cwd, sessionDir)` — verified: pi accepts a custom `sessionDir` on
  `create`/`open`/`list`/`forkFrom` (the last covers the future `fork` axis). ThinkRail binds
  `~/.thinkrail/delegation` with `scope = workspaceId`; pure pi defaults to
  `<piAgentDir>/delegation` with `scope = "default"`. Hidden by construction: session listings
  scan only the default root.
- **Lineage = the storage layout.** The directory structure *is* the parent edge; the
  transcript path derives from `(scope, parentSessionId, childSessionId)` with no index file. A grandchild
  lives in `<scope>/<childSessionId>/` — flat directories, one per parent, not nested ones — so a reader
  without the registry walks the lineage down from the root, bounded by depth. A
  persisted `SpawnRecord` index becomes real when `listed` visibility lands (the type exists now,
  the file does not).
- **The core stores only the parent edge — a tree, never a DAG.** A workflow's steps are all
  spawned with `parent = the run's root session` (siblings); the DAG's data-flow edges are the
  engine's own record. Consequences: whole-run cancel = the existing cascade on the root's
  children (no graph traversal); a join is engine control flow, not a session.
- **Retention is the embedder's:** ThinkRail ties child lifetime to the **workspace** (archival
  deletes; closing a tab deletes nothing — mechanics: [[submodule-server-agent]]). Pure pi: no GC.
  No per-parent GC anywhere.
- `listed` children (future) ride everything that exists — manager registration → tabs, WS
  streaming, hydration, restart repair; the wire's `SessionSummary` grows optional lineage fields
  then, not now.

## Child assembly (what the core owns, consumers never see)

The child's resource loader is **narrow by default**: no discovered extensions, no prompt
templates, no themes; context files, skills, and the embedder's curated extension set
(`extensions: true` — decision #25) are explicit `SessionOptions` opt-ins, and only the embedder's
hook-only base set (same decision) and the parent's projected extensions (decision #32) load
unconditionally; `systemPrompt` maps to `systemPromptOverride`. Model/thinking
default to the live parent's current values; `cwd` is the parent's. Runtime precedence is parent
`modelRuntime` → service `modelRuntime` → cached self-created runtime. The self-created path caches a separate runtime and mirrored-registration set per parent
lineage; `disposeChildrenOf(parent)` drops that cache entry with the lineage. It mirrors the parent's
public `modelRegistry` registrations before each spawn: every previously mirrored id is unregistered
before the current native providers and opaque configured-provider configs are replayed. Rebuilding
rather than merging is required because pi provider re-registration preserves omitted fields; without
the unregister, a same-id replacement can retain stale config such as secret headers. This preserves
extension-supplied provider behavior and config-contained auth without
reading either; it cannot reproduce credentials or mutable state held only inside the original
runtime, which is why exact runtime injection remains the stronger embedder contract. Storage: the
lineage section above.

## Extension points (exactly three, plus one seam)

1. **LLM tools** (the `Agent` tool now) — extension factories over the service. Serves
   LLM-orchestrated workflows with zero further machinery.
2. **The service API** (the barrel) — wire handlers (branch, subsession) and programmatic
   workflows call it directly.
3. **Lifecycle events** — a declarative workflow engine subscribes; every event carries
   `{sessionId, parentSessionId, rootSessionId}` (a `child-created` record also its `depth`) so engines
   build their own step graphs without the core storing a DAG.

Plus the **workspace seam** (`CreateChildSpec.workspace?: ChildWorkspace` = `{ cwd }`): the core only
*places* a child. The cwd must be absolute and an existing directory (else `invalid-combination`); the
child's session, settings, tools and env block use it instead of the parent's, and its own children
inherit it through the owned-child projection. Preparing the directory (a git worktree, a tmpdir) and any
merge-back are the consumer's and the embedder's ([[module-pi-subagents]] Isolation), never the core's:
there is no dispose hook and no result addendum. Resource children refuse it (`not-implemented`) — they
work in their resource's cwd.

## Portability & embedding (user-settled, 2026-08)

The layer must **work under vanilla pi** — no ThinkRail. `pi-delegation` itself is a library; the
extension vanilla pi actually loads is its first consumer, [[module-pi-subagents]]. The SDK is a
`peerDependency` (field-verified as the community's in-process pattern — decision #17); peer deps are
exempt from the repo's exact-pin rule, and value-importing the SDK is safe here because the package
lives server-side by construction and never reaches `contracts`/`web` (the wire type is mirrored —
decision #20).

An embedder constructs the service via `createDelegationService(bindings)` and hands it to
consumers — ThinkRail keeps the handle for the manager's dispose cascade and the future wire
handlers, and passes it to the `pi-subagents` factory; under vanilla pi the `pi-subagents`
extension constructs it with defaults. Everything host-specific enters through the one
`DelegationBindings` bag (typed + documented in `src/types.ts`); **every field has a pure-pi
default except the live-parent lookup when session-parent creation is used** — `resolveParent` is
optional for resource-only services; the embedder owns the session-parent lookup (ThinkRail: the manager; pure pi: the consuming extension's own `ctx`).

**Pure-pi bar (user-settled):** the consuming extension loads and runs correctly under vanilla
pi with pi's **default tool rendering** — no pi-tui widget (the rich live card is the web
renderer's job). Verified on demand by `bun run smoke:subagents` (described in
[[module-pi-subagents]]). npm publication stays possible; not a goal.

## Scope & readiness rules (user-settled)

**The implemented core serves subagents and the approved resource-owned extension above.** Other
future patterns are out of scope, their UX unpinned —
but the core must be ready: the **contract carries the full axis space; the implementation stays
minimal**. Unexercised combinations (`listed`, live-source `fork`, `seeded`, `interactive: true`, `runNow`,
`session` absent) **reject loudly** with typed errors — the seam is real,
the dead code is not. A future pattern's first consumer must only *fill in* its combination, never
reshape the contract.

The contract was checked on paper against each future pattern (2026-08, post-implementation):
*subsession* — `{origin: fresh|fork, listed, interactive}` is expressible; run methods on an
interactive child reject (`invalid-combination`). *Branch* — `{origin: fork(entryId), listed,
interactive}` with no `session` options is expressible; pi's `forkFrom` accepts the custom
`sessionDir` (verified). *Workflows* — all three styles map onto the three extension points with
only `runQueued` + `signal` + the dispose cascade. The workspace seam's first consumer (isolated
subagents) settled its shape as a plain cwd (decision #35). Report-back from a subsession to its parent (when
subsessions land) is pi-native (`sendMessage`/`followUp`) — no core provision needed beyond
lineage.

## User cancellation

`ChildHandle.abort(reason?: string)` records its optional plain-string reason in the active run's
`DelegationRunDetails.abortReason`, preserved in snapshots, outcomes and terminal events. The first
accepted cancellation wins, including one with no reason; caller signals, disposal and turn caps
participate in that ordering without adding a reason. Terminal runs are unchanged, and each new run
resets both the cancellation latch and reason. Reasons are metadata, not lifecycle statuses.

Child creation revalidates the parent context before the parent's extension files load, before extensions
bind, and after asynchronous session/extension preparation, before registering the handle: the parent must still resolve, and its `isProjectTrusted` must still answer what
the child was prepared with. If the embedder closed that parent, or its trust changed, during preparation, the
unregistered child is disposed and creation fails with `unknown-parent` — the context the child was
prepared for no longer exists. This prevents an in-flight birth from escaping a parent's already-captured
teardown list, or a revoke's already-captured child list, without introducing a second pending-child
registry.

The host uses `"user"` for explicit user cancellation; [[module-pi-subagents]] owns its completion
policy. No UI dependency or second registry is involved. Queued cancellation settles immediately,
returns any eventual slot grant and starts no provider work; running cancellation uses the existing
run-scoped signal. Non-user paths retain their behavior.

## Nesting

A live child can be a parent. `createChild({ parent })` resolves `resolveParent(id)` and, when the
embedder does not know the id, its own live child: the projection carries the child's cwd, current model
and thinking, the runtime it was built on and the provider-owner paths it loaded for its own provider, and
its trust is the child's captured trust AND the root's current trust, so a revoke reaches grandchildren.
The root must still resolve; a disposed child refuses (`unknown-parent`). `SpawnRecord.depth` (1 = a direct
child) and `rootSessionId` are set at birth; resource records carry neither.

- **Subtree stop.** Every cancellation of a parent-owned run — `ChildHandle.abort(reason)`, a caller
  signal, a turn cap, disposal — cancels that node's descendants first with the same reason, then its own
  run; each run keeps its first reason, so a descendant already stopped for another reason keeps it.
- **Cancel at run end.** When a child's run settles, any descendant still queued or running is cancelled
  with `"parent-finished"` — a backstop: consumers join their background work before settling.
- **Teardown.** Disposing a child awaits `disposeChildrenOf(child)` before disposing the node itself, so
  descendants report `child-disposed` first.
- **Host attachments.** `attachChild(ctx)` returns `ChildAttachment[]` for a parent-owned child: `factories`
  load after the curated set and before the installed one (whether or not the child opted into
  `extensions` — a capability, not an opt-in); `close()` runs after the descendants' teardown and before
  the node's session is disposed, and also when assembly or the parent revalidation fails. `ctx` carries
  `{sessionId, parentSessionId, rootSessionId, depth, info}`, `view()` — cwd, session file, model,
  thinking, shell path and command prefix read live, `undefined` until the session is built — and
  `runSignal()`, the current run's signal (`undefined` between runs). Pi's `ctx.signal` is unset at
  `agent_before_settle`, so a consumer waiting there needs `runSignal()` to notice its own cancellation.
- **Host-wide limiter.** `createRunLimiter(n)` is a FIFO semaphore with `tryAcquire`, shared by every
  service the embedder binds it to and resized live. A parent-owned run takes it after its per-parent
  slot: depth 1 waits FIFO; a deeper run starts only on a free slot and otherwise settles `error` with
  `Host subagent limit reached (n running). Do this step yourself; do not retry.` and no provider work.
  Nothing waits for a host slot while holding one, so the tree cannot deadlock. Resource children are
  outside it (their own semaphores).

Nothing persists the tree beyond the flat directories; after a restart the registry is gone and an
embedder's archive marks in-flight nested runs interrupted like direct ones.

## Decision log (how the contract got its shape)

1. **Two-phase surface** (`createChild` → `runQueued`/`runNow`) chosen over one mega-`spawnSession`
   and over per-pattern constructors (design-options round): creation and running are different
   moments; the run loop (semaphore, usage aggregation, turn caps) is owned **once** instead of
   per-consumer; most states become valid-by-construction. Per-pattern sugar (e.g. `runSubagent`)
   may appear in consumer layers later — never as the core contract.
2. **`driver: "tool" | "user" | "orchestrator"` enum rejected**: it conflated behavior with
   consumer identity, was a closed set (new consumer = contract reshape), and couldn't express the
   human-gate mix (engine-created, human-driven). Replaced by `interactive` (behavior) +
   `ChildInfo.createdBy` (open provenance).
3. **`SessionOptions` mirrors pi's spawn signature** (user decision) — pi's names/semantics for the
   session-shaping subset; the infrastructure subset (modelRuntime, sessionManager,
   settingsManager, resourceLoader, customTools) is firewalled — exposing it would let a consumer
   bypass storage/lineage/trust.
4. **`maxTurns` in `RunOptions`**, not `SessionOptions` (mirror purity — pi has no such option) and
   not creation (per-run: a chain reuses a child with different caps).
5. **Pacing = two explicit methods** (user round; supersedes a `pacing` option and its brief
   deletion): a `run()` that silently parks on a queue is hidden policy — the call site must say
   which it wants. `runNow` loud-rejects while it has no consumer, consistent with the readiness rule.
6. **`visibility` required, no default** (user round) — same call-site transparency rule. It stays
   a *core* axis because its consequences (storage root, manager registration) are creation-time
   actions only the core may perform, and it is not derivable from `interactive`.
7. **`ChildInfo`** groups descriptive metadata (user round) — the "metadata, never behavior"
   boundary is structural; its opaque `profile` is consumer-owned (pi-subagents freezes a child's
   effective capabilities there and reads them back, for example from its read-only bash guard), and
   the core stores it with the frozen info without reading it, like the consumer's `batch` grouping
   (`{ id, kind, label }`, pi-subagents' best-of candidates); role label **inlined** as `roleName`/`roleSource` (no nested object for
   two strings; mirrors `DelegationRunDetails`); `roleSource` an open string (the
   builtin/personal/project taxonomy is the subagents layer's vocabulary).
8. **One id, eagerly created**: a run *is* a child session; the child exists from `createChild`
   (queued = only its first prompt waits), so the id is stable for cards/transcripts from birth.
   No separate run UUID.
9. **`parent` is the only identity input** — `scope`/`cwd`/model defaults derive from the
   live parent; inconsistent triples unrepresentable; parent must be live (`unknown-parent`).
10. **Run methods resolve for run failures** (`error`/`aborted` are values with details); typed
    `DelegationError` rejections only for contract misuse.
11. **One run at a time per child**; sequential runs allowed; registry keeps the latest snapshot —
    multi-run history is the caller's bookkeeping. (Revisit if a fleet view ever needs history.)
12. **`background` deleted from the core** — detachment = not awaiting the promise; the registry
    tracks the run either way. A consumer may still record it as descriptive `ChildInfo.detached`
    (the subagents layer does, so a host can tell background results apart in its resource
    summaries); the core never acts on it.
13. **`toolCallId` removed** — run↔toolCall pairing is the tool layer's own bookkeeping.
14. **`SubagentRunDetails` → `DelegationRunDetails`** — the wire type is pattern-generic.
15. **`findChild` / `childrenOf`** (from `getChild`/`listChildren`) — the two lookups key on
    different ids; the name now carries the key.
16. **Raw `AgentSession` never exposed** — the handle is the sole control path; out-of-band
    prompting of a queued child is structurally impossible. (The `resolveParent` binding hands the
    *embedder's* live parent to the core — embedder-side plumbing, not a consumer surface.)
17. **Portable core — the package is the deliverable** (2026-08, PR #261 review round): the user
    settled the requirement that the layer works **without ThinkRail, in pure pi**. Field research
    (source-verified): the pi example spawns `pi --mode json -p --no-session` subprocesses;
    nicobailon spawns subprocesses (foreground + detached runner); **gotgenes and tintinweb run
    children in-process via `createAgentSession` with the pi SDK as a peerDependency** — proving
    in-process pure-pi children are a solved pattern. The core therefore moved from a
    `packages/server` sub-module to `packages/pi-delegation`; ThinkRail is one embedder.
18. **Host-injected spawn seam rejected** (resolves the PR #261 boundary proposal — adopted in
    strengthened form): a `SpawnBackend` the host injects would require a second, in-package
    pure-pi run loop to satisfy #17, duplicating the loop decision #1 deliberately owns once. No
    reference implementation injects a spawner — all four keep spawning inside the extension and
    face their seams *outward* (lifecycle events, providers, RPC). The proposal's boundary half is
    adopted — strengthened: the whole core goes portable, not just the tool layer.
19. **Two packages** — `pi-delegation` (framework) + `pi-subagents` (first consumer): "the
    framework is the deliverable" enforced by construction; future consumers (workflow engine,
    subsession/branch wire handlers) take delegation without subagents. (gotgenes keeps its core
    inside its subagents package; we split because our future consumers are host features — a
    host importing "subagents" to get delegation misnames the dependency.)
20. **`DelegationRunDetails` mirrored into `contracts`, never imported** — the `pi-todos` DTO
    posture keeps `web → contracts`-only intact and the package host-free. (Rejected: authoring
    the type in the package and re-exporting through `contracts` — `contracts` imports no
    extension packages.)
21. **Pure-pi bar: loads + works under default rendering** (user-settled) — no pi-tui widget; the
    rich live card ships web-side.
22. **`collectResult()` added to `ChildHandle`** (implementation round): the `collected` flag needs
    a maintainer, and a side-effectful `snapshot` getter was the only alternative — `snapshot`
    stays a pure read; collection is the explicit act.
23. **`resolveParent` returns a projection, not the `AgentSession`** (user round, subagents
    implementation): pi's extension API exposes only `ExtensionContext` projections — an extension
    can never retrieve its own `AgentSession`, so the raw-session binding was unsatisfiable in pure
    pi. The core reads exactly `cwd`/`model`/`thinkingLevel` (+liveness) off a parent, so
    `ParentContext = Pick<ExtensionContext, …>` (type reuse over new types — user note) covers all
    verified usage in both worlds and structurally prevents the core from driving the parent.
24. **`RunSnapshot.errorMessage`** (review round 2): the terminal snapshot keeps an errored run's
    reason — without it, a detached error collected later via `get_subagent_result` carried zero
    diagnostic (the completion message had it, the collection path didn't).
25. **Embedder child extensions: a curated, bound set, never disk discovery** (user round; the user's
    own extensions follow decision #32). `SessionOptions.extensions: true` loads exactly
    `DelegationBindings.childExtensionFactories` (pi's loader loads injected factories even under
    `noExtensions` — verified); the `tools` allowlist gates which of the set's tools are callable;
    a child is bound `mode: "print"` (headless — `ctx.hasUI` false, dialogs
    skipped) unless the embedder binds `childUi` (decision #36). It also loads `DelegationBindings.childInstalledExtensionFactories` after the
    curated set and a resource's factories, so a third-party factory never takes a tool name from
    them (pi gives a name to its first registration); the core's tool-less cancelled-prompt hook
    still loads after all of them, so an installed `input` hook that resumes after cancellation
    cannot persist the prompt. The one unconditional set is `DelegationBindings.childBaseExtensionFactories`: every
    child — ordinary or resource, opted in or not — loads it ahead of the curated set. It carries
    tool-less infrastructure hooks an embedder needs on every child request (ThinkRail: the
    oversized-image guard, the post-compaction skill carry-over and pi-subagents' read-only bash
    guard; the image guard was made necessary by decision #31's raw-image settings — PR #657 review:
    custom agents default to no extensions, so an opt-in guard left them unguarded). A tool
    registered there would reach children that never opted in, so keeping the set tool-free is the
    embedder's contract; the core does not police it. The parent's own *factories* are never inherited:
    they are per-session host bindings, and interactive tools (ask_user_question) would hang a hidden
    non-interactive child.
    **Subsessions still ride
    the delegation core** — a subsession IS `createChild({visibility: "listed", interactive: true,
    origin: fresh | fork})`, with the core owning creation, lineage, the registry, and lifecycle
    events exactly as for any child; what the curated-set mechanism does NOT cover is a listed
    child's *resource assembly*: when the listed axis lands, the core acquires an embedder seam so
    a listed child's loader is built by the host's normal session path (ThinkRail:
    `createSession`'s own loader — full bundled set incl. visualize + ask_user_question, skills,
    admission) and the child registers in the host's manager (tab, WS streaming, hydration).
26. **Public provider replay for the pure-pi fallback; exact runtime reuse for embedders.** Pi's
    extension context exposes `modelRegistry` but not its backing `ModelRuntime`, while
    `createAgentSession` requires a runtime. A self-created child runtime therefore synchronizes the
    registry's public `getRegisteredProviderIds` / `getRegisteredNativeProvider` /
    `getRegisteredProviderConfig` values before every spawn and unregisters stale mirrors. The
    runtime and mirror set are keyed by parent lineage and dropped by `disposeChildrenOf`; otherwise
    syncing a second parent could remove or replace a provider still used by the first parent's
    children. This is opaque replay, not provider interpretation, private-field access, or extension
    re-execution. It makes standalone children compatible with provider-registering extensions while
    preserving the stronger parent-runtime path for runtime-only credentials and state.

27. **Resource ownership is not a synthetic session parent.** One prepared resource context and
    local semaphore feed the existing child assembly/run owner; no second session runtime loop,
    child registry API, lineage index or durable payload store is introduced. Parent behavior
    remains independent. This extends decision #9 rather than weakening parent liveness.
28. **Canonical capture is provider-independent and immutable.** A trusted read-only manager or a
    strictly located resource transcript supplies an explicit cut. Replay safety is validated using
    pi context construction and the shared generic scanner. Fork admission validates again; source
    availability after capture is irrelevant. Live-source fork/seeded placeholders remain rejected.
29. **Faithful reopen uses caller birth authority, not invented transcript metadata.** Scope,
    resource/file identity and supported shaping are validated; immutable birth metadata survives
    unchanged except for its newly resolved access path. Opted-in resources reload through normal
    pi assembly, not a persisted rendered prompt.
30. **Resource control is literal and invocation-scoped.** Steering never starts a turn, queues are
    cleared before successor admission, and cancellation spans preflight through terminal settlement.
    Finalized message events supply stop/text evidence; pi persisted-entry stats supply usage deltas.
31. **Child settings are an embedder-bound infrastructure hook, never a `SessionOptions` mirror**
    (issue #604). Each child's settings manager is `buildChildSettings(cwd, projectTrusted)` when
    bound, else `SettingsManager.create(cwd, undefined, { projectTrusted })`, with `projectTrusted`
    the parent (or resource) context's `isProjectTrusted`, so an embedder's children run on the
    settings and trust its own sessions do. ThinkRail binds `buildSessionSettings`, whose raw-image override is what lets a
    child's `read` deliver images in the compiled binary (rationale: [[submodule-server-agent]]);
    unbound, every child `read` of an image there returned pi's `[Image omitted…]` note. The hook
    sits on `DelegationBindings` beside the factory sets, keeping decision #3's firewall: the
    settings manager stays infrastructure no consumer shapes per child.
32. **Every child loads its parent's extensions: hooks always, tools unless its `tools`
    limits them** (issue #545;
    supersedes the first form of this decision, where only the owner of the model's provider followed,
    and #25's "never inheritance"). A permission guard the user installed must stop a child too, at
    every depth, whatever the role or its `extensions` flag. `ParentContext.extensionPaths` projects the
    files the parent has loaded; `src/parentExtensions.ts` owns the rules:
    - **Hooks run** ahead of the embedder's, as in the parent.
    - **Tools:** a child without `tools` gets every tool of its parent's extensions, a replaced `bash`
      and new ones, as a chat does. A plain `tools` list limits them, matched here with pi's `*` rule,
      since pi's allowlist keeps every MCP-named tool registered for scripts. In a list of
      `+name` / `-name` entries the last one for a name wins, and a name that ends up removed joins pi's
      `excludeTools`: otherwise the built-in behind a replaced `bash` would stay and a hook could activate
      it. A tool left out is never registered, so no script reaches it either; a registration at
      `session_start` or later passes the same check.
      A tool one of the child's factories registered at load keeps its name.
    - **Commands** are not registered in a child, at load or later: its prompts are written by a model,
      and a task that starts with `/deploy` must reach the child's model, not run the user's command. For
      the same reason a task is sent as extension input without template or skill expansion, and steering
      as extension input: an `input` hook for what a person types leaves both alone.
    - **Sends:** an extension's message joins the child's run while it streams. One that would start a turn
      of its own is dropped without a notice, before, between and after runs: it would bypass the slot,
      the usage and the stop. This uses the embedder's pi patch ([[pi-compatibility]]); plain pi ignores it.
    - **Providers:** the child runs on the parent's runtime, so its instance of an extension changes no
      provider or virtual model there, at load or later (a shutdown hook that unregisters its provider
      would otherwise take the parent's away). A provider that serves only sessions its extension
      observed works, because the hooks run in the child.
    - **Loading:** loads take turns in the process, with other work between two, because pi caches imports
      for one cwd at a time and an uncached import blocks the event loop. Children in one folder reuse the
      cached import. A turn ends after 10 s even if a factory still waits. Loading
      and `session_start` hooks each get 30 s; past that the spawn fails with `preparation-timeout`, since pi
      loads the files together and names no culprit to leave out.
    - **Failure:** an extension that does not load or throws in the child is reported through
      `onExtensionError`; the child still runs, since the core cannot tell a guard from any other extension.
      A `tool_call` hook that throws blocks the call, as in pi, and is reported too.
    - **Trust and provenance** are the embedder's: explicit paths are not trust-gated, so the projection
      honours the child's trust ([[submodule-server-agent]]). A child loads nothing its parent does not: a
      nested child gets its parent's files that the top chat still projects.
    Both reasons #25 gave against inheritance are met: a dialog in a headless child is cancelled at
    once, so it cannot hang, and a second load in the same folder is a cached import. Rejected: an opt-in per agent
    file (the guard is off until found), only extensions without tools (a sandboxed `bash` would be
    lost), new tools only when `tools` names them (an extension's author expects its tool in every session).
    Accepted cost: a tool that starts agents of its own does so in a child too, as in a chat, and the core
    can neither list nor stop them.
    Not covered: instances in one folder share module state; `ctx.modelRegistry` still reaches the shared
    runtime; pure pi (its `ctx` does not carry the loaded files) and resource contexts.
33. **Nesting is lineage and lifetime only** (2026-12, sub-step 2 of the subagent-capabilities task).
    The core lets a child parent, records depth and root, cascades stop/teardown down the subtree, cancels
    stragglers at run end, hands the embedder per-child attachments and offers a shared host limiter;
    capability rules, budgets and joining stay in [[module-pi-subagents]]. Rejected: nested storage
    directories (a reader would need the whole path), a host cap counted per tree (it grows with fan-out),
    lending a parent's slot to its children (deadlock) and background grandchildren that outlive their child.
34. **Peers are host chats, not `listed` children** (2026-12-18, sub-step 5 of the subagent-capabilities
    task). A peer chat ([[module-pi-subagents]] Peers) is an ordinary chat the embedder creates through its
    own chat path and links to its spawner with an entry in the peer's own transcript; the core neither
    creates, records nor stops it. Rejected: `visibility: "listed"` (its storage sits outside chat sessions,
    every listing would need a new index, and a parent's subtree stop and teardown would end a chat the user
    is talking to), and a `parentSession` header on the chat (usage reconciliation would read it as a fork and
    skip its spend).
35. **A child workspace is a cwd, not a provider** (2026-12-18, sub-step 8 of the subagent-capabilities
    task). The unused `WorkspaceProvider` (prepare naming a child id that exists only after creation, a
    dispose hook returning a result addendum) is replaced by `workspace: { cwd }`: the consumer prepares the
    directory before `createChild`, binds the child once it exists and settles its changes at each run's
    end, so the core keeps no merge-back policy and no per-run hook. Rejected: settling in the core's
    teardown (a child is reused across runs and resumes, and the report must carry each run's changes) and
    a relative or missing cwd (pi would resolve it against the host's process cwd).
36. **A child's hooks may ask through the embedder** (issue #545). A guard that asks before `bash` needs
    an answer, or it blocks everything in a child. `DelegationBindings.childUi` gives each child below
    a session, at any depth, a UI context that asks in the chat at the top of its tree; the child is then bound `mode: "rpc"`, like an embedder's own chat.
    - `signal()` aborts when the current run is cancelled, also by the child's own `ctx.abort()`, or the child ends, before `session_shutdown`,
      so no question outlives its child. The embedder turns an abort into pi's cancelled result.
    - Until the child is registered, so in its `session_start` hooks, `signal()` is already aborted and
      nobody is asked: creation has no handle to stop it by, so an open question there would hang the
      parent's stop and disposal.
    - `ctx.hasUI` follows `isAvailable()` live, because clients come and go during a child's life.
    - Without the binding, and in resource children, a child stays headless. The core shows nothing itself.
