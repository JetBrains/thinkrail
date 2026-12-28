---
id: submodule-web-chat-resources
type: submodule-design
status: active
title: Chat Resources — the Resources card and roster for command and subagent work and MCP servers
parent: submodule-web-chat
depends-on: [module-contracts]
tags: [chat, resources, public-surface-checked]
---

## Responsibility

The current chat's **Resources** surfaces: the one three-column **card** the message-box bubbles open and
the **roster** the parent's Resources workbench tool shows. Their entry points — the bubbles, the Resources and MCP-attention
rows of the chat header's `⋯` menu, the tool's rail tile — are the parent chat's and the shell's
([[submodule-web-chat]] *Chat header*, *Chat Resources*). Together they make agent-created work —
background commands and subagents — glanceable while you type, inspectable without scrolling to old tool
calls, and stoppable, without confusing it with user-owned workspace terminals; and they show the chat's
MCP servers — quietly, in a bar under the roster — each inspectable for its state and per-chat actions.

Both render one host-reported snapshot through one row grammar. A resource's detail is a workbench
**resource tab**, which the parent chat composes from this module's `ResourceDetailHeader` and its own
bodies (*Resource tabs* in [[submodule-web-chat]]); this module places nothing in the workbench itself.
The same grammar also owns the transcript's **result row** (below), so a finished command or background
subagent reads the same in the chat as in the roster's history.

## Boundary

- **Owns:** props-driven `ResourcesCard`, `ResourcesRoster`, `ResourceDetailHeader`,
  `CommandLogView`, `ResultRow` and `SubagentRunLine`, exported through `index.ts`, plus the private row/state vocabulary
  they share, the pure delegation tree (`delegationTree.ts`: nesting, order, visible rows, node choices,
  tree keys, ancestors) with its private twisty (`TreeTwisty.tsx`) and subtree Stop label
  (`treeLabels.ts`), the private MCP rows and detail header (`mcpRow.tsx`), the roster's private MCP bar and
  its popover (`McpBar.tsx`), the private port chip, addresses and Open links (`ports.tsx`) and the
  log's pure local-URL split (`localUrls.ts`), and the roster's private Peers section (`PeersSection.tsx`). The result row's expanded body is
  a slot the parent fills. The bubbles that open the card, its open/highlight/pin state, where it floats
  or docks, the per-server call tallies (`McpUsage`) and the pane that mounts the roster are the parent
  chat's (`IslandBubbles`, `ChatResourcesCard`, `ResourcesRailPane`, [[submodule-web-chat]]).
  A row asks to open with a `ResourceOpenTarget` (`command` | `subagent` | `mcp` | `batch`, the id and name the
  parent's resource tab needs) and a `ResourceOpenIntent` (`preview` | `keep`). `mcpResourceId` names an MCP server's roster id
  (`mcp:<name>`), so the parent can match its open resource tab to a row.
- **Public surface:** `IsolatedChanges`, `IsolatedChangesProps`, `IsolatedApplyMode`, `IsolatedPending`,
  `IsolatedConflictDialog`,
  `ResourcesCard`, `ResourcesCardProps`, `ResourcesCardColumn`,
  `ResourcesCardPlacement`, `McpUsage`, `ResourcesRoster`,
  `RosterSection`, `SectionChoice`, `SectionChoices`, `rosterSectionDefaults`, `pruneSectionChoices`,
  `NodeChoices`, `rosterNodeDefaults`, `pruneNodeChoices`, `resourceAncestors`,
  `ResourceDetailHeader`, `ResourceDetailSubject`, `ResourceLineage`,
  `CommandLogView`, `ResultRow`, `ResultReceipt`, `ResultSource`, `SubagentRunLine`, `ResourceTarget`,
  `ResourceOpenTarget`, `ResourceOpenIntent`, `mcpResourceId`, `ResourcePreview`,
  `ResourcePreviewDetail`, `ResourcePreviewCall`.
- **Allowed external deps:** contracts, React, Remix icons, shared UI primitives and theme utilities,
  `@thinkrail/locales` (UI strings), and `lib` (the shared MCP state vocabulary, relative time). Time
  arrives as a `now` prop so formatting stays pure.
- **Forbidden:** store/transport, server/portable extension packages, Pi value imports, process
  execution, log persistence, subagent transcript fetching, and workbench placement. Parent-chat
  integration (what a resource tab shows, where the surfaces mount) and sibling dependency edges
  belong to [[submodule-web-chat]].

## Row grammar

Every surface renders a resource as one line: name (command display name or subagent role) · activity
(the command text or the task, truncated and muted) · state · elapsed. A row's visual state collapses the
wire statuses into one in-flight presentation and four settled ones:

- *running* commands and *running* subagents → **Working** (breathing primary dot); a *running* subagent
  whose open question waits for the user (`openSubagentQuestion`, route `user`) → **Needs you** (a question
  glyph in the warning colour, sub-step 4); *queued* → **Queued**; *stopping* → **Stopping…** — all live,
  all sorted before settled rows, **oldest start first regardless of live state**, so a row never jumps
  when it starts, asks or begins stopping. A running subagent's activity is its open question instead of its
  task: "Asks you: …" for the user's, "Asking parent: …" while it waits for its parent (the row stays
  **Working**);
