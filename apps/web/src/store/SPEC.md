---
id: submodule-web-store
type: submodule-design
status: active
title: store — Zustand app state
parent: module-web
depends-on: [module-contracts]
---

## Responsibility

The single Zustand store: connection status, projects/workspaces, one frontend-local workbench frame plus
per-workspace views/attention, terminal catalogs, and one **per-session chat runtime** for every live
`AgentSession` (so several chats stream concurrently).

## Chat Resources

The Resources view keeps host snapshots separately from the Pi conversation runtime, keyed by chat
identity and current connection authority. Installing/invalidation/clearing a resource snapshot is
one atomic store action. A monotonic invalidation revision and connection generation fence every
read installation and failure; tombstones and cleared entries reject late replies. Connection status
changes mark retained snapshots stale, and an unsupported welcome clears them. `selectors.ts` is the
canonical owner of Resources selectors and predicates, including active counts and active/finished
grouping (through the contracts' `isLiveResource`, so an interrupted run is never live) and the finished
totals: the host's per-kind `history` tallies, or tallies of the snapshot's own finished records from an
older host. The host bounds the snapshot to a window of recent finished records; anything older the user
pages in lives on the same projection as `older`, one contiguous run per kind right after that window
(`chatResources.ts`): a new snapshot carries a kind's run only while its window still reaches into the old
chain (else drops it, rather than show a list with a silent hole), a new connection generation drops it (a
restart may surface interrupted runs inside it), and `appendChatResourceHistory` keeps a page only if the
chain still ends where the page was asked from. `selectChatResourceGroups(snapshot, includeMcp, older)`
hands back every held finished record per kind (window then run, newest first) and what the host holds
beyond them (`remaining`);
`selectChatResourceOldest` names the next page's anchor. Components do not derive these independently.
`chatResources.ts` is the store's private implementation file for resource projection/state/scope/read
types and the `staleChatResources` state transform. A parent settling does not clear its still-running
resources or change the Projects rail's existing activity contract. The optional `mcpServers` list is part
of the same resource snapshot; `selectChatResourceGroups(snapshot, includeMcp)` orders it (attention
first) and counts its active (connected/starting) and attention (needs sign-in, failed, pending approval)
servers apart from the work count, and hands back `null` for an older protocol.

Resource snapshots are not browser-persisted. Reconnect or an unsupported host removes control
authority until a fresh read succeeds; failed reads preserve visibly stale data, never fabricate an
empty catalog. Chat deletion/workspace removal clears the corresponding projections. Popover and
selected-log state belong to chat integration, not domain persistence. See
[[submodule-web-chat-resources]] for presentation and [[module-contracts]] for the wire.

## MCP servers

`mcp.ts` is the private slice implementation of the MCP server state: **`mcpByWorkspace`** holds, per
workspace, the last `mcp.list` answer — `servers`, the file-level `configErrors` (empty from an older
host) and `handledElsewhere` — and the held per-session status snapshots, beside a monotonic
**`mcpRevision`**. Two atomic actions write it.
**`applyMcpStatus(snapshot)`** (the `mcp.status` channel) installs only while connected on an MCP-capable
protocol, for a live scope (removed workspaces and deleted chats are rejected), and only
through the **generation guard**: a snapshot replaces the held one when its generation is newer or it
arrived on a newer connection — a restarted host restarts its counters, so a pure number comparison would
freeze the view. **`installMcpList(read, result)`** (every `mcp.list` and list-returning mutation) is fenced
by the `selectMcpRead` token captured before the request: a list is the authoritative live-chat set as of
that read, so held sessions it omits drop unless a push landed after the read began, newer held
generations survive, and deleted chats never reinstall. Each held snapshot also carries the time a server
was first seen `starting` on that connection. An unsupported welcome clears the slice, workspace removal
drops its entry, and chat deletion drops its snapshot. **`deriveMcpServerRows(projection, now)`** is the
one aggregation: one row per configured entry; with no live chat the state comes from configuration
(invalid, pending approval, disabled / disabled in this project, else not running); otherwise a problem in
any chat wins by a fixed precedence, `connected` counts the chats reporting it ("connected in 2 of 3"),
`sessions.reporting` names the live chats reporting the row's state (what Settings' per-chat Reconnect and
Reload now target), an unreported server reads unknown, and `starting` past one minute
reads unknown (stalled). The host's optional `summary.effective` identifies the admitted entry that
receives session status and can offer name-only login/logout/test actions; a replaced user entry reads
`replaced`. For older hosts, status projection retains the valid-approved-project/user fallback, but
runtime actions are withheld for ambiguous same-name rows. A folded invalid project override does not
revoke a valid user row's explicitly reported authority. A pending repo override flags its user row for attention. Attention rows sort
first and disabled/replaced rows last. `selectMcpWorkspaceStarting` drives the bounded
re-read while a server starts. The state vocabulary and the attention/active predicates live in `lib`
(`mcpState`) because the props-only chat resources module shares them.

## Agent availability

`disabledSubagents` mirrors `AppConfig.disabledSubagents` through the welcome/`applyConfig` fold (`[]` from
an older host); the roster's switches render only it. `selectActiveSubagentProjectTrust` is the active
repository workspace's project `piResourceTrust` (undefined for a chat or no workspace), which keys the
roster's catalog reads ([[submodule-web-panels]]).

## Boundary

