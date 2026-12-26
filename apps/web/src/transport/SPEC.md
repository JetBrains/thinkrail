---
id: submodule-web-transport
type: submodule-design
status: active
title: transport — WS client to the host
parent: module-web
depends-on: [module-contracts]
---

## Responsibility

The single WebSocket client to the host, its app-wide singleton, and the ordered delivery boundary that
batches high-frequency Pi events without allowing later wire messages to overtake them.

## Boundary

- **Owns:** `transport.ts` (`WsTransport`: id-correlated `request` — replies time out after 60s unless the
  caller raises `timeoutMs`, which a request the host answers *only once a human has* must do (an open
  folder dialog: a fired timeout also drops the reply that follows it) —, the **`?client=` page identity** and
  **`?protocol=` current wire version** it appends to the socket URL (the identity is minted lazily and *not*
  via the secure-context-only `crypto.randomUUID`, so a plain-http remote origin still boots; it spans
  reconnects but not reloads, correlating replayed requests and terminal stream routing while host-owned PTY
  tabs/shells survive and a reloaded page takes them over by durable `tabKey`; the version lets a newer host
  avoid claiming an addressed feature for an independently shipped older client that cannot render it), **reconnect-safe unresolved requests** — a
  frame that was in flight when its socket died returns to the queue and is replayed under the same request id,
  while the host deduplicates `(clientKey, requestId)`, so an accepted mutation cannot become a false failure or
  execute twice; `leave()` ends the connection for good and lists the chat messages among them, when each was sent, and the text an interrupt's abort still holds back (`message`), which a page that must load again
  puts back in their message boxes ([[submodule-web-access]] § Boot) —, the **frame cap** (a request whose frame exceeds `WS_MAX_FRAME_BYTES` in UTF-8 bytes is
  rejected with a `RequestError` coded `FRAME_TOO_LARGE` before it enters `pending`: the host would close
  the socket on it, taking every open request along, and replay would resend it on every reconnect — #671;
  a frame at most a third of the cap in UTF-16 code units is never encoded to measure it), the two frames that are this side's half of that bargain — **`{ ack: [id] }` receipts**
  (every response read is acknowledged, batched on a microtask; until one arrives the host must assume the reply
  died with the socket and keep it replayable; a sent request whose own deadline fires while connected is acknowledged
  too, which tells the host to abandon it rather than hold its slot for a reply nobody awaits — offline, the next
  `resume` already omits it, so nothing is queued during an outage) and the **`{ resume: [ids] }` reconciliation** sent on every
  (re)connect *before* the replays (the complete still-unresolved set, so the host releases everything else).
  Receipts are deliberately best-effort and never retransmitted — one can die in a socket buffer exactly like a
  response can, and the request it named is already gone from `pending`, so nothing would replay or re-ack it;
  `resume` repairs them all at once by restating the truth rather than confirming the confirmations —, channel
  `subscribe` with last-value replay for snapshots; append-only terminal data and the one-shot terminal
  exit/detach + session-creation/deletion + `provider.changed` invalidation + addressed `feedback.interview`, `feedback.githubStar`
  and `search.textResults` channels, plus scoped `session.resourcesChanged` invalidations and per-session `mcp.status` snapshots, are never cached or replayed to late
  subscribers. Resource metadata hydration belongs to the mounted chat integration, not replayed
  invalidation payloads. **Reconnect backoff** (`reconnectDelay`) starts at 0.5 s, doubles to a 10 s cap,
  and resets only after a connection that stayed open for 5 s. Resetting on every successful open let a
  socket that the host closed seconds after each welcome reconnect at 0.5 s for hours: that was the >16 MiB
  reply loop the host SPEC's outbound-limit bullet records. Any future loop of that shape now degrades to one
  attempt per 10 s, while a stable connection that drops still retries at once. **Silent death**
  (`connectionWatch.ts`, § Get right) ends a connection whose socket never closes;
  `inferUrl` defaults to
  same-origin; **`httpBase()`** derives the host's HTTP origin
  from the WS `url` — for building host HTTP URLs like the `/files/<workspaceId>/<path>` worktree-file
  endpoint the markdown viewer points relative `<img>`s at, targeting the same host the transport dials); `piEventBatcher.ts`
  (the browser-side bounded queue for consecutive `pi.event` frames: exact arrival order, no dropped events,
  one atomic delivery at roughly 30 Hz, a 128-event forced-flush ceiling, and `flush`/`dispose` lifecycle);
  `wireTransport.ts` (`initTransport`/
  `getTransport` singleton; routes `server.welcome`, **`host.updateAvailable`**, **`project.updated`**, `pi.event`, `pi.extensionUi`,
  **`session.created`**, **`session.deleted`**, **`provider.changed`**, addressed **`feedback.interview`** and **`feedback.githubStar`**, **the
  `workspace.created`/`updated`/`removed` lifecycle trio, the `workspace.creationChanged`/`creationRemoved`
  pair, and `workspace.fsChanged`** into the store — and
  folds every connection transition through
  `setStatus`, whose connected generation gives active-workspace hydration a distinct trigger on every
  reconnect; the complete welcome (protocol + open/recent project views + optional config) via the atomic
  `installWelcomeSnapshot`, whose separate `welcomeGeneration` is the cold-navigation readiness edge; after
  every welcome it re-reads each project whose workspace list this surface already holds with
  `includeDiffStats: false`, generation-fencing the result, folding already-known rows through
  `updateWorkspace`, and retiring through `retireWorkspace` (the live `workspace.removed` path, including
  its MCP login cancellation) each row it held when the read was sent that the reply no longer lists and
  the store still holds, so a pushed full workspace snapshot or
  removal missed while disconnected (including a rename) cannot stay stale; rows that arrived after the
  read was sent are never retired by it, and it adds no rows (creation stays with the push and backfill) — except to the Chats
  container, whose list is its membership: a chat it lists that this surface does not hold is added
  through `addWorkspace`, the `workspace.created` path (which refuses an id this surface saw removed), so
  a chat another window started while this one was away appears;
  on a v104+ host it also re-reads `workspace.listCreations` (older hosts install an empty set), first
  re-listing the watched creation's project when the creation is gone, so a create that finished while
  disconnected lands on its workspace instead of racing the list refresh;
  the full host-update lifecycle snapshot via `applyHostUpdate`, project snapshots via
  `applyProjectUpdated`, consecutive `pi.event` frames through the batcher into one
  `handlePiEvents(payloads)` store commit, `pi.extensionUi` via `applyExtUi(request)`,
  `workspace.created` via `addWorkspace(workspace)`, `workspace.updated` via `updateWorkspace(workspace)`,
  `workspace.removed` via `retireWorkspace(projectId, id)` (`applyWorkspaceRemoved` plus login cancellation), `session.created` via `noteClosedChats`
  (peer-created domain state enters history only, never local placement), `session.deleted` via the idempotent
  `deleteChat(workspaceId, sessionId)` tombstone fold (an online fast path; because this event channel is
  deliberately not replayed, workbench hydration repairs any deletion missed while disconnected from the next
  authoritative `session.list`), `provider.changed` via the atomic store invalidation
  `noteProviderChanged()` plus a `model.list` re-read installed through the store's monotonic provider-version
  guard (the model-catalog hook uses the same guarded write for every list/refresh, so an older reply cannot
  restore a removed generation's models; provider settings observes the same version and re-reads
  `provider.status`), each valid `server.welcome` first clearing any popup projection left by a host restart,
  then `feedback.interview` via the idempotent `showSurveyInvitation()`, only from a v97+ host (an older host
  still sends the retired interview invitation on that channel) — the shell holds the invitation
  behind onboarding and the consent dialog, and additional analytics may be off (a surviving host claim
  re-delivers the addressed event immediately after welcome). `feedback.githubStar` raises one info toast (`githubStar.ts`: 60 s,
  a "View on GitHub" action opening `REPO_URL`, labelled `| ☆ 7.1k` with the host-read star count formatted like the
  website, plain when the payload has none); the host decides when, reads the count and sends it once, so the client
  keeps no count or gate of its own and never contacts GitHub. `loadInAppSurvey()` installs `feedback.survey` (asked in `currentLocale()`, so PostHog's
  translation for the UI language is shown when it has one; a language switch applies on the next load)
  into the store after welcome, when Settings opens, when the survey window opens, and after a
  `SURVEY_CHANGED` refusal; it never rejects, and a stale reply is dropped by generation, so
  `forgetInAppSurvey()` after a successful Send cannot be undone by a load still in flight,
  `workspace.fsChanged` via `noteFsChanged(payload)`, **`mcp.status`** via the generation-guarded
  `applyMcpStatus(snapshot)`, and **`settings.changed`** via `applyConfig(config)` — the post-startup server-synced app config broadcast;
  welcome config lands in the atomic install above.

  **Session state hydrates on every supported welcome.** `session.stateList` is tokenized by connection
  generation and buffers `session.state` pushes until the complete snapshot returns, folds those full-record
  replacements over their snapshot rows in arrival order, then installs the resulting authoritative map once.
  A record is installed whole — its `title` and `firstPrompt` travel with it — so a chat's name needs no
  parallel title sync: a rename republishes the record, and a missed one is repaired by the next snapshot.
  Current-generation failures retain the previous map while retrying with capped backoff; overflowing the
  bounded push buffer restarts the complete read instead of growing without limit, while stale-generation
  outcomes discard their buffers. Pending dialog records replay their exact request, and adding/opening a
  workspace restarts the generation-guarded complete read so pre-existing disk sessions are included.
  Unsupported hosts clear the map. The old `session.activityList` tombstone
  is never requested by this client. Before `WsTransport` dispatches a state push, any queued Pi events flush
  synchronously, so the runtime transcript/render state precedes the host state that refers to it;
  connection-status transitions keep the same barrier.
  This dispatch barrier preserves cross-message order and the store's transcript-revision fence while still
  collapsing consecutive stream frames. All subscriptions happen once at init, never in component effects);
  `errorText.ts` (**`errorText(err, fallback?)`** — normalizes a rejected `request` (the host's error
  string / a timeout / a thrown non-Error) into a short, display-ready line for an error turn/notice. A
  coded error whose `errorDetail` `(code, reason)` is in its static table renders `t(key, params)` in the
  current language; anything else — an unknown reason, no detail, an uncoded error — keeps the host's
  message. The table is typed from `WsErrorReasons`, so every reason the host can send needs a key, and its
  literal keys keep `check:i18n`'s reference scan complete);
  `requestError.ts` (**`RequestError`** + **`wsErrorCode(err)`** / module-internal `wsErrorDetail(err)` — a
  rejection that carries the host's named `WsResponse.errorCode` and optional `errorDetail`. A coded
  response rejects with a `RequestError`, a request that outlives its
  `timeoutMs` with a **`RequestTimeoutError`** (its `sent` tells whether it ever left the page; a sent request may still finish on the host — a long install dialog says
  "check the list" rather than "nothing happened"), a frame over the cap with a `RequestError` coded
  `FRAME_TOO_LARGE` that this side names itself, and an unnamed host error with a plain `Error`, so *having*
  a code is exactly how a caller tells "this specific failure" from "the read failed"). A welcome to an admin
  connection (`selectHostAdmin`, v149) fetches `access.state` into the store, and `access.changed` replaces
  it on every push. An
  `ACCESS_DENIED` reply carries the localized "You don't have access to do this" (`access.denied`), and a
  `COMMAND_NEEDS_OWNER` one `access.commandNeedsOwner`, as its
  message instead of the host's English, so every surface that shows a failure words a refusal the same; `skillLoad.ts` (the one app-integration coordinator for session
  resource loads: single-flight `workspace.watchReady` per workspace (skipped for a connection that may not read it); unless the watcher was already known
  ready, fold the conservative `skillChange: "unknown"` wildcard locally as a replay-safe fallback; capture
  the store tick only afterward. Its narrow `prewarmWorkspaceSkillLoad` entry lets a workspace navigator start
  that same preparation before selection without duplicating readiness/fallback policy; failures remain
  retryable by the eventual load. A prewarm preparation is flagged on the wire (`prewarm: true` — the host
  keeps prewarm-only watchers in a bounded, evictable pool) and **never becomes a real load's baseline**:
  the first real load always runs its own real-flagged preparation — answered instantly while the watcher is
  still warm, and re-creating/promoting it (fresh conservative nudge included) when it was evicted — so an
  evicted prewarm can never leave a session on a stale freshness baseline, while prewarms freely ride any
  in-flight preparation and a settled prewarm re-issues (re-warming an evicted watcher on project
  re-selection stays cheap). The `session.create` / `session.reloadResources` wrappers issue their load only
  after that preparation, so no call site can accidentally reverse readiness and baseline ordering. The
  `session.getMessages` wrapper is a transcript read and never waits for readiness (a fresh watcher's ~750ms
  startup would otherwise delay every cold restore): the host answers it with a live summary, whose callers
  discard the baseline, so it sends the same real preparation without awaiting it (the read still starts and
  promotes the watcher; a failure stays retryable by the next load) and reports the tick captured before the
  read — conservative should a disk-only summary ever arrive. It also rejects unless the returned summary
  exactly matches both requested workspace and session, making that untrusted-response identity check one
  shared installation boundary rather than a caller convention).