- *completed* with exit 0 / *completed* subagents → **Done**; nonzero exit, *error* → **Failed**;
  *stopped* / *aborted* → **Stopped** (a user stop is not a failure); any run flagged `interrupted` →
  **Interrupted** (power glyph), whatever status it carries — the host or the chat's teardown cut it off,
  which is neither the user's stop nor the work's failure.

**List rows** — the card's and the roster's (user-settled 2026-12, `resources-rows-v3` mockup). A list is
one CSS grid and each row a subgrid row: **twisty · state icon · name · activity · port · elapsed · exit**
(twisty, port and exit in the roster only; the twisty column exists only while the subagent tree nests, so a
flat list — every list from a host without nesting — keeps the grid without it), so names, activities, ports
and times line up down the whole list at every depth; the name
is capped (about 45% of a card column, 34% of the roster) and the activity truncates first. Section headers and the fold span every column. The kind glyph moves to the group header (card column, roster section: terminal,
robot; the plug heads the card's MCP column and the roster's MCP bar). The state is the icon's **shape** — breathing dot while working, ✓ done, ✕ failed, ⊖ stopped,
power interrupted, clock queued, spinner stopping — and colour marks only what is live (the dot and the
elapsed time in primary) or needs attention (an MCP warning, a subagent's question for the user); everything else is subtle grey, with no
success green and no error red. No state word shows: it is in the row's accessible name
(`name: activity, state[, elapsed]`) and `data-state`. Exit codes are plain subtle text, shown only when
nonzero. Stop takes the elapsed time's cell on hover, focus and hint mode for live rows (a settled row has
no Stop), so rows never change height.

