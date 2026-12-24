---
id: submodule-web-shell-location-bar
type: submodule-design
status: active
title: shell/locationBar — the topbar's one-line location path and delivery segments
parent: submodule-web-shell
depends-on: [submodule-web-panels]
tags: [ui, topbar, public-surface-checked]
---

## Responsibility

The persistent "where am I / what state is it in" strip after the ThinkRail mark: one line of segments —
**Project › Workspace › Branch from base**, then **Remote** and **Pull request** — whose values are the
controls for switching project or workspace, acting on the workspace, reading or retargeting the
branch, and taking the branch's **next delivery step** (publish, push, open a PR, sync, fix checks, mark
ready, merge, settle). It renders
what the store and `workspace.branchStatus` (older hosts: `workspace.openReview`) already report and runs
actions through the panels-owned ship runner; it owns no host state.

## Boundary

- **Owns:** the segment grammar (one line: a chevron-separated path, then icon-captioned status segments),
  the pill/chip/split-button classes every value uses, the project switcher menu, the workspace menu
  (actions + sibling switcher + New workspace), the branch card (copy, based-on, compare-to picker, remote
  and review rows), the Remote and Pull request segments, and the responsive drop order. For a **chat
  without a project** the bar reads `Chats › <title>` (`data-context="chat"`): the project segment shows
  the Chats container (its switcher lists **Chats** above the repositories — picking it loads the
  container's list if this window has none, then opens the newest chat not pending deletion or starts
  one — and offers no Project Home for it), `ChatSegment` shows the conversation's
  `chatLabel` (the host's state-record title, else the first prompt, else "Chat"; `data-title-source` on
  `scope-name`) with a menu of sibling chats worded the same way, New chat, Copy path, Reveal, Continue in
  workspace… (not while its deletion is pending) and Delete chat…, and no branch, remote or pull-request
  segment is rendered — there is no repository to ask. Both dialogs it opens — Delete and Continue — are
  keyed by the id of the chat they were opened for and close when the segment moves to another chat.
- **Public surface (`index.ts`):**
  - `LocationBar`
- **Allowed deps:** `store` (projects, workspaces, session state, diff base selector, toasts), `transport`
  (`workspace.setDiffBase`), `lib` (`copyText`, `platformShortcutLabel`), `components/RunningIcon`,
  `@thinkrail/ui/*`, `@remixicon/react`, `@thinkrail/locales` (UI strings), contracts types, and these `panels` files per-file:
  `workspaceActions` (the one implementation of open-in / rename / reveal / remove / `editor.list` /
  `workspace.list`, shared with `ProjectTree`), `RemoveWorkspaceDialog`, `BranchPicker` + `branches`,
  `useOpenProject`, `useBranchStatus` (`openReviewLabel`, `resolveBranchReview`), `shipActions` (the
  derivation), and `useShipRunner` (the action runner with its dialogs, shared with the Plan pane). A
  `ShipStrip` keyed by the workspace id owns the runner: a compose draft survives the segments unmounting on a
  disconnect, while moving to another workspace discards the draft, its retry, and any pending preview with
  it, so a submit can never send one workspace's draft for another (the same binding rule as rename and
  Remove).
- **Forbidden:** server/shared/pi; layout engine, intents, or frame state; being imported by anything
  other than `Shell`; a second implementation of a workspace action that `panels/workspaceActions` has,
  or of a ship action (push, open PR, sync) that `panels/useShipRunner` has.

## Grammar

