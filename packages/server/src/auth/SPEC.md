---
id: submodule-server-auth
type: submodule-design
status: active
title: auth — provider status + in-app login
parent: module-server
depends-on: [module-contracts, module-shared]
references: [submodule-server-agent, central-integration]
tags: [auth, pi]
---

## Responsibility

Everything about **model-provider credentials**: the read side the Welcome strip renders
(`provider.status`) and the write side that configures them from inside the app — OAuth sign-in,
interactive API-key entry (both over the **same login channel**, issue #97), and logout. All of it goes
through the shared `ModelRuntime` (pi's model/auth facade); we never parse `auth.json` / `models.json`
ourselves and never surface a credential value over the wire.

## Boundary

- **Owns:**
  - `providerStatus` — `getProviderStatus()` → the wire `ProviderStatusReport`: per-provider `configured`
    (pi's `hasAuth`-family truth, so env-var auth counts) + auth `kind` (oauth / api-key / env /
    other) + display name + the in-app-login capability flags **`canOAuth`/`canApiKey`**,
    configured-first. It **revalidates on every read through `agent`'s current runtime facade**: local
    config/auth availability refreshes with network disabled, so an external PI login becomes visible.
    Central is not inferred from model URLs: status combines `shared/jbcentral`'s executable/version/artifact
    postconditions and closed auth/proxy observations with the synchronizer's latest desired/applied generation.
    Watcher drift schedules a rebuild; status is `configuring` until the newest candidate applies or the
    bounded drain reports `load-failed`. Automatic retries retain that failure until a candidate applies;
    an explicit rebuild request starts a new `configuring` attempt. The cross-module bounded-exit
    obligation is owned by [[central-integration]] (Invariants).

    **The auth/proxy observation is cached, refreshed off the read path, and never polled.** A settled
    `supported` reading serves the cached result immediately and, past `JBCENTRAL_STATUS_TTL_MS`, starts one
    background `air status` probe; when either verdict changes it publishes the ordinary provider
    invalidation, so an open card converges without any client timer. Only positively observed negatives set
    wire flags: `signed-out` sets `signedOut`, while a stopped proxy sets `proxyStopped` only on configured
    status; unknown never does. A refused `air agents add pi`, a launched `air login`, and a Start proxy
    attempt drop the shared cache because each can make the observation stale. An out-of-band change inside
    the TTL window is deliberately served stale until the next read past it. The probe never runs mid-action
    or while a rebuild is outstanding, so it cannot delay a Connect or a candidate cutover.
    The report also carries `warnings`: pi's *global* `warnings.*` switches from `agent`'s
    `globalProviderWarnings()`. Today the only one is `anthropicExtraUsage`, which gates the sign-in
    dialog's notice.
    Assembly is a pure `buildProviderReport(sources)` over a narrow sources slice, unit-tested with
    fixture data; the kind/detail mapping itself is `agent`'s `describeProviderAuth`, shared with the
    catalog's per-model `WireModel.auth` projection so a provider row and a picker row never disagree. Its runtime reads are restricted to the generation's provider-id allowlist captured before
    the opaque Central extension loads (after invariant host registrations), plus any `custom-*` provider the
    runtime knows now that is not opaque, plus the generation's `extensionProviderIds` that are not opaque,
    minus any hidden provider (`isHiddenProvider`) (`statusProviderIds`), so a custom server saved after the generation started counts as connected without
    a host restart, and a provider a user's pi extension registered is an ordinary row (named by that
    extension) that counts as a model source for onboarding (#1351): providers Central *introduces*
    never become rows or cross the wire, and an id that is both Central and a user extension's stays
    Central. A built-in Central *replaces* (`anthropic`, `openai`, `google-vertex`
    in the real artifact) stays a row — the user must be able to see which providers reach them through
    JetBrains AI — and is reported as `kind: "central"` with no `detail`, decided purely by the id's membership
    in the generation's `opaqueProviderIds`; its `name` is the generation's pre-extension display name (pi
    composes `extension.name ?? base.name`, so a live read would hand an artifact-chosen string to the client),
    while `configured` and `canLogout` follow the ordinary reads and Central's `baseUrl`/`apiKey` are never read.
    - **OAuth-capable ids are first-class rows.** The id universe unions model-catalog providers,
      stored-credential providers (`listCredentials()`), **and** providers whose `Provider.auth.oauth`
      is present — an OAuth id can differ from any model-provider id (`openai-codex` ≠ `openai`), and a
      stored credential can outlive its models. `canOAuth` = the row's provider carries OAuth auth (so
      `provider.loginStart(row.id)` uses the credential id pi will actually store under); its row name
      prefers `auth.oauth.name` (more specific for oauth-only rows). `canApiKey` =
      **`Provider.auth.apiKey.login` exists** — pi's public api-key-login truth and *nothing else*
      (issue #97: the interactive login channel parks every prompt the provider asks, so multi-prompt
      creds — bedrock/vertex/azure — and OAuth+key providers — github-copilot — just work; the
      hand-maintained exclusion sets are gone; `openai-codex` reports `false` because pi's provider has
      no key auth, not because we said so). `canLogout` = the id has a stored
      **auth.json** credential (`credentialProviders`) — the only auth the host can remove; env / models.json-
      keyed auth report `false` (Sign-out would no-op, so the strip hides it). Central's own lifecycle is only
      the dedicated closed `jbcentral` status, never a row; the `central` kind on a replaced built-in is an
      identity fact, never inferred from model URLs or configuration.
  - `detectAccounts` — `provider.detect`'s onboarding hint: which **other local tools** are already signed in
    to a subscription a pi provider can sign in with, plus a plan label when the tool records one. Sources and
    their signed-in predicates (each verified against the tool's own code; relocation env vars honoured):
    Claude Code → `anthropic` (`CLAUDE_CODE_OAUTH_TOKEN`; else a `.credentials.json` `claudeAiOauth` with a
    refresh token and the `user:inference` scope; else, for the macOS Keychain sign-in, `oauthAccount` in the
    global config with a subscription `billingType` — a bare `oauthAccount` is also written by a Console
    API-key login, and `/logout` removes it; a lapsed or revoked Keychain token that was never logged out
    still reads as signed in, the one accepted false positive, since the Keychain itself is off limits); Codex → `openai`, falling back to legacy `openai-codex`
    (resolved `auth_mode` `chatgpt` + a refresh token — Codex's own legacy-mode resolution when the field is
    absent; keyring storage leaves no file and is not seen); Copilot editor plugins and the Copilot CLI →
    `github-copilot` (`github-copilot/{apps,hosts}.json` under an absolute `XDG_CONFIG_HOME`, else
    an absolute `LOCALAPPDATA` (else `~/AppData/Local`) on Windows, else `~/.config`; the CLI's commented `config.json` `loggedInUsers`); Kimi CLI
    → `kimi-coding` (`credentials/kimi-code.json` with a refresh token); Grok Build → `xai` (an `auth.json`
    scope other than the API-key one with a refresh token or an unexpired session). An expired access token
    with a live refresh token still counts. Gemini CLI and Meta Muse are out because pi has no matching OAuth
    provider or no verified file. Each signal names candidate providers; the first one the current runtime can
    OAuth-sign-in to is reported, and a provider is reported once (first source wins). The plan label is
    reported only when it is a known plan name (`plus`, `pro`, `max`, `team`, `business`, `enterprise`, `edu`,
    lower-cased) — anything else, `free` included, drops the badge but not the sign-in. Files are read only
    when regular and under 1 MiB (32 MiB for Claude Code's global config, which carries per-project history),
    BOM-tolerant; each source gets 1.5 s, so a hung mount reads as not signed in instead of stalling first run.
    The cap only stops waiting, so the I/O itself is bounded instead: the argument-less (host) call is
    single-flight, and a read still pending for a path is reused until it settles, so repeated detection over
    a hung mount never stacks file-system operations that would starve the host's shared fs thread pool;
    anything unreadable counts as not signed in. Never pi's
    `auth.json` (pi already reports that as configured) and never an OS keychain — a Keychain read raises a
    system access prompt. Detection **suggests, never borrows**: the user still signs in through pi's own
    flow, because reusing another tool's rotating refresh token would sign one of the two out. No credential
    value leaves the function; an API-key-only setup is not a sign-in.
  - `providerLogin` — the in-app credential **writes**, session-less (a login runs on the Welcome screen
    before any session exists), so a `loginId`-keyed sibling of `agent/webUiContext`:
    - `startLogin(providerId, type = "oauth")` → `{ loginId }` **synchronously** (it throws for a provider
      `agent` hides, see `isHiddenProvider`, which `provider.status` never lists); `runtime.login(id,
      type, interaction, piLoginOptions)` runs **detached** (a flow can take minutes — awaiting it would blow the client
      request timeout and block the WS pump). **One bridge, both auth types** (issue #97): `"oauth"` and
      `"api_key"` (the provider-owned interactive key entry — one secret prompt for most providers,
      multi-prompt for azure/vertex-style creds). `piLoginOptions` (agent barrel) supplies pi's stable
      installation `deviceId` from the global settings, which pi's openai "Sign in with ChatGPT" flow
      requires (it throws without one); like pi's CLI it is created on first use, never for other flows. pi's `AuthInteraction` is wired to `LoginFrame` pushes
      on the `provider.login` channel: `notify` `auth_url`→`authUrl`, `device_code`→`deviceCode`,
      `progress`/`info`→`progress` (info links appended as plain URLs); `prompt`
      `select`→a parked `select` frame, `text`/`secret`/`manual_code`→a parked `prompt` frame awaiting a
      reply (a `secret` prompt is flagged on the frame so the dialog masks the input). A prompt's own
      `signal` abort (pi cancelling the loser of its browser-vs-paste race) settles
      the parked input — identity-guarded so a late abort can't clear a newer parked prompt. pi persists
      the credential **and refreshes availability inside `login()`**, so success just pushes `success`;
      on throw, `error`. A successful `anthropic` login then calls `agent`'s `recheckAnthropicExtraUsage`,
      so live chats on Anthropic models get the extra-usage notice ([[submodule-server-agent]] Billing
      warnings).
    - `resolveLogin({ loginId, value })` — the browser's reply resolves the parked interaction.
    - `cancelLogin(loginId)` — aborts the signal **and** settles the parked input with `undefined` (which
      makes the awaiting `prompt` throw), because the signal alone won't stop a provider's
      browser/callback-server wait; `cancelAllLogins()` sweeps them on host `stop()`.
    - **A new `startLogin` supersedes** any unfinished login for the same provider: pi runs one
      credential operation per provider at a time, so a login abandoned at a prompt (tab closed or
      reloaded, never cancelled) would otherwise park every later attempt behind it on "Working…" until
      the host restarts. The superseded login is cancelled, reported through the optional
      `onSuperseded(loginId)` callback (the host drops its analytics entry), and gets a terminal `error`
      frame, so another client still showing it stops waiting; the web store never opens a dialog from a
      terminal frame for a login it does not hold.
    - `logoutProvider(id)` — `runtime.logout` (refreshes internally), then the `setLogoutPublisher` seam
      (a no-op by default) so the host can broadcast the change. (The old `setProviderApiKey` — a
      canned interaction answering exactly one secret prompt — is gone with `provider.setApiKey`: the
      dialog flow subsumes it and also serves multi-prompt providers.)
    - `setLoginPublisher(fn)` — the push seam (defaults to a no-op). Successful completion also supplies
      the generation that performed the login as separate host-only context; it is never part of `LoginPush`
      or serialized onto the wire.
  - `jbcentral` — the in-app **JetBrains AI** native flow. It composes `shared/jbcentral`'s host-local adapter
    and artifact watcher with `agent`'s candidate-generation seam; it never reaches manager internals. Host boot
    starts the watcher and requests one initial generation before model work. The artifact path is configured as
    the session-extension exclusion before that first generation; agent's Central-exclusion invariant
    ([[submodule-server-agent]]) then keeps it out of every chat, catalog and user-extension load, so it never
    yields an `extensionProviderIds` entry. A reviewed configured artifact is
    passed as an opaque extension path; absent or unsupported configuration produces a plain runtime. If the
    Central candidate fails at initial boot, auth records `load-failed` and asks agent for a plain runtime so
    the UI and unrelated providers remain usable; failure of that plain runtime still fails startup.

    Connect performs the minimum-version preflight, runs `air agents add pi`, validates artifact existence, and
    awaits the same rebuild path the watcher uses. Disconnect runs `air agents remove pi` and validates absence
    when the artifact exists; an already-absent artifact is the complete postcondition and rebuilds plain PI
    directly even if Central itself is now absent/unsupported (so Retry can repair a failed plain candidate).
    Login launches `air login` after the version preflight and drops the cached status
    observation, since the user is about to change it out of band; the launch is only reported as successful once
    the child has survived its grace period, so a login that cannot start surfaces as a failure with the host command as
    the fallback rather than as an invitation to finish in a browser that never opened.
    Update invokes `air update --install` and rechecks status. Start proxy invokes
    `air gateway start --ensure-updated`, invalidates the shared status observation, and validates that a
    fresh probe no longer positively reports stopped; it does not rebuild or reattach a PI runtime. Every
    action uses the resolved absolute executable. No action edits prior model configuration, preflights live
    chat models, compensates, or rolls back Central's global state.

    `getJbcentralQuota({ maxAgeMs, force })` is the separate quota coordinator. It admits reads only while
    the current lifecycle satisfies the card's Connected predicate, then wraps `shared`'s numeric-only read
    in one process-global, memory-only cache and single-flight. An ordinary read reuses the latest completed
    attempt younger than `maxAgeMs`; force bypasses age but still joins an in-flight read. Failure returns
    the last successful numbers as `stale`, or closed `unavailable` before any success. Lifecycle change
    clears both freshness and the old successful fallback, so another account can never inherit it; a read
    after that edge waits out but never joins/returns an in-flight task from the prior generation. Values
    never persist. The caller supplies the settings-derived age, so auth does
    not import the settings sibling.

    Watcher events coalesce for 75 ms from the first unsettled request; later events cannot postpone that
    deadline. Each rebuild re-inspects the latest version + artifact postcondition. A monotonic request
    sequence prevents an older candidate from activating after a newer file event. One unsettled batch
    allows at most three candidate preparations: if the last candidate is also superseded, auth fails the
    latest requested sequence and its waiters with `candidate-failed`, retaining the current runtime, then
    schedules a fresh bounded batch so a quiet tail can recover without another file event. A stable candidate
    that fails to load does not schedule itself again. This bounds retries independently of event rate without
    activating stale candidates or preparing concurrently.
    On success, auth activates the candidate for provider/model reads and future sessions, clears
    `load-failed`, and publishes model/provider invalidation. Existing live sessions deliberately retain the
    runtime they were created with—including a Central-backed session after global Disconnect—until that
    session is disposed or the host restarts. They are never drained or reattached.

    A candidate failure retains the current runtime and reports `load-failed`; it never seals unrelated model
    actions. Retry, a later file event, or Disconnect requests another rebuild. Automatic retries preserve
    the visible failure until activation, while an explicit rebuild request clears it. A failed status's
    `configured` field still follows the current inspection so Retry chooses the current artifact
    postcondition, including during an automatic retry. One process-wide single-flight
    serializes CLI actions, while candidate requests coalesce to the newest observed artifact state. Status and
    action results use only the closed contracts taxonomy—never child output, extension contents, diagnostics,
    proxy data, raw models, or arbitrary thrown messages.
- **Public surface (barrel):** `getProviderStatus`, `buildProviderReport` (+ `ProviderStatusSources`);
  `detectAccounts`;
  `startLogin`, `resolveLogin`, `cancelLogin`, `cancelAllLogins`, `logoutProvider`,
  `setLoginPublisher`, `setLogoutPublisher`; `initializeJbcentralRuntime`, `stopJbcentralRuntime`, `getJbcentralStatus`,
  `getJbcentralQuota`, `connectJbcentral`, `disconnectJbcentral`, `startProxyJbcentral`,
  `updateJbcentral`, `jbcentralLogin`, the successful-action /
  runtime-changed publisher seams, and the explicit `resetJbcentralStateForTests` lifecycle seam used by
  sibling host tests.
- **Allowed deps:** `contracts` (wire types); `@earendil-works/pi-schema` (`detectAccounts` checks each tool's config file once; a wrong-type field reads as not signed in); `shared/jbcentral`; the **`agent` barrel** for the current
  runtime/auth facade plus candidate prepare/activate; `@earendil-works/pi-ai` (auth interaction **types** only).
- **Forbidden:** reaching into `agent` internals (runtime and generation changes only through its barrel); importing `host`,
  `settings`, or any other sibling; deep-importing pi's TUI (`modes/interactive/*`) for its private provider constants;
  ever putting a credential **value** on the wire.

## Get right

- **`loginStart` must not `await` the flow** — return the handle, run `login()` detached.
- **Pre-session runtime/auth reads and writes capture the current generation.** Pi's login/logout synchronizes
  the captured runtime locally; live sessions keep their own generation. Artifact drift builds and atomically
  activates a new current generation without mutating either the candidate or existing sessions in place.
- **API keys persist only through `login(id, "api_key", interaction)`** — `setRuntimeApiKey` is a
  session-lifetime overlay and would silently drop the key on host restart. The interaction is the real
  dialog bridge, never a canned auto-answer (a canned one can only serve single-prompt providers).
- **Cancel settles the parked promise**, not just `abort()`.
- Frames **accumulate** client-side (the `authUrl` + paste-`prompt` race), so a terminal `success`/`error`
  is what closes a flow — `terminate()` guarantees exactly one terminal outcome per `loginId`.

## Consumed by

`host` (wires all `provider.*` handlers + the `provider.login` channel publish and stops the Central watcher);
`agent` does **not** depend on `auth` (the edge is one-way: `auth` → `agent` through the current-runtime and
candidate-generation seams).
