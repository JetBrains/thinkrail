---
id: submodule-web-shell-layout
type: submodule-design
status: active
title: shell/layout — frontend-local workbench frame
parent: submodule-web-shell
depends-on: [module-contracts]
tags: [ui, layout, tabs, drag-and-drop]
---

## Responsibility

The shell-owned, headless workbench engine: the normalized frontend-local frame and per-workspace view grammar; legal atomic mutations and projection; recursive center plus left/right/bottom rendering; resize/alignment and drag geometry; keyboard arrangement commands; and focus recovery. It renders containers; feature views remain arrangement-agnostic.

## Boundary

- **Owns:** web-local `WorkbenchFrame`/`WorkspaceViewState` types; frame-plus-view projection; pure topology, placement, attention, and policy operations; semantic minimum and independent group-limit checks; one-result drag previews; center/side/bottom renderers; alignment-owned nested composition and side-width projection; tab-strip overflow; ARIA tab/separator behavior; and the terminal visibility gate.
- **Public surface (`index.ts`):** all current-layout types; workbench renderer/controller; the edge-chrome primitives (`AuxiliaryRail`, `AuxiliaryRailToolButton`, `AuxiliaryRailActionButton`, `AuxiliaryPaneHeader`, `AuxiliaryPaneHideButton`); pure mutations, projection, and validation helpers; the tab-action list (`tabActions`, `TabAction`), the injected chat actions' shape (`ChatTabAction`, `ChatTabActions`), the file reveal action's shape (`FileTabReveal`), and the `WorkbenchTabCommands` provider contract; built-in preset definitions plus instantiate/apply/capture operations and `frameMatchesPreset` (geometry equality ignoring generated ids, which Settings uses to mark the applied preset); attention fallback helpers; and unavailable-reason results. Callers inject resource renderers, the workspace worktree path for file-tab copy actions, the left rail's extra items (`leftRailItems`, `AuxiliaryRailItem`s, after the tools or in the footer), the chat tabs' extra actions (`chatActions`), the file and diff tabs' OS reveal (`fileReveal`) and the key caps of the chords that repeat a chrome control (`chromeShortcuts`), and commit complete pure results rather than splicing arrays.
- **External deps:** `@thinkrail/contracts` for the resource-free custom-preset DTO and git diff-scope type only; shell-neutral `lib` attention/id primitives plus `copyText` / `joinWorkspacePath` for file-tab copy actions; React; `@thinkrail/ui/*` (including `@thinkrail/ui/resizable`); `@dnd-kit/core`; the `keybindings` module's `LOCAL_KEY_DEFAULTS` for scopes `tabs` / `rails`, matched through `@thinkrail/ui/local-keys`' `useLocalKeys` (reading the shell-provided keymap context keeps the layout props-pure: never a chord's meaning, which the shell injects).
- **Forbidden:** server/shared/pi imports; domain-resource lifetime; browser persistence or WS calls; feature-panel internals; a mutable third-party docking model; inline component styles; or non-semantic colour values.

**A page without terminals.** A caller that omits `onNewTerminal` runs no terminals there: no rail lists a
terminal group or the bottom's Terminal entry (`projectAuxiliaryRail(…, offersTerminals)`), and no pane or
side menu offers New terminal; `withoutTerminals(document)` removes every terminal tab and the group it
leaves, and an empty bottom group (it offers only New terminal), for the caller to render.
`withoutTools(document, tools)` does the same for tools the page may not read, and names them in the
document's `hiddenTools`, so no rail, side menu or tab menu offers them back as closed ones. That field is of the
rendered document only: the frame is one for every workspace, so a commit first puts the hidden tools back where
the stored document holds them (`withStoredTools`), and a page that may read them keeps its panels. A region
the page did not change comes back as the stored object itself, so a stale commit still rebases over it. The
groups that left with the tools (`hiddenGroups`) count toward the limits; at the limit a panel opens in one of
them. The panel toggles decide from this document, not from the stored one.

## State contract

One `WorkbenchFrame` belongs to a frontend surface, not a workspace. It carries stable group/split ids, center topology, left/right/bottom groups and geometry, auxiliary visibility/folds, bottom alignment, singleton-tool placement/order, and restore targets. It carries no workspace resource identity, preview, selected tab, navigation clock, pointer draft, or viewport compression.

A `WorkspaceViewState` is keyed by workspace and references frame group ids. It carries
file/diff/changes/chat/document/terminal membership and order plus center preview identity (a `changes`
tab is the per-scope review surface defined in the store spec; its layout record is kind + id + name +
scope, nothing cached, and it is preview-eligible like file and diff tabs) and `extension` tabs. An
`extension` tab hosts an extension's panel ([[submodule-web-shell]] § Extension panels); its record is kind +
id + name + extension + panel + the panel's `titleKey` + flat string `params`, nothing cached. It lives
in the center only, is never preview-eligible, opens once per (extension, panel, params) per workspace,
and shows a generic tab icon — layout never reads the extension registry. A `resource` tab is one chat
resource's detail ([[submodule-web-chat]] *Resource tabs*); its record is kind + id + name + `sessionId` +
`resource` (`command` | `subagent` | `mcp`) + `resourceId`, nothing cached. Its `name` is display text
kept in memory only: `layoutState` persists it empty (an unnamed command's name is its command line, which
can carry a secret), and `resourceTabName` renders an empty one as the kind's localized fallback (Command,
Subagent) or the MCP server's name — never a baked translation (review finding, 2026-12). It lives in the center only,
is preview-eligible like file and diff tabs, opens once per (session, resource, id), and its icon follows the
resource kind. A kept resource tab **survives closing its chat tab** (it hydrates that chat's runtime alone,
[[submodule-web-chat]] *Resource tabs*) and is pruned with its session — when the chat is deleted or the host
catalog no longer lists it (`layoutTabSessionId`, which every session pruning path reads).
*Rejected:* hosting it as an `extension` tab, which can never be a preview. The separate
`LayoutAttention` overlay carries selection per group, last focus for center/each auxiliary region, and
per-group navigation clocks. Attention is keyed per workspace, but a selected singleton tool is shared
across the window's views (a resource selection is not); the pure adoption rule lives here and its
fan-out in `layoutState`. The mounted workbench document is a pure projection of the singular frame,
active workspace view, and its attention; it is never stored as another authority.