- One line, no visible captions. The strip and every segment stretch to the header's 32px content box
  (`--topbar-row-height` is 33px: the row plus its bottom hairline), so 24px pills and 20px chips sit on
  whole pixels. The path pills name themselves (`aria-label` "Project …", "Workspace …", "Branch …", and
  "Chat …" for a chat without a project), so they need no caption; a status segment (`StatusSegment`) is a
  `<fieldset>` named by its caption at every width, so "No PR" or `—` is announced as "Pull request"
  even where its glyph is hidden. No `sr-only` copies: they duplicated the pills' names, and a clipped
  1px box is what the mobile typography e2e flags as overflow. The **path** (Project › Workspace ›
  Branch, or Chats › chat) is separated by a `text-subtle` `›` chevron that leads each segment after the
  first and hides below `sm` with the project; a slash would collide with `feature/…` branch names. The
  **status** segments (Remote, Pull request / Merge request) start `pl-12` after the path and lead with a
  20px decorative `text-subtle` glyph (cloud, pull request) whose tooltip is the caption; the glyph is `window-no-drag`
  so the tooltip works inside the drag region. Below `md` — where split buttons collapse to their icon —
  the glyph drops (the group keeps its name) and the gap tightens to `pl-8`, so a strip squeezed by native insets spends its last
  pixels on the action, not on decoration (e2e `topbar-ship` clicks Push at phone width behind Windows
  caption buttons). Segments carry no hairlines — full-height rules read as a
  table and never line up with the tab strip's dividers below.
- What the old caption row said now lives in the value: `from <base>` follows the branch name inside the
  branch pill in `tr-text-metadata` / `text-subtle` (the pill's `aria-describedby`), and a settled workspace
  shows a `settled` tag (warning tone on its `-subtle` fill) inside the workspace pill, also wired through
  `aria-describedby`. The tag shrinks eight times faster than the name and truncates, so a pill squeezed to
  its 64px minimum still names the workspace (e2e `settled-shelf`); the description stays whole. The Default workspace pill leads with the Projects tree's home glyph (hidden below
  `sm`, so the 64px minimum goes to the name).
- Values are pills (`pillClass`: 24px, `window-no-drag`, hover `control-bg-hovered`, open
  `control-bg-selected`; no ▾ — a hover-only chevron reserved invisible width before every path `›`, and
  the hover fill already marks a pill as a control)
  or status chips (`chipClass`: 20px, rounded-full, `tr-text-emphasis`, feedback-tinted `-subtle` fill with
  the solid feedback text; interactive chips hover to the `-muted` step), or a segment's **split button**
  (20px, rounded-sm, bordered: the next action in `primary-subtle` — `feedback-warning-subtle` for Sync —
  plus a ▾ menu of the segment's other actions; ▾ alone when there is no next action). Every pill value is one style and one
  resting colour, `tr-title-section` in `text-muted` — the colour of workspace names in the Projects tree —
  brightening to `text-default` only on hover or while open: mixed resting greys read as accidental, so the
  only resting tonal step in the strip is meta (`text-subtle`: separators, caption glyphs, `from <base>`)
  versus value. The project initial is a neutral tile (`control-bg-selected` / `text-muted`) so the
  least important glyph is not the only coloured one. Monospace stays inside the branch card, where the
  ref is the content, not in the strip.
- Gaps and separators stay part of the header drag region; every pill, chip, link, caption glyph, and the
  inline rename input opts out with `window-no-drag` (the controls are unit-tested), which is the deliberate relaxation of the shell's
  "buttons only in `topbar-actions`" rule for this strip alone.
- Drop order as the window narrows: project segment below `sm`, branch segment below `md`, a Remote
  segment **without an action** below `md`, and a Pull request segment with neither a review nor a next
  action below `sm`. The workspace segment, a Pull request segment with a review or a next action, and a
  Remote segment carrying an action never hide; below `md` their split buttons collapse to the icon. The
  workspace keeps a 64px minimum, so a strip squeezed by native insets clips its trailing segments, never
  the workspace name (e2e `topbar-chrome` keeps `scope-name` visible at phone width with insets). The
segments that shrink (project, branch) clip their own overflow, so a squeezed trigger is cut at its
segment's edge instead of painting under the next segment where Remote takes its clicks (review finding,
2026-12; e2e `topbar-location` sweeps widths behind both insets); pills therefore draw the inset focus
ring, which a clip cannot cut, like the split buttons. Inside the
  row the branch shrinks first (`shrink-[4]`), then the project (`shrink-[3]`), then the workspace, each
  capped by a `max-w`; the Remote and Pull request segments do not shrink. Against a host without `workspace.branchStatus` the old
  rule holds: Remote and the review chip render only with a review, hiding below `md` / `sm`.