**Port chip** (`task-resources-ports`, user-settled 2026-12). A live command whose snapshot carries
`ports` (local addresses it printed, with the host's latest TCP answer) shows one chip in the roster's port
column — never in the card, on a settled row (the host sends none; the row checks liveness too) or a
subagent. Like Stop it is a **sibling** of the item, so the item holds no control and the preview never
opens over it. The chip leads with the first answering port: `:5173 ↗`, a link
(`target="_blank"`, explicit tab stop) the desktop routes to the system browser, in the info colour — the
link colour, not a state; a port that stopped answering is dimmed subtle text, not a link, titled *Not
responding*. More ports add a subtle `+N`; the title and the link's name list every address with its
answer. *Decided here:* the first answering port leads, so a dead first port never hides a live one; the
dimmed chip drops the arrow; ports stay openable in a stale snapshot (a URL, not a control on the work).

**Delegation tree** (sub-step 3, user-approved design; `resources-redesign` mockup P8). The roster's
Subagents section nests the chat's delegation tree: a node sits under the subagent that started it
(`spawnedBy`; a subagent's command under its `ownerSessionId`), and a node whose parent the client does not
hold sits at level 1. Siblings follow the list order — subtree-live first, oldest start first, then settled
newest first. Nesting lives only in the twisty column: (level − 1) 14px guide segments — a hairline
`border-default` line for an ancestor with later siblings, a tee or an elbow for the row itself — then the
chevron of a node with children. The chevron toggles without selecting or opening (a sibling of the item,
like Stop; `tabIndex=-1`, since the keys cover the keyboard); a node is open while its subtree runs and
collapsed once it settles, and a manual choice is the parent's per-node `SectionChoice` (`NodeChoices`, `nodes` /
`onNodeChange`), pruned like a section choice (`pruneNodeChoices` over `rosterNodeDefaults`). A collapsed
node keeps its own state icon and adds a **`+N` pill** — the descendant rows it hides, with the worst one
among them as its glyph (needs you > failed > live > interrupted > stopped; all done shows none), also in the
item's accessible name (`…, 2 more inside (worst: Failed)`); sub-step 4 put **needs you** first and live
before the settled interruptions, so a collapsed branch never hides a question for the user; a collapsed ancestor, like a collapsed section, still shows its
selected and just-left descendants (at their own level, outside its count). A row's **Stop stops its
subtree** and says so when the subtree runs more work: `Stop worker and its 2 subagents`, `… and its 1
command`, `Stop worker, 2 subagents and 1 command`. The chat's own commands are the Commands section; a
subagent's command appears only under its owner, so one row per id keeps selection and focus unique.
*Rejected:* listing child commands in Commands too with a "via worker" mark (mockup P8) — two rows for one
id. Counts: *subagents* counts every live node at any depth (section header, bubble, divider chip, Stop all),
*commands* only the chat's own, `+N` the hidden descendant rows.

**Best-of batches** (design B3, v159). Summaries carrying the same `batch` id gather under one synthetic
row of their own (`RosterResource`'s `batch` kind, `batchGroups`, built in `buildDelegationTree`): named
"Best of N", the task's first line as its activity, live while any candidate is, else done (interrupted
only when all were), its elapsed time the longest candidate's. Its candidates nest under it as "Candidate
A"…, without the "by you" chip (the batch is the user's) and with their isolated mark; the card shows the
row with its `+N` pill like any parent. It opens the batch's Compare tab (`batch` target) and its Stop is
the parent's `onStopBatch` — `subagentBatch.stop` behind the controls' `batch:<id>` action — never a
subtree stop; it has no hover preview. Tallies and the Subagents counts still count candidates, never the
batch row. The isolated conflict dialog is also exported (`IsolatedConflictDialog`, its Discard optional)
for the Compare tab.

**Result rows and the detail header** keep glyph + colour + word — the kind glyph with a status dot, the
state word in the success/error colours, an exit badge — because each stands alone rather than in a list to
scan (user decision). *Superseded (2026-12, user-settled):* "state is always glyph + colour + word" for list
rows, and the kind glyph in every row — a second green and red in every finished row made the lists loud,
and the group header already names the kind.

**Hover preview** (user-settled 2026-12, `resources-hover-preview` mockup). A list row's button opens a
preview after 500 ms of pointer hover or on keyboard (focus-visible) focus — not on a click's focus — and
closes when the pointer leaves, focus moves, on press or on `Escape`; it never takes focus or the pointer
and leaves the accessible name untouched. It shows what the row does not, never a repeat of it (a tooltip
with the state word was rejected as duplicate): the header (kind icon · name · subagent model or MCP
transport and tool count · short status), then — a command: its addresses first, as text (the preview
takes no pointer; one that stopped answering says so), its full command and the last five output
lines (skeleton while loading, an honest line when unavailable); a subagent: the full task, **Now** (its
latest tool call) and **Last message**, only **Last message** once settled — a transcript excerpt is never
called a report, since a run that failed without text has none (review finding, 2026-12); an MCP server: its calls in this chat
(count, failed, the last three — time · tool · arguments · ✓/✕ in grey) or, for an attention state, what
happened and what to do. A footer names click → preview tab and double-click → tab. Colour follows the
list rows. The card and roster take one `preview: ResourcePreview` from the parent — the open `target`, its
`detail` and `onOpenChange` — so the parent reads data only for the one open preview (the module stays
props-only); the preview opens away from the composer in the card and to the left of the roster's pane
(the MCP bar's chips included), clearing the list it belongs to. Built on the owned `Tooltip` (open delay, collision handling, a
non-hoverable pass-through surface), like the island's activity preview. Over the floating card one
`Escape` closes the preview and the card, which also cancels a pending open. The preview leaves its own
dismissal to Radix, which restores the hover delay for the next one. The docked card and the roster have
nothing to dismiss beneath the preview, so there `Escape` stops at it: let through, it would reach the
shell and move focus off the row.

Elapsed time is coarse (minutes) because the shared clock ticks every 30 s; it is a live row's duration,
or a settled row's run time — a command's finish minus start, a subagent's host-reported `durationMs`
(absent from an older host, so that row shows no duration rather than a guess).

## Presentation

**Entry point.** The chat header's `⋯` menu carries a **Resources** row with the count of active
resources only while the snapshot is authoritative: live rows plus MCP servers that are connected or
starting; before the first read, during reconnect, or after refresh failure it shows an explicit
unavailable-count mark (`—`) and a matching accessible label rather than claiming zero. Its icon
breathes only while background work runs, so an always-connected server never animates. Selecting it
reveals the Resources tool. While any of the chat's servers needs sign-in, failed, or awaits approval, an
**MCP attention** row opens Settings › MCP servers and the `⋯` trigger shows its attention dot. There is
no "new results" mark anywhere in Resources (user-settled, 2026-11: "new" read as a strange concept;
this supersedes the 2026-10 "Resources announces, the chat marks receipt"). *Superseded (2026-12):* a
standalone header button with a sibling attention marker; the header now keeps only cost and context
(user decision with the idle island).

**Card.** `ResourcesCard` is the one card every resource bubble opens (user-settled, 2026-12, from the
`resources-composer-card` mockup): up to three columns — **Subagents · Commands · MCP** (subagents first,
user-settled 2026-12, the order the roster and the stacked bubble use) — and **no header**.
Each column heads itself in one row on the pane-row role (`h-panel-row`, 22px at the default
density: title in sentence case, `tr-text-emphasis` · count · a link-like toggle — *Superseded (2026-12,
user-settled):* the uppercase caption face, which read as shouting next to the rows); **Open all ·
Pin · ×** sit at the right end of that row, over the top-right column, with an invisible copy of the
tools reserving their width in whichever header they cover. That reserve never shrinks; the column title and
its toggle truncate instead, so the tools cannot cover `+N unused` even beside a staleness word (review
finding, 2026-12). Each column heads with its kind icon; its rows
are list rows on the same role (`resourceRow`, `mcpRow`), following Density with the Resources pane, on
that column's grid; the card keeps its compact 12px type. Columns split by a hairline; under a container width of about 280px per column (560px for two, 900px for
three — the last header also holds the tools) the grid stacks into
one column (container query, CSS only) and the headers become section headers. The card has no frame of
its own: the parent's popover or docked slot draws it.
- **Columns.** A column shows only while it has something to act on (user-settled 2026-12,
  `resources-card-active-columns` mockup); the shown columns share the width equally, and with none the
  card renders nothing (the parent shows no card then either). Commands and Subagents list only their live
  rows (queued and stopping included); Subagents shows no tree — the live tree's level-1 rows, each with a
  `+N` pill of the live descendant rows it stands for and the subtree Stop label — and counts every live
  subagent, Commands the chat's own; finished work lives in the Resources tool, which ✓N
  reveals ([[submodule-web-chat]] *Idle island*). MCP shows only while a server **needs attention**
  (sign-in, failed, pending approval, invalid config) and lists just those: the MCP state icon (below) ·
  name · the state word in the warning colour; its count is the servers shown and **+N unused** (servers
  this chat never called) opens Settings › MCP servers. A called server that is fine is history, like a
  finished run — it lives in the tool and its tab. *Superseded (2026-12, user-settled):* always three
  columns (two without MCP support) with an empty column saying so, and an MCP column listing every
  server this chat called — empty columns took a third of a pinned card for nothing.
