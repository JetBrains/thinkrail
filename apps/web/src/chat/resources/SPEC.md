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
MCP servers, each inspectable for its state and per-chat actions.

Both render one host-reported snapshot through one row grammar. A resource's detail is a workbench
**resource tab**, which the parent chat composes from this module's `ResourceDetailHeader` and its own
bodies (*Resource tabs* in [[submodule-web-chat]]); this module places nothing in the workbench itself.
The same grammar also owns the transcript's **result row** (below), so a finished command or background
subagent reads the same in the chat as in Finished.

## Boundary

- **Owns:** props-driven `ResourcesCard`, `ResourcesRoster`, `ResourceDetailHeader`,
  `CommandLogView` and `ResultRow`, exported through `index.ts`, plus the private row/state vocabulary
  they share and the private MCP rows and detail header (`mcpRow.tsx`). The result row's expanded body is
  a slot the parent fills. The bubbles that open the card, its open/highlight/pin state, where it floats
  or docks, the per-server call tallies (`McpUsage`) and the pane that mounts the roster are the parent
  chat's (`IslandBubbles`, `ChatResourcesCard`, `ResourcesRailPane`, [[submodule-web-chat]]).
  A row asks to open with a `ResourceOpenTarget` (`command` | `subagent` | `mcp`, the id and name the
  parent's resource tab needs) and a `ResourceOpenIntent` (`preview` | `keep`); `newestResource` names the
  newest finish across kinds as such a target. `mcpResourceId` names an MCP server's roster id
  (`mcp:<name>`), so the parent can match its open resource tab to a row.
- **Public surface:** `ResourcesCard`, `ResourcesCardProps`, `ResourcesCardColumn`,
  `ResourcesCardPlacement`, `McpUsage`, `ResourcesRoster`,
  `ResourceDetailHeader`, `ResourceDetailSubject`,
  `CommandLogView`, `ResultRow`, `ResultReceipt`, `ResultSource`, `ResourceTarget`,
  `ResourceOpenTarget`, `ResourceOpenIntent`, `newestResource`, `mcpResourceId`.
- **Allowed external deps:** contracts, React, Remix icons, shared UI primitives and theme utilities,
  `@thinkrail/locales` (UI strings), and `lib` (the shared MCP state vocabulary, relative time). Time
  arrives as a `now` prop so formatting stays pure.
- **Forbidden:** store/transport, server/portable extension packages, Pi value imports, process
  execution, log persistence, subagent transcript fetching, and workbench placement. Parent-chat
  integration (what a resource tab shows, where the surfaces mount) and sibling dependency edges
  belong to [[submodule-web-chat]].

## Row grammar

Every surface renders a resource as one line: kind glyph with a status dot · name (command display
name or subagent role) · activity (the command text or the task, truncated and muted) · state · elapsed,
with Stop appearing on hover and focus in place of a live row's state text so rows never change height (a
settled row has no Stop and keeps its state). A row's visual
state collapses the wire statuses into one in-flight presentation and four settled ones:

- *running* commands and *running* subagents → **Working** (primary, breathing dot); *queued* →
  **Queued**; *stopping* → **Stopping…** — all live, all sorted before settled rows, **oldest start
  first regardless of live state**, so a row never jumps when it starts or begins stopping;
- *completed* with exit 0 / *completed* subagents → **Done** (success); nonzero exit, *error* → **Failed**
  (error, auto-visible); *stopped* / *aborted* → **Stopped** (neutral: a user stop is not a failure);
  any run flagged `interrupted` → **Interrupted** (neutral, power glyph), whatever status it carries — the
  host or the chat's teardown cut it off, which is neither the user's stop nor the work's failure.

State is always glyph + colour + word; colour and motion are never the only signal (the card's working
rows let the breathing dot and primary elapsed time stand in for the word, which stays in the row's
accessible name). Elapsed time is
coarse (minutes) because the shared clock ticks every 30 s; it is a live row's duration, or a settled
row's run time — a command's finish minus start, a subagent's host-reported `durationMs` (absent from
an older host, so that row shows no duration rather than a guess). Exit codes render as a monospaced
badge.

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
`resources-composer-card` mockup): three columns — **Commands · Subagents · MCP** — and **no header**.
Each column heads itself in one 20px caption row (title · count · a link-like toggle); **Open all ·
Pin · ×** sit at the right end of that row, over the top-right column, with an invisible copy of the
tools reserving their width in whichever header they cover. Rows are the one-line row grammar at 20px
(below). Columns split by a hairline; under a container width of 200px per column the grid stacks into
one column (container query, CSS only) and the headers become section headers. The card has no frame of
its own: the parent's popover or docked slot draws it.
- **Columns.** Commands and Subagents list their live rows, the count is the live count, and **+N done**
  (N from the parent's `history` tallies, like the roster's Finished) shows that kind's newest five
  finished rows below them (`doneShown` / `onToggleDone`; the rest live in the Resources tool). MCP lists
  only servers this chat **called** (the parent's `mcpUsage`) or that **need attention** (sign-in,
  failed, pending approval): glyph with state dot · name · `N calls · M failed` or the state word · the
  last call's relative time; its count is the servers shown and **+N unused** (servers never called)
  opens Settings › MCP servers. Without `mcpServers` (a host without MCP) the card has two columns. An
  empty column says so in one line rather than collapsing.
