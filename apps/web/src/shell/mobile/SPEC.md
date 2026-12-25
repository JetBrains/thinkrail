---
id: submodule-web-shell-mobile
type: submodule-design
status: active
title: shell/mobile — the phone projection of the same panels
parent: submodule-web-shell
depends-on: [submodule-web-panels, submodule-web-navigation, submodule-web-search]
references: [architecture, remote-access, submodule-web-notifications, submodule-web-access]
tags: [ui, mobile, public-surface-checked]
---

## Responsibility

The phone shell: the panels, store and transport of the desktop shell, arranged as stacked full-height
screens over a bottom tab bar instead of a docking workbench ([[architecture]] Decision 5, mockup
`mobile-a-same-panels`, the design the user chose). It adds no data path of its own: every screen is a
panel the desktop mounts, fed by the one store, and every navigation is a store action whose location
the [[submodule-web-navigation]] route already serializes. It borrows OLavrik's phone draft (`pr-1090`
`apps/web/src/phone`) for its ideas only — a pushed stack over three tabs, a back arrow plus an edge
swipe, a header of back · title · location, `env(safe-area-inset-*)` spacers. No code was copied, and
the draft's separate per-host stores, remote sessions and wire reads are deliberately not recreated.

## Boundary

- **Public surface (`index.ts`):**
  - `MobileShell`
  - `useMobileShell`
  - `MOBILE_SHELL_QUERY`
- **Owns:** the phone-class decision, the screen stack and its back/tab rules (`screens.ts`, pure), the
  screen frame (header, edge swipe, body), the chip row, the tab bar, the Inbox and Chats lists, and the
  phone-local tab and open-tool state.
- **Allowed deps:** the parent shell's shared workspace orchestration and resource bodies
  (`workspaceResources.tsx`), its appearance effects (`useShellAppearance`), connection-status words
  (`connectionStatus.ts`), `extensionEntryPoints` (`useChatActions`), `paletteNavigation` (the shared
  navigator an Inbox pick opens through), `ExtensionPanelBody`, `LayoutSettings` / `KeyboardSettings`
  (the same Settings sections), and the sibling barrels `layout` (`layoutTabName`,
  `collectCenterGroups`, types) and `layoutState` (`useLocalLayoutState`); `panels` per-file, `chat`
  app integration, `search` (`buildWorkItems`, `waitingItems`, `attentionLabel`), `notifications`,
  `store`, `components`, `lib`, `@thinkrail/ui/*`, `@thinkrail/locales`, Remix Icon.
- **Forbidden:** a second store, transport, cache or route; host reads a panel does not already make;
  importing the desktop `Workbench`, `WorkspaceWorkbench` or `Shell`; keyboard-only machinery (global
  chords, region tracker, Esc ladder, hint-mode overlays), which the desktop composition owns.

## When it shows

`Shell` renders `MobileShell` instead of its desktop layout while `MOBILE_SHELL_QUERY` matches: a coarse
pointer with a viewport narrower than 768px, or a screen whose short side is under 500px (a phone on its
side), or in the standalone display mode (the installed app). The page's height never decides: on Android the
on-screen keyboard shrinks the page (`interactive-widget=resizes-content`), so a tablet on its side would swap
shells, and lose the focused field, each time its keyboard opened. A fine pointer never switches, however narrow the window:
a desktop window narrowed with a mouse keeps its workbench rather than remounting every panel into a
different arrangement mid-resize, and the narrow desktop layouts the suite pins stay reachable. The
query is read through `lib`'s `useMediaQuery`, so the first render already picks the right shell and a
rotation or a new display mode swaps them live; both mount the same appearance, layout-state,
notification, continuation and creation-handoff effects.

## The screen stack

`mobileStack` derives the screens, root first, from what the store already holds plus two phone-local
values:

1. the tab's root — **Projects** (`ProjectTree`, or `WelcomePanel` while onboarding is active) or
   **Inbox**;