- **Rows.** The whole row is one control (`resource-inspect`, accessible name
  `name: activity, state[, elapsed]`): a click asks for a **preview** tab, a double-click for a **kept**
  tab (`onOpen(target, intent)`; a repeated click's second press is ignored so a double-click never asks
  twice). A failed control request replaces the activity in the error colour — an error message, not a
  state — so a row never changes height.
- **Tools.** Open all asks the parent to reveal the Resources tool; Pin (`aria-pressed`, Line at rest,
  a primary Fill glyph while pinned) toggles the parent's pin; × closes, and is absent while docked.
  While not authoritative a staleness word (reconnecting / out of date / updating) leads the tools and
  every Stop is disabled. `highlight` marks the column its opener stands for, neutrally: a
  `border-default` top edge (only beside other columns) and a default-colour title (`data-highlighted`) —
  no fill, so the band keeps the chat canvas (user, 2026-12: a selected fill turned a one-column band grey). `placement` (`floating` | `docked`) and `pinned` shape the
  tools and the test hooks, and `placement` also decides whether `Escape` over a row preview closes the card
  (*Hover preview*); where the card sits is the parent's.
- **No Stop all in the card** (decision with this design): the per-row Stop covers a glance, and
  Stop all keeps its confirmation in the Resources tool, one Open all away.

