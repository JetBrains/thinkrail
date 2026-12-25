---
id: module-extension-api
type: module-design
status: draft
title: Host extension contracts and pure renderer helpers
parent: architecture
depends-on: [module-contracts, module-locales]
references: [module-thinkrail-extensions]
---

## Responsibility

The source-only host extension contract, independent of presentation components and host state. The
browser and server descriptors compose capabilities without importing either application's internals.
The host retains registration, lifecycle and ordering; `define*` helpers preserve the supplied descriptor.

## Boundary

- `./web` exposes `ToolStatus`, `ToolRenderProps`, `ToolRenderer`, `ToolSummary`, `ToolChrome`,
  `ToolProminence`, `ToolWidth`, `ComposerSuggestionsReader`, `ToolRegistrationOptions`, `ToolInteraction`,
  `ToolInteractionState`, `ToolPlacement`, `WebExtension`, `GlobalOverlayProps`, `ExtensionCommand`,
  `ExtensionChord`, `ExtensionShortcut`, `ExtensionShortcutKey`, `defineWebExtension`, the panel contract
  (`PanelDeclaration`, `PanelChatAction`, `PanelRail`, `PanelBadge`, `PanelBadgeValue`,
  `PanelProps`, `PanelHost`,
  `PanelChatTarget`, `PanelChatAnchor`, `PanelToolCall`, `PanelHostScope`, `PanelScope`), and the pure argument/result readers from `toolHelpers` and
  `toolResultContent`.
- **Images are references.** `parseToolResultContent(result).images` returns `contracts`' `WireImage`s,
  in block order.
  - A host reference (`ref` plus optional `width`/`height`) is accepted when its `ref` lies under
    `IMAGES_ROUTE`.
  - An inline block is accepted when its `data` is non-empty.
  - Either kind must have one of `ACCEPTED_IMAGE_TYPES`.
  - Extension renderers never load image bytes themselves: the chat's common result layer renders every
    image (#1180).
- **Interactive tools.** A tool whose `execute` waits for the person's response is *interactive*. The
  contract is tool-agnostic on both sides and keyed by `toolCallId`; the host learns a tool's name only
  from the two declarations below:
  - server: `ServerExtension.interactiveTools?: Record<toolName, InteractiveTool>` names the tools whose
    calls wait, so the host can repair a call left dangling by a restart (it writes the pending marker,
    not an error) and derive needs-input from a transcript it is not live on.
    `InteractiveTool.describeResponse?(args, response)` returns the model-facing text for a response
    delivered **after a host restart** (the only path where the tool's own `execute` is gone); `undefined`
    or no hook ⇒ the host writes a generic preface plus the response as JSON. Live responses never pass
    through it: the tool formats its own result.
  - web: `ToolRegistrationOptions.interactive: true` asks the host to fill `ToolRenderProps.interaction`
    for that renderer; `dock: true` (meaningful only with `interactive`) also asks the chat to render a
    call the host awaits in its interaction dock beside the composer on the transcript side — above it in the
    oldest-first order, under the header's composer in newest first ([[submodule-web-chat]]) — rather than in
    the transcript. Docking
    is opt-in because only the extension knows its renderer can live in a height-capped panel.
  - **Pending marker.** A result whose `details` is `{ kind: "ack" }` on an interactive call means "the
    response is still pending": the host writes it on restart repair, and a tool returns it (with
    `terminate: true`) when `awaitToolResponse` resolves `deferred`. It is the one shape both sides read
    (`contracts`: `isToolResponsePending`); a tool must not use it for a real result.
- **Artifact tools.** `ServerExtension.artifactTools?: Record<toolName, ArtifactTool>` tells the host which
  files a successful call put in front of the person (`presented(args, details)`), which of them the
  person chose (`picked(args, details)`) and which the agent published as its deliverables
  (`published(args, details)`, [[module-ext-outputs]]), as raw path strings the host resolves. The host feeds them to
  its artifact index and never learns a tool's argument shape itself; a failed call counts for nothing.
- `ToolRegistrationOptions.composerSuggestions` (`ComposerSuggestionsReader`, `(args, result) =>
  readonly string[]`) marks a tool whose call carries **next messages for the user**. The reader is pure:
  it pulls the strings out of a call's arguments and result, distinct and best first (the chat keys chips
  by text and shows at most nine, one per key). When such a call ends a finished turn, the
  chat shows the strings as one-click chips beside the composer on the transcript side (above it in oldest
  first, under it in newest first). The decision of *when* is the chat's
  ([[submodule-web-chat]]). Like `interactive`, the host learns which tools qualify only from this
  declaration. First consumer: [[module-ext-next-steps]].