- **Owns:** `appStore.ts` — connection/projects/workspaces state + setters. Connection state has two
  monotonic edges with different meanings: `setStatus("connected")` advances **`connectionGeneration`**
  for reconnect hydration, while **`welcomeGeneration`** advances only when one complete
  `server.welcome` snapshot lands. Every connection-status transition clears `protocolVersion`, so UI
  capabilities remain unavailable between sockets and until the current socket's welcome is installed;
  **`welcomeProtocolVersion`** keeps the last installed welcome's protocol across a reconnect (in memory
  only), for the one capability that must outlive a blip: **`selectHostSearchAvailable`** (the search
  palette keeps its host scopes and rows) beside **`selectHostReachable`** (connected and this
  connection's welcome — when a host search request may go out).
  **`installWelcomeSnapshot(protocolVersion, projects, recentProjects,
  config?, hostPlatform?, hostUpdate?, hostAppVersion?, speech?, access?)`** installs protocol + both sorted project views + optional config,
  host platform, optional host-update lifecycle snapshot, the voice-input **`speech`** status (`null` from a
  pre-v107 host), the connection's **`accessPrincipal`** (`null` from a pre-v149 host) with
  **`accessState`** reset to `null` and **`viewTokens`** (the `access.viewToken` answers the panels hold
  by workspace and folder, `installViewToken`) to `{}` — People & devices belongs to the principal and host of one connection,
  so a new welcome never shows the previous one's; `selectOwnPerson` is the person an admin connection acts for (the signed-in one, or the owner
  person for the owner token), `selectLiveGrants(person, now)` their unexpired shares, `selectWaitingJoins(state, now)` its undecided, unexpired
  joins — + navigation repair and then advances that readiness
  edge in one Zustand write; route validation and capability reads never observe a partial welcome.
  `installSpeechStatus` replaces `speech` whole on each `speech.changed` push. **`selectHostAdmin`** is
  whether this connection may manage the host: an `owner` role, or any connection to a pre-v149 host.
  **`selectMayAddProjects`** is whether it may add a project from a host folder (`project.open` and its
  siblings are `execute`): a `full` or `owner` role, or no principal (a pre-v149 host, or before a welcome).
  **`presence`** (by session, from `presence.changed` through `applyPresence`; an empty viewer list drops
  the chat) is reset by every welcome too. **`selectAllows(state, method, target, { atLeast })`** is the one
  answer to what the UI offers: whether the host would let this connection make `method` on a chat or
  workspace (or the host, with no target), from the method's `METHOD_POLICIES` entry, `ROLE_METHOD_ACCESS`
  and the welcome principal — its host role, else a live share on the named resource or what holds it (any
  share for a shared or catalog method naming none); true before v149 or before a welcome names the
  connection. `selectAnswersDialog` applies it to a dialog's `answerAccess`. **`selectHiddenTools`** the workbench tools that
  show only what this connection may not read of the workspace (Specs, Files, Review and Artifacts for a guest of one
  chat in it), **`selectScopedGuest`** a person with shares and no host role, **`selectSelfPersonId`** the id a chat's
  authors name this connection by, and **`selectOtherViewers`** the chat's viewers without this connection's
  person. A host makes its owner person on first need, often just after the welcome of an owner-token
  connection, so `installAccessState` puts that person into its `accessPrincipal`, and for such a connection
  every `owner` viewer is itself, whichever id the viewer carries. **`markTranscriptsStale`** resets chats' synced generations,
  so a chat whose events the client stopped hearing (`client.subscribe`) re-reads its transcript when
  shown, and no read already on its way installs.
  `installProjectSnapshot` remains the project-only primitive for focused
  callers. **`projects`** is the open rail in the host's order (`compareProjectRank` over `Project.rank`, so
  every repository listing and fallback follows the user's arrangement), while **`recentProjects`** is the
  last-opened-ordered set of every known open + closed project; the server omits closed records whose
  folder no longer exists.
  **`applyProjectUpdated(project)`** is the one full-snapshot updater for
  `project.updated` pushes and authoritative project-mutation responses: it upserts/sorts Recents and either
  upserts/sorts the rail or removes the row when `closed === true`. Both actions reconcile stale navigation
  too: only when this client's selected project or active workspace belongs to a record no longer open,
  they clear the active workspace and select the first remaining project's Home (or `null` when none
  remain), while deliberately retaining every local workspace view/attention/resource-render/terminal/session
  map for lossless reopen. Other-client opens never steal navigation, and a background close never moves it.
  All project response call sites use the same updater, so the open and recent copies cannot drift.
  Explicit local transitions are **`selectMain()`**, **`selectProject(projectId, opts?)`**, and
  **`activateWorkspace(workspace)`**; each updates its coupled scope ids atomically, and there is no generic
  active-workspace setter that can split the invariant. **`workspaceSelectionHistory: string[]`** is this
  page's most-recent-first workspace attention: every ordinary, route-driven, and history-search activation
  moves its destination to the front, while project/main selection leaves the recency intact. It is not host
  state, URL history, or reload persistence. **`expandedProjectIds: Record<string, true>`** is the
  Projects rail's per-browser expansion — store-held (it must survive the rail's remounts and be writable by
  non-rail gestures) with **`toggleProjectExpanded(projectId)`** (the chevron), **`expandProject(projectId)`**
  (idempotent reveal: workspace creation / worktree attach / the active-workspace visibility rule), and
  `selectProject`'s **`{ reveal: true }`** option — the user-gesture variant that enters a project's home and
  expands its row and the Projects section in one write (rail row click, Welcome-screen open adoption); navigation restore and the
  workspace-removal fallback call it bare, staying expansion-neutral. Project-snapshot installs prune
  expansion to the open rail (a closed project's entry drops; identity-stable when unchanged).
  **`hydrateExpandedProjects(projectIds)`** seeds the set at boot from the `panels/projectExpansion`
  persistence module — the store itself still touches no storage: that module owns the localStorage
  mirror (host-qualified key, best-effort writes, untrusted reads) and subscribes to changes.
  **`collapsedPanelSections: Record<string, true>`** is the Projects panel's two top-level sections
  (`PanelSectionId`: `"chats"` | `"projects"`) collapsed — the same per-browser view-state rationale as
  rail expansion, with **`togglePanelSection(section)`** (the section header), **`expandPanelSection(section)`**
  (idempotent reveal: a gesture that navigates into a section never leaves its destination hidden), and
  **`hydrateCollapsedPanelSections(sections)`** seeding at boot from the `panels/panelSectionCollapse`
  persistence module. That module prefers the native stable-preference adapter under an unqualified key
  and falls back to the host-qualified localStorage mirror: the desktop host binds port 0, so its
  origin changes every launch and a raw localStorage mirror alone cannot survive a desktop restart.
  **Settled shelf.** `selectors.ts` owns **`selectWorkspacePartition(state, projectId, now)`** — the one
  derivation of a project's rows into `live` and `settled` (each settled row carrying its reason:
  `override`, `review merged|closed`, or `idle since`), consumed by the rail, the topbar's *Switch to*
  menu, and the shelf alike so the three can never disagree; **`selectAutoSettledCounts(state, now)`**
  reuses its per-row rule to count, per loaded project, only the rows the shelf took on its own (never an
  `override`), which is what the rail's one-time first-move notice announces. Below
  `WORKSPACE_SETTLE_PROTOCOL_VERSION` it returns the host's raw list as `live`, unsorted, and ignores even
  stale persisted settle fields; activation uses the same gate, preserving the legacy host's order and
  behavior. `workspaceSettlingSupported` and `workspaceSettleAttentionSupported`
  (`WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION`, v148) record the last completed welcome's verdicts rather
  than clearing during a transient disconnect, so reconnect cannot remount the rail and discard an in-place
  rename; a later older welcome turns them off authoritatively. On a v148+ host, rules in order are: a row
  with an agent actively working (`selectWorkspaceSettleBlocked` uses contracts' `blocksWorkspaceSettle`,
  so even compaction, input preparation, idle dialogs and concurrent tools block Settle without inventing
  running badges, but a host-confirmed blocking question without
  background work does not), any row with an unread completion
  (`completionUnread: true` — v148+ `workspace.settle` snapshots unread completions and questions by session
  when clicked, so even a replay can acknowledge or park only observed items, while
  keeping this check above `settledOverride` ensures persisted v147 settled+unread rows never vanish silently
  after an upgrade), or the Default workspace, is live;
  `settledOverride: "settled"` outranks only the exact questions in `settledQuestions`. Partition and
  collapsed rollups share this check so a newly recognized disk question stays visible even when no
  running event cleared the override. Any remaining
  `selectWorkspaceNeedsAttention` row stays live (so idle and merged/closed-PR automatic settling never hide
  unseen results or unanswered questions); below v148 (`workspaceSettleAttentionSupported: false`),
  `selectWorkspaceSettleBlocked` falls back to `selectWorkspaceIsRunning || selectWorkspaceNeedsAttention`
  and collapsed rollups keep legacy behavior so an older host's `workspace.markUnread` can never strand a
  manually-settled row;
  `"active"` keeps live (the user's word beats the latch below — settling the row you are in must move
  it); the active workspace while **`activeWorkspaceLiveLatch`** holds is live; a `review.state` of
  `merged`/`closed` with a valid `changedAt` and no newer `lastActiveAt` settles (an incomplete settled
  snapshot stays live and refreshable); an open review keeps live;
  otherwise idle longer than **`settleIdleDays`** (mirrored from `AppConfig`, `null` = never) settles.
  `settledSince` dates a settled row (override `settledAt`, review `changedAt`, idle `lastActiveAt +
  settleIdleDays`), and `selectSettledRemovalCandidates` returns rows settled at least
  **`settledRemovalDays`** (mirrored, `null` = never) — returning nothing until `sessionStateSnapshotInstalled`
  is true for the current connection and excluding rows with any session awaiting input (`needsInput !== null`),
  so removal notices, counts, and the dialog never treat an unloaded snapshot as question-free and agree with
  the host's `hasBusySession` / `hasPendingInputSession` guards — and only on a host at
  `SETTLED_REMOVAL_PROTOCOL_VERSION` (`supportsSettledRemoval`; a rolled-back host can still carry the
  persisted setting); `settledRemovalReview` (`{ projectId | null } |
  null`) is which review dialog is open. The caller picks the **`order`** (`WorkspaceOrder`): `"created"` (the default) reverses the host's
  list — its registry insertion order, oldest created first — so both lists run newest created first: the
  rail's order, where a new workspace lands on top and a row never jumps while you work; `"recent"` sorts
  newest `lastActiveAt` first (newest created breaks ties) for the topbar's switcher; the Default row stays
  pinned first either way. A user-selectable sort was tried and dropped: auto-reordering the rail moved
  rows under the pointer, and a switcher wants recency without a picker. The
  latch is the "selection never moves a row" rule made state: `workspaceActivationPatch` sets it to whether
  the destination was live at that moment (so a settled workspace you open stays on the shelf, force-
  revealed) and **carries it through unchanged when the destination is already the active workspace** (a
  re-click, *Open in → terminal*, or Back/Forward onto the same row is not a new selection and must not
  re-judge a row whose window elapsed while you were in it), and a `workspace.updated` push that advances
  the active row's `lastActiveAt` re-arms it (real work in the open workspace keeps it live). **`settledShelfExpanded`** / **`settledShelfShown`** (per
  project, this browser only, not persisted — a collapsed shelf is the default on every load) hold the
  shelf's disclosure and paging. The partition takes `now` as an argument, so callers decide the tick and
  the selector stays pure. Validated route restoration uses
  **`activateWorkspaceFromRoute(workspace, sessionId?)`**: it applies the same scope ids, advances the
  compatibility workspace navigation tick plus the current destination-group clock, and either installs a
  transient **`routeChatTarget`** stamped with both clocks or clears an older exact target. A workspace-only
  route carries no center-tab intent, so it retains existing browser-local attention; ordinary location
  derivation may then canonicalize it to an already-selected chat. **`routeChatTargetGeneration`** advances
  only on target installation (including same-workspace deep links), so consumption cannot duplicate the
  shell reconciliation pass. `selectCurrentRouteChatTarget` is the one check that the target's workspace and
  navigation stamp still hold. The shell's chat-reconciliation module validates/hydrates that exact target
  before ordinary locally placed-chat hydration; successful authoritative absence consumes it, while failures
  retain it for reconnect. **`chatRequest`** is the chat a person asked for, by a route, `openChatInTab` or
  `startChatInTab` (null id while it is created), whatever its load does. `selectPendingChatRequest` is the one
  check that it still stands: its navigation holds and it is not the selected tab yet. A deletion marks it
  failed, never drops it; `failChatRequest` marks only the very request it is given. `navigation` clears it once it no longer stands.
  The store owns no URL/history/storage access — `navigation` owns serialization and drivers. It owns the
  **background-creation slice** (v104): `workspaceCreations` by id, folded from `workspace.creationChanged`
  (`applyWorkspaceCreation`, which also raises one error toast when a running creation turns `failed`) and
  replaced on hydration (`setWorkspaceCreations`), and **`activeCreationId`** — mutually exclusive with
  `activeWorkspaceId`: `selectCreation` clears the workspace, and every workspace activation, `selectProject`,
  `selectMain` and project reconciliation clears the creation. **`applyWorkspaceCreationRemoved` is the whole
  removal reaction**: if that creation was selected it activates the new workspace (or lands on its project
  after a dismiss) and queues `creationChatToOpen` (`sessionId`, `kickoffError`, and the prompt this window
  sent) for the shell's handoff hook; if not, it never moves focus and only toasts a `kickoffError`. The window
  that started a creation keeps its full prompt in `sentCreationPrompts` (freed on removal or when hydration no
  longer lists the creation) so a rejected kickoff still shows the user's message above the error turn.
  Hydration that finds the watched creation gone lands on its workspace when the re-listed project holds it,
  else on the project. `workspaceRetryDraft` carries Edit & retry's prefill to the shell's dialog. It also owns
  the **workspace lifecycle reactions** every client runs
  identically on the `workspace.created`/`updated`/`removed` pushes (no per-client optimism — the backend
  is authoritative): **`addWorkspace(ws)`** upserts a
  `workspace.created` snapshot by `id` (no-op if the project isn't listed yet — reconciles on its next
  `workspace.list` rather than seeding a partial one-row list; else add-if-absent / merge-if-present,
  idempotent with the creating client's own post-create re-list); **`updateWorkspace(ws)`** folds a
  `workspace.updated` snapshot in: **replace** the record by `id` in `workspaces[ws.projectId]`, carrying
  over only the list-computed `diffStats` aggregate (the snapshot is the persisted record, which has none).
  `setWorkspaces(projectId, rows, { withoutStats: true })` keeps a row's known `diffStats` the same way for a
  list asked without stats. Any other list replaces them, so a stats-bearing list the host answered without
  a row's stats (its comparison range no longer resolves) clears that badge.
  **`mergeWorkspaceDiffStats(projectId, rows)`** applies a later stats-bearing list to the rows it returns,
  setting or clearing `diffStats` by `id` and touching no other field, so it never undoes a newer push or
  list.
  The push is authoritative, so a *replace* — never a merge: a merge could not clear an **optional field the
  host dropped** (`diffBase` re-pointed back to the creation base, the last `skillOverrides` entry removed,
  or `subagentsOverride` returned to inherited),
  leaving the client labelling and keying reads off a value the host no longer has; a project never fetched or an id absent from its list is a **no-op** — the next
  `workspace.list` reconciles; **`applyWorkspaceRemoved(projectId, id)`** is the **entire** removal
  reaction (`removeWorkspace` drops the row + `clearWorkspaceState` drops its
  local view/attention/terminal maps and chat runtimes + recency drops the dead id,
  and **if it was this client's active workspace** → activate the most recently selected loaded workspace
  whose project remains open, even across projects; when none remains, `selectProject(projectId)` falls back
  to the removed workspace's Project Home; either active fallback gets the same neutral toast that reads right
  for both the initiator and an observer). A background removal never moves focus. Because the lifecycle event
  is shared but selection history is browser-local, each observing client restores its own prior context. The
  primitive **`removeWorkspace(projectId, id)`** just drops the row (unknown project/id is a no-op);
  **frontend-local workbench state** — one `workbenchFrame` carries the resource-free topology, geometry,
  singleton tools, and restore targets for this frontend surface; `workspaceViewsByWorkspace` carries each
  workspace's resource placements, order, and preview identities; `layoutAttentionByWorkspace` carries its
  selection, last focus, and navigation clocks; and local preset/limit preferences sit beside the frame.
  These are web-local types from `shell/layout`, not wire snapshots. `layoutDocumentsByWorkspace` is an
  identity-stable **derived projection cache** rebuilt only from frame + view for existing selectors/effects;
  it is neither persisted nor writable as authority. There is no accepted/projected pair, revision, mutation
  id, pending write, rollback queue, or conflict state.

  `applyLocalLayoutTransition(result)` is the one atomic installation boundary for pure layout results. A
  resource-only result updates one workspace view and attention. A frame result replaces the singular frame
  together with every retained workspace-view remap, so an explicit group removal or preset application can
  never leave a hidden workspace referencing a dead group. Components never splice group/tab arrays. Empty
  groups are valid frame state and closing a final resource does not delete them. `layoutProjectionEpoch`
  advances only when a local transition invalidates an uncontrolled pointer/resize draft. `panelsToRestore`
  is *Hide all panels*' runtime-only restore memory (the auxiliary regions it hid), installed by the same
  `applyLocalLayoutState` payload as the frame and never persisted ([[submodule-web-shell-layout-state]]).

  The store owns values and actions, never persistence. `shell/layoutState` validates and hydrates one
  browser-endpoint/surface- or native-profile/window-qualified local document, subscribes to relevant state
  edges, and persists the normalized frame/views/attention/preferences and extension tabs' saved views. `hydrateLocalLayoutState` installs
  that document once; a missing or invalid document is represented by a Balanced frame with no workspace views. `clearWorkspaceTabs` removes the
  workspace view, attention, and associated local state when the workspace disappears. A page-lifetime
  `removedWorkspaceIds` tombstone rejects stale catalog/session/cache/workspace arrivals so an in-flight read
  cannot recreate it. No route enters a tombstoned workspace or a chat whose deletion did not finish
  (`deletionPending`): `activateWorkspace`, `activateWorkspaceFromRoute`, `requestChatLocation`,
  `requestHistoryOpen` and the removal fallback refuse them (`refusesEntry`), while a pending chat that is
  already active stays active, its rows offering Retry.

  **Browser-local resource render state** is keyed by workspace + canonical resource id, never embedded in
  the frame. Loaded file/diff content and metadata, renderer choice, opaque renderer view state, diff layout,
  live chat runtimes, and resolved document markdown remain caches over their domain sources. Placement ids are stable within a workspace view; an id
  already owned by another semantic cache gets a collision-safe cache id. A virtual document is legal only
  when its local resource reference names a registered resolver plus durable source identity; `todo-plan`
  resolves by session to the live `PlanPane`. Arbitrary inline markdown cannot enter persisted layout state.
  An empty pre-hydration cache is never absence: a domain read must be authoritative for the current connection
  generation before reconciliation may prune a local reference.

  **Workspace-local attention** is selected tab per stable frame group, last-focused center group,
  last-focused auxiliary group, group navigation clocks, and optional last-terminal recall per auxiliary group. Recall is validated history within this same owner, not another active selection, and is never copied across workspaces. Selection/focus never mutates the frame.
  A group's *tool* selection is nevertheless shared: singleton tools are frame placements, so a group
  that shows a tool shows the same tool in every workspace of the window. Selecting a tool (click, reveal,
  or the focus of a tool move) is written into every retained attention whose selection in that group is a
  tool or absent, and a newly materialized view inherits the tool selections of the most recently active
  workspace. A selected workspace *resource* (a terminal in a mixed auxiliary group) stays local and is
  never overridden. `shell/layoutState` owns this fan-out in the same transaction as the local write.
  Frame replacement reconciles each workspace's attention to a surviving group/tab. Navigation clocks advance
  at request time for local focus-changing opens and explicit re-selection; the stamp travels with the intent
  so acceptance does not count twice. A slow completion is discarded when newer navigation overtakes it.
  Preview identity is workspace-local per center group: `preview` replaces that group's slot and `keep`
  promotes one-way. A coalesced preview→keep gesture carries `claimPreview` on its single final intent, so no
  intermediate state persists; a keep after a landed preview promotes that existing placement in place.
  Arrangement-agnostic opens enter the store, but only shell layout integration resolves them against that
  workspace's last focus and commits local placement. Reopening an existing canonical resource changes
  attention only unless non-identity metadata changed. A late chat-title event may repair cache/history
  labels or a still-queued open, but cannot recreate a locally closed placement or steal focus.
  **The durable-title fold** routes
  `session_info_changed` through the same one-home chat-label mutation already used by extension-UI
  `setTitle`; each caller first folds an absent name to the empty untitled name (worded at render by `lib`'s
  `chatDisplayName`, as `selectChatTitle` does; `selectChatName` returns the stored name, and
  `workspaceName(t, ws)` words the host-named default workspace) — `setTitle` folds any non-string, since
  a host older than #1356 forwards one and a non-string name reaches the app-level error boundary; update
  the cached `ChatTab` and the same
  session's `PlanTab` (each with its existing local placement and any queued open, matched by resource
  identity), and/or its `closedChatsByWorkspace` row; and change no recency, runtime, placement,
  navigation clock, or attention. The durable Pi event may supersede an extension's presentation-only title.
  An event for a session this surface has never listed remains a no-op—`session.list`/`session.getMessages`
  supply reconnect and later-hydration truth, so there is no title-specific event buffer.
  `syncLegacySelection` mirrors the selected resource (a chat resource tab included, so
  `activeTabByWorkspace` names it) into temporary editor/terminal compatibility
  state without becoming placement authority; its selector includes the matched cache/catalog key so identity
  repair retriggers the mirror.

  **`terminalsByWorkspace` remains a mirror of terminal domain state, never placement authority.** The host
  owns terminal existence keyed by `(workspaceId, tabKey)`; a workspace view locally references that key.
  `setWorkspaceTerminals` adopts `terminal.list` / `terminal.tabs`, retaining an omitted local tab only while
  reservation is in flight, removes dead references, and offers unrepresented catalog tabs to local placement
  reconciliation without changing frame geometry or attention. `addTerminal` mints a durable key and emits one
  local placement intent; captured group destination preserves contextual creation, while an uncaptured request
  resolves to bottom. Default-terminal reservation is a host-owned workspace-creation handshake and surfaces
  receive the resulting catalog entry. Confirmed close removes domain membership and every local reference;
  rejection preserves placement. There is no workspace-global `activeTerminal`: workspace attention decides
  which bodies mount, while host exclusive attach/takeover decides which client controls a PTY. The
  **per-session chat state** — `sessions: Record<sessionId, SessionRuntime>`, where a `SessionRuntime` holds
  one chat's `turns` (pi-canonical) / `toolResults` / `toolResponses` (the interactive tools' late
  responses — `tool-response` custom messages, and `ask-user-answers` in older transcripts — keyed by tool
  call id with an opaque value, indexed by the reducer and hydration, never turned into bubbles; the sibling
  `subagent-completion` custom message is instead **appended as a `subagentCompletion` turn** — a
  detached subagent's terminal report is transcript-positioned, rendered as `chat`'s background result
  row; it, `backgroundCommandCompletion` and `reviewFix` turns keep the message `timestamp` so the chat can
  open a round there —
  both narrowed by the shared contracts guards) /
  `currentAssistantId` / `attemptAssistantId` (scopes overflow removal to the attempt actually observed) /
  `isStreaming` / **`runStartedAt`** (browser-local: when the current run's first `agent_start`
  arrived, kept across retries and cleared on `agent_settled` — the start of a run whose trigger never
  becomes a turn, for `chat`'s live run time) / **`idleTurnCount`** (browser-local: the transcript
  length when the chat was last idle — set on `agent_settled` and by hydration/reconcile while not
  streaming, `null` when first read mid-run — so `chat` can tell the next run's turns from the closed
  rounds before it) / **`settlementTick`** (browser-local, monotonically incremented for every
  `agent_settled`, so batched start+settle still exposes the completion edge to chat layout) /
  **`settledRun`** (written in the same fold: a slice of the turns as settled — from the reply before the run
  to the closer it inserted, so it retains at most about one round; with no known idle count (read mid-run)
  the run is taken to start at the last prompt — with the closer's and the run's first
  turn's indices rebased into it, plus the browser-local `runStartedAt` and settle time,
  so the island's outcome flash reads one consistent snapshot even when start and settle arrive in one update
  or a later transcript sync replaces the turns) / `model` /
  `thinkingLevel` / **`eventRevision`** (browser-local, incremented for every
  received Pi event; the compare-and-install fence for an authoritative transcript read) /
  **`syncedConnectionGeneration`** (which connected host generation the runtime's transcript was last read
  from) / **`runningSnapshotGeneration`** (the generation of the last transcript read installed in mid-run; it
  satisfies the read only while the run goes on) / `stats` / **`statsRefreshTick`** (browser-local invalidation for the mounted chat's authoritative
  stats read) / `commands` / `draft` / **`readingAnchor`** (browser-local detached transcript position
  that survives the chat tab's unmount; written only by `chat` through `setChatReadingAnchor`) /
  **`composerFocusWonOver`** (browser-local: the tool call the session's host was waiting on when its last
  composer-focus request was served, else `null`; written only by `serveComposerFocusRequest`) /
  **`promptImages`** (the composer's transient ready images, file attachments with the path each was
  already copied to, pending decodes and native clipboard reads, errors, the in-flight upload's `AbortController` and a fresh generation
  token; the pure model `PromptImagesState` + `newPromptImagesState` and its transitions
  `withoutPromptChips` / `withCopiedPromptFile` / `withPendingWork` (pending work counts only on the
  generation it started on) are the store's own `promptImageState.ts`, so runtime
  creation runs no `chat` code). `updateChatPromptImages(sessionId, update)` changes
  that draft atomically through the same existing-runtime-only boundary as text drafts. Remounts and
  transcript reconciliation retain it; closing the runtime or clearing its workspace releases it.
  **`planDrafts`** (top level, by session id; `updatePlanDraft`) is what is typed in the message box of a chat's Plan
  page: it outlives that tab and the chat's runtime, and goes with a deleted chat or a cleared workspace.
  A new runtime gets a different generation even when its session id is reused, so old decodes cannot
  attach to a reopened chat. It has no disk or host representation. The runtime also owns its
  **extension-UI state** (`pendingExtUi` (typed by
  `chat`'s `ExtUiDialogRequest`) + `extUiQueue` (overlapping dialogs FIFO so none orphans its server
  promise) + `extUiStatus` / `extUiWidget`), and **`notice`**: the host's closed `ProviderWarning` code
  (ExtUi `notice`, replayed like `notify`). `dismissSessionNotice(sessionId)` clears one chat;
  `silenceNotice(notice)` clears every chat once "Don't warn again" lands, and also drops
  buffered orphan `notice` frames, so a chat opened later does not replay one. `openChatSession` creates a runtime; `closeChatRuntime` /
  `clearWorkspaceState` drop it; per-session mutators (`appendUserMessage` / **`appendErrorTurn`** / `setStats` / `setCommands` /
  `setCurrentModel` / `setThinkingLevel` / `setChatDraft` / `consumeComposerEdit` / `setChatReadingAnchor` / `clearPendingExtUi`)
  take a `sessionId`.
  **`appendErrorTurn(sessionId, text, refusedTurnId?)`** appends an `error` turn for a **rejected** turn-driving wire call
  (`session.prompt`/`steer`/`followUp`/`create`) — e.g. `prompt()` throwing "no API key" / a bad model —
  so a failed send lands in the chat instead of being swallowed; it carries no recovery action because Pi
  never accepted the missing turn. `refusedTurnId` (what `appendUserMessage` returned) takes the `optimistic`
  mark off the refused message in the same write, so a later message with the same text, another person's image
  included, lands beside it instead of replacing it. It does not clear `isStreaming` or the active assistant id: a rejected
  steer/follow-up cannot settle work the host is still running. A *streaming* fault instead ends the run through
  **`reduceSessionEvent`** at `agent_settled`, using the host-projected final terminal metadata:
  `stopReason: "error"` carries Pi's `errorMessage`, and `stopReason: "length"` becomes an actionable
  truncation error — neither may end in a "Done" footer. The closer is placed by `chat`'s `insertRoundCloser`
  (ahead of trailing results that woke nobody, the same rule hydration uses). That settlement-created error turn alone carries the
  web-local `recovery: "try-again"` marker; hydration gives the same marker only to its synthesized current
  final failure. **`returnPromptToComposer`** gives a message that did not run back to the session's `draft` and
  `promptImages` in one write, so it returns whole while its composer is unmounted; its `notice` becomes
  `sendNotice` (`SendNotice`: why it came back; `mayHaveRun` tells the kinds that may have run), which a transcript re-read keeps until
  `dismissSendNotice` clears it, and `sentTurnId` removes its bubble while that is still `optimistic`. Several returned messages stand in the order they were sent (`sentAt`, not
  the order they failed in), above what was typed since; text held for an upload starts a new group, so a
  return never lands inside the text being sent. While a may-have-run notice stands, a harmless one does not
  replace it. Each notice is its own object and the call names the one it clears, so a send captures the
  notice its draft had when it was submitted, and one that comes back meanwhile stays. `appendUserMessage` consumes every prior marker in the same optimistic write that adds the
  follow-on user turn, while `agent_start` consumes it for work begun by another client or a custom message.
  Thus the renderer can offer one ordinary `Try again.` send without parsing errors or leaving an actionable
  historical failure. `agent_end` is attempt-level and never clears `isStreaming`; settlement alone finishes
  retries, compaction, and queued continuations. The same `agent_settled` fold increments `settlementTick`
  independently of the final `isStreaming` value, preserving the transition when the Pi-event batcher gives
  React only the batch's false→false endpoint. The
  **compaction lifecycle is a first-class turn**: `compaction_start` appends a `compaction` turn
  (`running`), `compaction_end` settles the trailing running one in place (success → `done` +
  tokens-before/after from the typed `CompactionEndResult`, guarded — wire data is untrusted; `aborted`
  → `cancelled`; `errorMessage` → `failed` carrying the message, e.g. pi's one-shot overflow-recovery
  cap — a failed compaction must be visible, never swallowed) or appends the settled turn when no
  running one exists (reconnect mid-compaction). A successful `compaction_end` with `willRetry: true`
  additionally marks the turn `resuming` (pi continues the same run; settlement clears the flag — a
  settled transcript never claims ongoing work) and still removes the superseded assistant attempt. A
  successful live turn without a durable `summary` is also the chat integration's signal to read Pi's
  canonical compacted transcript; the reducer never guesses the cut boundary itself. The
  reducer relies on pi's guarantee that every emitted `compaction_start` is paired with a
  `compaction_end` (both success and failure paths emit it), the same trust every other event pair gets.
  Manual-command transport rejection uses one atomic store mutation: given the compaction-turn ids observed
  before the request, append a failed compaction turn only if none of the current ids is new. Thus a Pi failure
  already represented by `compaction_end` is never duplicated, while rejection before lifecycle begins is
  still visible on the same compaction surface. `selectCompactionBlocker` says why a manual compaction
  should not start now — no runtime, a trailing `running` compaction turn, or the agent working (`isStreaming`
  or host `isSessionWorking`) — for surfaces that offer it as a button rather than a command.
  **`auto_retry_start` mirrors pi's live-context surgery**: pi's `_prepareRetry` trims the failed
  attempt's assistant message from the live context before re-running the turn (the retry re-streams it
  as a new message) while *keeping it in the session file*, so the reducer drops the superseded failed
  assistant turn (`removeSupersededAssistant`, the same rule as the overflow-compaction path) —
  otherwise the client renders the reply twice (frozen failed partial + retried copy). Hydration applies
  the same presentation rule to the persisted copy (`chat/hydrate.ts` hides retried attempts — an
  errored assistant followed by another assistant message), so live and reloaded clients agree.
  - **Normalized session state** (`sessionStateByWorkspace`) is the full host-authored state record per
    workspace/session. Snapshot hydration replaces the map only on a complete current-generation read;
    ordered pushes fold one record, and deletion removes it. Shared selectors derive needs-input, working
    (contracts' `isSessionWorking`, so a chat idle on background commands or subagents still reads as
    running),
    unread-finished, and project/workspace rollups—no stored precedence or second running slice.
    `selectSessionNeedsAttention` reads the same binary input-or-unread predicate as the workspace and
    project rollups, scoped to one workspace/session; an absent record has no attention signal.
    The record's `firstPrompt` is the preferred source of **`selectChatFirstPrompt`** (then the
    `ClosedChat` row — those two are **`selectReportedFirstPrompt`**, the host-reported reading the search
    palette's place rule uses — then the loaded runtime's user turns through contracts' `firstPromptOfTexts` — the
    same reading the host applies, so an optimistic `/skill:` send or a leading package yields the head the
    host will report; the runtime only until the host has reported one, since a hydrated runtime may start
    after a compaction); `selectChatTitle` folds it through `chatDisplayName`,
    `selectUnnamedChatFirstPrompts` collects it for the workspace's unnamed chat *and plan* tabs by session
    id, and `selectRecordFirstPrompts` for every reported session — the search palette's chat rows, read
    through `useShallow` so a streamed delta does not rebuild the palette. The record's `title` likewise
    leads **`selectKnownChatTitle`** (the palette's chat name): when the host sends it, it wins — `""` reads
    as unnamed, so a stale tab name or history row cannot outlive a rename or clear that happened while
    this client was away — and only a record from an older host without the field falls back to the named
    layout tab, then the history row. **`selectChatPersisted`** says whether a chat has a session file
    for a reader of past sessions: pi writes the file with the first user or assistant message, so it is a
    known first prompt, else a loaded user or assistant turn (a turn without a readable prompt, such as a
    review package, still counts); `selectOpenChatTitles` supplies review destinations from that workspace’s open chats and their display names; `selectPersistedChatTabs` lists a workspace's chat tabs that hold one
    (by session id, for `useShallow`) and `selectChatWorkspaceSession` the first such chat of a chat
    workspace — the shell's chat actions are offered only there ([[submodule-web-shell]]).
    `SessionRuntime.hostState` is installed with transcript hydration and by state pushes delivered after Pi
    events. A result is **read when it is seen**, not on a gesture: `selectReadyCompletionAck` returns the
    exact unread completion id only while the connection is current, the runtime is synced to this
    generation, its `hostState` names that same completion, the exact result row has rendered, and
    `selectChatAttended` holds — the chat is the selected tab of the last-focused center group in the active
    workspace and no history overlay obscures it or is requested for it (a pending
    `historyOpenRequest` must not let the focusing jump acknowledge before the overlay mounts). `ChatTranscript` adds the facts the store cannot know (the window
    has focus and is visible; no modal layer covers the transcript; it follows the latest edge) and acknowledges once all hold.
    The condition is continuous, so it needs no recorded activation, pending cold-connection gesture or
    tick ordering: a result that arrives while the user follows clears at once, scrolling back to the latest
    edge clears it later, and an unfocused window keeps it lit (and notifying) until the user returns. The
    host compare-and-sets the exact id, so a stale view can never clear a newer result.
    The one exception is a result this window **marked unread by hand** (`workspace.markUnread`):
    `beginMarkWorkspaceUnread` snapshots the workspace's relightable `candidates` (session → completion id)
    and which of them is attended; until the reply lands (the host's state push can arrive first) only those
    exact candidate completions are suppressed, so a genuinely new result is never swallowed. One mark per
    workspace is in flight at a time: `beginMarkWorkspaceUnread` returns false while one is pending and the
    caller sends no second request, whose reply could otherwise clear the attendance snapshot early.
    `finishMarkWorkspaceUnread` records `markedUnreadBySession[sessionId] = { completionId, held }`, where
    `held` means the relit chat was attended at mark time **and stayed attended throughout the request**. A
    held exact completion is never ready to acknowledge; a store subscription clears both the pending
    attendance and `held` as soon as the chat stops being attended, so it clears on the next visit — "stay
    lit until you come back". `selectWorkspaceReadAction` derives the menu item from the snapshot (`markRead` when any result is
    unread, else `markUnread` when contracts' `canMarkCompletionUnread` admits one, else hidden), and
    `selectCompletionMarkedUnread` is the shared self-marked test.
  Closed chats are reopenable: the workbench close command atomically removes local placement and invokes
  **`closeChatToHistory`**, which **keeps the runtime + host session alive**, records it in
  **`closedChatsByWorkspace`** (`ClosedChat[]`, per workspace, most-recent-first), and clears pending
  jump/history-open requests—but never a newer `routeChatTarget`, whose lifecycle belongs to navigation
  supersession and reconciliation. File, diff, and registered-document render caches follow the same local
  transition; after queued opens settle, shell reclaims only caches absent from local placement and queued
  intent. No peer can restore placement remotely. **`reopenChat(workspaceId, …)`** restores runtime/history
  membership in its captured workspace even after another workspace becomes active; shell adds placement to
  that workspace's locally chosen center group through the one transition path. **`noteClosedChats`** records
  disk-only sessions (from the active workspace's `session.list` reconciliation) and peer-created sessions
  (from the `session.created` summary) there too—idempotently, skipping live/open sessions while refreshing an existing history row from a newer
  summary—so a chat that survived a host restart or was created in another frontend is reopenable without
  gaining local placement. A `ClosedChat` keeps the summary's `firstPrompt` beside its `title`, and the
  close transition copies the open chat's (`selectChatFirstPrompt`); history rows still read through
  `selectChatFirstPrompt`, whose host record outranks that copy. **`deleteChat(workspaceId, sessionId)`** is the idempotent
  fold for both a confirmed local `session.delete` and the `session.deleted` broadcast: it atomically drops
  every tab the chat owns — its transcript, live plan page, and any dependent legacy document cache — plus
  its history row/runtime + skill baseline, records a page-lifetime tombstone, removes queued opens for the
  chat or its dependent documents, and queues a resource-removal intent. The shell layout integration
  removes every matching chat placement and session-backed plan reference through its pure mutation path,
  then reconciles local attention in the same transition. Until then the tombstone renders no body, so a
  stale local reference cannot recreate or hydrate the session. **`noteClosedChats`**,
  **`hydrateSession`** and **`installSessionRuntime`** reject tombstoned session ids, so
  stale `session.list` / `session.getMessages` results already in flight cannot recreate a deleted chat;
  the tombstone survives workspace teardown because an older read can still settle afterward. The
  active-workspace hydration pass snapshots **`selectWorkspaceSessionIds`** before each `session.list`; when
  that authoritative read lands, **`reconcileWorkspaceSessions`** applies the same tombstone fold to every
  baseline id absent from the host result, repairing deletion events missed while disconnected without
  deleting a session created after the read began or advancing a user-navigation clock. Otherwise
  **`hydrateSession`** rebuilds browser-local
  runtime/render state from a host `SessionSummary` + converted transcript on connect; placement comes only
  from this surface's local workspace view, a local create intent, or an explicit reopen—peer-created/live
  sessions remain discoverable in history without opening a tab—the
  live summary's `lastSettlement` is authoritative when present; otherwise only a failure on
  the persisted transcript's final conversational message is current (historical `length` attempts followed
  by later work must not become stale warnings). Passive hydration (`activate: false`) is a no-op if a runtime
  already exists, so a live/ahead chat is never clobbered; an explicit open (`activate: true`) over an installed
  runtime keeps that runtime and only places the chat tab. **`installSessionRuntime`** installs the same runtime
  alone — no chat cache entry, placement or open — for a resource tab whose source chat has no tab; it does
  **add the chat's missing history entry** from the transcript summary (title, first prompt, updated time), so a
  Reopen or Show in chat before the catalog answers names the chat by its real title. **`reconcileSession(summary, hydrated, expectedEventRevision,
  connectionGeneration)`** is the separate authoritative path for an existing runtime after successful
  compaction or reconnect. It compare-and-installs only at the expected Pi-event revision, rejects a removed
  workspace/session or cross-workspace identity, replaces turns/tool results/ask answers/queue/model/thinking
  + streaming state, and preserves draft/stats/statsRefreshTick/commands/extension UI/placement/history/focus. It marks the
  connected generation and advances the revision so two reads cannot regress one another. A **running**
  summary merges instead: assistant turns newer than the snapshot's newest (by message `timestamp`) stay
  after it with their correlation id, and live tool results and responses the snapshot lacks stay. Because the
  wire keeps order, that snapshot also installs over a crossed revision, unless the read began before
  **`snapshotFloor`**: the revision at which the chat last settled or was marked stale.
  It marks only `runningSnapshotGeneration`, so the settled chat is read once more. An assistant `message_end`
  whose start the client missed appends its turn while the chat runs, unless a turn already has its
  `timestamp`. When the latest
  live compaction matches the durable record, its id + estimated-after count survive, and `resuming` survives
  only while the returned summary is still streaming. The
  pure **`reduceSessionEvent`** folds a `PiEvent` into a runtime. Every `message_end`, `compaction_end`,
  `agent_settled`, and `entry_appended` of a spend- or context-bearing entry (`usage`, `compaction`,
  `branch_summary`, `context_edit`) also advances `statsRefreshTick` — as do `invalidateSessionStats` once Pi
  accepts a model switch and `markSkillsSynced` once a resource reload settles, neither of which any event marks
  — even when that event changes no rendered turn, so a
  finalized Pi usage/context boundary cannot be lost behind presentation filtering or a batched
  `isStreaming` false→false endpoint. **`handlePiEvents` folds an ordered batch in one atomic store write
  while incrementing each affected runtime's revision once per event, even for a UI-ignored event**, because
  ignored still means it crossed the snapshot ordering boundary. The
  single-event **`handlePiEvent`** delegates to that same path so tests and non-wire callers cannot drift.
  Transport flushes a pending batch before delivering any later response or non-Pi push, preserving the
  revision fence's received-message ordering. **Only uncontested idle sends enter the transcript
  optimistically** (`ChatView.onSubmit` → `appendUserMessage`, which marks the turn `optimistic`); the echo dedup
  below joins an echo to the newest `optimistic` turn with the same text, wherever it sits, so another
  person's message landing first (two people sending at once) leaves one turn, in the host's order. A **potentially queued send (`steer`/`followUp`,
  Interrupt, or `session.prompt` dispatched while streaming, busy with admission or showing queued input)
  never appends a turn**: its text lives in `queue` (folded verbatim from the host-projected
  `queue_update`, seeded from the summary at hydration), alongside the optional conservative `hasImages`
  aggregate that guards destructive text-only queue restoration; the turn lands only via pi's canonical
  user `message_start` —
  at its true position, converging live with hydrated. (Mirrors pi's own interactive mode; replaces the
  optimistic-append-for-everything model whose last-turn dedup missed whenever assistant content landed
  between the append and the echo — reproduced live as a duplicated, mispositioned queued bubble.)
  For the idle echo: an equal Pi `message_start` echo is ignored, while Pi's canonical expanded `<skill>`
  echo **replaces** the matching raw `/skill:<name> …` optimistic turn (same turn id),
  so live and hydrated transcripts both contain one canonical skill invocation; a malformed or mismatched
  block appends normally. **`handlePiEvent(event,
  sessionId)`** and **`applyExtUi(request)`** route by id via the `withRuntime` helper (a no-op for an
  unknown session). A `notify` at `error` level becomes an **`error`** turn (the same
  banner a session error gets — an extension crash must not read as chatter); every other level stays a
  `system` turn. Level is the *only* input, so the host's own error notifies ride the same road: the
  `Review send failed: …` that `host/handlers` publishes after a rolled-back send renders as that banner
  too. That is deliberate — a send that silently rolled back is exactly what a user must not scroll past.
  `setEditorText` / `pasteToEditor` never write `draft` themselves: they leave the addressed runtime one
  pending **`composerEdit`** (`{ id, kind: "replace" | "paste", text }`) for that chat's composer to apply
  through its own edit path, so a replacement also ends the composer's template-slot session and a paste
  lands at its caret. Pending edits fold: a replacement supersedes everything before it and a paste
  appends to the pending text, which is what applying them one by one would produce.
  `consumeComposerEdit(sessionId, id)` clears the edit only while it is still that one. A runtime whose
  chat is not shown keeps the edit until its composer mounts. A **fire-and-forget** ext-UI frame
  (`notify`/`setStatus`/`setWidget`/`setTitle`/`setEditorText`/`pasteToEditor`/`notice`)
  that has **no runtime to land in** is held in **`extUiOrphans`** (bounded, newest 64) instead of being
  dropped, and **every** runtime-installing action — `openChatSession`, `hydrateSession` and `installSessionRuntime` — drains that
  session's frames through the shared `replayExtUiOrphans` the moment its runtime exists. The admission
  test is **"no runtime"**, not "unknown session": every kind except `setTitle` is reduced by
  `withRuntime`, so a session that merely has a tab or a `closedChats` entry would pass a "do we know it"
  test and then be dropped by `withRuntime` — neither applied nor buffered. **No path builds that state
  today** — `closeChatToHistory` keeps the runtime, `closeChatRuntime` has no production caller, and both
  `openTab` sites that place a chat tab are guarded by its runtime already existing — so this rule is a
  guard, not a live fix, and it is pinned by seeding the store directly rather than through an action
  sequence no user can perform. It starts earning its keep the moment anything places a chat tab before
  its transcript is hydrated. `setTitle` is
  the one exception, and it decides for itself: `renameChat` renames the tab or the `closedChats` entry
  and reports whether it found the session **at all**, so only a title for a session in neither map is
  buffered. Admission falls out of the rename instead of being computed beside it — one walk over
  `tabsByWorkspace`/`closedChatsByWorkspace`, not the same two predicates twice. A **dialog** (`select`/`confirm`/
  `input`/`editor`) is never buffered: it is one half of a round trip whose other half may already have
  been answered by another client or lost to a host restart, so a replayed one would block the chat on
  a question nobody is waiting for. Why buffer at all: the host publishes what an extension does in
  `session_start` *before* it answers the RPC that installs the runtime, so an unbuffered client silently
  loses every status, title, widget and notify an extension sets at startup. This is **not only the
  create path** — pi re-emits `session_start` (`reason: "resume"`/`"startup"`) whenever the host attaches
  a session from disk, i.e. on every chat opened after a host restart, and those paths install the
  runtime through `hydrateSession`, not `openChatSession`. **Known gaps:** the 64-slot ring is one global
  list, and the host broadcasts ext-UI frames to every client, so a burst of sessions attaching at once
  can evict frames a client still needs; and nothing purges frames for a session that is deleted or whose
  workspace is removed. Per-session buckets plus a purge on those two events are the fix when either
  becomes real. The host-wide **`models`** list stays global (not per session), plus
  **`modelsRefreshing`** — the awaited `model.refresh` in-flight flag — and **`modelsFresh`**, the
  *provenance* of that list: true only while it holds the installed result of an awaited forced refresh,
  which `NewWorkspaceDialog` needs before it may substitute a model the catalog lacks. It lives here,
  beside the list, precisely **because `models` is app-wide**: `setModelsForProviderVersion` (a guarded
  `model.list` snapshot, whose handler answers from before the detached refresh it starts) **drops** it in the same write, so authority
  falls with the list any consumer replaced — held as one consumer's local flag it would outlive its
  subject and confirm a removed model that `create()` then rejects. `beginModelsRefresh` captures and
  returns the current provider version; `finishModelsRefresh(version, RefreshedModels|null)` lands only a
  matching reply (list + provenance + cleared in-flight flag in one write; `null` = failed refresh — keep
  the current list *and* its
  provenance, since nothing was installed). Provenance comes from the **host's** `complete`, never from
  "a reply arrived": the host caps how long it waits for pi, so a reply can carry the registry as it
  stands while the pass that would settle it still runs — such a list is installed (it *is* current) but
  drops authority, since concluding a model is gone from it is exactly the mistake. **`dropModelsFreshness`** is the third writer: authority is
  given up *without* replacing the list, which is what a consumer activating must do **synchronously** —
  a flag an earlier consumer set can otherwise straddle the activation and let an inherited list pass as
  this opening's own truth before its own `model.list` reply lands. **`providerVersion`** is the monotonic,
  data-free `provider.changed` generation observed from the host; **`noteProviderChanged()`** atomically
  increments it and clears `models`, freshness, and any old refresh spinner. **`providerStatus`** is the one
  `provider.status` snapshot (`{ version, report, failed }`); **`providerStatusVersion`** is its invalidation
  generation, bumped by `noteProviderChanged`, every welcome, every successful untargeted login frame (also one
  for another login that `applyLoginFrame` keeps out of this client's open dialog), and
  `invalidateProviderStatus()`. **`installProviderStatus(version, report | null)`** installs only an answer to
  the current version (`null` = failed read: keep the last report, set `failed`); the single-flight read lives in
  `panels/useProviderStatus`. Both `model.list` and
  `model.refresh` replies install through version-guarded store actions, so no picker or older async reply can
  offer a removed runtime generation. Transport owns the guarded re-read; shell's quota controller treats it as an immediate closed-snapshot
  invalidation. Other catalog transport work lives in `chat/useModelCatalog`, not here (the
  store→transport edge stays type-only). The **in-app login** state
  **`activeLogin: LoginState | null`** (type from `auth`) is **flat + session-less** (a login runs on the
  Welcome screen before any session exists — routing it through a session runtime would drop its frames):
  the pure **`foldLoginFrame`** reducer lives here (as `reduceExtUi`/`reduceSessionEvent` do — `auth` stays
  presentational). **`reserveLogin()`** synchronously claims the global startup slot only while neither
  `loginStarting` nor a dialog is held; **`finishLoginStart()`** releases it on completion or failure.
  Providers and MCP share that slot; only the owning request's completion releases it, not a late
  `beginLogin` response. **`beginLogin(loginId, providerId, target?)`** opens the login, preserving a
  matching frame-created dialog (the frame can beat the response) and refusing to overwrite a different
  active login. Workspace removal retires its targeted MCP dialog; late start responses and frames for
  tombstoned workspaces cannot recreate it or strand the global login slot. A target without a
  `workspaceId` (an MCP sign-in started with no workspace open) is never tombstoned.
  **`applyLoginFrame(push)`** folds an inbound `provider.login` frame (creating `activeLogin`
  if the frame arrived first; ignoring frames for a different live login); both keep an MCP
  push's `target`, which is how Providers and MCP settings each open only their own logins,
  **`clearLoginInput()`** drops the live input the instant a reply is sent (no double-submit),
  and **`clearLogin(loginId?)`** dismisses it — only that login when an id is given, so a stale surface
  never drops a newer one; **`clearSettledLogin(providerId)`** is the post-connect handoff, clearing only that
  provider's finished (success/error) target-less login. A terminal frame for a login this client does not
  hold opens nothing (a superseded login's error reaches every client); it is kept as **`unheldLoginFrame`**
  so `beginLogin` can replay it when it was this client's own fast failure beating the start response. The **settings surface** state — **`settingsOpen`** +
  **`settingsSection`** (a const-object enum: `Providers`/`Models`/`Subagents`/`Mcp`/`Github`/`Appearance`/`Text`/`Chat`/`Layout`/`Keyboard`/`Updates`/`Terminal`/`Workspaces`/`Templates`/`Notifications`/`Privacy`/`Feedback`/`Extensions`/`Skills`/`Environment`/`Voice`/`Language`;
  the retired `Artifacts`, `LineWidth` and `Review` keys stay so old deep links still type-check, and
  **`RETIRED_SETTINGS_SECTIONS`** names where each moved — Layout, Text and Models — for `panels/settingsNav`
  to resolve) with **`openSettings(section?, settingId?)`** / **`closeSettings()`** / **`setSettingsSection()`** / **`closeSettingsSection()`**
  — lives here so the top-bar gear, Welcome provider warning, and update-ready shell affordance can deep-link
  without prop-drilling. Without a section, `openSettings` reopens the remembered one: `closeSettings` keeps
  `settingsSection`, in memory only, so the first open of a page load is Providers. **`settingsSectionOpen`** says whether the phone's sheet shows
  that section or the list over it: an open that names a section or setting and `setSettingsSection` set it with the
  section in one update, a plain open and `closeSettingsSection` (Back) clear it and keep the section remembered; the
  desktop dialog ignores it. A `settingId` (a
  `panels/settingsCatalog` id, or `shortcut:<command>`) is stored as **`settingsTarget`** in the same update;
  the dialog takes it once with **`consumeSettingsTarget()`**, which returns and clears it, and a close or an
  open without one clears it too. The client-local preference defaults the store starts from
  (`density`, `doubleShiftSearch`, `markdownOutlineSide`, `terminalCopyOnSelect`, `composerCollapse`,
  `resourcesCardPinned`, `resourcesCardEdge`) are one constant,
  **`CLIENT_PREFERENCE_DEFAULTS`**, which Settings' Reset reads too. The optional Update key is navigation only. Native
  updater snapshots/actions remain in `updates`' shell-local hook state; the optional **`hostUpdate`** lifecycle
  snapshot is host domain state, installed atomically from `server.welcome` or replaced by the one
  `host.updateAvailable` push. It remains visible through a temporary disconnect; a later welcome replaces or
  clears it. The ephemeral **`searchOpen`** plus **`openSearch()`** / **`closeSearch()`** is the render
  flag for the search palette ([[submodule-web-search]]), kept here so the global chord, the topbar button
  and an aggregate attention notification ([[submodule-web-notifications]]) open the same instance;
  **`searchSession`** advances on every `openSearch()`, so a notification click on an already-open palette
  remounts it on the empty query (its Waiting view). The palette's query, scope and selection are its own
  component state, never store state. The ephemeral **`shortcutsOpen`** plus **`openShortcuts()`** /
  **`closeShortcuts()`** is the keyboard-shortcuts dialog's render flag ([[submodule-web-shell]]), so its
  chord, the rail icon and the palette row open the one instance; its filter and section order stay
  component state. The
  client-local **`doubleShiftSearch`** + **`setDoubleShiftSearch()`** mirror the double-Shift preference
  `search` persists through the stable preference adapter (not host config: Sticky Keys and single-Shift
  IME conflicts belong to the client — the desktop adapter keeps it per backend profile and window, a
  browser per endpoint). **`terminalCopyOnSelect`** + **`setTerminalCopyOnSelect()`** follow the same
  rule for the terminal's copy-on-select switch, persisted by `shell`'s `terminalCopyOnSelectPreference`:
  the clipboard it writes belongs to the viewing device, so it is never host config.
  **`composerCollapse`** (default on) + **`setComposerCollapse()`** are the same kind of switch for the chat's
  idle island ([[submodule-web-chat]]), persisted by `shell`'s `composerCollapsePreference`: how much room the
  message box takes is a presentation choice of the viewing client. **`resourcesCardPinned`** (default
  off) + **`setResourcesCardPinned()`** are the Resources card's Pin, one value for every chat (user-settled),
  persisted by `shell`'s `resourcesCardPinPreference`; it has no Settings row (the card's Pin is its
  control), but Reset knows it like the other client keys. **`resourcesCardEdge: "header" | "bottom"`**
  (default header) + **`setResourcesCardEdge()`** are Settings › Chat › Background work card, persisted by
  `shell`'s `resourcesCardEdgePreference`; only newest first reads it, through
  **`selectResourcesCardEdge`** (oldest first is always `bottom`). The
  ephemeral **`notificationPromptOpen`** plus **`openNotificationPrompt()`** / **`closeNotificationPrompt()`**
  is the client-local render flag for the attention-notification permission preface (cadence/snooze and the
  trigger live in [[submodule-web-notifications]], never the store). The
  ephemeral **`surveyInvitationOpen`** plus
  **`showSurveyInvitation()`** / **`hideSurveyInvitation()`** is the render projection of the host's addressed
  survey invitation, cleared before each valid welcome. **`surveyWindowOpen`** is the one survey window both
  the invitation and Settings → Feedback open; **`openSurveyWindow()`** opens it and closes the invitation and
  Settings in the same update, **`closeSurveyWindow()`** closes it. **`inAppSurvey`** (written by
  **`setInAppSurvey`**) is the narrowed launched survey the Feedback pane and the window draw. Counts,
  dismissal and completion stay in host `feedback.json`. The **theme**
  preference state — **`theme: ThemeId`** (the retained opaque fixed choice), **`themeMode: ThemeMode`**,
  and optional **`systemThemePair: SystemThemePair`** — arrives through **`applyConfig(config)`** from
  `server.welcome` / the `settings.changed` broadcast. A welcome from a pre-feature host (or any malformed
  runtime mode/pair) is normalized on this read side to fixed mode, retaining its valid opaque `theme` and
  only a complete string pair. These are pure host values only: effective local
  appearance/id and the media listener never enter Zustand; the shell drives those through `themes`.
  Defaults remain fixed `DEFAULT_CONFIG.theme` with no pair, but while existing `welcomeGeneration === 0`
  shell retains the pre-React preference hint instead of applying those placeholders over it. Reusing that
  readiness edge avoids a second derived config-hydration flag; after the first welcome, disconnect/reconnect
  keeps the last authoritative config while a later welcome can replace it. **`terminalReplayKb: number`**,
  **`terminalWindowsShell: TerminalWindowsShell`**, **`composerGrowthLimit: ComposerGrowthLimit`**,
  **`questionPanelHeight`** (an invalid or absent value reads as the contracts default),
  **`chatLineWidth` / `fileLineWidth`**, their independent **`chatLineWidthBounded` /
  `fileLineWidthBounded`** switches, **`voiceInputEnabled`** (absent from an older host reads as on),
  **`customLayoutPresets: LayoutPreset[]`**,
  optional **`defaultModel: WireModel` / `defaultEffort: ThinkingLevel`** for new chats, the picker's
  **`favoriteModels` / `recentModels: WireModel[]`** (defaulting to `[]` so a pre-v77 host reads as "none"),
  **`analyticsEnabled: boolean`**, **`analyticsConsentConfirmed: boolean`**,
  **`notificationsEnabled: boolean`** (the attention-notification master toggle),
  **`subagentsEnabled: boolean`**, **`subagentMaxConcurrent: number`**, **`disabledExtensions: string[]`**
  (defaulting to `[]` so a pre-v82 host reads as "all on"), **`extensionSettings: ExtensionSettingValues`**
  (defaulting to `{}` so a pre-v105 host reads as "every declared default"),
  **`pullRequestFilters: Record<string, PullRequestFilter>`** (valid entries only; written through
  `transport`'s `rememberPullRequestFilter`, which sends one project's filter), **`keybindingOverrides:
  KeybindingOverrides`** (the host's `keybindings` map as sent, any non-object `{}`; the resolver in
  [[submodule-web-keybindings]] drops what it cannot use and `shell` ignores it below v123),
  **`jbcentralQuotaEnabled: boolean`**,
  **`jbcentralQuotaRefreshSeconds: number`**, and **`onboardingDismissed: boolean`** (absent ⇒ `false`) ride the same `applyConfig` fold (host-owned, fieldwise
  defaulted/validated from the contracts helpers so an older or malformed host snapshot cannot poison
  the store). `terminalWindowsShell` narrows through `isTerminalWindowsShell` and otherwise uses
  `DEFAULT_CONFIG.terminalWindowsShell`; `TerminalSettings` consumes both terminal fields, while terminal
  spawning remains server-owned — the Terminal, Line width, Chat, shared Layout catalog, Privacy, provider
  controls, and shell quota read sides. Analytics preference and confirmation default independently to false;
  the store never upgrades a preference to confirmation. A selector combines host capability, hydrated
  configuration, and absent confirmation to drive the one first-launch prompt; `selectOnboardingActive`
holds it (and the survey invitation) while the client-local **`onboardingWizard`** gate
(`pending | shown | hidden`, set by Welcome through `setOnboardingWizard`) is shown — including its done
screen, after `onboardingDismissed` is already persisted, until a project opens — or still pending on a
cold-start-shaped store (capable host, not dismissed, no open or recent projects). Project Home reads the same
selector to hide its Projects rail and pane, so onboarding has the whole window. Persisted preference priming
  and final choice updates converge through `applyConfig`; the dialog's visual draft remains component-local.
  **`chatMessageOrder: ChatMessageOrder`** is instead a client-local presentation preference, hydrated by
  the chat preference seam from host-qualified browser localStorage or the native shell's injected
  backend-profile/window-scoped adapter. It defaults oldest-first. `setChatMessageOrder` changes it
  without a server round trip, and `applyConfig` can never overwrite it. `ChatView` projects each
  runtime from order without rewriting canonical turns. **`markdownOutlineVisible: boolean | null`**
  (`null` until the reader shows or hides the Markdown outline) and **`markdownOutlineSide: "left" |
  "right"`** (default right) are client-local the same way: `shell/markdownOutlinePreference` hydrates and
  persists them, `setMarkdownOutlineVisible` / `setMarkdownOutlineSide` change them, and `applyConfig` never
  touches them. **`diffWrapLines: boolean`** (default false) is another client-local reading preference:
  `shell/diffWrapPreference` hydrates and persists it, `setDiffWrapLines` changes it without a host round trip,
  and `applyConfig` never overwrites it. **`density: Density`** (one of **`DENSITY_STOPS`** −2…2, guarded by
  **`isDensity`**, default 0) is the client-local interface density: `shell/densityPreference` hydrates,
  persists and applies it, `setDensity` changes it without a host round trip (an unchanged value keeps the
  state), and `applyConfig` never touches it. **`hiddenModels: ModelRef[]`** (`{ provider, id }` pairs) is a client-local model visibility
  preference with pure **`hydrateHiddenModels(list)`** / **`setModelVisibility(model, visible)`** /
  **`toggleModelVisibility(model)`** actions; the store touches no storage — `chat/modelVisibility`
  hydrates and persists it, and `applyConfig` can never overwrite it. **`selectPickerModels(models,
  hidden, keep)`** is the one filter every model picker's caller applies: it keeps catalog order and returns
  the visible models plus any `keep` entry (the current selection), so hiding never makes a picker lose
  the model it shows. The full catalog remains available in `ModelsSettings`' visibility configuration. The instantiated
  workbench frame, current/default preset id, and group limits are separate local values hydrated by
  `shell/layoutState`; `applyConfig` can never overwrite them. The
  **toast queue** — **`toasts: Toast[]`** (oldest-first) with **`pushToast(toast) → id`** / **`dismissToast(id)`**
  and the ergonomic **`toast.error/success/warning/info(message, title?)`** helpers (wrap `pushToast` so a non-React
  call site — a `.catch` in a fire-and-forget wire call — can fire one) — lives here so any surface can raise
  a transient notification. A toast may additionally carry `durationMs`, one `{ label, onClick }` action and a
  `slot`: a toast pushed into a slot replaces the slot's live toast under a fresh id, so its timer and
  entrance restart (the page-zoom toast, so each zoom step replaces the last);
  `panels/Toaster` renders that action through Radix `ToastAction` and otherwise owns timeout/swipe closure
  (errors persist until dismissed). `pushToast` **coalesces an identical actionless live toast** (same
  variant/title/message/duration — a retried failure returns the existing id instead of stacking a twin),
  never coalesces actionable receipts whose callbacks name different inverses, and applies the **5-toast cap
  only by evicting the oldest actionless notifications**. Actionable receipts remain until their own bounded
  duration closes them or the user dismisses them; if actions already exceed five, a new actionless toast is
  the cap's eviction candidate rather than an Undo receipt.
  It's the home for a **rejected wire call with no better place to land** (no chat tab to host an error turn),
  complementing `appendErrorTurn` (which handles the in-chat case).
  **`packagesVersion`** + **`bumpPackagesVersion()`** is the same shape for installed pi packages: the
  transport bumps it on `packages.changed`, and `panels/ExtensionsSettings.tsx` re-lists off it.
  **`extensionCatalog`** (`ExtensionCatalogRead`: the host's `extension.list`, `loading` or `failed`) is the
  one copy of the extension catalog — built-in and installed rows — written whole by
  **`installExtensionCatalog`** from `transport`'s `refreshExtensionCatalog`. `installWelcomeSnapshot` resets it
  to `loading` only when the welcoming host's protocol differs from the previous welcome's, so a reconnect
  to the same host keeps the rows on screen until the new list lands. Its selectors:
  `selectBuiltinExtensions` (the Extensions page's built-in items — every row of an older host, `kind: "builtin"`
  from v131), `selectInstalledExtensions` (installed rows in host order), `selectInstalledWebHalves` (the
  `{ name, api?, url, styles?, shadowed?, serverTools? }` set (`api` is the manifest version from `entry.web` only) (`serverTools` is the entry's `tools`, the names its server half registers) the page must have loaded — switched-off ones included — `null` while unknown,
  empty for a host older than v131), and the gates `selectSupportsInstalledExtensions` (v131) and
  `selectSupportsExtensionBrowse` (v132).
  **`disabledPackages: string[]`** mirrors `disabledExtensions` from the settings broadcast; the
  Extensions page uses it only to compute the next whole list for `settings.update` — what a package
  row *shows* is the catalog's `enabled` (the host's effective state, which a `packages.changed` push
  refreshes after every switch flip), never a client-side reading of this list.
  The host-wide **`templatesVersion: number`** counter + **`bumpTemplatesVersion()`** (increment) is a bare
  invalidation signal, the same shape as `fsChangesByWorkspace`'s `tick` below — **`panels/TemplatesSettings.tsx`**
  and **`chat/TemplateEditorDialog.tsx`** call it after a `template.save`/`delete`, and the Templates
  settings panel's own lists refetch off it (its `useTemplateList` fetch generation). It is deliberately
  NOT a freshness source for the composer's `/` menu — that fetch runs uncached on every menu open,
  since files also change outside the app where no in-app counter can see (see `chat/SPEC.md`'s Template
  slots section); the store holds only the counter, never fetches. The **live-refresh signal** —
  **`fsChangesByWorkspace: Record<workspaceId, { tick, paths, truncated }>`** with
  **`noteFsChanged(payload)`** (folds a `workspace.fsChanged` push: `tick` increments per frame;
  `paths`/`truncated` are the last batch) — panels select their workspace's entry and refetch on `tick`
  change (the store holds only the signal, never fetches; `applyWorkspaceRemoved` drops a removed
  workspace's entry). **`fsChangedPaths(batch)`** reads a batch as its paths, or `null` when it is truncated
  or pathless (anything may have changed) — one rule for `useLiveTabContent` and the resource host.
  **`selectFileChangeSince(state, previous, workspaceId)`** answers a store transition the same way and
  also answers `null` for a new connection, because pushes lost while disconnected are never replayed; the
  resource host's `subscribeFileChanges` uses it, so a mounted `ResourcePreview` re-reads after a reconnect. The **review slice** — **`reviewsByWorkspace: Record<workspaceId,
ReviewSnapshot>`** with **`setWorkspaceReview`** (a `review.get` read landing) and
**`applyReviewChanged`** (folds a `review.changed` push — full snapshot, idempotent; every client,
including a mutation's initiator, converges here — no optimism); `applyWorkspaceRemoved` drops the
entry; the pending-draft count is a selector (`selectReviewDraftCount`), never duplicated in
components. The **Skills-reload badge** rides the same tick without a separate signal:
  `noteFsChanged` also folds **`skillChangeTickByWorkspace: Record<workspaceId, tick>`** — the tick of the
  most recent *skill-relevant* batch, from the host-authored `payload.skillChange` semantic (`detected` for
  a concrete project-skill path, `unknown` for a genuinely pathless uncertainty, `none` for concrete
  non-skill churn). It is independent of the capped generic `paths`/`truncated` pair, so a large build cannot
  masquerade as a skill change and a skill event after the path cap is not lost; it stays *accumulated* so a
  later non-skill batch never clears it. A fresh watcher's synthetic startup nudge remains conservative
  `unknown`. Transport's centralized skill-load preparation awaits `workspace.watchReady`, folds a duplicate
  unknown fallback unless the watcher was already known ready (the event push may have died during
  reconnect), then captures the load's baseline tick. The newly loaded session stays clean; a real skill
  frame after readiness remains newer than the baseline. Each chat records
  **`skillsSyncedTickBySession: Record<sessionId, tick>`** = the tick it loaded skills at.
  It advances **only when resources are actually (re)loaded against current disk**: a fresh
  `openChatSession`, a disk-only `hydrateSession` attach, and **`markSkillsSynced(sessionId, syncedTick)`** on
  a successful reload (`markSkillsSynced` is **monotonic** — `Math.max`, so an out-of-order reload completion
  can't move the baseline backward — and a **no-op for a disposed session**, so a late completion can't
  resurrect an entry dropped by `closeChatRuntime`/`clearWorkspaceState`). A **live** `hydrateSession` restore
  reuses the server session's already-loaded skills (`getMessages` returns only the transcript, no reload)
  which the client can't date, so it advances **nothing** — the chat stays *conservatively stale* if a skill
  change has been observed, never falsely clearing. That
  `syncedTick` is the workspace tick captured at the **start** of the skill-loading round-trip, immediately
  after the shared `workspace.watchReady` preparation (`selectWorkspaceTick`, snapshot by the caller before
  `session.create`/`reloadResources`; a `getMessages` transcript read snapshots before its request and does
  not wait for readiness), **not** at completion — so a skill change whose
  `fsChanged` frame folds while the load is in flight (which the load did not see) stays past the baseline
  and keeps the badge lit rather than being silently absorbed.
  The selector
  **`selectSkillsStale(state, workspaceId, sessionId)`** = `skillChangeTick > syncedTick` — store-derived
  (survives `ChatView`'s tab-switch remount) and per-session (a sibling/newer chat that loaded the current
  skills is not flagged; a reload clears only its own). `updateFileTabContent` writes content, `ResourceMeta`,
  and the captured fs tick together. Its diff twin, `updateDiffTabContent`, additionally writes both sides'
  metadata, the resolved original oid, and `loadedTarget`; a `DiffTab` is stale in either the fs-tick or review-target
  dimension, and neither identity may outlive the content it describes. The transient
  A **`reveal-tool` `LayoutIntent`** is the arrangement-agnostic request to reveal/focus a singleton
  side tool; the shell layout integration consumes it and resolves the tool's current saved location.
  **`changesRequest`** and **`specRequest`** (with an optional `line` to open the spec at) add an
  optional path/item target to that reveal and carry a
  browser-local request-time center destination without exposing layout concerns to feature views. Async
  resolution carries the local
  destination group's navigation-clock stamp captured at click time: if later attention overtakes it, the
  tool may still highlight the item but the stale completion cannot steal focus. Both intents are consumed
  after handling so remount/re-read cannot replay a structural open. Two fields remain necessary because a
  gitignored spec belongs to the spec graph, not the git-derived Changes view.
  **`specsByWorkspace`** +
  **`setWorkspaceSpecs`** hold each workspace's `spec.graph` snapshot (fetched by `panels`'
  `useWorkspaceSpecs`, kept fresh on the workspace fs tick) so
  the chat's turn divider can classify a written path as a spec off the very snapshot the Specs panel
  renders — one definition of "this file is a spec", via the **`specPathMatcher(nodes)`** selector; dropped
  with the workspace in `applyWorkspaceRemoved`. `setWorkspaceSpecs` **keeps the previous array identity when
  the re-read found no change** — most fs ticks touch no spec, and a fresh identity would invalidate
  `ChatView`'s matcher memo and re-derive every open chat's whole transcript about once a second.
  **`openDoc(tab)`** caches and places either a resolved **`DocTab`** or a **`PlanTab`** (`kind: "plan"`,
  id `${workspaceId}:plan:${sessionId}` — one page per chat, re-open focuses) or an **`ExtensionTab`**
  (`kind: "extension"`, an extension panel with its `titleKey` and flat string `params`; always a keep,
  one per (extension, panel, params) by resource identity, so a re-open focuses it; no session, so
  `editorSessionId` is `null`). A **`ResourceTab`** (`kind: "resource"`, one chat resource's detail —
  `sessionId` + `resource` + `resourceId`, id `resourceTabId(...)`) opens through `openTab` like a file: it
  is preview-eligible, `editorSessionId` is its chat's, so it is pruned with that chat's session (deleted, or
  missing from the host catalog) — closing the chat *tab* keeps it, and
  `selectLayoutTabPreview` tells whether a tab is its group's preview. Local placement persistence
  keeps only resolver kind + durable session identity, never cached content. `PlanPane` reads the host-owned
  plan live, so the page has no snapshot to go stale. **`DiffTab`** is one renderer-dispatched changed file over **one diff scope** (id `${workspaceId}:diff:${scopeKey}:${path}` — one tab per *(file,
scope)*: **the scope is part of a tab's identity**, because a tab's content must never change meaning
because the Changes tool's scope flipped underneath it; the tab carries its own `scope`, which is also what
`DiffPane` re-reads with, never the panel's current one). That is the `GitDiffTab` half of the `DiffTab` union;
the other half, `FileComparisonTab`, compares two workspace files (`before` + `path`, no scope or loaded sides
— see `panels/SPEC.md`), and `isFileComparison(tab)` tells them apart.
**What a tab's identity fixes is *which scope* it shows — the kind, plus the sha for a commit scope.** A
branch-scope tab means "this file vs the workspace's **current** review target", and that target moving —
because commits landed on the branch, or because the user re-pointed it — is the same live-refresh contract
as the worktree changing underneath the tab, not a change of meaning; the target ref therefore does **not**
belong in the tab id (a branch name pins nothing — only a commit sha is immutable, and it is already in the
id). What it *does* require is that the tab re-read when the target moves: `selectDiffTabTargetRef` is that
second live dimension (see `panels/SPEC.md`'s live-refresh contract) — and that the tab **records the target
its content was actually read against** (`DiffTab.loadedTarget`, required, written by every content write).
Panes mount only while their resource is locally selected, so without that record a diff whose target moved
while it sat in the background would mount with the new target already in hand, conclude nothing changed, and show the *old*
target's diff under the new target's label; the cached value is what the mount compares against. `FileTab`
and `DiffTab` share `rendererId` plus opaque `viewState`, written by workspace-explicit `setTabRenderer`
and `setTabViewState` so an unmount callback settling after a workspace switch still updates its owning tab.
The registry owns view-state interpretation; changing renderer or phone/desktop implementation drops the
prior opaque state, and each implementation rejects state it cannot interpret. A `FileTab` may also carry
a **`reveal`** (`FileReveal`: `line`, optional `column` / `length`, and a `tick`) written by
`revealFileTab(workspaceId, path, at, rendererId?)` — the open-at-a-line request Find in Files makes
after `openFileInTab`: it finds the workspace's file tab by path, bumps `tick` so the same line reveals
again, and when a renderer id is named switches the tab to it (dropping the opaque `viewState`, as
`setTabRenderer` does) so a Markdown or HTML file opens at its source line. The pane forwards it to the
renderer, which reports the `tick` it applied; **`clearFileTabReveal(workspaceId, id, tick)`** then drops
the reveal (only while it still carries that tick, so a newer reveal survives), so a remount restores the
tab's saved `viewState` instead of jumping back to the hit. Like `rendererId` and `viewState`, the reveal
lives only in this client's tab cache, never in the persisted layout document. Diff-only presentation keeps
`view` split|inline via
`setDiffTabView` (an explicit user choice; absent means the pane adapts to its width) and
`ignoreWhitespace` via `setDiffTabIgnoreWhitespace`. Automatic layout never writes this field, so a
manual choice remains with that tab across resizing and remounts. Legacy persisted
`view` on file documents and `rendered` on diff documents are outside the accepted cache shape and are
ignored on read; no migration state exists. Opened by `ChangesPanel` at the `keep` intent (double click /
*Open as tab*); a single click opens the **`ChangesTab`** instead. **`ChangesTab`** (`kind: "changes"`, id
`tupleKey("changes", workspaceId, scopeKey)` computed by `changesTabId` — one per *(workspace, scope)*) is the review surface over
**every** changed file of one scope. Like a `DiffTab` its scope is part of its identity and the target ref
is not; unlike a `DiffTab` it carries **no content** — the pane reads `git.status` and each section its own
`git.diffFile`, so the persisted layout tab is just kind + id + name + scope and reload hydration rebuilds the
tab without a request. What the tab *does* own is review progress: `viewed` paths, `activePath` (the section
at the top of the viewport, or the file shown in One-file mode; `ChangesPanel` highlights from it), per-path
collapse overrides over the scale defaults, a one-shot `reveal` (`{ path, tick, commentId? }`, written by
`openChangesTab` and consumed by the pane in one `consumeChangesTabReveal` write that also lands
`activePath`, the section's expansion and a finding's `reviewFocusRequest` aimed at the tab's scope), `view` split|inline +
`ignoreWhitespace` for all sections, and per-path `rendererId` / opaque `viewState` written through the
workspace-explicit `setChangesTabSection*` actions (an identical view state is not a write). Each section also holds opaque `reviewDrafts`, updated by a workspace/tab/path/key-explicit
functional action. They survive renderer/view-state changes but not tab close or reload; writes cannot
recreate a closed tab. The first scratch write keeps the preview without navigation, and no scratch write
is a host review mutation. Renderers own the scratch shape and stale-selection policy.
The stacked-vs-one-file mode is **not** on the tab: `changesLayout` (`"stacked"` default |
`"single"`) is app-wide like `changesView`, a reading preference rather than a property of one review.
The tab is preview-eligible like `FileTab` and `DiffTab` — until it holds progress: the first `viewed` or
`kept` write (`recordChangesTabProgress`) also keeps its canonical layout placement, in the same `set`,
so restored and split-group previews cannot evict the reader's marks just because the legacy preview
mirror is empty or names another group. Keeping the last hunk records file and hunk progress atomically;
bulk viewed updates are one write rather than one store notification and array copy per file. Progress is **session-scoped**:
`viewed`/`kept` live on the tab object only, a reload rebuilds the tab empty, and a viewed file does not
lapse when the agent rewrites it (kept hunks do, through their content key) — persisting viewed per file
hash across reloads is the known follow-up, not an accident.
**`turnsByWorkspace`** holds each workspace's host-recorded agent runs (`TurnChangeSet[]`, oldest first
by `startedAt`, deduplicated by id and capped at 30 like the host). `applyTurnChanged` seeds an unloaded
workspace as well as replacing an existing receipt. `setWorkspaceTurns` takes the `workspace.turns`
answer, the immutable list captured before that read, and its connection generation. It replaces the
baseline with the snapshot, then overlays current receipts whose object identities were absent from the
baseline: a push during initial/reconnect hydration wins, including a replacement of the same id, while
unchanged baseline entries omitted by the host are pruned. Both write paths apply the same ordering,
deduplication and cap. No separate push buffer or revision map is needed; the single loader retains only
the bounded baseline beside the bounded store list. Disconnected/old-generation responses are no-ops;
workspace removal drops the list and its tombstone rejects later snapshots and pushes. The list is read
by the chat's turn dividers (the round's receipt) and by the Changes scope menu (*Last turn*). The shell
is the one loader (`useLoadWorkspaceTurns`, re-reading `workspace.turns` on every connection generation
so a run that settled while the socket was down still arrives); every other consumer only reads through
`useWorkspaceTurns`.
**`requestChangesView(workspaceId, path | null, scope?)`** gained two optional dimensions for the chat's
*Review turn* action: a `scope` lands on `diffScopeByWorkspace` atomically with the reveal intent, and a
`null` path means "open the review tab for that scope" rather than "reveal this file". It reveals the
**Files** tool and sets **`filesMode: "changed"`** in the same write, as does **`revealChanges(workspaceId)`**
(the chat's commit receipt); `filesMode` (`"all"` default) is app-wide and session-only like `changesView`.
**`filesTreeByWorkspace`** (read through **`selectFilesTreeView`**, a stable empty view when absent) is the
Files tree's remembered look per workspace: All-mode `expanded` folders, Changed-tree `changedCollapsed`
folders (one set for every scope), `scroll` per view (`all` / `changedList` / `changedTree`, each tagged with
the scope and compare target it belongs to, so another scope or target branch starts at the top), and `seenActivePath`. **`revealInFiles`** expands
every ancestor of a path and records it as seen in one write, so the auto-reveal can tell on return whether
the active file changed meanwhile; **`revealFolderInFiles(workspaceId, path)`** is the explicit folder
reveal (a terminal folder link) in one write — `filesMode: "all"`, the folder and its ancestors expanded, a
`reveal-tool` intent for **Files**, and the transient **`filesRevealRequest`** (`{ workspaceId, path }`,
dropped with its workspace in `applyWorkspaceRemoved`, cleared by **`clearFilesRevealRequest`** once the tree
has taken it, and dropped by a store subscription as soon as another workspace — or none — becomes active, so
a request whose Files panel never mounted cannot fire later), leaving `seenActivePath` alone; every write is idempotent (an unchanged view keeps its identity) and a
removed workspace's view is dropped in `applyWorkspaceRemoved`. Persistence lives outside the store, in
`panels/filesTreeState`. **`fileClipboard`** (`setFileClipboard`) is the in-app clipboard Files and
Artifacts share: one `{ workspaceId, path, cut? }`, where `cut` turns the next Paste into a move;
session-only, dropped in `applyWorkspaceRemoved` with its workspace.
The Artifacts tool's slices are per workspace: **`artifactsByWorkspace`** (`setWorkspaceArtifacts`, the
host's `artifacts.list` snapshot), **`artifactsTickByWorkspace`** (`noteArtifactsChanged`, bumped by the
`workspace.artifactsChanged` nudge and read through `selectArtifactsTick`) and **`artifactsSeenByWorkspace`**
(`markArtifactsSeen`, a watermark that only moves forward; the first snapshot of a workspace seeds it) and
**`artifactsTreeExpandedByWorkspace`** (`setArtifactsTreeExpanded(workspaceId, paths, expanded)`,
`collapseAllArtifacts`; the Tree view's open folders), all dropped in `applyWorkspaceRemoved`, plus the
app-wide **`artifactsShowIgnored`** toggle and **`artifactsView`** (`setArtifactsView`, `"outputs" |
"smart" | "list" | "tree"`, `null` until the user picks one); the seen watermarks, the open folders (Smart's
group and chip ids included), the toggle and the view hydrate from per-client preferences
(`hydrateArtifactsPreferences`). **`selectArtifactsView`** resolves the view the panel shows (an explicit
choice while it is offered, else Outputs when **`selectArtifactOutputsOffered`** — host v128 and an
enabled extension whose catalog entry `publishes`, whatever its name; while the catalog is unread, or on a
host that marks no publisher, the `outputs` extension not in `disabledExtensions` — else Smart when
**`supportsArtifactRoles`** holds, else List), and **`selectArtifactsRoundFilter`** maps it to what the
chat divider's artifacts chip lists (`published`, `results` or `all`).
**`pasteIntoComposer(sessionId, text)`** (Artifacts' Mention in chat) applies the same composer edit an
extension's `pasteToEditor` request does, so both paste at the caret the same way.
**`selectActiveFilePath`** is the path of the active file or diff tab, else `null`.
**`diffScopeByWorkspace`** + **`setDiffScope(workspaceId, scope)`** hold *what* each workspace's Changes
panel is diffing (read through **`selectDiffScope`**, which defaults to the shared, referentially stable
`BRANCH_SCOPE`); keyed **per workspace**, not app-wide like `changesView`, because a scope belongs to that
branch's review — a commit sha means nothing in another worktree — and dropped with the workspace in
`applyWorkspaceRemoved`. **`panelViewStatesByWorkspace`** is the extension tabs' view state, one JSON-like value per tab (its
resource identity) under the workspace, written by **`savePanelViewState`** (an `undefined` value forgets
it) and read through `getState()` (`selectPanelViewState`) when a panel mounts — a save re-renders
nothing. A save whose owner is gone writes nothing: a key with no tab of that identity left in the
workspace's view is refused in that one action, so a panel's unmount flush after its tab closed cannot
write the key back. `closeTab` drops a cached extension tab's value, **`dropPanelViewState`** drops a
closed tab's by its identity (the shell calls it on every committed extension-tab close, since a tab
restored from the layout has no cache), and `applyWorkspaceRemoved` drops the workspace's entries.
`layoutState` persists the values with the layout, and `hydrateLocalLayoutState` installs the ones it
read back (`panelViewsByWorkspace`) under any saved since the page loaded
([[submodule-web-shell-layout-state]]). The transient **`chatLocationRequest`** — the
  history-search jump and an extension panel's *Open in chat* (`PanelHost.openChat` with an anchor)
  deep link; the requester activates the target project+workspace, the workbench shell integration
  opens/hydrates the target
  chat, `ChatView` consumes + clears — is **`ChatLocationRequest { workspaceId, projectId, sessionId,
  messageIndex, anchorText, toolCallId?, approximate?, navigation? }`** (`toolCallId` asks for that call's
  row, `approximate` marks an anchor that is the nearest shown ancestor), set by **`requestChatLocation(req)`** (which captures and
  advances an already-hydrated destination group's local clock *before* switching workspaces, and sets `selectedProjectId` +
  `activeWorkspaceId` **atomically**, the same invariant `activateWorkspace` upholds, since the target chat
  can live in a different project/workspace than the one the search ran from — the caller
  `useHistorySearch.openMessage` loads the destination project's workspaces first when absent) and cleared
  by **`clearChatLocation()`**; the target's anchor resolves against the runtime's `turnIdByMessageIndex`
  (see `chat/SPEC.md`'s hydration bullet), falling back to the newest `anchorText` match when absent.
  The sibling transient **`historyOpenRequest { id, sessionId }`** — set by **`requestHistoryOpen(target)`**,
  cleared by **`clearHistoryOpen()`** — carries the shell's app-wide `Ctrl+R` to a chat, which opens (or,
  when already open, re-scopes) its history overlay; it goes through the store precisely because the chord
  fires outside the chat subtree entirely (see `shell/SPEC.md`'s "Global chords"). The target comes from
  **`selectHistoryTarget`** (the locally selected chat, else the workspace's newest chat) and the action
  atomically queues the workbench selection with the request; the request id correlates overtaken cleanup,
  and the intent carries the chat resource so a cache/placement id alias (including an id collision resolved
  by placement-only minting) still selects semantically. That selection deliberately does not focus the tab,
  because the mounted history query owns focus. The shell updates the group's local attention so the target
  body mounts and consumes the request without publishing a structural snapshot. The third sibling,
  **`composerFocusRequest { workspaceId, sessionId | null, navTick, dismissHistory? }`** — set by
  **`requestComposerFocus(workspaceId, sessionId?, { dismissHistory? })`**, cleared by
  **`clearComposerFocusRequest()`** or, by the chat that takes it,
  **`serveComposerFocusRequest(sessionId, waitingToolCallId)`**, which in the same write records the call
  that chat's host was waiting on (the chat derives it; the store imports no `chat` code) as its
  runtime's `composerFocusWonOver`, so **`selectQuestionMayClaimFocus(sessionId, toolCallId)`** denies the
  focus claim to that question alone, across the chat's remounts ([[submodule-web-chat]]) —
  carries a palette pick's "type next" intent to the destination chat. It is stamped with the workspace's
  navigation tick instead of queuing a selection, so it never changes which tab shows:
  **`selectComposerFocusRequested`** holds only while that workspace is active, its tick is unchanged (a counted tab
  switch or another navigation expires it), the session matches when one is named, and the chat is attended
  (`selectChatAttended`; with `dismissHistory` — the `Mod+L` chord — its own history overlay does not count,
  `selectChatAttended(..., { ignoreHistory: true })`). A chat that mounts late (hydration, a route target opening its tab) still takes it.
  **`selectComposerFocusRequestStale`** marks a request that can no longer be consumed: its workspace is no
  longer active, its tick moved, or the destination's layout is loaded and its attended center tab is
  something other than the requested chat. It waits while the layout or the attended tab is still missing,
  and while a chat row's route target for that session is pending. A request left waiting for a chat that
  appears later through an unrelated path (another group taking focus, a closed tab) would steal focus from
  whatever the user was doing, so the shell drops a stale request as soon as the destination settles. The `EditorTab` (`FileTab`
  | `ChatTab` | `DocTab` | `DiffTab` | `ChangesTab` | `PlanTab` | `ExtensionTab`) + `TerminalTab` + `ClosedChat` + `SessionRuntime` types.
  (Chat *render* types + renderers live in the `chat` module.) The pure context
  selectors in `selectors.ts` resolve the active `Workspace`, its owning project id, and the shell's context
  project from those canonical ids and collections; derived active-project state is never stored separately.
- **Public surface (barrel):** `useAppStore`; `selectActiveWorkspace`, `selectWorkspaceById` (the
  one lookup for "the workspace with this id" — `selectActiveWorkspace` is it applied to the active id, and
  `openFileInTab`/`ChatView` read the worktree root through it),
  `selectCanRenameChat` (the one protocol-capability derivation shared by ChatView and shell controls),
  `selectWorkspaceTerminals` (the host-owned terminal catalog; the layout visibility gate derives mounted
  identities from its supplied document + local attention, while host attachment remains exclusive per terminal),
  `selectActiveWorkspaceProjectId`, `selectHistoryTarget` + `HistoryTarget` (the shell's `Ctrl+R` routing
  target: the locally selected chat resource, or the workspace's newest chat otherwise),
  `selectContextProject`, **`selectContextRepoProject`** (the repository new work is created in — the
  context project unless it is the Chats container, else the selected or first repository; the dialog,
  `Mod+N` and the palette read this one), the **chats without a project** selectors — `isChatWorkspace`,
  `isChatsContainer`, `selectRepoProjects` (every repository listing and fallback, incl.
  `reconcileProjectNavigation`'s project loss), `selectChatsContainer`, `selectChatWorkspaces` (newest
  activity first), `selectChatWorkspaceTitle` (the host's `SessionStateRecord.title`, also the first
  answer of `selectKnownChatTitle`), `selectChatWorkspaceFirstPrompt` (the conversation's
  `selectChatFirstPrompt`, for the unnamed chat's label), `selectActiveRepoWorkspaceId` (the active
  workspace unless it is a chat, for repository-scoped settings such as pi packages), `selectHasTextSearchScope` (Find in Files has a
  root: the active workspace, else a context project that is not the Chats container), `supportsProjectlessChats`; the `chatContinuations` slice
  (`applyChatContinuation` from the `chat.continuation` push or a status read — host-owned phases by
  operation id, read by the transcript's continuation card and by `chat/continuations`' follow and
  reconnect reads) and
  `initiatedContinuations` (`noteInitiatedContinuation` / `forgetInitiatedContinuation`: the gestures
  this client made, the only ones it follows) — the layout placement selectors (recursive center plus left/right/bottom auxiliary
  groups), `selectLayoutToolShowing` (a tool is its group's selected tab in an unfolded pane of a visible
  region — whether Review shows), `selectAttentionCenterTab` (the selected resource in local last center focus),
  `isNavigationChange(state, previous)` (a change of the active workspace, the selected project or a counted
  tab switch — what overtakes a pending palette pick, route restore or `chat`'s `openWorkspace`),
  `selectCurrentRouteChatTarget` (exact-chat intent only while its workspace and stamped navigation remain
  current), `selectSkillsStale`, **`selectDiffScope` + `BRANCH_SCOPE`** (what a workspace's
  Changes panel is diffing, defaulting to the shared branch-scope constant), **`selectDiffBaseRef`** (the ref
  it is measured against — the client-side mirror of the host's one resolution), **`selectDiffTabTargetRef`**
  (that ref *as an open diff tab's live dimension*: the target for a branch-scope tab, `""` for a
  commit/uncommitted one whose sides can't move — derived here, never re-assembled in a panel),
  `selectChangesTabSection` (one Changes tab section by workspace, tab and path — the review-draft
  persistence reads its scratch slots through it), `selectChangesTabRendererIds` (path → selected renderer
  id for a Changes tab's sections, read with `useShallow` so the review toolbar's capability gate ignores
  draft and view-state writes),
  `selectWorkspaceTick` (the sync-baseline snapshot), `selectWorkspaceSessionIds` (deduplicated local chat
  placement + history membership used as a reconnect-reconciliation baseline), normalized session-state
  selectors/actions (exact session + workspace/project needs-input/working/unread-finished rollups, direct
  activation, ready exact-completion acknowledgement), `matchesWorktreePath` (line an agent-reported path — relative or absolute — up against a worktree-relative
  one; shared by the Changes deep link and the spec classifier. The suffix rule is for **absolute reports
  only** and is anchored at a separator: unanchored, `/wt/src/a-foo.ts` would match `src/foo.ts`; applied to
  relative reports, `module-b/SPEC.md` would match the *root* `SPEC.md`) + `specPathMatcher` (is a written
  path a spec-graph node?);
  `selectCatalogModel` (a model ref resolved against the **live** `models` list — a session's own `model`
  is the snapshot it was created with, so host-computed facts on it, today `thinkingLevels`, are read
  through this; callers fall back to the snapshot when the ref has left the catalog);
  `selectPickerModels` + `ModelRef` (the hidden-models picker filter above);
  the MCP derivations `deriveMcpServerRows` + `McpServerRow` / `McpRowState`, `MCP_STARTING_BOUND_MS`,
  `selectMcpRead` + `McpRead`, `selectMcpWorkspaceStarting`, `McpWorkspaceProjection`, `selectSupportsMcp`,
  and the resource helper `orderMcpResources`; `selectSupportsProjectTrust` (the
  `PROJECT_TRUST_PROTOCOL_VERSION` gate for the trust summary and the pi-level resource grant);
  `selectSupportsServerFallbackRepair` (the `SERVER_FALLBACK_PROTOCOL_VERSION` gate for the chat's
  rejected-fallbacks repair);
  `toast` (the fire-from-anywhere helper),
  `Toast` (type), the prompt-image draft model `newPromptImagesState` + `PromptImagesState` /
  `PromptImage` / `PromptImageError` (`chat`'s `usePromptImages` shares it for dialog-local drafts), web-local frame/workspace-view/attention selectors and atomic actions, resource render-state types
  (file/diff/virtual-document/plan/chat), `TerminalTab`, `ClosedChat`, `SessionRuntime` +
  `EMPTY_RUNTIME` (ChatView's pre-creation fallback), `ChatLocationRequest` (type), `reduceSessionEvent`.
- **Allowed deps:** `contracts` (`Project`/`Workspace`/`Model`/`ThinkingLevel`/`SessionStats`/
  `SlashCommandInfo`/`ExtUiRequest`/`LoginPush`/`WorkspaceFsChangedPayload`/`LayoutPreset`/`AppConfig`/`ThemeId`;
  `DEFAULT_CONFIG` for the pre-welcome default; `PiEvent`/`LoginFrame`, **type-only**); `lib` (the shared
  path + array + canonical-message primitives — `normalizePath`/`isAbsolutePath` for
  `matchesWorktreePath`, `shallowEqualArrays` for the snapshot-identity guard, `userText` plus the skill
  invocation parser/matcher for user-message echo reconciliation, the MCP attention/active predicates; a
  leaf, so the edge adds no cycle); `chat`
  (`ChatTurn`/`ToolResultState`/`AttachedImage`, **type-only**); `auth` (`LoginState`, **type-only**); `transport`
  (`ConnectionStatus`, **type-only**); `@thinkrail/locales` (default chat/terminal names, settled-reason
  copy and toasts, resolved when created); `zustand`.
- **Forbidden:** `server`/`shared`/`pi`; importing `panels`, shell runtime (the web-local layout state edge is type-only), or transport runtime.
