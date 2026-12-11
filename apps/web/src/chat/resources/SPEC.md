---
id: submodule-web-chat-resources
type: submodule-design
status: active
title: Chat Resources — bubble cards and the Resources roster for command and subagent work and MCP servers
parent: submodule-web-chat
depends-on: [module-contracts]
tags: [chat, resources, public-surface-checked]
---

## Responsibility

The current chat's **Resources** surfaces: the **card** a message-box bubble opens and the **roster** the
parent's Resources workbench tool shows. Their entry points — the bubbles, the Resources and MCP-attention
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
  a slot the parent fills. The bubbles that open a card, their counts and placement, and the pane that
  mounts the roster are the parent chat's (`IslandBubbles`, `ResourcesRailPane`, [[submodule-web-chat]]).
  A row asks to open with a `ResourceOpenTarget` (`command` | `subagent` | `mcp`, the id and name the
  parent's resource tab needs) and a `ResourceOpenIntent` (`preview` | `keep`); `newestResource` names the
  newest finish across kinds as such a target. `mcpResourceId` names an MCP server's roster id
  (`mcp:<name>`), so the parent can match its open resource tab to a row.
- **Public surface:** `ResourcesCard`, `ResourcesCardKind`, `ResourcesRoster`,
  `ResourceDetailHeader`, `ResourceDetailSubject`,
  `CommandLogView`, `ResultRow`, `ResultReceipt`, `ResultSource`, `ResourceTarget`,
  `ResourceOpenTarget`, `ResourceOpenIntent`, `newestResource`, `mcpResourceId`.
- **Allowed external deps:** contracts, React, Remix icons, shared UI primitives and theme utilities,
  `@thinkrail/locales` (UI strings), and `lib` (the shared MCP state vocabulary). Time arrives as a `now` prop so formatting stays pure.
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

State is always glyph + colour + word; colour and motion are never the only signal. Elapsed time is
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

**Card.** `ResourcesCard` is the live roster a message-box bubble opens above the island (user-settled,
2026-12: the ambient dock band above the composer gave way to bubbles, see [[submodule-web-chat]]
*Idle island*). `kind` picks the rows: `command`, `subagent`, or `all` (the narrow-pane stack). It lists
only live rows — finished work lives in the roster — under a header with the kind, the live count
and, while not authoritative, the same reconnecting / out of date / updating words the roster uses; a
subagent card offers **Stop all subagents** (`onStopAll`, the parent's confirmation). A row has exactly
two controls: its name and activity together are one Inspect control that asks the parent to open that
resource (`onInspect(target)`; the parent opens its preview tab), and Stop requests cancellation. The
footer **Open Resources** asks the parent to reveal the Resources tool. *Post-mortem (2026-11):* the
dock's fold toggle once existed only past four rows; the card has no fold — it scrolls inside its
popover instead.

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
non-authoritative snapshot disables controls and says why, in the summary chip and the card header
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
(`resources-mcp-settings`, `Button soft-primary s`). Servers are never in a card or bubble — a server is not work —
but each is a listbox option like a work row (`mcp:<name>`, after the work rows in `↑`/`↓` order), opening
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
header. The footer says the calls come from this chat's transcript.

**Receipts.** The transcript's turn divider may carry a "N still running" chip supplied by the parent;
it reveals the Resources tool and is the only chat-body roster hint — there is no inline list.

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

Cover empty/active/finished/stale/unavailable states, exact live counts, the card's live-only rows per
kind, its stale header words, its Inspect target, Stop all and Open Resources, the
roster's grouping by kind, its fold (newest five, pinned selected row, hidden tally, expanded
order, paging with what is left, older-host absence), one-line options with their accessible names,
click → preview / double-click → keep / `Enter` → preview and `↑`/`↓` moving only the selection, the
Interrupted state and its log message, the Resources row's breathing-only-while-working and unknown-count marks, MCP
options and their detail header's per-state actions, absence for older hosts, safe plain-text logs,
row-specific stop failures and stop-all confirmation, the subagent
detail's model item (absent without a model), and the result row's state mapping, teaser derivation, controlled expansion and optional open action.
Browser coverage must prove current-chat isolation, reload/reconnect rehydration, late completion while
the tool is closed, the tool's rows opening preview and kept tabs with the open tab's row highlighted,
and no cancellation from view closure.