2. a selected worktree creation (`activeCreationId` with no active workspace) as
   `WorkspaceCreationView`, or the active workspace's **chat**: the attention center tab when it is a
   chat, else the placed tab of `selectWorkspaceChatTab`'s session, else the first placed chat
   (`mobileChatTab`); with none, an empty screen whose New chat runs `startChatInTab`. A **requested chat**
   (§ below) stands in for that chat and for the resource over it;
3. an open **tool** — Chats (`MobileChats`: every chat of the workspace, § below), Files (`FilesPanel`), Terminal (`TerminalWorkbenchBody` for the active terminal,
   a picker when there are several, New terminal when there is none), Plan (`PlanPane` for the chat) or Resources
   (`ResourcesRailPane` for the chat) — phone-local and tied to its workspace and to the chat it stands over (`mobileToolOver`): it never follows into
   another workspace, and it closes when another chat is requested or becomes the one shown.
   The chat's own ways to Resources (the `⋯` menu row, the Resources card's Open all, ✓N) open this screen
   through `ChatView`'s `onOpenResources`, since there is no side rail to reveal;
4. the attention center tab when it is **not** a chat — a file, diff, Changes review, plan document,
   extension panel, resource tab or center terminal — rendered with the desktop's own resource bodies.

Only the top screen mounts. Its header shows the connection status: always on a tab's root, and on every
screen above it while the host is not connected, so no screen looks live when it is not. The shell hears chat events only for the chat its top screen draws
(`mobileShownSession`: the chat, its Plan or Resources tool, a plan document or a resource detail; through
`client.subscribe` and `chat`'s `useChatInterest` / `useShownChat`, [[submodule-web-chat]] § Shared
chats): a phone on a host with many busy chats receives one chat's stream, going from the chat to its Plan
keeps it, and a chat it comes back to re-reads its transcript. The chat screen's header has **New chat** (`MobileNewChat`: `startChatInTab`, hidden
from who may not create one), and it carries the chip row: Chats, Changes (`openChangesTab` at the
workspace's diff scope, so the review lands as the center resource and its screen opens; absent for a
chat without a project, as Chats and New chat are: that workspace is one chat), Files, Terminal, Plan, Resources. A file tapped in Files or a file link in the chat
becomes the center resource the same way, so it stands over the tool it came from. The turn divider's
files-changed chip, its file rows and Review turn do the same through `ChatView`'s `onOpenChanges`
(the chip and rows at the workspace's diff scope, Review turn at that turn's scope), since no Changes rail
is there to reveal; in a chat without a project the chip only unfolds its list and a file row opens the file.
Plan's comments button and commits open the Changes screen through `PlanPane`'s `onOpenChanges`. There is no
Context screen, so the shell passes no `onOpenContext` and the chat's menu has no Context row. The workspace
screen loads the review comments (`useWorkspaceReview`) and the host's turn receipts
(`useLoadWorkspaceTurns`), as the desktop workbench does, and neither for a chat without a project.

**Chats** lists what the desktop's tab strip and chat history hold together (`mobileWorkspaceChats`): the
placed chats in tab order, then the closed ones, newest first with when each was last open, so a read chat
that left the Inbox stays reachable. A row shows the chat's attention as the Inbox does (`MobileChatRow` is
both lists' row), marks the chat on screen, and opens through `openChatInTab`. A pick, like the list's own New chat, closes the list.

**One requested chat owns the screen** (`selectPendingChatRequest`, [[submodule-web-store]]): whatever asks for a chat
(a route, a pick, a link, New chat) puts it on screen at once, loading, with its own title, Retry and Back, so
nothing can be typed into the chat before it. It keeps the screen until it is the selected tab, a newer navigation
replaces it, or the person leaves the workspace; a load that fails, or a chat that is gone, keeps it too and says so; one known to be deleted offers no Retry. An answer to a
request that no longer owns the screen opens its chat behind the one there, and a tool stays open when the chat
under it was only requested or is gone: opening a file from Files ends the request, and the chat before must not take
the file's place while it loads.
Until then no part of the chat shows (Plan and Resources read as loading), no live events are asked for, and the
title comes only from what this workspace says of that chat. A failed New chat offers its button again.