*Superseded (2026-12, user-settled):* the per-kind live-only card (`kind: command | subagent | all`)
with a header, a footer **Open Resources** and **Stop all subagents** — one card per bubble split one
picture into three and hid MCP servers that the chat had used. *Superseded (2026-12, user-settled):*
**+N done** (a column's newest five finishes) and the primary-tinted highlight — the card is for current
work, and the Resources tool already holds every finish.

**Roster.** `ResourcesRoster` is the body of the parent's Resources workbench tool: the active chat's
whole roster, with no detail column — a resource's detail is its resource tab. A header line carries the
parent's `scope` (`· <chat title>`), the summary chip and **Stop all subagents**. Beside the title the chip
reads as the chat's status, so it covers the chat's own run too (user-settled 2026-12, a bug report: it said
*idle* while a chat woken by a subagent's result kept working): `working` while the parent's `working`
(the host's `execution === "running"` for this chat) holds, `working · N active` with live background
work as well, `N active` for background work alone — neutral, with a small breathing primary dot — and
`idle` only when both are quiet; while not authoritative it says why instead. The chip is plain text with its
dot, no outline (user-settled 2026-12: a bordered pill beside the title read as a button). **Stop all** is a
neutral icon button, destructive only on hover, focus or press. The roster's root is a column: a scrolling
listbox (the header line, the work sections, the retention footer) and, pinned under it, the MCP bar
(*MCP servers*). The listbox is one list grid (*Row grammar*) grouping work by kind —
**Subagents**, then **Commands**, each headed with its kind icon and its live and finished counts and
omitted while it has neither; one empty line stands in when the chat never ran any.
**Every section header is its collapse toggle** (`SectionHeader`: a chevron disclosure button inside the
`h3`, `aria-expanded`). By default a section is
open while it has live rows and collapsed to its header line otherwise, the header then carrying the
history's outcome tally (user-settled 2026-12, `resources` mockup). A manual toggle is the parent's per-section
`SectionChoice { open, defaultOpen }` (`sections` / `onSectionChange`, same lifetime as the history
expansion): it holds while the default it overrode still applies, and the next change of that default —
work starting or ending — hands the section back to the rule,
so a section closed by hand opens again when new work starts there. The pane then discards the choice
(`pruneSectionChoices` over `rosterSectionDefaults`, the roster's own default rule), so the old default
coming back later does not revive it (review finding, 2026-12). A collapsed section still keeps the
selected row (and the just-left one) under its header. An open section without live rows shows its
history straight away (newest page, Show more), with neither a fold row nor Collapse — the header folds
it; the fold row (below) exists only under live rows. Rows emit the shell's focus-recovery vocabulary
([[submodule-web-shell]], *Focus recovery*): each section is a `data-focus-list` (`resources:<section>`),
each roster row a `data-focus-row` with its item as `data-focus-row-primary`, and the section toggle is
the list's `data-focus-fallback` — so when a section collapses on its own under a focused row (its work
ended), focus lands on that section's header, not the pane's first one. The fold,
Show more and Collapse carry a kind-scoped `data-focus-slot` (`resources-fold:<kind>`, …): recovery
matches a slot before a list fallback, and a bare test id shared across kinds sent focus to the other
section's fold (review finding, 2026-12). Every section control has an explicit tab stop (`apps/web`
*Get right*: WKWebView leaves a plain button out of the Tab order), and a collapsed header's accessible
name keeps its live count beside the outcome breakdown.
The roster is dense like the other side panes: rows sit on the shared `--panel-row-height` role, kind headers
are slim, and a hairline separates each kind group from the one above it, so the groups read apart without
spacing them out.
Inside an open kind with live work come its live rows, then one borderless **fold row** that holds every finished row (user-settled
2026-12, `resources` mockup): `› N finished` with the outcome tally (the grey list glyphs ✓ done · ✕ failed ·
⊖ stopped or interrupted, in its accessible name too); N is the chat's whole history from the parent's
`history` tallies, or the rows it holds when it holds more — one effective tally feeds the header's count,
its tally and the fold's breakdown, so they never disagree. It reads as a list row, not a box. Collapsed, the fold keeps
only the selected row above it, so the row of an open resource tab is in view — and, for one double-click
window after the selection moves, the row it just left, so the first click of a double-click never shifts the
row under the pointer (review finding, 2026-12); the fold then reads `› K more finished`, counting the
rest. In Subagents the fold holds whole finished runs: it counts the finished subagents outside the live
trees (a settled node under a live parent stays in the live tree, and the header's count includes it).
Expanding shows the whole held history below the fold row, newest first; the expanded tail ends with
**Show 20 more · L left** (Commands) or **Show older · L left** (Subagents, which page by run, so a page's
size in rows is unknown; L counts nodes) while the host holds more than the parent does (`remaining`,
`onLoadMore`; absent for an older host) and **Collapse**. Expansion is the parent's per-kind state (`expanded` /
`onExpandedChange`); a page load's pending and error state arrive as the `history:<kind>` action. Rows hidden by a fold, a collapsed node or a collapsed section are not items, so `↑`/`↓` walk
only what is visible.
*Superseded (2026-12, user-settled):* a **Finished · N** sub-heading with the newest five finished rows
above a boxed fold — history took more room than the work that was running.
**Peers** (sub-step 5, v156). Under the work sections, above the footer, the roster lists the chat's
`peers` (`PeerResourceSummary`, oldest first; absent from an older host) in its own **Peers** section —
peer glyph · *Peers* · count, `· N active` while any works — one row each: state icon (the breathing dot
while working, the warning question glyph when it needs you, nothing when idle) · role · title · the state
word (warning colour for needs you) · the first line of its last report, muted. The row is one button
(`role · title, state` as its name) that asks the parent to open that chat (`onOpenPeer`) — a peer is a chat,
not a resource tab — and a working or waiting row adds a Stop beside it (`onStopPeer`, the peer's current
run only). Peers are not work rows: no tree, no fold, no keyboard walk, never counted in the summary chip,
the bubbles or Stop all. With peers but no work, the empty line gives way to the section.
The footer says where history lives: kept until the workspace is archived (`retained`) or, from
an older host, only for this host session.

The roster is a tree (`role="tree"`) of one-line items: each kind section is a `role="group"` — a
`display: contents` fieldset, since lint reserves the role for one and a fieldset's own box breaks
Chromium's subgrid — and every row a flat `treeitem` with `aria-level`, `aria-posinset` / `aria-setsize`
among its siblings, `aria-expanded` when it has children and `aria-selected`, so all rows stay on the one
subgrid. **A click or `Enter` opens the row's resource tab as a preview, a double-click as a kept tab**
(`onOpen(target, intent)`, VS Code's explorer semantics, user-settled 2026-12); `↑`/`↓` only move the
selection (`onSelect`) over visible rows, starting from the focused item; on an item `→` expands a collapsed
node, then moves to its first child, `←` collapses an open node, then moves to the nearest visible
ancestor, and `Home`/`End` reach the first and last visible rows. *Superseded (sub-step 3):* a listbox of
options. Selection is the
parent's (`selectedId`): the roster never selects a row on its own. Each item keeps its activity in its
accessible name (`name: activity, state[, elapsed]`), so two same-role subagents stay distinguishable; the item
contains no control — its twisty, Stop and port chip are siblings inside a presentational row wrapper, which
carries the row's test ids, `data-level` and `data-selected`. **Stop all subagents** is guarded by the parent's confirmation that names
the live subagents at any depth — and, once the tree nests or its subagents run commands, that the ones they
started and the commands they run stop too ([[submodule-web-chat]] *Chat Resources*); it never stops the main
chat, its own commands or future delegation. A
non-authoritative snapshot disables controls and says why, in the summary chip and the card's tools
alike: `disconnected` → "reconnecting" plus the stale banner; `refreshFailed` → "out of date" with
"Couldn't refresh resources — retrying." above the error and Retry; `unavailable` (a permanent failure
the sync will not retry) → "out of date" with "Couldn't refresh resources." and Retry, never promising a
retry that will not come; a brief in-flight `refreshing` → "updating" with no banner, so a push no longer
flashes the stale banner. "Reconnecting" is reserved for a socket that is actually down.

`ResourceDetailHeader` heads a resource tab: for a nested resource the parent's `lineage` leads with a
breadcrumb — `chat › worker › scout` (`resourceAncestors`, outermost first; a parent the client no longer
holds shows its default name and ends the walk), the chat segment selecting the chat tab and each ancestor
opening its tab as a preview, the current resource last (`aria-current`); a direct child or command shows
none. It then repeats the row's name and state and offers Stop for live rows, an outline **Open :port** link per answering port of a live command (system browser), a reason
line for an interrupted run, plus — for a subagent whose snapshot carries `model` — a **Model** item
rendered by the parent's `renderSubagentModel(summary)` (nothing when the host sent no model). Roster
and card rows deliberately omit the model: it would crowd out the task, which is what tells two runs
apart.

*Superseded (2026-12, user-settled):* the **Resources inspector**, a non-modal dialog over the transcript
with a roster and a detail column, which made the transcript `inert` and returned focus to the `⋯`
trigger — it hid the chat it described and duplicated what resource tabs show; a tool beside the chat
plus preview tabs keeps both in view.

**MCP servers.** When the snapshot carries `mcpServers` (a host at `MCP_PROTOCOL_VERSION`) with at least
one server, the roster pins a compact **MCP bar** under its listbox (user-settled 2026-12, `resources-redesign`
mockup P10); `null` (an older host) or no servers shows no bar. A server is not work: it never counts toward
the work bubbles or the sections, and `↑`/`↓` never reach it. Line 1 is the bar's popover trigger — plug ·
**MCP** · `N connected` (connected or starting) `· M used in this chat` (servers this chat called, from the
parent's `McpUsage`; omitted at zero) — and a ghost Settings icon button (Settings › MCP servers). While a
server needs attention (`mcpNeedsAction`: sign-in, failed, pending approval, invalid config) the used count
gives way to an attention phrase in the warning colour: the state when they share one (`1 needs sign-in`,
`2 failed`), else `N need attention`. Line 2 — chips — shows only while a server needs attention or an MCP
resource tab of this chat is selected (`selectedId`, the roster's "selected row stays visible" rule), in
order: attention servers, servers this chat called (dot · name · `N calls`), then the selected one; the rest
fold into **+N unused**, which opens the popover. A chip opens the server's resource tab like a row (click →
preview, a repeated click's second press ignored, double-click → kept tab; the hover preview; `data-selected`
for the open tab). An attention chip is split: its name opens the tab and its other half runs the state's
one action — Sign in / Review / Edit open Settings › MCP servers, Reconnect is `mcp.reconnect`. Every chip
control is its own tab stop (no roving focus); the chips are a focus list whose fallback is the trigger.
The **popover** (owned `Popover`, opening up from the bar) lists every server of the chat attention-first:
the MCP state icon · name (a button: opens the tab as a preview and closes the popover) · the state word, or
for a connected server `N tools · K calls` · the state's one action (as on the chip) · a **Use in this
chat** `Switch` (Disable / Enable in this chat, applied at the chat's next idle reload — the footer says so
with `disableHint`), shown only where `mcpRowActions` offers enable/disable, so never for a `registered`
server, which the host refuses to disable per chat. Its header reads `MCP servers · this chat` with a
Settings button. One request per server is in flight (the `mcp:<name>` action keys), its error stays in its
row, and every action and switch is disabled without authority. The **MCP state icon** of list rows and
chips is a warning glyph for an attention state (the state word turns warning), a neutral dot while
connected or starting, and a grey ⊖ otherwise; the detail header keeps the plug glyph with a
state-coloured dot.
*Superseded (2026-12, user-settled):* MCP servers as the roster's third listbox section — options after the
work rows, open only while a server needed attention, a Settings button in its header — connections took
list room equal to running work; the bar stays one quiet line while every server is fine.
The detail header (`McpDetailHeader`) heads a server's resource tab: it repeats name and state and adds the
transport (stdio "runs on host"), "Added by an extension" for a `registered` server, and the pending-reload
note, with the same per-state actions as buttons — **Disable in this chat** / **Enable in this chat** (a
helper line says the idle reload restarts the chat's other servers), **Reconnect** for failed or
disconnected, and Sign in / Review / Edit, which open Settings (`resource-mcp-settings`). There is no PID and no immediate stop:
pi offers neither. Controls are disabled without authority, one request per server is in flight, and
errors stay in the header. The body under it — this chat's call history with the server, its summary and
Show in chat — is the parent's `McpServerDetail` ([[submodule-web-chat]] *MCP server detail*), not this
module's.

**Receipts.** The transcript's turn divider may carry a "N still running" chip supplied by the parent;
it opens the card on the kind that has live work and is the only chat-body roster hint — there is no inline list.

**Result row.** `ResultRow` renders one historical completion notice (the details of a
`background-command-completion` or `subagent-completion` message, or of a finished result the agent
pulled) for the transcript: chevron · kind glyph with status dot · an optional `receipt` lead ("Agent
received" / "Agent replies after your next message") · `Background` / `Subagent` · name · state · run time (the same coarse
`formatElapsed` a finished roster row shows) · exit badge (commands) · optional parent-supplied `metaLead`
node (the subagent's model label) and `meta` text ·
a one-line teaser · optional parent `actions` (a user run's Hand to chat) · an optional open action ("Open
log" / "Transcript", an `InlineButton`). The command teaser is the
excerpt's last non-empty line with ANSI CSI sequences removed; a subagent teaser comes from the parent,
which owns the report text. The teaser hides while expanded, gives way first at narrow widths, and keeps
the code face for command output. The row is **controlled**: `expanded`, `onToggle` and `toggleRef` come
from the parent's transcript fold state, and without `onToggle` there is nothing to expand; the toggle
carries `data-chat-item-toggle`, the marker the transcript's keyboard model clicks to expand a row. It never
claims current authority — whether the open action exists is the parent's call from its own snapshot.
Its status-dot ring is drawn against the transcript canvas, not the elevated card surface.

**Run line.** `SubagentRunLine` is the result row's head for a run still in the transcript: the kind glyph
with its status dot, the state in glyph + colour + word and the elapsed time (live: since creation; settled:
`durationMs`), from a `SubagentResourceSummary` or, before the snapshot holds the run, Queued. The parent's
user-run card ([[submodule-web-chat]] `userAgentRun`) draws it on the user bubble.

**Isolated runs** (step 8, v158). A subagent whose summary carries `isolated` (it works in its own git
worktree) adds, after its activity in the card and the roster, a subtle mark (`isolated.tsx`'s
`IsolatedRowBadge`): the worktree glyph, the change's size (`+120 −30 · 5 files`, once the run recorded one)
and its state — *Preparing its worktree*, *Working in its worktree* (any live run), *Ready to apply*, *No
changes*, *Conflicts in N files* (the one warning colour), *Applied* / *Applied by agent*, *Interrupted ·
changes kept*, *Worktree lost* — also in the row's accessible name (`…, own worktree, +120 −30 · 5 files,
Ready to apply`). List-row grey, like the other marks; no green or red. `ResourceDetailHeader` closes with the
parent's `renderSubagentIsolated(summary)` slot, and the parent fills it (and the Agent card's footer) with
`IsolatedChanges` — a props-driven block: the label, a `DiffStatBadge`, the state, then **Review changes**,
**Apply** (ready or interrupted with changes), **Resolve…** (conflict), **Undo** (applied) and **Discard**
(any settled, unapplied state; confirmed by a dialog naming the file count), a "no dependencies installed"
line and the parent's error. An Apply that answers `conflict` opens the **conflict dialog**: the files, then
**Apply with conflict markers**, **Discard changes** or **Decide later**. Files the summary lists as
`unmarkable` carry *no markers* and a line on how to settle them, and markers are not offered while any
remain (the host would write nothing). A pending action disables the rest;
nothing is offered while the run is live. *Decided here:* the dialog opens only from the user's own Apply or
Resolve…, never on a push, so an agent's conflicting apply never pops a dialog.

**By you.** A subagent the user started (`startedBy: "user"`, v152) shows a subtle `by you` chip after its
activity, in the card and the roster, and its accessible name reads `<role> (started by you)`.

Command output is plain monospaced text, not an interactive terminal or interpreted markup; the one
exception is a local URL (`http(s)://` `localhost` · `127.0.0.1` · `0.0.0.0` · `[::]` · `[::1]` with a
port), which becomes a link to the system browser, a wildcard bind opened through `localhost` — the
host's address scanner's rule, restated because web may not import that package. Show when
only a bounded tail remains, and distinguish empty output, loading, transient read failure and
permanently unavailable output — and why it is unavailable: an interrupted command whose host died before
it could keep the log says so; from a host that keeps logs (`retained`) anything else is simply missing;
from an older host it was evicted with the host's runtime history.

Successful Stop means cancellation was requested, not that a terminal state may be fabricated. While a
control request is pending, avoid duplicate submission; subsequent state comes from the host. A
finished resource racing a click is harmless. A stale/disconnected view cannot offer active controls
until it has current authority, and an old-host connection hides the Resources row and bubbles, and the
tool says it needs a newer host, rather than displaying an empty list as proof nothing is running.

Closing the Resources tool, a card, a resource tab or the chat placement never stops work. A
supported-to-known-unsupported welcome retires the roster and the Stop-all confirmation. A transient
reconnect with unknown protocol support keeps the roster as stale instead of misclassifying the host.
Use token-only styling; a status icon without visible text (list rows) carries its word in the accessible name.

The subagent list includes every foreground and background subagent of this chat's delegation tree, with
the commands its subagents started under them. From v150 a nested subagent's summary carries `spawnedBy`
and `depth` and a subagent's command `ownerSessionId` ([[module-contracts]] Chat Resources), which the
*Delegation tree* nests; Stop, output and the transcript work on any row. A summary says `detached` for a
background run (the child's `info`, never guessed from queued/running). This version has no
workspace/global scope, restart/steer actions,
artifacts, or arbitrary shell-process discovery. Ordinary
workspace terminal tabs do not appear.

## Verification obligations

Cover empty/active/finished/stale/unavailable states, exact live counts, the card's columns (only those with live work or MCP attention, none at all when quiet),
its live-only one-line rows (no +N done) and the MCP attention-only filter with +N unused, row click → preview / double-click → keep, the Pin / × / Open all callbacks, the neutral highlighted
column and the docked card's missing ×, its stale words and disabled Stop; list rows on one shared grid,
their state icon per state with no visible state word (it stays in the accessible name) and no
success/error colour, exit only when nonzero, kind icons in the group headers and the MCP attention
warning; the hover preview's content per kind (command output tail / loading / unavailable, subagent Now +
Last message, MCP calls / attention text / none) with no success/error colour; the
roster's grouping by kind (subagents first), its collapsible sections (default open with live work,
a manual choice retired on the first default change, a collapsed section keeping its selected
row, a quiet section opening straight into its history), its fold under live rows (only the selected and
just-left rows above it, one effective tally, expanded order, paging with what is left, older-host absence),
focus landing on a section's own controls when rows or its fold disappear, one-line items with their accessible names,
click → preview / double-click → keep / `Enter` → preview and `↑`/`↓` moving only the selection over work
rows, the
Interrupted state and its log message, the Resources row's breathing-only-while-working and unknown-count marks, the
MCP bar (no bar without servers or for older hosts, its summary per state mix, its chips — attention, called,
selected, +N unused — and the split chip's routing), its popover rows (state, the one action, the switch
absent for `registered` and pending-approval servers, everything disabled without authority) and the detail
header's per-state actions, absence for older hosts, safe plain-text logs with only local URLs linked
(a wildcard bind through `localhost`), the port chip (a link only while answering, dimmed otherwise,
`+N` with every address in its name, outside the item, in its own column with Stop still on elapsed,
absent from the card, settled rows and subagents, rows without ports unchanged), the preview's
addresses and the header's Open link per answering port,
row-specific stop failures and stop-all confirmation, the subagent
detail's model item (absent without a model), and the result row's state mapping, teaser derivation, controlled expansion and optional open action;
the delegation tree — nesting, orphans at level 1, sibling order, tree/group/treeitem roles with levels and
sets, the twisty column only while nested, the chevron toggling without selecting, `→`/`←`/`Home`/`End`, a
node choice pruned on its default's change, the `+N` pill and its worst hidden descendant (needs you >
failed > live > interrupted > stopped), the needs-you row (warning question glyph, live order, the question
as activity, "Asking parent" for a parent's question), pinned rows
under a collapsed ancestor, the subtree Stop label, child commands only under their owner, folds holding
whole runs, Show older, the card's level-1 rows with their pill and all-node count, and the breadcrumb; the
isolated mark and `IsolatedChanges` (each state's words and actions, Apply / Review / Undo reaching the
parent, a pending action disabling the rest, the row's accessible name; `chat/IsolatedChanges.test.tsx`); the Peers section (rows with role, title, state and last report's first line, Stop only
while not idle, no Stop all, absent without peers).
Browser coverage must prove current-chat isolation, reload/reconnect rehydration, late completion while
the tool is closed, the tool's rows opening preview and kept tabs with the open tab's row highlighted,
the card's rows opening preview and kept tabs, ✓N revealing the tool, an MCP popover row opening its
server's tab with that server's chip selected, the popover reflecting a per-chat disable, an attention
server's chip and phrase in the bar, the delegation tree rendered from a nested snapshot (levels, keys,
rollup, a subtree Stop's request, Stop all's copy, bubble and card counts) and a grandchild's tab with its
breadcrumb, opened from the roster and from the card in its parent's transcript, the hover preview opening on hover
and keyboard focus (without moving focus) and closing on leave, no cancellation from view closure, and —
provider-backed, since only an agent starts a command — a served port's chip opening its page and dimming
once the socket closes while the command runs.
