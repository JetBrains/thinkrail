---
id: submodule-server-agent
type: submodule-design
status: active
title: agent — in-process pi sessions
parent: module-server
depends-on: [module-contracts, module-pi-delegation, module-pi-subagents, module-pi-background-commands]
references: [module-spec-graph, central-integration, submodule-server-extensions, submodule-server-agent-packages]
tags: [pi]
---

## Responsibility

The in-process `pi` engine: a current shared model/auth runtime generation for pre-session work and future
chats, the lifecycle of `AgentSession`s (one per chat tab, rooted in a workspace's worktree and retaining the
runtime generation they were created with), Pi resource/skill loading (including portable
cross-agent skill discovery + a pre-session skill catalog), the **extension-UI bridge** that turns pi's
in-process `uiContext` dialog calls into WS frames, the **`ask_user_question`** answer mailbox and
answer-injection path behind the ask-user-question extension, and the **restart repair** that keeps
re-opened transcripts provider-valid.

## Boundary

- **Owns:**
  - `piRuntime` (the current shared `ModelRuntime` generation — pi's canonical model/auth facade for
    catalogs, credentials, availability, login/logout, and request dispatch). Sibling consumers use the
    `usePiRuntime()` callback to capture the current generation rather than receiving a mutable singleton;
    host boot initializes it before any model work, while later Central artifact changes prepare and atomically
    activate a fresh generation. Tests configure the factory before initialization. Every runtime is created
    with **ambient network OFF** —
    `allowModelNetwork: false` **plus a scoped `PI_OFFLINE` around construction** (pi 0.81 derives the
    runtime's ambient-network default from that env at construction; the option now gates only the
    create-time refresh — in 0.80.x it fed both; the scoped value is restored immediately, a user-set
    one untouched — pinned by `piRuntime.test.ts`): catalog reads stay local (builtins + models.json +
    the persisted models-store), because a network-enabled `refresh()` (pi 0.82 folded the old
    `reloadConfig()` into it) awaits remote pi.dev catalog
    checks with no timeout — on the `provider.status` and host-boot paths that stalls wherever
    egress is slow or blocked. The one deliberate opt-in to
    live catalogs is the single-flighted **`refreshCatalogs(runtime)`** (issue #98, mirroring pi's own
    `/model`) behind two triggers: a detached task from `model.list` only
    (`listAvailableModels` fires it, then serves the current snapshot — the picker read never awaits the
    network; broader triggers — `model.default`, new-chat default resolution, host boot — were considered
    and declined, so those read the snapshot through `listSettledModels`) and
    **awaited** via `model.refresh` (`refreshAvailableModels`, the picker's freshness affordance: await
    the refresh, then serve the post-refresh snapshot **with `complete`** — `refreshCatalogs` resolves a
    `CatalogRefreshOutcome` saying whether the pass it waited on settled, and that verdict travels to the
    client as `RefreshedModels.complete`, because a capped wait can only promise a *current* list, not a
    settled one, and catalog authority must key on the difference). Per-call `refresh({ allowNetwork: true, force })`,
    where **`force` is the caller's intent, not a constant**: an *implicit* trigger (`model.list`, opening
    the picker) leaves it off and pi's **4h provider freshness throttle** decides whether anything is
    fetched, while a *user-initiated* refresh (the picker's Refresh row → `model.refresh({force:true})`)
    bypasses it — inside that window pi returns early **before issuing any request at all** (its
    `If-None-Match` revalidation included), so an unforced explicit refresh would fetch nothing at all. **Single-flight per runtime instance** (pi's
    `refresh()` doesn't dedupe concurrent calls) **keyed with the kind**: an implicit caller joins any
    pass, a forced caller never joins a throttled one (it would inherit the no-op) and instead queues
    behind it. The **15s budget** (pi's model-selector one) is applied **twice**, both on **unref'd**
    timers (must not hold a shutting-down host or a test process open): as `models.refresh`'s **abort**
    signal (a hung refresh must self-expire or single-flight would wedge) *and* as the ceiling on what a
    **caller awaits**, because the signal bounds neither pi's unsignalled `forceRefreshAvailability()`
    fan-out after it nor a forced pass queued behind a throttled one — without it one slow provider leaves
    every picker's refresh row spinning. A timed-out caller serves the registry as it stands (reporting
    `completed: false`) while single-flight keeps tracking the unbounded pass (so it cannot start a second concurrent refresh); failures emit only a closed generic/count warn log (never provider ids or errors) + are swallowed, never the picker's problem; **`PI_OFFLINE`**
    (pi's env convention) disables it — resolving as a *completed* pass, since with nothing fetchable the
    registry as it stands is the settled answer; the e2e webServer env and the manager's unit suite set it for
    hermeticity. The **provider-credential surface** over this runtime —
    `provider.status` + in-app login — lives in the sibling `auth` module (which consumes the shared
    `usePiRuntime` callback), **not** here.

    Candidate preparation takes only the reviewed opaque Central path set, builds a fresh runtime, applies the
    composition root's invariant generation initializer (the source-mode e2e host uses it for its gated fake
    providers), records that pre-opaque provider-id allowlist for `provider.status` together with each id's
    display name at that moment, and then applies the opaque
    extensions once through PI's public headless loader. The generation separately records ids introduced
    or replaced by that loader (`opaqueProviderIds`) through opaque registration-identity comparison, never
    configuration values. The allowlist stays the full pre-opaque set: a novel Central id was never in it
    and so never becomes a row, while a replaced built-in (`anthropic`, `openai`, …) stays visible and
    auth attributes it to Central by intersecting the two sets. (Subtracting the opaque set from the allowlist
    — briefly done for analytics attribution — made every Central-routed provider vanish from the Providers
    section; the two facts must stay separate.) Thus auth never inspects or emits Central's provider
    configuration, while an add/remove/replace can never drop process-local provider registrations. The
    initializer must be configured before the first generation and runs for every candidate. The path is the
    only artifact fact this module receives;
    it never reads, parses, hashes, snapshots, logs, copies, or serves the file. Initializer/opaque-extension/
    loader/provider failures discard the candidate and collapse to a closed `load-failed` outcome; raw diagnostics
    never reach `pi.extensionUi`, the wire, logs, analytics, persistence, or snapshots. Auth owns file watching,
    coalescing, and stale-candidate rejection; agent only prepares and activates a generation.

    Only after that strict pass succeeds (and its attribution is frozen) does the candidate run the
    **user-extension pass** (#1351, the rest of #365), the step pi's CLI performs inside
    `createAgentSessionServices` before it resolves a model: without it, extension providers reached the
    catalog only when a chat's session bound, after that chat's model had been chosen, so `model.list`,
    new chats, restores and `provider.status` missed them until then and again after every restart. The pass
    resolves the user-scope extension set through pi's package manager on the `enabled` view with
    `onMissing → skip` (project trust off: a pre-session catalog has no project), applies the **Central
    exclusion** below, loads the rest through a `none`-view loader (`noExtensions` + those explicit paths, so
    it can neither install nor load a switched-off package), applies their queued provider, native-provider
    and virtual-model registrations to the candidate runtime and, when any applied, awaits pi's offline
    `refresh({ allowNetwork: false })` as `createAgentSessionServices` does (skipped otherwise: the strict
    pass's services call has just run it). Ids it registered are `extensionProviderIds`.
    Unlike the strict pass it never fails a candidate: a failed load or a rejected registration skips only
    that item, and the pass, refresh included, is bounded by 10 s (`EXTENSION_LOAD_TIMEOUT_MS`, the installed
    loader's bound too): a load still running then is abandoned
    and nothing it queued is applied, so a factory that hangs asynchronously cannot hold boot or a Central
    rebuild (a late completion only fills the abandoned loader's queue), and a refresh still running is no
    longer awaited (it only settles the runtime's snapshot). Its diagnostics are closed counts: no extension
    path, load error text or per-extension error object is logged or reported. The one error object logged
    is a throw out of pi's resolve or the loader's reload (pi collects per-extension failures instead): a
    `warn` through `logger("agent")`, with type/message/stack in the local support log and only a
    classifier in the analytics report the logged-error observer files. A chat's own load later
    re-registers over the same runtime, which pi merges. Accepted gaps: a factory that blocks
    synchronously or crashes the process now blocks or kills boot — the pass runs in-process like a chat's
    load, under the accepted lack of crash isolation (`AGENTS.md`, "Engine and architecture");
    project-local extensions are never loaded by the pass, so they reach the runtime only through a chat's
    load, as before, and never join `extensionProviderIds` (`provider.status` does not list a provider only
    they register); a user package installed after preparation reaches the runtime only through a chat's
    load until the next generation's pass registers it; a package switched off after preparation keeps its
    registrations until then.

    **Central exclusion** (invariant). The generation's session-exclusion paths — the Central artifact
    path, which auth configures before the first generation — are dropped **before anything loads or
    lists** by every host resolve of user extensions: this pass (which also drops the generation's
    additional, opaque paths), the chat session loader (`buildResourceLoader`, under `extensions`) and the
    Settings catalog ([[submodule-server-agent-packages]]). Paths compare by pi's own resource identity,
    `piResourcePathKey` (a port of pi's private `getResourcePathKey`: synthetic paths as-is, files by
    realpath — else as given — case-folded on Windows), computed on both sides at each resolve, so a
    symlinked `~/.pi` under a `PI_CODING_AGENT_DIR` that names its target, a differently-cased Windows path,
    or an artifact that appears after the loader was built cannot slip through. Hence the artifact never
    runs twice, nor as a user extension when the CLI is absent/unsupported or boot fell back to a plain
    generation, and none of its provider ids or names can reach `extensionProviderIds` or `provider.status`.

    `getSessionRuntimeGeneration` exposes a live session's retained generation for synchronous host metadata
    reads. Activation changes the current pointer for pre-session reads and future session creation; it never
    mutates, drains, or recreates existing sessions. A live session keeps its original runtime generation. A disk session
    attached after activation keeps its saved model when that model is available in the current runtime.
    The saved model is pi's restore selection (`piBranchSelection` mirrors pi's unexported
    `getBranchSelection`), not the last physical response: a still-registered virtual `model_change`
    holds, so a router whose last routed model is gone still opens and runs on the router.
    If it is unavailable — absent from the runtime, or listed by pi but not served to the account
    (`modelAvailability` filtered it) — the chat still opens and its transcript stays readable, but the
    host never runs it on a model the user did not choose: it reports `model: null`, logs the saved ref,
    and `admitRun` rejects every run with "The chat's saved model … is unavailable" until
    `setSessionModel` succeeds. Whatever model pi picked internally is never sent to, so the explicit
    choice is the only switch and pi records it as a `model_change`. Opening does not change the saved
    model, so the chat restores it once that provider returns. The same guard covers a session the host
    creates or attaches **without** a model (no model is offered at all, or the transcript records none):
    `createAgentSession` then picks one from pi's own unfiltered snapshot, and when that pick is a model
    of the runtime that is not in `settledAvailableModels` (a hidden provider's, or one the account is not
    served) the chat reports
    `model: null`, omits `contextUsage` from `getSessionStats` (keeping recorded token and cost totals),
    reports `model: null` and `contextWindow: null` in `getContextBreakdown`, and `admitRun` rejects runs
    with "No model is selected for this chat" until `setSessionModel` succeeds (the same stats and
    breakdown omission applies while a saved model is unavailable). When pi finds nothing, `session.model` is pi-agent-core's `unknown`
    placeholder, which is no runtime model: that state is left as it was, because a chat without any model
    must still accept an answer to a pending question (the first version of this guard treated the
    placeholder as an unoffered pick and broke exactly that; the no-agent e2e suite caught it).
    Post-mortem (#1309): the earlier design
    let pi's settings/provider default answer silently and discarded `modelFallbackMessage`, billing a
    13× pricier model on another provider with no `model_change` and no warning.

    Every models **read** goes through **`settledAvailableModels(runtime)`** — pi's
    `getAvailableSnapshot()` narrowed by `modelAvailability`, **never `getAvailable()`**: that one awaits `refreshAvailability()`, which
    returns the pending per-provider auth fan-out *or starts one*, all unsignalled — so reading through it
    would hand `model.list` (whose contract is to answer without touching the network), `model.default` and
    every inbound model-ref check an unbounded wait, and would escape the refresh deadline one line after
    applying it. The snapshot is what pi's last *settled* pass concluded (written at `create()`, after every
    `refresh()`, and on login/logout), plus a provisional entry pi writes the moment a provider with a stored
    credential or configured key is registered — config and native (`registerNativeProvider`) registrations
    alike, so a Central or delegation-mirrored provider is readable before its availability pass lands. Being
    the one read makes the picker, default, and model resolution agree within a generation.
  - `modelAvailability` — narrows that snapshot to what the **connection** serves; pi's catalogs are
    per-provider, not per-account, so a provider pi calls configured can still 400 on most of its catalog.
    Two rules, each scoped by `baseUrl` so custom or rerouted models are untouched: **Sign in with ChatGPT**
    (`openai` + OAuth against `api.openai.com/v1`) keeps only ids in pi's own `openai-codex` catalog — the
    ChatGPT backend rejects the API-only rest (`gpt-4`, `gpt-4o`, `o1`, …) with `model_not_found`; and an
    **opaque (Central) provider** keeps the ids its proxy advertises on `GET /models` (OpenAI wire) or
    `GET /v1/models` (Anthropic wire), an alias matching a listed `-YYYYMMDD` / `-YYYY-MM-DD` dated id
    (the proxy resolves `gpt-4o` to `gpt-4o-2024-11-20`). Listings are read with pi's resolved auth beside
    `refreshCatalogs` (detached on `model.list`, awaited and forced on `model.refresh`), single-flighted,
    5s-bounded end to end (one deadline covers credential resolution and the fetch, so a stalled OAuth
    refresh cannot wedge the single flight), throttled to 60s per runtime, and a change publishes
    `provider.changed` so the picker re-reads; an unknown wire or a never-read listing filters nothing,
    and a failed re-read keeps the last listing. Failures log only a closed count, never provider ids or
    the provider's error text. Direct API keys and other subscriptions keep pi's catalog: no listing was verified to
    agree with pi's aliases there.
    It also owns the **hidden providers** (`isHiddenProvider`, today only `google-ai-ultra`): a provider pi
    ships that ThinkRail does not offer. Its models never pass the snapshot read, it is left out of the
    generation's `provider.status` allowlist (and `statusProviderIds` filters it out even if a user
    extension registers that id), `delegation` enforces it at subagent model selection (`availableModels`
    through `settledAvailableModels`) and child admission (`isModelAllowed`), `piRuntime` guards every
    shared `ModelRuntime`'s `resolveModel`, `getAuth`, `checkAuth`, `hasConfiguredAuth`, and network
    catalog `refresh` (excluding hidden provider ids while keeping local availability passes intact) so
    neither a virtual-model router, a network catalog refresh, nor any direct or delegated request can
    resolve credentials, probe catalogs, or stream through a
    hidden provider, and `auth` refuses a sign-in
    for it, so a sign-in the pi CLI stored for it reaches no picker, default, delegated run or chat run,
    and a chat saved on one of its models opens as "saved
    model unavailable". Pi's own catalog and availability pass still see that credential (the host does not
    patch pi's runtime to drop the provider), while the shared runtime's auth and routing guards block any
    use of it. Pi 1.9.0's Google AI Ultra plan signs in with pi's own Google OAuth client, which pi's
    source describes as approved by Google for pi only ("forks and other apps must register their own
    client"); offering it from a JetBrains app is a product and compliance decision, taken as "hide" for
    now (removal gate in [[pi-compatibility]]).
  - `modelDefaults` — `piDefaultModelRef()` reads pi's global `defaultProvider`/`defaultModel`, undefined when
    either is unset or the file is unreadable. `preferredDefaultModel(available)`: pi's `defaultModelPerProvider` in pi's order,
    then any available model whose id is one of those defaults, else the first available model. Pi does
    not export that map, so the host mirrors it under a parity test against the installed dist. Unlike
    pi 1.11's `findInitialModel`, host picks use static preferences even for Radius: no account-dependent
    cost change or network wait. Pi may consult the account when resolving its own fallback; the host's
    availability guard still applies. The same-id pass covers a provider whose own
    default the account filter removed: Sign in with ChatGPT serves `openai` models from the
    `openai-codex` set, so it lands on the Codex default instead of catalog order.
  - `modelsFile` — the one owner of pi's shared `getAgentDir()/models.json` IO for the settings adapters
    below: BOM-preserving JSONC parse with `jsonc-parser` (comments and unrelated configuration survive),
    refusing invalid JSON or a read-only file rather than patching it, a temp file written beside the
    resolved target with the original's mode (`0o600` for a new file) and renamed into place — following a
    symlinked `models.json` to its target, and creating a dangling link's target rather than replacing the
    link — one in-process write chain both adapters queue on (so their read-modify-writes never
    interleave), and the `provider.changed` publisher seam (`setModelsFilePublisher`). Error messages are
    generic and never carry file contents.
  - `modelContext` — a narrow settings adapter for the `contextWindow` override in pi's shared
    `models.json`, not a second model registry. It lists the OpenAI Responses / Codex
    Responses models from `settledAvailableModels` whose effective budget still equals the contracts'
    272K editing minimum (the cap this setting exists to lift), plus any model that already carries an
    override so it can always be reverted; each entry pairs pi's effective `contextWindow` with the
    file's explicit `override` (`null` = pi default). Eligibility is derived from pi's catalog, never
    from a model-id list, so catalog defaults above 1M stay untouched by a bulk save. Every available
    model of a `custom-*` provider (see `customEndpoints`) is eligible too, whatever its window: its
    server's operator set the real limit, which listings rarely report. Such a model takes only targeted
    saves, within the contracts' wider custom range (`modelContextWindowLimits`, 1,024–10M), and never
    joins the shared GPT target. A save validates the target's range first (272K–1M for `available` and
    every other provider), patches `providers.<p>.modelOverrides.<id>.contextWindow` for the
    target — or, for `available`, every eligible pair the contracts' `isSharedModelContextTarget` admits, so
    a shared save never rewrites an override outside the range that only a targeted save can touch — and
    prunes override objects it empties (never `providers`), writing through `modelsFile`; a changed file is followed by one
    network-disabled `runtime.refresh` on the current generation and the host's `provider.changed`
    signal; a no-op save does neither. Every read also refreshes locally first so external pi CLI edits
    appear. Live sessions keep the model they were created with; new chats resolve the updated metadata.
    pi owns schema validation and the effective value. pi applies `modelOverrides` after a provider's
    own `models[]`, so a custom server's user-set window wins over the detected one that
    `customEndpoints` writes into `models[]`, survives every re-Detect and save, and Default falls back
    to the detected value. Accepted gap: a Central rebuild whose runtime loaded the file before a save and activated
    after its refresh serves the old budget until the next read refreshes it.
  - `cacheWarming` — pi's `cacheWarming` setting (`off` / `streaming` / `idle`) in pi's global
    `settings.json`, the only state. Pi 1.5.1 made `idle` its default — every idle chat re-sends its
    prompt with a one-token reply for up to 30 minutes after a run whenever pi's economics predict a
    saving — and ThinkRail must not turn that spend on for existing users silently, so the host default is
    contracts' `DEFAULT_CACHE_WARMING_MODE`, `streaming` (pi 1.5.0's behavior), whenever the file names no
    valid mode. `buildSessionSettings` puts a
    file-backed getter in front of `getCacheWarmingMode` (`applyCacheWarmingDefault`): pi's only caller is
    the cache warmer, which asks at each decision (`validateRun` before every warm, and when a run
    settles), and the getter answers from pi's file — re-parsed only when the file's mtime/size changed —
    rather than from the snapshot the session's `SettingsManager` loaded. One write therefore reaches every
    session at once without a fan-out: open chats, delegated children (whose `SettingsManager` the same
    `buildSessionSettings` builds, see `delegation`), sessions still being created, and even a mode the pi
    CLI edits while ThinkRail runs; an idle run already scheduled stops at its next tick instead of
    spending. `readCacheWarmingSetting` reports the effective mode with its `source`;
    `writeCacheWarmingMode` writes through a host `SettingsManager` (`setCacheWarmingMode → flush →
    drainErrors`, refusing with `CACHE_WARMING_WRITE_FAILED` when pi's `save()` would silently skip an
    unparsable file). Pi stays the owner: the pi CLI reads the same key, and a user who sets it there sees
    it as their choice here. Accepted gaps while `idle` is opted into: a delegated child's warms after its
    run settles land as `cache_warm` entries in the child's transcript, which `subagentUsage` totals into
    the parent only when the child runs again or is reconciled, so the parent's live total lags that
    spend; and a second client with Settings → Models open learns of another client's change on its next
    mount, since the setting has no push channel (unlike `provider.changed` for `models.json`).
  - `serverFallback` — the one-click repair for a proxy or gateway that rejects pi's Anthropic
    server-side refusal fallback (the `fallbacks` request field plus its beta header, which pi sends
    whenever a model's `compat.allowedFallbackModels` is non-empty). `disableModelFallback` writes a
    **per-model** `providers.<p>.modelOverrides.<id>.compat.allowedFallbackModels: []` through
    `modelsFile`; pi applies `modelOverrides` last, so it also replaces a hand-written override that
    re-enables fallbacks. *Decision:* per model, not provider-level `compat`. Only the model that actually
    failed through the proxy loses fallback, so models never seen failing keep refusal fallback and the
    file names exactly what was turned off; the cost is one more failure and click for each further
    fallback model behind the same proxy, which the repair makes cheap. It then refreshes the given
    runtimes without network and publishes `provider.changed` only when the file changed.
    `disableSessionServerFallback` (session manager, `session.disableServerFallback`) is the one
    exception to "live sessions keep their model". It targets **the model of the request that failed** —
    the session's last assistant message, which must have `stopReason: "error"` — not the chat's current
    model, so a user who switched models after the failure never repairs a model that worked. It refuses
    with `SERVER_FALLBACK_NOT_USED` when there is no such failed request or its model declares no
    fallback targets (e.g. a Sonnet turn whose error merely matched), refreshes both the current and the
    session's generation, and `setModel`s the refreshed model only while the chat is still on that model
    (one the user picked meanwhile is left alone), so the chat's next request drops the field without a
    restart. The failed model is read host-side from pi's messages rather than sent by the client: the
    button exists only on the current failure, whose request is by construction the last one. If the
    refreshed model still declares fallbacks — pi ignored the override, e.g. it rejected `models.json`
    for an unrelated schema error — it refuses with `SERVER_FALLBACK_STILL_ON` instead of reporting a
    repair that would fail the same way and loop on the button. That rebind
    and `setSessionModel` share one per-session model-write queue, and the re-check runs inside it: pi's
    `setModel` awaits an auth check before switching, so an unserialized rebind could overwrite a model
    the user picked meanwhile. The rebind restores the chat's thinking level afterwards, because
    `setModel` re-applies the saved default even for the same model. There is no undo affordance;
    reverting is a manual `models.json` edit.
  - `customEndpoints` — the settings adapter for the user's own OpenAI-compatible servers (a company
    gateway or a local llama.cpp / vLLM / sglang / Ollama / LM Studio server), again a `models.json` editor
    and not a registry: each is a `custom-*` provider with `api: "openai-completions"` or
    `"openai-responses"`, served by pi like any hand-written one, so the pi CLI sees the same models.
    The form owns the provider-level API; an omitted draft API preserves the saved choice, or defaults
    a new provider to Chat Completions. Other values are refused before writing. Manually configured
    Responses providers are listed too. pi identifies `models[]` entries by type and ID. The form lists,
    matches by ID and replaces only chat models (`type` omitted or `"chat"`). Saves preserve non-chat
    entries and their separate `classifierModelOverrides` and `imageModelOverrides`, even when IDs
    coincide. Origin checks still cover all model types and override maps.
    Switching APIs refuses a selected chat model whose explicit
    `models[].api` would still route it differently, directing the user to `models.json`;
    unchanged-API edits preserve those handwritten overrides. pi does not apply an `api` inside
    `modelOverrides`, so that unmanaged field is preserved without blocking a switch. Only `custom-*`
    entries are listed, edited or removed; every other provider is left byte-for-byte alone. A saved address the form would refuse
    (credentials, a query string, not http/https) is not listed either, so its secret never reaches a
    client; pi still serves it.
    - **Probe without a server kind.** The base URL loses `/models` / `/chat/completions` / `/completions` / `/responses`
      suffixes and is refused with credentials or a query string. The host `GET`s `<base>/models` (5s) and,
      only on a 404 for a base without `/v1`, `<base>/v1/models` once (whose failure is reported unless it
      is also a 404). The only standard part of that
      listing is the model ids, so limits come from what servers add to it — `max_model_len` (vLLM, sglang),
      `max_input_tokens` / `max_output_tokens` (LiteLLM), `context_length`, llama.cpp `meta.n_ctx` — and from
      same-origin best-effort extras run in parallel (3s each): llama.cpp `/props` (per-slot `n_ctx`, an
      `enable_thinking` template, which sets both `reasoning` and `chatTemplateThinking`, `supports_tools`),
      Ollama `/api/version` then `/api/show` per model (a Modelfile `num_ctx` when one is set, capabilities;
      non-`completion` models dropped) and LM Studio
      `/api/v0/models` (loaded context, `vlm`, `tool_use`; embeddings dropped). An extra that fails or
      404s only leaves facts unknown, so a gateway costs a few harmless 404s. Training lengths
      (`n_ctx_train`) are ignored. Ollama `model_info["<architecture>.context_length"]` is the model's
      metadata maximum, not the window a local server runs: with no `num_ctx` it loads
      `OLLAMA_CONTEXT_LENGTH` and silently truncates past that. A local endpoint therefore leaves context
      unknown unless `num_ctx` or the `/v1/models` listing already provided one. That metadata length is
      recorded only for an endpoint known to serve the full window — Ollama cloud, host `ollama.com`.
      `/api/version` of `0.0.0` is not that signal; source-built local servers report it too.
      Failures return a closed reason, never a response body. Probes run on the host because the agent
      talks to the server from there (and a browser would hit CORS).
    - **Write only reported facts (decision).** A model's `contextWindow`, `reasoning` and `input` are
      written only when reported; otherwise pi's defaults apply — 128K context, with pi's overflow
      recovery compacting and retrying once when the server returns a recognized "context exceeded"
      error (accepted gap: a server that silently truncates, like local Ollama with no Modelfile
      `num_ctx`, gives it nothing to recover from). `maxTokens` is the draft's max output when it fits
      the context, else ¼ of the context clamped to 256–16K (pi's 16K default would fail vLLM's prompt +
      `max_tokens` check on a small context, and compaction cannot recover from that). With no detected
      context the draft's value is kept, or omitted when there is none. A user window only widens a
      detected context and is not used without one, as pi-ai clamps each request to the window pi uses
      and fitting down would only lose a saved value (#1350). The fit runs only on Save, so a larger user
      window never raises a value that fits. Cost is zero. A new Chat Completions provider
      gets conservative compat (`supportsStore: false`, `supportsDeveloperRole: false`, `maxTokensField:
      "max_tokens"`) because pi detects compat from the URL and would send OpenAI-only fields to an unknown
      host; every Chat Completions-compatible server accepts these. A new Responses provider uses pi's
      own API defaults. Switching to Chat Completions adds its defaults beneath any handwritten compat.
      An edit otherwise keeps the provider's `compat` and every field the form doesn't manage, and
      removes the managed fields (`maxTokens`, `reasoning`, `input`)
      from that model's `modelOverrides`, which pi would otherwise apply over the saved values. The
      context window is not one of them: `models[].contextWindow` holds only the detected value, which is
      what the listing reports, and `modelOverrides.<id>.contextWindow` is the user's own value, owned by
      `modelContext` and kept by every save. A model whose chat template takes
      `enable_thinking` (`chatTemplateThinking: true`) gets `compat.thinkingFormat: "qwen-chat-template"`:
      without it pi sends OpenAI's `reasoning_effort`, which Qwen-style templates on llama.cpp and vLLM
      ignore, so thinking could never be turned off and every turn (compaction included) would pay for it.
      `false` removes that format, `null` (unreported, or a client that predates the field) leaves the
      model's `compat` as written; a known value also clears `thinkingFormat` from that model's
      `modelOverrides`.
    - **Keys.** The key never crosses the wire (`hasApiKey`). A typed probe key resolves a whole `$VAR` /
      `${VAR}` reference and is otherwise used literally; a `!command` is never run by a probe (a narrow
      subset of pi's resolver, enough for Detect, not a mirror of it). A probe naming `endpointId` reuses
      the saved key only for that `custom-*` endpoint's unchanged address. The key and the address are
      read from the same `models.json` snapshot and the saved key goes through the same probe rules —
      never pi's `runtime.getAuth`, which runs `!command` keys and may still hold an older file's
      configuration — so a command-backed key is probed without a key (the user can type one), and an
      externally changed address never receives the previous key. Any other address is probed without it,
      and a keyed probe refuses redirects.
    - **A server keeps its origin (decision).** pi resolves auth by provider id at request time while a
      live session keeps the model object it was created with, so changing a provider's origin under the
      same id lets a refreshed key reach the old origin from an open chat, or an old key and hand-written
      `headers` reach the new one. An edit may change the path within the same origin; a different server
      is added as a new one, with a new id. A save is also refused while a model or model override routes
      to its own `baseUrl` on another origin, which the form neither shows nor manages. An empty key writes
      the `thinkrail-no-key` placeholder pi needs to count the provider as available. For the same reason
      a new server's id is never reused: it is `custom-<name or host slug>-<6 random hex>`, so removing a
      server and adding another with the same name can't hand the new key to a chat still open on the old
      one.
    - A save or removal that changes the file refreshes the runtime (best-effort; a refresh failure is
      logged, since the file is already written) and publishes `provider.changed`; a no-op does neither.
  - `agentSessionManager` — sessions keyed by `session.sessionId` (each `Entry` also tracks its
    `workspaceId`), `createSession({ cwd, workspaceId, model?, thinkingLevel? })` → `createAgentSession(...)`
    with a per-session `SessionManager` **and `buildSessionSettings(cwd, projectTrusted)`** (the user's
    real settings with `getImageAutoResize()` answering `false` on that instance — never persisted — so the
    `read` tool sends image files **raw**, bypassing pi's photon/WASM resizer that the single-file binary
    can't bundle; the web UI downsizes user-attached images itself at attach time — `apps/web`'s
    `chat/imageAttachment` caps the long edge at 1568px — and the `imageGuard` extension below is the
    in-context second line of defense). The override sits on the getter, not in the merged settings: pi
    rebuilds `settings` from disk on every `reload()` (the resource loader reloads inside
    `createAgentSession`), on a trust change and on every persisting setter's `save()` — an in-memory
    `applyOverrides` would be dropped by pi's own persisting setters — while every pi consumer of the flag
    (prompt, queued and tool-result images) asks `getImageAutoResize()`. Since pi 0.87 the same setting also
    governs prompt-attached and tool-result images, so the override is what keeps pi from rewriting user
    text with `[Image omitted…]` hints (which would defeat the client's optimistic-echo
    dedup). Delegated children run on the same settings: `delegation` binds `buildSessionSettings` as the
    core's `buildChildSettings`, which receives the trust the parent context's `isProjectTrusted`
    answers (`liveParentContext`; pi-delegation decision #31, issue #604). A shared `registerSession`
    publishes each event
    tagged with its id + `bindExtensions({ mode:'rpc', uiContext })`. The event projection retains the
    final `agent_end` assistant's reported terminal metadata and attaches it to `agent_settled`, so the
    wire has one authoritative automatic-work terminal even when compaction/retry happens between those
    events; it forwards rather than re-derives pi's result. A `compaction_end` is separately projected to
    a **fresh allowlisted event**: its `result` carries only `tokensBefore` and optional
    `estimatedTokensAfter`, never pi's summary, entry id, usage, or extension details. Tool
    `tool_execution_end` / `tool_execution_update` frames drop `structuredContent` from the (partial)
    result: pi's value for programmatic callers (bash puts up to 1 MiB of raw output there), never
    persisted and never rendered, so forwarding it would only grow every live frame and the browser
    store. `entry_appended` is projected to `{ entryType }` only: extension and pi-internal entry payloads
    never cross the wire. One exception: a displayed extension notice (`isExtensionNoticeMessage`) that an
    extension commits from `turn_end` or `agent_before_settle` leaves as a `message_end` without its
    `details`, because pi announces it only as an appended entry. Pi emits no `entry_appended` for a
    custom message it announces by `message_end`, so a notice never crosses twice. **Image bytes never cross it either.** Every image is projected to a reference
    through `images.projectImages(…, sessionId)` ([[submodule-server-images]]) at each of agent's wire seams:
    - `projectSessionEvent`, which covers every event, `turn_end.toolResults` and `agent_end.messages`;
    - `getSessionMessages`;
    - `readChildTranscript`, scoped to the **parent** chat;
    - an MCP approval's `toolInput`, where its `ExtUiRequest` is built, so `pi.extensionUi` and
      `session.state.needsInput` carry refs too.

    The host observers (turns, analytics, continuations, todos) therefore read the projected event. None of
    them reads image data. pi's own objects are never mutated: model context, persistence and the
    oversized-image guard still see the bytes. The image source the host injects is agent's live lookup, `sessionImageSource`:
    - the owning chat's `sessionManager.getEntries()` plus `session.messages`, which also covers compacted
      history and in-flight messages;
    - only a chat live in this host and not tombstoned is servable. So deletion, archive teardown
      (`removeWorkspaceSessions`) and dispose all stop its images. After a restart, a chat serves again
      once the page's resync re-attaches it.

    The live entry retains
    that settlement in `SessionSummary.lastSettlement` for reconnect after Pi removed a failed attempt from its rebuilt
    context; a new `agent_start` exposes explicit `null` (no current terminal) so an older persisted failure
    cannot reappear mid-run, while disk sessions remain transcript-authoritative. A live summary also
    carries pi's queue snapshot (`SessionQueueState`, only when non-empty): `queue_update` fires only on
    changes, so this is the read-side seed that lets a client attaching mid-run render messages queued
    before it connected. Each queue lane also retains the complete content of browser-queued messages only
    while Pi reports the corresponding text entry pending. That transient mirror exists solely because Pi's
    destructive queue API returns text but drops image blocks; Pi's queue events remain authoritative for
    membership/order. The host projects only a conservative `hasImages` aggregate into summaries/events, so
    queued image bytes do not ride the ordinary read stream. The destructive queue replies stay inline,
    because the composer re-sends them.

    Pi ≥ 1.5.1 clears a delivered image-only (empty-text) queued message itself (upstream #8612); the host
    override that counted such deliveries and synthesized the emptying `queue_update` is gone, and the
    manager's image-only steer/follow-up regressions now pin pi's native behavior.

  - **Normalized session state** is one host projection over orthogonal facts, never a second agent runtime.
    Live derivation reads Pi execution/queue state, the question phase registry's exact expected/waiting id,
    the extension-dialog registry, the oldest subagent question waiting for the user (Subagent questions
    below), final settlement, and explicit-Stop intent. Needs-input outranks working
    for presentation while the underlying execution may remain running. A tool response `blocksTurn` only
    when its mailbox is actually waiting and Pi reports exactly that one pending tool. Entering the wait
    republishes state because the tool may emit no further events until answered. Live execution spans
    `agent_start` through the host's `agent_settled`, even when Pi clears `isStreaming` before awaiting
    settlement hooks. Only `agent_settled` creates a normal completion; one terminal classifier distinguishes success, error, length, abort, and missing work.
    Explicit Stop records its current run id as cancelled before abort and stays quiet; an unfinished run
    found after restart becomes interrupted.

    **Background work holds unread.** While an idle chat still owns a running/stopping background command
    or a queued/running delegation child, its completion is reported but `completionUnread` stays false,
    so neither the attention dot nor an out-of-app notification fires while the agent's work is still in
    flight; needs-input is never held. The command change listener and the delegation lifecycle listener
    republish the parent's state on a coalesced `setImmediate`, after the same-tick completion delivery
    that wakes the parent has already flipped it to running — so the last finishing child never flashes
    the dot before the woken turn. The portable packages own that same-tick wake, also while their
    post-settle idle flush is pending ([[module-pi-subagents]] Result delivery). Queuing the republish
    behind that flush's `setTimeout(0)` instead was rejected: it leans on cross-module timer order and
    still flashes whenever the flush runs late. The one remaining flash is a wake pi defers: a result
    landing during the `agent_settled` emission, after this listener published idle. Only a settle handler
    could deliver one there; ThinkRail's are synchronous and command exits arrive as I/O callbacks. A completion that does not wake the parent (user stop) releases the hold
    on that republish; a delivery gated by a reload or trash hold also releases first, and its later wake
    clears the unread again. Disk-only sessions have no live work and never hold. The same fact is published as
    `backgroundWork`, so clients show the idle chat as working (contracts' `isSessionWorking`) instead of
    quietly finished.

    State ids come from Pi's active session-entry chain: run/interruption from the latest run-opening
    entry — a user entry, or a `chat-handoff` or `peer-task` custom message (a continued chat's first turn
    and a peer's tasks have no user entry; other custom messages such as tool responses never open a run) —
    completion from the decisive
    assistant entry, questions/dialogs from their interaction ids. A question
    needs input from the live mailbox; without a live phase, an attached session reads it from the
    transcript only as an acknowledged call (repair ack), while disk state still reads an unanswered
    dangling call, which attach-time repair will ack. Disk state
    is reconstructed from the complete active branch; a file read/parse failure fails the all-workspace
    snapshot rather than omitting a row. Receipt initialization runs unless both metadata files load (first
    install, or a file persistence set aside as unreadable, which is logged): it marks existing completion
    ids handled but never suppresses unresolved input. Because it runs before serving, it is the one
    best-effort reader: an unreadable transcript or session directory is logged and left unbaselined
    instead of blocking host startup, while the later snapshot keeps failing until the file is repaired.
    Receipt writes are serialized and atomic.
    Disk-only state reads reuse a bounded in-memory `diskSessionCache` projection, never an attached
    `SessionManager` or a final `SessionState`. The existing strict header scan and pi listing still run
    before each authoritative read. A snapshot keeps the title, first prompt, last branch activity and
    `sessionState`'s minimal entries from the last user prompt onward (the whole branch when there is no
    user prompt); older entries cannot affect the latest run or an unsuperseded interactive call. Known
    message formats drop text, image bytes, tool arguments and result bodies, and an assistant message keeps
    only its tool-call ids/names, stop reason and time — not its api, provider, model or usage, which the
    derivation never reads (the full-branch and projected `sessionState.test.ts` runs pin that equivalence;
    a derivation that starts reading another field must extend the projection). An unknown message role
    retains its original entry under the same cache budget, preserving the previous reader's behavior.
    Receipts, cancellation/completion
    metadata and the enabled interactive-tool registry remain live inputs to every derivation.
    The cache holds at most 2,048 snapshots and 8 Mi characters of serialized projection. It admits a
    snapshot only while it fits and never evicts a valid one to make room: every state read scans the same
    files in the same order, so recency eviction would throw out exactly the snapshot the next scan needs
    and a working set over the budget would miss on every file. Past the budget, hits degrade to roughly
    budget ÷ working set instead. Each read checks
    the resolved path's device, inode, size, nanosecond modification/change times and mode; changed,
    missing or unreadable files discard their entry. A parse that changes its own file (pi migration) or
    overlaps an external write is returned for that read but never cached under an old stamp. Directory
    discovery prunes deleted entries, trash/workspace removal forgets their snapshots, and disposal
    clears the cache. This removes repeated `SessionManager.open`/branch projection work, not pi's
    remaining per-scan listing cost or cold-start parsing.
    Sessions publish full state records on semantic change. Pending extension dialogs retain their
    full request so reconnecting clients can render and answer the exact blocker rather than seeing an
    unusable needs-input marker.

    `listSessionStates` returns every top-level live/disk session; `acknowledgeCompletion`
    compare-and-sets only the current exact unread completion; `markWorkspaceUnread` drops the receipt of
    the workspace's most recently active session (latest branch-entry timestamp) that
    `canMarkCompletionUnread` admits — idle, unblocked, background-free, a non-cancelled read result —
    and `markWorkspaceRead` receipts every unread completion in the workspace; both cover disk-only sessions
    and publish each changed record. For Settle, the optional read guard checks activity and the observed
    completion and question identities after discovery, even with no unread results. `null` means vetoed
    before any write, distinct from `[]` (nothing to read).
    On an id mismatch, republish the unobserved records even if unchanged: a client may never have seen
    a question or disk-only completion and must be able to retry without reconnecting.
    The shared collector awaits disk discovery *first* and then assembles
    live and disk sources in one synchronous pass (live wins by id), so a chat that attaches mid-scan is
    counted once instead of slipping between the two lists — the same holds for `listSessionStates`; `nudgeSession` atomically skips needs-input,
    queues while Pi is streaming or an idle nudge has reserved the next prompt, and otherwise prompts.
    During asynchronous `agent_settled` hooks the host still reports a running turn for receipt safety,
    but Pi no longer drains its queues. Hold input submitted in that window as cancellable admissions,
    not Pi deferred prompts (invisible to Stop). Project them after Pi's matching lane and restore their
    text and images on drain. After subscriber settlement, wait for each admission, not its entire turn:
    remaining sends enter Pi's steering or follow-up lane during the first run, including a custom
    turn Pi already started before the delivery microtask. A streaming receiver is not a reason to
    wait for another settlement: it may pause on a question. Each send holds its own
    reservation through preflight, even if removal or Stop withdraws its content mid-hook. A staged
    preparation (including early dialog input) scopes a same-session withdrawal flag independently of
    observation. Explicit withdrawal prevents forwarding by either extension send API, including Pi's
    deferred actions and user prompts still awaiting admission. Each forwarded send detaches its own
    scope at claim: withdrawing the parent later cannot suppress the child run's extension events.
    A hook returning `handled` is not withdrawal. Until its forwards claim admission or finish,
    keep the parent cancellable without replaying its hook. A prepared or transformed parent waits
    for all its forwards to claim admission or finish, even when no other work blocks the queue.
    Check deletion and replacement priority at dispatch and at claim. Resume held forwards in order
    on rollback or after replacement admission; disposal discards them. A user forward paused after
    transformation resumes with its prepared
    text and images, inheriting the parent lane only when no lane was specified. A child still inside
    preparation holds its own reload reservation even if the parent is withdrawn. A recognized
    slash command leaves the queue immediately before handler dispatch, never after side effects have
    begun; its reservation lasts until the handler returns. For other sends Pi claims the run or lane
    only if the send is still first eligible. An overtaken send keeps its prepared input behind Interrupt.
    An optional host `StageInput` callback on prompt, steer, follow-up, nudge and review fixes returns opaque scope,
    claim and finish hooks. Scope surrounds Pi preparation (including early dialog preparation) and
    submission; claim distinguishes command dispatch from message admission. Before the first observed
    preparation install a session-level wrapper for Pi's fire-and-forget
    extension sends. It retains no send-specific state: a nested send can outlive the command handler.
    Pi's per-send queue callback attaches the opaque staging factory to the actual admitted item, even
    after asynchronous transforms. Carry it across native requeues and staged fallback by item identity,
    never by text. Extension user messages use the same queue callback. Streaming custom messages
    bypass the editable lanes. Mirror each extension admission by its Pi message object until
    core drains the lane. Retire the entire consumed batch (including user and host messages)
    synchronously before turn preparation: an edit or Stop during a hook must neither replay nor
    roll back a consumed message. Internal drains merge the full payload and original intent by lane and admission
    order alongside user and host keepers. A leading extension keeper can start the fallback turn.
    Stop and explicit queue clearing cancel extension keepers without exposing them to the composer.
    Host-authored messages use a per-send callback instead, never entering both mirrors.
    Only the host interprets these hooks; no analytics or consent data enters the agent API.
    Mirror images only at Pi's synchronous queue admission, after extension transforms, so a snapshot or
    a different turn starting cannot erase attachments still in asynchronous input handlers.
    Compaction pauses delivery without removing content. A rejected preflight leaves the send recoverable
    in its lane, with no live reservation or automatic replay. A sender that owns recovery (review
    batches) supplies `onPreflightFailure` instead: on failure or withdrawal before claim, notify the
    owner and discard the package. Neither row editing nor a queue drain restores generated content
    to the composer alongside its original drafts. Errors after acceptance never duplicate it.
    An ordinary Interrupt abort reserves the next prompt across the RPC gap even with no staged sends.
    Neither removing the last item nor draining the composer for `/compact` releases priority:
    a steer, follow-up or nudge can still arrive before the replacement. Once it starts, earlier staged
    sends awaiting admission keep priority in their lanes. Later prompts and steers join the steering
    tail; nudges, user and host follow-ups share
    the follow-up tail, including during ordinary settlement. A host message also waits for earlier
    steering admissions: otherwise it can start the idle turn before the user's input. Rejected entries
    never hold the lane.
    An uncontested idle replacement retains direct prompt error handling. Resume on abort failure or after two seconds without a replacement after the ack: a disconnected
    client or a locally rejected frame must not strand accepted sends. Stop instead restores both lanes
    and records cancellation through the subscriber settlement,
    never retroactively on an idle run.
    A dialog awaited by the hook is the exception to delayed admission: use Pi's live queue disposition
    before dismissing it, then carry the accepted message across settlement. A handled send leaves it open.
    Internal requeues, including idle fallback after a queue edit, never prepare against or dismiss a
    dialog: keeping a message is not a new response. Preserve its native lane and use the admitted
    content directly instead of applying input transforms again when the hook returns.
    Ordinary idle steers retain their explicit queue semantics. `SessionSummary.state` and `session.state` use the same
    derivation, so a client proves the exact rendered completion by id rather than inventing lifecycle.

    New-session and pre-session entrypoints capture the current generation; operations on a live session use
    that session's retained runtime. `abort` remains available as the cancellation control path.
    `prompt`/`steer`/`followUp` (with images) /
    — the optional `onPreflight` fires at Pi admission (started, queued or handled), not when the
    host stages the send. It lets a caller record acceptance before the agent's turn ends
    — **both `promptSession` and `followUpSession` resolve the delivery mode against the session's
    LIVE `isStreaming`, never the caller's belief about it**: `prompt()` throws mid-turn (so it falls
    back to `steer`), and pi's `followUp()` only *enqueues* into a queue that a run already in flight
    drains (so on an idle session it falls back to `prompt`, else the message parks forever — the way a
    `review.sendBatch` into a re-attached review chat marked its comments sent to an agent that never
    saw them) / **`clearQueueSession`** (Pi's `clearQueue()`: drains both queues but returns only text,
    while the host snapshots its reconciled transient mirror first and returns complete per-message text +
    images. Pi emits the emptying `queue_update`). Its optional text-only precondition rejects before
    touching Pi whenever either tracked lane has queued images; manual compaction uses that guard, while
    **`abortSession(..., true)`** synchronously claims the Stop and drains the queue in one manager operation.
    If an accepted question result is still persisting, Stop grants it a bounded grace period before signalling
    Pi's abort; this prevents an async post-tool hook from deadlocking Stop while still preserving the normal
    fast path. It drains once more immediately before abort and appends those late arrivals to their original
    lanes; it then waits for idle and returns the complete ordered queue, so deferred Stop cannot race a
    continuation or lose images /
    **`removeQueuedSession(sessionId, kind, index)`** — per-item queue removal, which Pi's
    API lacks (queues are bare string arrays, `clearQueue` is all-or-nothing): drain via the complete-content
    path, drop `lane[index]` (out-of-range → `removed: null`, everything re-queued), and re-queue each keeper
    with its images in order. Keepers already passed Pi's input hooks. Submit prepared content with its
    original streaming lane; ordinary `steer()`/`followUp()` could transform it again or swallow it. Each
    native admission emits `queue_update`. **No-loss guarantee:** if the run settled during the operation the
    re-queued keepers would park forever (Pi's queues only drain inside a run), so the idle case drains them
    through the same idle-delivery fallback as `followUpSession`. Both removal drains are native-only:
    never resubmit a rejected or pending staged send as a keeper. When native admission is blocked or idle,
    stage the native keepers as one ordered batch, after Interrupt replacements but before ordinary staged
    sends. This preserves each lane's displayed native prefix and lets Stop claim all undelivered content. Delivery is by queued message
    identity, not text: identical prompts can have different lanes and attachments. An edit waits for admission, not turn
    completion; delivery timing may degrade across that race window, content is never lost
    (pinned by the idle-fallback unit test) —
    `setModel` / `setThinkingLevel` / **manual `compact` guarded per session** (a second overlapping request
    is rejected before Pi can overwrite its one compaction controller; an active Pi compaction also blocks
    entry) / `getSessionStats` (+ contextUsage) / `getContextBreakdown` (*Context breakdown*) / `getSessionCommands` /
    `listAvailableModels` / `listSettledModels` (the same snapshot without starting a refresh) / **`clampThinkingForModel`** (pi's `clampThinkingLevel` for a `{model, level}`
    pair — `model.clampThinking`; the host uses it so defaults and live-session effort changes follow Pi).
    Earlier, #394 showed ThinkRail's `available[0]` differed from Pi's pick and hit a proxy 400. ThinkRail
    resolves new-chat defaults host-side from `AppConfig`, falling back to pi's global `settings.json`
    default (`piDefaultModelRef`), then `preferredDefaultModel` (pi's provider default, then the first
    available model) among non-environment connections, then among all available connections, when an
    earlier choice is unset or unavailable, without rewriting either setting.
    Project `.pi/settings.json` defaults do not apply to new chats. `available[0]` alone was catalog order — `openai/gpt-4`, an 8K-context
    model, for a fresh OpenAI connection. An explicitly requested unavailable model is rejected rather
    than silently substituted. The host passes the chosen model explicitly so the UI and session agree.
    Plan review uses this same `resolveNewChatModel({})` for unset reviewer overrides: AppConfig
    `defaultModel`/`defaultEffort`, with the preferred model and `medium` effort as fallbacks.

    **Models cross the wire as `WireModel` (never pi's raw `Model`):** `toWireModel` projects a
    `Model` onto the wire's **allowlist** (see `WireModel`) — so `baseUrl`, `headers`, extension/provider
    routing data, and any other field are excluded by
    default — and the inbound side re-resolves the ref by `{provider,id}` via `resolveWireModel` against
    **`settledAvailableModels`**: `createSession` uses the current generation, while `setModel` uses that live
    session's retained runtime. Therefore a model newly shown in the global picker can be unavailable to an
    older live chat and fails with a closed model-unavailable error rather than crossing generations. Pi uses
    `Model.baseUrl` verbatim, so a client's baseUrl
    is never trusted (blocks disclosure *and* arbitrary-URL injection). The **hydration read side** —
    `listSessions(workspaceId, cwd)` (live sessions
    **unioned with on-disk** ones pi persisted under `cwd`, live winning on id → `SessionSummary[]` tagged
    `live`; before treating the **detached** disk list as authoritative it strictly scans every transcript
    header and verifies pi returned every file, so an unreadable/malformed/skipped transcript rejects the
    read rather than masquerading as absent and being tombstoned by reconnect reconciliation. A `.jsonl`
    whose first parsed entry is not a session header is not a transcript — pi's own listing skips those
    files, and extensions keep sidecar logs there (e.g. pi-automode's `<session>-pi-automode.jsonl`) — but a
    file with no parsed entry at all still rejects. A registered live
    session's own exact `SessionManager.getSessionFile()` path is excluded from that disk preflight: its
    in-memory entry is already authoritative, and pi may truncate/rewrite that path while the host lists,
    so treating the transient physical state as a detached corrupt chat would blank every chat on reload) +
    `getSessionMessages(sessionId, workspaceId, cwd)` (re-opens a disk session into the manager if
    not live, first resolving any model named by the transcript in the active process runtime,
    retrying pi's renamed providers under their current ids; when
    that model is unavailable, PI selects the current default without persisting a model change on open;
    PI records the replacement when the user sends a message. Legacy transcripts with no persisted model
    reference also use PI's model resolver—then returns `{ summary, messages }` —
    `TranscriptMessage[]`: the pi-canonical subset **plus
    `custom` messages**, which carry the `tool-response` replies (and the retired `ask-user-answers` form in
    older transcripts) an interactive tool's card pairs by tool call id, **plus `compactionSummary`**, pi's durable marker for the messages compaction summarized away.
    `history.displayTranscriptMessages` puts those summarized turns back in front of the marker so the
    same session can still review them; the marker is what keeps the cut visible. Live `session.messages`
    still supply the streaming tail after that marker. Which roles those are is
    **not decided here**: the filter is contracts' `isTranscriptMessageRole`, shared with `history`'s index
    so the two cannot drift and shift `messageIndex`), plus **`ensureSessionAttached(sessionId, workspaceId, cwd)`** — the same single-flighted
    re-open with no transcript read, for a caller that only needs the session *promptable* again (the
    review send's follow-up into an existing chat). It answers **`false` only when the id names no transcript
    in that cwd** — the sole case a caller may recover from by starting a new chat — and **throws** on
    every other re-open failure, so a merely-unreadable session can never be mistaken for an absent one
    and silently forked; the disk half is what survives a host **restart** — and re-attaching runs
    **`repairDanglingToolCalls` (the `sessionRepair` sibling) BEFORE `createAgentSession` seeds its
    context**: a host death mid-tool leaves the final replayable assistant tool batch unpaired, every
    provider rejects such a leaf (the chat would brick), and appending behind a live session would desync
    its in-memory state — so the missing results are paired at the one choke point every post-restart
    session passes. Repair is **tail-only and replay-aware**: pi positionally closes a pending tool batch
    before examining the next assistant message, then drops `error` / `aborted` / `length` attempts. Pi never
    executes tool calls from a length-truncated response because their arguments may be incomplete; those
    calls therefore repair with ordinary error results, never an answerable ask ack. Failed attempts
    never contribute candidates but still close an older one; any later user, custom,
    compaction, or assistant message makes that gap ineligible for a persisted leaf append. Only unique
    results whose call id **and tool name** match the final candidate batch may follow it, and parallel
    calls already carrying valid results are left alone. This prevents a late result from surviving
    without its omitted call and permanently poisoning OpenAI replay. Generic
    missing calls get pi's abort convention (`isError` "Operation aborted (host restarted…)"); a dangling
    ask gets the canonical ack (`details {kind:"ack"}`), so its card remains answerable while the transcript
    is provider-valid;
    **`respondToTool(sessionId, toolCallId, response)`** — the interactive-tool reply path (see the
    `toolResponses` bullet); **`settleSessionsForShutdown(timeoutMs)`** — the polite half of shutdown:
    synchronously close every command service and subagent completion owner and start every hidden-child
    cascade before aborting any streaming parent. Preserve parents with a recoverable live ask phase
    (`expected`, `waiting`, or `answer-accepted-uncommitted`); dispose every hidden child (including those
    whose parent is idle), include cascades already pending from concurrent removal, and wait for all under the one
    bound. Shutdown atomically closes answer admission before it snapshots phases: an expected/waiting ask
    stays dangling for ack repair, while an already accepted answer reaches its native persisted result and
    then the continuation is aborted. A reply racing after that snapshot is rejected rather than accepted and
    lost during disposal. Destructive teardown drains both Pi input queues before abort/disposal, including
    recoverable chat deletion, workspace archive, polite shutdown and emergency disposal. Pi's
    `abort()` only signals the current core run and waits for session idle; post-run handling can continue
    queued input with a fresh abort controller, so abort alone can restart work and strand disposal.
    While Stop waits for an accepted answer, stage new arrivals until the second drain. Otherwise
    Pi can consume steering between persistence and resumption of Stop, losing restorable content.
    Removal/archive/deletion reuse Stop's entry-based drain and bounded accepted-answer grace, draining
    again immediately before abort to discard input queued during that grace. Public commands retain their
    deletion guard; captured-entry teardown bypasses it so archive still settles tombstoned parents.
    Polite shutdown instead preserves unanswered asks for restart repair, drains again at an accepted
    result's persistence boundary, and retains its existing shared shutdown budget. Synchronous disposal
    (including failed preparation) clears queues before disconnecting Pi, after the host unsubscribes so
    disposal does not publish an extra queue event.
    Explicit user Stop synchronously claims an unanswered ask before signalling Pi; when
    Submit already won it gives that exact result boundary a bounded grace period, then signals abort even if
    persistence is still pending. The answer RPC resolves only when `turn_end` contains the accepted native
    result; a replaced or missing result rejects it. Every disposal path abandons the registry before
    unsubscribing so accepted-answer promises cannot strand.
    `abandon()` is process-disposal plumbing, not semantic cancellation: it unblocks the in-memory tool only
    immediately before synchronous session disposal, and real-`SessionManager` restart coverage pins that its
    returned result is not persisted ahead of attach-time repair. `disposeAllSessions` remains the synchronous
    emergency stop, but registers its best-effort child cascades
    in the same pending set; `getSessionWorkspaceId(sessionId)` (the live session→workspace
    lookup the host's `set_title` handler keys on) and `getSessionAttribution(sessionId)` (the same, also for a
    session still preparing — the extension-UI publisher's scope, since `session_start` runs before
    registration); **`hasBusySession(workspaceId)`** (true while a session
    there is preparing, compacting, holding an admitted prompt's pre-flight or held reservation, working,
    waiting for input, or holding queued messages — the host's
    long-settled removal guard); **`hasActivelyWorkingSession(workspaceId)`** (the narrower settle guard:
    pending session creation before a record exists, then contracts' `blocksWorkspaceSettle`. Live records
    publish `settleBusy` across compaction and preflight reservations, including release without a Pi event.
    Native steers and follow-ups (including nudges) hold independent reservations until Pi returns or
    rejects: a waiting question can otherwise look safe to park during another input hook.
    This keeps clients aligned with the host without treating admission as a new turn. The guard rejects active
    execution or background work while allowing an otherwise idle paused question);
    **`hasPendingInputSession(workspace)`** (strict live + disk-only check for any `needsInput !== null`
    session; rejects on discovery errors so `workspace.removeSettled` cannot mistake an unreadable
    transcript for the absence of a question);
    **`isSessionStateInitialized()`** (whether the host's receipt baseline is ready); `removeSession`/`disposeAllSessions`;
    **`removeWorkspaceSessions(workspaceId, cwd?)`** (the **archive teardown**: close session admission for
    the workspace before its first await, capture every registered parent, synchronously close its resource
    owners, and start parent abort/removal while concurrently draining preparations from the retired
    workspace generation. A preparation that finishes afterward disposes its unregistered owners/session
    instead of publishing into the archived workspace. An unanswered question is not preserved for restart
    during destructive removal. After both barriers settle, dispose every live session for the workspace
    **unconditionally** — bypassing the per-chat delete
    guard that `removeSession` enforces, so a chat whose recoverable delete is mid-trash cannot abort the
    teardown loop and strand its siblings — then delete pi's on-disk transcripts rooted at
    the worktree `cwd` — pi's `SessionManager` is append-only, so purge = `list(cwd)` then `rm` the files
    whose recorded `cwd` matches, never `rm -rf` the encoded dir since pi's cwd→dir encoding can alias
    distinct cwds; `cwd` omitted on a double-archive skips only the disk purge);
    **`deleteSession(sessionId, workspaceId, cwd)`** (mark it deleted before any await so an in-flight disk
    attach cannot register afterward; that tombstone also makes a retained live entry non-addressable to
    **every session command, including `session.dispose`, for the full delete transaction**, so another
    client cannot append a turn behind the pending trash move or destroy the rollback target. **The
    transaction is single-flighted per session id**: a concurrent second trash click (another tab/client)
    for the same chat joins the running transaction (or is rejected as unknown when a foreign workspace
    names the id) rather than starting a rival one — two owners of the shared tombstone would let the
    loser's failure roll it back mid-move and briefly re-open the chat — and **only the transaction that
    installed the tombstone clears it on failure**, so an earlier successful deletion's permanent tombstone
    survives a later spurious re-delete. Abort a live turn if needed but retain the live entry, resolve a
    live transcript from that session's own `SessionManager` (never a lossy directory listing), otherwise
    use the same strict disk lookup above, move the exact matching-cwd transcript to the OS trash via
    `trashFile`, then dispose the live entry and publish `SessionDeletedPayload` for client convergence;
    a newly created empty live chat whose reserved JSONL path has not materialized has nothing recoverable to
    trash and is disposed directly. Staged admissions check the tombstone both before dispatch and after
    asynchronous preflight. The deletion abort drains only native messages: disposal discards staged
    input on success, while rollback resumes it without repeating preparation.
    Any lookup or trash failure throws, rolls back the tombstone it installed,
    restores command access to the same
    transcript/live entry, and publishes nothing; there is deliberately no permanent-unlink fallback behind
    a recoverable UI action);
    `setSessionPublisher` + `setSessionCreatedPublisher` (broadcast the initial `SessionSummary` after
    `createSession` registers a new host-owned session—not when an existing transcript reattaches—so peer
    frontends discover it without inheriting placement) +
    `setSessionDeletedPublisher` + `setSessionManagerFactory` seams.
  - `oneshot` — one-shot LLM completions **without** an `AgentSession` (no tools/extensions/disk):
    `completeOnce(request)` picks a model from the shared runtime's authenticated set and dispatches a
    single `runtime.completeSimple()` — pi's canonical provider-agnostic request path, which resolves
    the model's auth itself (OAuth refresh included) and also serves providers that only implement
    `streamSimple` (extension-registered ones). `pickModel(tier)` = the model choice: `cheap` prefers a
    curated small/fast allowlist (`modelDefaults`' `CHEAP_MODELS`, shared with the subagents' fast tier) ∩ the authenticated set, else the cheapest priced model by per-token cost (an unpriced catalog entry is a free, preview,
    or stealth tier that rate-limits or disappears), else the `default` pick; `default`
    = `preferredDefaultModel`; `null` when nothing is authenticated. This is the primitive the `assist` tasks
    (plan summaries, PR drafting) run on — the only place model **dispatch** happens outside a session.
  - `webUiContext` — `createWebUiContext(sessionId, currentToolCall?)` builds the `ExtensionUIContext` pi
    calls (dialogs round-trip to the browser, fire-and-forget methods push). A dialog names the tool call
    it is about (`toolCallId`) so the web asks on that call's card: the manager passes pi's own
    `agent.state.pendingToolCalls` and a dialog anchors only while **exactly one** call is running (the
    common gate-before-a-tool case; parallel calls stay unanchored rather than guess), and
    `selectForToolCall` anchors explicitly and carries the call's `toolInput` (the MCP guard). `setExtUiPublisher`
    (server→client push seam; an optional `ExtUiAudience` narrows a push by `belowProtocol` and/or
    `atLeastProtocol`), `setExtUiReach` / `extUiReachesClient` (host probe: would a dialog of this chat reach
    a connected client now), `resolveExtUi` (browser reply), `cancelExtUiForSession` (on dispose, and once pi accepts a
    user message — a steer or follow-up pi `"queued"`, or an idle prompt whose `preflightResult` says
    `"started"`/`"queued"` — which then answers every pending dialog of that chat; a message an input
    extension `"handled"`, or one preflight rejects (no model, no credentials), leaves the dialog open, and
    the queue's own re-queuing in `removeQueuedSession` cancels nothing),
    `notifyExtUi`, `notifyExtensionError` (pi's `ExtensionError` → one client-visible `error` notify
    carrying extension + event + cause — the cause capped at 500 chars because `error.error` is
    remote-shaped, and the extension named by its **directory** when its file is an anonymous
    entrypoint (`SKILL.md`, `index.ts`), never "Extension SKILL.md failed"; a bare
    "An extension failed." is what made #277 unreadable from the UI alone). The manager's
    `bindExtensions({onError})` wraps it in `reportExtensionError`, which does **two** things the notify
    cannot: for a live entry, it writes one `warn` to the rotated host log carrying the **full**
    `extensionPath` and the extension's own `stack` (rehydrated onto an `Error` so it lands in the structured `err` field — the
    chat gets the short name, the log gets the unambiguous one, and a crash stays findable after the tab
    is closed), and it **gates the client push** on `entry.registered`, the explicit flag
    `registerSession` sets when it puts the entry in the map. The event path's `sessions.get(id) === entry`
    cannot be reused: `bindExtensions` runs inside `prepareSessionEntry`, *before* registration, so the
    stricter form would suppress the `session_start` failure #277 is about. Nor can *absence* from the map
    stand in for "not registered yet" — `disposeSession` deletes without leaving a tombstone, so a disposed
    entry is indistinguishable from an unregistered one, and a late error would be pushed at a client that
    can never drain it. The log is never gated for a live entry, but an entry the host has **disposed**
    (`entry.disposed`, set before `session.dispose()` in every teardown path) downgrades the report to a
    single `debug` line with no stack and no client push: pi 0.87's `finishTurn` agent-loop hook outlives
    `AgentSession.dispose()` and still dispatches `turn_end`/`context` boundaries into the runner we just
    invalidated, so its “stale ctx” and “could not resolve the persisted assistant entry ID” reports are
    echoes of our own teardown, not extension crashes; pi 0.86 disconnected from the agent first, so they
    never surfaced. For a live entry, it attaches an `Error` **only when pi supplied a stack**: several of
    pi's own `emitError` sites omit it (`runner.js` message_end, `agent-session.js` command/`<runtime>`),
    and synthesising one there would record the *host's* stack — pointing the reader at
    `prepareSessionEntry` instead of the extension, which is the opposite of why the line exists.
    **Members distinguish browser calls from terminal-only calls.** *Untranslatable* setters are inert
    no-ops: they take a TUI `Component` factory a web host cannot render (`setFooter`, `setHeader`,
    `setEditorComponent`, `setWidget`'s factory overload; the string-array overload **is** rendered).
    `custom()` instead rejects with `CodedError("EXTENSION_UI_UNSUPPORTED")`, without invoking its factory
    or registering a dialog. An extension can catch `error.code === "EXTENSION_UI_UNSUPPORTED"` and fall
    back to `select`, `confirm`, `input` or `editor`; a supported dialog's user cancellation still resolves
    its ordinary cancelled value. An uncaught rejection follows pi's existing extension error reporting,
    not a fabricated cancellation. `ctx.mode` stays `"rpc"` and `ctx.hasUI` stays true.
    *Translatable* ones must behave: **`theme` is a real `Theme`** (`plainTextTheme`) whose every
    decorator returns its input unchanged. `setEditorText` and `pasteToEditor` publish fire-and-forget
    frames of their own kinds for that session's browser composer: a replacement (an empty string clears
    the draft) and a paste. The paste keeps pi's TUI meaning, not its RPC mode's (which delegates to
    `setEditorText`), because the browser composer has a caret. `getEditorText` remains empty because the
    host cannot synchronously read a browser-local draft. `getAllThemes: []` / `getTheme: undefined` match pi's own
    rpc mode; `setTheme`'s `{success:true}` is a known lie, tracked separately — a web host has no TUI
    theme to switch to, so pi's rpc-mode form (`{success:false}`) is the honest answer.
    `plainTextTheme` subclasses pi's `Theme` and overrides `fg`/`bg`/`style`/`bold`/`italic`/`underline`/
    `inverse`/`strikethrough`/`getFgAnsi`/`getBgAnsi`; `getThinkingBorderColor` /
    `getBashModeBorderColor` stay plain only because pi routes them through `this.fg` — an inherited
    guarantee, so `webUiContext.test.ts` pins them explicitly. **Three inherited members still answer for
    the terminal, as data rather than escapes:** `getColorMode` (`truecolor`, from the constructor — pi's
    `ColorMode` is `"truecolor" | "256color"` with no "renders no colour" value), and the `colors` /
    `appearance` getters, which resolve every `""` token to pi's guessed terminal defaults (for example
    `colors.accent` is an RGB value) and report pi's detected light/dark appearance. No honest plain
    answer exists for any of them. They cost nothing while an extension colours *through* the theme —
    every such path returns plain text — and only bite one that reads a mode or colour and then emits ANSI
    on its own into text the bridge does not carry, such as a `pi.setSessionName` title (those names are
    stripped where the host reads them; see Session titles). Its colour table exists **only** to satisfy the constructor signature:
    every method that would turn a colour into an escape is overridden, and the members that still answer
    for the terminal read the constructor's *mode* or pi's terminal guesses, never an escape. A pi
    bump that changes the palette breaks the build as a *notice that the theme surface moved*, not as a
    defect.
    **Rejected alternatives** (the one place these decisions are recorded): (1) `{} as
    ExtensionUIContext["theme"]` — the #277 bug itself. It assumed the TUI members are unreachable in
    `rpc` mode, but `ctx.ui.theme` is called by the **extension**, not by pi's renderer, and pi's own rpc
    mode hands out a live theme. (2) An object literal implementing `Theme` structurally — impossible
    without a cast: `Theme` carries private fields. (3) A real `Theme` built from blank colours, no
    overrides — pi maps `""` to the *default-colour* escape (`\x1b[39m`), not to nothing, so themed text
    outside the bridge's frames would keep escapes. (4) Forwarding pi's exported `theme` singleton — it
    is a `Proxy` that throws `Theme not initialized` until `initTheme()` runs, and `initTheme` is called
    only from pi's own CLI entrypoints, never when pi is embedded via `createAgentSession`. Every
    embedder of pi-as-a-library hits this; an upstream fix would not reach us until a deliberate pi bump.
    **Every extension string the bridge publishes for display is plain text** (#890): stripping, not
    rendering colours, keeps one look with `plainTextTheme`. Each member strips its own fields, not
    `publish`, so the stored dialog snapshot stays plain. **A non-string is absent text** (#1356): pi
    loads extensions untyped, a throw outside pi's handlers kills the host, and the page trusts the wire
    contract's `string` (a non-string title once took the whole page down). So the bridge never throws
    on one and never forwards one: a title or message becomes `""`, a status clears, a widget line is
    `""`, a placeholder or prefill is omitted, an option is dropped, and a notify or editor edit is
    skipped. A `select` left with no string option resolves `undefined` without a dialog, `[]` included:
    a dialog with nothing to pick could only be cancelled by sending a chat message. A `select` answer
    maps back by index to a copy of the options as passed; options that differ only in colour look alike
    and the first wins. The strip is `@thinkrail/shared/stripAnsi` (`plainText` for a non-string) — what it
    removes and why no built-in fits are recorded there — the same one session-title reads use.
  - `toolResponses` — the host half of **interactive tools** (tools whose `execute` waits for the person):
    the per-session response mailbox (`ToolResponseWaiters`), respondability, restart repair support and
    late responses. The mailbox is **tool-agnostic**: every entry is keyed by `toolCallId`, the response is
    an opaque value, and the only tool knowledge the host holds is the enabled registry extensions'
    `interactiveTools` map (`extensions/interactive`) — which names wait for a person, and how a late
    response reads to the model — plus the host's own `HOST_INTERACTIVE_TOOLS`, merged after the registry's.
    `ask_user_question` is the first client ([[module-pi-ask-user-question]]
    composed by [[module-ext-ask-user-question]]):
    - The package owns the schema, validation, the `message_end` normalizer that keeps the first ask as
      the response's sole tool call, the sequential `execute` and the result envelope.
    - Its registry entry registers the tool through `sessionExtensions` and declares it in
      `interactiveTools`.
    - New and reopened parent sessions create one mailbox in `createParentSession`, and
      `toolResponseSessionServices(waiters)` hands it to that seam as `expectToolResponse(toolCallId)`
      and `awaitToolResponse(toolCallId, signal)`. A call enters the mailbox only when the extension
      announces it, never by tool name: with the extension off, an `ask_user_question` call (the model
      calling the absent tool, or a same-name package's tool) raises no needs-input, holds no completion
      delivery, and its response RPC fails as not awaiting. The mailbox outlives resource reloads and the
      extension switch: a question asked after re-enabling answers through the same mailbox, and a chat
      created with the extension off adopts it through the one reload the toggle requests, ahead of any
      same-name package.
    - Response → `response`, supersede → `deferred` (the tool returns the pending marker and ends the
      turn; pi still drains the queued composer message), dispose → `abandoned`. Stop rejections pass
      through as the host's stopped error.
    - `agent` imports nothing from an extension: the pending marker and its guard are `contracts`', the
      pending and stopped texts are the host's own, and the late-response wording comes from the
      descriptor's `describeResponse` (else a generic preface plus the response as JSON).
    - A same-name tool from a user package loses to ours through the loader's `preferRegistryTools` order
      ([[submodule-server-extensions]], registered in [[pi-compatibility]]). That keeps the structured
      card and its answer channel paired: an installed terminal questionnaire must not replace execution
      with `ui.input` while the web client renders our card. Its other tools, commands and hooks stay
      available.

    **`delegate_parallel`** ([[module-pi-subagents]] Parallel parts) is the host's own interactive tool:
    `breakdownApprover(waiters)` is the owner's `approveBreakdown` — it announces the call (`expect`) once the
    breakdown is evaluated, waits for the card's `BreakdownResponse` (validated by `readBreakdownResponse`, the
    same object returned so the persistence proof holds), turns a supersede into the pending marker and a
    dispose into abandonment. Its `describeResponse` serves the restart path: a rejection is passed on, an
    approval tells the model nothing started and to call again with the kept parts (the user confirms again).

    An eligible live call is **sequential and blocking**: after validation its `execute` waits for
    `session.respondToTool`, then returns the person's real response through the tool's own envelope as
    the native tool result. Eligibility is shared: an assistant stopped by `error`, `aborted`, or `length`
    cannot execute an interactive call. Questions that depend on an open answer wait for a later round;
    the multi-round interview norm itself lives in the workflow family's `asking-user-questions` concept
    skill ([[submodule-workflow-skills]]).

    The registry tracks `expected` (eligible call announced), `waiting`, `response-accepted-uncommitted`,
    and `stopped` through `turn_end`. This includes Pi's real asynchronous gap from `tool_execution_start`
    through pre-tool hooks to `execute`: graceful shutdown freezes new response admission and preserves an
    expected call; a response accepted before that freeze remains authoritative and is persisted before
    shutdown/Stop aborts its continuation. Stop-first synchronously marks an expected/waiting call stopped,
    so a later response cannot reverse the winner. Semantic validation still gates execution: a response
    accepted in the pre-execute window is acknowledged only if the real tool returned and `turn_end`
    contains its result; a validation error (the tool's asker throws) or a missing result rejects the
    response RPC rather than hanging or claiming success. The proof needs no receipt from `execute`, which
    lives in the package. `persistTurn(toolResults)` matches results to waiters by `toolCallId` and
    accepts only a non-error result whose `details` deep-equal the accepted response: `details` is the
    response itself, so the proof never depends on the wording the tool gives the model. A post-tool hook
    that rewrites only the content is acknowledged, since the response did persist; one that replaces
    `details` or turns the result into an error rejects the RPC. Rejected: comparing the rebuilt envelope
    too (it tied the host to the tool's text and reported a persisted answer as lost whenever another
    extension rewrote tool output). Every expected call Pi does not execute is cleared at `turn_end`. The
    response RPC resolves the phase and acknowledges only after the matching result reaches the persisted
    `turn_end` boundary. Explicit Stop drains the queue and aborts an unanswered phase with a stable
    stopped error; after Submit wins, Stop defers Pi abort until the response persists and then ends only
    the continuation. Either ordering leaves one terminal provider-valid result.

    **Typing instead of answering supersedes the live card, exactly as after a restart.** `steerSession`
    and a streaming-time `promptSession` queue the text in Pi's steering lane first and, only when `steer()`
    reports the `queued` disposition (an extension `input` handler that returns `handled` queues nothing, so
    no user turn would follow the ack), `supersede()` every expected/waiting call: the tool returns the same
    pending marker (`details {kind:"ack"}`) the restart repair writes, with `terminate: true` so Pi skips
    the tool batch's own model request. Pi drains the steering message as the next user turn, and the card
    derives `superseded` from the transcript through the one shape it already understands (pending marker
    + later user message). A later response RPC fails with the `superseded` respondability error; a call
    already in `response-accepted-uncommitted` is never superseded (the response wins and the steering
    delivers after it). Scope is deliberately narrow: only the user's own composer send supersedes — the
    follow-up lane (Cmd+Enter), steering queued *before* the card appeared, `removeQueuedSession`'s internal
    re-queue, and nudges (which already stop at `needsInput`) all leave the card open. When an earlier
    admission delays the composer steer, capture the live call at submission and supersede only if that
    call is still pending at Pi's `queued` disposition.

    A process restart deliberately changes only the continuation mechanism: attach-time repair writes the
    pending marker (`details {kind:"ack"}`, the host's `TOOL_RESPONSE_PENDING_TEXT`) for an eligible
    dangling call whose tool name is in the enabled `interactiveTools` map before `createAgentSession`;
    respondability likewise reports a call of any other tool as unknown, leaving the card answerable but the
    session idle. No argument-shape check: while ours is enabled it wins the name, and a disabled
    extension's tool is simply not interactive, so a foreign same-name call gets the ordinary error repair.
    A length-truncated call receives the same error repair as any other non-executable tool call. With no
    live phase, `respondToTool` injects a `tool-response` custom message (content from `describeResponse`,
    `details { toolCallId, response }`) through `sendCustomMessage({triggerTurn:true})` — or, when the chat
    has an `unavailableModel` (saved model unavailable or pi's unoffered auto-pick), persists the reply
    with `triggerTurn: false` (still behind the reload gate) and republishes state so the questionnaire
    clears without starting a turn until the user picks a model. Thus the question
    survives without restoring a JavaScript promise or calling low-level `Agent.continue`; an uncommitted
    Submit simply appears again. Queue entries remain Pi-owned and live-only by explicit scope. The card
    derives both forms from the transcript (native live result versus pending marker + custom response).

    Rejected alternatives: immediate ack on every live call lets Pi drain input queued *before* the card
    and supersede it unseen; restoring a dangling invocation exactly requires a lifecycle-safe resume API Pi
    does not expose; a durable host queue/SQLite outbox is unnecessary when only the question must survive;
    a client-side "skip then steer" pair races the answer path and leaves a decline in the transcript
    where the restored path leaves an ack; keying the mailbox on the tool name (the seam would be generic in
    type only — a second interactive tool, or a third party's, could announce a call the web could never
    answer).
  - `sessionRepair` — `repairDanglingToolCalls(sessionManager, interactiveTools)`: the restart safety net (rationale under
    the manager bullet above). Pure over pi's `SessionManager` (compaction-aware via
    `buildSessionContext`; idempotent; appends only missing results from the active tail batch) —
    unit-tested against `SessionManager.inMemory`, including failed-attempt and historical-gap replay.
  - `artifactsGuard` — defaults the agent's output to the workspace for the Artifacts tool
    ([[submodule-server-artifacts]]): a `before_agent_start` system-prompt section (`thinkrail-artifacts`)
    telling the agent to put non-code output under `.thinkrail/context/` by default, while honoring an
    explicit user-selected persistent path or directory, including one outside the workspace. Such
    results are linked at their actual paths in the final message; files outside the artifacts folder
    cannot be published through `present_files` and need not be copied there just to appear in Outputs.
    The rule still forbids deleting or moving files out of the artifacts folder, and asks that it link
    each result in its final message and keep scratch work in a `_`-prefixed folder such as `_work/`
    (both feed the artifact roles: a linked
    path is a result, a `_` folder holds working files), plus a `tool_call` hook that blocks a `write` that would **create a new
    file** in a temporary folder (`/tmp`, `/var/tmp`, `os.tmpdir()`, `$TMPDIR`/`$TEMP`/`$TMP`, real paths
    included) outside the session's own folder, with a reason naming the `.thinkrail/context/` path to use.
    `edit`, and a `write` over a file that already exists there, go through: refusing them turned a user's
    "fix /tmp/repro.py" into a `sed` through bash, which is no longer a reviewable diff, while what the guard
    exists for — the agent parking a new output where it disappears — is always a new file. Elsewhere
    nothing is refused: an edit the user asked for (`~/.zshrc`) goes through and is not an artifact, and a
    workspace that itself lives under `/tmp` (the e2e fixtures) is inside its own folder. A shell
    command's writes cannot be gated; the rule asks for them. The guard checks exactly what pi `write` creates:
    `src/piPaths.ts` mirrors the private `utils/paths.js` and `tools/path-utils.js` without importing pi.
    It preserves a leading `@` and all spaces, handles Windows shell drives, `~` and `file://`, and
    resolves relative to `ctx.cwd`. A write never falls back to an existing alternate spelling. One of
    `buildResourceLoader`'s shared factories and of the delegated-child base set.
  - `imageGuard` — the oversized-image guard: an inline extension (`oversizedImageGuard`, one of
    `buildResourceLoader`'s shared factories and the whole delegated-child base set) hooked on pi's
    **`context` event** (fired before every LLM
    call, live sessions included). The existing byte, format and dimension rules are
    **Anthropic-family only**: the handler gates those on the context's active model
    (`isAnthropicFamilyModel` — native
    `anthropic`/`anthropic-messages`, or a Claude model id through Bedrock/Vertex/aggregators; unknown
    model ⇒ no-op). It sniffs each image block's pixel dimensions straight from the base64
    header bytes (PNG/JPEG/GIF/WebP — no codec, never strips what it can't sniff; **bounded work per
    pass**: only a 256KiB decoded prefix is ever materialized — a JPEG whose SOF lies beyond it sniffs as
    unknown, not stripped — and each block is sniffed exactly once per pass) and replaces any block
    violating a provider rule with a text note naming the violated rule plus a re-attach hint. Five
    rules, in order: the **provider-accepted media types** (`ACCEPTED_IMAGE_TYPES`, shared with the
    composer via `contracts` — pi forwards an image's media type verbatim, so a legacy `image/heic`
    block 400s the whole request; stripping it heals sessions poisoned before the composer refused such
    files); the **4.5MB encoded-base64 payload ceiling** (`IMAGE_MAX_BASE64_BYTES`, shared
    with the composer via `contracts` — pi's own headroom under Anthropic's 5MB API limit, compared
    against `data.length` since the wire carries base64, so it applies even to unsniffable formats); the **8000px per-side hard cap**; the **count-aware 2000px cap** once the
    whole context carries more than 20 images — stripping changes the very count that selects that cap,
    so 2000px violators are stripped **largest-first only until the survivors fit back under the
    threshold** (18 small + 3 at 2500px ⇒ one stripped, the other two stay legal under 8000px); and the
    **request-wide `CONTEXT_IMAGE_BASE64_BUDGET`** (24MB of base64, headroom under Anthropic's 32MB
    per-request cap — several per-image-legal blocks can still overflow the whole request; deliberately
    its own constant, larger than the composer's 12MB per-message `REQUEST_IMAGE_BASE64_BUDGET`, so a long
    chat keeps its screenshots), enforced by
    stripping survivors **largest-first until the aggregate fits**. This is what un-bricks a session poisoned by an oversized image
    (history is re-sent every turn, so one bad image 400s forever): sessions are append-only and the host
    has no image codec (the autoResize tradeoff above), so the guard transforms the **outgoing context
    only** — session file and transcript stay untouched, and a stuck chat recovers on its very next
    message. The count-aware cap also degrades a raw >2000px `read`-tool image to a note instead of a
    brick once a session crosses 21 images.
    Every model's declared positive integer `inputLimits.images.maxPerRequest` bounds the **number of
    image occurrences** that survive the per-image rules (format, payload, 8000px). Missing or invalid
    metadata falls back to a conservative 100-image budget (`ANTHROPIC_IMAGE_COUNT_FALLBACK`) only for
    Anthropic-family models; other models without a declared count pass through, and an explicit larger
    limit is honored, so a model declaring 600 images keeps that capacity. The count runs **before** the
    request-wide rules (the >20-image 2000px cap and the 24MB budget), which then measure only what is
    sent, so an untrimmed history never costs the newest images. Excess images are dropped oldest first
    in steps of a fifth of the limit: the trim point moves once per step rather than once per new image,
    so the rewritten prefix — and the provider's prompt cache — stays stable between steps, at the price
    of sending up to a fifth fewer images than allowed. Dropped images become short text notes; all
    existing text, message ordering and metadata remain intact. Count positions, not object identities:
    the same image object can occur in both old and recent messages. This runs on every request,
    including retries, without mutating the session or its append-only transcript. Known gap: a virtual
    (router) model is gated on its own metadata, not on the model it routes to.
    A custom endpoint can declare a lower count in its model's `models.json` `inputLimits` (or a
    `modelOverrides` entry); an endpoint whose actual cap is lower than its declared cap must correct
    that metadata. The fallback is a host protection budget, not a claim that every Anthropic endpoint
    has the same provider limit. Pure rules are unit-tested; an in-process pi session probe verifies
    repeated outgoing contexts are bounded while the stored transcript retains every image.
  - `skillCatalog` — the skill-listing budget (#1210): an inline extension in `buildResourceLoader`'s
    shared factories and the opt-in `childExtensionFactories` — never the tool-free base set, since it
    registers `skill_search` (pi-delegation decision #25), so a child gets it only with `extensions: true`
    and its `tools` allowlist still decides whether the search is callable. Pi lists every admitted
    skill's name, full description and location in the system prompt with no cap, and portable aliases
    import other agents' whole libraries, so one machine sent 1,395 skills (~165K tokens) on every
    request, which compaction can never shrink. Modeled on Claude Code's listing budget and Codex's
    2% budget, plus Anthropic's tool search: when pi's own section would exceed **2% of the context
    window, clamped to 4K–8K tokens and never above 10% of the window** (the contracts'
    `SKILL_LISTING_MIN_TOKENS` / `SKILL_LISTING_MAX_TOKENS`, which the Skills dialog quotes; 4K for a virtual or unknown
    window), the `before_agent_start` handler sets `sections.skills` (pi lets a custom section replace
    its own) to a listing within that budget: skills ranked project, then host-supplied (bundled and
    extension skills, `temporary` scope), then pi-native user skills, then other agents' aliases
    (`claude` / `codex` / `github-copilot` / `gemini` sources), pi order within a tier; descriptions
    shortened to 240 characters and rendered by pi's own `formatSkillsForPrompt`, so the entry format
    follows pi; then a line that says how many are listed and to call `skill_search`, and a per-source
    count of the unlisted rest, so the omission is never silent. A catalog that fits
    keeps pi's section untouched. `skill_search(query, limit?)` runs BM25 over name (weighted) and
    description across every model-invocable admitted skill and returns names, descriptions and
    `SKILL.md` locations, folding a trailing plural `s`; the model still loads a skill with `read`, so
    `skillCarryover` sees it. The listing instruction alone did not make a live model search (it solved
    the task without the skill), the recall gap tool-search docs and retrieval papers report, so the
    host also hints: for a user-started run with a budgeted section, the prompt is searched against the
    catalog and up to 3 **unlisted** skills matched distinctively — a matched term in at most 5% of the
    catalog that is in the skill's name, or two such terms — come back as `before_agent_start`'s
    `message`, a persisted `thinkrail/skill-hint` custom message (`display: false`, so the web
    ignores it) whose `details.skills` names them. It lands in the history tail after the
    user turn, so the cached prefix is untouched. A skill is not hinted again while an earlier hint
    naming it is still in pi's compaction-aware context (`buildContextEntries`), so the rule survives a
    reload or restart and lapses only once compaction summarizes that hint away. A `/skill:` prompt
    reaches the handler expanded into the skill's whole body, so only the request typed after it
    (`parseSkillBlock`'s `userMessage`) is matched, and the invoked skill is never hinted. A session
    that already sent pi's full section keeps it until its next compaction, because the budgeted one
    arrives as a mid-conversation patch where the provider allows one; the saving is immediate only
    for new sessions. The
    section is memoized on the budget and the skill set, so it changes only on reload or a model with a
    different window: per-turn relevance filtering was rejected because every change re-sends the
    whole section (a mid-conversation patch, or a full cache miss where the model has none). A session
    that cannot call both `read` and `skill_search` (absent from `selectedTools` or hidden) keeps pi's
    full section, so a narrow allowlist never loses unlisted skills it could not search for. Unlisted
    membership for the hint is keyed by `filePath`, since pi shallow-copies every skill per run. Admission (`skillsGate`) still decides what is
    loadable; the budget decides only what is listed, so Settings → Skills and `/skill:` are unchanged.
  - `skillCarryover` — the post-compaction skill restorer: an inline extension in both
    `buildResourceLoader`'s shared factories and `childBaseExtensionFactories`, so delegated children
    carry it too. Pi's compaction summarizes a loaded skill's body away while the system prompt keeps
    only its name and description, and `WORKFLOW_RULE` forbids re-routing work already routed. A
    `SKILL.md` loaded by `read` — the normal path — is worse off: pi hands every tool result to the
    summarizer cut to 2000 characters, so later rules never reach the summary. The agent then keeps
    "following" a skill it can no longer see. Modeled on Claude Code's post-compaction re-attachment
    of invoked skills: a **`context` handler** inserts ONE `thinkrail/skill-carryover` custom message
    (`display: false`) right after the `compactionSummary` in every request while the branch has a
    compaction. It restores each skill pi loaded (`before_agent_start`'s `systemPromptOptions.skills`)
    that has a load — a `parseSkillBlock` user block or a successful `read` resolving to that skill's
    `filePath` (after pi path resolution and symlinks) — before the latest cut, unless the
    loads at or after it already show the whole file; reads of other `SKILL.md` files do not count.
    Like `edit`, `read` tries the literal spelling first, then pi's macOS screenshot, NFD and curly
    apostrophe variants, then the same sequence with Unicode spaces replaced by plain spaces. Only
    the argument (a file URL's decoded path), not cwd or an expanded home, varies. Only ENOENT permits
    fallback; even a dangling link wins. Reconstruction probes the current filesystem, falling back to
    the original spelling if all are absent; malformed file URLs give no evidence.
    Any load before the cut, an excerpt included, is invocation evidence. In the kept tail each load
    counts by the lines it showed, computed like pi's `read` (1-indexed `offset`, `limit`, and
    `details.truncation.outputLines` when truncated; a `/skill:` block shows all): only when their union
    covers every line of the current file does the body survive, so an excerpt never hides a compacted
    load, and pages that together show the file are not paid for twice. Skills are ordered by their
    latest load. Bodies are
    re-read from the admitted skill file (frontmatter stripped, wrapped like pi's `/skill:` block) and
    budgeted at 5K tokens of body per skill and min(25K, 10% of the context window) for the whole
    rendered message (preamble, wrappers, truncation notices), newest first, truncated from the end
    with a pointer to the file. The window must be the dispatched model's: `ctx.model` is the
    selection, and a virtual selection's limits (0 by default) say nothing about the physical model
    it routes to — pi's routed-capacity check runs before this handler — so a virtual selection, or
    any model without a known window, gets no carry-over. The text is memoized per compaction entry, so
    the injected prefix stays cache-stable. A per-request injection is the only placement that reaches
    the first request after **mid-run threshold** and **overflow-retry** compaction: a
    `session_compact`-time `sendMessage` is deferred to `turn_end` while a run is active, so those
    requests went out without it. Nothing is written to the session, so the carry-over never reaches
    the next summarizer as user text and pi's "Already compacted" guard still holds. Rejected for now:
    a custom `session_before_compact` summary that records the active workflow step (it would replace
    pi's summarizer call and own its credentials). `skillCarryover.test.ts` drives a faux pi session
    through manual, mid-run threshold and overflow-retry compaction. The live `skill-after-compaction` spec pins that phases after a
    compaction keep every rule with no re-read of `SKILL.md`: without the carry-over the agent recovered
    by re-reading after each compaction (pi's summary told it to), so compliance alone did not tell the
    two apart.
  - `delegation` — ThinkRail's embedding of the portable **`pi-delegation`** core +
    **`pi-subagents`** layer ([[module-pi-delegation]], [[module-pi-subagents]]): binds what only
    the host knows — the delegation root under the data dir (`<dataDir>/delegation`),
    `scope = workspaceId`, and the manager's `liveParentContext` projection (`ParentContext`, core
    decision #23), including the exact `ModelRuntime` retained by that parent session. Existing
    parents and their children therefore stay on their runtime generation across a Central change,
    while parents created afterward project the new generation. The host-wide `getPiRuntime` resolver
    is passed as the core's dynamic fallback rather than captured at service creation. One
    `DelegationService` per workspace is cached (`delegationServiceFor`, synchronous — nothing awaits
    at bind time). A parented run's spend is appended to the live **root chat** of its tree
    (`event.rootSessionId`) as pi `usage` entries (`kind: "subagent"`, `note` = that node's session id —
    a grandchild's own delta under its own id; only the cost total is known), each publishing
    `entry_appended { entryType: "usage" }`: every `run-progress` (after each child response or tool
    start) appends the increment of the run's usage delta over a per-run watermark, and `run-terminal`
    appends the remainder, so the toolbar follows a running subagent and pi's own session totals include
    delegated spend for every outcome and consumer (Agent, `request_review`), independent of completion
    delivery. The watermark (`subagentUsage`'s run recorder) is in-memory, lives from a run's first record
    until its `run-terminal`, and advances whenever pi took the increment into its session (even if
    persisting it failed), so a write is never counted twice; an increment pi did not take is carried by
    the next one, but one dropped
    at `run-terminal` is not carried into the child's next run — reconciliation recovers it. Increments
    record any positive token count or a cost above 1e-9. Progress events skip the listener's
    resource/state publishes (resource summaries carry status, not usage). Progress only freshens the
    readout; crash recovery still comes from child transcripts and reconciliation. This is
    delegated spend's only accounting channel: delegation tools must never return `AgentToolResult.usage`,
    which pi would sum a second time. The write is best-effort, like pi's cache warmer: a failed append is
    logged and never fails the child run. `recordSessionUsage` reports whether pi took the usage into its
    session: since pi 1.5 a failed append leaves pi's memory and leaf as they were (later entries never
    chain to an unpersisted id), so the host reports `false`, the recorder keeps its watermark and the
    increment rides the next write or reconciliation. The host still truncates an existing transcript back
    to its pre-append size (pi appends with one `appendFileSync`, so a failed write can leave a torn partial
    line that would swallow the next entry); pi's initial file creation is outside this repair. Closing
    a chat keeps its entry writable until its teardown cascade settles, so runs that cascade stops are
    still recorded; attach is refused during teardown, so the transcript keeps one writer. A deletion
    tombstone suppresses the write, because pi's append would recreate the trashed file. Graceful host
    shutdown records within its budget; emergency disposal (`disposeAllSessions`) revokes the teardown
    writers together with the tombstones, so a late record can never recreate a trashed transcript, and
    records it drops are recovered when the chat is next attached. Nothing is ever appended to a child's
    own transcript, so a node's file holds only its own spend and the root's records never count it twice.
    **`subagentUsage`** makes the transcript, not the event, authoritative: every attach, and
    a deletion rolled back after its tombstone suppressed a terminal write, asynchronously walks the chat's
    delegation tree breadth-first — `<scope>/<chat>/`, then each node's own `<scope>/<node>/`, down to
    `SUBAGENT_DEPTH.max` levels — totals each fresh node file without a queued or running run and appends
    the shortfall against the root's `subagent` entries for that node. This recovers runs a
    crash or kill never finished, back-fills chats from before parent recording, and picks up child spend
    outside runs. Parsed child totals are cached per process by file path, mtime and size, so an unchanged
    child file version is read once (overlapping scans may repeat it); every reconciliation compares those
    totals with the parent's current records, with no record-timestamp shortcut, so a record lost after a
    reopen is recovered even when a later record of the same child survived. The shortfall is recomputed
    from the live entries immediately before appending, so overlapping reconciliations cannot
    double-count; it is appended only when no token count is negative and tokens or cost (above 1e-9, to
    ignore floating-point noise) are missing, never as a negative correction. Forked children
    (header `parentSession`) are skipped because their copied history carries the parent's own spend, but
    the walk still descends into their children, whose spend is their own. Live recording stays exact for a
    fork (it counts run deltas only).
    A host-injected `setSubagentConcurrencyResolver` supplies each service's per-chat
    limit at creation (`null`, the default, leaves new services on the core limit), and
    `refreshSubagentConcurrency(workspaceId?)` re-resolves and live-resizes the
    cached services (core `setMaxConcurrentPerParent`) after a global or workspace limit change; `subagentsFor(workspaceId, isEnabled, canDeliverCompletion, isAgentEnabled)` creates one retained portable
    `Subagents` owner per parent; its extension is injected on every resource load. The owner reads the
    workspace's subagent ceiling live at every spawn through a host-injected
    `setSubagentCeilingResolver` (the host resolves `AppConfig` plus `Workspace.subagentCeilingOverride`;
    `null`, the default, uses `DEFAULT_CONFIG`'s ceiling), so a settings change reaches the next spawn
    and the next turn's allowance line without a refresh. Each workspace service adds pi-subagents'
    read-only bash guard to the child base set (looking children up in that same service) and the owner
    passes `readOnlyBashGuard: true` plus `skill_search` as an extra read-only tool, so read-only
    subagents keep a checked `bash` and the skill search their curated set carries. The resolved ceiling
    carries the per-request `tree` budget (`treeTurns`, `treeTurnsMax` — never below a workspace's raised
    budget — and `treeCostUsd`) for pi-subagents' ledger. **Presets** (round 8): the owner's `checks()`
    reads the workspace's project check commands through the host-injected `setSubagentChecksResolver`
    (frozen into a `verify` child's profile by pi-subagents); `modelTier()` is `subagentModels`'
    `resolveSubagentModel` over the root chat's available models and the Settings models read through
    `setSubagentModelSettingsResolver` — the advisor follows `subagentAdvisorModel` (a chosen model, or the
    strongest of another / the same provider — the same provider confines the chosen strongest model, the
    flagship and the price fallback to the spawner's provider and keeps the spawner's model when none is
    there, so a fork's history never reaches another provider), a tier takes its chosen model, then the
    per-provider flagship (`PI_DEFAULT_MODEL_PER_PROVIDER`) or the newest `CHEAP_MODELS` match, the
    spawner's provider first, then pi-subagents' price heuristic; `other` skips the spawner's vendor (`modelVendor`, so Bedrock's
    Claude is Anthropic) and falls back to it with the note. The child base set adds pi-subagents'
    `write_plan` with the plan folder `<worktree>/.thinkrail/context/plans` (`PLAN_DIR`) of the **root chat's**
    cwd (`liveParentContext(root)`, so an isolated child's plan lands in the workspace, not its own
    worktree, where it would vanish with it) — each write
    tells the host-injected `setPlanWriteObserver` the root chat's id synchronously, and the host credits the
    file to that chat in Artifacts — and `clone_repo`; both are withheld from every child whose definition
    does not list them. **Nesting** binds the core's `attachChild`: each
    parent-owned child gets pi-subagents' child owner (live only while its run is, with the root chat's
    `availableModels`, enablement and delivery gate) and, when its frozen profile has edit access and
    background commands, its own [[module-pi-background-commands]] service — `getContext` from the
    attachment's `view()`, the `headless` extension, completion gated on its run being live and the root chat
    usable; an `isolated` profile writes too, so it gets one as well (`writes(access)`), running in its
    worktree with ports not remapped. **Isolation** (step 8): the host injects **`setSubagentIsolation`**
    (`SubagentIsolation`: `prepare`, `agentMayApply`, `applyForAgent`, `summaries`, and for design B4
    `batchRefusal` and `openBatch`); while set, every owner gets
    pi-subagents' `isolation` provider for its workspace (the root chat resolved from the spawner's record) and
    the base set adds `createIsolationGuard`, so an isolated child's edit and write stay in its cwd. The
    Resources snapshot and history pages overlay each subagent summary with `isolated` from `summaries`
    (read live, so an apply after the run shows at once). `applySubagentTools` also activates pi-subagents'
    `apply_subagent_changes` while subagents are on and `isolatedAgentApply(workspaceId)` answers true, and
    `delegate_parallel` while subagents are on, the owner registered it and `parallelAvailable` answers true
    for the workspace's ceiling, so `refreshSubagentTools` switches both with the settings at once. That service's running commands are stopped at the child's `run-terminal` (stopped, not
    interrupted: a command lives as long as the run that started it) and the service is disposed on the
    attachment's `close`; it is archived under the root chat with `ownerSessionId` and feeds the port tracker
    under the child's id while publishing the root chat. Every lifecycle event is keyed by its
    `rootSessionId` for usage, archive and publish. One host-wide `createRunLimiter` binds every workspace
    service; `setSubagentHostMaxConcurrent(n | null)` (the host passes `subagentHostMaxConcurrent` at
    start and on change; `null` = the default) resizes it live. A host-injected
    `setSubagentsEnabledResolver` maps that
    workspace id to its current effective policy without creating an `agent` → settings/workspaces edge.
    `setSubagentEnabledResolver` injects the host's live per-name availability into every retained owner
    (`isAgentEnabled`), without importing settings. `listSubagentCatalog(cwd?, includeProject?)` projects
    portable discovery onto `SubagentCatalogEntry`, with each definition's capability defaults from
    `definitionProfile` (relation — `auto` kept as such —, access, spawn depth, background commands), its
    preset policy (model tier and vendor, per-request cap, allowed relations) and `modelInvocable: false` for a
    user-only agent; without a cwd it never loads project definitions
    ([[submodule-server-host]] supplies the trusted worktree). `subagentCatalogEntry(definition)` is that
    projection for one definition (the agent editor's listing reuses it), and
    `previewSubagentDefinition(definition, { workspaceId?, parent? })` is the editor's Effective capabilities:
    pi-subagents' `previewSubagent` under the same ceiling (`subagentCeilingFor`; the resolver receives
    `undefined` for the global settings), the runtime's settled models, the tier settings' resolver,
    `skill_search` as an extra read-only tool and the guarded bash — exactly what a spawn from a chat uses.
    The predicate reaches the extension's launch-time guard. For live
    policy changes, `refreshSubagentTools(workspaceId?)` hides or shows the sub-agent tools (§ Sub-agent
    tool owner): idle sessions update synchronously, streaming
    sessions retain only a pending reevaluation applied at `agent_settled`, and repeated changes resolve
    the latest policy then. Session registration re-resolves once after async extension binding and before
    creation is published, so a policy mutation cannot fall into the bind-before-registry gap. Policy changes never replace the retained
    owner, so already-running detached children finish and retain completion delivery; a disabled launch is still rejected immediately by the live
    predicate even before a streaming parent's tool set can be refreshed.
    **Sub-agent tool owner (user, 2026-12).** ThinkRail's sub-agent tools are the default, but the first
    user package or extension (pi package, loose file, trusted project extension, installed ThinkRail
    extension) that registers `Agent`, `get_subagent_result`, `steer_subagent`, `answer_subagent`,
    `apply_subagent_changes` or `delegate_parallel` owns the whole group, so
    the model never gets a mix of two owners. This is the one exception to "host-owned tools always win".
    `subagentOwner.ts` guards every loaded extension's `tools` map from just before `session_start`, at
    creation and at each reload: a foreign claim drops ours, and any later registration of a group name by
    another source, ours included, is ignored. All files of one package count as one source,
    and so do the entries of a loose folder whose `package.json` lists them in `pi.extensions`; load order,
    then registration order, decides who is first. A claim during a run takes effect in that run. Ownership
    lasts until the next resource load, so a removed or disabled source gives ours back at the next reload
    or new chat. A source that is switched off cannot claim; one that registers only once then waits for
    the next reload.
    **pi's active set is what the extensions chose; the host only withholds.** Every group tool, ours too,
    is stored with a `prepareLoadout` that hides its declaration while the switch (as last applied) or its
    extension is off, so the model does not see it but its active state survives, and neither the
    policy switch nor a claim writes a selection back. A foreign tool's `execute` also refuses, on the live policy, since pi
    lets other tools call `deferred` and `codemode` ones. `withHostActivation` keeps the portable
    extension's own deactivate-by-name away from a foreign owner's tools. The one state the host resets is
    inherited activation: a name that a source registers for the first time in the chat starts from that
    source's default, not from the previous owner's state. The context breakdown skips withheld tools.
    Our extension stays loaded, so
    running ThinkRail children still deliver, and `request_review` never used the tools. While the switch
    is on, a `notifyExtUi` line names the owner once per live chat and owner (reopening a chat after a
    host restart says it again); `SessionState.subagentOwner` carries the name to Settings
    and is published on a claim in an idle chat too.
    The plan-review `request_review` tool follows the same live-toggle shape: it is always registered, but
    `setAgentReviewEnabledResolver` (host-injected, per workspace — no `agent` → settings edge; the host
    answers the global setting, and `false` for a chat without a project) decides whether it stays in a
    session's active set, and `refreshAgentReviewTool(workspaceId?)` applies a change idle-sync /
    streaming-deferred to `agent_settled`, exactly like the subagent tools. Because `setActiveToolsByName`
    rebuilds the system prompt from active tools' guidelines, dropping the tool drops its guidance too.
    `setSpecsEnabledResolver` (host-injected, per workspace; `false` for a chat without a project) is the
    same kind of gate for pi-spec-graph: such a workspace's sessions drop every `spec_*` tool from their
    active set at registration and after a reload, a per-session inline extension deletes the spec rule's
    prompt section after pi-spec-graph wrote it (inline extensions load after path and bundled ones), and
    `childExtensionFactories(workspaceId)` leaves pi-spec-graph out of their delegated children. Only
    the tool is gated — the `startPlanReview` button path is a separate host seam. See `submodule-server-host-plan-review`.
    **The registry is a runtime list** (`serverExtensions()` of [[submodule-server-extensions]]: the
    built-ins, then installed ThinkRail extensions as they load). pi copies a loader's inline factories at
    construction, so `buildResourceLoader` returns **one stable `ResourceLoader`** that delegates to an
    inner pi loader and, at a reload that finds a different registry array than it was built with,
    builds a fresh inner loader with the current factories (same inputs, same `cwd`) before reloading
    it; the policy key is recorded on the stable outer loader. The host's `onChange` for installed
    extensions calls `refreshInstalledExtensions()` (`bumpPackagesRevision` + `refreshExtensionTools`),
    so every chat's loader is stale and rebuilds when its turn ends, exactly as a pi package change.
    `enabledExtensionMissing`, owner lookup and skill roots read the same getter; skill roots are memoised
    per registry entry. **Composition order — host-owned tools always win** (except the sub-agent tools, § Sub-agent tool owner). A parent's inline factories
    are the bundled factories (bundled mode), the built-in registry extensions, the host's own factories
    (`HOST_INLINE_FACTORIES`, headless-search policy through `skillCarryover`; `host` also hands the list to
    `startInstalledExtensions`, so an installed extension's same-named tools are listed as shadowed), the caller's `extraFactories` (subagents, background
    commands, the MCP host and its `mcp` / `tool-search` slots, usage policy, spec rule), and **then** the
    installed extensions; pi gives a duplicate tool to its first registration, so an installed extension
    never takes a host tool, and `preferRegistryTools` promotes built-ins only. A user's pi package and the
    `builtin:` slots load before every inline factory, so they too beat an installed extension on a shared
    name. Because pi drops a replaceable slot that another extension shares a name with, the installed
    factories see a view of `pi` that silently refuses any tool, command or flag the host's slots
    registered earlier in the same load (recorded per reload), so an installed `tool_search` or `/mcp`
    never replaces the host's (registered in [[pi-compatibility]] § Registry tool precedence). The child
    set keeps the same rule: `childExtensionFactories` ends with the built-in registry child factories, and
    the installed ones go to `pi-delegation` apart, as `childInstalledExtensionFactories()`, which it loads
    after a DAG resource's worker factories (and before its tool-less `dropCancelledPrompt`, which stays last),
    so an installed child factory never shadows a host or DAG worker tool. A child loads no `builtin:` slot, so pi's first-registration
    rule is the whole guard there. `piPackagesInstall` applies the kind rule ([[submodule-server-agent-packages]]
    § Kind detection) and returns `{ installed: "package" | "extension", … }`. The pi runtime build forces
    jiti's transform through the shared `withForcedJitiTransform`, serialized with installed-extension
    loads because the env is process-wide.
    **Registry extensions** follow the same shape, keyed by extension name instead of workspace. A
    host-injected `setDisabledExtensionsResolver(() => ReadonlySet<string>)` (global — no `agent` →
    settings edge; a throwing resolver means nothing disabled) is read by `buildResourceLoader` at **every
    loader reload** (snapshotted beside project trust), so the gated registry factories skip a disabled
    extension and `extensionsOverride` omits its `<inline:…>` entry — new parents never load it — and by
    `childExtensionFactories(workspaceId)` / `childInstalledExtensionFactories()` when a hidden child's
    loader runs. `refreshExtensionTools()`
    updates live sessions: tools whose `sourceInfo.path` belongs to a disabled registry extension leave
    the active set (remembered per entry so re-enabling restores exactly the withheld tools, never ones
    that were inactive by default) idle-sync / streaming-deferred to `agent_settled`, latest policy wins, and
    `setActiveToolsByName` drops their guidance with them. Hooks of a disabled extension keep running in an
    open session until its next resource reload — pi cannot unload an extension, and reloading on every
    disable would bust the prompt cache. Two cases do reload, gated through `requestSessionReload`: an
    enabled extension the session never loaded (created while it was off) and that did not fail to load,
    and a disabled extension whose **skills the session has loaded** (`loadsDisabledExtensionSkills`) —
    skills live in the system prompt, which only a reload rebuilds, and a skill left behind would steer
    the agent at withheld tools. Skill-less extensions keep the no-reload disable. An extension counts as loadable when it has static or per-session parent
    factories. Registration applies the same reconciliation, and a completed reload reapplies
    it without requesting another reload — unless the extension policy **moved while it ran**: a running
    reload snapshotted the policy before the toggle, so its result can be stale (re-enable during a
    disable reload would otherwise leave the extension unloaded with Settings showing it on).
    `refreshExtensionTools` bumps a policy generation only when the disabled set actually changes; each
    reload records the generation it started under, and its completion reconciles with a reload allowed
    only if the generation moved, judging the **new** loader. An unchanged resend or a skill-less toggle
    during a reload therefore costs nothing extra. Settings are the
    source of truth across restarts and reloads: Pi ≥ 1.3 restores a resumed chat's recorded tool
    loadout, keeping recorded removals inactive, and an extension may replay that record in its own
    `session_start`, reloads included (`pi-web-access` does, [[module-ext-web-access]]), so attach and
    every successful gated resource reload first re-activate every tool of an enabled registry extension
    that Pi's activated-on-registration rule would activate (declarable exposure, not `defaultActive:
    false`), then withhold disabled ones. Built-in, MCP, subagent and review tools keep Pi's restored
    selection. A registry tool switched off by anything other than Settings — the extension's own
    activation policy included — therefore returns after a restart or a reload.
    **Installed pi packages** have a switch of the same global shape, `setDisabledPackagesResolver`
    (the `disabledPackages` setting; keys are [[submodule-server-agent-packages]] identities, since pi has
    no "whole package off" concept and the user chose a ThinkRail setting over writing pi filter entries;
    the host installs it before the first runtime generation, whose user-extension pass reads it).
    It is applied where pi reads declarations, not where it emits resources: every `SettingsManager`
    the host opens comes from [[submodule-server-agent-packages]]' **`createPiSettings(cwd, agentDir,
    { projectTrusted, packages })`**, whose `packages` view is `all` (the host's own reads and writes:
    the catalog, the mutations), `enabled` (anything that loads resources for a chat —
    `buildSessionSettings`, so parents and delegated children share it, `listSkillCommands`,
    `listSkillCatalog`, and the `skip`-resolve of `piRuntime`'s user-extension pass; the switched-off
    declarations are hidden from `getGlobalSettings` / `getProjectSettings`, re-evaluated on every read) or
    `none` (a loader that resolves nothing from packages — the boot runtime, the user-extension pass's
    explicit-path loader and extension-cache advance in `piRuntime`, the MCP sign-in probe,
    `listProjectAliasSkillNames`, `isBuiltinExtensionEnabled`, the trust default read — since pi's
    `reload()` resolves and installs declared packages whatever else is switched off). A view refuses
    `setPackages` / `setProjectPackages`, so pi's `addSourceToSettings` can never persist a filtered
    list, and a settings-view unit test fails on any other `SettingsManager.create` in the server
    sources. pi therefore never installs, loads or lists a disabled package's extensions, skills or
    prompts — including a declared-but-missing one that its install-while-loading would otherwise fetch
    and whose lifecycle scripts would run — while the files on disk and the user's own per-resource
    filters stay untouched.
    *Rejected:* filtering resolved paths and `skillsOverride` / `promptsOverride` after pi resolved (the
    first implementation): pi had already installed the package by then, pi assigns `sourceInfo.source`
    only after the overrides run, and delegated children bypass those overrides. The **package policy**
    (`packagePolicyKey`: the disabled set, a `packagesRevision` that `refreshPiPackages` bumps on every
    install, remove, update or outside settings change, and a switch generation the host bumps on every
    `disabledPackages` write — so a loader that resolved while a package was flipped off and back on
    never compares equal to the restored set) joins the extension policy generation
    above, and each session loader records the key it last resolved under — together with the
    **extension setting values** (`AppConfig.extensionSettings`, reaching `agent` through a host-injected
    resolver like the disabled set; a `settings.update` of them calls `refreshExtensionTools`). A reload
    snapshots the setting values once, and its extension factories read that snapshot, never the live
    values, so the recorded key always describes the tools actually loaded, even across a change and revert
    during the reload.
    `isLoaderPolicyStale` is one more predicate of the reconciliation `applyExtensionTools` runs at
    registration, after every reload and on `refreshExtensionTools`, so a session prepared under an older
    policy or older setting values reloads when it registers (or once its turn ends) and a change
    mid-reload re-reloads — the fan-out alone would miss both. The loader's `extensionsOverride` composes
    `preferRegistryTools(omitSupersededPackages(omitDisabledRegistryExtensions(result, …, registry), …,
    registry), registry)`: an enabled registry extension may supersede a vanilla package (installed: API 1.1 and direct dependencies only). The host’s own dev extension paths are excluded from this match, as their bundled inline equivalents are.
    A superseded package is left out **before pi runs it**: dropping it in the override alone would keep the
    event handlers its factory subscribed. A chat that resolves such a package (`resolvesSupersedable`) loads
    from explicit paths, as with excluded extension paths, without that package's extensions; its skills and
    prompts stay. Every other chat loads the ordinary way. If the load itself installs the package, it loads
    once more without it.
    It also compares the **superseded
    packages** a loader's last load left out (`omitSupersededPackages`, recorded on the stable outer loader
    with what that load found of the packages any registry extension supersedes, `supersedablePackagesIn`) with what the current
    switches would leave out of the same packages: switching a superseding extension reloads exactly the
    chats that load such a package (a user's vanilla `@thinkrail/pi-session-insights`, whose `/insights`
    then appears or goes), under the same end-of-turn rule, and no other chat. Keying the disabled set
    itself into the policy was rejected: every toggle of any extension would reload every open chat.
    `piPackagesCatalog` marks an installed package's row `supersededBy` (`supersedingExtension`) the same
    way, after the shared catalog cache, so the row follows the switch without invalidating it. A pending question keeps the arguments it
    was asked with.
    The **`set_title`** tool (`titleTool.ts`) is how chats and workspaces get named: the main agent calls it
    with `chat_title?` / `workspace_name?` / `branch?` (English kebab slug). It is always registered and
    active, and listed via `promptSnippet`; toggling it off after naming would rebuild the system prompt
    mid-session and bust the prompt cache. Its `promptGuidelines` carry the naming rules: once per
    conversation, as the **first action** of the first turn with a concrete task, even for a one-line answer
    (or right after reading a linked PR/issue/ticket). Names are in the user's language, and a PR/issue/ticket
    uses `<Verb> #<n> <title verbatim>`. Guidelines alone proved too weak (live e2e, Claude Opus: named 1 of
    3 real-task turns; 0 of 3 when the prompt asked for a one-sentence answer). So while the chat (pi session
    name) or its workspace is still unnamed, a `before_agent_start` hook adds a state-specific
    **`pending-naming`** system-prompt section ("this chat has no title yet … call set_title with chat_title
    before your other tool calls … otherwise ignore this note"); with it the same real-task turn named 3 of 3.
    A later model (Claude Opus 4.8, low effort) still skipped naming on a small edit in 3 of 7 runs. It read the
    workflow text's "edits that change no behavior … proceed directly" as leave to skip the step ("This is a
    simple task — no behavior change"). So the section now says that any request asking for work counts,
    however small (a one-line edit, a quick question about the code, a command to run), that naming does
    not depend on whether a workflow applies, and that only a greeting or a message with no task is exempt.
    With that wording the same live scenario named 8 of 8 runs, with no narration preamble, and the published
    workspace scenario named 2 of 2.
    The section and the guidelines name the fields still missing (`workspace_name` and `branch` while the
    workspace is unnamed) because "once" alone let a call name only the chat. Its wording is
    deliberately low-pressure: an earlier "first action … even when the answer is one sentence" made the model
    add narration preambles on unrelated tool-only turns. The section disappears once both are named, which
    costs one prompt-cache miss per chat, early in it. The write policy and the workspace half of that state are
    not here: the host injects both through `setTitleToolHost({ apply, workspaceNeedsName })`, because naming
    composes `agent` + `workspaces`.
    The **workspace tools** (`workspaceTools.ts`) let a chat operate other workspaces. There are exactly two,
    always registered and active (no setting, like `set_title`), and top-level only:
    - **`start_workspace { prompt, project?, base_branch?, model?, effort?, attachments? }`** starts an
      ordinary new workspace with a first chat. It returns the new ids once the child's first prompt is
      accepted (pi's preflight in the host's creation hand-off), and never waits for the child's turn to
      finish. It hands pi's abort signal to the host's `start`, because pi awaits a running tool and reports
      Stop only through that signal: without it, Stop would wait out the base fetch and the checkout and
      still spawn the workspace.
    - **`workspace_status { project?, workspaces? }`** reports chat states, PR state, diff stats and
      (for named workspaces) each chat's final message. The report is bounded like pi's own tools
      (`truncateHead` at pi's default line and byte limits) with a footer saying the later workspaces and
      older chats were cut: a default workspace with dozens of chats would otherwise return their final
      messages in one unbounded result. A named lookup lists its misses first, so a cut never hides them.
    `project` defaults to the chat's own project. In a chat without a project it is required, and the
    host enforces that.
    Both delegate to a host seam, `setWorkspaceToolsHost({ start, status })`, because they compose
    `agent` + `projects` + `workspaces` + `git`. Their `promptGuidelines` make the agent **always** act on
    side/separate/parallel-workspace cues, but only *suggest* splitting work the user did not ask to
    parallelize. Nothing else is built in by design: no waiting primitive (the agent decides how and whether
    to wait), no steering, stopping, archiving or merging of another workspace, and no cap or confirmation.
    The **project tool** (`projectTools.ts`), **`open_project { repository }`**, is the step before
    `start_workspace` when the repository is not an open project: always registered, top-level only, and
    idempotent — a known project comes back as is, a host folder opens, a URL clones. It returns the
    project (`OpenedProject`: id, name, slug, path, `outcome: open | opened | cloned`) and tells the agent
    to pass the slug to `start_workspace`. It is a separate tool rather than a clone mode of
    `start_workspace` so each call has one result and one failure (a combined call made retry ambiguous:
    clone again, or only start?). The host seam `setProjectToolsHost({ plan, clone })` composes
    `projects` + `git` + `settings` ([[submodule-server-host]]); the prompt stays here: between `plan` and
    `clone` the tool asks **`selectForToolCall`** on its own call — anchored explicitly, with the repository
    and destination as `toolInput`, because pi's `ctx.ui.confirm` anchors only while exactly one call runs
    — with **Clone · Deny**. Deny, a dismissed prompt (a sent message cancels it) and Stop fail the call
    with "nothing was cloned", so the agent does not go on to `start_workspace`. The two `partialResult`
    stages (`approval`, `cloning`) carry `{ url, destination, notice }` for the card, and `notice` also
    adds the default-folder sentence to the question.
    `readFinalAssistantTexts(workspaceId, cwd, sessionIds)` serves the status final messages. For a live
    entry it reads the entry's messages. Otherwise it lists the workspace's transcripts **once** and opens
    each match read-only, never through `attachDiskSession`, so a status check neither loads nor announces
    other workspaces' chats, and never re-parses the directory per chat.
    Cascades: `removeSession`/`disposeAllSessions` fire
    `disposeSessionChildren` — `removeSession` returns that cascade, the **delete transaction
    awaits it before `publishDeleted`/resolving** (safe: the cascade carries its own swallow, so a
    failing child abort can never fail a delete whose transcript is already trashed), and workspace
    archival **awaits it per session** — plus every **pending cascade registered for the
    workspace** (`disposeSession` removes the entry from `sessions` at cascade *start*, so a
    concurrent archive would otherwise see no parent to await while a delete's or remove's child
    cascade is still running; every `disposeSession` cascade registers in a per-workspace registry
    the archive drains — PR #303 review finding + the concurrent half found in the same sweep,
    both test-pinned via a test-gated child turn, deterministic in both directions: red because a
    pre-fix archive `rm -rf`s in its synchronous prefix while the gate is provably closed, green
    because the archive's completion is await-chained behind the cascade. Deliberately **cascades,
    not delete transactions**: archival must stay unblocked by a delete wedged mid-trash — the
    recycle-bin step has unbounded latency and never touches the store; that independence is its
    own pinned behavior) — before `removeWorkspaceDelegation` (drops the service + deletes
    `delegation/<workspaceId>`), so the store is never deleted under a live child — hidden
    children never outlive their workspace.
    `readChildTranscript` serves `subagent.getTranscript` from the store by
    `(workspaceId, parentSessionId, childSessionId)`, where `parentSessionId` is the chat and the child any
    node of its tree: a live node is found through the registry (its root must be the chat), otherwise the
    on-disk lineage is walked down from the chat, bounded by depth — the ids are wire strings that become path
    segments, so it rejects path-like values (separators, `..`; the handler additionally validates
    the workspace like every sibling read) — and returns the run's current registry `status`
    alongside the messages, built from the raw entries via pi's canonical projection
    (`buildSessionContext` — the same entry→message path a live `session.messages` takes) and
    filtered through contracts' shared `isTranscriptMessageRole` exactly like `getSessionMessages`
    (a private message-entry loop here once drifted: compaction is an entry *type*, not a message
    role, so a compacted child's transcript lost its `compactionSummary` marker — PR #303 review
    finding, test-pinned; absent after restart/dispose; wire meaning: [[module-contracts]]).
    Pi writes the first transcript file lazily. A registered child belonging to the requested parent
    therefore returns an empty message list with its authoritative status until that file exists;
    queued/running remains pollable, including before the first provider reply. This is not a
    reconstruction from task text. A missing file without that owned handle throws
    `CodedError("SUBAGENT_TRANSCRIPT_NOT_FOUND")` — the **permanent**
    miss the web dialog stops polling on, named on the wire instead of pattern-matched from the
    message ([[module-contracts]] owns the code set; this uses the agent module's narrow
    `@thinkrail/shared/codedError` edge, shared with Chat Resources and mirroring `git`'s use).
    Children opting into extensions
    (`extensions: true` in their definition) get the **curated child set**
    (`childExtensionFactories` in `extensions`, pi `InlineExtension`s): the headless-search policy +
    `pi-spec-graph` + every built-in registry extension's `childExtensions` (named inline, from
    [[submodule-server-extensions]]; today `web-access`'s `pi-web-access`; installed extensions' child halves
    come from `childInstalledExtensionFactories()`, loaded after a resource's factories) — deliberately not the parent's
    full set
    (rationale + the listed-children carve-out: core decision #25). **Every** child, opted in or not,
    also loads the core's base set (`childBaseExtensionFactories`, same decision): `oversizedImageGuard`,
    since a child's `read` returns raw images under the shared settings (see the `buildSessionSettings`
    bullet), `artifactsGuard`, since a child writes files like its parent, and `skillCarryover`, since
    children auto-compact under those settings too.
    Every child, `request_review`'s included, also loads the **user's extensions**, and the project's
    while the child's trust (the same `isProjectTrusted`) is true (core decision #32 owns what they may
    do there). `liveParentContext.extensionPaths` is `childExtensionPaths`: the files the parent's own
    loader holds, minus the host's dev extension files. So a child has a chat's exclusions (the
    generation's Central exclusion, switched-off and superseded packages) without a second resolve.
    Project-scoped files are left out when trust is false even if the parent still holds them: a revoke
    deferred on a busy parent leaves them in its loader, and an explicit path would load them anyway.
    `onExtensionError` logs a failure in a child and shows it in the chat at the top of the tree, except
    `register_mcp_server`: a child connects no MCP servers by design.
  - `childQuestions` — bound as `childUi` (core decision #36). `ctx.ui.confirm` / `select` / `input` from a
    child's hook open the normal extension dialog of the chat at the top of its tree, at any depth, titled
    `Subagent "<role>": …`.
    The result is `false` / `undefined` when the child stops or is still being created (its `session_start`
    hooks), the parent is gone, or no connected client can show the chat; `ctx.hasUI` is then false too. An open question survives a short
    disconnect: the host calls `trackChildQuestionReach` when a client connects or closes, and a question no
    client could show for 60 s on end is answered, whichever client left last. What cancels
    the parent's own dialogs (a new message there, an interrupt) cancels these too. Notifications,
    statuses and widgets of a child stay silent, and `editor` answers `undefined`, since pi gives it no
    signal to close it with.
  - `packages/` ([[submodule-server-agent-packages]]) — pi packages as a thing the host can list and
    change: the read-only catalog (packages, loose extension files, the two host built-ins; chips and
    load errors are what a chat's loader last recorded — `buildResourceLoader`'s `extensionsOverride`
    reports every load through `recordLoadedExtensions` — so listing never executes extension code),
    pi's identity rule, and the install / remove / update / toggle mutations in pi's own settings format.
  - `piPackages` — the orchestration above `packages/`: the host-facing façade (`piPackagesCatalog`,
    `piPackagesInstall`, …) that supplies the agent dir, the Central exclusion from the runtime
    generation and `HOST_BUILTIN_EXTENSION_NAMES`; `refreshPiPackages()` (bump the package revision,
    invalidate caches, `refreshExtensionTools()` so every registered session re-decides through the
    gated reload — idle now, busy at `agent_settled` — and publish `packages.changed`; it runs after
    Remove and Update **whether or not they succeeded**, since Remove persists before it uninstalls and
    a batched update may have changed some packages before failing — the watcher cannot catch either,
    having been primed by the host's own write); and the settings
    watch: the agent-dir watcher behind `watchUserMcpConfig` also hands it `settings.json` edits, which
    count only when the `packages` / `extensions` / `skills` / `prompts` arrays differ semantically from
    the last seen (an unrelated edit or the echo of the host's own write is ignored; a mutation primes
    the file right after persisting), and a workspace nudge touching `.pi/settings.json` goes through
    the same comparison per worktree — only for a pi-trusted project, and only after the host primed the
    file (at boot for every workspace record, and right after each of its own writes through the
    mutations' `onPersisted` hook), so an untrusted repository's edits, the echo of the host's own
    project-scope write, or the first sight of a worktree without the file never fan out a reload. A
    declared-but-missing *enabled* package gets no host install: pi installs it the next time a chat
    loads its resources, as it always did (a disabled one is hidden from pi, so it is never installed);
    the page lists it as not installed with Remove.
    **Known limitations, accepted:** several chats reloading at once can each resolve and install the same missing package
    (pre-existing, as in pi CLI with two terminals; settings-first Remove narrows but does not close the
    window for a resolve already in flight); Remove and Update change files on disk at once, so a busy
    chat whose extension lazily imports or reads package files mid-turn may fail until its turn ends —
    the same as `pi remove` beside a running pi, and deliberately not solved with a quiescence scheduler.  - `extensions` — Pi resource wiring. Candidate generation loads the reviewed external Central path once
    through a headless `DefaultResourceLoader` to apply provider registrations, without inspecting it.
    `buildResourceLoader(cwd, settingsManager, getAdmission, excludedPaths, extraFactories?)` then resolves
    Pi's normal settings/package +
    `.pi` / `.agents` extension set, removes that exact opaque identity **before loading** (the Central
    exclusion, under `piRuntime`), and explicitly loads
    the remaining paths: sessions use the provider objects already owned by their retained generation, so
    arbitrary Central factory/errors/UI cannot reach `pi.extensionUi`. The Central identity is always excluded
    from session discovery—even if the global artifact changes—so a session cannot mutate its generation.
    That explicit path set is **not frozen at construction**: the loader's public `reload()` is wrapped so
    every reload first re-resolves the set through the host's own `DefaultPackageManager` (current settings
    and trust, `builtin:*` entries by name so `-builtin:*` is honoured) and mutates the host-owned array pi
    reads in place, then relabels discovered-path provenance after the load — pi's `extensionsOverride` is
    not used because it runs after factories have executed. All other user extensions
    retain normal discovery. The loader then adds
    automatic **portable cross-agent skill aliases**, then loads the three bundled pi packages —
    **`pi-spec-graph`** (the `spec_*`
    tools + its `before_agent_start` rule), **`pi-thinkrail-workflow`** (the workflow-router rule +
    workflow skills), and **`pi-todos`** (the `todo_*` tools + its skill) — and the **ThinkRail extensions
    from the server registry** ([[submodule-server-extensions]]; `visualize`, `ask-user-question`, and
    `web-access` with `pi-web-access`'s tools and its own `librarian` skill) as named inline extensions. Existing personal aliases are Claude
    (`${CLAUDE_CONFIG_DIR:-~/.claude}/skills`), Codex (`${CODEX_HOME:-~/.codex}/skills`), Copilot
    (`~/.copilot/skills`), and Gemini (`${GEMINI_CLI_HOME:-~}/.gemini/skills`), **plus each installed Claude
    plugin's `skills/` dir** (read from `~/.claude/plugins/installed_plugins.json` — the resolved `installPath`,
    never a cache sweep, so stale versions and transitive `node_modules/**/skills` are excluded); project-root
    aliases are `.claude/skills`, `.github/skills`, and `.gemini/skills`. The pure
    **`isProjectSkillPath(relativePath)`** predicate is the one server-side definition used by the worktree
    watcher (injected through `host`): it recognizes those aliases plus Pi's native `.pi/skills` and
    `.agents/skills`, so capped filesystem batches carry truthful skill-change evidence without making
    `watch` depend on `agent`. The fixed project/personal alias roots are registered as candidate skill paths
    **whether or not they exist yet**, so a `loader.reload()` picks up one a branch switch / pull / clone
    creates mid-session. Every reload also re-reads the installed Claude plugin manifest before refreshing
    the existing loader's skill paths, so newly installed plugins appear, upgraded install paths replace old
    ones, and removed plugins disappear even when their cache folders remain on disk. Current admission
    applies before these paths reach pi; classification still only counts dirs that actually exist. Still never arbitrary
    dot-directory scanning, plugin caches, commands, or nested downward discovery. Pi remains the parser:
    vendor-only macros/hooks/models/subagents/metadata are not emulated. First-name-wins precedence is
    Pi native/configured/shared → ThinkRail-bundled → personal aliases → project aliases, so a repo can
    never shadow your own or ThinkRail's skills; source metadata preserves truthful `project` / `user` scope.
    **Admission gate (`skillAdmission`):** committed **project-scoped** aliases are attacker-controlled for a
    clone and injected into the system prompt, so per-skill they resolve to `load` / `untrusted` /
    `pending-ack` / `disabled` from an **admission context** — the project's `trusted` + `acknowledgedSkills`
    (granting trust acknowledges only what's present, so a later pull/branch skill is `pending-ack` until
    confirmed) + `disabledSkills` / **`disabledGroups`** baselines (a group key = a plugin name, a source tier
    `project`/`personal`/`bundled`/`pi`, or the special `@plugins` — assigned per skill by `skillGroup`, matching
    `SkillCatalogEntry.group`) + **`enabledGroups`**, resolved through the contracts' `isSkillGroupEnabled`
    against the host's `AppConfig.otherAgentSkills` (off by default, so `personal` and Claude plugins load
    only after a host-wide or per-project opt-in; `project`/`bundled`/`pi` — including pi's own
    `~/.agents/skills` — stay on. A compatibility root whose group is off (`sourceMayLoad`) is left out of
    `additionalSkillPaths` at every reload, never filtered afterwards: pi resolves same-name skills
    first-wins before any override runs, so a switched-off personal `deploy` would otherwise shadow a
    trusted project `deploy` and lose both. While any per-skill `on` override exists, such roots are
    appended after every root whose group is on, so the override can reach its skill without one of them
    shadowing a loadable one. `listSkillCatalog` lists the admitted load plus the skills those roots hold
    (as off), so the Skills dialog can still switch them on; `refreshSkillAdmission()` reloads, through the gated `requestSessionReload`,
    only live sessions whose loaded Personal/plugin skill files differ from the new decision), layered with the workspace's per-skill `skillOverrides` (the trust gate is
    checked before the toggle layer, so an "on" override can never un-gate an untrusted alias, and a per-skill
    `on` beats a group disable). `skillsGate` filters + relabels in one `skillsOverride`; only `load` skills
    reach the system prompt / `/skill:` list. A **disabled registry extension's** skill roots
    (`extensionSkillRoots`: source roots in dev, the `extensions/<name>` folder of the staged root when
    bundled, an installed extension's roots resolved from its own entry in every mode) are left out of `additionalSkillPaths` itself — rebuilt in place from the disabled set
    snapshotted at each reload — never filtered from pi's result: pi resolves same-name skills first-wins
    before any override runs, so dropping a winner afterwards would also lose the personal or project skill
    it shadowed. `listSkillCommands` (whose cache key includes the disabled set) and `listSkillCatalog`
    build their inputs the same way, so a switched-off extension's skills vanish from Settings → Skills and
    `/skill:` too. Bundled host skills therefore stage under `host/`, beside `extensions/<name>/`.
    The host resolves the context via the **`setSkillAdmissionResolver`** seam (keyed by `workspaceId`, fails
    closed); `buildResourceLoader` takes the resolver as a thunk and `skillsGate` re-resolves **both** the admission
    context (`getCtx`) **and** the live compatibility source set (fresh discovery) on every `loader.reload()`, so
    `session.reloadResources` picks up a mid-session trust grant, skill/group toggle, **a newly-appeared alias
    dir or a changed plugin installation** — and a late-appearing project alias is still classified + trust-gated, never slipping through as an
    unclassified load. Personal and bundled resources are never trust-gated (only the enable/disable layer), and
    this gate is scoped to the compatibility aliases. pi-native project resources (`.pi/` settings, extensions,
    skills, prompts and themes, `SYSTEM.md`, ancestor `.agents/skills`) follow pi-level trust instead: pi gates
    them on the project-trusted flag ThinkRail derives from `Project.piResourceTrust` and re-applies before
    every load (MCP servers › Trust).
    `listSkillCommands(cwd, admission)` reuses the same gated inputs through a short-lived skills-only
    `DefaultResourceLoader` (no model/session/transcript, no extension factories) for pre-workspace
    autocomplete, cached briefly per `(cwd, admission)` (`invalidateSkillCommandCache` drops it when the
    host has just written a skill, so the next list sees it); **`listSkillCatalog(cwd, admission)`** is the Skills
    manager's unfiltered variant (every discovered skill + its `group` + `decision`) — driven with a workspace
    (via `skills.state`) or a project (via `project.skills`, current checkout, no overrides) — and
    **`listProjectAliasSkillNames`** is the notice's present-alias count. The full session loader supports
    **two modes**:
    - **Run-from-source (default):** `additionalExtensionPaths` pointing at the pi packages' raw `.ts`
      entries (pi's loader jiti-loads them — no value-import into our typecheck graph), resolved
      **lazily on first use** (never at module load: the resolve requires `node_modules`, which a
      compiled binary lacks). The workspace packages' `pi.skills` manifests aren't auto-discovered for
      file-path entries — their `skills/` dirs (`pi-spec-graph`, `pi-thinkrail-workflow`, `pi-todos`), the
      host's own skills (`packages/server/skills`: ThinkRail-only guidance — `managing-mcp-servers`,
      `making-thinkrail-extensions`, `about-thinkrail` with topic files under `reference/`, and
      `configuring-thinkrail` which stays pure-shell and treats `$THINKRAIL_DATA_DIR/config.json` as
      read-only because the running host caches it in memory — all of which would be wrong under vanilla
      pi and so cannot live in a portable package; a skill folder may carry reference files and plain-Node
      scripts, staged with it, never tests) plus the registry extensions' owner-resolved skill roots are wired via
      **`additionalSkillPaths`**; `build-support`'s `skillRoots` lists the same host root for both bundles.
      Registry extensions themselves are never path-loaded: they are the same named inline factories in
      both modes (one composition mode; `{ name, factory }` keeps `<inline:visualize>` in diagnostics).
    - **Bundled launchers (compiled CLI binary and packaged desktop runtime):** the launcher awaits the
      **`registerBundledRuntime({ factories, skillsDir, trashHelpers })` seam** before the first session — the same three pi packages as
      **value-imported default-export factories** (pi gives `extensionFactories` full API parity with path loading; what's lost —
      file-relative `baseDir`, per-reload re-evaluation — none of them use) plus a staged on-disk
      skills dir (pi reads `SKILL.md` via plain fs, so skills must live on the real filesystem; the
      bundled runtime uses **only** this staged root — it never resolves an extension-owned package from
      the host's `createRequire`). Registry extensions need no seam field: `@thinkrail/server`'s static
      import of each `@thinkrail/ext-*/server` carries them into the binary and the desktop bundle. The
      seam also performs the **bundled-artifact pi registrations**: pi hides Node-only provider code behind
      bundler-opaque variable-specifier dynamic imports (so browser bundles can't reach `node:http`
      OAuth servers / the AWS SDK), which a single-file binary can't resolve at runtime — every OAuth
      sign-in died with `Cannot find module './openai-codex.js'`. pi ships static registration seams
      for exactly this, and we mirror pi's own binary entry (`pi-coding-agent` `dist/bun/cli.js`):
      **`registerBunOAuthFlows()`** (`@earendil-works/pi-ai/bun-oauth`) + **`setBedrockProviderModule(
      bedrockProviderModule)`** (`…/compat` + `…/bedrock-provider`). Both load via **dynamic literal
      imports inside the seam** — literal specifiers are statically bundled by both `bun build --compile`
      and the desktop server-runtime build, while dev (which never calls the seam) never loads the flow
      modules or the AWS SDK. Registration
      lands in the same `pi-ai` instance pi consults at login time because the catalog pins one exact
      `pi-ai` version repo-wide (one store entry → one bundled module instance). Chat trash has two
      artifact seams behind the same registration, both owned by the `trash` module: the procfs parser it
      statically installs, and the `trashHelpers` the launcher stages and `registerBundledRuntime` injects
      through `setBundledTrashHelpers` (rationale: [[submodule-server-trash]]). No platform degrades to
      permanent unlink.
    The desktop server/factory bundle is built with pi's `PI_BUNDLED_NODE=true` compile-time define. That
    is pi's own switch for bundled-but-not-compiled distributions: it selects the embedded-modules extension
    loader (jiti's static entry with Babel bundled in, plus pi's virtual modules). Without it pi treats the
    bundle as a plain Node runtime and reaches for jiti's lazy `../dist/babel.cjs` relative to a file that
    does not exist inside a single-file bundle, so the Central candidate fails to load (pi 0.86.0 made the
    loader choice runtime-dependent; 0.84.x always used the static entry). The candidate loader also forces
    jiti's transform (`JITI_TRY_NATIVE=false`, plus `JITI_REBUILD_FS_CACHE=1` so a stale transform cache
    never survives a pi bump): with native import allowed, Bun would resolve an external extension's bare
    `@earendil-works/pi-coding-agent` import itself — auto-installing a second pi copy, since nothing under
    `~/.pi/agent/extensions` has `node_modules` — instead of pi's virtual-module mapping onto the bundled
    instance. Together the define and the forced transform are the tested artifact seam (the shared artifact
    probe's synthetic extension value-imports pi and fails closed without them); the `server-runtime.ts`
    filename is only a name.
    When no Central path is excluded — most installs — pi discovers extensions itself from the
    (`enabled`-view) settings, the branch every session took before packages were managed. Only an
    excluded Central path switches the loader to **one host-owned path list** (`noExtensions` +
    `additionalExtensionPaths`, rebuilt in place from pi's `resolve()` at every reload) so that exact
    identity can be removed before loading. Both branches wrap `reload()` the same way: apply the
    current policy (trust, disabled extensions, skill paths, the package policy key) and compare which
    declared packages were on disk before and after — when pi's install-while-loading fetched one, the
    packages layer is told (`setInstalledPackagesListener`) so the catalog is invalidated and
    `packages.changed` published, without bumping the revision, so a reload never triggers another
    reload. The comparison needs only `listConfiguredPackages()`, not the host-owned list, which is
    why the fast path could return. *Rejected:* a fingerprint of the resolved package set — it was
    process-global while `resolve()` output is per cwd, so two workspaces flapped it on alternating
    reloads, and its first observation had to be suppressed, hiding exactly the first-chat install.
    In every mode, the optional Central artifact remains an external filesystem path loaded by PI's public
    Jiti seam; it is never bundled, staged, or copied into ThinkRail. Both modes append
    `extensionFactories`: a **headless-search policy** (`headlessSearch.ts`, a `tool_call` hook defaulting
    `web_search`'s `workflow` to `"none"`, since pi-web-access would otherwise open a browser curator on
    the host machine and block on it). It is host-owned and unconditional, never part of the `web-access`
    extension, because it compensates for the host's UI and must also cover a user's own install of
    `pi-web-access`, which runs exactly when that extension is switched off;
    `oversizedImageGuard` (the context-level image-size guard, see the `imageGuard` bullet),
    `artifactsGuard` (see its bullet), `skillCarryover` (see its bullet), **and the
    caller's `extraFactories`** — per-session host bindings (the workspace-bound subagents extension),
    value-imported so dev and the compiled binary take the same path. pi's own built-in extensions
    (`llama.cpp`, `codemode`, `tool-search`, `mcp`) are loaded only by pi's CLI; an SDK host opts in per
    factory. ThinkRail opts into **`mcp` and `tool-search`** with pi's own descriptors
    (`{ name, factory, replaceable: true, builtin: true }`, so a user-installed `/mcp` extension replaces
    them and `-builtin:mcp` in pi settings disables them) — registered only once the protections in the MCP
    section below had landed, so no build ever started servers without them; there is no runtime flag
    beyond pi's own `-builtin:mcp`. `codemode` and `llama.cpp` are not loaded (codemode needs a
    QuickJS worker + wasm seam the compiled binary and desktop bundle do not have). See
    [MCP servers](#mcp-servers).
    Both session paths pass it as `resourceLoader`. `buildResourceLoader` stays internal; the seam +
    its types are on the barrel.
- **Public surface (barrel):** the manager operations (incl. `respondToTool` +
  `settleSessionsForShutdown`) + `CreateSessionInput`/`CreateSessionResult` + `SessionEventPayload`;
  the runtime-generation facade (`usePiRuntime`, candidate prepare/activate, current generation id, and the
  closed `load-failed` outcome—no manager internals) plus `configurePiRuntime`/factory test seams and the
  pre-bootstrap `configurePiRuntimeGenerationInitializer` composition seam; `listModelContextSettings` /
  `setModelContextWindow` (the `modelContext` adapter); `disableSessionServerFallback` (the `serverFallback` repair); `readCacheWarmingSetting` / `writeCacheWarmingMode`
  (the `cacheWarming` adapter); `listCustomEndpoints` / `probeCustomEndpoint` /
  `saveCustomEndpoint` / `removeCustomEndpoint` (the `customEndpoints` adapter); `setModelsFilePublisher`
  (their shared `provider.changed` seam); `piLoginOptions` (pi login options
  carrying the lazily created installation device id, for `auth`);
  `completeOnce`/`pickModel` +
  `OneShotRequest`/`OneShotResult`/`ModelTier`; `trackChildQuestionReach`; the `webUiContext` seams (including `publishSessionNotice`);
  `recheckAnthropicExtraUsage` / `disableAnthropicExtraUsageWarning` / `globalProviderWarnings` (see
  Billing warnings); the `toolResponses` mailbox
  and pure helpers (`createToolResponseWaiters`/`toolResponseSessionServices`/`assessRespondability`/
  `describeToolResponse`/`buildToolResponseMessage`/`awaitingToolCallId`); normalized-state operations
  (`listSessionStates`/`acknowledgeCompletion`/`markWorkspaceUnread`/`markWorkspaceRead`/`nudgeSession` +
  publisher/project seams) and `sessionCompletionOf(sessionId)` (the persisted completion, `null` when none
  or before the baseline — an in-memory read that, unlike `listSessionStates`, parses no transcript, for
  the extension host services);
  `repairDanglingToolCalls`; `liveParentContext` + `readChildTranscript` + `trashWorkspaceDelegation` +
  `delegationRootDir()` (the delegation embedding); the skill catalog helpers
  `listSkillCommands(cwd, admission)` (filtered, pre-session autocomplete) / `listSkillCatalog(cwd, admission)`
  (unfiltered, the manager's `skills.state`) / `listProjectAliasSkillNames(cwd)` (present-alias count) /
  `isProjectSkillPath(relativePath)` (watch-classification predicate) / `PROJECT_SKILL_ROOTS` (the
  repo-relative `.<alias>/skills` roots that predicate matches, the list the host's base-ref preview extracts) /
  `mayHoldProjectSkills(relativePath)` (the folders a project skill can sit in: an alias folder like
  `.claude` and its `skills/` tree without dot-folders, which pi never scans);
  `reloadSessionResources(sessionId)` (active-chat reload; throws while the reload gate is blocked) +
  `requestSessionReload(sessionId)` (the deferring variant: `"reloaded"` now or `"deferred"` until the gate
  opens — settlement, the release of an admitted prompt, or a compaction's end; requests coalesce); the **`setSkillAdmissionResolver`** seam (host
  wires `workspaceId` → the admission context, derived once by `admissionContextFor(project, overrides)`);
  the **`setMcpPolicyResolver`** seam (host wires `workspaceId` → the project's MCP approvals, overrides
  and tool grants, derived by `mcpPolicyOf(project)`) and its writer twin **`setMcpToolGrantWriter`**; the MCP management surface — `listMcpServers`,
  `listUserMcpServers` and `userMcpContext` + `McpReadContext` (the user-level servers with no workspace),
  `mcpOwnershipGuard` (resolves pi settings, then answers synchronously who manages MCP instead of
  ThinkRail — what `listMcpServers` reports as `handledElsewhere` — so the host checks it in the same call
  stack as every management mutation; without a `workspaceId` it samples no chat), `refreshMcpStatus`,
  `setMcpStatusPublisher`, `mcpSessionView` / `liveSessionIdsOf`, `dispatchSessionMcpCommand` (with an
  optional `notify` that takes the dispatch's notifications instead of the chat), `reconnectMcpServer`,
  `readMcpServerLog` (one server's masked lines from pi's shared `mcp.log`),
  `setSessionMcpServerEnabled` (the chat-local disable, applied through the reload gate), the config
  effective-config read `effectiveMcpServerConfig` and the config
  writers `writeMcpServerEntry` / `removeMcpServerEntry` / `mcpEntryFingerprint` (each over an
  `McpConfigFile`: the global file, or a worktree's `.pi/mcp.json`) / `setUserMcpEntryFields` /
  `shareMcpOverrideWithRepo` (pi-rule validation, `MCP_CONFIG_INVALID` / `MCP_PATH_UNSAFE`) and the
  sign-in probe (`startMcpProbe`, `replyMcpProbe`, `cancelMcpProbe`, `cancelMcpProbesOwnedBy`,
  `cancelAllMcpProbes`, `setMcpLoginPublisher`, `isMcpLoginId`);
  the pi-level trust surface — `applyPiResourceTrust(workspaceIds)`
  (gated reload of every live session whose trust is stale), `piTrustsProjectPath(path)` (whether pi already
  trusts a path: its `trust.json` decision by nearest ancestor, else its global `defaultProjectTrust` is
  `always`; an unreadable store answers `false` — the host's seed for a newly added project) and
  `projectTrustSummary(cwd)` (the trust notice's facts: alias names and the `ProjectResourceKind`s present —
  the `.pi/` entries pi's `hasTrustRequiringProjectResources` gates, ancestor `.agents/skills`, and project
  definitions from `pi-subagents`' `discoverAgentDefinitions`; the entry list mirrors pi's private one, minus
  `mcp.json`, whose entries are counted separately as `mcpServers` because each also needs its own approval,
  so a pi upgrade that gates a new entry must extend it);
  the subagent-policy seams
  **`setSubagentsEnabledResolver`** + **`refreshSubagentTools`** (host resolves the effective global default
  plus workspace override; manager owns live-session activation timing) and the concurrency seams
  **`setSubagentConcurrencyResolver`** + **`refreshSubagentConcurrency`** (same split; `delegation` owns
  applying the limit to its cached services), **`setSubagentCeilingResolver`** (the live ceiling every
  spawn reads; `refreshSubagentTools` re-applies peer chats' rights after a ceiling change),
  **`setSubagentHostMaxConcurrent`** (the host-wide cap, resized
  live), **`setSubagentModelSettingsResolver`** and **`setSubagentChecksResolver`** (the Settings models and
  the project's checks, read at every spawn), **`setPlanWriteObserver`** (a subagent's plan write, for
  Artifacts attribution) and **`setSubagentOutcomeHook`** + `SubagentOutcomeHook` / `FindingsReport` (the
  host's review-loop filing: workspace id → the `FindingsContract` of [[module-pi-subagents]] Review loops,
  or none; unset or none, a reviewer's report stays prose), **`setSubagentIsolation`** + `SubagentIsolation`
  (the host's isolated worktrees, read when an owner is created; unset, `access: "isolated"` is refused and
  no summary carries `isolated`), **`setPeerHost`** (the host's `PeerHost`, handed
  to every chat owner created after it is set; unset, `relation: "peer"` is refused) with the peer surface of
  Peer chats below (`livePeerChat`, `peerRunOutcome`, `peerLastText`, `setPeerNotify`, `peerSummaries`,
  `peerStateOf`, `reportsOutcome`, `recordPeerReport`, `PeerLinkRecord`, and the pi-subagents `PeerHost`
  types re-exported for the host);
  the extension on/off seams **`setDisabledExtensionsResolver`** + **`refreshExtensionTools`** (host owns the
  set; this module owns compose-time filtering and live activation timing);
  the `set_title` seam (`setTitleToolHost` + `TitleToolHost`/`SET_TITLE_TOOL_NAME`/`SetTitleParams`);
  the bundled-artifact seam (`registerBundledRuntime` +
  `BundledExtensions`/`BundledExtensionFactory`). The publishers, resolvers and handlers above that
  `createServer` installs return to their module default at its `stop()` — no-op publishers and, via
  `null`, the default resolver policy, no concurrency resolver, the default subagent ceiling, host cap, models, no checks, no plan observer, no outcome hook, no isolation and no peer host, and the unavailable `request_review` /
  `resolve_comment` / `set_title` handlers. The PI runtime, its factories, the session manager factory
  and `registerBundledRuntime` are not reset by `stop()`; whoever configures them restores them.
- **Allowed deps:** `@earendil-works/pi-coding-agent` (runtime); `@earendil-works/pi-ai` (types + test
  fixtures + **pure catalog helpers value-imported from the package root** — today exactly
  `getSupportedThinkingLevels` + `clampThinkingLevel`, data-only projections over `Model`; *dispatch*
  still goes through the shared `ModelRuntime`, never pi-ai's stream/complete — plus the `/bun-oauth` + `/bedrock-provider`
  + `/compat` subpaths, value-imported **only** inside `registerBundledRuntime`'s dynamic imports);
  `pi-delegation` + `pi-subagents` (the portable delegation runtime and Agent-tool composition,
  value-imported by the host embedding); `pi-background-commands` (the session-bound command
  capability, likewise value-imported by its host embedding); `pi-spec-graph` +
  `pi-thinkrail-workflow` + `pi-todos` (the bundled pi packages — parent sessions load the set through
  resource-loader paths or launcher factories; delegated children value-import `pi-spec-graph`); the sibling `extensions` registry module (the ThinkRail extensions' inline factories and
  skill roots — `agent` never imports an `@thinkrail/ext-*` package or its pi package directly; the barrel
  stays Node-loadable for the workflow harness ([[module-workflow-tests]]): web access's third-party
  package is compiled JavaScript, imported when its factory runs, see [[module-ext-web-access]]); `typebox` (the host tools' parameter schemas); `jsonc-parser` (targeted
  `models.json` edits in `modelsFile`, `modelContext`, `serverFallback` and `customEndpoints`); global `fetch` (only
  `customEndpoints`' user-initiated probes of the address the user typed); `trash` (reached only through the
  sibling **`trash` module** — see [[submodule-server-trash]]: one path, globbing disabled, allowed to
  throw, never degraded to `unlink`; the launcher's staged-helper and procfs-parser seams live there too,
  because `changes`' whole-file revert needs the same primitive);
  `contracts` (`PiEvent`/`Model`/`ThinkingLevel`/`ImageContent`/`SessionStats`/`SessionSummary`/
  `Session*Payload`/`SlashCommandInfo`/`ExtUi*`/`AskUserQuestion*`/`ProviderStatus*`); `log` (diagnostics +
  session-lifecycle debug traces); `persistence` (`dataDir` for delegation plus the narrow session
  receipt stores); `trash` (the recoverable-delete primitive); `history` (`displayTranscript` only — `getMessages` must
  emit the same display projection the search index extracts, including turns Pi summarized away from
  model context); `images` (projection, `imageDimensions`, and the hash its live source compares);
  `@thinkrail/shared/stripAnsi` (session titles and the ext-UI bridge); Node.
- **Forbidden:** `host`; sibling features other than `log`, `trash`, `history` (`displayTranscript` only), `images` and those narrow persistence surfaces (session
  worktree `cwd` remains an input, never a workspace-registry lookup); Central process/filesystem knowledge—the
  caller supplies only the desired opaque extension paths for a candidate.

## Tool output and context recovery

Portable tools own bounded model-facing output ([[submodule-spec-graph-tools]],
[[submodule-pi-todos-tools]]); the host does not wrap every tool or rewrite user input. Pi's native
read/bash/MCP limits remain authoritative. Structured result details are presentation metadata;
measure model-facing content, not the serialized transcript or SDK context object.

Pi owns aggregate budgeting, compaction and recovery; bounded tool output does not guarantee
whole-request admission. The host adds no compaction overrides or retry loop. Known upstream
context-budget limitations and their upgrade checks live in [[pi-compatibility]].

## Context breakdown

`contextBreakdown.ts` answers `session.getContextBreakdown`: what fills a live chat's context window, for
the Context tool ([[submodule-web-panels]]). The total is pi's own `getContextUsage()`, so the breakdown and
the header's bar never disagree. Pi reports no split, so the host estimates one. It uses the chars/4 measure
pi itself uses (`estimateTokens`) and scales the categories to pi's total by largest remainder.

- **System prompt.** It is replayed from the transcript's system messages (`getCurrentSystemMessage`). That
  holds what the model actually received, including ThinkRail's per-run sections, which the session's
  `systemPrompt` outside a run does not. The `tools`, `skills` and `project_context` sections and the tool
  schemas get their own categories. Their items are read from the sections' own text (`- name:` lines,
  `<skill>` and `<project_instructions>` blocks). Every other section counts as System prompt.
- **Messages.** Each role goes to one category. The skill carry-over goes to Skills, compaction and branch
  summaries to Summary, and `!!` bash runs are left out.
- **Before the first prompt** the transcript has no system message and pi reports nothing yet. The
  breakdown is then a baseline estimated from the session's resources, marked not `exact`. So is any
  answer while pi's total is `null` after a compaction. The baseline's Skills are the section the first
  request will carry: `skillCatalog`'s budgeted listing when that applies, else pi's. Pi's full listing is
  still what gets carved out of `session.systemPrompt`.
- **Buffer and free space.** The auto-compact buffer is pi's `reserveTokens`, clamped to the room that is
  left. Like pi, the host resolves the reserve, and the skills budget, for the *selected* model, and takes
  only the window from the routed one. Free space is what remains.
- **Unavailable or unoffered model.** While `unavailableModel` is set on the session entry, the host
  hides pi's internal pick (`hideModel: true`): `getSessionStats` omits `contextUsage` (preserving
  recorded token and cost totals), and `contextBreakdownOf` passes no model or `getContextUsage()`,
  resolves the reserve and `catalogBudgetChars` against `undefined`, and returns `model: null`,
  `contextWindow: null` and a host estimate until `setSessionModel` succeeds.
- **Labels.** Paths in labels are relative to the chat's cwd, else `~`-relative, so the browser never
  reasons about paths.

It computes on demand only, since the pane pulls while it is mounted; nothing is pushed per event. Known
limitation (#1642): host-initiated loadout changes before the first prompt (Settings tool toggles, the
per-chat MCP switch, skill admission and trust reloads) publish no signal the web's stats tick counts. A
new chat's baseline therefore stays stale until the next tick; the fix is one host-owned signal. The
section formats it parses are a pi-sensitive seam ([[pi-compatibility]]).

## Provider stream framing

Pi owns provider retry; the host never adds one. Pi retries only errors that match its retryable
patterns: "Anthropic stream ended before message_stop" does, "Could not parse Anthropic SSE event" does
not. `patches/@earendil-works%2Fpi-ai@1.11.0.patch` (root `patchedDependencies`, upstream
earendil-works/pi#10390, #564) fixes the remaining defect in pi-ai's `anthropic-messages` SSE parser
that ends a turn with that parse error:

- **Cut-off stream.** The event that a cut left without its blank line was dispatched with empty or
  partial data. It is now parsed strictly, never "repaired", and dropped when empty, unparsable or not an
  object, so the cut ends with a retryable truncation error such as "stream ended before message_stop".
  An unfinished event that does parse is still yielded, so a stream missing the final blank line after
  `message_stop` still succeeds. The patch tags every event `SseDecoder.end()` returns as unfinished,
  in `anthropic-messages.js` only: the decoder's final flush cannot complete a terminated event, and
  the other providers sharing `utils/sse.js` keep upstream behavior.

**Post-mortem, split CRLF.** A `\r\n` after an `event:` line, split across two network chunks, read as
two line breaks, so a complete, valid CRLF stream failed. The patch held a trailing `\r` until the next
chunk; pi-ai 1.6.1's shared `SseDecoder` carries the pending CR itself, so that half of the patch was
dropped and its guard case moved to the "behavior the patch keeps" group.

A finished but malformed event keeps the non-retryable parse error. Observed failures carry an empty
`data=` and only the `event:` line in `raw=`. A split CRLF always leaves that signature and a random cut
rarely does, so the split CRLF (now fixed upstream) was likely what users hit. Unconfirmed: whether
api.anthropic.com or a proxy on the path sends CRLF. The guard test and removal gate live in [[pi-compatibility]].

## Billing warnings

The host owns the warning that pi's interactive mode shows: Claude Pro/Max auth (OAuth) bills
third-party-harness usage as Anthropic extra usage, per token. So does an `sk-ant-oat` subscription
token used as an API key. `anthropicExtraUsage.ts` decides with pi's public auth reads:
`checkAuth("anthropic").type === "oauth"`, otherwise `getAuth` returns an `apiKey` with the
subscription prefix. A failed lookup means no warning. The check is gated on the session's
`settingsManager.getWarnings().anthropicExtraUsage !== false`, which is pi's own setting, default on,
shared with the pi CLI. There is no ThinkRail copy of the setting.

- **Once per session per host run.** The entry's `extraUsageWarned` flag is set only after the async
  check passes, the entry is still registered with the same provider, and the setting is *still* on.
  That final setting check reads pi's settings **from disk** (the session's cwd and trust), not the
  session's in-memory `SettingsManager`. A manager loaded before an opt-out would still say "on":
  a chat mid-create or mid-attach when another client clicks Don't warn again, or a lookup still in
  flight. A concurrent re-check cannot double-warn, and the opt-out always wins.
- **Triggers mirror pi's:** `registerSession` (create and attach), pi's `model_select` extension event,
  and `recheckAnthropicExtraUsage` after a successful Anthropic login in `auth`. A per-session inline
  extension (`extraUsageModelSelectExtension`) listens for `model_select`. It therefore covers the
  host's `setSessionModel` and an extension's `pi.setModel` or a model cycle alike; a
  host-wrapper-only hook would miss the last two.
- **Central-replaced `anthropic`** is skipped (`opaqueProviderIds`): its credential is Central's and is
  never read.
- **Delivery** is a `notice` frame on the ExtUi channel (`publishSessionNotice`). It carries a closed
  code, never text, so the web localizes it. The web replays it like `notify`, so a push that beats
  `session.create`'s response survives. A reload before dismissal loses it, like pi's transient line.
- **Don't warn again** (`provider.disableWarning`): `disableAnthropicExtraUsageWarning` writes pi's
  *global* `warnings.anthropicExtraUsage = false` (other global warnings are kept) and flushes. Live
  sessions need no reload, because the publish-time disk read sees it. Re-enabling is pi's
  `/settings` or `settings.json`; ThinkRail has no switch by design. `globalProviderWarnings()` feeds
  `ProviderStatusReport.warnings`, which gates the sign-in dialog notice. Both global helpers open pi's
  `SettingsManager` with `projectTrusted: false`. Otherwise a malformed `.pi/settings.json` in the
  host's cwd would surface through `drainErrors()` and fail a global write that actually succeeded.

The parity entry and its removal gate live in [[pi-compatibility]].

## Continue in workspace

`continueTool.ts` registers `continue_in_workspace({ summary })` the way `titleTool.ts` registers
`set_title`: a global inline extension whose behaviour is a host-injected `ContinueToolHost`
(`setContinueToolHost`), so `agent` never imports `host`. The tool's description tells the agent it only
works after ThinkRail asked (the request card); the host side refuses every call without a pending
binding, which also keeps delegation children out. `clampHandoffSummary` bounds the summary to
`CHAT_HANDOFF_SUMMARY_MAX_LENGTH`. `sendHostMessageToSession(sessionId, customType, content, details)` is
the one way the host authors a message the agent answers: a `display: true` custom message delivered as a
follow-up with `triggerTurn`, queued behind a running turn and never a steer — the review-fix request
rides it too. Until Pi takes it (queue drain by object identity, or `message_start` by `details` for direct delivery)
the entry keeps it as pending, and `isHostMessagePending(sessionId, details)` says so. Pi's `clearQueue()`
also drops a queued custom message, which no text lane shows, so a queue edit (`removeQueuedSession`) or
a drain into the composer (`clearQueueSession`) queues every pending one again while the run lasts — a
host message draws its position from the counter the text messages use, so an edit re-queues it in its
place among the kept follow-ups. When delivery is blocked, a composer drain (including `/compact`)
keeps host messages staged with their original handoff and observation. Claiming during settlement
would put them in Pi's deferred actions beyond Stop's reach. During an Interrupt handoff the replacement is the receiving run:
merge host and user follow-ups by their original ids before staging. New host follow-ups during the
handoff join the tail rather than overtaking staged user input, even without an edit. Unlike already
admitted edit keepers, they retain their original delivery promise for `ackSend`: Stop rejects it, and
if no replacement arrives Pi may start the turn as for any fresh idle send. Before any ordinary idle
fallback (user or host), restore the older native backlog ahead of staged sends. Only a replacement
prompt has priority over that prefix. Keep host arrivals behind the active admission
until it finishes, including the gap after claim. A parked delivery that rejects before Pi takes it
notifies `onDropped` as well as rejecting the promise: the caller's acknowledgement window can expire
before the Interrupt grace period. Review-fix callers pass their compensation callback through
`sendReviewFixToSession` and also handle early `ackSend` rejection. On consumption, remove the
pending entry before invoking `onDelivered` once, independent of the acknowledgement timer. Host
entries stay out of composer lanes and counts. Edits preserve only messages Pi has yet to drain.
Even during pre-turn compaction, a consumed message belongs to the turn and cannot be requeued.
A native-only edit must not collect staged host messages for delivery again. Stop, disposal, shutdown
and idle edits with no receiving turn drop pending messages and call `onDropped`. Unwind each batch
of dropped review fixes in reverse submission order, independent of requeue ids: each request can
restore the verdict written by its predecessor. Other drop callbacks keep their queue order.

## Session titles

`agentSessionManager` is the only durable chat-title writer. Its `renameSession(sessionId,
workspaceId, cwd, title, { onlyIfUnnamed? })` validates one non-blank, single-line title within contracts'
length limit, resolves the session strictly inside the supplied workspace/cwd, and avoids an append when the
normalized title is already current. A live session writes through `AgentSession.setSessionName`; a disk-only
session opens its exact transcript with `SessionManager.open(...).appendSessionInfo(...)` without attaching an
agent or resolving a model. Both paths publish the same `session_info_changed` Pi event, while
`SessionSummary.title` remains the hydration projection. Every `pi.event` publication hands the
host its workspace beside the payload (`setSessionPublisher`'s second argument, never on the wire), so a
detached session's event is attributable without a live entry to look it up by. The title is also **exposed, not copied, on the
state record**: `SessionStateRecord.title` carries pi's current session name (live entries from
`sessionName`, disk records from the transcript header), the publication fingerprint includes it so a
title-only change republishes `session.state`, and the disk-only rename path publishes a fresh record
itself — the Chats rows, the topbar and the palette read titles from there, with no per-workspace
`session.list` backfill needed for a host of this protocol.

**The name rides the state record.** Every `SessionStateRecord` the manager builds carries `title`: a live
entry reads `AgentSession.sessionName`, and it is part of `publishEntryState`'s dedupe key, so the publish
that follows every registered-session event — a rename's `session_info_changed` included — pushes the new
name; a disk row reads the manager the collector has just opened (not the listing's `SessionInfo.name`,
which an awaited discovery can leave older than the transcript read beside it), and a disk-only rename
publishes that chat's complete record (`diskStateRecord`, state + title + first prompt) after its event.
`""` means unnamed. It costs no transcript read — the collector and the rename already hold the manager —
and the name is read as pi stores it, never re-validated by the write rule. Every display read (the
forwarded `session_info_changed` event, each `SessionSummary` and `SessionStateRecord` title, including a
disk list row's `SessionInfo.name`, and the title `history` extracts) strips terminal escapes and nothing
more. The 80-character write cap stays on `renameSession`, so a name pi already stored — one an older
build saved with colour codes, or one longer than that cap — shows its visible text. The session file is
left as pi wrote it. `renameSession` still compares the stored string, so a later plain rename is a real
write. The strip is `@thinkrail/shared/stripAnsi`.

The guarded write remains authoritative across the async race. `onlyIfUnnamed` performs the check immediately
beside the append and is the compare-and-set the `set_title` handler uses (its `false` return is how the
handler learns the chat was already named); the manual wire mutation is unconditional. So an agent title can
never overwrite a durable name, and the first name is final. No generated/manual provenance or title sidecar
belongs here: the absent-vs-present pi name is sufficient. The architecture's accepted no-cross-process
coordination rule still applies.

**First prompt beside the title.** Every `SessionSummary` and `SessionStateRecord` the manager projects
(`summaryOf`, the disk rows of `listSessions`, the state publishes and `listSessionStates` sources) also
carries `firstPrompt` — contracts' `firstPromptHead` of the transcript's first user message that has text
and is not a control message — so clients can label a chat the agent has not named. One derivation,
`firstPromptOf(entries)`, reads the **full** `SessionManager.getEntries()` for live and disk sessions alike:
`AgentSession.messages` is the compaction-aware projection, whose first user message after a compaction
is no longer the chat's first prompt, and pi's `SessionInfo.firstMessage` substitutes a placeholder string
when no text exists. A live entry caches the answer either way — found or absent — and re-reads only the
entries appended since its last scan, and only when `getEntryCount()` grew, so the per-event state publish
never rescans a transcript whose user turns are all packages or images. The value is
read-only: no write path accepts it, `renameSession` and `onlyIfUnnamed` are untouched, and a named chat
still carries it so a client can show the title and keep the prompt as a tooltip.

## Chat Resources integration

The manager retains one [[module-pi-background-commands]] service per parent chat alongside its Pi
session and injects its extension through the normal resource-loader path. The same binding supplies
live session context, effective shell settings and lifecycle in source and packaged hosts. A subagent
gets its own service only through the nesting attachment (the `delegation` bullet) — never the curated
child set — and only with edit access and background commands in its profile; ordinary child Bash
remains visible in its transcript.

A small agent-barrel facade serves the resource snapshot, history pages, command output/stop and
subagent stop/stop-all operations defined in [[module-contracts]]. Live rows come from the chat's command
service, its subagents' command services and the delegation tree walked from the chat through
`DelegationService.childrenOf` (records whose `rootSessionId` is the chat); no aggregate registry owns
copies of their lifecycles. A nested subagent carries `spawnedBy` and `depth`, a subagent's command
`ownerSessionId` (with `sessionId` the chat), which the web nests into its delegation tree. Finished rows come from [[submodule-server-resource-history]], merged with whatever the
owners still hold — an owner's own terminal record wins over an archived in-flight one, so a failed
archive write never turns finished work into Interrupted. The window is **subtree-closed** (sub-step 3,
user-approved design): `resourceRuns` groups every subagent and every subagent's command under its
top-level run, and the snapshot carries every run with a live node whole (so a live node's finished
descendants and ancestors come with it), the newest twenty finished runs whole — ordered by the run
root's finish, however many nodes they hold — and the chat's own commands as before (every live one plus
the newest twenty finished).
The tallies count every finished subagent at any depth and only the chat's own commands, since a
subagent's command is a row of its run, not of Commands. `session.resourceHistory` pages the same units:
`command` the chat's own finished commands, `subagent` finished runs before the cursor (the root's), whole,
with their commands in the page's `commands`; `limit` and `hasMore` count runs, a page holds at least one
run and otherwise stops before 100 nodes, so a run never splits across pages. `backgroundCommand.output`
falls back to the archived log tail once the owner has evicted or lost the command. Subagent summaries
include every foreground and background node of the chat's tree (the plan reviewer too) and omit handles
with no run snapshot yet; older handles and transcripts are never disposed for the window. *Superseded
(sub-step 3):* one newest-twenty window per kind shared by the whole tree, which split runs across pages
and let a busy tree push older direct runs out. Task and role summaries are capped at 2,000 and 200
characters. One lifecycle subscription per workspace service and each command service's change subscription
publish scoped invalidations through a host-injected publisher; no per-token/output broadcast is added.

**Command ports** (`commandPorts.ts`). A running command's owner snapshot may list `addresses` its output
printed; the summary never carries them raw (nor does the archive) — it carries `ports` from a host-wide
tracker that each chat's command service — and each subagent's, keyed by the subagent's id and publishing
the chat's invalidation — feeds through its change subscription and that ends with the service's disposal,
like the archive. A port is read with the owner's `addressPort` (the parser its scanner dedupes by, so
`:80` / `:443` are those ports, not zero). Each new port is probed at once and every 5 s while its command
runs (a TCP connect to 127.0.0.1, then ::1, 400 ms, closed immediately; the interval timer exists only while some
command has a port and never holds the process); a changed answer publishes the chat's invalidation through
the same gate as command changes. Settled commands drop out. *Rejected:* parsing output on read (the host
gets no byte events, so it would poll every live tail), probing inside the portable package, and socket or
process-tree scanning (pi exposes no PID).

The same subscriptions feed the archive synchronously: command admission, stop request and terminal edges
(with the retained log tail), subagent queued/started/terminal edges (with the terminal time). A command's
archive subscription outlives the manager's own and closes only once the command service's disposal settles
(or its budget expires), so the terminal edges that teardown itself causes are still recorded. A failed
archive write is logged and never retried for the same status; the owner's record still wins while it lives. **Interrupted** is decided here, once:
a command that ends `stopped` while its chat's resources are closing, without a stop requested before
the closing began, is archived `interrupted`, and so is a command still unsettled when the cascade gives
up (in flight, with its log so far). For subagents the closing cascade marks its own cancellation: before
`disposeChildrenOf` it aborts every child with the reason `interrupted`, and since [[module-pi-delegation]]
keeps a run's first cancellation reason, only a run that teardown cancelled first is archived `interrupted`.
A run already cancelled when teardown lands keeps its own provenance and reads Stopped — a user stop
(`"user"`) as well as a foreground child the parent's own Stop cancelled through its tool signal, which
carries no reason (an AIR review finding on PR #1004: inferring teardown from a missing reason mislabelled
exactly that run). A user or tool stop that merely settles during teardown stays Stopped.
Nested runs are archived under the root chat too, so the restart rule above marks them the same way, and
the cascade's `interrupted` reason reaches them through the subtree stop. Interrupted commands of the chat
itself and detached direct children (no `spawnedBy`) are reported to the parent on its next run the user
started (#1000, 2026-11, replacing the earlier user-only rule; it still never wakes the parent); a nested run
or a subagent's command was its parent subagent's business, and that parent is gone too. A parent-only
`resourceInterruptions` extension uses the skill hint's path: `before_agent_start`'s `message`, a
persisted hidden `thinkrail/resource-interruptions` custom message right after the prompt, so every
later request carries it once, where the model first saw it. It never starts a turn, restores a handle
or restarts work; opening a restored chat costs nothing. A user-started run is a prompt or an idle custom
message the user's own action sent: a tool response (answering a restart-repaired question is how a chat
continues after Install & Restart), a chat handoff, a continue-in-workspace request or a TODO review fix.
Completion deliveries (an extension's `triggerTurn`), TODO control prompts, handled slash commands and a
prompt refused in preflight leave it pending, and so does a steer or follow-up delivered inside a run,
because pi raises `before_agent_start` only when a run starts; the next user-started run carries it. A
command line or task is cut to 500 characters, a name to 200, and a notice holds at most 20 rows in
12,000 characters.
Rejected: adding it through `context` and persisting a `turn_end` boundary draft (the first PR #1110
design), which stored the notice after the first turn's tool results rather than where the model read
it, kept the pending notice in host memory, and relied on the boundary chain pi drops whole on any
invalid draft ([[module-pi-subagents]] decision log, item 9). Foreground children need no notice:
their aborted or restart-repaired tool call already tells the parent. The notice reads the complete
merged history, not the UI's twenty-row window, so a live owner's terminal outcome still wins over an
inferred interruption.
Its versioned details record only the `kind:id` identities reported; deduplication reads the raw active
branch, not the compaction-aware context, so reload, host restart and compaction never repeat a
notice and no second acknowledgment store exists, while malformed or unknown-version details never
suppress a run. Each notice holds at most twenty records and twelve thousand characters; the rest wait
for later prompts. Task/command text is bounded and JSON-encoded as data, a malformed optional archived
role name is omitted, command times are start times and a child's archived creation time is labelled as
such. The notice describes host or chat teardown without claiming a crash, is host status even when the
start acknowledgement has left the visible context, and tells the model its field values are data, not
instructions.
Work a dead host left in flight is the archive's own derivation. Workspace archive removes the
workspace's history after its delegation store; late lifecycle events of a retired delegation service are not
archived, so they cannot recreate it. Chat deletion leaves the history in place.

Each operation validates actual workspace/session membership, child lineage and the manager's deletion
gate before touching a handle. Persisted parents use the existing single-flighted attachment path;
unknown parents never masquerade as empty catalogs. Missing/foreign/evicted resources share the
`RESOURCE_UNAVAILABLE` path (command output alone returns `available:false` after parent validation).
Resource control never depends on the UI having seen a tool event or on starting/restarting a provider turn. Natural completion and requested cancellation remain source
outcomes; stopped state is not synthesized from an acknowledged RPC.

User subagent controls supply the `"user"` cancellation reason defined by [[module-pi-delegation]];
completion delivery belongs to [[module-pi-subagents]], not a host suppression set. Stop, output and stop
on a command accept any node of the chat's tree; stopping a node stops its subtree. Stop-all signals
all captured active direct children (the cascade reaches the rest) before returning its target count; individual and bulk controls acknowledge
intent without awaiting provider/tool settlement. Their detached abort promises always carry rejection
handlers, lifecycle invalidations remain terminal authority, and neither control uses `disposeChildrenOf`
as a substitute.

Command services outlive view placement and parent-turn cancellation. Actual session disposal and
workspace archive close command admission and signal command/child work before awaiting teardown
under the existing host shutdown budget. A per-session teardown tombstone prevents a persisted parent
from reattaching until its previous resource cascade settles. Workspace archive closes a generation and
awaits in-flight parent preparation before removing delegation/transcript storage, so stale preparation
cannot register after teardown. That barrier is public on its own as **`closeWorkspaceSessions(workspaceId,
teardown)`**: generation bump and closed admission, drained preparations, stopped and disposed live
sessions and settled child cascades, then `teardown` before admission reopens. Archive's
`removeWorkspaceSessions` runs its permanent purge inside it; deleting a chat without a project runs its
Trash moves inside it ([[submodule-server-host]]), so no session can start in a folder being trashed and
the transcripts are listed only once nothing can still write one. Its delegated conversations go with it
through **`trashWorkspaceDelegation(workspaceId)`** — the recoverable twin of archive's
`removeWorkspaceDelegation` (`rmSync`): after the child cascades settled, the workspace's delegation store
moves to the Trash, and only then is its delegation service released, so a failed move keeps both for Retry. Resource closure runs for every captured workspace parent before
any parent abort is awaited; individual removal likewise signals resources before waiting for the main turn.
Streaming destructive removal reuses the manager's queue-draining Stop path, discarding the drained
input while retaining the same bounded accepted-answer persistence grace before the parent is disposed.
Main-turn Stop alone never closes Resource owners.
Command and detached-subagent completion delivery respect pending session deletion and its rollback;
no notice may append or wake the parent behind a transcript being moved to trash. The tombstone is
temporary and does not dispose either owner. Resource reload retains the command service and portable
`Subagents` owner and rebinds their completion senders. The manager stores no completion queue. The
SessionManager exists before SDK session creation, giving the service its immutable identity. Its
context reads the current session's
cwd/model/thinking/session file and effective SettingsManager shell path/prefix at launch. Completion
requires that exact registered owner, no deletion tombstone, no resource closure and no recoverable
live question. A non-waking user-stop notice must not append behind an unanswered tool call and break
tail-only restart repair. Resource inspection and cancellation remain available while delivery waits
in the existing portable owners. The native `turn_end` result boundary clears the question phase and
flushes both owners with `{ atTurnEnd: true }` — the last safe point where a result can still join the
next request of the running parent — and `compaction_end` flushes them once pi is no longer
compacting, as do registration, resource reload and deletion rollback; while the parent is busy any
other flush is a no-op, because the owners deliver at step boundaries ([[module-pi-subagents]] Result
delivery). `closeSessionResources` synchronously disposes
the subagent owner before child cancellation or any await, including preparation failures. Permanent
closure survives shutdown-budget expiry and suppresses late outcomes; Pi disposal does not emit extension
shutdown, so the cascade emits `session_shutdown` itself after the synchronous owner disposal (see
[MCP servers](#mcp-servers)). The existing cached resource cascade remains the sole teardown owner. Both
SDK creation and entry preparation failures close the owners. A failure after registration also
removes that exact entry through the normal teardown path, rather than leaving a disposed session
advertised as live.
A restarted host has no control handles or retained command output to reconstruct from history.

**User runs** (`userSubagent.ts`, design A). `startUserSubagent(workspaceId, sessionId, request, cwd)`
(a pi-subagents `UserRunRequest`: `{ agent, task }` from `subagent.start`; the host's best-of batches add
`model`, `access: "isolated"` and `batch`) serves `subagent.start`: the same membership gate as the resource controls (`withSessionResources`,
which hands its operation the chat's command service and its retained `Subagents` owner) and then the
owner's `startForUser`, so the child is started by [[module-pi-subagents]] User runs — no chat turn, the
workspace ceiling, its own ledger, detached — and its completion rides the chat's ordinary delivery gate.
`SubagentStartError` maps to `SUBAGENT_REFUSED` (its text kept as the message for the composer's chip) or
`SUBAGENT_NOT_READY` (`startForUserCoded`, shared with plan decisions). A summary whose child was created with
`info.createdBy: "user"` carries `startedBy: "user"`, also in the archive. The catalog entry carries the
definition's `maxTurns` / `maxMinutes` (v153), which the plan card's worker menu shows.
`checkParallelBreakdown(workspaceId, sessionId, args, edits, cwd)` (v160) is the breakdown card's
evaluation through the same gate and the owner's `checkBreakdown`, with the same error mapping;
`checkUserSubagent(workspaceId, sessionId, { agent, access? }, cwd)` is the owner's `checkForUser` the same
way: a user run's refusal before anything starts, which the host's Best of N asks before it records a batch
or a plan decision.

**Subagent questions** (`subagentQuestions.ts`, sub-step 4). Each workspace service's question book
([[module-pi-subagents]] Questions) gets the host's **user channel** when the service is created
(`delegation.routeQuestionsToChats`): a question reaches the user's dock only while the root chat is live here
(`canUseSessionResources`) and the `ask_user_question` interactive tool is enabled
(`isInteractiveToolEnabled`); otherwise the channel declines and the chat's own owner asks through its
session's `uiContext` — the extension prompt in the chat (`ExtUiPrompt`), a `dialog` needs-input. Every book
change republishes the root chat's resources and state. `pendingSubagentQuestion(workspace, root)` is the
oldest channel question of that chat as the `needsInput` arm `subagent-question` (`subq:<id>`, `toolName`
`ask_user_question`, `args` built by `subagentQuestionArgs`: the question, the asker's role as header, the
context as the question preview, the options as labels — one per distinct option, clipped to 60 characters
and kept distinct with a ` (2)`-style suffix where clipping would merge two), fed to `deriveSessionState`
as the optional `subagentQuestion` input; it ranks below a pending dialog and the chat's own waiting tool call, and
`recordSettlement` and disk state never read it, so a child's question never hides the chat's completion
record. A summary carries `questions` (`questionSummaries`, bounded text); the archive maps a cut-off run's
open or cancelled questions to `interrupted`. `respondToSubagentQuestion(workspace, session, cwd, { questionId,
response, override? })` serves `subagent.respond` behind `withSessionResources`: the question must belong to
that chat (else `RESOURCE_UNAVAILABLE`); `readUserReply` reads a plain answer, `null` (decline) or the card's
questionnaire result (one answer with its notes, or a skip as a decline; a picked label resolves through the
same label map to the whole option the child offered, never the clipped text), and `SubagentQuestionError`
maps to `QUESTION_CLOSED`. The chat's subagent tools now include `answer_subagent` (`applySubagentTools`).

**Review loops** (design B2). `ownerOptions` hands every owner — the chat's and each nested child's — a
`findingsContract` that asks the host's `setSubagentOutcomeHook` for the workspace's contract at each spawn,
so a `report: findings` run (the reviewer) gets the host's instruction and rounds and its report reaches the
host's `onReport`; this module neither parses nor files findings. `resolve_comment` (`reviewTool.ts`) takes an
optional `outcome` (`resolved` | `dismissed` | `escalated`, a `ReviewAgentOutcome`): the tool hands it to
the host seam with the note, and its result tells an escalating chat to ask the user with
`ask_user_question`.

**Plan decisions** (`subagentPlans.ts`, design B1). `decidePlan(workspaceId, sessionId, { childSessionId,
planPath, decision, model? }, cwd, deliver?)` serves `subagent.decidePlan` behind the same
`withSessionResources` gate:

- **Which plan.** The plan must be one this chat's display transcript recorded (`sessionTranscriptMessages`,
  the turns above a compaction included): the latest `subagent-completion` or `Agent` /
  `get_subagent_result` result of that child whose `details.plan.path` is `planPath`, inside the worktree's
  `.thinkrail/context/plans`; otherwise, or when the file is gone, `PLAN_NOT_FOUND`. So no request can make
  the host read another file.
- **One decision per plan** (`planDecisionKey`): a `plan-decision` message for it in the transcript, or a
  decision claimed in this process and not yet landed (a held notice, a queued follow-up), refuses with
  `PLAN_DECIDED`. The claim is taken synchronously before any await and released when the send fails, when
  the queued follow-up is dropped, or when a worker or batch could not start; once one started, it stays.
- **The decision never diverges from the handoff.** Before a worker, isolated worker or batch starts,
  `assertHostNoticeReady` refuses as a non-waking notice would (the chat reloading its resources, or
  waiting on its open question), so nothing starts and the plan stays open. Once the handoff started, its
  decision goes through the chat's subagent owner (`Subagents.notify`, [[module-pi-subagents]]), the queue
  its `subagent-user-run` message uses, which cannot fail: a question or reload that begins while an
  isolated worktree is prepared only delays the notice to the chat's next delivery point. (Appending it
  after the start once told a chat with an open question to answer and retry while the worker ran, and the
  retry was then refused as decided.)
- **Read fresh.** The plan file is read at the decision (the user's edits count), inline and capped at 100k
  characters, because `.thinkrail/context` is ignored and would be absent from an isolated base.
- **`here`** sends a waking `plan-decision` through `sendHostMessageToSession` (a follow-up while the chat
  streams), telling the chat to write the plan into its TODO plan with `todo_write` and work the steps, so
  PlanPane, per-step commits and Check it apply unchanged; `deliver` lets the handler ack it like a send.
- **`worker`** starts the `worker` preset through `startForUserCoded` (a user run: `Implement this approved
  plan.` plus the plan, on `model` when given) and then queues a non-waking decision naming the worker;
  **`isolated`** (v158) does the same with the run's `access: "isolated"`, so the worker implements the plan in
  its own worktree and the decision says the user applies its changes.
- **`best-of`** (v159) is not a `decidePlan` decision: `decidePlanForBatch(workspaceId, sessionId,
  { childSessionId, planPath }, cwd, start)` claims and reads the plan the same way, hands its worker task to
  the host's `start` (which creates the batch and answers its id; a throw releases the claim) and queues a
  non-waking decision with `decision: "best-of"` and the `batchId`.
- **`aside`** appends a non-waking decision through `appendHostNoticeToSession`: pi holds it while a turn
  streams, and the host refuses it while the chat reloads its resources or waits on a recoverable question
  (a notice there would break the tail-only restart repair); nothing precedes it, so a refusal leaves the
  plan open. The owner's notice queue honours the same gate (`canDeliverCompletion`).

**Peer chats** (`peerChats.ts`, sub-step 5). A peer is an ordinary chat of the workspace that another chat
started ([[module-pi-subagents]] Peers); the host's `PeerHost` creates it, and this module keeps its rights
and its link.

- **The link.** `createSession({ peer, title })` appends a `thinkrail/peer-link` custom entry
  (`PeerLinkRecord`: `spawnerSessionId`, `roleName`, `notify`, the frozen `NodeProfile`, `orphaned?`) and the
  title before the chat's first entry, so the chat is a peer from creation: `session.created` already carries
  `peerOf`. `readPeerLink` reads the latest such entry from the whole transcript — the live
  `SessionManager`'s entries at prepare, the full file at a disk snapshot's load (`DiskSessionSnapshot.peer`),
  never the projected run entries the cache keeps — and a malformed one keeps the chat a peer with the
  narrowest rights (read-only, no spawns, no asking, orphaned). Summaries, state records (live, listed and
  disk) and the state push carry `peerOf` (`wirePeerLink`); a state change of a peer republishes its
  spawner's resources.
- **Rights, re-applied on every attach and reload, fail closed.** `peerCeiling(profile, ceiling)` lowers the
  frozen profile to the workspace's live ceiling (access, ask, background commands, spawn depth by the
  peer's depth); an `isolated` ceiling holds a peer to `verify`, since a peer chat writes in the shared
  workspace (`peerChats.test.ts`). `applyPeerTools` ends every tool-activation path — `applySubagentTools`, the review, spec,
  registry and extension appliers, so the post-reload chain and registration both finish with it — and keeps
  only what `peerAllowsTool` grants: the spawn tools and `answer_subagent` with spawn depth, `ask_parent`
  with `ask: parent`, the interactive tools (`ask_user_question`) only with `ask: user`, `background_command`
  only with background commands, everything else for `edit`, and for `read-only` / `verify` only the read-only
  tools, `skill_search`, `bash` and the meta tools `set_title`, `workspace_status`, `present_files` (so no
  MCP, edits or workspace tools). Lowering waits for a streaming run to settle; raising comes back at the
  next reload or attach. Two hooks load with the peer's chat from its link: `peerToolGuard` blocks a call to
  any tool the live rights exclude whatever re-activated it, and `createProfileBashGuard` holds a read-only or
  verify peer's bash to read-only commands (and its frozen checks). The chat's subagents owner gets the
  peer as its `peer` node.
- **Budget of a parent-started run.** When a `peer-task` message starts in the peer (`onCustomMessageStart`),
  its frozen `budget` arms for that run: at the turn cap a hidden `thinkrail/peer-budget` steer to wrap up,
  then a stop at the next turn start (`peerTurnBudget`), and the minute cap through `armTimeLimit`; the stop
  marks the run's outcome `interrupted`, not a user stop. A run the user starts is uncapped.
- **Outcome and status.** `peerRunOutcome` maps the settled run (`stop` → completed, `error` → failed with its
  message, `length`, `aborted` → stopped or interrupted) with the last assistant text; `livePeerChat` gives
  the link, policy, title and state; `peerStateOf` maps a state to working / needs-you / idle.
- **Policy, orphaning, index.** `setPeerNotify` (behind an attach) appends a new link with the policy and
  republishes; an orphaned link refuses with `PEER_ORPHANED`. Deleting a chat orphans its indexed peers —
  live ones get an orphaned link at once, disk ones through a serialized `SessionManager.open` append — so
  they keep their cap and report to no one. The workspace's peers are indexed from links seen at prepare and
  in listings, and every link the host appends (a policy change, an orphaning) updates the index, which keeps
  each peer's role and effective policy (`off` once orphaned); `peerSummaries` scans the workspace once per host
  life before it reads them, and the spawner's `SessionResources.peers` lists them oldest first with the last
  report the host recorded (`recordPeerReport`), each row's role and policy read from the index — so a restarted
  host shows the saved ones before the peer is opened, not `peer` / `auto`.

**Batch views** (v159). The host's `setSubagentBatchViews((workspaceId, rootSessionId) → Map<child id,
{ batch, blind }>)` is read at every Resources snapshot and history page: a batch member's summary gains
`batch` (`SubagentBatchRef`), and a blind one loses `model` and `thinkingLevel` — after the archive, so the
archive keeps them for the reveal. `runReviewSubagent` takes an optional `cwd` (the core's `workspace`), so
a best-of candidate's reviewer reads that candidate's worktree, and `readOnly`, which records a read-only
`info.profile` (depth 1, no spawns, no questions) so the read-only bash guard holds its bash; plan review
passes neither and keeps running its checks.

`getSessionResources`, `readBackgroundCommandOutput`, `stopBackgroundCommand`, `stopSubagent`,
`stopAllSubagents`, `startUserSubagent`, `checkUserSubagent`, `decidePlan`, `decidePlanForBatch`, `setSessionResourcesPublisher`
and `setSubagentBatchViews` are public only through this module's barrel.
`stopBackgroundCommand` acknowledges before settlement, so a test that stops a command waits for `stopped`
before it ends, and a test publisher (process-global) ignores other chats' notices and keeps any read it
starts handled: a late `stopped` notice once reached the next test's publisher, whose rejected read became
an unhandled rejection that bun charged to every following test while that publisher stayed installed.
Its only new external dependency is `pi-background-commands`; there is no `agent` → `terminal`, `subprocess`,
settings or workspaces edge. The owning parent graph records this package dependency.

## MCP servers

pi's built-in MCP is the only MCP engine: connections, OAuth, exposure, resources, result truncation and
the `/mcp` command stay pi's; ThinkRail owns what a multi-session GUI host owes around it.

- **Registration.** The two built-in descriptors above, per parent session only, built by the session's
  `createMcpSessionHost` together with the call guard and a status invalidation callback. The manager
  injects the guard's two ports — `askForToolCall` (→ `selectForToolCall(sessionId, { toolCallId, toolInput }, …)`,
  so the approval is anchored to its call even among parallel calls and lists the call's input) and `grantTool` (→ the grant-writer
  seam) — and the host injects the workspace's project policy (`setMcpPolicyResolver` → `Project.mcpApprovals` / `mcpOverrides` /
  `mcpToolGrants`, fail-closed to none). Child (subagent) sessions load neither — the curated child set carries no engine —
  and the `Agent` tool's description says subagents cannot call MCP tools.
  Parent chats make pi's `openUrl` a no-op (a remote client must never get a browser opened on the host
  machine); pi's rpc-mode `/mcp login` still shows the URL and the paste-back dialog. In the
  Central-exclusion loader mode both built-ins go through the per-reload path re-resolution described
  under `extensions`, so `-builtin:*` applies there too.
- **Configuration** ([[submodule-server-agent-mcp]]). pi's `mcp.json` files are the source of truth
  (`~/.pi/agent/mcp.json`, trusted `.pi/mcp.json`). The loader ThinkRail supplies is a port of pi's
  `loadMcpConfig` + validation (parity tests run the same fixtures through pi's installed loader, re-checked
  on every pi bump) because pi does not export them; it also applies
  the project record's enablement/exposure overrides, drops repo-defined entries the user has not approved,
  and normalizes `codemode` exposure to `deferred` in memory while codemode is absent. Config writers are
  ThinkRail's (synchronous temp-file rename, unknown keys kept, only the defining file touched, no symlinked
  `.pi/` paths, secret literals masked in every UI). Servers registered by third-party extensions bypass
  the loader; the `mcp` descriptor's factory registers its own `session_start` / `mcp_servers_change`
  handlers ahead of pi's so `tool_search` is active before pi checks reachability whenever
  `pi.getMcpServers()` is non-empty (no "neither is active" warning, and nothing to do when another
  extension replaced the built-in).
- **Trust.** Every `SettingsManager` the host builds for a project passes its real pi-level trust
  (`Project.piResourceTrust`, [[submodule-server-projects]]) instead of a forced `true`.
  - **Sites.** Sessions (`buildSessionSettings`), pre-session loaders and child sessions. The alias-name
    listing alone passes `false`: alias roots are explicit paths, so it never needs project settings.
  - **Every load.** The session loader's `reload()` applies the admission context's current trust
    (`setProjectTrusted`) before every load, so any reload — a grant, a config change or a manual reload — loads exactly
    what the record allows. A grant or revoke therefore only asks the gate to reload the sessions whose
    trust is stale (`applyPiResourceTrust`: idle now, busy at settlement). A session still opening when
    trust changes is not in that scan, so registration re-checks its loaded trust against the record and
    reloads it before `createSession` returns.
  - **Children.** A child's trust comes from its parent context: `liveParentContext.isProjectTrusted`
    answers the parent's *loaded* trust AND the current record. A child therefore never holds more than
    its parent (a grant deferred on a busy parent does not reach its new children before the parent
    reloads) nor more than the record (a revoke reaches new children at once).
  - **Revoke.** A child captures its trust at creation and `pi-subagents` retains children across a
    parent reload, so a revoke also stops every live child of a stale parent and ends the pi sessions of all its
    children, finished ones too, whose timers would otherwise run on (`retireSessionChildren`: reports stay
    available to `get_subagent_result`; reason `"user"`: the revoke is the user's own action, and the parent is told without being woken). It
    waits until those runs have actually ended — a child whose abort fails is disposed — before the
    parent's reload is requested. A **busy** parent is not interrupted: its current turn finishes with the
    resources it already loaded and it reloads at settlement (`"deferred"`), which the Stop-trusting
    confirmation discloses ("open chats reload when idle"). So when `project.setTrust` returns, no child
    and no idle chat runs under the revoked trust, and a busy chat stops at the end of its turn.
  - **Failures.** A reload that fails is reported as `"failed"` in the returned dispositions, and
    `project.setTrust` then fails after persisting and publishing the record, naming the chats still on
    the previous trust. A deferred reload that fails later reaches the user as an `error` notify on that
    chat asking to close or reload it. A grant leaves running children alone, since they merely lack the
    project's resources.
  - **Consent.** The pi-level grant is its own consent, separate from alias trust: only
    `project.setTrust` with `resources: true`, sent by a surface that names what it loads, grants it
    ([[submodule-server-projects]]). Repo-defined MCP entries additionally need a per-entry approval
    keyed to a fingerprint of the whole original entry object (approval state in the project record).
    The trust notice is shown for alias skills, pi's own trust-requiring resources, project subagent
    definitions and project MCP entries alike.
- **Lifecycle.** `AgentSession.dispose()` never emits `session_shutdown`, so the resource cascade
  (`closeSessionResources`) runs it itself — synchronously, after the synchronous owner disposal, so handlers
  have started before the synchronous teardown path disposes the pi session. pi's runner awaits handlers one
  after another in load order, and file extensions load before `builtin:mcp`, so one that never settles would
  keep pi's MCP shutdown from ever starting (pi's process-exit hook only sends SIGTERM). The cascade therefore
  first runs the `mcp` factory's own `session_shutdown` handler directly (`McpSessionHost.shutdownEngine`,
  with the event and the runner's `createContext()` pi would pass), then
  `session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" })` for every extension. The
  captured and runner-emitted MCP shutdown share one per-load cleanup promise, so clearing pi's server
  list early cannot make a second dispatch lose the first dispatch's completion ([[submodule-server-agent-mcp]]).
  Gated reloads await that actual MCP cleanup with reason `reload` before calling pi's `session.reload()`;
  they never use the bounded quit wait to admit a replacement while old resources still live. A hanging
  unrelated shutdown handler may delay the reload, but cannot keep MCP processes alive through a trust
  or resource change. Closure checks before reload, in the public `beforeSessionStart` hook, and after
  dispatch reject when the entry is disposed or its resources are closing. The hook alone is insufficient:
  an earlier async `session_start` handler can pause the dispatch through closure, so the engine guards
  its actual startup/change callbacks with the load's synchronously closed flag. Closure does not await
  an unbounded resource loader or startup dispatch. If pi later builds a replacement
  runner, the reload owner gives that runner its own bounded shutdown and disposes it. Shutdown is
  single-flight per runner, including when emergency disposal follows graceful closure mid-reload;
  each disposal continuation may dispose only the runner whose shutdown it awaited. Closed reloads never
  flush completions, restart MCP status, or schedule another reload.
  Every teardown path goes through this cascade: delete/remove, workspace archive/removal, quit
  (`settleSessionsForShutdown` + `disposeAllSessions`) and a preparation that fails after binding —
  including one whose registration is refused because the workspace closed or the host began quitting
  meanwhile. Every one of them defers `session.dispose()` (`disposePiSessionAfterShutdown`) until both
  settle or the budget (`SESSION_SHUTDOWN_BUDGET_MS`, 3 s — pi escalates stdin-close → SIGTERM → SIGKILL
  over 2.5 s) elapses, because `dispose()` invalidates the extension context the handlers are still
  using; the host shutdown settle budget is that same 3 s. Retained sessions keep their servers
  (no eviction); they appear as the third list of `SessionResources` (`mcpServers`: name, state, tool
  count, transport from the session's latest status snapshot, `registered: true` with the registration's
  transport for a server an extension registered; a change publishes `session.resourcesChanged`) with
  per-chat "Disable in this chat" applied at the next idle reload (a deferred one shows the server
  `pending-reload` at once). The overlay reaches `mcp.json` servers only, so `setSessionMcpServerEnabled`
  refuses (`MCP_CONFIG_INVALID`) to disable a server the chat did not load from its files — for a
  registered one the message says it is registered by an extension and can't be disabled per chat — and
  refuses with `MCP_HANDLED_ELSEWHERE` where `builtin:mcp` does not own `/mcp`. Ownership and file
  provenance are validated before both enable and disable, even for no-op requests; a disabled entry
  retained across a reload that replaces `/mcp` cannot be re-enabled through the host. A failed reload
  never rolls back the chat-local disable intent; repeating the same value retries while its MCP reload
  failure remains, rather than returning unchanged. If that failure cleared the loaded snapshot, a retry
  validates file provenance against the currently admitted configuration; unknown or extension-only names
  remain refused and a replacement command owner still makes the control read-only.
  Config or trust changes reload only the affected sessions: the session's `loadConfig` records the
  per-server effective config pi received at its last start (`McpSessionHost.loaded()`, cleared at the start
  of every load), and `reconcileMcpSessions` compares it with what the loader would produce now
  (`pendingMcpReload`) — an unapproved repo entry, for example, changes nothing and reloads nothing. A
  session whose `/mcp` another extension owns, or none does, has nothing to compare (the built-in's loader
  never runs there) and is not reconciled unless an earlier failed MCP reload remains retryable.
  Reconciliation runs after every
  host mutation, when the user file changes (`watchUserMcpConfig`: one directory watcher on pi's agent dir,
  300 ms debounce, which also dispatches `settings.json` edits to the pi packages layer (`piPackages`); a missing agent dir is created first — pi creates it on first use anyway — so a file the
  user adds later is still seen; a rename or watcher error retires the old watch and rearms it with
  capped retry backoff, including after the agent directory is recreated; stopping cancels retries), when a workspace change nudge touches `.pi`, and at each session's
  `agent_settled` (so an edit the agent made itself applies once the run ends); a deferred reload shows the
  changed servers as `pending-reload` until it runs. Every MCP-affecting gated reload (immediate,
  deferred, manual, trust/settings, or chat-local override) shares one failure recorder in `mcpSessions`:
  the existing tracked status object retains the retry marker even if the failed load already replaced
  or cleared its config snapshot. The gate captures whether the built-in engine was loaded before
  replacement; that provenance, a newly loaded engine, or an existing failure makes the reload
  MCP-affecting. Hosts where MCP was never managed acquire no MCP failure marker. Each failed attempt
  logs and notifies once with redacted details; deferred and reconciliation callers do not report it again.
  Failure does not restart authoritative status or immediately drain another pending reload; a later
  reconciliation or explicit retry can recover without any config delta. Only a successful reload clears
  the marker and restarts status. Closing or disposed entries neither report failures nor restart.
  Reloads go through `session.reload()` behind a per-session reload gate: while a reload runs, every
  admission seam (`promptSession`, `steerSession`, `followUpSession`, `nudgeSession`, queue requeues,
  `respondToTool`, `sendReviewFixToSession`, `compactSession`) refuses with "reloading", and completion
  delivery waits in its owners through `canDeliverCompletion` and flushes afterwards; the gate opens only
  when pi is `isIdle`, no admitted prompt is still in preflight (the host reserves the window from
  admission to that send's own Pi preflight result or rejection, never another prompt's `agent_start` —
  pi ≤ 1.1 reported idle throughout it and pi 1.2 still does until
  `before_agent_start`, through `input` handlers and expansion; a prompt handled as a slash command never
  starts a run), no queued-message removal is putting the kept messages back (`removeQueuedSession` holds a
  reservation `agent_start` does not release from its drain to its last requeue, so a run that settles
  meanwhile cannot start a reload that would refuse — and lose — the rest), and no manual or automatic
  compaction is in flight; a pending reload is reconsidered at `agent_settled`, on every reservation release
  and on compaction end / `compactSession`'s `finally`.
- **Status** (`mcpSessions.ts`). Exposed, not recomputed: connection truth is pi's headless `/mcp` text,
  obtained by dispatching the session's own command (`dispatchSessionMcpCommand` →
  `extensionRunner.getCommand("mcp").handler`). The capture goes by provenance, never by format: that
  dispatch gets `createCommandContext()` with its `ui` getter redefined (`Object.defineProperty`, so pi's
  other lazy getters stay untouched) to a forwarding proxy of pi's UI whose `notify` alone reports to the
  capture. It therefore takes exactly its own dispatch's notices, nothing it prints ever reaches the chat,
  and a user's own `/mcp` (pi's prompt path, pi's context) always prints there, even mid-capture. The
  reconnects (`reconnectMcpServer`: `mcp.reconnect` and the post-sign-in ones) dispatch the same way:
  success is silent, pi's error notice becomes the call's rejection (through `redactMcpText`), and a chat
  where `builtin:mcp` does not own `/mcp` is refused with `MCP_HANDLED_ELSEWHERE`. pi's startup "MCP
  servers need attention" notice is unsolicited, so it alone is recognised by its fixed prefix through
  `interceptExtUiNotify` ([`webUiContext`]), installed before `bindExtensions`: it becomes a partial status
  update plus a full refresh instead of a toast — except for clients below `MCP_PROTOCOL_VERSION`, which
  are not subscribed to `mcp.status` and still receive the notice as a toast (`notifyExtUi` with an
  `ExtUiAudience`, delivered per socket and redacted before delivery), since the web client and host ship
  independently; any stateless demoted-tools warnings (`parsed.warnings`) are also forwarded redacted as a
  `"warning"` toast to clients at or above `MCP_PROTOCOL_VERSION` (`atLeastProtocol`), leaving server
  connection states untouched. pi's `/mcp` awaits every startup connection before it
  answers, so registration and every successful gated reload first seed the snapshot from what pi was given
  (`McpSessionHost.loaded()` plus the servers extensions registered): each enabled one reads `starting`, a
  disabled one its disabled state through the same derivation, and the previous load's report never
  survives a reload. Then a capture starts; one begun before that (re)start is dropped (a per-session load
  epoch), so a stale report never replaces the seed. Refreshes also run at `agent_settled` and after a
  chat's own MCP login/logout/reconnect settles, including failures; status reads never invalidate
  themselves. The capture continues after a read caller's wait budget and publishes its eventual answer.
  At most one
  capture per session is in flight and a caller waits a bounded time. Each snapshot merges pi's report with
  configuration (`deriveMcpServerStatuses`: disabled by this chat / the project, pending approval, invalid
  config; the last report stands when pi did not answer), carries a per-session monotonic generation, and
  is published to the `mcp.status` channel. pi does not redact its status text (connection errors, HTTP
  error bodies, a stdio server's stderr tail), so every `detail` and `configError` passes the host's
  `redactMcpText` ([[submodule-server-agent-mcp]]) before it leaves the host. Configuration problems are
  reported, never dropped: every named entry keeps its summary (one that is not an object reads
  `server "<name>" must be an object`), and `listMcpServers` adds the two files' file-level problems
  (unparsable JSON, `mcpServers` not an object, a mistyped key; `summarizeMcpConfigErrors`, masked) as
  `configErrors` — pi's own report of them is the startup notice the host intercepts. Only a session whose
  `/mcp` belongs to `builtin:mcp` is queried; another owner makes `listMcpServers` report
  `handledElsewhere` (`by` = that extension's path, or `pi settings` for a live chat without `/mcp`), and
  the refresh after the reload that handed `/mcp` over retires that session's statuses and resource rows
  once (an empty `mcp.status` snapshot, one `session.resourcesChanged`). pi settings that turn the built-in
  off are known with no chat open: `listMcpServers` resolves them the way the exclusion loader does
  (`DefaultPackageManager` with the built-in's name, its `builtin:mcp` resource's `enabled`; missing
  packages are skipped, never installed) and reports `by: "pi settings (-builtin:mcp)"`. Whether an
  enabled non-built-in extension registers `/mcp` is not knowable without loading it, so a replacement is
  only seen through a live chat's owner. `listUserMcpServers` is the list with no workspace: it reads
  through `userMcpContext()` — pi's agent dir as cwd, untrusted, so only the global `mcp.json` and pi's
  global settings count, and no project policy — and consults no chat, so it carries no statuses and only
  `-builtin:mcp` in pi's global settings makes it `handledElsewhere`: a project's own settings or a
  replacing extension seen in one workspace's chat must not lock the servers every project shares.
- **Calls.** The per-session host extension ([[submodule-server-agent-mcp]]) asks on the call's card
  before any `mcp__*` call without `readOnlyHint` (Deny · Allow once · Allow in this chat · Always allow;
  anything but an affirmative answer blocks, and a user message answers it like any dialog). "Allow in
  this chat" is session memory; "Always allow" is a project grant written through the
  **`setMcpToolGrantWriter`** seam (host → `grantProjectMcpTool`; a failed write is logged and the call
  still runs) and read back through the policy resolver on every call. Its `tool_result` handler
  adds the bounded, base64-free `McpResultSummary` under `details.thinkrail` (`summarizeMcpResult`), and
  `readMcpToolOutput` serves a result's recorded full output (`mcp.readOutput`) from exactly its
  `fullOutputPath` (pi's owner-only temp file; at most 1 MiB, `truncated` beyond) — `unavailable` for a
  result that recorded none, `expired` once the file is gone. Settings' *Show log* reads `readMcpServerLog`
  ([[submodule-server-agent-mcp]]): pi appends what servers log (`notifications/message`) to one `mcp.log`
  per agent directory for every session, so a server's lines are picked by their entry head and masked.
- **Sign-in** (`mcpSignIn.ts`; pi ≥ 1.1.0 for cancellable sign-in, #10565). `startMcpProbe({ action:
  login | test | logout })` opens a short-lived, unregistered, in-memory pi session whose loader carries only
  `builtin:mcp` with the one server (forced enabled) and whose UI context is the probe's own, dispatches
  pi's `/mcp login|logout <name>` or headless `/mcp`, then emits `session_shutdown` (which also aborts a
  running sign-in) and disposes it. Frames ride the `provider.login` family with `target: { kind: "mcp" }`
  and `loginId` `mcplogin_*`, to the owning connection only (`setMcpLoginPublisher(push, ownerClientKey)`);
  replies and cancels from any other connection fail with `LOGIN_NOT_OWNER`. Pi's public `openUrl`
  callback supplies the `authUrl` frame directly, only for `https:` or loopback `http:` addresses; its redirect
  prompt becomes the paste-back `prompt` frame, and the outcome is derived from pi's captured
  notifications (signed in / failure text / cancelled), never from the command promise alone. pi's wait for
  the browser or the paste-back has no overall timeout, so every probe has a deadline (`PROBE_DEADLINE_MS`,
  10 minutes; `startMcpProbe`'s optional `deadlineMs` is the test seam, which the host never passes) after
  which it ends exactly like a cancel — `error` frame "Sign-in timed out.",
  `session_shutdown` (which closes pi's loopback listener), lock released once the session is closed — and
  the host cancels the probes a client owned when it reaps that client (`cancelMcpProbesOwnedBy`), so a
  reloaded page or a discarded tab never holds a server until restart. After a successful sign-in, the
  workspace's live chats (every workspace's for a probe started without one, which reads the global file
  through `userMcpContext()` and names no workspace in its pushes) that report the server as *needs
  sign-in* get `/mcp reconnect <name>` instead of waiting for their next turn. Test connection is HTTP-only (a stdio server is verified when a chat starts
  it) and reports *connected · N tools* or the reason; every `error` frame's message (pi's reason or
  notice) is redacted like a status detail. A live chat's own `/mcp login` keeps pi's rpc path:
  the sign-in address arrives as a transcript notice (never auto-opened; `openUrl` is a no-op on the host)
  next to pi's paste dialog. The probe's loader forces `builtin:mcp`, so the host starts no probe where
  `listMcpServers` reports `handledElsewhere` (`MCP_HANDLED_ELSEWHERE`, [[submodule-server-host]]).
- **One sign-in per server, whoever runs it.** pi keeps one client registration and pending PKCE state per
  server in the shared `mcp-auth.json`, so two concurrent flows for a server break each other. A probe
  holds the server's lock (`acquireMcpSignInLock`, [[submodule-server-agent-mcp]]) from its start until its
  session is closed and refuses with "already running" ("… in a chat" when a chat holds it); a live chat's
  `/mcp login|logout <name>` holds the same lock for the command's duration (the engine's wrapped `/mcp`)
  and, while anything else holds it, says so in the chat instead of starting pi's flow. A bare
  `/mcp login` / `/mcp logout` is not locked — the accepted gap: pi picks the server inside its handler
  (the only OAuth server, the only one needing sign-in, or the answer to its own picker), so there is no
  name to lock before its flow writes state; pi's status text and hint always name the server
  (`run /mcp login <name>`).

## Get right

- `prompt()` throws while a session is streaming → `promptSession` falls back to `steer()`.
- Errors arrive via the event stream + thrown methods, not a crash signal — wrap + forward.
- **A re-opened disk session is repaired before it is seeded** (`repairDanglingToolCalls` between
  `SessionManager.open` and `createAgentSession`) — never append to a session file behind a live
  `AgentSession`, its in-memory context would desync.
- **A live interactive call blocks only in its session-bound phase registry; restart state stays
  transcript-derived.** The registry is forgotten on disposal and never restored. Only a tool-executable
  dangling call of an enabled interactive tool is repaired to the pending marker before attach;
  `length`/`error`/`aborted` attempts are terminal. `assessRespondability` remains the one reply-validity
  authority; rejections fail the WS request loud.
- Share one **current** `ModelRuntime` for pre-session reads and new sessions. Every session receives and
  retains its generation as `createAgentSession`'s `modelRuntime`; give each its own `SessionManager` and
  `dispose()` it on removal. Old runtimes remain reachable only through old live sessions and become
  collectible with them; `AgentSession.reload()` is resource-only and never changes generations.
- **A `pi` `Model` must never cross the wire raw** — provider/extension configuration may carry secrets in
  `baseUrl`, headers, auth, or provider closures. Every model-bearing frame (`model.list`/`model.refresh`/`model.default`, the
  `session.create` result, `SessionSummary.model`) goes through `toWireModel` — the list paths share the
  one `readAvailableWireModels` read so the projection can't be bypassed by adding a caller; every inbound
  model ref (`session.create` /
  `session.setModel`) is **re-resolved** host-side by `{provider,id}` (`resolveWireModel`), never trusted.
  The wire type `WireModel = Pick<Model, id|name|provider|contextWindow|reasoning> + thinkingLevels +
  cost{input,output} + input + auth` is an
  **allowlist** — it fails closed, so a future `Model` field can't leak by default (a unit test pins the
  exact key set). `thinkingLevels` is a computed field: pi-ai's `getSupportedThinkingLevels(model)`
  mapped at the same choke point, so the effort picker renders pi's per-model support truth without the
  client re-deriving it. `cost` keeps only the two list prices (pi's `ModelCost` tiers and cache rates stay
  host-side) and `input` the modality list. **`auth`** is the per-provider connection kind projected onto
  each model (`providerAuth.ts` → `catalogProviderAuth`, from pi's synchronous `isUsingOAuth` /
  `getProviderAuthStatus` plus the generation's opaque Central ids) so the picker can say *plan* / *API key*
  / *env* / *JetBrains AI* without the `provider.status` refresh; `describeProviderAuth` is the one
  kind/detail mapping and `auth/providerStatus` reuses it, so the picker and Settings → Providers cannot
  disagree. `toWireModel(model, auth?)` takes the projection as a value: the catalog read computes it once
  per provider (`readAvailableWireModels`), the session result, summary and `setSessionModel` paths derive
  it from their own generation (`sessionWireModel`).
- A live slash-command list is derived from the **same three sources Pi's rpc mode uses**
  (`extensionRunner.getRegisteredCommands()` + `promptTemplates` + `resourceLoader.getSkills()`). The
  pre-session catalog maps only `resourceLoader.getSkills()` through the same skill→command helper and
  applies the **same project-trust gate**, so New Workspace preview and a real session cannot disagree
  except for the accepted base-branch/current-checkout timing difference.
- That skill→command helper (`toSkillCommands`) also reads each skill's ThinkRail frontmatter key
  `argument-completion` (pi ignores it) and sets `SlashCommandInfo.argumentCompletion` for a known
  kind (`pull-request`); the read is cached per file and modification time, and an unknown kind or an
  unreadable file simply omits it. Both catalogs therefore agree on which commands take a pull request.
- Dialog promises honor abort/timeout and are settled (+ dismissed in the UI) on session disposal — a
  bridged `uiContext` call must never hang.
- **Prompt-template `/name` expansion** — typed-through references like `/name args` in a prompt ride
  the agent's default `expandPromptTemplates: true` (no agent code change). It expands from the
  session's **create-time template snapshot** — a template saved mid-session is **NOT** seen by an
  already-open session's typed-through path (pi passes unknown `/name` text through verbatim). The
  composer's `/` menu path is always fresh via `template.list` (see `templates/SPEC.md` freshness rule).