- **Rows.** The whole row is one control (`resource-inspect`, accessible name `name: activity, state`):
  a click asks for a **preview** tab, a double-click for a **kept** tab (`onOpen(target, intent)`; a
  repeated click's second press is ignored so a double-click never asks twice). A working row shows its
  elapsed time in the primary colour — the breathing dot is its state — every other row its state word
  (+ run time when settled); Stop replaces that on hover/focus for live rows, and a failed control
  request replaces the activity in the error colour, so a row never changes height.
- **Tools.** Open all asks the parent to reveal the Resources tool; Pin (`aria-pressed`, Line at rest,
  a primary Fill glyph while pinned) toggles the parent's pin; × closes, and is absent while docked.
  While not authoritative a staleness word (reconnecting / out of date / updating) leads the tools and
  every Stop is disabled. `highlight` marks the column its opener stands for (a primary top edge on a
  subtle tint, `data-highlighted`). `placement` (`floating` | `docked`) and `pinned` only shape the
  tools and the test hooks; where the card sits is the parent's.
- **No Stop all in the card** (decision with this design): the per-row Stop covers a glance, and
  Stop all keeps its confirmation in the Resources tool, one Open all away.

*Superseded (2026-12, user-settled):* the per-kind live-only card (`kind: command | subagent | all`)
with a header, a footer **Open Resources** and **Stop all subagents** — one card per bubble split one
picture into three and hid finished work and MCP servers that the chat had used.

**Roster.** `ResourcesRoster` is the body of the parent's Resources workbench tool: the active chat's
whole roster, with no detail column — a resource's detail is its resource tab. A header line carries the
parent's `scope` (`· <chat title>`), the summary chip (live count, idle, or why it is not authoritative)
and **Stop all subagents**. The roster groups work by kind — **Commands**, then **Subagents**, each headed
with its live and finished counts and omitted while it has neither; one empty line stands in when the
chat never ran any — then MCP servers.
Inside a kind come its live rows, then **Finished · N** (N is the chat's whole history from the parent's
`history` tallies, not just the rows it holds). The newest five finished rows sit above one **fold row**,
`› K more finished` with the hidden part's outcome tally (✓ done · ✕ failed · ◦ stopped or interrupted, in
its accessible name too). Collapsed, the fold also keeps the selected row above it, so the row of an open
resource tab is in view. Expanding reveals the rest below the fold row in
history order and keeps only the newest five above it, so moving through the list never reorders it; the
expanded tail ends with **Show 20 more · L left** while the host holds more than the parent does
(`remaining`, `onLoadMore`; absent for an older host) and **Collapse**. Expansion is the parent's per-kind
state (`expanded` / `onExpandedChange`); a page load's pending and error state arrive as the
`history:<kind>` action. Rows past the fold that are not shown are not options, so `↑`/`↓` walk only what is
visible. The footer says where history lives: kept until the workspace is archived (`retained`) or, from
an older host, only for this host session.

The roster is a listbox of one-line options. **A click or `Enter` opens the row's resource tab as a
preview, a double-click as a kept tab** (`onOpen(target, intent)`, VS Code's explorer semantics, user-settled
2026-12); `↑`/`↓` only move the selection (`onSelect`), starting from the focused option. Selection is the
parent's (`selectedId`): the roster never selects a row on its own. Each option keeps its activity in its
accessible name (`name: activity, state`), so two same-role subagents stay distinguishable; the option
contains no control — its Stop is a sibling inside a presentational row wrapper, which carries the row's
test ids and `data-selected`. **Stop all subagents** is guarded by the parent's confirmation that names
the current active count; it never stops the main chat or disables future delegation. A
non-authoritative snapshot disables controls and says why, in the summary chip and the card's tools
alike: `disconnected` → "reconnecting" plus the stale banner; `refreshFailed` → "out of date" with
"Couldn't refresh resources — retrying." above the error and Retry; `unavailable` (a permanent failure
the sync will not retry) → "out of date" with "Couldn't refresh resources." and Retry, never promising a
retry that will not come; a brief in-flight `refreshing` → "updating" with no banner, so a push no longer
flashes the stale banner. "Reconnecting" is reserved for a socket that is actually down.

`ResourceDetailHeader` heads a resource tab: it repeats the row's name and state and offers Stop for live
rows, a reason line for an interrupted run, plus — for a subagent whose snapshot carries `model` — a
**Model** item rendered by the parent's `renderSubagentModel(summary)` (nothing when the host sent no
model). Roster and card rows deliberately omit the model: it would crowd out the task, which is what
tells two runs apart.