Pure operations return either one complete local-state result or an unavailable reason. A resource-only
command patches the active workspace view. A frame command returns the frame plus every required
retained-workspace remap; the store installs that result atomically through
[[submodule-web-shell-layout-state]]. Components never splice groups or tabs. Stable ids are placement keys;
a tab's `name` remains non-identity metadata. Singleton tool names resolve from the current web-owned catalog
at presentation time, so copy updates never rewrite local layout state. Unavailable reasons are localized copy
resolved when the operation runs, never persisted. Helpers evaluated during render (`layoutTabName`,
`describeLayoutGroup`, `removeLayoutGroup`, `separatePanesReason`, `layoutPresetName`) take the caller's
translator as their first argument, so a language change recomputes them. `layoutTabName` words every
default name at render from the tab's kind (tool, untitled chat, default terminal, Changes / diff scope,
plan document, extension panel by its persisted `titleKey` when it is a key of this build, else the panel
id) through `lib`'s default-name helpers, and shows a name set by the user or agent verbatim.
Its optional third argument, the Workbench's **`chatFirstPrompts`** prop (`ChatFirstPrompts`, first prompt by
session id, injected by the shell beside `onRenameChat`), labels an unnamed chat tab — and a plan
document whose stored chat name is empty, by `sourceId` — by the chat's first prompt through `lib`'s
`chatDisplayName` wherever the strip, its overflow search, the drag overlay and the move-target summaries
(`describeLayoutGroup`, `tabSearchKeywords`) show the name; the chat tab renders the same `chatLabel` for
`data-title-source` and the full-prompt tooltip, while the rename field still edits the real `name`. The label is presentation only: the document's `name` stays `""`, so every mutation the
Workbench commits from the document it was given leaves the chat unnamed.

A file, spec, or diff browse click opens its preview at once, with no settle wait. A double click then
promotes that same placement in place. A keep that arrives while the read is still in flight coalesces
into one final keep that carries the leading preview-slot claim. Only two open paths wait the shared
250 ms settle window: a single click (or keyboard activation) on the active preview tab, so a double click
is not read as two keeps, and the Changes review-tab preview, which waits even when code rather than a
click opens it. The tab click's settled keep commits without a focus request: the click already placed
focus, and within the window the reader may have moved it. A focus request there ran a frame later and
took focus back to the tab from wherever it had gone, even from `body` in the frame after a review
composer's save disabled its field and before focus recovery ran, so the composer no longer returned
focus to its block cursor. Outside the open paths, the legacy-selection Review reveal waits out what is left of a
browse row's window. `showingAuxiliaryKey` reads which auxiliary tools are selected in an expanded pane,
so the shell can tell whether the user changed tools since; whether one tool shows (Review for the shell) is the store's `selectLayoutToolShowing`, the same rule over the stored
document and attention.
Pointer/resize drafts and viewport compression remain runtime-only.

Frame groups may remain empty in any workspace. Closing a final resource therefore leaves topology untouched. Explicit remove/merge is the only way to delete a group, and its result rehomes every resource that references it across all locally retained workspace views. At least one center leaf always remains.

## Auxiliary presentation and recall