## Behaviour

- **Project** lists every open project (check on the current one), *Project home* (disabled while there),
  and *Add project…* (the shared `useOpenProject` picker + its dialogs). Choosing a project selects it with
  `reveal` and loads its workspace list, i.e. the same transition as the Projects tree.
- **Workspace** shows the active workspace's actions (Open in, Rename, Copy path, Reveal, the rail's
  **Mark as read / unread** toggle, **Settle** or
  **Keep active** — whichever applies, through the shared `workspaceActions` — and Remove through the
  shared confirm dialog; Default is non-removable and never settles) above *Switch to* (the project's
  **live** siblings, most recently active first — unlike the rail's stable newest-created order, since a switcher
  serves "go back to what I was just in" — with `RunningIcon` while an agent works, then a
  **`Settled · N ›`** submenu listing the shelf rows with their reason chips — the same
  `selectWorkspacePartition` and shared `useNow` clock the rail renders, so the menu, the active `settled`
  tag, and rail never disagree as the idle boundary passes; below the settled protocol it instead
  preserves the host's raw legacy order and omits every shelf affordance. The list loads
  on first open when the tree has not) and *New workspace* with the `Mod+N` label, which opens the shell-owned
  dialog. While the active workspace is settled its pill carries the **`settled`** tag (see *Grammar*), so a
  parked workspace you opened announces itself without a banner. Rename replaces the pill with the
  chrome-less inline input used elsewhere and runs on the tree's shared `useInlineRename` controller:
  Enter/blur commit, Escape cancels, unchanged or blank never requests, and a commit made while the socket's
  rename capability is unknown stays pending in the editor until a capable welcome restores it. The dispatch
  is bound to the workspace the edit started on, and because this segment is one persistent instance (the
  tree's rows are keyed per workspace), activating another workspace while the editor is open abandons the
  edit — pending offline commit included — rather than letting a later welcome rename the newly active
  workspace. The Remove confirmation follows the same rule: it renders from the workspace snapshotted when
  Remove was chosen and dismisses itself if the active workspace changes underneath it (browser Back, a
  remote removal fallback), so confirming can never delete a workspace other than the one it names. At
  Project home the pill reads "Project home" and offers only the switcher and creation.
- **Branch from base** opens the git card, moving focus onto the card itself (not its first button, which
  would pop the copy tooltip) so one Tab reaches the actions: branch (copy → success toast), *Based on* (hidden for
  user-owned workspaces, whose pill shows no `from <base>`), *Compare to* (the Changes panel's `BranchPicker`
  bound to `workspace.setDiffBase`, so the two controls can never disagree), *Remote* (`n commits to push ·
  n commits behind origin`, "In sync with origin", "Not published", or "No origin remote" — on a pre-v87
  host only alongside a review), and — with a review — the PR/MR row with its link. Captions and
  remote status wrap in their respective columns so long translations cannot cover or hide the counts.
- **Remote** (v87 `workspace.branchStatus`) renders for every workspace, including Default on its base.
  Its value reads *No remote* (no `origin`), *Unreachable* (a split origin's push repository couldn't be
  read — no action offered), *Not published* (origin lacks the branch), *In sync*, or the
  ↑N warning / ↓N info chips. Its next action is the `shipActions` remote arm: **Publish** (unpublished
  with commits ahead of the base), **Push N** (ahead, not behind), or **Sync…** (behind: the diverged
  dialog with the Plan pane's shell-inert `git pull --rebase origin <branch>` rule, never a force command;
  no pull command at all when `pushesElsewhere`, since pulling origin would integrate the fetch repository
  while the counts describe the push repository — `shipActions`' `syncCommand` is the one rule).
  Publish/Push call `workspace.push` with the branch the strip shows (the host pushes nothing if the
  checkout has moved since); when the branch **is** its base (Default on `main`) the runner first
  confirms, naming the shared branch, and only then sends `confirmBase`. A topbar push never rewrites the PR
  description — the Plan pane's *Push updates* still refreshes it from the plan. A Publish/Push action
  replaces the value; Sync sits beside the chips.
- **Pull request** (v87) renders for every workspace. Without a review its value is — on a branch that is
  its base and *No PR* / *No MR* otherwise, giving way to the primary action when there is one; its split
  button carries the `shipActions` review arm: **Open
  PR** (commits ahead of the base, GitHub origin — the shared compose dialog; without a usable `gh` the
  host's compare / gh-setup outcome, as in the Plan pane), **Create MR** (GitLab: the same compose dialog; the
  host pushes and opens GitLab's prefilled new-MR page), **Open draft PR** in ▾, and the inactive **Merge into <base> locally** stub
  ("coming soon", a separate task). A merged or closed review offers **Settle** (▾ Keep active / Remove)
  through the shared `workspaceActions`; on a v88 host ▾ also holds **Reopen PR on GitHub** (closed) and
  **Delete remote branch…** (still published; a confirmation names `origin/<branch>` and promises the local
  branch stays).
- **Who sees them.** `ShipSegments` hands `shipActions` what `selectAllows` answers for each of
  `SHIP_METHODS`: a viewer or prompter reads the remote and PR state without Publish, Push, or the PR
  actions, and may still ask the agent.
- **An open GitHub PR** (v88 `details`) reads `Draft #N` in the neutral tone while a draft, and its chip's
  trailing glyph is the checks verdict (✕ failing, spinner running, ✓ passed — tooltip and accessible name
  carry the count and failing names) instead of the link icon. Its arm, in order: **Fix with agent**
  (failing checks), **Ready for review** (draft), **Merge PR…** (`mergeState` clean / unstable / has_hooks,
  and the branch known to match origin) — the first is the primary, the rest sit in ▾. While the branch is
  ahead of or behind origin the PR has no primary: the Remote segment's Push / Sync is the next step, and
  merging then would skip the unpushed commits. A branch that is its own base gets no PR actions (and no
  Reopen): its review is a same-named branch's PR, a fork's for instance, never its own. Merge is decided by the merge state, never by approvals,
  so a repository without required review can merge once CI allows. The branch card adds a **Checks** row
  and a **Review** row (approved / changes requested by whom, or waiting for review) — the review decision
  is information, never an action gate.
- **CI polling** belongs to the topbar's `useBranchStatus` (the Shell's hook opts in; the Plan pane's
  instance of the same key does not, so nothing polls twice): every 20 s while the open review's checks are
  pending and the window is visible, a fresh review read that skips the origin fetch. A ship action's
  refresh (push, Open PR, Ready, …) also owes the key three **discovery** polls in the shared
  `branchStatusState`, whichever surface ran it: GitHub creates a new head's check suites after the push
  returns, so the first read after an action usually shows no pending checks yet.
- On a pre-v87 host the review-only rule holds: **Remote** renders only while `unpushedCommits` (warning
  chip) or `behindCommits` (info chip) is non-zero and opens the same card. Both counts arrive on
  `OpenBranchReview`, so Remote (and the card's *Remote* row) can appear only alongside a review — a branch
  without one shows no remote state, not "in sync".
  **Pull request** is the `openReviewLabel` chip — success while the review is open, **info** reading
  *Merged #N* and **neutral** reading *Closed #N* once `OpenBranchReview.state` says so (a pre-v78 host
  omits `state` and the chip stays the open form) — a link when the provider reported a URL. Remote chips
  render only for an open review; divergence against a merged branch is noise. On v78 the host-kept
  `workspace.review` snapshot is authoritative for review presence/identity/state; a matching fresh
  `workspace.openReview` answer overlays only URL and divergence details. Thus a merged/cleared push cannot
  be masked by a stale hook cache, while a `gh` hiccup never blanks a chip the shelf still acts on. Without
  matching live details the PR row remains but the Remote summary hides — absent lookup-only counts mean
  unknown, never "In sync with origin." Pre-v78 hosts use the lookup alone and ignore rollback-stale snapshot
  fields. On v87 the same resolution runs over `workspace.branchStatus.review`, and the remote counts come
  from `BranchStatus` itself, so they no longer depend on a review.