- `ToolRegistrationOptions.width` (`ToolWidth`) is `"column"` by default; `"content"` lets the chat grow
  the renderer's frame past its text column to the content's width, up to the pane, while the user fits
  chat to the pane. It is opt-in because only the extension knows its content reads better wide; the
  geometry is the chat's ([[submodule-web-chat]]).
- From API 1.1 the host supplies `ToolRenderProps.t` at every renderer entry point and to summaries:
  the same current translator a summary receives as its second argument. It follows language and override
  changes. The property is optional so 1.0 callers can still construct props. This exposes neither an
  extension catalog nor a stability promise for individual host keys.
- `ToolRenderProps.interaction` is optional. The host fills it for every renderer registered
  `interactive`. It carries:
  - `state`: a `response` (`unknown` — the response delivered outside the tool result after a host
    restart, or the final result's `details` when it is not the pending marker), plus `superseded`,
    `ended`, and `accepting` — whether the host is waiting for this call's response right now (a call the
    host is not waiting on, such as a same-name tool from another package, renders but cannot respond);
  - `respond(response)` — the value travels to the tool as is; the tool validates its shape;
  - the chat's `focusScope`, so the card claims attention focus once per chat mount, and
    `mayClaimFocus()`, bound to this call: false while it is the question a served composer-focus request
    (Mod+L) won over, so a remount never takes focus the user just asked for, while a later call still
    claims;
  - `prepareLayoutChange`, which keeps the reader's place when the card changes size;
  - `focusComposer()` and `focusTranscript()` — after a keyboard answer the composer, after a click this
    call's transcript row, focused without scrolling (the plan page focuses its live slot for both);
  - `landingChord` — the label of the key that lands on a waiting call's `[data-focus-claim]` (the resolved
    `region.next`, F6 by default), for "… to answer" copy;
  - `placement` (`ToolPlacement`) — `"dock"` for the live copy in the chat's interaction dock, `"stub"`
    for the transcript row while that copy is docked, absent anywhere else (the plan page, a call the
    chat does not dock);
  - `hostProtocol` — the connected host's protocol version, so a renderer can withhold an affordance an
    older host would not understand (the app's `supports*` gates, handed through tool-agnostically).

  Without it, a renderer shows the call read-only. `ToolRenderProps.interactionState` is the same `state`,
  also filled for a reader who may not respond (a viewer of a shared chat), so a card always shows how the
  call ended; where that is absent too, as in a subagent transcript, only `result` tells. The
  renderer stays props-driven: it never reaches the chat's contexts, store or transport. `state` and
  `respond` are the stable contract; the focus/layout members and `placement` are the chat's own services handed
  through and may change with the chat (a renderer must tolerate their absence). Its DOM-typed members
  are the reason the package's `lib` includes `DOM`; the package still never touches the DOM.
- `WebExtension` is `{ name, title?, description?, toolRenderers?, globalOverlay?, commands?, shortcuts?,
  panels? }`.
  Each tool-name entry carries a `renderer` and optional `ToolRegistrationOptions` under `options`;
  `toolRenderers` is optional because a web-only extension renders no tool. `title` / `description` are
  `MessageKey`s for the Settings row of an extension the server catalog lacks; `title` also names a
  bundled extension wherever the app shows it — its Settings → Extensions row (over the server's English
  `title`), its Settings → Keyboard area and cheatsheet section, and a pi package row it supersedes. `globalOverlay` is a
  `ComponentType<GlobalOverlayProps>` the host mounts once while the extension is enabled; its props are the
  host helpers an extension cannot import — `isTextEntry(target)`, `activeLayer()` (the topmost open modal
  dialog or menu, else the document), `platform`, and the command channel below — so the SDK stays
  independent of app integration. API 1.1 admits these contributions for installed packages under their
  manifest identity; older manifests still contribute tool renderers only ([[submodule-web-extensions]]).
- **Commands** are the extension's rebindable keybindings: `ExtensionCommand` is `{ id, title, scope?, chords }`,
  each `ExtensionChord` a physical `code`, a display `key` (a `KeyboardEvent.key`-style value, capped like a
  catalog key) and `mod` / `ctrl` / `alt` / `shift` (`mod` is ⌘ on Apple, Ctrl elsewhere). A chord with no
  modifier (a plain key) is allowed and fires only outside text entry; such a command may be rebound to
  another plain key. The host lists the commands in the cheatsheet and Settings → Keyboard, resolves them
  under the user's overrides and ThinkRail's own chords ([[submodule-web-keybindings]]), and delivers a
  matched command id to `GlobalOverlayProps.onCommand(listener)` (returns the unsubscribe) only while the
  extension is enabled — except a command a panel's `rail` names, which opens that panel instead. **`claimKeyboard(active)`** tells the host the overlay owns the keyboard: while a
  claim is held the host dispatches no app chord and no command, and the overlay handles every key itself,
  asking **`matchCommand(event)`** whether a key is one of its own commands under the effective bindings.
  An overlay's own key listener must act only while it holds the claim; that is what makes the host's and
  the overlay's listeners order-independent.
- **A command with a `scope` is local**: it acts only while focus is inside the extension's own element,
  which carries `data-key-scope="<scope>"` and matches through `@thinkrail/extension-sdk/ui/local-keys`
  (`useLocalKeys(scope, commands)` → `match(event)` gives the command id under the user's bindings,
  `caps` / `aria` show them); the host never delivers it through `onCommand`. Its id and scope must both
  start with `<extension name>.` (`ask-user-question.discuss` in `ask-user-question.card`) — the host
  drops any command, global or local, that does not, so an extension cannot shadow ThinkRail's commands
  or another element's keys. A local key may be a single plain letter, conflicts only with keys of its
  own scope, wins over a global chord inside its element (the host yields there; Settings → Keyboard
  warns), and is listed, rebound, exported (with its `scope`) and imported like any command. Navigation
  primitives (arrows, Enter, Esc, Tab, Space, Home/End, PgUp/PgDn, alone or with Shift) stay the
  element's own and are listed as `shortcuts`; a command's own primitive default (`Shift+Escape`) is
  allowed.
- `shortcuts` are display rows (`id`, `title` `MessageKey`, non-empty `keys` of `ExtensionShortcutKey` —
  the same fields as `ExtensionChord`) for keys the extension handles itself and the user cannot rebind
  (hint mode's in-mode keys); the cheatsheet lists them while the extension is enabled. `defineWebExtension` is a typed identity helper: it preserves the
  descriptor and its inferred keys without registration or default injection.
- **Panels are props-driven.** A `PanelDeclaration` is a `title` locale key, optional `keywords` (a
  locale key whose translated, space-separated words its entry points match too, so a user finds the
  panel by what it shows in their language), an icon, the `scopes` it opens from, optional entry points
  and a lazy `load()` of its component. **Entry points are declarations, not components**, and the shell
  offers each only while the panel is openable ([[submodule-web-shell]] § Extension panels):
  - `chatAction` (`PanelChatAction`) — the panel's tab opens *for a chat*: `params(chat)` maps the chat
    (a `PanelChatTarget` without `at`) to the panel's params, `menuLabel` is the item every chat menu
    shows (the chat's tab, the Chats list row, the recently closed list) and the optional `label` the link
    the chat's header shows beside its usage figures (the panel's `title` where absent). The optional
    `intent(chat)` is sent to the opened tab (`PanelHost.onIntent`): without it the tab is named after the
    chat; with it the tab keeps the panel's own title, since one tab (the same `params`) can serve every
    chat. Offered only for a chat that has a session file. A panel opens only in a center tab, never in a
    pane beside its chat (user decision 2026-11-30, [[module-ext-session-insights]] § Decisions: its one
    user opens one tab for every chat instead).
  - `rail` (`PanelRail`) — an icon (the panel's `icon`) in the left rail's top group, after the tools, in
    a workspace and on Project Home, named by the optional `label` (else `title`). Its optional `command` is the id of one of
    the extension's own **global** `commands`: that command's chord opens the panel where the icon would
    and never reaches the overlay, so it is listed and rebound in Settings → Keyboard, shown in the
    cheatsheet's extension section, on the icon's tooltip and on the panel's palette row like any command.
    A separate shortcut shape was rejected: the command already carries the title, the chords and the
    prefix rule.
  - `badge` (`PanelBadge`: `query`, `label`) — a count on the panel's rail icon and the chat header's
    link, for the project each would open it in (none for a chat without a project), drawn as a quiet
    footnote after the name. The host asks `query` of the extension's own server half with `{ projectId }`
    — when it first shows, on window focus, every minute while the page is visible and on `refreshBadge` —
    and reads a `PanelBadgeValue` (`count`), ignoring other fields; a malformed answer or a count of 0
    shows none. There is no tone: a severity colour was dropped (2026-12-04) because a coloured count on
    every entry point read as an alarm ([[module-ext-session-insights]] § Decisions). `label` is a plural key taking `{{count}}` ("3 findings to look at"), said after the
    entry point's name and in its tooltip. The query must be cheap: it runs without the panel open, on a
    timer. *Rejected:* a web-half callback computing the value, since the shell would run extension code
    outside a panel, and a server push, which needs a new protocol; a declared query keeps the count a
    read the host schedules ([[module-ext-session-insights]] § Decisions).
  - `wide: true` — the panel needs the width: the side and bottom panes are hidden once, when such a
    panel's tab opens, through the shell's hide-all action (the one the hide-all command restores from);
    focusing an already open tab leaves the panes alone, and switching tabs does not hide them again.

  The component receives `PanelProps { host, params }`
  (`params` a flat string map the tab persists) and never reaches host state. `PanelHost.query` calls
  `extension.query` for the panel's own extension only and rejects with the host's coded errors; an aborted
  signal rejects locally, since the wire has no cancel — the host still runs the query, so a cancelled
  write (an export) can still land. `openChat` navigates to a chat; with `at`
  (`PanelChatAnchor`: a display-projection `messageIndex` and `anchorText`, optionally a `toolCallId`,
  and `approximate` when it is the nearest shown ancestor) it reveals that place — the panel learns the
  anchor from its server half's `messageAnchor`, because the client transcript carries no pi entry ids.
  `openPanel(panel, params?, title?, intent?)` opens or focuses another panel of the same extension in
  `scope`'s workspace, the title naming the tab, and hands it `intent` (below). `renderToolCall(call)` draws a recorded tool call
  (`PanelToolCall`: id, name, arguments, a `{ content, details }` result, `done` / `error`) through the
  chat's registered renderer, without chat chrome or interaction. `openFile(workspaceId, path, line?)`
  opens a workspace file (a workspace-relative `path`, never a home path) in a center tab, at `line` when
  given, entering that workspace first when it is another one. `openArtifacts?()` reveals the Artifacts
  tool of `scope`'s workspace (where an extension's writes through `ensureArtifactsDir` appear); it is
  optional so a panel offers the action only on a host that has one. `refreshBadge?()` asks the badges of
  the extension's panels again now — every project's, since one change (a hidden finding) can touch
  several —, after the panel changed what they count; optional for an older host. `scope` is the workspace whose view
  holds the tab. `hostProtocol` and `hostApiVersion` (the server half's declared `apiVersion`) let a
  panel degrade against an older host or server half.
- **View state and intents.** `viewState` is the JSON-like value the panel last saved for this tab
  through `saveViewState(state)`, read as the panel mounts (`undefined` the first time), so a tab brought
  back after another one showed — which remounts it — or after a reload restores its section, mode, folds
  or scroll. The host keeps one value per tab and persists it with the window's layout while it
  serializes to at most 16 Ki characters (a larger one lasts for the page only); a panel saves whenever
  its view changes (saving re-renders nothing), reads `viewState` only to initialize, and reads it field
  by field, since a value an older build of the panel saved survives an update. `onIntent(listener)` hands
  the panel the intents sent to this tab — by another tab's `openPanel` or a chat action —, first those
  pending since it was asked to open, then each new one, and returns the unsubscribe. An intent is a
  one-off request (show this session, jump to that call), never part of the tab's identity, its params
  or the persisted layout. *Rejected:* non-identity tab params, which would blur what a tab is and leak
  into the persisted layout. All three members are optional so a panel tolerates an older host.
- `./server` exposes `ServerExtension` and `defineServerExtension`, with pi `ExtensionFactory` types
  only. Descriptors carry `name` (the identity — the Settings on/off switch and `disabledExtensions` key
  on it), optional display copy `title` / `description` for the Settings catalog, `extensions`, optional
  `sessionExtensions`, optional `interactiveTools`, optional `artifactTools`, optional `settings` (declared per-extension settings —
  today only `{ type: "boolean", default, title?, description? }`; the values live in the host's config
  keyed by extension name; a built-in's Settings copy is the app's locale keys, an installed extension's
  is its own untranslated `title` / `description`, carried through the catalog), optional `childExtensions`, optional
  `skillPackages` specifiers and optional `supersedesPackages` (npm names of vanilla pi packages whose
  extensions the host leaves out of its sessions while this extension is on — a user's vanilla install of
  the same capability), plus optional `apiVersion` and `queries`. `queries` (with its `apiVersion`) and
  `supersedesPackages` require API 1.1 for installed descriptors. Only a directly depended-on vanilla
  package can be superseded, never another ThinkRail extension. The identity
  helper preserves factories, order and optional-field absence; loading and skill resolution remain host
  responsibilities.
- `queries(host: ExtensionHostServices)` returns `ExtensionQuery` methods by name — queries (reads, and
  writes only to the extension's own data folder or the workspace's Artifacts); the contract
  is in [[module-thinkrail-extensions]] § Shape. **A table lives while its extension is on**: `signal`
  (`AbortSignal`) aborts when the user switches the extension off, and the host drops the table then —
  the first query after a switch back on calls `queries` again with fresh services. On abort a table
  stops its background work at its next yield, writes nothing more, clears its timers and lets go of what
  it holds; a query in flight rejects, and one that would still write (an
  export, a saved document) rejects with the signal's reason instead. A signal was chosen over a `dispose()`
  the table would return: the return shape stays a plain method map, and the one signal reaches every
  owner inside the table (an index, a builder, a timer). Replacement and removal abort the old table
  and reject outstanding calls even if their handler ignores cancellation. Individual panel cancellation
  remains local; it does not abort the table.
  **`ExtensionHostServices`** supplies `signal`, extension-scoped `dataDir`, `log`, and workspace artifact
  provisioning. With `history: true` only, `history` adds the read-only `ExtensionHistory` adapter:
  `sessionsRoot()` (pi's default sessions root, read live), `sessionScope(scope)` (an
  `ExtensionSessionView`: the open projects with their workspaces, and `locate(cwd)` placing a session
  cwd in an open or removed workspace or none, `null` when hidden or out of scope), `childTranscriptDirs`
  (the existing delegation directories of a parent session), `sessionStatus` (live, plus the last
  persisted run outcome) and `messageAnchor(sessionFile, entryId)` (`ExtensionMessageAnchor`: where an
  entry shows in the host's chat — its display-projection index and anchor text, plus `toolCallId` for a
  message without text (a tool result, a tool-call-only assistant message) — or its nearest shown
  ancestor with `exact: false`; `null` for a file outside `sessionsRoot()`) and `contextWindow(provider,
  model)` (a model's context window from the host's model catalog with its overrides, `null` when unknown)
  and `turnReceipts(sessionId)` (`ExtensionTurnReceipt[]`: the run change sets the host recorded for that
  session, oldest first — start, settle and each changed path, workspace-relative as git reports it, with
  its status and line counts; empty when it kept none) and `turnTree(sessionId, startedAt, limits)`
  (`ExtensionTurnTree`: the workspace as that receipt's run left it — its recorded tree's regular files as
  `ExtensionTreeFile`s, worktree-relative paths and bytes —, `tooLarge` with the counts past `limits`,
  `null` when the host no longer has the tree; capped at 400 files and 20 MiB). The separate `ensureArtifactsDir(workspaceId)`
  (`ExtensionArtifactsDir`: an open workspace's artifacts folder, absolute and worktree-relative,
  recreated with its self-ignoring `.gitignore` when missing — the session-level `workspaceFiles` rule,
  addressed by workspace id since queries have no session; `null` for a workspace that is not open).
  A service is added with the consumer that needs it.
- `sessionExtensions(session: ExtensionSessionServices) => ExtensionFactory[]` is how an extension uses
  per-session state the host owns: the host calls it once per parent session with that session's
  services: `setting(key)` (the extension's own declared setting, read inside a factory body so a pi
  reload sees a changed value), `workspaceFiles` (`check(path, cwd)` — the host's rule for which workspace
  files the UI may show — `checkArtifacts(paths, cwd)` — the artifact index's own rule for which files the
  Artifacts tool lists, answering each path in order with the worktree-relative name it lists the file
  under or why not (`ArtifactCheck`), one batch so the host walks the folder once — `scratchDir`, the gitignored directory for mockups, and `artifactsDir`, the
  gitignored folder the Artifacts tool shows, where an extension saves what it produces for the user;
  both are worktree-relative with a trailing `/`, and empty where there is no workspace — and
  `ensureArtifactsDir(cwd)`, which an extension calls before writing there: it recreates the folder with
  its self-ignoring `.gitignore` if something removed it, so a save never leaves files git would stage), and the
  interactive-tool
  mailbox:
  - `expectToolResponse(toolCallId)` announces a call the extension will execute and await, from its
    `message_end` hook, before pi runs it. The host tracks only announced calls, so a switched-off
    extension or a same-name tool from another package never becomes a host-tracked interaction.
  - `awaitToolResponse(toolCallId, signal)` resolves a `ToolResponse`: `{kind: "response", value}`,
    `{kind: "deferred"}` or `{kind: "abandoned"}`.
- `./installed` is the installed-extension contract the two runtimes read — kept off `./web` so that
  `./web` stays the built-ins' contract: an installed web half receives only the allow-listed part of
  it, as `@thinkrail/extension-sdk/web` (below). It has no dependencies, is browser-safe, and only `apps/web/src/extensions` and
  `packages/server/src/extensions/installed` may import it (boundary-checked). It holds the canonical:
  - `EXTENSION_API_VERSION` (`"1.1"`), `EXTENSION_HOST_OBJECT` (`"__thinkrailExtensionHost"`) and
    `SHARED_SPECIFIERS` / `SharedSpecifier` (extension API v1's shared modules, in order). The published
    SDK keeps a runtime copy of the three, which its `tools/shared.test.ts` compares with these.
  - `SHARED_MODULE_EXPORTS` / `SharedExportName<S>` (`src/sharedModules.ts`) — **the allow-list that is
    extension API v1**: for each shared specifier, the exact value export names an installed web half
    may use, sorted. It is the one canonical list: the app's host object exposes only these names
    ([[submodule-web-extensions]]), and the SDK's export manifest, runtime stubs and declarations are
    generated from or type-checked against it ([[module-extension-sdk]]). Nothing
    exported by `@thinkrail/ui/*`, `./web` or `@thinkrail/resource-renderers` becomes API by being
    exported; adding a name here is an API minor, removing or changing one an API major, and each
    `EXTENSION_API_VERSION` is frozen by a committed snapshot of the list and the SDK's declarations
    ([[module-extension-sdk]] § Frozen API snapshots). What it holds and why is
    [[module-thinkrail-extensions]] § Installed extensions.
  - The manifest reader (`src/manifest.ts`; the manifest is [[module-thinkrail-extensions]] § Installed
    extensions): `EXTENSION_KEYWORD`, `EXTENSION_MANIFEST_KEY` (`thinkrail`), `hasExtensionManifest` (the
    kind rule: the key is present at all), `parseExtensionManifest(packageJson, { reservedNames? })` →
    `{ ok, manifest }` or `{ ok: false, error }`, `normalizeManifestPath`, `extensionApiMismatch(api,
    host?)` (the reason an extension does not load, or `undefined`) and `isExtensionApiCompatible` (the
    same major and a minor that is not newer, compared numerically). The rules: a valid npm `name` not
    among `reservedNames`; `api` is digits `.` digits; at least one of `server` / `web`; `styles` only
    with `web`; every path relative and inside the package — no leading `/`, no `\`, NUL, URL scheme or
    drive letter, no `..` segment at all — returned normalised without `./`; `server` names a
    `.ts`/`.mts`/`.cts`/`.js`/`.mjs`/`.cjs` file, `web` a `.js`/`.mjs` and `styles` a `.css` one;
    `title` / `image` non-empty strings, trimmed (`image` is not checked further: it stays valid, but nothing
    shows it — [[module-thinkrail-extensions]] § Catalog); `version`, `description` and `author` (a
    string or `{ name }`) are the package's own fields.
  - `src/manifestCases.json`, the one table of manifest cases with their verdicts. This package's tests,
    the SDK's `tools/` tests (expecting each valid case whose `api` is not its own to fail, its one
    stricter rule) and the website's tests (reading the file by relative path, since it may not import
    app packages) all run it, so the SDK's and the website's copies of the rules cannot drift.
- The root is browser-safe and exposes only the web contract; it never re-exports the server half.
- Workspace dependencies are `contracts` (types, now also `HistoryScope`, `SessionCompletion` and
  `Workspace` for the host services) and, type-only, `@thinkrail/locales`' `MessageKey` and
  `@thinkrail/locales/react`'s `Translator`.
  React and pi are type-only contract dependencies; there are no React components, registry, DOM access,
  host imports, or pi runtime values.
- `ToolSummary` is `(props, t) => string`: the host passes the render-time `Translator` from `useT()`
  (`getToolSummary(t, name, props)`), so a collapsed card or routine row recomputes its summary on a
  language change; a summary translates only through that `t`, never the global translator
  (`check:i18n` flags a `summary` that reads it — [[module-locales]]).

Canonical tool-result parsing remains shared by renderer text extraction and the host's common image
layer: accept only well-formed supported image blocks, preserve text-block order, and fall back to
readable values for noncanonical results. Props-driven renderers receive optional file navigation from
the host, never acquire it from a store or transport. Extension composition rules live in
[[module-thinkrail-extensions]].

## Verification

Package tests exercise descriptors through their public entries, pure argument/result helpers, the
shared manifest cases and browser bundling of the root, `./web` and `./installed`. Browser bundles
permit only contracts at runtime (`./installed` nothing at all) and reject React, pi, host and server
imports; `./server` separately verifies its pi dependency is erased and that it exports only
`defineServerExtension`.
The app's registry and common-image-layer tests retain coverage of the host-owned rendering behavior.