*Superseded (2026-12, user-settled):* the **Resources inspector**, a non-modal dialog over the transcript
with a roster and a detail column, which made the transcript `inert` and returned focus to the `⋯`
trigger — it hid the chat it described and duplicated what resource tabs show; a tool beside the chat
plus preview tabs keeps both in view.

**MCP servers.** When the snapshot carries `mcpServers` (a host at `MCP_PROTOCOL_VERSION`; `null` hides
the list) the roster adds a third section after Finished, headed by a **Settings** button
(`resources-mcp-settings`, `Button soft-primary s`). A server is not work: the card shows only those this
chat used or that need attention (above), and no server counts toward the work bubbles. Each is a listbox option like a work row (`mcp:<name>`, after the work rows in `↑`/`↓` order), opening
the server's resource tab the same way: plug glyph with a state dot · name · the shared state label (with
the tool count when connected), attention rows first. The option holds no control; its actions sit in the
detail header (user-settled, 2026-11: buttons in the narrow roster made rows uneven), which repeats name
and state and adds the transport (stdio "runs on host"), "Added by an extension" for a `registered`
server, and the pending-reload note. Actions follow the state: **Disable in this chat** / **Enable in this
chat** (applied at the chat's next idle reload, which restarts its other servers — a helper line says so;
never offered for a `registered` server, which the host refuses to disable per chat), **Reconnect** for
failed or disconnected, and Sign in / Review / Edit for needs-sign-in, pending approval or invalid config,
which open Settings (`resource-mcp-settings`). There is no PID and no immediate stop: pi offers neither.
Controls are disabled without authority, one request per server is in flight, and errors stay in the
header. The body under it — this chat's call history with the server, its summary and Show in chat — is
the parent's `McpServerDetail` ([[submodule-web-chat]] *MCP server detail*), not this module's.

**Receipts.** The transcript's turn divider may carry a "N still running" chip supplied by the parent;
it opens the card on the kind that has live work and is the only chat-body roster hint — there is no inline list.

**Result row.** `ResultRow` renders one historical completion notice (the details of a
`background-command-completion` or `subagent-completion` message, or of a finished result the agent
pulled) for the transcript: chevron · kind glyph with status dot · an optional `receipt` lead ("Agent
received" / "Agent replies after your next message") · `Background` / `Subagent` · name · state · run time (the same coarse
`formatElapsed` the Finished row shows) · exit badge (commands) · optional parent-supplied `metaLead`
node (the subagent's model label) and `meta` text ·
a one-line teaser · an optional open action ("Open log" / "Transcript"). The command teaser is the
excerpt's last non-empty line with ANSI CSI sequences removed; a subagent teaser comes from the parent,
which owns the report text. The teaser hides while expanded, gives way first at narrow widths, and keeps
the code face for command output. The row is **controlled**: `expanded`, `onToggle` and `toggleRef` come
from the parent's transcript fold state, and without `onToggle` there is nothing to expand; the toggle
carries `data-chat-item-toggle`, the marker the transcript's keyboard model clicks to expand a row. It never
claims current authority — whether the open action exists is the parent's call from its own snapshot.
Its status-dot ring is drawn against the transcript canvas, not the elevated card surface.

Command output is plain monospaced text, not an interactive terminal or interpreted markup. Show when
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
Use token-only styling and visible text alongside status icons.

The subagent list includes this chat's direct foreground and background children. A summary says
`detached` for a background run (the child's `info`, never guessed from queued/running). This version has no
recursive tree, workspace/global scope, restart/steer actions, artifacts, needs-you state (children run
headless), or arbitrary shell-process discovery. Ordinary workspace terminal tabs do not appear.

## Verification obligations

Cover empty/active/finished/stale/unavailable states, exact live counts, the card's three columns (two
without MCP), its one-line rows, +N done (newest five) and the MCP called-or-attention filter with +N
unused, row click → preview / double-click → keep, the Pin / × / Open all callbacks, the highlighted
column and the docked card's missing ×, its stale words and disabled Stop, the
roster's grouping by kind, its fold (newest five, pinned selected row, hidden tally, expanded
order, paging with what is left, older-host absence), one-line options with their accessible names,
click → preview / double-click → keep / `Enter` → preview and `↑`/`↓` moving only the selection, the
Interrupted state and its log message, the Resources row's breathing-only-while-working and unknown-count marks, MCP
options and their detail header's per-state actions, absence for older hosts, safe plain-text logs,
row-specific stop failures and stop-all confirmation, the subagent
detail's model item (absent without a model), and the result row's state mapping, teaser derivation, controlled expansion and optional open action.
Browser coverage must prove current-chat isolation, reload/reconnect rehydration, late completion while
the tool is closed, the tool's rows opening preview and kept tabs with the open tab's row highlighted,
the card's rows opening preview and kept tabs, and no cancellation from view closure.
