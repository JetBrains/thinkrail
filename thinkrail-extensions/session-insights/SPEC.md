---
id: module-ext-session-insights
type: module-design
status: draft
title: Session insights extension
parent: module-thinkrail-extensions
depends-on: [module-pi-session-insights, module-extension-sdk]
references: [submodule-server-extensions, submodule-web-extensions, submodule-web-shell, submodule-server-history, module-ext-hint-mode, web-spacing]
tags: [extensions, session-insights]
---

## Responsibility

The ThinkRail halves of session insights: a local, on-demand breakdown of the user's past pi sessions,
per project or across all of them. The figures come from [[module-pi-session-insights]] on the host;
nothing leaves the machine. It is the first consumer of extension queries and panels
([[module-thinkrail-extensions]]).

- `./server` is the descriptor `session-insights` with `extensions: []` (no tools, skills or session
  factories), `supersedesPackages: ["@thinkrail/pi-session-insights"]` (see *Decisions*), `apiVersion`
  from the core and thirty-two queries: `sessions.list`, `session.summary`, `session.overview`,
  `project.overview` (the project Overview's cards: the summaries' at once, the digests' once the
  scope's are built), `session.trace`, `event.get`, `event.anchor`, `trace.search`, `session.timeline`,
  `session.analysis`, `error.detail`, `session.subagents`, `subagent.get`, `session.context`,
  `request.diff`, `session.cost`, `session.files`, `file.detail`, `stats.usage`, `stats.hotspots`,
  `findings.list`, `findings.hide` (a write: a finding's hidden flag in `dataDir`; it answers once the flag is
  written and then refreshes, in the background, the remembered tallies of the projects whose digests are
  complete — a failure there is logged, never the hide's, and the badge re-asks `findings.count` anyway), `findings.count`
  (a project's visible findings for a badge, from warm digests else as remembered in `dataDir`; it never
  revalidates the index or builds a digest),
  `stats.sequences`, `slices.compare`, `sessions.align`, `search`, `labels.get`, `labels.set` (a write:
  a session's labels and note in `dataDir`), and `export.html`, `export.trace` and `export.fixture` (writes
  into the asking workspace's artifacts folder, see *Exports*). `session.trace` and
  `event.get` take an optional `childId`, resolved to a transcript in the session's child directories
  (unknown ids answer `found: false`). `sessions.list` takes `fresh: true` (revalidate the index now),
  and `session.trace` / `session.overview` / `sessions.align` a pinned `revision` / `revisions` answered from that snapshot
  while the core retains it, with `newerRevision` ([[module-pi-session-insights]] § Paging pins a
  revision); the web half sends `fresh` on the list's mount and *Refresh* and pins every later page.
  While the index is not `ready`, a session it has not reached yet answers `pending` from
  `session.summary`, `session.overview`, `session.trace` (a subagent transcript not indexed yet too) and
  `sessions.align`
  instead of a final not-found; the queries a panel asks once the trace arrived keep `found` alone. Beside the descriptor, `./server` re-exports the core's
  record literals and shapes (`SUBAGENT_*`, `TODO_*`, `WAKE_DELIVERY`, …) for the host's tripwire tests,
  since the host reaches the core only through this entry.
  It adapts the `ExtensionHostServices` to the core's locators and callbacks: session files under
  `sessionsRoot()`, child transcripts from `childTranscriptDirs`, the summary cache in `dataDir`, rows
  placed by `sessionScope(scope).locate`, live and outcome from `sessionStatus`, chat positions from
  `messageAnchor`, model context windows from `contextWindow`, the files matrix's receipts from
  `turnReceipts` (only for a session whose workspace is open, since receipt paths are that worktree's), a
  fixture's workspace snapshot from `turnTree` and the exports' folder from `ensureArtifactsDir`. The index, the core's `TraceStore`,
  the statistics' `DigestStore` (built from `TraceStore.peek`, so a background digest
  never evicts the trace the user is reading), the `AlignmentCache`, the `SearchJobs` (with the trace store's redactor) and the `JsonStore` over `dataDir` are created on the first query, because the catalog builds `queries` against inert
  services and that must do no I/O; background failures go to `log.warn`. They all take the host's
  `signal`: switching the extension off stops the index's revalidation, the digest builder, a trace build
  and every search job at their next cooperative yield — no summary cache is written after it, no digest
  recorded — and the table lets go of all of them, so the host can drop it. The table writes nothing
  after it either: a `labels.set`, `findings.hide`, `project.overview` or `export.*` still in flight
  rejects with the signal's reason (the host's `EXTENSION_DISABLED`), the previous document kept, no
  remembered findings tally written and no export published or left half-written (*Exports*); a switch
  back on builds a
  fresh table that starts from the summary cache on disk (digests rebuild, as after a restart). A
  session the host hides
  (`sessionScope({ kind: "all" }).locate` is `null`) answers like an unknown one: `found: false`.
- `./web` declares three panels. `sessions` is the **Insights hub** ("Insights", «Разбор», scope
  `project`, with translated `keywords` — session insights, analysis, comparison, cost, tokens, stats,
  usage, session history, findings / разбор сессий, сравнение, стоимость, токены, статистика, расход,
  история сессий, анализ, находки — so the palette finds it by its old names and by what it shows): one
  tab per workspace whose navigation holds the project's views — the Overview it lands on (*Project
  Overview*), the session list (a sortable table grouped by project, with select-and-compare), *What
  to do*, usage and cost, hotspots, patterns, the A/B slice comparison — with a this-project /
  all-projects switch and search across sessions, then the sessions and comparisons the user opened
  (*Hub*). It declares a `badge` too — `findings.count`, labelled "N findings to look at" — which the
  shell shows on its rail icon and the chat header's link (*Entry points*). It polls while the index is still
  building and offers *Open chat* for rows whose workspace is open and *Open analysis* for every row. A
  session shows as its one-line header (with its labels, note, *Compare with…* and *Export*) and six
  sections — the Overview, the trace (tree, turn cards or timeline), the subagent waves, the errors, cost
  and context, and its files — sharing one selection and the call details; a comparison as two sessions'
  calls aligned step by step (*Session comparison*). `session` ("Insights: session", «Разбор: сессия»,
  scope `session`, params `{ sessionId }`) and `compare` ("Insights: comparison", «Разбор: сравнение»,
  scope `session`, params `{ a, b }`) are the same two views in a tab of their own: the targets of *Open
  in new tab* and the tabs restored from before the hub. All three are `wide`: opening one hides the side
  and bottom panes once ([[submodule-web-shell]] § Extension panels). The entry points are the SDK's
  generic ones (*Entry points*).

## Entry points

The palette was the only way in; the user chose (2026-11-18) the chat's own entry, a left-rail icon with a
shortcut and the chat lists' menus — not a Project Home card or small hints. All of them lead to the
hub. Each is a declaration the shell renders ([[submodule-web-shell]] § Extension panels), so each is
hidden while the extension is off, the host too old to answer queries or its catalog lacks the
extension, like the palette row.
- **From a chat.** The hub declares a `chatAction` (`params: () => ({})`, an `intent` naming the chat's
  session, the menu item "Open in Insights" / «Открыть в разборе»): the chat header's `⋯` menu shows
  the row "Insights" / «Разбор», and the chat tab's menu, a
  Chats list row's ⋯ menu and each recently closed chat offer *Open in Insights*. Each opens or focuses
  the active workspace's hub (on Project Home the chat's workspace first) and adds that session under
  *Open sessions* or selects it — never a second tab, and nothing beside the chat (*Decisions*). A chat
  with no message yet has no session file and offers none. pi's session id is ThinkRail's, so no lookup
  is needed, and a chat the index has not reached yet reads `pending` until it has.
- **The findings count** (user decisions 2026-11-30 and 2026-12-04). The hub's `badge` names
  `findings.count`, so the shell shows the project's visible findings — *What to do*'s number, none at 0 —
  as a small grey footnote after the name, never a coloured pill (*Decisions*), on the rail icon (the
  active workspace's project, else the context repository's) and the chat header's link (the chat's
  project; none for a chat without a project), and adds " · N findings to look at" to their names and
  tooltips. The chat tab's menu and a recently closed chat's action offer *Open in Insights* without it:
  there the number only repeated the header's. The host answers from digests already built or the tally remembered
  from the last complete findings answer and never starts a read (*Decisions*): before the hub has read
  a project there is no count, and after a restart the remembered one shows. The hub calls
  `PanelHost.refreshBadge` after *Hide* / *Show again* and once the Overview's answer is complete, so the
  count follows at once rather than at the shell's next minute.