- **`mcp.ts`** is the one MCP read path shared by Settings and the chat Resources view:
  **`requestMcpList(method, params)`** serializes `mcp.list` and every list-returning mutation per workspace
  and connection generation, including installation through `installMcpList` before dispatching the next
  request. This prevents an older list or mutation reply from overwriting newer configuration or live-chat
  membership. Only a plain read at the queue's tail is shared: a read requested after a queued mutation
  must wait for that mutation and issue a fresh read, never reuse a pre-mutation read. A read passed
  `{ fresh: true }` (both functions take it) follows a write this queue never saw — a pi settings switch,
  an OAuth sign-out — so it never shares a read already sent; it shares a read still queued, which is
  sent after that write, so repeated Retries collapse into one queued read; later plain reads share the
  fresh one; `watchMcpWorkspace(workspaceId, onRead, { fresh })` passes it to its reads. Mutations are never
  shared. The store's `selectMcpRead` installation token is captured at actual dispatch, not enqueue time,
  preserving authoritative session omission while retaining pushes that arrive during the request. Queued
  requests recheck MCP availability, workspace removal and their captured connection generation before
  dispatch; stale queued work rejects without sending, and already-dispatched replies retain the store's
  connection and deletion fences. A new connection starts independently of an older generation's tail,
  workspaces do not block one another, and failed requests reject their callers without poisoning the queue
  or preventing a retry. This queue is transient transport coordination, not a second state owner.
  A request without a workspace never takes this path (it rejects unsent): the user-level servers a host at
  `MCP_USER_SERVERS_PROTOCOL_VERSION` manages with no workspace open (**`supportsUserMcp`**) go through
  **`requestUserMcpList(method, params)`** — `mcp.list`, user-scope `add` / `update` / `remove` and
  `mcp.setUserServer`, typed to carry no `workspaceId` — serialized on its own tail by the same rules and
  connection fence, but returning the result to its caller only: it never installs into
  `mcpByWorkspace`, whose projections are per-workspace chat status a user list must not leak into, and
  never waits on or blocks a workspace's tail.
  **`watchMcpWorkspace(workspaceId, onRead?)`** reads once and then re-reads with bounded backoff
  (`MCP_STARTING_POLL_MS`: 1 → 13 s, six attempts per streak) only while a live chat of that workspace
  still reports a server `starting`. **`watchMcpChatReload(workspaceId)`** spends the same schedule while
  MCP Settings waits for a live chat to reload into `/mcp` after pi's MCP client is switched on: fresh
  reads, and the budget restarts (re-reading at once, or right after a read in flight) when the set of
  chats holding MCP status in `mcpByWorkspace` changes — a chat joins it only once it owns MCP, which a
  reload announces with its first status — or when `session.resourcesChanged` names a chat outside that
  set, as its disposal does. Neither is a signal a list probe sustains: a probe republishes status only
  for chats already in the set, and retires a chat that lost MCP once. The host's `mcpSessions.capture` continues after its caller times out and eventually publishes
  the settled status, including a connected edge; the bounded browser poll remains a refresh helper, not
  the sole completion path. The streak budget resets once nothing is starting; disposal cancels the timer
  and suppresses late watcher callbacks. Independent watchers share reads only under the tail rule above.