Because the chat and resource screens read the route's own state (`activeWorkspaceId` and the layout
attention [[submodule-web-navigation]] derives its location from), a URL route opens the matching
screen through the ordinary validated restore, and a reload stays where it was. That is how a phone lands
on a chat from outside: a Web Push tap moves the installed app to the push's route
([[submodule-web-notifications]] § Web Push), over an open tool or Settings (a route that names a chat
closes the Settings sheet), and the chat it names is the requested chat. And a Remote control link opens its chat once the phone
has joined ([[submodule-web-access]]); Settings → Notifications on the phone is where *Push to this
device* is turned on. The phone's workspace
views are this surface's local layout state like any window's ([[submodule-web-shell-layout-state]]);
`useWorkspaceResources` — the very orchestration `WorkspaceWorkbench` mounts — keeps placements, chat
catalog and exact-chat targets, terminals and placed resources converged, so passive auto-open,
reconnect and deep-link behavior are the desktop's.

**Back** (`mobileBack`, from the header arrow or a rightward swipe starting within 24px of the left
edge, at least 64px long and mostly horizontal) closes a tool; from a resource it reselects the chat
under it (`setActiveTab`), or closes the resource when the workspace has no chat (a center terminal
instead leaves the workspace — closing it would end its shell); from the chat it leaves the workspace
for its Project Home location (`goToProjectHome`, which keeps the project expanded); from a creation it
returns to the project. Every step is a store navigation, so the browser's history and the route record
it like any other. **A tab press** (`mobileTabPress`) on Projects or Inbox shows that root and leaves
whatever is open; the phone keeps one stack, as the route keeps one location. Settings opens the
existing `SettingsDialog` as a bottom sheet (`presentation="sheet"`): the same sections as the desktop,
listed first, one tapped section at a time, and the tab reads selected while it is open.

## Inbox

The Inbox is the search palette's **Waiting for you**: `waitingItems(buildWorkItems(...))` over the
normalized session state, so it lists every chat that needs input, failed or finished unread across the
open projects, most urgent first, named and located exactly as the palette names them, including chats
in workspaces this client never opened. A row opens through the shared `paletteNavigator` (the
workspace row loaded when missing, a deleting workspace refused); it requests no composer focus, since
on a phone that would raise the keyboard. The tab badge counts the same list. The Settings
tab carries the count of people asking for access instead ([[submodule-web-panels]] `accessRequests`).

## Layout and tokens

The frame is token-only: `h-`/`w-safe-area-*` spacers (sizing roles in `index.css` over
`env(safe-area-inset-*, 0px)`, effective because `index.html`'s viewport has `viewport-fit=cover`) sit at
the top, both sides and under the tab bar, so nothing hides under the notch or the home indicator; the
gate keeps padding on the canonical steps, which is why insets are spacers, as the topbar's window-chrome
insets are. The viewport also asks for `interactive-widget=resizes-content`, so Android shrinks the
layout for the keyboard and the composer stays above it. While a text field has focus and the viewport is under 600px high (the keyboard is up), the chip row and the tab bar hide (`KEYBOARD_UP_HIDDEN`, a `group-has` rule on the shell root), so a docked question keeps room for a whole answer and its Submit. Tab bar icons use the 20px size Button L gives
its icon, the touch tier; the chips are text-only outline Buttons in a `Toolbar`, as the mockup draws
them.

## Known gaps

- iOS Safari ignores `interactive-widget`; with the keyboard up the tab bar stays under the composer.
- In a Safari tab the browser's own edge swipe also goes back, through history; the shell's swipe
  matters in the installed app, where Safari has none.
- Keyboard chords, the search palette and Find in Files are desktop-only; a phone reaches the same work
  through the tree, the Inbox and the chips.