Edge entries are a derived projection of the current document and attention, never a second persisted
layout. **The rail mirrors the region's panes**: entries come in ordered clusters, one per group in
document order, separated by a hairline, so the rail answers "which icons share a pane" without a tab
strip — the group model stays the authority and merely becomes observable. A singleton entry sits in the
cluster of the group that holds it; each terminal-bearing group has one entry with its own named session
tabs; an empty group is a one-entry cluster. Tools placed nowhere (after *Remove tool from group*) form a
trailing, dimmed cluster behind a last separator; activating one restores it to its recorded target.
Exactly one entry per expanded pane is pressed and none in a folded or hidden one, so the pressed set
reads as "panes currently open". Clicking an unpressed entry selects it in *its* pane (revealing or
unfolding the pane); clicking the pressed one folds that pane. A tool entry shows the shell's
`renderTabAdornment` for its tool — the same adornment its pane-header tab shows (Review's draft count,
Artifacts' new-arrivals dot) — whether the tool is placed (a rail-mode `WorkbenchTab`) or parked in the
trailing unplaced cluster (`AuxiliaryRailButton`), so a badge never depends on where the tool sits. The
layout only draws what it is given; what an adornment means is the shell's business.

**Tools and terminals never share a pane.** A group holding tools is a tool pane; terminals live only in
tool-free groups (`canJoinAuxiliaryGroup`). Joining a tool into a pane that shows terminals, or a terminal
into a tool pane, is unavailable ("Tools and terminals use separate panes."); creating a new pane is
always fine, and removing a pane merges its tabs into the nearest sibling (previous, then next) that
can take them all, else it stays unavailable. Normalization applies the same rule to retained workspace views: a terminal whose group became
a tool pane rehomes to the same region's nearest tool-free pane, then a tool-free bottom pane, then center.
Passive terminal placement and preset remaps choose destinations with that predicate. The rule exists
because a mixed pane had no coherent rendering: a terminal-selected pane is a session tab strip in which
the sibling tools appear nowhere. With it, the former mixed-order anchors (`beforeToolByTabId`) and the
terminal strip's document-index plumbing are gone; a persisted view still carrying the field is accepted
and the field dropped.

A terminal entry restores the pane's selected session, else its first terminal; because a terminal pane
holds nothing but terminals, `selectedByGroup` is the whole recall and the former
`lastTerminalByGroup` field is gone (a saved copy is ignored). Resource selection never participates in
singleton-tool fan-out. Activating the already displayed entry folds only its group; restoring an entry
reveals/unfolds/selects in one transition. An empty bottom entry reveals a process-free creation surface, not a terminal reservation.

**Hiding every pane** (*Hide all panels*, [[submodule-web-shell]] *Global chords*). One visibility rule
serves the side and bottom toggles and this command: a region shows while it is visible and not every
group is folded (`isAuxiliaryRegionShown`, `shownAuxiliaryRegions`). `hideAuxiliaryPanels(document,
attention, remembered)` hides every shown region in one result with the center recovery focus a side hide
uses, and returns the restore memory `panelsToRestore` (what it hid plus what was remembered), or `null`
when nothing shows. `toggleAuxiliaryPanels` is that hide, else it shows the remembered regions — left and
right when none are — through `showSide` / `showBottom` in left, right, bottom order, with an empty memory
and, instead of a focus target, the tabs those shows would focus as `select` (attention only).
`keptPanelsToRestore(memory, frame)` is the clearing rule: a committed frame in which any region shows keeps
no memory, so every way of opening a pane clears it without knowing the command. The memory is not frame
state: it is runtime-only store state that `layoutState` installs with the frame
([[submodule-web-shell-layout-state]]).

`AuxiliaryRail` is a props-driven toolbar, owning only roving DOM focus. Optional `items` — keyed, each
an `AuxiliaryRailActionButton` with the rail-entry skin and an optional `badge` node the caller renders
(an extension's count footnote) pinned over the icon's top-right corner, pointer-transparent, without a backdrop — render after the entries: one with
`placement: "top"` right after the last tool, behind a separator (the left rail's extension icons,
[[submodule-web-shell]] § Extension panels), the rest pinned to the rail's far end (`rail-footer`: the
keyboard-shortcuts icon). They join the roving order in that order after the last entry: arrows, Home and
End reach each item (End the last), and an item is the tab stop only after it was focused last; one that
leaves the rail hands the stop back to the entries. The workbench adapts
placed tools through the existing `WorkbenchTab` menu/drag controller; terminal-group entries navigate
rather than dragging or closing a representative session. The selected tool gets a plain pane header
whose title is a drag handle for that tool — the same drag data as its rail entry, so a user who looks at
the pane rather than the edge still finds something to grab; selected terminals retain named session
tabs. Project Home composes the header without drag data. The rail, its tool-entry geometry and selection classes,
the plain pane header, and its Hide control are the one owner of edge-chrome styling: `WorkbenchTab`
(rail mode) and the droppable `AuxiliaryRailButton` reuse the rail-entry frame/button class helpers,
`AuxiliaryGroupHeader` reuses the header component, and the shell's Project Home branch
([[submodule-web-shell]]) composes the exported `AuxiliaryRail` / `AuxiliaryRailToolButton` /
`AuxiliaryPaneHeader` around its own geometry so a tool looks identical with or without a frame. Every
rail entry is a `data-active` 32px frame (24px in the bottom rail) around a control that wears the shared
`ghost` M icon-button skin (`buttonVariants`, [[module-ui]] "Button system": 24px square, 16px icon,
shared hover — pressed looks the same — and the ghost icon-only focus ring drawn inside the square, so no
rail margin or strip edge clips it). Arrow/Home/End movement delegates to `@thinkrail/ui/toolbar`'s
`handleToolbarKeyDown` while the rail keeps its selected-entry (`activeKey`) Tab stop, `data-esc-ladder`
and its rebindable arrow twins (matched through `useLocalKeys` and passed in as the arrow they stand for);
it is never wrapped in `Toolbar`, whose DOM Tab-stop sync would fight `activeKey`. The control keeps its own element for the roving toolbar, drag and drop and
adornments; the open entry sets `data-selected` (the shared `control-bg-selected` fill), while drop cues sit on the
control — the passive drop hint adds an inset `primary-soft` ring, so it still shows on a selected entry whose
fill wins the background. Adornments (review badge, terminal ordinal) are offset to the 32px frame's
corners and the join droppable is the frame itself, so neither shrinks with the 24px control. Tab
and tool icons resolve in one place (`tabIcon`), Line at rest and Fill when active; rail tooltips open away
from their edge and append the injected chord caps for an entry the shell binds a chord to (Hide
buttons likewise; [[submodule-web-shell]], *Global chords*). Rail geometry is excluded from available pane space, but
saved dimensions remain workbench-wide ratios; viewport projection never rewrites them. Measurement
observers follow the actual DOM node through ref attachment/cleanup, including keyed panel-group
replacement; a mounted workbench does not imply its measured descendants survived. Rail selection is
the selected fill plus a Fill icon (and `aria-pressed`) — no accent edge: the rail is a column of icon
buttons, not a tab strip, so it carries no underline analogue. It is identical in every theme — a palette
decides how loud it reads, never a per-theme selector in the component.

## Layout grammar

- **Center:** a recursive horizontal/vertical binary tree, maximum four leaves. A split replaces one leaf with equal halves. User creation/resize requires each child to remain at least 320 px wide and 180 px high. Empty leaves are valid frame slots and render the shell-provided empty surface. Remove/Merge promotes a sibling and rehomes every affected workspace's tabs deterministically.
- **Auxiliary eligibility:** Projects, Specs, Files, and Review are singleton auxiliary-only tools owned by the frame; terminals are workspace resources and may occupy center or any auxiliary region. Hiding a singleton preserves its restore target. View/deep-link reveal restores or unfolds it in frame-local position and focuses the requested item in current workspace attention.
- **Left/right:** ordered vertical frame stacks beside persistent full-height tool rails. Dragging an outer separator through its minimum hides that side and retains the last expanded width. Broad upper/lower body targets create adjacent groups; the rail's cluster-boundary zones offer the same commands for folded or hidden panes. Expanded bodies have a 120 px normal minimum; folded groups occupy no interior body space and retain their expanded weights, with restoration on the edge rail. An empty frame group remains available across workspaces until explicit removal and renders a named
  Add/Reveal surface rather than disappearing; a region with groups may stay hidden.
- **Bottom:** ordered left-to-right frame groups resize on vertical separators. Folded groups retain only
  their edge-rail controls, not an interior vertical strip. A persistent bottom tool rail spans the column
  selected by bottom alignment, even when the body is hidden or there are no groups. A bottom-eligible drag
  exposes a broad Primary restore/drop target in unused rail space, leaving explicit group controls
  reachable; dropping reveals its destination. With no drag active, `Mod+Shift+J` and the rail provide
  the same restore path. Height starts at 30%, has a 120 px body minimum, and caps at 70%.
  Alignment is center, center+left, center+right, or full workbench. A side excluded from that span owns its
  lower corner and continues to the workbench bottom; an included side ends above it; the drag-time drop zone
  follows the same ownership. Alignment follows actual browser-local side projection during resize and narrow
  compression while persisted workbench-wide frame ratios remain the target and are converted through nested
  panel groups. A separator gesture commits only the ratio of the side that owns it; compression of an
  untouched neighbor remains runtime-local. Hidden sides contribute no phantom width. A visible empty bottom
  frame slot remains available across workspaces until explicit removal and renders terminal creation/reveal
  affordances.
- **Limits:** left/right share a local setting defaulting to six groups per side; bottom has an independent local setting defaulting to three. Both accept 1–32, with closed hard safety bounds enforced even for untrusted local state or shared presets. Existing overages survive; creation is unavailable until below the configured limit, while reorder/join/reducing moves remain legal. Stable-id uniqueness, one canonical resource placement per workspace view, normalized geometry, and the final-center-leaf invariant are enforced by every mutation.
- **Small viewports:** restoring onto less space may compress below operation minimums locally. Content scrolls/clips; bottom alignment projects from actual compressed side spans, while frame topology, alignment choice, and ratios are never rewritten merely because this viewport is narrow. On a touch screen the bottom region gives way until the center keeps `minCenterHeight`, down to its own header, so the line being typed stays visible above an on-screen keyboard. While the last text field focused is in the bottom region (a terminal), the bottom keeps `minBottomBodyHeight` instead and the center gives way. The stored height returns when the keyboard closes.

Ordinary opens target the active workspace's last-focused surviving center group. Reopening a canonical resource selects its existing local placement rather than duplicating it and refreshes non-identity metadata in place. Each center group has one workspace-local preview slot: preview replaces in place, keep promotes one-way, and navigation clocks are group-local. A passive restore may select its first result without incrementing the user-navigation clock. A user open advances its clock at request time and carries that stamp through acceptance rather than counting twice; reselecting the active center tab also advances once so it defeats older deferred work. Incidental DOM focus changes update last-focus routing but not navigation.

Async completion reroutes from a removed group to current last focus and advances the surviving destination once, unless newer local placement already contains the resource. File/chat/document closes update local attention immediately. Terminal close waits for host-domain acceptance, then removes that terminal from every local workspace view for the workspace; a rejection leaves placement and attention untouched. Any newer tab gesture or navigation suppresses delayed close-focus recovery.

## Shape changes without remounts

Every `ResizablePanelGroup` the engine renders (outer columns, aligned row, bottom column, side and
bottom stacks, center splits) has a structural key only; the projection epoch, side visibility, bottom
visibility, folds, and alignment never key a group. A region that appears or disappears adds or removes its
`ResizablePanel` in place with a stable `id` and `order`, and the bottom column is one always-mounted
vertical group whose bottom panel is conditional, so the top row never changes parent. Resource bodies,
tool panes, terminals, and the chat transcript therefore keep their DOM and component state while a
neighbouring pane folds, hides, or shows; the only remount is a side stack that moves between the outer
column and the aligned row because bottom alignment or corner ownership changed.

Sizes are not left to the library's redistribution. `defaultSize` props always carry the committed
projection for the current panel set, so a membership change recalculates onto the committed geometry,
and a layout effect per group re-applies the committed sizes with `setLayout` whenever they differ by
more than the tolerance and the group's panel count matches. Minimums that depend on the panel set
(`minSize` derived from how many groups or sides are present) are relaxed to `0` for the one commit in
which a group's membership changes and applied in the synchronous follow-up commit (`useTopologySettled`):
react-resizable-panels re-evaluates a panel's constraints in that panel's layout effect against the
group's not-yet-recalculated layout, and letting a constraint and a sibling panel change in the same
commit makes it index a stale layout and throw. The enforcement effect keys on that settled flag so the
committed sizes are re-applied once the real constraints are live. A gesture's rollback (`restore`)
likewise refuses to write a layout whose length no longer matches the group.

## Arrangement and accessibility

A tab drag paints exactly one result: strip insertion, whole-group join, legal center half-split, side
upper/lower boundary, or bottom left/right boundary. Expanded terminal strips remain join/reorder targets
while bodies create adjacent groups. On a rail, the two target kinds follow the cluster grammar: the
before/after halves of an entry insert into *that pane* (reorder, or join from anywhere), and every
cluster boundary — rail start, between clusters, rail end — carries one **New pane here** zone that
creates a group at that index, replacing the former compact folded/hidden-side creation slivers. Both
kinds are painted only when legal: a boundary zone needs room under the local limit and must not be an
exact-position no-op, and a join target obeys the tool/terminal pane rule. Hidden side rails keep a broad
unused-space creation target within local limits. When bottom is not rendered, its drag-time zone reuses the active workspace's last-focused surviving
bottom frame group, falls back to the trailing group, or creates one at the trailing boundary only when no
group exists and the local bottom limit permits; either drop reveals the region. Successful explicit auxiliary group/insertion drops also unfold their
destination in that same interactive mutation; generic placement and passive terminal reconciliation
retain their non-unfolding policy. Illegal domains, limits,
exact-position no-ops, and minimum violations paint no target and commit nothing. Escape, pointer
cancellation, outside drop, or a superseding local frame/view transition restores the source. A drag moves one
workspace resource or one frame-owned tool; it never copies or crosses workspaces.

Drop-target styling has no resting treatment. As soon as a movable tab is picked up, every currently valid
destination shows a subtle Primary hint, and the destination under the pointer strengthens. Both states derive
from the existing drag state and each site's already-computed validity—there is no second drag-state
machine—and use only semantic Primary roles, never `feedback-*`: `drop-hint` is a subtle Primary outline or
translucent surface and `drop-active` is stronger. Tab-header targets outline the whole group header;
individual before/after insertion markers remain the precise hover cue. Center-split targets show compact
directional edge hints at drag start and fill the true resulting half on hover. The bottom drag-time zone is
24 px high and takes collision priority within that band over overlapping lower-body targets. Active emphasis
clears on pointer leave; all hints clear on drop or cancel; decorative layers never alter hit-testing or the
committed result.

Creating or deleting a group is visibly a frame command and therefore affects every workspace in this window. Moving a resource among existing groups affects only its workspace view. Moving a singleton tool changes frame placement globally within this window. Uncommitted drag/resize drafts stay runtime-local and commit once on drop/pointer-up; no host revision can cancel them. A local projection epoch and required workspace identity fence gestures and delayed focus/preview-settle work without remounting the workbench. A workspace switch cancels an active gesture even when a singleton placement or deterministic terminal id also exists in the new view; stale focus requests are not replayed on return. A focus request marked `onlyIfFocusLost` runs only when DOM focus is absent, on `body`, disconnected, or no longer rendered; the check happens when the request executes, after the arrangement commits. A tab focus request also yields when DOM focus already rests inside the panel that its selected tab controls: the content claimed focus first (a palette pick's composer focus, a terminal restoring its own), and moving it to the tab button would undo that. A request marked `content` (a keyboard open, [[submodule-web-shell]]) focuses the panel's `[data-focus-default]` target instead (`defaultFocusTarget`, the regions' rule, [[module-ui]]), retrying each frame for a bounded budget while the view loads; it gives up once focus moves from where the request found it to anything but `<body>` (the reader went on), and falls back to the tab button when nothing renders in time; a newer request cancels the wait. `hideSide`/`hideBottom` mark their center focus target `focusOnlyIfLost`, and every path that applies them honors it: the global chords, header and menu hide, and collapsing a region by dragging its separator to zero. Tab removal also cancels its drag. Invalidating a resize restores the live panel group's committed
projection before paint and rejects the remainder of that gesture until release, not merely its pending
persistence. The same recovery applies to outer/aligned sides, bottom height, auxiliary stacks, and
recursive center splits without keying the workbench by workspace. The canceled-drag announcement is reserved for a pointer/keyboard gesture in progress when its base or workspace is replaced, or a tab drag whose tab left the document: `@thinkrail/ui/resizable` reports layout on every group mount and ordinary resize, so a group that merely lived through earlier local transitions announces nothing.

Pointer is never the sole arrangement path. Keyboard controls, shadcn menus (opened from the keyboard too) and the palette's active-tab commands cover group/tab focus, select/close/keep/reorder/move, directional center splits, absolute and adjacent auxiliary-group creation, explicit group remove/merge, fold/show/hide/tool restore, bottom alignment, and keyboard separator resize, always with an unavailable reason. A tab can reproduce every interior pointer placement through move plus New group. The optional chat-rename menu item replaces the tab label with an inline editor and commits through a shell-injected callback: layout identifies the chat tab and owns the transient edit interaction but never imports transport/store or performs the domain mutation. Resource strips implement WAI-ARIA tabs and visible roving focus. Rails are named toolbars of pressed buttons: arrows move focus, Enter/Space activates, and `aria-controls` links each existing group. The arrow twins (h/l by default) repeat ←/→ on a tab strip (wrap included) and on the bottom rail, and j/k repeat ↓/↑ on the side rails; they, a tab's `Delete` close and `Alt+Shift+←/→` move (`tabs.*`) and a rail entry's `Delete` remove and `Alt+Shift+arrow` moves (`rails.*`) are rebindable local keys matched by physical `code` through `useLocalKeys` (IME-safe), and every tab and rail entry's `aria-keyshortcuts` lists the locked keys plus that hook's `aria` for them, so a rebind is announced. Other letters are free there, unlike the sidebar trees, which take hjkl too, `S` for search and swallow the rest. Tool bodies are named regions and terminal bodies are tabpanels. A folded auxiliary group retains a linked native-hidden region while unmounting the body; its selected edge-rail control is the focus endpoint when no tab renders. A local fold moves focus to that control and expansion returns it to the selected tab. Separators expose orientation and current/min/max values. `Ctrl+F6` visits upper-row groups in visual order, then visible bottom groups left-to-right.

**Regions.** Every rendered group section is a keyboard region: it carries `data-region` (its group id)
and `data-region-kind` (`left` | `center` | `right` | `bottom`), beside the shell's top bar (`topbar`)
and Project Home projects pane (`home`). The shell's tracker marks the one holding focus
`data-region-active` (its accent line) and flashes a frame on a region a keyboard move enters
([[submodule-web-shell]], *Global chords*; [COLOR.md](../../styles/COLOR.md), *Active region*); a region
root is positioned and isolates its stacking, so both stay inside it, under portals and resize handles. Folded groups and hidden sides render no section and are no region. `F6` and the focus chords land in a
region by one rule: a focusable `[data-focus-claim]` first — a surface waiting on the user, today the
docked question's current option ([[module-ext-ask-user-question]]); else the element last focused inside
it, if still rendered and focusable there (the root
itself is never remembered, nor a treeitem or tab that has since stopped being its roving container's tab
stop, nor a chat transcript item that is no longer the cursor (`data-transcript-item` without
`data-transcript-current`) — a row selected while focus was elsewhere, another
selected tab, or the transcript's moved cursor takes the landing over); else a
`[data-focus-default]`, innermost markers first (a tool body may hold a more specific default, as Files
marks its tree or changes list below its mode toolbar, and Artifacts its list below its chat filter) — or,
when that
marker is not itself focusable, its first tabbable descendant; else the selected tab; else the root (sections are
`tabIndex=-1`, with no ring: a focused root shows only its accent line) or its first tabbable. The defaults
are the chat composer's textarea, a terminal's xterm
host (its helper textarea), the Monaco editor container (its input), the Project Home projects tree
and the body of a selected auxiliary
tool, which the panel section marks `data-focus-default` with `data-tool-body=<tool>` — so entering a tool
group lands in the tool rather than on its rail button. The same landing is the focus-recovery safety net
for a focused control that disappears with no better neighbour ([[submodule-web-shell]], *Focus recovery*).
A center group's body is its section's direct `role="tabpanel"` child, so the shell's Esc ladder can tell
the tab strip from the content and land inside the content ([[submodule-web-shell]], *Esc climbs to the
main area*).

Center resource strips and auxiliary terminal-session strips have bounded readable tab widths and no fixed previous/next controls: wheel, trackpad, touch,
roving-keyboard navigation, active reveal, and the searchable keyboard overflow list scroll the same list.
Native scrollbars stay hidden; pointer-transparent edge fades appear only where clipped and update without
changing the strip's height — `--panel-header-row-height`, 28 px at the default density, set per stop by the
user's Density ([[web-spacing]]). Strip actions are shared `IconButton ghost m` controls (24 px squares,
vertically centred in the strip) rather than full-height cells. A control renders only when it can
act: overflow search only while clipped; every expanded auxiliary pane has a Hide action because its rail
remains available for restoration. Singleton tool icons have no inline close glyph; explicit Remove tool
from group stays in their menu and on Delete, separate from pane visibility. Terminals and center
resources retain direct close controls.

External close requests are the `tab.close` tab action (*Tab actions* below). A focused edge-rail selector is navigation chrome, not an individual resource close target, and yields a no-op before fallback. A tool tab has no `tab.close` (its menu's *Remove tool from group* is menu-only), so a close request never removes a singleton. The workbench routes it through its normal close path.

Each auxiliary pane header or terminal-session strip trails an add-to-this-pane menu owned by the layout:
*New terminal* on a terminal or empty pane adds to that pane, while a tool pane offers *New terminal pane
below*, which creates a tool-free group directly after it and places the terminal there (`onNewTerminal`
with `newPaneBelow`; the shell no longer injects side-menu actions). The menu also lists unplaced tools
valid for that region; two rails never offer the same singleton. Center tab menus offer no singleton
tools. A terminal created from an auxiliary group lands in that workspace's matching group; a vanished
target reroutes through the current local focus rule. Menus name a pane by its contents — `Move to right
pane (Changes, Review)`, at most three names then `+N`, `(empty)` when it has none — never by an id, and
a tab's menu lists only commands that can ever apply to it: tools carry no center-only items (keep
preview, the four splits) and auxiliary terminals carry no splits. File and diff tabs add **Copy path**
and **Copy relative path** in a separate group; other kinds omit them. The same group offers the
shell-injected **Reveal in Finder / Show in Explorer / Reveal in file manager** action. It identifies
the clicked file or diff tab's current worktree path without selecting or keeping it. The menu stays
text-only. The shell injects its label, availability reason and path callback, and omits it for a host
that predates it; layout imports no store or transport. Copying
identifies the clicked tab and does not select or keep it. The shell injects the workspace worktree path so the layout can join
it with the tab's file path without importing store or transport. A chat tab adds, right after *Rename
chat*, each action the shell injects for its session (`chatActions`, by session id: a label, a bound
`run`, such as an extension's *Open in Insights* — plain, without a count); like rename, the layout never
learns what it opens.

## Tab actions

`tabActions.ts` is the one source of what can be done to a tab: given the tab, its location, the
document, the group limits and the group's measured split geometry, the pure `tabActions` returns every
command the tab's context menu shows — with its stable id, label, menu section, and an `unavailable`
label/reason where it applies but cannot run now — and its effect (a lazily computed `model.ts` result,
or a select / rename / focus-group / copy / hide / reveal / close request that `performTabAction` hands
to injected handlers, or an injected action's own `run`). The OS reveal uses that `run` effect and
appears in both the menu and the Active tab palette.
The context menu renders from it (sections become separators; computed only when
the menu opens); the shell's palette lists from it through the provider below. Neither keeps an inline
availability rule, so they cannot drift. Each action names its `surface`: *Focus tab*, the in-strip
reorders, *Show <tool>* and *Remove tool from group* are menu-only; *Move to previous / next group* is
palette- and chord-only (the menu already lists every pane by name). Rejected: new `LayoutIntent` kinds
for these — the operations are pure functions the mounted Workbench applies with its own `apply`, and
an intent would duplicate that path in the store.

**Move to previous / next group.** A center tab walks the center groups in visual order (the
`collectCenterGroups` depth-first order, children left→right / top→bottom — the `Ctrl+F6` and `Mod+1…9`
order); a side or bottom tab walks its own region's groups and skips panes it may not join
(`canJoinAuxiliaryGroup`). At the first / last group nothing happens — no group is created (unlike VS
Code). A folded destination unfolds, and focus follows the moved tab (the result's focus ids).

**The provider.** The mounted Workbench registers a `WorkbenchTabCommands` through the injected
`registerTabCommands` prop: `list(groupId)` resolves the target and returns its actions, measuring the
group's split geometry from the DOM at that moment; `run(groupId, id)` resolves again, runs the action
only if it is still listed and available, and otherwise does nothing. The target (`tabActionTarget`) is
the selected (else first) tab of the given group — the shell passes the region tracker's group — else of
the last-focused center group; a folded group, a hidden region or an unknown group yields none. A palette
*Rename chat* reaches the tab's inline editor through a per-tab registration (`registerChatRename`),
since the editor is the tab's own state.

**Keyboard-opened menus.** Every `WorkbenchTab` context-menu trigger — strip tabs and rail tool entries
alike — opens its menu on `Shift+F10` and the `ContextMenu` key (`openContextMenuFromKeyboard`; macOS
WebKit never synthesizes `contextmenu` from `Shift+F10`), anchored below the tab, and Escape returns
focus to the tab. The strip's and rail's roving handlers ignore both keys.

## Presets and local persistence

Balanced, Focus, and Review are web-owned resource-free frame definitions with a below-center bottom slot:
Balanced and Review show it; Focus hides it. Balanced and Focus start with one center group; Review provides
its deliberate vertical pair. Balanced's lower right group opens on the TODO List with Review beside it: on a
fresh workspace the plan is what there is to look at, while review comments only exist once there is a diff.
Artifacts sits with the reference tools — after Specs and Files in Balanced's upper right group and
Review's lower reference group, and last in Focus's one group; it is appended to `LAYOUT_TOOLS` so every existing tool keeps its default
restore index, and a saved frame from before it shows it as an unplaced entry until placed. Context (the active chat's live
context breakdown) sits beside the TODO List — between it and Review in Balanced's lower right group — and,
like the TODO List, is unplaced in Focus and Review; it too is appended last to `LAYOUT_TOOLS`. Resources
(the active chat's background work and MCP servers, replacing the 2026-12 inspector over the transcript;
its body is `chat`'s `ResourcesRailPane`, [[submodule-web-chat]] *Chat Resources*) sits right after Context
in Balanced's lower right group, is unplaced in Focus and Review like Context, is appended last to
`LAYOUT_TOOLS`, and shows the Resources row's stack icon. Custom presets use the same grammar and capture geometry,
topology, tools, folds, and empty structural slots, never workspace resources or terminal count. Preset node
ids are template-local labels: instantiation mints frontend-local frame ids and returns the old→new group map
used to rehome every workspace view. Only custom definitions cross the wire through settings; a set that
places the TODO List (`plan`) is saved only to a host at `LAYOUT_PLAN_PRESET_PROTOCOL_VERSION` or newer, and one
that places Artifacts only to a host at `ARTIFACTS_PROTOCOL_VERSION` or newer, one that places Context only
to a host at `CONTEXT_BREAKDOWN_PROTOCOL_VERSION` or newer, and one that places Resources only to a host at
`RESOURCES_TOOL_PROTOCOL_VERSION` or newer — an older host's validator
rejects the tool, so Layout settings explains that instead of sending it. Built-in preset
names are display copy: `layoutPresetName` renders them through the locale catalog by preset id while the
definition keeps its stable `name`; custom preset names are user data and render verbatim.

Applying a preset creates one replacement frame, raises this surface's local side/bottom limits if required, and remaps all retained workspace views atomically. Center resources preserve visual order and distribute across destination leaves; terminals map into compatible slots; singleton tool placement ids survive where possible. Omitted tools receive deterministic restore targets, so a sparse preset cannot strand Projects or another tool. The local default preset is the target of the explicit Reset frame command; ordinary workspace switches retain the current frame. Default selection and limits persist locally, not in host settings.

`layoutState` validates and persists the normalized frame/views/attention document under browser endpoint + frontend-surface identity or the native stable adapter's profile/window scope. Reload and supported session restoration reuse it; simultaneous windows never consume each other's storage events. Persistence contains references only. Failure leaves live state intact; unknown schema falls back to the Balanced safe frame.

The complete current-layout grammar, including the derived `WorkspaceLayoutDocument` projection consumed by existing shell renderers, is web-local. A pristine surface instantiates Balanced; no host snapshot or prior layout schema is imported.

The terminal visibility gate mounts a body only for a terminal locally selected in an unfolded visible group. Distinct terminal identities may mount concurrently; one identity has one body per browser surface. Inactive/folded/hidden tabs never attach. Global New Terminal targets last local bottom focus, creating a frame slot only through an explicit frame command; center Group Header creation captures that group. Host catalog reconciliation may place an unrepresented terminal locally without selecting it, but cannot change frame geometry.

## Render isolation

The workbench is a mounted-body host, so the renderer protects injected feature bodies from arrangement churn. The root `Workbench` owns all transient view state — drag, resize projection, measured sizes, focus-after-close — and owns every attention transition. Groups never mutate attention: the root hands down stable, ref-reading callbacks (`onSelectTab`, `onFocusGroup`, `onApply`, `onFocusAdjacentGroup`, `onHideSide`, `onRevealTool`, `readAttention`, `registerChatRename`) whose identities survive document and attention changes, so a re-render of the root never invalidates a child's props by identity alone.

The singular `attention` object is not threaded into leaves. Only the region wrappers that enumerate groups (center node/split, the side and bottom stacks) receive it and project each group's `selectedId` as a primitive; leaf group views receive that primitive, never the whole overlay. Leaf group views, the tab strip, the tab, and the stacks are memoized. Two isolation guarantees follow and are the renderer's contract:

- A resize or drag gesture mutates only root-local projection state; because document, attention, and the shared callbacks are all unchanged, the memoized group subtree does not re-render and no feature body re-renders during the gesture. The pointer-up commit that actually changes the document is the only re-render.
- A selection or focus change in one group re-renders that group's chrome only; sibling groups keep their `selectedId` and skip. Every mounted tab body sits behind the memoized `GroupTabBody` boundary keyed by selected-tab identity and depending only on the stable body renderers, so a body re-renders only when its own selected tab changes — never because a sibling, a resize, or a drag re-rendered. The shell host keeps that true for editor-tab cache writes too: a file/diff/changes body resolves its own cache tab inside the body (`EditorResourceBody`), never through the renderer's closure, so a review tab's keystroke-rate writes re-render that body alone (`e2e/perf/editorTabIsolation.perf.ts`).

The memoization assumes the injected render callbacks are referentially stable: the shell host passes `renderTabBody`/`renderToolBody`/`renderTabAdornment`/`renderEmptyCenter`/`renderCenterActions` as memoized identities, so a parent re-render (such as an attention change) does not break a sibling group's chrome memo by prop identity alone. `chatFirstPrompts` is a shallow-stable record (the shell selects it with `useShallow`), so it changes identity only when an unnamed chat's label changes.

`e2e/perf/layoutIsolation.perf.ts` pins both guarantees against the render profiler.

## Internal module structure

The renderer is one submodule behind `index.ts`; its files are internal and import each other directly. `workbenchShared` holds the public prop contracts (`WorkbenchProps`, `SharedGroupProps`, `LayoutTabFocusRequest`), the drag-and-drop primitives, the resize/size/overflow/settle hooks, the DOM-id helpers (group, tab, rail group, rail control), and the shared leaf primitives (`DropZone`, `CenterSplitTarget`, `PanelWithHandle`, `GroupTabBody`). `workbenchTabs` owns the tab strip and tab (including a tab's rail mode); `workbenchCenter`, `workbenchSide` (also the `AuxiliaryGroupHeader` both edge families share), and `workbenchBottom` own their region view families; `workbenchRails` owns the region rail and its droppable entry button; `tabActions` owns the pure tab-command list, its target rule and executor; `tabIcon` is the one Line/Fill icon resolver, shared with the shell's Project Home; `Workbench` is the root that composes them and owns state. The rail is the one leaf that renders from `attention` (its entries' selected state), so the root passes it the overlay explicitly like a stack, while its activation runs through `onApply` and the shared `onUserNavigation`. `index.ts` re-exports the component, its public types, and the rail/pane-header primitives Project Home composes.