Workspace removal, live or reconciled on reconnect, cancels its active MCP login through
`provider.loginCancel` after retiring the local modal. Late login frames for tombstoned workspaces are cancelled instead of installed; the MCP start
response path does the same if removal preceded its acknowledgement. Cancellation is best-effort over
the existing reconnect-safe request transport; the host's bounded probe lifetime remains the final cleanup.
**Client error reports** (`errorReports.ts`): `installClientErrorReporting()` listens for window `error` /
`unhandledrejection`, and `reportClientError(clientErrorReport(kind, error, boundary?))` forwards the raw
class and the stack with the message cut out of it (a V8 stack header repeats the message, and its lines
can look like frames) over fire-and-forget `client.reportError` — only to a host with
`CLIENT_ERROR_REPORT_PROTOCOL_VERSION` (v90); reports raised before the welcome wait for it (≤ 10 queued), and a
page sends at most 50. Each report carries the PostHog chunk ids (≤ 20) that the release build's
injected `_posthogChunkIds` registry assigns to URLs in its own stack, so uploaded maps resolve its frames.
The browser's ResizeObserver loop notice (an `error` event with no error object and a `ResizeObserver loop`
message) is not reported: it is not an exception and carries no stack, and the transcript raises it on most
streaming frames (*Streaming response movement*, [[submodule-web-chat]]). Reporting it spent the page's
budget within seconds, and each response flushed the pending pi-event batch early, doubling transcript
renders and saturating a throttled main thread (#1668).
The browser never scrubs or holds a vendor client: the host is the only sanitizer.
`main.tsx` installs the listeners and injects the forwarder into `components`' error-boundary seam.

- **Public surface (barrel):** `initTransport`, `getTransport`, `prewarmWorkspaceSkillLoad`, the three
  skill-load-safe session request wrappers, `errorText`, `RequestError`, `RequestTimeoutError`, `wsErrorCode`, `requestMcpList`,
  `requestUserMcpList` + `UserMcpListMethod`, `supportsUserMcp` (v125), `watchMcpWorkspace`,
  `watchMcpChatReload`, `ConnectionStatus`,
  `TransportOptions`, `runHostUpdate`, `supportsHostUpdateRun`, `supportsPlanReview`,
  `supportsPlanSummaryGeneration`, `supportsChangeMutations`, `supportsRichAnchors`, `supportsTurnChanges`,
  `supportsUserThemes`, `supportsFonts`, `supportsExtensionSettings`, `supportsKeybindings`,
  `updateKeybindings`, `supportsExtensionQuery`, `supportsSpeech`, `openSpeechSocket`,
  `hostUrl`, `uploadUserFont`, `supportsChatAttachments`, `uploadPromptFiles`, `attachmentFailureText`,
  `supportsToolResponses`, `respondToTool`,
  `supportsTextSearch` (v112 — Find in Files asks `search.text` and listens on `search.textResults` only of a
  host that serves them; against an older host the palette hides the command and the window opened by the
  chord says the host needs an update),
  `installClientErrorReporting`, `reportClientError`, `clientErrorReport`. `respondToTool(sessionId,
  toolCallId, response)` is the one place a tool response leaves the client (chat and plan page both use
  it): it sends `session.respondToTool` to a v93+ host and the retired `session.answerQuestion` below
  (`supportsToolResponses`), for one compatibility window — [[module-contracts]]. `runHostUpdate` is the typed empty host action
  and `supportsHostUpdateRun` lets `Shell` inject it only for protocol v70+; `supportsUserThemes` (v92) is
  exported because `Shell` must drop user themes (cached or from an earlier host) once a host that cannot
  serve theme files has welcomed it; `supportsFonts` (v102) gates the same way for the font settings and the
  custom-font snapshot (`fonts.list`, refreshed on every welcome and `fonts.changed`). There are two binary
  uploads, each a `PUT` of the raw file under its route's guard header ([[submodule-server-host]]):
  `uploadUserFont` to `/fonts/`, answered by that file's `UserFontFile` entry, and
  `uploadPromptFiles(workspaceId | null, files, { signal?, onCopied? })`, which hands a prompt's file
  attachments to the host in order (`CHAT_ATTACHMENTS_PROTOCOL_VERSION`, v129, gated by
  `supportsChatAttachments`): picked bytes to `/attachments/`, a pasted local path through
  `attachments.copyLocal`. It reports each written path through `onCopied`, reuses a file's `copied` path
  instead of sending it again (a retry after a partial failure makes no `name-2.ext`), stops between files
  and aborts the `fetch` on `signal`. A socket request can't be withdrawn, so on `signal` the
  `copyLocal` wait ends at once while the host's copy runs on: its late answer still reports the path
  (and a blob answer read before the abort reports too), and a retry of that file meanwhile joins the
  running copy (keyed by workspace and file id) instead of starting another. It answers the paths or throws `AttachmentUploadError` — a host
  refusal code, a non-JSON answer's HTTP status, an unreachable host or a failed socket request — which
  `attachmentFailureText` words from the catalog, always naming the file — while `hostUrl` resolves a host-relative path
  (custom face URLs, and chat image references through `chat`'s `ChatMediaContext`) against the endpoint; `supportsExtensionSettings` (v105) lets `ExtensionsSettings`
  offer per-extension setting switches only to a host that stores `extensionSettings`;
  `supportsKeybindings` (`KEYBINDINGS_PROTOCOL_VERSION`, v123) gates the user's keybindings both ways —
  `shell` ignores stored overrides below it — and `updateKeybindings(map)` is the one write: it resolves
  `false` without sending to an older host (which would reject the unknown key), else sends the whole map as
  one `settings.update { keybindings }` and resolves `true` once accepted, the store converging on the
  `settings.changed` broadcast (no optimistic write); a host refusal rejects (`KEYBINDINGS_INVALID`); `supportsExtensionQuery` (v130) lets the shell's extension
  panel body show its placeholder, and its `PanelHost` refuse a query locally, against a host without
  `extension.query`.
  `refreshExtensionCatalog(connectionGeneration?)` is the one `extension.list` path: every welcome from a
  host at `INSTALLED_EXTENSIONS_PROTOCOL_VERSION` (v131) or newer, every `extensions.changed` push, and each
  mount of the Extensions page (any host from v82, as before) call it; the latest request wins and only a
  response for the current connection generation installs the store's `extensionCatalog` (a failure
  installs `failed`). An older host is never asked at welcome, so its traffic is unchanged. `openSpeechSocket()`
  opens the dictation side socket (`/speech?protocol=`) on the same endpoint for [[submodule-web-speech]].
  It carries binary audio and never a request. `server.welcome`'s `speech` seed and every `speech.changed`
  push install the store's `speech` status whole; `supportsSpeech` (v107) gates the same way.
  `supportsPlanReview` is exported
  because a sibling panel (`PlanPane`) gates the plan-review UI on it — an older host serves no
  `todo.startReview`/`reviewAll`, so the client must not offer them; `supportsPlanSummaryGeneration` (v69) is
  exported because `chat/useChatTodos` gates the auto-summary `todo.generateSummary` request on it — an older
  host has no such method; `supportsChangeMutations` is exported because `DiffPane` must withhold every
  `change.*` affordance before that protocol lands; `supportsRichAnchors` (`REVIEW_RICH_ANCHORS_PROTOCOL_VERSION`)
  is exported because `panels/useReviewCommenting` refuses to send a `region`/`structural` draft to a host
  that predates them — such a host stores the selector unvalidated and re-anchors it as if it were text, so
  the comment would survive but mean something else; the refusal is a plain error toast at the one place
  drafts become `review.commentAdd` requests, and line/whole-file drafts are unaffected;
  `supportsTurnChanges` (`TURN_CHANGES_PROTOCOL_VERSION`, v80) is exported because `panels/useWorkspaceTurns`
  must not issue `workspace.turns` to a host that has no such method — without it the Changes scope menu
  simply shows no agent turns. The transport also subscribes to `turn.changed` and folds each recorded run
  into `store.turnsByWorkspace` through `applyTurnChanged`. The byte-only
  resource shape needs no gate: a host older than `RESOURCE_META_PROTOCOL_VERSION` answers `fs.readFile`
  and `git.diffFile` without `meta`, which the panes read as "text" — exactly the surface that host's own
  client showed — and `/blob` is only ever addressed for a side the host itself reported as byte-only.
- **Allowed deps:** `contracts` (method maps, `WS_CHANNELS`, `WS_MAX_FRAME_BYTES`, `Project` for welcome + `project.updated`, `SessionEventPayload`
  for `pi.event`, `ExtUiRequest` for `pi.extensionUi`, `Workspace` for `workspace.created`/`updated`,
  `WorkspaceRemoved` for `workspace.removed`, `SessionCreatedPayload` for `session.created`,
  `SessionDeletedPayload` for `session.deleted`,
  `HOST_UPDATE_RUN_PROTOCOL_VERSION` + `Ack` + the typed `host.update` method for the CLI-host update action,
  `PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION` for the `supportsPlanReview` gate,
  `CHANGE_MUTATIONS_PROTOCOL_VERSION` for the diff-mutation gate, `REVIEW_RICH_ANCHORS_PROTOCOL_VERSION`
  for the rich-anchor authoring gate, `CLIENT_ERROR_REPORT_PROTOCOL_VERSION` + `ClientErrorReport` for
  `client.reportError`, `provider.changed`, the empty
  addressed `feedback.interview` invitation, `HostUpdateNotice` for `server.welcome` +
  `host.updateAvailable`,
  `WorkspaceFsChangedPayload` for `workspace.fsChanged`, and `AppConfig` for `server.welcome`'s config +
  `settings.changed`); `store`
  (welcome + event routing — a runtime edge owned by the parent graph); `lib` (plain-HTTP-safe random page
  identity); `@thinkrail/locales` (user-visible request-failure messages); the browser `WebSocket`.
- **Forbidden:** `server`/`shared`/any `pi` package; importing `panels`/`shell`; or requesting, subscribing to, or folding current-layout state. Browser layout persistence uses only `httpBase()` as part of its frontend-local storage identity; native stable persistence has no transport edge.

## Get right

- **Bound admission without blocking control replies.** A transport sends at most 256 ordinary
  unresolved requests and 32 control requests at once, below the host's 512 live replay entries. Stop,
  terminal input/resize/close, provider login replies/cancellation, clone and speech-install
  cancellation, and tool/dialog replies use the separate control window. They may pass queued reads
  the transport lists explicitly — project, session and workspace snapshots, transcripts, git reads,
  and worktree file and directory reads, the methods a refresh burst consists of. Any other unsent method forms a FIFO barrier for later work until it is
  sent or expires; unknown methods are barriers too. In particular, cancellation must not overtake
  clone initiation, and Stop must not overtake a follow-up or steering request that could restart work.
  A full control window also preserves that ordering for later ordinary requests.
  A reply or deadline releases the local slot, and its
  receipt is sent before replacement work. The original caller deadline includes queue time: an
  unsent request that expires is removed without execution or a receipt. Admission checks the original
  monotonic deadline even when its timer callback is delayed. Reconnect first removes expired unsent
  work, reconciles the remaining unresolved set, replays admitted frames under their original IDs,
  then admits queued work within the same windows. Receipts and reconciliation themselves never need
  an admission slot.
  The host's retention, deduplication, and 2048 tracked-entry ceiling remain authoritative: repeatedly
  abandoned handlers can still reach that ceiling, and admission is not a cancellation mechanism.
- **A connection that went silent is replaced.** A network that drops everything (a stopped VPN, a laptop that
  slept, a phone that changed networks) sends no close, and the page used to say Connected for minutes. When the
  welcome offers `pings` ([[module-contracts]]) and nothing arrived for 25 s, the page sends one `ping`; with
  still nothing after 20 s it shows the lost connection and reconnects, so in at most 45 s, inside the 60 s a
  message waits. The same 20 s bound the opening of a socket and
  the wait for the first message on it (a team gateway accepts a page before it reaches that person's host); a
  welcome announced as large gets the longer wait below, behind a channel too. Rules of the watch:
  - Anything that arrives counts, so a busy connection is never asked, and an idle one costs two tiny frames in 25 s.
  - Before a large message the host says its size, and the wait grows by its time on a 32 KB/s link, until that message is here: otherwise a slow
    link would lose the connection in the middle, reconnect and ask for the same answer again without end. An
    upload that moves (`bufferedAmount`) counts too. A host that blocks for longer than 20 s costs one reconnect;
    replay under the same ids makes that harmless.
  - The page does not wait for the dead socket's `close`, which can take minutes, and hears nothing more from it.
  - Two timers per silence, none per message. A background tab's throttled timers only make it slower (up to
    about 2 minutes), and a frozen page checks when it runs again; `visibilitychange`, `online` and `offline`
    ask at once.
  - One ping per link: a page behind a channel is not offered pings, since the channel closes its socket. A
    page through a relay is, for its own leg to the relay.
- **`DEFAULT_TIMEOUT_MS` is the ceiling a host-side budget has to fit under, and nothing enforces it.**
  The server bounds network `git` at 55s precisely so its own error — naming the ref, carrying git's
  stderr — wins the race against the causeless `request "…" timed out` this side raises at 60s (issue #209;
  `packages/server/src/git/SPEC.md`). Lower this number below that budget and every stalled fetch silently
  reverts to the generic timeout, with no test or type failing to say so. The two constants live in
  independently-shipped artifacts and are correct by agreement; deriving them from one another belongs in
  `contracts`. Raising a per-request `timeoutMs` is safe, lowering the default is not.