- **The rail and its shortcut.** The hub declares a `rail` whose command is the extension's one global
  command, `session-insights.openSessions` ("Open Insights", default `Ctrl+Alt+I`, ⌃⌥I on macOS —
  ⌘⌥I opens the browser's developer tools; the registry tests pin that the chord is free in the app
  table, among the reserved chords and in every element's local keys, on every platform): the
  bar-chart icon after the tools in the left rail's top group — in the footer above the keyboard icon it
  was found only by memory —, in a workspace and on Project Home (which enters the project's Default
  first), opens the hub (a new one lands on the Overview), its tooltip and the palette row show the chord as
  currently bound, and Settings → Keyboard rebinds it under *Insights*, where the cheatsheet lists it
  too.

## Boundary

- The server requests `history: true` for cross-project analysis. It imports `extension-sdk/server` and its pi package only. The web half imports
  `extension-sdk/web`, `ui` (the Context, Files, Timeline, Turns and Trace header toolbars are
  `@thinkrail/extension-sdk/ui/toolbar`: one Tab stop, ←/→ and Home/End, the trace's search field its own Tab stop),
  `extension-sdk/i18n`, React, react-virtuoso and Remix Icon, `@xyflow/react` and
  `@dagrejs/dagre` (the process map only, in its own lazy chunk), and **type-only**
  `@thinkrail/pi-session-insights/core`. Constants it needs are typed against the core's literal types,
  and the metric sources arrive in the payload.
- **Forbidden:** network I/O; PostHog or any other analytics capture (a failing query still reaches Error
  Tracking as the host's classifier-only request report); host imports; value imports of pi in `web/`;
  computing any figure in the browser, which only formats server figures (the error share beside the
  error count is the two server counts formatted as a percent; the trace's and timeline's
  layout — rows, lanes, pixel spans, merged ticks, activity strips, the axis — is presentation of server
  events and intervals, not a figure; so are which calls started inside a picked step's or skill's
  server stretches, and the widths of the recovery bars, drawn from the server's counts; so are the
  context chart's pixels, the waffle's cells allotted by largest remainder from the server's parts, a
  request's growth beside the previous one in the request list, and the cost chart's scale; and in the
  statistics the usage chart's axis maximum over the stacked server series, the sparklines' and share
  bars' heights, sorting and paging server rows, and the table filter by the server's session ids; in the
  sequences the matrix cells' colour steps and the slider's greying against the server's counts, the
  process map's dagre layout and edge widths, and the flow's band heights; in the slice comparison the
  intervals' and dot strip's scales; in the list, keeping the rows whose server labels carry the picked
  label; in the session comparison folding one-sided runs and hiding the
  same actions; in the Overview the per-call bars' heights and splitting a path into folder and file name;
  in the project Overview the per-day bars' heights and a model's name without its provider (the full id
  when two shown share one);
  where a chart's compaction or model-switch labels go (rows, a short form, or none — `chartLabels.ts`); in the search, merging the server's groups as they arrive, filtering the server's
  vocabulary by what is typed for suggestions and finding the token under the caret — input editing; the
  server parses the query that is searched);
  writes outside `dataDir` and the asking workspace's artifacts folder (`<artifacts>/session-insights/`,
  through `ensureArtifactsDir`).
- Malformed params of any query reject with the core parser's plain error before the index is touched;
  the web half only sends what it builds, so this is a broken-client path, not a coded refusal.
- Rows address sessions by `sessionId`; no request names a file path.
- UI text is `sessionInsights.*` keys in `en.json` (translated into the bundled catalogs per
  [[module-locales]]'s rule: only English is required), plus
  `settings.extensions.session-insights.description` for Settings, whose row takes the web half's
  `title` (`sessionInsights.panel.title`) like its keyboard area and cheatsheet section. Origin and
  metric copy is looked up
  through literal key maps, because the i18n gate needs literal keys.

The core's invariants hold end to end ([[module-pi-session-insights]] § Invariants): no network, no
message text in the cache, pi-recorded headline totals, an origin on every figure, and ThinkRail paths
only through host-injected locators.

## Hub

- **One tab per workspace** (user decision 2026-11-30, *Decisions*). The hub is the `sessions` panel
  with no params, so the shell keeps one tab of it per workspace view and every entry point opens or
  focuses that one; reusing the list's id kept restored list tabs, the palette row and the rail command
  working with no migration. A new hub lands on the Overview (*Project Overview*).
- **Navigation** (`hub/HubNav.tsx`), a 200 px column: *Project* — the scope switch and the search field
  (*Search*) on top, then *Overview*, *Sessions*, *What to do*, *Usage and cost*, *Hotspots*, *Patterns* (the
  sequences view) and *A/B*; *Open sessions*, the shown one with its six sections nested; *Comparisons*.
  Each open item has ×, *Open sessions* and *Comparisons* each a *Close all*; the current entry is
  `aria-current`. *What to do*
  carries the scope's visible findings as the same grey footnote (the tooltip counting them by severity,
  none at 0 or while unknown): the hub asks `findings.list` itself (mount, scope,
  *Refresh*, with the statistics' backoff) and hands the one answer to *What to do*, so a *Hide* lowers
  the badge without asking again. The shell's badge shows the same number through `findings.count`
  (*Entry points*), which answers only what is warm or remembered.
- **Header row.** The breadcrumbs — the project (or *All projects*), then the project view, *Search
  results*, the comparison, or the session and its section (the session's crumb opens its Overview) —,
  the shown view's tools (the label filter on *Sessions*; *Open in new tab* on a comparison) and, on a project view, the index phase and *Refresh*.
- **Narrow.** Below 1100 px of hub width (measured with a `ResizeObserver`) — the navigation's 200 px
  plus the 900 px the table needs unscrolled (*Width*) — the navigation collapses into a menu: the crumbs
  become one button ("demo › Fix login redirect ▾") whose popover holds the navigation, and `/` opens it
  at the search field.
- **Items.** Opening a session — a row's *Open analysis*, a finding's chip or any statistics
  view's session, a search hit, a call in a comparison, a chat's intent — adds it under *Open sessions*
  or selects it and shows it; two ticks or *Compare with…* add an ordered pair under *Comparisons*. Items
  stay until closed and come back after a reload (user decision 2026-11-30); the newest 20 sessions and
  10 comparisons are kept, the oldest closed first, and closing the shown item returns to the last project
  view. Only the shown item is mounted; each keeps its own view (a session's section, trace mode,
  selection, folds…; a comparison's *All steps* / *Differences*) and its name once its header loaded. A
  jump to a section or an event reaches the session as a request with a sequence number, taken as it
  mounts or while it shows, and is never saved.
- ***Open in new tab*** (kept, user decision 2026-11-30), in a hub session's header and in the header
  row over a comparison, moves the item into a tab of its own and out of the hub, e.g. to split it
  beside the chat: `session { sessionId }` named "Insights: <name>", reopened on the item's section and
  selection through a `focus` intent (its trace mode and folds stay behind), or `compare { a, b }` named
  "Insights: A ↔ B", which opens on *All steps*. A standalone tab's
  links (a call, *Compare with…*, *What to do*) open the hub with an intent, and its header leads with an
  "Insights ›" crumb (`HubLink`) that opens the hub on the Overview.
- **Intents** ([[module-extension-api]]: `openPanel`'s `intent`, `PanelHost.onIntent`). The hub takes
  `{ kind: "session", sessionId, eventId?, section?, name? }`, `{ kind: "compare", a, b, nameA?, nameB? }`
  and `{ kind: "project", view, scope? }` and acts as the matching click does; a standalone session tab
  takes `{ kind: "focus", section?, eventId? }`. Each is read field by field (`parseHubIntent`,
  `parseFocusIntent`), and one it cannot act on is dropped.
- **Data.** `sessions.list` on mount and on every scope switch, re-polled every second while the index
  phase is not `ready` (rows already read show at once, the header row shows the phase with a `<progress>`),
  and on *Refresh*; the mount, a scope switch and *Refresh* ask `fresh: true`, so the host revalidates its
  index at once instead of on its own schedule. The findings, Overview and statistics queries wait
  for that fresh answer (`indexAnswered`): asked beside it, they could read the index from before the
  revalidation as `ready` and never be re-asked. States: loading, empty (this project offers *Show all projects*), coded error
  (`EXTENSION_DISABLED`, `UNKNOWN_EXTENSION_QUERY` → update notice, anything else → *Retry*), version
  notice.
- **View state.** The hub saves `{ route, project, sessions, comparisons, list }` — the shown route, the
  last project view, the items with each one's view, and the list's search, scope, sort, open
  groups, label and *Show sessions* filters, ticks and every statistics option — through
  `PanelHost.saveViewState` on each change; the host persists it with the window's layout, so a tab
  brought back or reloaded keeps its place and its items. It reads it back field by field on mount
  (`parseHubViewState`): a malformed route, item or list field falls back alone, a route to an item no
  longer open falls back to the project view, and the lists keep their newest items. The saved value stays
  under 15 Ki characters, inside the host's 16 Ki per tab, always — a value over the host's cap would be
  dropped whole, losing the open items: when it would not fit, the trace folds of the sessions not shown
  go first, then the shown one's, then the *Show sessions* filter, the ticks and opened groups, then the
  oldest items not shown, then the rest of the list's view, and at last everything but the project view;
  a name is cut at 120 characters.
- **Table.** A native `<table>`: one project reads as a flat list, all projects group by project in the
  server's order with sessions outside every project last; the first three groups start open. Each group
  shows 25 rows and a *Show N more* line instead of virtualization, so the DOM stays bounded while table
  semantics and per-figure tooltips stay cheap. Seven figure columns sort (descending first, missing
  values last, the server's order between ties); the sort applies within groups. Figure tooltips close as
  the pointer leaves the figure and never take the pointer (`IconTooltip passThrough`, [[module-ui]]), so a
  tooltip never covers a click on the next row; keyboard focus still opens them.
- **Width.** A 28 px checkbox column comes first. Every column shows without sideways scrolling down to 900 px of list width (the default center
  area at 1920 px with both side panels open is about 955 px); only below 880 px does the table scroll. The
  Session column takes what the fixed columns leave and truncates (the full title stays in its `title`).
  Start reads day and time within the current year and the date alone before it; the figure's tooltip
  keeps the full timestamp. Below 1152 px of list width (a container query on the scroll area) the figure
  columns halve their side padding; the Outcome column keeps its own so it doesn't run into Subagents. A
  figure or header too wide for its column ends in "…" rather than being clipped or overlapping.
- **Labels in the rows.** The user's labels show as chips under the name (three, then "+N") and a tag
  button after *Open analysis* opens the labels editor (filled when the session has labels or a note).
  The header row's label filter (the table only) lists the labels in use with
  their sessions; picking one filters the table through the filter bar ("Label: good · N sessions").
- **Keyboard.** One roving tab stop enters the body (the first row's checkbox); arrows, Home/End (with
  ⌘/Ctrl: the grid's ends) and PageUp/PageDown move between the checkbox, the session name, *Open
  analysis*, the labels button and the figure buttons. Unmodified Space ticks the row from any cell (Enter
  still acts), once per press — a held key's repeats do nothing; Enter on a checkbox opens the comparison when exactly two are ticked. Focusing a figure
  opens its tooltip. The session name is the row's *Open chat* button (inert, `aria-disabled`, for a
  removed workspace or a session outside every project), and Enter on any figure of an openable row opens
  it too. *Open analysis* (an icon button beside the name) opens the session in the hub for any row,
  removed workspaces included, since the analysis reads only the session file.
- **Rebindable keys.** Besides the rail's global command (*Entry points*), every letter or symbol key the
  panels take is a local `command` in one scope,
  `session-insights.panel` (`web/keys.ts`): `/` search, `n`/`N` matches, `e`/`E` failures, `r`/`R` retries,
  `z` zoom to the selection, `+` (also `=` and the numpad's), `-` and `0` zoom. The elements that take
  them — the hub's root (search), the trace tree, the timeline's and the context chart's key buttons —
  carry `data-key-scope` and match through `useLocalKeys`, so Settings → Keyboard lists and rebinds them
  under *Insights* and each one acts wherever it applies; the hints, zoom tooltips and
  `aria-keyshortcuts` show the resolved keys. One scope rather than one per view, so a rebind of zoom
  applies to every chart (the editor names every extension scope the same way anyway). Arrows,
  Home/End, PageUp/PageDown and Enter stay the elements' own and are listed as `shortcuts`; they act
  only unmodified. No default holds plain `F`: inside its element a local key would win over hint mode
  ([[module-ext-hint-mode]]), whose `F` must keep working in the trace, hence `z` (a test pins it).

## Project Overview

- **The landing** (user decision 2026-11-30): the first *Project* item and where a new hub lands
  (`hub/overview/`: `ProjectOverview`, `ProjectOverviewBody`, `ProjectOverviewCards`, `cards.tsx`). Six
  cards from one `project.overview { scope }` answer, each leading to its full view: *What to do* over
  *Recent sessions* in the wider first column, then *Usage and cost*, *Hotspots*, *Patterns* and *A/B* —
  two columns from 48 rem of pane width (a container query), one below.
- **The summaries' cards at once, the digests' once the sessions are read** (user decision 2026-11-30:
  no extra reading of sessions). *Recent sessions* and *Usage and cost* fill from the first answer;
  *What to do*, *Hotspots*, *Patterns* and *A/B* need every session of the scope read, so until the
  answer's heavy part arrives each shows a spinner and "Loading… N of M sessions" (its
  `DigestProgress`), announced once by one shared polite status. The read starts when the hub asks; the
  badge never starts one ([[module-pi-session-insights]] § Decisions).
- **Data.** Asked once the list's fresh answer came (`indexAnswered`, *Hub*), then again with the
  statistics' backoff while the heavy part is `null` or the index is not `ready`, never while the document
  is hidden; a scope switch, *Refresh* or *Retry* asks anew, aborting the answer in flight and keeping the
  last cards on screen, busy. Once an answer carries the heavy part the hub calls `refreshBadge` (the host
  has just remembered the tally). The navigation's *What to do* badge keeps its `findings.list` (*Hub*):
  it shows on every view, and its answer also fills *What to do*.
- **Cards.**
  - *What to do*: the top three visible findings, most severe first — a severity dot, the title and
    explanation from the findings' templates, *Show sessions* — and the server's tally by severity beside
    *All findings*.
  - *Recent sessions*: the five newest rows — name (with *live*), start, cost with its provenance,
    outcome —; a row opens the session under *Open sessions*.
  - *Usage and cost*: the sessions started in the last 30 days — the headline by the server's rule (cost,
    or tokens when none of them records cost) with sessions and tokens, "+$X subagents outside pi's
    total", a bar a day, the main models' shares of model calls — and all time on a smaller line. Every
    figure of the window says in its tooltip that it counts a session's whole spend on its start day
    (`countedBy`), since *Usage and cost* splits spend by the day of each call and the two would otherwise
    seem to disagree.
  - *Hotspots*: the three most touched files with their touches and rework ⟳N, and the top action.
  - *Patterns*: the most frequent step between two activities with its share of what follows the first,
    and the share of failed calls recovered within three steps — each shown on its own, so a project of
    one activity still shows its recovery beside "no transitions yet".
  - *A/B*: the default slices (the two most frequent main models) with their session counts, and two
    metrics' values with their verdicts.

  A card's links are `ProjectLink`s the hub turns into what the same click does elsewhere
  (`projectLinkAction`): a project view, *Sessions* filtered (*Show sessions*) or a session. The cards
  reuse the session Overview's `Card`, `CardLink`, `SectionLink` and `FigureText` (generic over the
  link), the findings' `findingCopy` and `SeverityTally`, and the A/B `VerdictPill`.
- **States.** Loading, empty (this project offers *Show all projects*), coded error as the list's,
  version notice; each card has its own empty line (nothing to improve, no session in the last 30 days,
  no step between two activities, fewer than two main models).
- **Known limitations** (the answer's contract, 2026-11-30): in *All projects* the recent rows name no
  project; *A/B* has no *Show sessions* per metric (the answer carries no samples); subagent spend outside
  pi's total is in the window's figures but not in its per-day bars; after *Refresh* the digests' cards
  can read "Loading…" again briefly while the index revalidates (the heavy part needs it `ready`).

## Statistics

- **Project views.** *What to do*, *Usage and cost*, *Hotspots*, *Patterns* (*Sequences* below) and
  *A/B* are the hub's navigation items beside *Sessions*, over the same scope switch. *A/B* is the slice
  comparison, renamed so "Compare" means only two sessions (option 1A; the query stays `slices.compare`).
  Besides the badge's `findings.list` (*Hub*), only the shown view asks its query (`stats.usage`, `stats.hotspots {sort}`,
  `stats.sequences`, `slices.compare {by, a, b}`), re-asked after 1 s, 2 s, then every 5 s while the index
  is not `ready` or some session has no digest at all (`ready < total`; a progress line names how many),
  and never while the document is hidden (a due poll waits for its return). Sessions only being updated
  (`stale`: a live session counted from its previous revision) read "updating N sessions" beside the
  figures and keep nothing polling. A scope, option or refresh change keeps the last answer on screen
  (`busy`): the section's own controls stay, and only its results show a skeleton (the hotspots' table
  under another sort, the comparison under another slice).
- **Show sessions.** A finding's *Show sessions*, a usage row's name, a hotspot's *Show sessions*, a
  transition cell's or failing call's sessions and a compared metric's sessions show
  *Sessions* as the table filtered to those sessions (by the server's session indices), named in a filter bar with
  *Show all sessions*; switching scope or another project view drops the filter. A row stays a list row: the filter only
  hides others.
- **Jump to a call.** A finding's session chip opens that session in the hub at its first linked call:
  the item is added or selected and handed the event as a request (*Hub*), which a shown view takes at
  once and a view still to mount takes as it mounts; its trace opens in the Tree mode on the event. The
  event never enters tab params, so the hub stays one tab.
- **Findings** (`FindingsView`): cards in four groups (skills; commands and tools; context, cache and cost;
  files and your repeats) in the server's order, under the page's one "nothing is applied
  automatically" lead and the severity tally ("1 error · 2 warnings · 1 info", `SeverityTally`). A card:
  an icon in its severity, a title and an explanation filled from fixed templates with the server's
  numbers, a quiet *heuristic* tag where the rule is one, skill chips, a Wilson bar (0–50 % or wider, the interval, the
  point and the rule's 8 % threshold), the quoted error line with how many failures share it, what worked
  after a failure as a word diff, session chips (four, then "+N more"), "What to do" and, where the rule has
  one, a labelled template — or the argument diff — never applied. Its count (muted text) carries the
  provenance in its tooltip. *Hide* persists (`findings.hide`) and applies the hidden list the write answers in place,
  without asking `findings.list` again, then asks the shell's badges again (`refreshBadge`); hidden cards
  return under *Hidden: N* with *Show again*.
- **Usage and cost** (`UsageView`): totals (tokens, the headline cost with its provenance badge, and
  "+$X subagents outside pi's total"), Cost / Tokens and By model / By project switches, an SVG chart of
  per-day stacked bars on the calendar axis with the outside spend as a dashed segment (toggle), the change
  markers as dashed rules with their labels and a sentence each below, a legend ("$0 · not recorded · N
  tokens" for a model that records no cost) and a hover line naming the day's series. Below, tabs of
  sortable tables — models, projects, tools, commands, skills (never-loaded flag, listed-in, per-request
  tokens), subagent roles — with per-day sparklines and every figure behind its provenance tooltip (error
  rates with the Wilson interval over the calls that ran; a tool's calls without a result are named in
  its calls tooltip). The sequences' example steps mark such a call "no result" and the error flow names
  its state.
- **Hotspots** (`HotspotsView`): a ranked table (rank, file and folder, touches, a read/edit/write bar,
  sessions, the signal its rule matched, the action) by touches, changes or sessions, chips filtering by
  action, and per row a *why* expansion: the counts, the session with the most changes and its day, the
  rule with its threshold, the action's steps (templates), *Open the session*, *Show sessions* and *Open
  file* (`PanelHost.openFile` in the newest open workspace of the project, else disabled). The ⓘ beside
  the scope line (`InfoHint`) holds every rule, the touches not shown and "nothing is applied
  automatically". The heat tree that nested the same files under folders was removed (*Decisions*).

- **Sequences** (`SequencesView`): the scope line (sessions with calls, calls, transitions) and a switch
  between three views of the server's activity families ([[module-pi-session-insights]] § Action
  sequences). *Transition matrix* (`TransitionMatrix`): a native `<table>` of activity → next activity,
  each cell its row share (or count) on the `ramp-1…4` steps with its count, loops outlined, a red dot where
  failed calls start ≥ 5 % of the cell, cells under the slider's threshold grey; the cells are one roving
  tab stop (arrows, Home/End). A picked cell (the largest by default) shows its counts, where its source
  goes next as a share bar, the sessions where it occurs most (each opens that session at its first
  occurrence) with *Show sessions*, and its real example — the pair and a call on each side — whose steps
  open the trace. *Process map* (`ProcessMap`, `React.lazy`, its own chunk with xyflow, dagre and xyflow's
  structural `base.css`): the directly-follows graph at the chosen edge threshold (≥ 1 / 2 / 5 % of the
  transitions) laid out left to right by dagre, nodes with calls, failures and ▶ starts / ■ ends, edges
  thick by count with count, share and after-error share as SVG labels, self-loops as arcs over the node,
  paired directions bent apart; the note names what the threshold hides (edges, transitions, nodes) from
  the server's figures; frequent three-step chains below. Nothing is draggable or zoomed by the wheel, so
  the page scrolls. *After an error* (`ErrorFlow`): a hand-laid SVG of five columns — the failed call's
  activity, three step states, the outcome — with bands as wide as the failures through them (into a
  recovery in the success colour, into a failure in the error colour, else the source's colour), the
  outcome labels with counts and shares, the counting note, the most failing tools and commands with an
  outcome bar and recovered share (a click shows their sessions), and the server's real recovery example.
- **A/B** (`CompareView`): slice A and B by model (two pickers over the sessions' main models), before
  / after a day (a date field committed on blur or Enter, so typing a date asks nothing; B starts on it), by project, by the user's label (two pickers over the
  scope's labels, B also "the rest"; with no labels yet a line says where to add them), or by a text
  filter, kept as the fallback (two fields; an empty B is the rest; *Apply* asks); the server picks defaults on first open.
  Each picker shows the other side's choice disabled, so a slice is never compared with itself, and a ⇄
  between the pickers swaps model, project, label and text sides in one click (not "the rest", not
  before / after). The A / B chips with their session counts and the
  method line, then a table per metric — A, B (provenance tooltips; heuristic retries and approximated
  active time badged), Δ with its relative change and the 95 % interval, the interval against zero as a
  mini chart, and the verdict as text: *B better* / *B worse*, *B higher* / *B lower* for neutral metrics,
  and, greyed, *not distinguishable*, *no data* and *too few sessions*. Each
  metric names how many sessions are behind it as a *Show sessions* link. A note explains the grey verdict,
  carries the server's confound sentences (the slices also differ in time, project mix or main model) and
  how many metrics were checked at once. A picked metric (the first distinguishable one by default) draws
  a dot strip of its sessions per slice with the slice's figure as a line, and lists each slice's sessions
  by value, each opening its analysis.

## Search

- **A field in the navigation, not a view of its own.** The search field (`SearchBox`) sits under the
  scope switch in the hub's navigation (in its menu when collapsed); `/` focuses it from anywhere in the
  hub outside a text field. Typing replaces the project view with the search results (`SearchView`,
  crumb *Search results*) — over a shown session or comparison it returns to the last project view
  first —; Esc clears the field and returns to the view, and picking a project view leaves the search. The field is a `combobox`: for the filter under the
  caret it lists the scope's values from the server's vocabulary with their event counts (`model:` → the
  models, `error:` → yes, no and the error clusters, `file:` → workspace-relative paths, `label:` → the
  user's labels), a bare word
  starting a key suggests the key; ↑/↓ choose (wrapping, and scrolling the chosen one into the capped
  list while focus stays in the field), Enter takes a chosen value, Tab the first, Esc closes.
  `project:` is offered across projects only. ↓ with no suggestions open moves into the results.
- **Data.** `useSearch` drives the panel's job (`search`, a random client id per panel): a query, after
  200 ms of no typing, starts a new `seq` with `facets: true`; an answer that ran out of time is followed
  by its `next` at once until a page is full, the scan ends or the user presses *Stop* (the answer in
  flight lands, *Continue* resumes from its cursor); *Load more sessions* asks the next page and a
  group's *Show N more in this session* its `more`. A search started while the host's index is still
  being built keeps scanning — its totals inexact — until the index is ready, reading the sessions
  indexed meanwhile ([[module-pi-session-insights]] § Search runs as a job per panel). Answers of an older `seq` are dropped, `expired`
  restarts the query, a version skew is the update notice, coded errors as in the list.
- **The view.** A bar of the server's reading — filters as removable chips, terms, keys it did not know
  ("searched as text"), parts it ignored — with the totals ("3 events · 2 sessions"; "≥53 events · ≥10
  sessions so far · read 10 of 14 sessions" with *Stop* while scanning), the filter keys as buttons that
  start a filter and an example query; a facet column of checkboxes (tool, model, skill in action — with
  its heuristic note —, project across projects, failed or not) with the server's counts ("≥" until
  exact) that add or remove the filter in the field; and the results grouped by session (newest first:
  title, project, start, matches), each hit a button: time, turn, kind (prompt, reply or the tool), the
  snippet with the matches marked (arguments, prompt and reply inline; a result or error snippet on a
  second line), "in result ×3" where else the terms occur, the model, and a failure's error line. ↑/↓,
  Home/End move between hits, ↑ from the first and Esc return to the field, Enter opens the session in
  the hub at the event (as findings do). States: the syntax help before a query, loading,
  no matches (with a hint when filters narrow it), error with *Retry*.

## Session comparison

- **Select and compare** (user decision 2026-11-22, option 1A). A checkbox starts each row, shown on
  hover, on focus within the row and while checked. Ticks are kept by session id with a snapshot of the row
  (title or first prompt, start, calls, labels), so they survive filters, search and scope switches and the
  bar still names a pick filtered out of view; only *Clear* or Esc (focus in the list or bar, not in a
  field) drops them. A sticky bar under the table reads "1 session selected · tick one more", "2 sessions
  selected · A ⇄ B · Compare · Clear" (A and B in tick order, ⇄ swaps them) or, with three or more, a
  disabled *Compare* and "Pick exactly two". *Compare* or Enter adds the ordered pair under the hub's
  *Comparisons* (or selects it) and shows it. The row's compare button and the two-click picking bar
  were removed: picking took two clicks on a small button and shared its name with the slice comparison.
- ***Compare with…*** in a session's header (`ComparePicker`): a searchable popover over `sessions.list`
  for this project or all projects, newest first, the current session excluded and named as A (asked
  again with the backoff while the host's index is still being built, and reading as loading rather than
  empty until it is); typing
  filters the rows by title, first prompt or label (presentation), ↑/↓, Enter and Esc work, and the pick
  opens the same comparison with this session as A — from a standalone tab, in the hub.
- **The view** (`ComparisonView`, a hub item or the `compare` tab): both sessions' header cards (`session.summary`; start, turns, calls,
  failures, tokens, recorded cost, active time, subagents, outcome, every figure with its provenance), a
  strip of both sessions' turns sized by calls with the turn pairs as bands labelled *first turns* or the
  prompt similarity (`turnBlocks`, pure: the gaps between blocks shrink from 4 units once they would
  take more than a fifth of the strip, so every block keeps a positive width at any turn count — a fixed
  gap per turn left none at 250 turns, review of #1417), the similarity line and the legend counts, *All steps* / *Differences*, and the
  aligned rows from `sessions.align` (paged in with both first-page revisions pinned, virtualized; when
  a side was still being written the complete snapshot stays with a "still being written · Reload"
  line): a heading per turn pair (or one-sided turn),
  then per row both calls — index, activity dot (red when failed), tool, argument, *failed*, time into the
  turn — with `=` (the same action) or a dashed `≈` (the same kind) between; a call only one side made has
  its side's edge (A `series-1`, B `series-6`) and an empty other half; runs of three or more plain
  one-sided calls fold into "N more steps only in A: …" until opened. A call opens its session in the hub
  at that call (as findings do).

## Session view

- **A hub item, or a tab of its own.** One view (`SessionView`) serves both: a session under the hub's
  *Open sessions* (*Hub*), and `session { sessionId }`, the tab *Open in new tab* opens, which the shell
  keeps one of per session — so two sessions still sit side by side when wanted — and a reload restores.
- **Header** from `session.summary`, one header-strip row (user decision 2026-11-22, option 5A). It was
  40 px until the user moved it onto `h-panel-header-row` with every other header strip (2026-12-14, *Density*): the title (else
  the quoted first prompt; truncated, the full text in its title), the user's labels as chips, the note
  as an icon whose tooltip holds it (a click opens the editor), project › workspace with the live and
  removed badges, then figure chips — start, wall time (to the last work, `counted`), active time
  (`approximated`), tokens, cost by the headline rule (the subagents outside pi's total in its tooltip and
  a small chip beside it), the outcome and the main model's short name with "+N" (every id in its tooltip)
  — each with the list's provenance tooltip, and *Compare with…*, *Labels*, *Export* and *Open chat*
  (disabled with a reason when the workspace is not open). The row measures itself (a `ResizeObserver`,
  not a container query, because the "⋯" popover renders outside it and must list exactly what the row
  hides): narrower, start and the model go first, then tokens, wall, active and the outcome, then the
  crumb and the actions; cost and one label chip always stay. In the hub the row ends with *Open in new
  tab* (in the "⋯" too when the row hides it), which saves the view first; a standalone tab's row starts
  with the "Insights ›" crumb back to the hub.
- **Sections** (user decision 2026-11-22, option 3A): *Overview*, *Trace*, *Subagents*, *Errors*, *Cost &
  context*, *Files*. In the hub the navigation nests them under the shown session and the body is a
  section labelled by its name; a standalone tab shows a strip of them below the header — the
  extension's one `Tabs` component (one tab stop, ←/→ wrapping, Home/End, the tab panel labelled by the
  selected tab), as are the call details' tabs and the usage tables. A session opens on Overview. *Trace* has view modes *Tree | Turns |
  Timeline* at the start of its toolbar — three views of one chronology sharing the selection; *Cost &
  context* is one scroll, Why expensive first, then Context with its chart / request-diff switch (the
  diff in a fixed-height box). Overview needs only `session.overview`; the panel loads the trace on mount
  for every other section, `session.analysis` once its last page arrived (bands, filters, badges and
  the errors section), `session.timeline` once the Turns or Timeline mode first shows,
  `session.subagents` once the subagents section does, and `session.context`, `session.cost` and
  `session.files` once their section does, and keeps them across switches. The selection is
  the panel's — an event id — so a step picked in a card is the trace's selected row and the timeline's
  outlined item; the trace falls back to its first row, the other sections to no selection. Another
  section can send the trace an intent (rows to focus, rows to open) that the explorer reads when it
  mounts. Subagent transcripts the trace expanded are kept by the panel and nested into the trace's model
  only (the turn cards and timeline keep the parent's own events); a transcript that failed to load loads
  again on the next expand, and loads still running when the view unmounts are aborted. The panel's async
  loads share one keyed hook (`useKeyedQuery`: a new key aborts the previous load; a `pending` answer is
  asked again with the backoff), its header and data
  hooks live beside it (`Header.tsx`, `hooks.ts`), with the section routing in `navigation.ts`.
- **Overview** (`overview/`: `useOverview`, asked while the section shows, and `OverviewBody`): six cards from one `session.overview` answer, two columns
  from 48rem and one below (a container query, so the same view fits a narrow split) — what happened (the
  outcome sentence with turns, calls, failures and recoveries and the wait for the user, the activity
  strip, plan steps with status, failures and spend, skills loaded), why it cost what it did (the cost
  section's one-line diagnosis template, shared from `cost/diagnosis.ts`, its evidence chips and a
  per-call bar chart, then this session's findings as one sentence each), errors (the highlighted chain's
  attempts — one that never ran reads "no result", as in the errors section — and error line), context and cache, files (up to five changed or failed), and subagents and
  turns. Every figure keeps its provenance tooltip; each card has an empty state. A card's link opens its
  section through `OverviewLink` — a plan step or the activity selects its calls in the trace (a removable
  "N calls from the overview" chip), a chain opens that chain's detail, a file that file, Context lands on
  the context half of *Cost & context* once its two halves have loaded (a later return to the section
  opens at its top: the reveal is the navigation's, cleared once shown or by any move) — and *What to do* opens the hub's *What to do*
  over the session's own project — this project, or all projects for a session of another one, since
  the card counted the findings there (a standalone tab sends the hub that as a `project` intent). It is asked again (1 s, 2 s, then every 5 s) while the
  session is `pending` or the findings are still being counted, each ask pinned to the revision the
  last answer read, so the cards stay one snapshot while the findings fill in; the server keeps the
  latest few files' cards by (file, revision), so such a poll reads only the findings again, and stops
  at a switch-off after each await. Cards of another revision than the trace show the trace's "still
  being written · Reload" line, and *Reload* asks both again for the current revision.
- **View state.** Each session view keeps the section, trace mode, selection, folds, the trace's top row,
  the context's chart or diff, the details' tab, the picked chain and file (`ViewMemory`: 250 ms after
  the last change, on unmount and before *Open in new tab*) — a hub item in the hub's state, a standalone
  tab through `PanelHost.saveViewState` — and restores them on mount, so an item or tab brought back
  reopens where it was left; a jump asked of it (a request or a `focus` intent) wins over a restored
  selection, and a selection made outside the tree clears the saved top row. It is read field by field
  (`parseViewState`, as the hub's and the list's are), each malformed or unknown field falling back alone:
  the host persists the value with the layout, across an update of the extension that may rename a
  section or option, so a value an older web half saved must not reset the rest.
- **Narrow panels.** Below 900 px of view width (beside the views the details would get under 290 px) the
  call details stack under the tree and its Gantt, as Turns, Timeline and Errors stack theirs — one
  `DetailsSplit`, remounted when it turns so each direction starts from its own sizes. The view measures
  its root (a `ResizeObserver`, as the header does) and counts as wide until the first measure, so a
  narrow centre split gets the details under them once measured.

## Labels and notes

- **The user's, kept by ThinkRail** (user decision: never in pi's session files). `labels.get` answers
  every labelled session's labels with the vocabulary, and a session's note when asked; `labels.set`
  replaces one session's labels and note (validated and limited by the core, atomic in `dataDir`).
- **The editor** (`LabelsEditor`, a popover from the row's tag button or the header's *Labels*): the labels
  as removable chips, a field that adds on Enter (Backspace on an empty field removes the last),
  suggestions from the labels in use and the quick `good` / `bad`, filtered by what is typed, and the note
  with its count; it says where they are kept and that exports leave them out. Save writes, then every
  panel of the web half re-reads (`announceLabelsChanged`); a refused set (`LABELS_FULL`) or a failure
  stays in the editor with its message. A note that fails to load keeps the field and Save disabled
  and offers *Retry*, so a save never erases a note it could not read.

## Exports

- **An *Export* menu in the session header** opens one dialog per kind — self-contained HTML, Chrome trace,
  e2e fixture — with *Include my labels and note* (off), the best-effort masking notice, and for the fixture
  the cut (each turn's end, the selection's turn by default, or right after the selected step) and a name.
  While it runs the dialog shows progress; then the written workspace-relative path with its size and
  notes (labels included, the snapshot or why there is none, binary files left out, files whose paths are
  absolute or hold what masking hides left out, files whose names the markdown masking cannot replay left
  out, subagent transcripts missing) and *Open in Artifacts* when the
  host offers `PanelHost.openArtifacts`; a failure shows its coded message (for `CHECK_FAILED`, what the
  check found) with *Retry*. The trace's dialog names the viewers that open the file — Perfetto UI,
  chrome://tracing, speedscope — and opens none.
- **The server writes, the browser never sees a body.** Concurrent exports of one session each take a
  name of their own and never overwrite one another ([[module-pi-session-insights]] § Exports are files
  the embedder places). `export.*` take the session and the panel's
  workspace id; the server builds the output from the core (HTML from the summary, timeline, analysis and
  subagents; the trace with each subagent transcript it has; the fixture with the host's `turnTree` for the
  turn's receipt when the session's workspace is open), runs the core's post-export check and writes into
  `<artifacts>/session-insights/` (fixtures under `fixtures/<name>/`), where the Artifacts tool lists it.
- **A switch-off stops an export for good.** The table's signal reaches every step — the page, the cut
  and the snapshot, the write — and is checked after each await and right before the file or folder
  takes its name: an export the user switched off midway publishes nothing, removes its temporary output
  and rejects with `EXTENSION_DISABLED`, the code a query asked after the switch-off gets.

## Trace explorer

- **Data.** `session.trace` pages pre-order skeletons (2,000 events per page, a parent always before its
  children) and the explorer renders from the first page. Later pages ask for the first page's revision,
  so a session still being written pages one snapshot to its end; when the host says the file has moved
  past it (`newerRevision`), the panel keeps that complete snapshot and shows "still being written ·
  Reload" instead of restarting. Only a revision the host no longer keeps restarts the paging (a few
  times, then a failure with *Retry*; "no longer on disk" means the host does not have the session, and
  shows only once its index is ready: a `pending` header or trace keeps the section loading and is asked
  again with the statistics' backoff — 1 s, 2 s, then every 5 s, never while the document is hidden
  (`retryWithBackoff`, shared with `usePolled`) — as are the comparison's cards and alignment).
  Turns start collapsed when the whole trace (`meta.total` of the first page) holds over 2,500 events, so
  neither later pages nor a nested subagent transcript collapse an open tree; a jump to an event on a
  page still to come stays pending and opens its ancestors once it arrives; a focus jump (a finding chip,
  a search hit, a comparison call, an Overview link) lands in the Tree mode and retries the scroll each
  frame for about a second until the selected row is fully in view, so a row on a later page or under
  ancestors still opening is not left out of sight. Bodies come one event at a time from `event.get` when a row is
  selected; the search box asks `trace.search` (debounced, two characters at least) and highlights the
  returned ids.
- **Tree column.** react-virtuoso with fixed rows of the live panel row height (*Density*): turn (a prompt, or a completion that woke the
  agent, titled "#n · background done" / "#n · subagent done" with a terminal or robot icon, whose details
  show the message as *Content*) → model call → tool calls → a subagent row (role in its role colour — a
  stable hash onto the categorical series —, the task title without the shared preamble, status,
  duration). A subagent with a transcript expands into its own trace, paged with `session.trace
  {childId}` on first open and nested under the row (ids `child:<childId>/<id>`, bodies from `event.get
  {childId}`; *Open in chat* is off for them). Identical consecutive calls fold into their first call
  with a `×N` badge (→ or a click unfolds; a model call whose tools are all folded folds with them).
  A fold never hides a filter's match or the selection (`repeatHidden`, `unfoldFor`): a group folding a
  match unfolds while the filter is on, its badge open and inert, unless its head matches too and shows
  with the badge; the group folding the selection unfolds before the tree scrolls to it — a jump from
  another section or panel, and a selection the repeats fold only once the analysis arrives — and
  folding a group over the selection selects its head (a pass then a failure of one command left the
  Errors filter with the turn alone, and a jump to the failure on a hidden row, review of #1417). It is
  a `tree`: the container takes focus and names the selection with `aria-activedescendant`, rows are
  `treeitem`s with level, expansion and selection; ↑/↓/PageUp/PageDown/Home/End move, →/← open, close or
  go to the parent, Enter moves focus to the details tabs, `n`/`N` step through search matches, `e`/`E`
  through failures, `r`/`R` through retry attempts, `/` focuses search, `z` zooms to the selection,
  `+`/`-`/`0` zoom (the defaults of the panels' rebindable keys, *Hub*). Plain `F` is left to hint mode
  ([[module-ext-hint-mode]]), whose app-wide command takes it in the tree. A `treegrid` was the plan; a row
  has one cell, so `tree` is the honest role.
- **Gantt.** Custom Canvas 2D in three layers: the body (bars of the rows in view only, LOD-merged
  descendants of a collapsed turn per pixel with failures winning), an overlay redrawn alone for hover,
  the selection outline and a hover label, and the header (an overview with a draggable brush above the
  axis). The canvas is `aria-hidden` and mirrors the tree's selection; the tree carries every semantic.
  Laying out 10,000 spans in collapsed turns fits the 8 ms frame budget; its test asserts that only with
  `SESSION_INSIGHTS_PERF=1`, as the core's budgets do, and otherwise allows 500 ms, which a quadratic layout
  still exceeds and a loaded CI runner (86 ms seen) does not.
  Idle stretches over 2 minutes are compressed into labelled breaks (*Compress idle gaps*, on by default;
  the break shows its length, coloured when the user was being waited for). Axis ticks are cut per
  activity segment, each starting at its first round step, so a break costs nothing however long it is
  (walking real time through a year-long break took 31.5 million steps, review of #1417); the trace and
  timeline engines keep their last ticks (`tickMemo`), so a hover that redraws the axis computes none;
  past a one-day step the step grows to 2, 5, 10… days, so a view of years walks no more ticks than fit.
  A draw is the viewport's work at any zoom: the trace and the timeline lay a pattern — the skill hatch,
  a dashed outline or line — only over the visible range (`clipSpan`), each end cut a whole number of
  pattern periods from itself, so it stays on its band while the view pans (the whole-span hatch drew
  28.8 million lines for an eight-hour skill at the 200 ms minimum zoom, about 6 s in one header draw,
  review of #1417). Their tests count the work through a recording canvas context, and an eight-hour
  session's draw at that zoom fits the 8 ms frame budget (asserted with `SESSION_INSIGHTS_PERF=1`, ten
  times looser otherwise).
  Ctrl/⌘/Alt+wheel zooms at the pointer, Shift+wheel and drag pan, a plain wheel scrolls the rows, a
  double click zooms to a row, the overview brush selects, moves or recenters the window. Bars are coloured by tool family through the
  categorical palette (`series-1…8`, the model call on its own series, waiting for the user on `primary`),
  failures in `feedback-error`, approximated spans dashed; the legend lists only families present.
  Selecting a subagent (or its `Agent` call) draws two arrows: spawn → the run's first row, and the run's
  end → the parent call that read its result (dashed).
- **Plan and skill bands** (*Plan & skills*, on when the session has either): two sticky rows between the
  overview and the axis — each plan step's in-progress spans as numbered bars with a check when done and
  an error edge when it had failures; skills as an activation diamond with a hatched heuristic scope.
  The tree column's header names both rows; each is a menu of its steps or skills for the keyboard.
  Hovering a band names the step (status, spend) or skill (scope); picking one (click or menu) highlights
  the calls that started inside its stretches with focus mode on.
- **Filters.** *All* / *Errors · N* / *Repeats · N* / *Retries · N* (failed calls, repeat members, retry
  attempts, each with their ancestors opened), plus a removable chip for a selection another view made (a
  recovery chain, a cluster, a repeat, a plan step or skill). *Focus* switches from hiding non-matching
  rows to dimming them and folding runs of three or more into a "… N rows hidden" row that opens on a
  click (canvas bars dim with them).

## Turn cards

- One card per turn from `session.timeline`'s `turns`, in order: the number, what started it (a prompt,
  or a *background command finished* / *subagent finished* chip), the prompt or message excerpt and the
  start; the duration, *waited for you* when an ask was open, model calls, tool calls, errors and spend
  by the headline rule (tokens where the turn's cost is $0), all behind one tooltip with every figure's
  origin; a subagent badge; and an activity strip (canvas) of the turn on its own axis with the trace's
  idle stretches compressed: tool calls by family, asks behind them, model calls as a thin line,
  failures in the error colour. The badge slot shows the plan steps the turn worked on or changed (with
  how many it finished) and each skill it activated.
- The header button opens the card and selects the turn. An open card lists its steps — each model call
  with a mini bar of its place in the turn, its duration and its tool calls as chips (12, then "+N") —
  40 at a time with *Show N more*. A step or chip selects that event; the details' zoom button opens it
  in the trace. Filters: all, with errors, with subagents. The card holding the selection opens.

## Timeline

- Actor swimlanes on one canvas: *Who's blocking* (the core's bands), *You* (turn flags — prompts in
  `primary`, completion-started turns grey — and asks as boxes), *Model*, *Tools* (the server's packed
  tracks), *Subagents* (packed summary bars; the trace and the subagents section open them), *Context* (a step chart of each call's
  request context, heuristic misses as triangles, each model's context window as a dashed line over
  that model's calls, as the Context chart draws it, or, off scale, a label) and *Cost* / *Tokens* (pi's cumulative spend, dashed with subagents outside pi's total).
  Compaction and model-change markers are rules across the lanes. Below them, when the session has a
  plan or skills (*Plan & skills*), a skills row and one row per plan step: pending dashed (dotted when it
  is known only from `todo_list` reads), in progress as a bar, done as a check, removed as a cross,
  failures inside its in-progress stretches as red ticks and its spend on the right. Clicking a step or
  skill (or picking it from the toolbar's menu) dims every item outside its stretches. Lane labels are
  drawn in a gutter; a hover tooltip names whatever is under the pointer and the lane's meaning.
- It reuses the trace's scale, view maths, ticks and brush: compressed idle gaps (toggle), each labelled
  with its length and who was waited on — the labels are SVG text over the canvas, in the DOM, so they
  read and test like text; the axis switches between time and steps (`StepScale`: one step per model
  call, compression off); an overview strip with the brush; Ctrl/⌘/Alt+wheel zooms, Shift+wheel and drag
  pan, a double click zooms to an item or pause. A click selects the item (a context point selects its
  call) and pans the view to it when the selection comes from elsewhere.
- Beside the toolbar a summary row keeps the figures in the DOM: who blocked for how long (one tooltip,
  `approximated`), each model's context window with its provenance badge, and the spend.
- **Keyboard.** The canvas is `aria-hidden`; a visually hidden button over it takes focus (the lanes' box
  shows the ring through `has-[:focus-visible]`), describes the keys and carries them: ←/→ previous and
  next item in time, Home/End, Enter to the details, `z` zoom to the selection, `+`/`-`/`0` zoom; a live
  region names the selection. A focusable `div` was rejected: the lint gate forbids `tabIndex` on a
  non-interactive role, and no interactive role fits a chart.

## Subagents

- `session.subagents` drives a summary line (runs by role with their role colour on the icon, the most running at once, their
  recorded spend with provenance, failed or aborted runs, runs with failures inside, runs not measured)
  and one block per spawn wave (the first four, then *Show N more*): its turn and prompt, size, time span
  and spend, the first spawn's rationale as a quote with its source, and a fan-out / fan-in diagram — the
  parent's line with a ring per spawn and a dot where it read each result, a curve to each run's bar
  (dashed when the parent waited, solid for background runs, red when it failed) with the run's own
  activity ticks, and a dashed curve from its end to the read, so read delays show as distance. Each run
  is a DOM row (role, title, failures inside) over a canvas that lays its lanes on the same live row
  height (*Density*); its tooltip quotes why, the parent's words
  and what came back with the read delay (the server's `readDelayMs`), and a click opens it in the trace, expanded and selected.
- **The subagent tab** of a subagent row (`subagent.get`): role, status, waited-for or background,
  model, duration / spend / tokens with provenance; *Why* — the title, the parent's words before the spawn
  as a labelled quote linking to that call, the full task and the `Agent` call; *How* — its activity strip,
  counts, tool histogram, failed calls (each opens in the trace, loading the transcript), skills and
  *Expand in the trace*, or "no data" when the transcript is missing or its workspace was removed; *What
  came back* — how it arrived, a link to that event and to the parent call that read it, and the result;
  then its siblings in the same wave.

## Errors

- `session.analysis` drives a summary line (tool and model errors, clusters, retried and recovered chains,
  repeats), a recovery table — per tool: failures and a bar of its chains recovered by a retry / changed
  approach / gave up / unfinished (the last retry has no result), with the rate over the finished chains;
  then model errors: same model / after a switch / never — whose
  tooltip states the heuristic, and the chains as cards: outcome and time to recover, the first error
  line, and the attempts as chips with the number of calls between them (chains without a retry fold
  into one list). Repeats ×N list below; each shows its calls in the trace with focus on. A call without
  a recorded result never ran ([[module-pi-session-insights]] § A call without a result never ran): its
  chip, attempt and between-step read "no result" (the trace's wording) in a neutral, dashed style, never
  ✓ / succeeded or ✕ / error, and its chain reads unfinished, neither recovered nor failed.
- A chain opens its detail beside the list (`error.detail`): its error cluster (normalized key, how often
  it occurred, every occurrence in the trace), each attempt's main argument and error head, the calls made
  between attempts (edits marked) and the word-level diff from the previous attempt (removed struck
  through, added highlighted); *Show in the trace* opens the trace on its attempts and the calls between
  them, focus on.

## Context and cache

The second half of *Cost & context*.

- `session.context` drives figures (peak with its share of the window, average, cache-read share, misses
  with the tokens written again, compactions), the estimate note (badged; it names the sessions whose
  system prompt was not persisted) and a chart: per call, the categories stacked bottom up in prompt order
  (tools, system prompt, skills list, summaries, your and extension messages, replies, tool results,
  thinking), the cache-read level as a dashed line, each model's context window as a grey dashed line
  (dotted when it is the largest observed rather than the host's), compaction and model-switch rules
  with their labels as SVG text (`compaction 977k → 68k (−93%)`) on up to three rows — a label that would
  overlap its neighbour moves to a free row, then shortens (`977k→68k`, then `−93%`), and one that still
  does not fit is dropped while its rule stays (`chartLabels.ts`, shared with Why expensive's two rows), a miss row of triangles (the only
  error colour) and a cache strip (read / written / uncached on the sequential ramp, its own *Cache*
  legend group; the request diff's share bars use the same steps). It is canvas with a pixel-column LOD (each column draws its largest call; a miss inside
  always marks it), an overview strip whose drag picks a range, Ctrl/⌘/Alt+wheel zoom, Shift+wheel and
  drag pan, a double click for all calls, and a visually hidden button with ←/→, Home/End, +/−/0.
- Below: the misses table (call, time, written, read share, cause chips — "not explainable from the data"
  dashed) and the selected call's card: exact figures, the miss with its causes (badged heuristic), a
  waffle (1 cell = 1 % of the window, or of the context when it exceeds the known window) and what grew
  since the previous call (the server's per-category changes, badged estimate), *Compare with the previous
  request* and *Show in the trace*. The selection is the panel's: a selected tool selects the call that
  issued it.
- **Request diff** (the section's second view, `request.diff`): a virtualized list of every call, on the
  trace's live row height (*Density*) (context,
  growth, a cache share bar, flags S system or tools, M model, P pause, U new turn; ↑/↓/PageUp/PageDown/
  Home/End — its own vertical `role=toolbar` keys, the named exception to `@thinkrail/extension-sdk/ui/toolbar`, whose
  rows mount and unmount as the list scrolls) beside the reconstruction of the selected call: the two requests' figures and the pause, the
  share served from cache, on a miss where the requests first differ (an inference), the checked causes,
  the system prompt's changed sections with their character-level diff and the count of unchanged ones,
  the tool set before and after, and the messages — new, changed (context edit) and the unchanged ones at
  the edges with "… N unchanged" between — plus what a compaction stopped sending. It says it is a
  read-only reconstruction that sent nothing (C11).

## Why expensive

The first half of *Cost & context*.

- `session.cost` drives a one-line diagnosis — a fixed template per kind (`longContext`, `cacheRewrites`,
  `manyCalls`, `spread`, `none`) filled with the server's figures and a focus clause (the two costliest
  plan steps, or turns, with their share and peak context) — under a note that it is a template over
  measured figures; the totals (recorded cost, or tokens with "$0 · not recorded"); evidence chips (cache-read
  share, median call price before and after the first compaction, calls at ≥ 80 % of their own model's
  window — each model's threshold named when several —, cache rewrites); and an SVG chart of $ (or tokens) per call capped near the 98th percentile with the highest
  labelled, the context as a line, compaction rules and the top three moments' ranges.
- The costliest moments, by $ (or tokens) or by time: rank, value with its share bar, plan step or turn
  title, a before/after-compaction tag when a step spans one, time range, calls × price per call, context
  range, failures and top tools; links to its costliest call and its prompt open the trace there. Then
  the rest summed, and one-off spikes with their cache write and the causes found — or "cause not
  derivable from the data", labelled.

## Files

- `session.files` drives filters (all, changed, rework, failed edits), a summary line and a native
  `<table>` matrix: files (path with a muted folder; sticky) × turns, or plan steps grouped under their
  turns when the server says so; reads as rings, edits (or writes) as filled squares with their count,
  failed edits as a red diamond, rework rows (≥ `REWORK_CHANGES` changes) tinted with an error edge and an
  `N×` badge, then reads / edits / writes and lines from tool calls. Forty rows at a time; the path buttons
  form one roving tab stop (↑/↓/Home/End).
- A picked file (`file.detail`) shows its counts, lines badged "from tool calls" (and the turn receipts'
  lines and runs when the host has receipts), its touches over the session as an SVG strip and as buttons
  into the trace (a call without a result — in no count, cell or diff — reads "no result", dashed and
  subtle, never a change or a failure), and its diffs (each edit's patch, each write's content, coloured by line) with *Open at
  this line* and *Show in the trace*. *Open file* uses `PanelHost.openFile` with the workspace-relative
  path when the file is inside the session's folder and its workspace is open; otherwise it is disabled
  and says why.

## Call details

- A side panel beside the trace (resizable, as are the tree and Gantt columns): icon, name, status,
  the ancestor path as buttons, start, duration (its origin in a tooltip: pi's `durationMs`, approximated
  from timestamps, or not measured), result size or tokens, and actions *Open in chat*, zoom to the row
  and copy the raw entries.
- **Tabs by kind:** turn → Prompt, Raw; model call → Model reply (reply, stop reason, request start,
  thinking — or how many blocks the provider encrypted —, pi's usage including cache, the tool calls it
  issued as links), Raw; tool call → Input, Result, Raw; subagent → Subagent (see *Subagents*), Input,
  Raw; marker → Content, Raw. A failing call opens on Result; otherwise the last picked tab the kind has.
- **Tool-aware input.** For `bash`, `edit`, `write` and `read` the Input tab defaults to *Rendered*:
  `PanelHost.renderToolCall` draws the chat's own renderer from the recorded arguments and output (edit →
  diff, bash → command and output); *JSON* and every other tool use the JSON viewer.
- **JSON viewer** (extension-local): collapsible nodes with counts, type colours from the categorical
  palette, long strings cut with *Show all*, multi-line strings as preformatted blocks, a parse toggle
  for strings holding JSON, a click on a key copies its path and on a value copies it, its own search with
  highlighted matches, and a chip with the original size wherever the server cut a string or an array.
- **Cut text** keeps the server's cut visible where it happened (70 % head, 30 % tail for tool output)
  with the omitted lines and characters and the original length.
- **What happened next:** the next three calls after the row's own subtree, as links.
- **Open in chat** asks `event.anchor` for the host's position of the event's message and calls
  `openChat` with it and, for a tool call, its `toolCallId`; the chat lands on the tool's row (or the
  activity row grouping it) and says so when it can only show the nearest message.

## Decisions

- **Density** reaches the lists and header strips, not the charts. One-line list rows sit on the app's
  `h-panel-row` / `min-h-panel-row` (the search suggestions, a picker, on `min-h-menu-row`) without
  vertical padding, and header strips — the session header, the call details' tabs, the comparison's
  rows and turn headers — on `h-panel-header-row`, their text buttons size S
  ([[web-spacing]] § Density). A virtualized list and everything that does maths on its rows reads one
  height: `usePanelRowHeight` (`rowHeight.ts`) reads `--panel-row-height` from the root's computed style
  as whole pixels and re-reads it when `data-density` changes (a `MutationObserver` behind
  `useSyncExternalStore`), since the web half cannot import the app's store. The trace passes it to the
  `h-panel-row` rows' `fixedItemHeight`, the Gantt's drawing and hit testing (`GanttState.rowHeight`) and
  every scroll and reveal (`rowInView`, `scrollTarget`, `hitTest` and `layoutFrame` take it), the request
  diff to its list and reveal, and the subagent waves to their canvas lanes; no row height is a constant.
  Both virtualizers are keyed by that height and remount on a change: react-virtuoso seeds fixed sizes only
  into an empty size tree (4.18.19), so a new `fixedItemHeight` alone left its offsets at the old height.
  After the remount both re-reveal alike (`densityAnchor`): the selection kept in view if all of it showed,
  else the old top row back on top (the row most of which showed, not a sliver above it) — the trace by
  event id, the request diff by call — judged on the scroll
  position and height `useViewport` recorded while the old scroller was attached (an unmounted one reads 0,
  and the browser clamps a kept scroll position once the list shrinks), and scrolled once the new list's
  rows have laid out (`revealRow`, which retries each frame for about a second). A reveal still owed gives
  way to the reader: any scroll the list did not make itself — wheel, scrollbar, a drag on the Gantt —
  drops it, also one made while the selected event's page was still loading. It used to win, throwing
  the reader back to the selection on opening the trace, and a reveal left owed that way made the next
  Density change bring back a selection long scrolled past. The list tells the two apart by position
  (`ListPosition`, kept with the owed reveal so an effect restart cannot lose it), not by input events,
  since the Gantt scrolls the tree from script; the browser clamping a list that got shorter is not the
  reader. Chart bands are
  chart geometry, not density roles: one overview (28 px) and axis (22 px) for the trace, the timeline
  and the context chart (`chartBands.ts`; the timeline's overview was 30).
- **Simplified again** (user decisions 2026-12-04, after #1557 added coloured counts on every entry point).
  - *Colour belongs to marks.* Chart bars, lines and swatches, severity dots, status icons and ✓/✕, the
    chains' and turns' error edges, diff highlighting and error-output blocks keep their colour; A/B
    sides and subagent roles keep their identity colour, since it keys the charts; selection and links
    keep theirs. Words and numbers — tags, verdicts, counts, "1 error", the Errors column — are default
    or muted text without a frame; a clickable chip keeps a neutral frame. Red "ERRORS 1"-style pills
    read as alarms on figures that are usually routine.
  - *A count is a footnote.* The findings count is a grey superscript after its owner's name, on the
    rail, the chat header's link and *What to do* only; the badge SDK dropped its `tone`
    ([[module-extension-api]]).
  - *One reading per page.* Labels and legends are sentence case (`tr-text-metadata`, no caps styles);
    "nothing is applied automatically" and the like appear once per page; rules, methods and legend
    explanations sit behind an ⓘ (`InfoHint`): a popover opened by a click or a tap, not a hover
    tooltip, so a touch user still reaches them (review of #1605); its accessible name is the text.
  - *Views that re-showed data went:* *Sessions › By day* (the list sorted by start answers it; its
    `day.timeline` query left the server half, the core keeps the library function) and the hotspots'
    heat tree. Kept on purpose: the process map and A/B's text filter. The session view's modes, exports
    and header actions were not decided this round (the question was left open) and are unchanged.
- **The vanilla `/insights` command stays out of ThinkRail.** The core package ships it for vanilla pi
  (S11); ThinkRail composes only the library. A user who installed the package for vanilla pi shares
  `~/.pi/agent/settings.json` with ThinkRail, so the descriptor lists the package in
  `supersedesPackages` and the host drops its extensions from every session's loader while this
  extension is on ([[submodule-server-extensions]] `omitSupersededPackages`) — the panel covers the
  command, which would read with vanilla locators and miss ThinkRail's delegation folders. Switching
  this extension off lets the user's install load again — in chats already open too, which reload for it
  once their turn ends (only those that load the package) — and Settings → pi packages says the package
  is replaced by Insights while this extension is on.
- **The headline is pi-recorded.** Tokens and cost are pi's recorded totals. Subagent spend that pi's
  total misses shows as its own labelled line, "+$X subagents outside pi's total", and is never folded
  in. A model that records $0 reads "$0 · not recorded" with its tokens.
- **Hybrid provenance.** Only `approximated`, `notRecorded`, `partiallyRecorded` and `notMeasured`
  figures get a visible tag (quiet text, *Simplified again*); exact figures stay clean. Every figure has a tooltip with its origin, how it
  was computed, and its source fields.
- **Sessions of removed workspaces stay listed**, with a badge, subagent figures "not measured" and no
  *Open chat*. `workspace.remove` deletes a workspace's pi sessions and delegation folder, so only
  survivors appear: sessions from older builds, a failed teardown, or a worktree removed outside
  ThinkRail.
- **A generic extension tab**, not a tool of its own: the shell's `extension` center tab and the palette's
  `view.extension.session-insights.sessions` ([[submodule-web-shell]] § Extension panels). The rail icon
  is still no tool (no `LayoutToolId`, no pane, no protocol change): a button after the tools that opens
  the tab.
- **Version skew is a notice, not a misread.** When the server half's declared version
  (`PanelHost.hostApiVersion`) or a result's `apiVersion` differs from the web half's, the panel asks the
  user to update ThinkRail instead of rendering the payload.
- **One name, Insights / «Разбор»** (user decision 2026-11-30), never "analytics", which in ThinkRail
  means product analytics (PostHog). It replaced three panel titles — Session insights, Session analysis,
  Session comparison — whose Russian ones differed by a letter («Разбор сессий» / «Разбор сессии»)
  and whose list title also named its own *Insights* tab: the hub's tab reads "Insights", a tab of its
  own "Insights: <session>" or "Insights: A ↔ B", the findings *What to do* / «Что улучшить».
- **The JSON viewer is the extension's own.** `resource-renderers`' `JsonTree` is coupled to review
  threads and not exported; making it props-only would reshape a shared renderer for one consumer, and the
  viewer needs cut chips and embedded-JSON parsing nobody else does. It moves to `packages/ui` with a
  second consumer.
- **Canvas never parses a token's `color-mix()`.** Colours reach canvas through a probe's computed
  `color` canonicalized by `cssColorToHex` (moved to `@thinkrail/extension-sdk/ui/theme`), re-read on `onThemeSwap` and
  `onFontsChange`. This resolves the unconfirmed assumption that WebKit 17's canvas accepts `color-mix()`:
  it was not verified (no WebKit runtime here), and the trace no longer depends on it.
- **Files open by workspace-relative path only.** Bodies are redacted (home → `~`), so the server resolves
  each `read`/`edit`/`write` path against the session's `cwd` (the workspace's worktree) before anything
  leaves it: inside, the browser receives the relative path and `PanelHost.openFile` opens it in that
  workspace; outside (skills, `/tmp`, another checkout), it receives the redacted path and no link.
- **Tool-call diffs stay analytics** (C3). The matrix and diffs come from the edit and write calls and are
  badged "from tool calls"; the host's turn receipts join by path when present and are never fed back into
  the turns module.
- **The heat tree's shared rows stay in `@thinkrail/ui`.** `TreeRow`, `DiffStatBadge` and `folderChains`
  moved from `apps/web/src/panels` to `@thinkrail/ui/tree-row`, `/diff-stat-badge` and `/folder-chains`
  when the heat tree became their second consumer; `ChangesTree` stays app-local. The heat tree is gone
  (*Simplified again*), the rows stay: the app's trees use them and the session Overview's files card
  `DiffStatBadge` (through `@thinkrail/extension-sdk/ui/diff-stat-badge`, the only one of them the SDK shares), so moving them back would only churn imports.
- **The process map is its own lazy chunk.** `@xyflow/react` and `@dagrejs/dagre` (exact catalog pins)
  load only when the map view is shown: about 186 KB (60 KB gzipped) plus 11 KB of xyflow's structural
  CSS, none of it in the entry chunk or the statistics chunk. Edge labels are SVG inside the custom edge
  (an HTML label renderer would need an inline style), nodes carry their own token classes, and the
  attribution stays (xyflow asks that only Pro subscribers hide it), restyled with token utilities on the
  map's frame (`[&_.react-flow\_\_attribution]:…`); it is a link that leaves only when clicked. "What follows an error" stays hand-laid
  SVG (no unmaintained sankey dependency); the matrix publishes the sequential ramp's first four steps.
- **One hub tab with a navigation, not a tab per session** (user decision 2026-11-30, direction D of
  four mocked variants). The list, a tab per analysed session and a tab per compared pair, each with
  sub-tabs, made too many tabs whose difference was not obvious, and users found the list only by memory.
  The hub gives this session, two sessions and the project one place, and the number of center tabs no
  longer grows with every opened session. The in-panel route rejected before (it would lose the list's
  state, show one session at a time and persist nothing) is answered by the hub's state keeping the
  list's place beside the items, the open-item lists, and the view state the host persists with the
  layout. *Open in new tab* stays for side by side, and `session` / `compare` tabs opened before the hub
  keep working.
- **No pane beside the chat** (user decision 2026-11-30). The chat's *Insights* link opens the hub on that
  session, and a picked call is not highlighted in a chat beside it; *Open in chat* switches to the chat
  at that call. It reverses the pane inside the chat's tab chosen 2026-11-22 (option 4A): one place for
  every job beat a narrower second copy of the session view per chat, and the SDK's `chatPane` placement
  went with its only consumer ([[module-extension-api]]).
- **The panels are wide and hide the panes once, on open** (option 6B): opening an Insights tab that is
  not open yet hides the side and bottom panes through the shell's `hideAllPanels`; nothing restores them
  on its own, and *Hide all panels* (Ctrl+Shift+F12 / ⌘⇧F12) brings back exactly what was hidden.
- **The Overview is one query, not six.** `session.overview` composes the sections' own builders from one
  trace snapshot ([[module-pi-session-insights]] § Decisions); fanning out six existing queries from the
  web would take six round trips and could show cards from different revisions. The project Overview
  holds to it too: `project.overview` reads one index snapshot for all six cards.
- **The badge counts what is warm or remembered and never starts a read** (user decision 2026-11-30).
  Reading a project's sessions takes seconds on a large history (5.2 s for 795 MB), too much to spend on
  every launch for a number on an icon, so `findings.count` answers from digests already built, else from
  the tally the last complete findings answer remembered (numbers only), else nothing; the count can lag
  until the hub reads the project again. The seam is a declared query the shell asks
  ([[module-extension-api]] `badge`): a web-half callback was rejected because the shell would run
  extension code outside a panel, and a server push because it needs a new protocol.
- **A two-session diff is its own view, not a section.** It reads two sessions, so it fits neither
  session's sections: a hub item under *Comparisons*, keyed by the ordered pair, and `compare {a, b}` is
  the same view as a tab of its own (one per ordered pair) for *Open in new tab*.
- **Search reads the digests' columns and the lines that can match.** Facets and filters come from the
  per-session search columns built with each digest; free text re-reads only the candidate events' lines
  with a byte prefilter, newest session first, cancelled by a newer `seq` and paged by cursor
  ([[module-pi-session-insights]] § Decisions). SQLite FTS stays out: the streaming scan met the 1 s p95
  budget on the real-size corpus.
- **Exports go to the asking workspace's Artifacts, the session's own may be gone.** The panel's scope names
  the workspace (`PanelHost.scope`), so an export of a session from a removed workspace still lands where
  the user is; the fixture's snapshot needs the session's workspace open, since its tree is in that
  worktree's repository.
- **Statistics are memory-only digests, polled with a backoff.** The cold build reads every session of the scope once in
  the background (7–9 s for a 410 MB synthetic corpus, under 3 s for a 205 MB real one, no event-loop
  stall over ~30 ms); warm answers take tens of milliseconds. Persisting digests would put error lines and
  prompt excerpts on disk, against the core's no-message-text cache rule, so a restart rebuilds them, and
  so does a switch-off and back on, which drops them. Asked again for the project Overview and the badge,
  the user kept the rule (2026-11-30) at a measured 5.2 s cold read per launch of a real 795 MB /
  153-session project (warm ~0 ms, the largest event-loop gap 15 ms): the Overview shows its summary
  cards meanwhile, and the badge its remembered count ([[module-pi-session-insights]] § Decisions).

## Slices

Each slice is visible and shippable; the SDK arrived with the first. S1+S2: SDK, index, session list
and provenance. S3 (shipped): the session view, trace explorer, call details, the categorical palette and
the jump to a message or tool call. S4 (shipped): turn cards, the actor timeline, the day view and the
host's context-window service. S5 (shipped): subagent waves and nested subagent traces, todo-plan and
skill bands, errors and repeats as recovery chains. S6 (shipped): context and cache with the adjacent
request diff, why a session is expensive, the files matrix and `PanelHost.openFile`. S7 (shipped): the
statistics mode — findings in all four rule groups, usage and cost by day with its tables, hotspots with the
heat tree (and the `TreeRow` / `DiffStatBadge` / `folderChains` move). S8 (shipped): action
sequences (matrix, lazy process map, what follows an error), slice comparison with seeded bootstrap
intervals, and the step-aligned two-session diff in its own panel. S9 (shipped): faceted search across
sessions from the list panel's toolbar. S10 (shipped): labels and notes in ThinkRail's store with the list's
label filter, `label:` and the comparison by label, and the HTML, Chrome-trace and e2e-fixture exports into
Artifacts with the post-export secret check. S11 (shipped): the
vanilla-pi `/insights` command in the core package, which left `private` and passes the parity gate with
its first changeset — publishing it is a human release step — and the host keeping a user's install of it
out of ThinkRail sessions. S12 (the UX follow-up to #1417): select-and-compare and *Compare with…*, the
list's Sessions · Days · Insights tabs with the A/B rename, the Overview and six sections, the one-line
header, the analysis beside its chat (the SDK's `chatPane`), wide panels with the shell's *Hide all
panels*, per-tab view state, and the ten defects found while recording the tutorial videos. S13 (the
hub): one Insights tab per workspace with its navigation, open sessions and comparisons that survive a
reload, intents from chats and *Open in new tab*, the rail icon in the top group and one name family,
replacing S12's list tabs and the analysis beside its chat. S14: the hub lands on a project Overview
(`project.overview`), and the findings count shows on the rail icon and the chat's entry points
(`findings.count` and the SDK's `badge`). S15 (simplified again): quiet counts and tags, the count as a
footnote on the rail and the chat link, sentence case with rules behind ⓘ, and no day view or heat tree.

Accepted view choices for the remaining slices (product walkthrough, all deterministic, no LLM):
- Trace: a tree column + Gantt with todo and skill bands, switchable with per-turn summary cards; call
  details in a side panel with tabs, a JSON viewer and tool-aware renderers.
- Timeline: actor swimlanes with a who-waits band and labelled idle-gap compression (the day view of all
  sessions on one strip was removed, *Simplified again*).
- Subagents: fan-out/fan-in waves per spawn with the rationale quote, the result and where the parent
  read it.
- Errors: recovery chains with per-tool recovery rates; a chain opens its cluster, the argument diff
  between attempts and the edits made in between.
- Todo plan and skills: bands on the shared time axis; skill scope is a labelled heuristic.
- Context and cache: per-call composition bars (estimates scaled to pi's total) with compaction drops and
  a cache strip with causes, plus a read-only diff of adjacent model requests.
- Cost: a one-line diagnosis and the costliest moments linked to calls; tokens where cost is $0.
- Files: a file × turn matrix; hotspots as a ranked list with a rule-based action (the auxiliary heat
  tree was removed, *Simplified again*).
- Statistics: per-day usage with sortable tables; findings as evidence cards (skills, commands and
  tools, context/cache/cost, files and repeated instructions); action sequences as a transition
  matrix, a process map and "what follows an error" behind one switch; slice comparison with bootstrap
  intervals and a grey "not distinguishable" verdict; a step-aligned two-session diff.
- Search: faceted (`tool:`, `error:`, `file:`, `skill:`, `model:`) across sessions.
- Exports: self-contained HTML with secret masking, a Chrome-trace file (no "Open in Perfetto"), and an
  e2e fixture cut (session + workspace snapshot when a turn tree exists), all into Artifacts.
