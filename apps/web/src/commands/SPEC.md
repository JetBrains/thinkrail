---
id: submodule-web-commands
type: submodule-design
status: active
title: commands — the app command contract
parent: module-web
references: [submodule-web-search, submodule-web-shell, submodule-web-keybindings]
tags: [ui, commands, public-surface-checked]
---

## Responsibility

The typed contract an invocable app action is described with, so the search palette can list, gate and
run the same actions the menus and chords run. It owns no handlers: a command's `run` is supplied by
whoever composes the catalog, today `shell`.

## Boundary

- **Public surface:** `Command`, `CommandGroup`, `CommandShortcut`, `COMMAND_GROUP_LABELS`,
  `isCommandEnabled`, `shortcutKeys`.
- **Allowed deps:** `@thinkrail/ui/keyboard` (`chordCaps`, the one cap formatter `shortcutKeys` delegates to, shared with the local-keys seam), `@thinkrail/locales` (the group-label `MessageKey`s), `@remixicon/react` types.
- **Forbidden:** importing `store`, `transport`, `panels`, `chat`, `shell` or `search`; binding keys. A
  command's `shortcut` is display-only. For an app-wide chord it is `keybindingShortcut(resolved, id, {
  browser })` from [[submodule-web-keybindings]] over the resolved table `shell`'s `useGlobalHotkeys`
  matches through (overrides and extension commands folded in), so the shown and the bound chord cannot
  drift; any other chord keeps its single owner (`shortcutCommands`, the native
  menu or desktop preload, or a feature's own key map). The palette calls the same handler the chord runs.

## Contract

- A command exists only where it applies: the composer builds the catalog for the current context (no
  active workspace, no workspace commands), so `run` takes no arguments and re-checks nothing. `mutates`
  marks a host mutation, which `isCommandEnabled` refuses while offline — the transport replays pending
  requests on reconnect, so a mutation is never issued blind. `disabledReason` (already translated) lists
  a command that applies but cannot run right now, with the reason its owning surface shows; the offline
  reason wins over it.
- `title` is already in the user's language: the composer builds the catalog with `useT()`'s translator
  (so the palette matches what the user reads), and `COMMAND_GROUP_LABELS` carries the group keys it
  translates the same way. The `tab` group (*Active tab*) holds the commands applied to the active tab,
  so a row such as *Copy path* reads apart from the workspace's.
- `shortcutKeys` renders macOS glyphs in the system order (`⌃⌥⇧⌘`) and `Ctrl`/`Alt`/`Shift` elsewhere.

## Coverage

Every existing action, where it lives, and whether the palette runs it. "Row UI" marks actions that keep
their own surface because they need a selection, an inline editor, or a confirmation the palette does
not reproduce.

| Command | Handler | Context / gate | Palette |
| --- | --- | --- | --- |
| `workspace.new` New workspace… (`Mod+N`; `Mod+Alt+N` shown in a browser) | shell `NewWorkspaceDialog` | context repository (`selectContextRepoProject`, never the Chats container) and `workspace.create` allowed | yes |
| `workspace.reviewPr` Review a pull request… | shell `NewWorkspaceDialog`, opened with `/skill:reviewing-a-pr ` seeded so its pull-request completion is open (`chat/pullRequestArguments`' `REVIEW_PULL_REQUEST_PROMPT`) | context repository, a v133+ host (`supportsPullRequestReview`) and `workspace.create` allowed | yes |
| `chat.newProjectless` New chat without a project | `panels/chatActions.startProjectlessChat` | a host with chats without a project (`canStartProjectlessChat`) | yes |
| Start work from the typed text (the Start work row, `Mod+↵` from any row) | the same shell `NewWorkspaceDialog`, opened with the text as its prompt through `PaletteStart.openDialog` — nothing starts without the dialog | a context repository with `workspace.create` allowed, or a host with chats without a project (the dialog then opens on its chat target); a typed query in All or Work | yes |
| `workspace.openDefault` Work in project folder | `panels/defaultWorkspace.enterDefaultWorkspace` | context repository | yes |
| `chat.new` New chat | `panels/openChat.startChatInTab` | active workspace, online, `session.create` allowed | yes |
| `project.open` Open project… | `panels/useOpenProject.pickAndOpen` (dialogs mounted by shell) | `selectMayAddProjects`, online | yes |
| `project.openPath` Open project by path… | `panels/useOpenProject.enterHostPath` | `selectMayAddProjects`, online | yes |
| `project.create` Start a new project… | `panels/useOpenProject.startNewProject` (`CreateProjectDialog`; a setup intent starts the setup chat) | `selectMayAddProjects`, a host serving `project.create` (v94), online | yes |
| Reopen a recent project | `AddProjectMenu` recents | a recent path | Row UI |
| `chat.history` Search chat history (`Ctrl+R`) | `shell/chordActions.openChatHistory` | a chat tab | yes |
| `view.show.{specs,files,artifacts,review,plan}` (every `LayoutToolId` but `projects`) | `store.requestToolView` | active workspace | yes |
| `view.extension.<ext>.<panel>` Open *panel title* (one per extension panel; the chord of its `rail.command` when it names one) | `shell/extensionPanelHost.openExtensionPanel`, on Project Home `openExtensionPanelInProject` | an openable panel whose `scopes` include `project`; an active workspace or a context repository | yes |
| `view.toggleLeft/Right/Bottom` (`Mod+B`/`Mod+J`/`Mod+Shift+J`) | `shell/chordActions` (the functions the chords run) | right/bottom need a workspace | yes |
| `view.zoomIn` / `zoomOut` / `zoomReset` Zoom in / out / Reset zoom (`Mod+=` / `Mod+-` / `Mod+Numpad0`, the desktop preload's chords) | `NativePageZoomBridge.request` | the desktop page-zoom bridge | yes |
| `settings.open` and every Settings section (incl. Keyboard's double-Shift row, Extensions, MCP servers) | `store.openSettings(section)`; the native menu's `Mod+,` is shown where it exists | protocol-gated sections only | yes |
| `shortcuts.open` Keyboard shortcuts (`Mod+?`) | `store.openShortcuts` — the shell's cheatsheet dialog, the chord's handler | always | yes |
| `help.setupThinkrail` Set up ThinkRail with the agent | `panels/setupPrompt.startConfigureThinkrailChat` (starts a projectless chat with `/skill:configuring-thinkrail`) | a host with chats without a project (`canStartProjectlessChat`), online | yes |
| `help.aboutThinkrail` Ask about ThinkRail | `panels/setupPrompt.startAboutThinkrailChat` (starts a projectless chat with `/skill:about-thinkrail`) | a host with chats without a project (`canStartProjectlessChat`), online | yes |
| Theme, extension and MCP server switches | their Settings sections — the palette opens them, never flips them in place | — | Settings |
| `workspace.markRead` / `markUnread` | `panels/workspaceActions` | `supportsWorkspaceReadState` + `selectWorkspaceReadAction` | yes |
| `workspace.settle` / `unsettle` | `panels/workspaceActions` | `canSettleWorkspace`; Settle disabled while an agent is actively working (`selectWorkspaceSettleBlocked`), as in the tree | yes |
| `workspace.reviewSettledRemoval` Review settled workspaces to remove | `store.setSettledRemovalReview` — the shell-mounted `SettledRemovalDialog`, as the shelf's *Review N* and its header menu open it | the active workspace's project has removal candidates (`selectSettledRemovalCandidates`); left out otherwise | yes |
| `workspace.reveal`, `workspace.copyPath`, `workspace.openIn.<editor>` | `panels/workspaceActions`, `lib.copyText` | active workspace | yes |
| `terminal.new` New terminal | `store.addTerminal` | active workspace, online (placement reserves on the host) | yes |
| `files.findInFiles` Find in files… (`Mod+Shift+F`) | `findInFiles.openFindInFiles` (the shell binds the chord, `FindInFilesHost` composes the window) | `supportsTextSearch` + an active workspace, or a context project that is not the Chats container | yes |
| Remove workspace, close project, stop trusting, layout apply/reset, clear review, MCP approve/remove, stop all subagents, delete template | their confirm dialogs | confirmation | Row UI |
| Publish / push / open, mark ready, merge, reopen a pull request, delete the remote branch, hand checks or a diverged branch to the agent | `shell/locationBar` topbar review card | branch status + GitHub facts | Row UI |
| Rename workspace/project/chat | inline editors | an inline editor | Row UI |
| Active tab: `tab.close` Close tab (`Mod+W` desktop / `Mod+Alt+W`), keep preview, `group.splitLeft/Right/Up/Down` (`Mod+\` splits right), `tab.moveToPreviousGroup` / `tab.moveToNextGroup` (`Ctrl+Alt+←/→`, `⌃⌘←/→` on a Mac), move to each legal pane, new groups, remove group, hide the region, copy path / relative path, rename chat, focus previous / next group | the mounted Workbench's `tabActions` through `shell/workbenchCommands` (the tab context menu renders the same list) | the active tab (the region tracker's group, else the last-focused center group); only what can run now | yes |
| Reorder within a strip, Focus tab, Show <tool>, Remove tool from group, fold a pane, bottom alignment | the tab / rail / pane-header menus, `Alt+Shift+←/→`, Delete | a tab or group | Row UI |
| `/compact`, `/model`, effort, Stop, Resources rows, PR flows, plan review, review fixes | lazy `ChatView`, `ResourcesRailPane`, `PlanPane`, `ChangesReviewPane` | a mounted surface | Row UI |
| Open/revert a file or hunk, review comment actions | selection surfaces | a selection | Row UI |
