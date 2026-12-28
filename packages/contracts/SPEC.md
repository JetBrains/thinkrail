---
id: module-contracts
type: module-design
status: active
title: Wire contracts
parent: architecture
depends-on: []
references: [central-integration, module-pi-background-commands]
tags: [wire]
---

## Responsibility

The browser↔host wire spine: the single source of truth for the protocol. Types plus a small
dependency-free runtime: the WS method/channel constants, protocol/feature versions, the small config
default, narrow cross-ring guards, the quit-confirmation rule both clients drive, and the search matcher
the palette ranks with — kept here so host-side search can rank with the same copy. The one package
`apps/web` may depend on—which is what lets the UI ship independently of the host.

## Boundary

- **Owns:** the wire — entity types, the `pi` event/message types (re-exported), the WS method & channel
  registries, and the protocol version. Including **`WsErrorCode`** — the closed set of failures the *host
  names* (`WsResponse.errorCode`, today `UNKNOWN_COMMIT`, `PUSH_AUTH_FAILED`,
  `NOT_GIT`, `ALREADY_OPEN` and `PROJECT_BOOTSTRAPPING` (the three `project.open` refusals: a folder that is
  not a repository, a folder already owned by a workspace, and a folder another request is still
  bootstrapping into a repository — an expected, transient refusal Error Tracking must not count as a bug),
  `PROJECT_CLONE_INVALID`, `PROJECT_CLONE_FAILED`, and `PROJECT_CLONE_CLEANUP_FAILED` (input
  correction, Git failure, and incomplete cleanup requiring filesystem intervention),
  `CHATS_CONTAINER` / `CHAT_WORKSPACE` / `NOT_A_CHAT` /
  `CHATS_STORE_UNAVAILABLE` (a repository door asked of the Chats container or a chat without a project,
  a chat method asked of something else, and the chats store unavailable — names the retry), and the three
  ways a chat refuses to start something, which a client must not confuse: **`CHAT_HAS_SESSION`** (a second
  conversation asked of a chat — the client starts a new chat instead), **`CHAT_DELETING`** (a delete of
  this chat is running — wait for its `workspace.removed`, never start a sibling) and
  **`CHAT_DELETION_PENDING`** (a delete did not finish — offer Retry, nothing else),
  **`WORKSPACE_REMOVING`** (a prompt, steer, follow-up or terminal write reached a workspace whose checkout
  a `workspace.removeSettled` has staged — refused before dispatch, never queued, so the composer takes a
  message back and a terminal says input is paused; input is accepted again if the removal restores the
  checkout),
  `CONTINUATION_UNKNOWN` (`chat.continuationStatus` for an operation the host neither holds nor linked —
  a restart lost it mid-flight; the card offers Retry), `CONTINUATION_IN_FLIGHT` (`chat.continue` for
  another project while the chat is already being continued — the first gesture is never silently
  joined by a different choice), `COPY_TOO_LARGE` (a Files tree folder paste with more entries than the host copies — nothing was written; the client words it), `ENTRY_CHANGED` (an entry a Files tree paste or a trash claim was acting on was replaced, moved out of the worktree or turned into a link mid-operation — the host stopped instead of following it; a paste keeps what it already wrote, a delete or a whole-file revert left the entry in place; the client words it), `TEXT_SEARCH_TIMEOUT` / `TEXT_SEARCH_FAILED` (a text search git could not
  finish in its budget, or could not run — the host's logged classifier; the client only sees the search
  end `failed`), `SERVER_FALLBACK_NOT_USED` / `SERVER_FALLBACK_STILL_ON`
  (`session.disableServerFallback`, v126 `SERVER_FALLBACK_PROTOCOL_VERSION`: the chat has no failed
  request, or the failed request's model declares no Anthropic server-side fallback, so there is nothing
  to turn off and a plain retry is the answer; or pi did not apply the written override — e.g. it
  rejected `models.json` — so a retry would fail the same way), `RESOURCE_UNAVAILABLE`, and `SUBAGENT_TRANSCRIPT_NOT_FOUND` — the latter is
  `subagent.getTranscript`'s **permanent** miss, the
  signal that stops the transcript pane's polling. A known child whose first transcript file is not
  written yet instead returns empty messages with its current status, so a live run remains pollable;
  transport blips stay plain-`error` transients worth retrying — and the four `change.*` outcomes a
  reviewer's UI must distinguish:
  **`STALE_VIEW`** (an `expect` hash no longer matches what the host reads → re-read the diff and
  re-offer), **`SCOPE_IMMUTABLE`** (the scope's modified side is a commit, so nothing in the worktree is
  being described), **`RANGE_INVALID`** (a span lies outside the side it names, or a range revert was
  asked of a byte-only resource), **`RECEIPT_UNKNOWN`** (an undo of a receipt the host no longer
  holds — the ring is 20 deep and dies with the process), and **`UNSUPPORTED_CHANGE`** (the selected
  change is a symlink or mode-only mutation that this byte-oriented write path deliberately refuses), plus
  the four `feedback.survey.submit` refusals `SURVEY_INVALID`, `SURVEY_UNAVAILABLE`, `SURVEY_CHANGED` and
  `SURVEY_NOT_SENT`, and `fonts.installed`'s `INSTALLED_FONTS_UNAVAILABLE`: the host's OS font service could
  not be read, a failure analytics tells apart from a lost connection while the font picker offers Retry for
  either; the two `extension.query` refusals **`EXTENSION_DISABLED`** (the user switched the extension
  off — its panel shows the off placeholder) and **`UNKNOWN_EXTENSION_QUERY`** (no such extension or method
  on this host, or a malformed request); and the closed `SPEECH_ERROR_CODES` (§ Voice input), each naming
  a voice state the UI words differently), so a client can react to one specific failure
  instead of pattern-matching an error message. A failure earns a code only when a client behaves differently
  for it or Error Tracking must tell it apart (it never sees `message`). Two codes exist for the latter:
  **`REQUEST_REPLAY_OVERFLOW`** — the host's replay namespace for this page is full
  ([[submodule-server-host]]), and the page treats it as an ordinary retryable failure — and **`GIT_TIMEOUT`**
  — a sync git killed at its deadline ([[submodule-server-git]]); an older client wraps it like any unknown
  code, so it needs no protocol bump. One code is only ever logged by the host, never sent:
  **`SPEECH_MODEL_ALIAS_FAILED`**, no ASCII alias could be made for a non-ASCII Windows speech model path
  ([[submodule-server-speech]]), which Error Tracking must tell apart from the engine failure that follows.
  It stays out of the closed `SPEECH_ERROR_CODES`, which the UI words. One code is named by the client
  and never sent by the host: **`FRAME_TOO_LARGE`**, a request refused before sending because its frame exceeds `WS_MAX_FRAME_BYTES`
  (below) — the composer hands that prompt back to its draft instead of losing it.
  **`EXTENSION_UI_UNSUPPORTED`** is also used locally: the host's in-process extension UI rejects
  `custom()` with this code so an extension can choose a supported dialog instead of treating absent
  terminal UI as user cancellation. It adds no WS method, payload or capability; an uncaught extension
  error still follows pi's existing notification path.
  Everything else stays a plain `error` string. Expected method-specific outcomes remain typed method
  results rather than generic WS failures; no current-layout protocol exists.
  **`WsResponse.errorDetail`** (`WsErrorDetail`: a kebab-case `reason` plus optional string/number
  `params`) sits beside `errorCode` so a client can word a host failure in its own language; `error`
  keeps the host's English as the fallback. It exists only for host-owned validation the user fixes by
  changing input, never adds a `WsErrorCode`, and `WsErrorReasons` closes the reasons per code
  (`WsErrorDetailFor<C>` is what `CodedError` accepts): today every `PROJECT_CLONE_INVALID` and the
  host-worded `PROJECT_CLONE_FAILED` messages of `projects/clone.ts`, and `NOT_GIT`'s `not-repository`.
  Raw Git, agent, tool and provider text is never given a reason and shows verbatim (the
  `PROJECT_CLONE_FAILED` "Git clone failed: …" carries none). Params are display data and never reach
  analytics. The field is optional both ways — an older client ignores it and an older host never sends
  it — so it needs no protocol bump.
- **Public surface (`index.ts`):** `export type *` of `piProtocol` + `domain` + `nativeClient`
  (`NativeUpdateState` / `NativeUpdateBridge`, `NativeWindowState` / `NativeWindowControlsBridge`,
  `NativeQuitHint` / `NativeCommand` / `NativeShortcutsBridge`, and
  `NativeNotificationInput` / `NativeNotificationBridge`, `NativePageZoomAction` /
  `NativePageZoomRequestSource` / `NativePageZoomSource` / `NativePageZoomBridge`,
  `NativeClipboardContent` / `NativeClipboardFile` / `NativeClipboardBridge`, and `NativeMenuBridge`
  (translated native menu labels), the optional shell-local desktop capabilities); `attachments` (§ Chat
  attachments);
  `QUIT_CONFIRMATION` + **`createQuitConfirmation`** + `QuitConfirmationDependencies` from `quitConfirmation`;
  **`matchFields`** + `parseMatchTerms` + `foldMatchText` + `MATCH_TIER` and the `Match*` types from
  `match` (the one search matcher: fixed tiers exact > prefix > word start/camel hump/acronym > substring >
  bounded subsequence of at least three characters > `content` for a body or message match, every term
  required, a quoted `MatchTerm` (`literal`) matched contiguously only, the ranges always indexing the
  original text, a secondary field never above substring and, at an equal tier, never chosen over a primary
  one, path fields matched on the basename first, field-keyed highlight ranges — the browser's palette and
  the host's search providers rank with this one copy so their tiers cannot drift). **One fold for every
  script:** case folded, and marks U+0300–U+036F ignored after any letter (é = e, ё = е, ά = α; й = и is
  accepted), every other mark significant (が ≠ か); a text and a query fold alike in either Unicode spelling
  — a letter and its following marks fold together as `NFC(strip(NFD(cluster)))`, so a decomposed が, a
  reordered mark run or a Hangul jamo sequence meets its precomposed twin. A match never starts inside such
  a cluster or splits a surrogate pair; it may end on a letter whose marks the text continues with (typing
  `क` finds `किताब`, `ก` finds `กิน` — the vowel sign is typed after the consonant), every mark the query
  holds must match, and a highlight always covers whole clusters; acronym and subsequence matches compare
  whole clusters, a typed one matching a text cluster it begins. A word start looks past marks to its
  base letter. The fold is linear in the text
  (memoized per code point and cluster). `foldMatchText` is that fold as plain text, for a prefilter that
  must never drop what the matcher would accept; **`prepareContent`** + **`matchContent`** (every folded term
  a substring of the whole text → raw ranges and the first) + **`contentRanges`** (the terms present, for a
  highlight) are the `content` tier's rule, shared by the host's body and message providers and the
  browser's re-match of a stale content row; **`searchHitFields`** (`SearchFieldSource`) names the fields
  each hit kind is matched on — a file's path, a spec's title / id / path, a plan's or transcript's title — for
  the providers and the browser alike); the value
  re-exports
  `DEFAULT_CONFIG`, `DEFAULT_WORKSPACE_NAME` (the host's name for a project's default workspace; clients
  word it in their language until it is renamed), `SYSTEM_LOCALE_PREFERENCE` + **`isLocalePreference(value)`** (`"system"` or a canonical
  BCP-47 tag — the `AppConfig.locale` contract; local language file shapes are `LocalLocalesSnapshot` /
  `LocalLocaleFile` with closed error codes, served by `locales.list` from `LOCALES_PROTOCOL_VERSION`, v89;
  user theme files are `UserThemesSnapshot` / `UserThemeFile`, served by `themes.list` from
  `USER_THEMES_PROTOCOL_VERSION`, v92, with each ok file's `manifest` deliberately `unknown` because the
  theme schema is owned by [[submodule-web-themes]]),
  the font settings — `FONT_ROLES`, `FontFamilyRef` (a bundled face named by its role, or a family name),
  `FontChoice` (family or `null` for the role's default, plus ≤ `FONT_FALLBACKS_MAX` distinct fallbacks),
  `CODE_FONT_SIZE` (with the editor's `editorDelta`), `TERMINAL_FONT_SIZE`, `FONT_WEIGHT_OFFSET`, and the
  guards `isFontFamilyName`
  (no CSS delimiters or control characters, ≤ `FONT_FAMILY_NAME_MAX_LENGTH`), `isFontFamilyRef`, `isFontRole`,
  `isFontChoice`, `isCodeFontSize`, `isTerminalFontSize`, `isFontWeightOffset`, `fontFamilyRefKey`, `FontSettings` +
  `normalizeFontSettings`, and `hasControlCharacter` (shared with the host's font file-name rule) — and user font files as
  `UserFontsSnapshot` / `UserFontFile` (closed error codes, guarded by `isUserFontFile`) plus
  `InstalledFontsResult`, served by `fonts.list` /
  `fonts.installed` from `FONTS_PROTOCOL_VERSION`, v102, with `USER_FONTS_ROUTE`, `USER_FONT_UPLOAD_HEADER` and
  `USER_FONT_EXTENSIONS` naming the host's `/fonts/` route and its upload guard,
  **`WORKSPACE_VIEW_ROUTE`** (`/view/`) naming the host's browser view of a workspace file, served from
  **`BROWSER_VIEW_PROTOCOL_VERSION`** (v122; the UI offers "Open in browser" only from it, and the desktop
  routes same-origin URLs under it to the OS),
  `THEME_MODES`, `isThemeMode`, `isSystemThemePair`, `normalizeThemePreference`,
  `parsePiPackageInput` (§ pi packages),
  **`isValidTemplateName(name)`** (the one prompt-template name rule — the host's traversal gate in
  [[submodule-server-templates]] and the web template editor's inline check call this same function) +
  **`isWindowsDeviceName(name)`** (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9` and the
  `¹²³` variants, any case, alone or before spaces or an extension, as Windows 10 reads `NUL .md` as `NUL`;
  also the clone destination's device-name check),
  `JBCENTRAL_QUOTA_REFRESH_SECONDS`, `isJbcentralQuotaRefreshSeconds`, `isJbcentralConnected`,
  `SESSION_RENAME_PROTOCOL_VERSION`, `SESSION_TITLE_MAX_LENGTH`, `normalizeSessionTitle`,
  `FIRST_PROMPT_MAX_LENGTH` + **`firstPromptHead(text)`** + **`firstPromptOfTexts(texts)`** +
  **`clampToCodePoints(text, maxUnits)`** (the one shared reading of a chat's first prompt for the
  unnamed-chat label: the first user text that is not a control message and has a head; a head is the first
  non-blank line, whitespace collapsed, clamped to 200 UTF-16 units without splitting a surrogate pair; a
  leading skill block *or* the `/skill:<name> <request>` command it expands from reads as the request, else
  `/skill:<name>`; a first line that is one lowercase tag alone (a package header such as `<review …>`) or
  no text has no head and the next user text is tried — a prompt that merely starts with `<Button>` keeps
  its head; only the first 800 units of a line are normalized —
  host and client call the same functions over their user texts so the label never jumps),
  **`isKeybindingChord(value)`** + `isKeybindingOverrides` + `isModifierKeyCode` + `KEYBINDING_MODIFIERS`
  (`keybindingChord`: the one chord shape — modifiers in the order `Mod`, `Ctrl`, `Alt`, `Shift`, each at
  most once, then a `KeyboardEvent.code` that is not a modifier key, joined by `+`, e.g. `Mod+Alt+KeyS`;
  the host validates `AppConfig.keybindings` with it and the web's grammar parses with it), the types
  `KeybindingOverrides` / `KeybindingModifier`,
  `LINE_WIDTH_COLUMNS` + **`isLineWidth(value)`** (the shared 40–240 integer contract for synchronized
  chat/file wrap columns), `MAX_HISTORY_LIMIT`, `MAX_HISTORY_QUERY_LENGTH`, `TODO_NUDGE_PREFIX` +
  **`isControlMessage(text)`** (the one shared reading of that marker — the client hides such sends on
  hydrate, the host skips them in the history index and does not count them as `message_sent`; both
  sides agree here rather than each re-deriving `startsWith`) + **`isRetriedAttempt(messages, index)`**
  (the one shared reading of pi's persisted-but-superseded auto-retry attempts — the client's hydration
  hides their turns, the host's history indexer skips their text; both consume the index slot so jump
  anchors stay aligned) from `domain`. **`confirmedEditPath(details)`** reads pi's successful edit
  result for host attribution and client navigation. Only matching single-file unified patch headers
  followed by a hunk identify a spelling; preserve spaces, reject ambiguous headers and control
  characters. This is not permission to open a path: each caller retains its containment checks.
  **`isTranscriptMessageRole(role)`**
  and **`isSessionWorking(state)`** (running or idle on background work — the one working test every
  badge and glance uses) + **`isSessionActivelyWorking(state)`** (activity stamping)
  from `piProtocol`. Host and web use **`blocksWorkspaceSettle(state)`**: active work or the optional
  v148 `settleBusy: true` for compaction or input admission. This temporary veto alone produces neither a
  running badge nor a durable workspace activity stamp; absent means false. The optional `subagentOwner`
  (additive, no version gate; live chats only) names the user's package or extension that provides the
  chat's sub-agent tools instead of ThinkRail. Background work and extension dialogs (even idle command prompts) always block
  Settle. A running session blocks it unless the host
  reports `needsInput.kind: "tool-response"` with `blocksTurn: true` (actually waiting and the only
  executing tool). An announced question, a parallel wait or a `dialog` cannot prove the turn is paused.
  `isTranscriptMessageRole` is the one definition of which roles a transcript carries: the host filters
  `session.getMessages` by it *and* `history` counts `messageIndex` by it, so two copies differing by a role
  would silently shift every later jump anchor. `export *` (value) of `wsProtocol`
  (`WS_METHODS`, `WS_CHANNELS`, the typed maps, `PROTOCOL_VERSION`, `WS_MAX_FRAME_BYTES`, and
  feature-introduction versions).
- **Allowed deps:** none at runtime. **Type-only** devDeps on `@earendil-works/pi-ai` +
  `@earendil-works/pi-agent-core`, imported **from their package roots** (type-only → erased at build).
- **Deployment obligation:** wire contracts describe host behavior and compatibility, never the launcher
  or deployment that supplies it. A feature's wire shape is shared by browser, desktop, and future clients.
  Separate type-only native client capabilities describe an optional shell-local bridge, not host WS
  methods: `NativeUpdateState` and `NativeUpdateBridge` carry update presentation and explicit local
  actions; `NativeWindowState` and `NativeWindowControlsBridge` carry the maximized/fullscreen snapshot and
  the minimize / toggle-maximize / close actions a frameless native window delegates to HTML controls;
  `NativeQuitHint`, `NativeCommand`, and `NativeShortcutsBridge` push the confirmed-quit hint and forwarded
  native menu commands, and offer `quit()` for a client that confirms the quit gesture itself;
  `NativeNotificationInput` and `NativeNotificationBridge` carry `show({ title, subtitle?, body,
  silent? })` (fire-and-forget OS notification, no callback or id) and an optional `isWindowFocused()`
  that reports OS-level window focus (true even when DevTools has renderer focus);
  `NativePageZoomAction` and `NativePageZoomBridge` carry `request("in" | "out" | "reset", source?)`, a
  fire-and-forget step of the native page zoom, plus `current()` and `subscribe` for the zoom the native
  side applied. The
  same web bundle discovers these capabilities without importing a native SDK. An optional
  `HostUpdateNotice` carries a closed CLI-host update lifecycle; protocol-gated `host.update` is an empty
  request that can start only the launcher's pre-bound updater. The browser never supplies a command, path,
  channel, version, URL, restart, or feed authority.
- **Forbidden:** any *value* import of a `pi` package; **any** import (even `type`) of
  `@earendil-works/pi-coding-agent` (pulls `node:fs`); the pi-ai **provider / API subpaths**
  (`/providers/*`, `/api/*`, `/bedrock-provider`, … — they statically load the Node provider SDKs); and
  importing `server` / `shared` / `web`.

## Subagent catalog (v127)

`SUBAGENT_CATALOG_PROTOCOL_VERSION` (127) gates `subagent.list`, `subagent.setEnabled` and writes of
`AppConfig.disabledSubagents` (default `[]`); the client checks it. `subagent.list({ workspaceId? })`
returns `SubagentCatalogEntry[]` — `name`, `description`, `source` (`builtin` | `personal` | `project`),
optional `model` and `thinking`, from v149 (`SUBAGENT_CAPABILITIES_PROTOCOL_VERSION`) the definition's
capability defaults before any ceiling lowers them — `relation` (`SubagentRelation`, or `"auto"` from
v151), `access`, `spawnDepth`, `backgroundCommands` — and from v151 (`SUBAGENT_PRESETS_PROTOCOL_VERSION`)
the optional preset policy `modelTier` (`"fast" | "strongest"`), `modelVendor` (`"other"`),
`maxPerRequest` and `relations` (the relations a call may choose), from v152 `modelInvocable: false` for a
user-only agent, and from v153 `maxTurns` / `maxMinutes` (the definition's budget before any ceiling) —
disabled entries included, never a prompt body or path; it takes no cwd
([[submodule-server-host]] derives project admission). `subagent.setEnabled({ name, enabled })` returns
`Ack` and changes only that name ([[submodule-server-settings]]); the result converges through
`settings.changed`, with no new channel. Enforcement: [[module-pi-subagents]].

## Agent editor (v157)

`SUBAGENT_EDITOR_PROTOCOL_VERSION` (157) gates the Settings › Agents editor; `subagent.list` stays for older
clients and the composer. **`SubagentDraft`** is a definition as edited — `name`, `description`,
`systemPrompt` (the body) and every optional frontmatter key in camelCase (`tools`, `model`, `modelTier`,
`modelVendor`, `thinking`, `relation`, `relations`, `access`, `ask` — a **`SubagentAsk`** —, `spawnDepth`,
`spawnAgents`, `backgroundCommands`, `maxTurns`, `maxMinutes`, `maxPerRequest`, `modelInvocable`, `report`,
`inheritProjectContext`, `skills`, `extensions`); **`isSubagentName`** is the rule for a new or renamed
agent's name. A **`SubagentProblem`** (`code` — a `SubagentProblemCode` —, optional `key` / `value`, and the
host's English `message`) is a value a definition cannot load with or ignores; the client words it by code.

- `subagent.definitions({workspaceId?}) → SubagentDefinitions` — every definition (built-ins first, then
  personal and project files, shadowed and invalid ones included) as **`SubagentDefinitionEntry`**: the
  catalog entry plus `path` (absent for a built-in), `status` (**`SubagentDefinitionStatus`** `active` |
  `shadowed` | `invalid` | `untrusted`), `shadowedBy` and `problems`; with `personalDir`, the workspace's
  `projectDir` and `projectTrusted`.
- `subagent.get({workspaceId?, name? | path?}) → SubagentDefinitionFile` — a built-in by name (no path or
  version) or a file by path: `source`, `path`, `draft` when it loads, `version` (SHA-256) and problems.
- `subagent.inspect({workspaceId?, draft, path?}) → SubagentInspection` — the draft's problems as it would
  be saved over `path`, and while it loads a **`SubagentPreview`**: the effective relation, access, ask,
  spawn depth and agents, background commands and budget a chat would start it with, `lowered` (each
  `SubagentLimitField` the ceiling lowered, from → to), the derived `tools` (absent = the defaults), the
  **`SubagentPreviewModel`** (`pinned` with the resolved `SubagentModelRef` or `missing` / `ambiguous`,
  `tier` with the model and the vendor note, or `parent`), `thinking` and whether `peers` may start it.
- `subagent.save({workspaceId?, scope, draft, path?, expectedVersion?}) → {path, version, problems}` —
  creates `<name>.md` in the scope's folder without `path`, else rewrites that file (renaming it when the
  name changed). Errors: **`AGENT_EXISTS`** (a file of that name, a built-in's name, or a project agent under
  a personal name), **`AGENT_CHANGED_ON_DISK`** (the file is not the `expectedVersion` or is gone),
  **`AGENT_INVALID`** (a malformed draft, a bad name, a value that would not read back, over 256 KiB) and
  **`AGENT_PATH_UNSAFE`** (outside the agent folders or through a link).
- `subagent.delete({workspaceId?, path, expectedVersion?}) → Ack`, with the same errors.
- `subagent.generate({workspaceId?, description}) → {draft?, problems}` — an unsaved draft from one model
  call; an error when no draft came back.
- `subagent.starters({workspaceId?}) → SubagentStarters` — `templates` (drafts) and `imports`
  (**`SubagentImportCandidate`**: the Claude Code file's `path`, `origin`, the translated `draft`, what is
  `dropped` with a reason, and problems).
- `subagent.reveal({path?}) → Ack` — the personal folder or one of its files; project files open in a tab.

## Isolated subagents (v158)

`SUBAGENT_ISOLATED_PROTOCOL_VERSION` (158) gates `access: "isolated"` — a subagent in its own git worktree
whose changes reach the chat's workspace only when applied ([[module-pi-subagents]] Isolation,
[[submodule-server-workspaces]] Isolated worktrees). `SubagentAccess` gains `isolated` between `verify` and
`edit` (`SUBAGENT_ACCESS_LEVELS`), so a ceiling or workspace override may be `isolated` ("own worktree
only").

- **`SubagentResourceSummary.isolated?: SubagentIsolatedSummary`** — `state` (**`SubagentIsolatedState`**:
  `preparing` → `working` → `ready` | `conflict` → `applied` | `discarded`; `interrupted` after a host
  restart or a settle that could not record the run's head, its last recorded head still applicable and its
  worktree discardable; `lost` when the worktree vanished), the `baseTree` / `headTree` snapshots, the
  change's `files` / `added` / `removed`, `conflicts` (the files, in `conflict`), `unmarkable` (those of them
  Git cannot write conflict markers into: binary, deleted on one side, links…), `appliedBy` (`user` |
  `agent`), `worktreeRemoved` (no resume) and `dependencies: "missing"`. **`isUnappliedIsolated`** is the
  one test for "changes nobody applied or discarded".
- **`subagent.applyChanges({ workspaceId, parentSessionId, childSessionId, mode? }) → SubagentIsolatedSummary`**
  — `apply` (default) writes a clean three-way merge into the chat's worktree (the index untouched) and
  otherwise answers `state: "conflict"` with the files and writes nothing; `markers` writes the merge with
  conflict markers, or — while any conflicted file is `unmarkable` — writes nothing and answers `conflict`
  again; `undo` reverses exactly what the apply wrote. **`subagent.discardChanges`** (same ids) → `Ack`
  removes the worktree and the changes. Errors: **`ISOLATED_UNAVAILABLE`** (no such isolated run of that
  chat, or a state that cannot take the action), **`ISOLATED_TARGET_CHANGED`** (the workspace kept
  changing while the merge was written) and **`ISOLATED_GIT_TOO_OLD`** (the host's git predates 2.40's
  `merge-tree --merge-base`). **`ISOLATED_SETTLE_FAILED`** names a run's end the host could not record
  (error tracking; it never answers a request).
- **`GitDiffScope` `isolated`** reviews the run in Changes; **`WorkspaceRemovalCheck.isolatedUnapplied`**
  counts what removing a workspace would discard.
- **Settings:** `AppConfig.subagentIsolatedMax` (`SUBAGENT_ISOLATED_MAX` 1–32, default 6: unapplied isolated
  worktrees kept per workspace; a spawn beyond it is refused) and `subagentIsolatedAgentApply` (default
  `false`: only the user applies; `true` lets the chat apply clean merges itself, shown as applied by the
  agent). `PlanDecision` gains `isolated` (Plan decisions above).

## Subagent batches (v159)

`SUBAGENT_BATCH_PROTOCOL_VERSION` (159) gates best-of-N ([[submodule-server-host-subagent-batches]]): one
task run by 2–4 blind isolated candidates (**`BEST_OF_CANDIDATES`**), labelled from
**`SUBAGENT_BATCH_LABELS`** (`A`–`D`, shuffled over the candidates).

- **`SubagentBatch`** — `id`, `kind` (**`SubagentBatchKind`**: `best-of`; v160 adds `parallel`),
  `workspaceId`, `sessionId`, `task`, `agent`, `state` (**`SubagentBatchState`**: `preparing` → `running` →
  `settled` → `applied` | `discarded`), `blind` (models withheld everywhere until Reveal or Apply), `baseTree`
  (the one snapshot every member started from), `checks` (the project check commands run per member),
  `members`, `winner?`, `order?` (the labels in apply order; parallel batches only), `plan?` (`childSessionId`,
  `path`) and `createdAt`. A **`SubagentBatchMember`** is `label`, `childSessionId?`, `roleName`, `model?`
  (absent while blind), `status` (**`SubagentBatchMemberStatus`**: `pending` | `preparing` | `running` |
  `completed` | `error` | `aborted` | `interrupted` | `refused`, with `error`), `isolated?`
  (`SubagentIsolatedSummary`), `changes?` (`GitFileChange[]`, base → head, at most 500), `checks`
  (**`CheckRunResult`**: `command`, `state` — **`CheckRunState`** `queued` | `running` | `passed` | `failed` |
  `timeout` | `error` —, `output` (the last 8 KB), `truncated`, `durationMs`), `usage?` (the run's usage),
  `durationMs?`, `notes?` (**`SubagentBatchNotes`**: `running` | `ready` with `text` | `failed`) and `applied?`.
- **Methods:** `subagentBatch.startBestOf({workspaceId, sessionId, agent, task? | plan?, candidates:
  {model?}[], checks}) → SubagentBatch` (a plan is recorded as its `best-of` decision; `PLAN_DECIDED` /
  `PLAN_NOT_FOUND` as for `subagent.decidePlan`), `subagentBatch.get({…, batchId})`, `subagentBatch.list({workspaceId,
  sessionId}) → SubagentBatch[]`, `subagentBatch.runChecks({…, label?})`, `subagentBatch.reviewNotes`,
  `subagentBatch.reveal`, `subagentBatch.apply({…, label, mode?: apply | markers})` (a conflict answers the
  member's `isolated.state: "conflict"` and discards nothing), `subagentBatch.discard` and
  `subagentBatch.stop`, each answering the batch. Errors: **`BATCH_LIMIT`** (more candidates than the
  workspace runs at once or has isolated slots for) and **`BATCH_NOT_FOUND`**; `ISOLATED_UNAVAILABLE` for a
  chat without a project or a state that cannot take the action.
- **Broadcast `subagentBatch.changed`** — the whole batch, blind-projected, to v159 sockets of its workspace.
- **`SubagentResourceSummary.batch?: SubagentBatchRef`** (`id`, `kind`, `label`) marks a member in Resources;
  a blind member's summary carries no `model` or `thinkingLevel`.
- **`GitDiffScope` `isolated`** gains `candidate?: { label, against? }`: the candidate it reviews, or with
  `against` the A ↔ B difference (its `baseTree` is the other candidate's head).
- **`SUBAGENT_BATCH_CUSTOM_TYPE`** (`subagent-batch`) — the chat's record of an applied winner, never a
  round opener; **`SubagentBatchResultDetails`** (`batchId`, `kind`, `task`, `winner`, and per member
  `label`, `roleName`, `model`, `status`, `files` / `added` / `removed`, `checksPassed`, `checksRun`) validate
  through **`isSubagentBatchMessage`**.

## Parallel batches (v160)

`SUBAGENT_PARALLEL_PROTOCOL_VERSION` (160) gates design B4 ([[submodule-server-host-subagent-batches]],
[[module-pi-subagents]] Parallel parts): the model's **`DELEGATE_PARALLEL_TOOL`** (`delegate_parallel`,
**`DelegateParallelArgs`**: `goal`, `contract`, 2–4 (**`PARALLEL_PARTS`**) parts of `title`, `subagent_type?`,
`task`, `owns` globs, `model?`) proposes a split the user approves on its card.

- **Breakdown:** **`ParallelBreakdown`** — `goal`, `contract`, `parts` (**`BreakdownPart`**: `label` A–D,
  `title`, `agent`, `task`, `model?` (absent = the chat's), `owns`, `files` owned now, `turns?`), `overlaps`
  (**`BreakdownOverlap`**: two `labels`, up to five `files`, `count`) and `budget` (**`BreakdownBudget`**:
  the parts' `turns`, the request's `used`, `limit?`, `max?`). `subagentBatch.checkBreakdown({workspaceId,
  sessionId, args, edits?}) → ParallelBreakdown` evaluates it as the tool would; refusals are
  `SUBAGENT_REFUSED`, an owner not ready `SUBAGENT_NOT_READY`.
- **Response:** **`BreakdownResponse`** `{ decision: "approve" | "reject", parts?: BreakdownEdit[], reason?,
  raiseTo? }` through `session.respondToTool`; **`BreakdownEdit`** is a kept part's `label` and `owns` (absent
  parts are removed). It is also the tool result's `details`.
- **Batch:** `SubagentBatchKind` gains `parallel`. A parallel `SubagentBatch` carries `order` (the apply
  order), `contract`, `toolCallId` and, once applied, `integration` (`CheckRunResult[]` run in the chat's
  workspace); never blind. Its members add `title`, `owns`, `outOfBounds` (changed files outside `owns`, at
  most 500) and `report` (the start of the final report).
- **Apply:** `subagentBatch.apply` takes `labels: string[] | "all"` (and `confirmOutOfBounds`) for a parallel
  batch instead of `label`: parts in order, each onto a fresh workspace snapshot, stopping at the first
  conflict or an unconfirmed out-of-bounds part. **`BATCH_OWNERSHIP_UNCHECKED`**: a part's changes could not
  be listed to check them against its `owns`, so nothing was applied.
- **Result:** `SubagentBatchResultDetails` gains `applied` (labels, empty = ready for the chat to apply),
  `appliedBy`, `integration` (`command`, `state`) and per member `title`, `childSessionId`, `outOfBounds`;
  `winner` becomes best-of only. A parallel `subagent-batch` message wakes the chat, so `opensChatRound`
  answers true for it.

## Chat attachments (v129)

`CHAT_ATTACHMENTS_PROTOCOL_VERSION` (129) gates the host's attachment doors ([[submodule-server-host]]); the
client checks it and turns a file on an older host into an error chip. `attachments.ts` holds the shared
pieces: `CHAT_ATTACHMENTS_ROUTE` (`/attachments/`), `CHAT_ATTACHMENT_WORKSPACE_PARAM`,
`CHAT_ATTACHMENT_UPLOAD_HEADER`, `CHAT_ATTACHMENT_MAX_BYTES` (100 MB per file), the closed
`ChatAttachmentErrorCode`s and the `ChatAttachmentResult` both doors answer (`isChatAttachmentResult`
guards the HTTP body); `attachments.copyLocal({ workspaceId?, path })` is the socket door for a local path.
**`withAttachedFiles(prompt, files)`** is the one "Attached files:" trailer, shared by `start_workspace` and
the composer so the agent reads one format. **`attachmentImageType({ name, type })`** is the one image
classifier: a raster image by MIME type, else by extension (png, jpg/jpeg, gif, webp, bmp, heic/heif, avif,
tif/tiff), answers the type it goes to the model as, SVG and everything else `null` (a file the agent reads
from disk); the composer and the desktop's clipboard read share it, so a format the webview cannot convert
(HEIC…) ends on the image error chip on every path and is never copied to the workspace. **`copiedFilePaths(text, { barePaths })`** reads what a file manager put on
the clipboard as text — local `file://` URIs one per line, GNOME's copied-files `copy`/`cut` line (and
Nautilus 3.30–3.38's `x-special/nautilus-clipboard` header) allowed before them — or answers `null`. Bare
absolute paths count only with `barePaths`, for the text of a clipboard that also offers a file target
(GTK 4 file managers put paths there); copied as plain text they stay text, since whoever copies a path
usually wants the path. The desktop's clipboard read and the web's decision to consult it use this one rule.

## Repeat hint (v141)

`REPEAT_HINT_PROTOCOL_VERSION` (141) gates the repeat hint, and **`REPEAT_MAX_TEXT_LENGTH`** (4,000)
bounds the text it looks at — longer texts are skipped unparsed by the host and never sent by the client; the client shows neither the hint nor its
Settings row against an older host. **`AppConfig.repeatHints`** (default `false`) switches it on.
- **`history.repeat({ text, sessionId?, workspaceId? | projectId? })` → `{ match: RepeatMatch | null }`** —
  `null` when the setting is off or nothing repeats ([[submodule-server-history]] owns the rule);
  `indexing: true` beside a `null` means the history index was still building, so the client retries. A
  **`RepeatMatch`** carries `fingerprint` (an opaque hash, never text), `sessions` (other sessions),
  `since` (ms), `pick` (**`RepeatPick`**: `skill` | `template` | `rule`), `variables` (the draft's
  variable parts, in order — the saved command's arguments) and **`RepeatDrafts`** (`name`,
  `description`, `skillBody`, `templateBody` — `null` when the text already holds pi argument syntax —,
  `argumentHint`, `rule`).
- **`authoring.targets({ workspaceId? })` → `AuthoringTargets`** — absolute skill roots
  (`personal`, `project?`), template dirs (`global`, `project?`) and rule files (**`RuleTarget`**: `path`,
  `exists`, `tail` — the last lines, for the append preview; `path` is the context file pi actually
  loads from that directory, an `AGENTS.override.md` included — [[submodule-server-authoring]]).
  `project` entries come only with the `workspaceId` of a project worktree (a chat without a project has
  none: its folder is private and trashed with it): a project-scope save writes into that worktree,
  so the New workspace dialog (a `projectId`, no worktree yet) offers personal targets only.
- **`skill.create({ workspaceId?, sessionId?, scope, name, content })` → `{ path, reload }`** and
  **`rule.append({ workspaceId?, sessionId?, scope, text })` → `{ path, reload }`**, with
  **`AuthoringScope`** = `personal` | `project` and `reload` = `reloaded` | `deferred` | `none` |
  `unavailable` (the chat's resource reload; `none` without a `sessionId` or when it failed;
  `unavailable` when it reloaded but the saved command does not run the saved file there — a
  same-named skill or template wins, or the project's resources are untrusted). **`isValidSkillName`** is pi's skill-name rule,
  shared so the editor checks what the host enforces. `template.save` gains the same optional
  `sessionId`, and its `Template` result then carries the same `reload`; its optional `create` refuses
  an existing template of that scope and name with **`TEMPLATE_EXISTS`** (an existing skill is always
  **`SKILL_EXISTS`**).
- **`repeatHint.report({ action, fingerprint? })` → `Ack`** — **`RepeatHintAction`** = `shown` | `skill` |
  `template` | `rule` | `dismissed` | `never`; `never` (with the fingerprint) is remembered host-side,
  every action is one allow-listed analytics event ([[submodule-server-analytics]]).

## Contents

- **piProtocol.ts** — `import type` re-exports from the pi package roots (type-only → erased at build):
  - `@earendil-works/pi-ai`: `Model`, `Message`, `UserMessage`, `AssistantMessage`,
    `ToolResultMessage`, `TextContent`, `ThinkingContent`, `ImageContent`, `ToolCall`,
    `AssistantMessageEvent`, `Usage`, `StopReason`;
  - **`WireModel`** = `Pick<Model<string>, "id"|"name"|"provider"|"contextWindow"|"reasoning">` **+ the one
    computed field `thinkingLevels`** (pi-ai `getSupportedThinkingLevels`, mapped host-side in `toWireModel`;
    client→host params carry it inert) **+ three optional picker-metadata projections** — `cost`
    (`{input, output}` list prices per Mtok, a subset of pi's `ModelCost`), `input` (accepted modalities) and
    **`auth`** (`WireModelAuth`: the provider's `ProviderAuthKind` plus pi's `detail` label — the same
    vocabulary `provider.status` reports, projected per model so a picker can say "plan" instead of a
    per-token price without the heavyweight status call) — optional because a host older than
    **`MODEL_PICKER_PROTOCOL_VERSION`** (v77) omits them; the shape a model takes **on the wire**
    (`model.list`/`model.refresh`/`model.default`, the `session.create` result + params,
    `session.setModel` params, `SessionSummary.model`). An **allowlist** of exactly what the UI renders, *not*
    an `Omit`: extension/provider `Model.baseUrl` and `headers` can carry routing credentials, and an allowlist
    **fails closed** — a future `Model` field (secret
    or not) is excluded by default. The host re-resolves the real `Model` from `{provider,id}` — so a client
    can neither read the secret nor inject a `baseUrl` for the agent to call (see the `agent` module SPEC).
    **`sameModel(a, b)`** is the one identity test — `{provider, id}` — every ring uses; no other field is
    identity, since name, context, prices and levels are catalog snapshots that may lag a refresh;
  - `@earendil-works/pi-agent-core`: `AgentEvent`, `AgentMessage`, `ThinkingLevel` (the
    `off`-inclusive one);
  - the local render union **`PiEvent`** — the real superset `AgentSessionEvent` lives in the Node-only
    `pi-coding-agent`, so it's **mirrored** here (the `agent_end.willRetry` + `agent_settled` /
    `queue_update` / `compaction_*` / `auto_retry_*` / `summarization_retry_*` /
    `session_info_changed` / `thinking_level_changed` / host-projected `entry_appended { entryType }`
    members, plus `bash_execution_update` — mirrored
    for union fidelity only; the host never calls `executeBash`, so the UI never receives it).
    Every message an event carries (`message_*`, `turn_end` with its `toolResults`, `agent_end.messages`) is
    typed as **`WireAgentMessage`** — `TranscriptMessage` plus the `WireBranchSummary` / `WireBashExecution`
    mirrors — never pi-agent-core's `AgentMessage`.
    **Image blocks travel as `WireImage`** (#1180, `IMAGE_REFS_PROTOCOL_VERSION` v120). `WireImage` is a union:
    - `RefImage` (`{type:"image", mimeType, ref, width?, height?}`) is what the host sends in every host→page
      payload. Its `ref` is a host-relative path under **`IMAGES_ROUTE`** (`/images/`), fetched over HTTP
      ([[submodule-server-images]]).
    - pi's inline `ImageContent` is the other member. It covers the page's optimistic echo and a page talking to
      an older host.

    `WireUserMessage` / `WireToolResultMessage` and `WireCustomMessage.content` carry `WireImage`; with
    `AssistantMessage` they form **`WireMessage`**, the base of `TranscriptMessage`. A consumer must narrow
    (`"ref" in image`) before it reads `data`, so a forgotten consumer fails to compile instead of rendering an
    empty `data:` URL. The union is not a projection guarantee: the host's wire tests prove no `data` leaves it.
    Opaque tool fields (`result`, `partialResult`, `args`) stay `any`, and page parsing of them stays
    defensive. Page→host shapes (`session.prompt` / `steer` / `followUp` / `nudge` images) and the
    composer-restore replies keep inline `ImageContent`.
    There is no gating, by the user's decision: an older page against this host is unsupported until it
    reloads. That type is `Message` plus whatever
    `CustomAgentMessages` augmentation the compilation happens to include: pi-coding-agent adds the
    custom roles only in Node builds, and pi-agent-core itself no longer adds them, so the same
    `PiEvent` would otherwise mean two different unions on the server and in the browser (where the
    custom-message guards narrowed to `never`).
    `agent_settled` is a host projection carrying the final attempt's reported terminal metadata
    (`stopReason` + optional `errorMessage`): `agent_end.willRetry` covers provider auto-retry only and
    is not an automatic-work terminal when compaction or a queued continuation follows.
    `compaction_end.result` is typed as **`CompactionEndResult`** — an allowlist mirror of pi's
    Node-only `CompactionResult` carrying exactly what the compaction notice renders
    (`tokensBefore` + optional `estimatedTokensAfter`); the host constructs this projection rather than
    casting pi's richer object wholesale, and wire data remains untrusted, so the reducer guards the field
    shapes rather than assuming them;
  - **`SessionEventPayload`** (`{ sessionId, event: PiEvent }`) — the `pi.event` push frame.
    - **Two events are full snapshots.** A `message_update` whose `assistantMessageEvent` carries
      `partial` holds the whole response so far; that includes `text_end`, `thinking_end` and
      `toolcall_end`. A `tool_execution_update` holds the whole `partialResult` for its
      `(sessionId, toolCallId)`.
    - **A backpressured connection may get only the newest unsent snapshot** per assistant message or
      tool call. That snapshot is still delivered once the backpressure clears, even if the producer
      emits nothing more. Consumers render these events from the snapshot, never by accumulating the
      nested deltas, and never by requiring every content-boundary event.
    - **Ordering.** No other Pi event is conflated. A held snapshot is delivered before any later
      non-snapshot Pi event, `session.state` or `pi.extensionUi` of the same session.
    - **Discarding.** Session deletion and connection teardown discard held snapshots.
    - **What reopens this contract.** A delta-only representation, or a consumer that needs every
      event, must revisit it.
  - the cheap-win mirrors (declared in the Node-only `pi-coding-agent`): **`SessionStats`** + **`ContextUsage`**
    (tokens/cost/context bar — display only); beside them ThinkRail's own **`ContextBreakdown`** (from
    **`CONTEXT_BREAKDOWN_PROTOCOL_VERSION`** = v146, `session.getContextBreakdown`): a live chat's context by
    **`ContextCategoryId`** (`system`, `tools`, `skills`, `projectContext`, `user`, `assistant`, `toolResults`,
    `summary`), each with tokens, a count and its items (`{ label, tokens }`, the largest first), plus the
    model, `contextWindow` (null when unknown), `usedTokens`, whether that total is pi's (`exact`), the
    auto-compact reserve and threshold, and the free and buffer tokens the categories leave — display only,
    computed by [[submodule-server-agent]]; and **`SlashCommandInfo`** + **`SlashCommandSourceInfo`** (the
    command autocomplete rows, returned by live `session.getCommands`, skill-only pre-session `skill.list`,
    and mapped prompt-template listings; the additive optional `argumentCompletion` (v133, today only
    `"pull-request"`) is ThinkRail's, not pi's: the host reads a skill's `argument-completion`
    frontmatter key so a prompt can offer the argument — an older host omits it and prompts send the
    command as typed), and **`SkillCatalogEntry`** + **`SkillDecision`** (`load`/`untrusted`/`pending-ack`/
    `disabled`) — the workspace Skills manager's `skills.state` rows; the additive optional `manualOnly`
    marks pi's `disable-model-invocation` skills, which pi never lists in the prompt (an older host omits it).
  - **`ExtensionCatalogEntry`** (`{ name, title, description?, enabled, tools, hasParentExtensions?, hasChildExtensions, settings?, apiVersion?, history?, publishes? }`) — one
    host-registry ThinkRail extension as `extension.list` reports it; `name` is the identity the
    `AppConfig.disabledExtensions` list keys on, `tools` the names its parent factories register,
    `hasParentExtensions` (absent below `EXTENSION_QUERY_PROTOCOL_VERSION`) whether its descriptor
    composes any parent factory at all — so an empty `tools` reads as "queries only by design" rather than
    "its factories failed to load" ([[module-artifact-tests]]' smoke relies on it),
    `settings` (`ExtensionSettingDescriptor[]`, `{ key, default: boolean }`, absent below
    `EXTENSION_SETTINGS_PROTOCOL_VERSION` = v105) the boolean settings the extension declares, and
    `publishes` says one of its tools hands files to Outputs, so the client offers that view;
    `history` says its server half asked for the local session history, so Settings can say so;
    `apiVersion` (absent when undeclared, and below `EXTENSION_QUERY_PROTOCOL_VERSION` = v130) the version
    of the payloads its server half answers through `extension.query`. Neither query methods nor panels are
    in the catalog: the extension's own halves agree on the methods, and the web registry is the panels' one
    authority. From `INSTALLED_EXTENSIONS_PROTOCOL_VERSION` (v131) an entry also says its `kind` and, for an
    installed one, its install state (§ Installed extensions).
    `ASK_DISCUSS_PROTOCOL_VERSION` (v105) is the host version that renders `ask_user_question`
    `kind: "discuss"` answers; the card withholds Discuss below it.
  - **`SessionSummary`** — a chat session as the host reports it for hydration (read side); `live`
    distinguishes an in-memory session from a disk-only one. A frontend hydrates locally placed sessions and
    lists the rest in chat history for explicit reopen. The optional **`openTodos`** (count of non-`done`
    items in the chat's TODO plan) is populated only by `session.list` (the host decorates via the todos
    module) for history/status presentation; absent = unknown, treated as 0. A live
    summary's optional **`lastSettlement`** retains the host-observed terminal (`null` = the live run is
    active or settled without an assistant) so reconnect can surface a final failure Pi removed from its rebuilt context; absent
    means this host process has not observed a settlement and the persisted transcript is authoritative.
    The optional **`queue`** (**`SessionQueueState`**: pi's pending `steering`/`followUp` texts plus
    `hasImages?: true`, the host's conservative aggregate over queued browser sends) rides a live summary
    only when non-empty — the hydration seed for the client's queue bubble, since `queue_update` fires only
    on changes and a client attaching mid-run would otherwise never learn of messages queued before it
    connected. The same aggregate enriches projected `queue_update` events; image bytes never ride this
    read-side queue state. At the normalized-state protocol, optional **`state`** carries the same exact
    `SessionState` installed by the all-workspace snapshot/push, letting transcript hydration prove which
    completion it rendered without an attention-specific epoch. Destructive operations use the separate
    **`SessionQueueContent`** /
    **`QueuedMessageContent`** shapes, which return each drained message's text and optional images exactly
    once so the composer can restore complete content without making ordinary queue broadcasts heavy.
    `session.getMessages` returns `{ summary, messages }` (the transcript is
    **`TranscriptMessage[]`** — the wire `WireMessage` union widened with **`WireCustomMessage`**, a
    type-only mirror of pi-coding-agent's Node-only `CustomMessage`, so extension-injected messages like
    the ask replies cross the wire, and with **`WireCompactionSummary`** (mirror of the Node-only
    `CompactionSummaryMessage`: `summary`/`tokensBefore`/`timestamp`), the resolved-context record of a
    compaction — pi places it before the kept tail and drops the summarized messages from **model**
    context. The host's `getMessages` display transcript puts those summarized turns back in front of
    the marker so reload/reopen can still review them; the marker is what keeps the cut visible rather
    than a transcript that begins mid-conversation. The summary reflects the now-live session after a disk re-open). The role universe a
    host may send is pinned by the runtime **`isTranscriptMessageRole(role)`** guard: the single source for
    the server's transcript filter and history index, whose alignment keeps a history hit's `messageIndex`
    valid against the client's `turnIdByMessageIndex` — a role added to one side but not the other would
    silently shift every later jump anchor.
  - **Chat titles** — `SessionSummary.title` is the read projection of pi's durable name, `""` while
    the session has none; clients word that default in their own language (no English placeholder crosses
    the wire). The additive `session.rename` mutation takes
    `{ workspaceId, sessionId, title }`, rejects a title whose trimmed single-line form is blank or exceeds
    `SESSION_TITLE_MAX_LENGTH` (80), and returns an ack; `SESSION_RENAME_PROTOCOL_VERSION` pins the
    mutation and controls to v66 so a newer client hides them against older hosts. The existing Pi event
    `session_info_changed { name?: string }` is the live event for manual and automatic changes, and
    `session.list`/`session.getMessages` repair a missed event. **`SessionStateRecord.title`** (optional,
    additive, no version gate) carries the same durable name on every normalized-state record — the
    `session.stateList` snapshot and each `session.state` push, including the full record a host publishes
    after renaming a chat that is not live — so a client knows every chat's name, and catches up on a rename
    it missed, from the state it already installs. A host that sends the field always sends it: `""` is
    authoritatively unnamed, absent means an older host. No title source/provenance, uniqueness, workspace
    coupling, or new push channel crosses the wire; session ids remain canonical.
    **`SessionSummary.firstPrompt`** and **`SessionStateRecord.firstPrompt`** (optional, additive, no
    version gate) carry `firstPromptHead` of the transcript's first user prompt beside the title: the
    display fallback for a chat that has no name, never a name — no mutation accepts it, nothing writes
    it into the session, and an older host simply omits it (the client shows its generic label).
  - the **extension-UI frames** **`ExtUiRequest`** / **`ExtUiResponse`** — our wire shape for pi's in-process
    `uiContext` calls (`select`/`confirm`/`input`/`editor` round-trip; `notify`/`setStatus`/`setWidget`/
    `setTitle`/`setEditorText`/`pasteToEditor`/`dismiss` are fire-and-forget), carried on the
    `pi.extensionUi` channel. `setEditorText` and `pasteToEditor` (`EXTENSION_EDITOR_TEXT_PROTOCOL_VERSION`,
    v115) carry `text` for the addressed session's composer: the first replaces the draft (an empty string
    clears it), the second inserts like a paste. Older clients ignore the unknown kinds. One member is
    host-authored, not pi's: `notice` (v99) carries a closed `ProviderWarning` code for a session, such
    as the Anthropic extra-usage warning. It has no text, so the client localizes it, and older clients
    ignore the unknown kind. A round-trip
    request's optional `toolCallId` names the tool call it is about; absent, it is tied to none (the host
    anchors a dialog only when it knows the call: explicitly, or while exactly one call runs). An explicit
    anchor may add `toolInput` — the input that call will run with, as the asking host saw it — which the
    client lists in full inside the prompt. Both fields are additive: an older client ignores them, an
    older host never sends them. A pending dialog ends with the
    client's `session.extUiReply` or a host `dismiss` frame; the host dismisses it on abort, dispose, or
    when it accepts a user message for that chat (a message an extension handles or preflight rejects
    leaves it pending), so a client never treats its own message send as an answer.
  - the **interactive-tool** wire shapes — **`ToolResponsePendingDetails`** `{ kind: "ack" }` + the
    **`isToolResponsePending`** guard (a tool result's `details` meaning "the person's response is still
    pending": written by restart repair, returned by a tool that defers), the **`TOOL_RESPONSE_CUSTOM_TYPE`**
    constant, **`ToolResponseMessage`** / **`ToolResponseDetails`** `{ toolCallId, response: unknown }`
    (the late response the host appends when no live tool awaits it) and **`readToolResponseMessage`**
    (the shared reader; it also reads the retired `ask-user-answers` shape — `details.result` — so answered
    questions in existing transcripts stay answered; the legacy literal is private to the reader). All in
    `wsProtocol`. The shapes name **no tool**: which tools are interactive is declared by the server
    extension descriptor and the web renderer registration ([[module-extension-api]]); the tool's own
    argument/result types live in its pi package (`@thinkrail/pi-ask-user-question/core`), not here.
    `WireCustomMessage.customType` itself stays
    `string` — the namespace is open (any pi extension can mint custom messages and they all cross the
    wire), so strictness lives at the producer + the guard, which validates the details *shape* (wire
    data is untrusted — another process, possibly another protocol version). **`isExtensionNoticeMessage`**
    matches a displayed message of a type no guard here owns, which the chat shows as a plain notice. The first interactive tool
    is the ask-user-question extension's ([[module-ext-ask-user-question]]), answered through the host's
    mailbox (server `agent/toolResponses` — see its SPEC for the design rationale); the chat renders the
    card **inline** and replies via `session.respondToTool` (correlated by the tool call id; the value is
    opaque to the wire and validated by the tool; rejected loud when the call is unknown/responded/
    superseded). `TOOL_RESPONSE_PROTOCOL_VERSION` (93) marks the rename from the ask-only
    `session.answerQuestion` and the `needsInput` arm `question` → `tool-response`. **One compatibility
    window, both directions:** the request registry keeps `session.answerQuestion` (`result: unknown`)
    forwarding to the same delivery, so an already-loaded older client still answers; and the client
    sends `session.answerQuestion` to a host below v93 (`supportsToolResponses`) and reads that host's
    `needsInput.kind: "question"` / `question:<toolCallId>` as the awaiting call, because the UI ships
    independently of the host (Decision 3). Both go when the window closes.
  - the **todo plan-review fix** wire types — the **`TODO_REVIEW_FIX_CUSTOM_TYPE`** constant,
    **`TodoReviewFixMessage`** (the tag↔details shape) + its **`isTodoReviewFixMessage`** guard (in
    `wsProtocol`), and **`ReviewFixDetails`** / **`ReviewFixComment`** (in `domain`): a plan-review
    verdict's fix request reaches the worker as a **structured custom message** (customType
    `todo-review-fix`) instead of a synthetic user turn (#363). The message `content` stays the rendered
    package text the agent reads; `details` (the item id/title, optional note, and slim path/line-resolved
    findings) is what the chat card renders — the host resolves each finding's `path`/lines from its
    anchor at send time so the client re-parses nothing. See [[submodule-server-todos]] +
    [[submodule-web-chat]].
- **domain.ts** — app entities: `Project` (git repo + unique `slug` + optional **`closed: true`** — the
  persisted open-rail membership bit; absence means open for backward compatibility, and closing never
  changes the project's id or deletes its workspace associations — plus optional **`rank`**, the host-owned
  place among the open projects (highest first; absent reads as `lastOpened`, so a pre-v117 record or host
  keeps the newest-opened order). The pure **`projectRank`** / **`compareProjectRank`** (id breaks ties)
  are the one ordering, so the host's `project.list` and every client's rail agree — plus the skill-trust fields **`trusted`**
  (the per-project grant), **`acknowledgedSkills`** (re-confirm-new — which committed aliases are OK'd) and
  **`disabledSkills`** / **`disabledGroups`** (project-baseline per-skill and per-group off — a group is a
  plugin, a source tier, or the special `@plugins`) plus **`enabledGroups`** (per-group on against the host
  default), which gate what its skills contribute. **`isSkillGroupEnabled`** is the one group rule shared by
  the host gate and the Skills dialog: a project's explicit choice (on wins over off) beats
  `AppConfig.otherAgentSkills`, which governs only **`OTHER_AGENT_SKILL_GROUPS`** (`personal`, `@plugins`).
  **`SKILL_LISTING_MIN_TOKENS`** / **`SKILL_LISTING_MAX_TOKENS`** (4K / 8K) bound the host's per-request skill
  listing budget, so the Skills dialog's size line names the same limits; a workspace layers
  **`Workspace.skillOverrides`** (per-skill on/off) over that baseline;
  **`SubagentOverride`** (`"on" | "off"`) + optional **`Workspace.subagentsOverride`** let a workspace
  force subagents on/off, while absence inherits the host's `AppConfig.subagentsEnabled` default;
  optional **`Workspace.subagentMaxConcurrentOverride`** likewise overrides `AppConfig.subagentMaxConcurrent`;
  optional **`Workspace.subagentCeilingOverride`** (`SubagentCeilingOverride`, v149) overrides the subagent
  ceiling field by field — `access`, `maxDepth`, `backgroundCommands`, `peers` (v156), `treeTurns`, `treeCostUsd`, where
  `false` turns a tree budget off — and may be higher than the global settings (user-settled); an absent
  field follows global, and `SubagentCeiling` is the resolved value with `null` for an off budget;
  "does it have specs?" is **not** a field — it's the lazy `project.hasSpecs` query, since it's a full-tree
  walk), **`ProjectPathStatus`** (a
  candidate path's kind — `repo` / `initable` / `missing` / `notDirectory` — so the UI opens, offers a
  `git init`, or shows an error), `Workspace` (git worktree; its
  optional **`renamed`** flag is the naming lifecycle — absent = **not yet named** (a fresh `workspace-N`, or a
  record an older host's provisional pass left unlocked), so the agent's `set_title` may still name it; `true` = named (automatically or by the user), never auto-touched
  again, except that optional **`branchNamePending`** (the naming chat's session id) marks a `set_title` that
  set the name but had to keep the branch (detached `HEAD`, or a branch checked out outside ThinkRail), so
  one later call from that chat may still move the branch; its optional **`kind: "default"`** marks the built-in per-project **Default workspace** — the
  project folder itself as a workspace, exactly one per project, pinned first in `workspace.list`,
  non-removable and non-renamable server-side; **`kind: "external"`** marks an explicitly attached,
  user-owned worktree ThinkRail may forget but must never rename or reclaim; **`kind: "chat"`** (from
  `CHATS_PROTOCOL_VERSION`, v109) marks a **chat without a project** — its own folder in the built-in Chats
  container (**`Project.kind: "chats"`**, the one project that is not a repository), never a git checkout,
  `branch` / `baseBranch` pinned to `""`, with the optional **`deletionPending: true`** while a delete that
  did not finish waits for Retry; absent = a ThinkRail-managed
  worktree workspace; optional literal **`initialTerminalPending: true`** is the host-owned provisioning
  marker carried only while a workspace still needs host reservation: the host reserves the deterministic
  terminal then clears it; absence means no provisioning work remains—explicit wire fields, never id
  conventions; the **settled lifecycle** rides four more host-owned optional fields — **`lastActiveAt`** (ms —
  the newest *real* activity the host saw: a chat/agent turn, terminal input, or the worktree's HEAD moving;
  selecting or viewing a workspace is deliberately **not** activity), **`settledOverride`** (`"settled"` = the
  user parked it, `"active"` = the user pinned it live; the host clears either on real activity so an
  override never goes stale) with its **`settledAt`** stamp, and **`review`** (the host's last-known
  `OpenBranchReview` for the branch, refreshed host-side so every client sees one PR state without each
  fetching it) — the *partition* into live rows and the Settled shelf is a client selector over these facts
  plus session state, never a wire field; **`WORKSPACE_SETTLE_PROTOCOL_VERSION`** (v78) pins the fields
  together with **`workspace.settle`** / **`workspace.unsettle`** (`{ id }` — Default rejected server-side;
  the response is the updated record and the `workspace.updated` push converges every client);
  **`WORKSPACE_SETTLE_ATTENTION_PROTOCOL_VERSION`** (v148) pins the coordinated settle-past-attention
  contract: the optional `Workspace.settledQuestions` records only host-confirmed session → run and
  interaction identities for the current manual override. Missing identities never suppress questions.
  `workspace.settle { id, observedUnread?, observedQuestions? }` rejects active work
  (`blocksWorkspaceSettle`). `WorkspaceSettleObservations` snapshots each unread completion id and
  each question's run and interaction ids by session at click time. Missing maps mean nothing observed.
  If any current unread result or question is missing or differs, republish the unseen records and
  return the current workspace without receipting or settling. Otherwise mark all unread results read before
  settling. `workspace.markUnread` clears a manual `"settled"` override atomically
  under the workspace change lock, allowing v148+ clients to settle past unread results and paused questions
  and suppress settled-question project rollups without stranding older hosts. Settling
  never touches disk; `workspace.remove` stays the unguarded teardown. **`SETTLED_REMOVAL_PROTOCOL_VERSION`**
  (v144) adds **`workspace.removalCheck { ids }`** → `WorkspaceRemovalCheck[]` (per row, everything the
  removal refuses on: uncommitted files `dirty` and unpushed commits `unpushed`, `reviewOpen` for an open
  pull/merge request, and `movable`, `false` when git cannot move the checkout aside because it holds an
  initialised submodule or is locked; each is `null` when the host could not answer, such as a review lookup with `gh`
  missing or signed out) and **`workspace.removeSettled { id,
  lastActiveAt? }`** → `SettledRemovalResult` (`{ removed: true }` or `{ removed: false, reason:
  "changed" | "running" | "unsafe" }`), the host-rechecked removal behind the long-settled review, with
  **`SLOW_GIT_TIMEOUT_MS`** (the host's deadline for one slow git step, which `server/git` re-exports) and
  **`SETTLED_REMOVAL_TIMEOUT_MS`** (the client's wait for one `removeSettled`, derived from it — the host
  SPEC owns the count)),
  **`OpenBranchReview`** (the review reference for the active branch: PR vs MR + number, plus an optional
  **`state`** — `"open" | "merged" | "closed"`, absent on a pre-v78 host and read as open — and
  **`changedAt`**, the ms time the provider merged or closed it; v88 adds lookup-only **`details`** for an
  open GitHub PR — `draft`, `base` (the branch it merges into now, which GitHub may have retargeted),
  `checks` (passing / pending / failing counts plus bounded failing names),
  `reviewDecision`, the approving / change-requesting `reviewers`, `mergeState` (GitHub's
  `mergeStateStatus`, lower-cased), the repository's `mergeMethods` and `deleteBranchOnMerge`; details ride
  `workspace.branchStatus` only (the `workspace.openReview` answer strips them) and never enter the host-kept `Workspace.review` snapshot, whose state the
  client overlays them onto only for the same review),
  **`BranchStatus`** (`workspace.branchStatus`'s answer, v87 `BRANCH_STATUS_PROTOCOL_VERSION`: `hasOrigin`,
  `provider` (`"github" | "gitlab" | null`), `published` (the push repository has the branch; `null` when a split origin's push repository
  couldn't be read), `pushesElsewhere` (origin's
  push URL differs from its fetch URL, so `ahead` / `behind` describe the push repository), `ahead` / `behind` vs
  `origin/<branch>` when published, `aheadOfBase`, `onBase` (the branch is its own base —
  Default on the default branch) and `review: OpenBranchReview | null` — the facts the topbar's Remote and
  Pull request segments derive their next action from, independent of whether a review exists),
  **`ExistingWorktreeCandidate`** (a `workspace.listExisting` row: absolute `path` + `branch`, or a
  `detached` row the chooser disables),
  **`WorkspacePathMatch`** (a `workspace.resolvePath` answer: `workspaceId`, `projectId`, and a POSIX
  `relativePath` contained in that workspace),
  `FileNode` (file-tree node; worktree-relative `/` path, `gitignored` set by the host when git ignores it),
  the Files tree's two mutations from **`FS_MUTATIONS_PROTOCOL_VERSION`** (v118): `fs.copy`
  (`{ sourceWorkspaceId, sourcePath, destinationWorkspaceId, destinationDirectory }` → `{ path }`, a file,
  folder or symlink copied — never moved, even across workspaces — under a collision-free ` copy` / ` copy N`
  name, refused with `COPY_TOO_LARGE` for a folder past the host's entry bound, stopped with
  `ENTRY_CHANGED` when an entry changes under it) and `fs.delete` (`{ workspaceId, path }` → ack, a move to
  the OS trash, `ENTRY_CHANGED` when the entry changed while it was claimed); a client hides both from
  older hosts, and from **`ARTIFACTS_PROTOCOL_VERSION`** (v121) two more: `fs.rename` (`{ workspaceId, path,
  name }` → `{ path }`, in place, refused with `ENTRY_EXISTS` when another entry holds the name) and
  `fs.move` (`fs.copy`'s params → `{ path }`, the Cut-and-Paste move, same or another workspace, refused
  with `ENTRY_EXISTS` instead of renaming, for a folder into itself, and with `MOVE_ACROSS_DEVICES` when
  source and destination are on different file systems), and from **`FS_REVEAL_PROTOCOL_VERSION`** (v134)
  `fs.reveal` (`{ workspaceId, path }` → ack: the host's OS file manager opens with that worktree entry
  selected — on the host's machine, which a remote browser does not see; a client hides the action from
  older hosts), and from **`FS_OPEN_EXTERNALLY_PROTOCOL_VERSION`** (v140) `fs.openExternally`
  (`{ workspaceId, path }` → ack: the host's default application for that worktree file opens it in place,
  again on the host's machine; a client hides the action from older hosts),
  the **Artifacts** tool's wire from the same version: `artifacts.list` (`{ workspaceId }` →
  **`WorkspaceArtifactsSnapshot`**: `dir` (the artifacts folder, `.thinkrail/context`; agents write mockups to
  its **`WORKSPACE_MOCKUP_DIR`**, `.thinkrail/context/mockups`, the one name the host's mockup check and the
  browser UI's interactive-HTML glob share), `artifacts`
  (**`WorkspaceArtifact`**: worktree-relative `path`, `state: "live" | "deleted"` — deleted means gone from
  disk but restorable from the host's kept copy — `size`, `changedAt` (for a deleted row, when the host saw
  it gone, so a new deletion of the same path carries a new value), `firstSeenAt`, the writing chat's
  optional `sessionId`, and from **`ARTIFACT_ROLES_PROTOCOL_VERSION`** (v124) the host's **`role`**
  (`ArtifactRole`: `"result" | "working"`), its **`reason`** (`ArtifactRoleReason`: `published`, `picked`,
  `shown`, `linked` for a result; `working-folder`, `script`, `data`, `unshown` for a working file; a
  v124–v127 host also sent `document`, which v128 dropped), from **`ARTIFACT_OUTPUTS_PROTOCOL_VERSION`**
  (v128) the flag **`published: true`** on what the agent published (`present_files`), whatever its
  reason, and **`rounds`** (`ArtifactRound[]`: the chat rounds, `{ sessionId, startedAt }`, that created or
  changed it, oldest first and bounded; `startedAt` is the round's prompt timestamp, or the run start for a
  run no prompt opened) — absent from an older host, so a client that needs them checks the
  version rather than reading absence as "working") and `outputs` (**`WorkspaceIgnoredOutput`** rows — an ignored file or folder an
  agent run produced, with its live `files` count and `filesTruncated` — or `null` where there is no git),
  `artifacts.restore` / `artifacts.discard` (`{ workspaceId, path }` → ack; a deleted row only, otherwise
  `ARTIFACT_UNKNOWN`; restore refuses a path that exists again with `ENTRY_EXISTS`; discard sends the kept
  copy to the OS trash), and the pathless **`workspace.artifactsChanged`** nudge
  (**`WorkspaceArtifactsChangedPayload`**: `{ workspaceId }`) — clients re-list,
  **`ResourceMeta`** (what a resource's bytes *are*, host-decided and pinned by
  `RESOURCE_META_PROTOCOL_VERSION` = v75: sha-256 `hash` + `byteLength`, both `null` when the resource is
  absent; `text` = valid UTF-8, BOM-aware, and not claimed by a recognized binary magic number (an ASCII
  PDF is a byte-only document; an SVG is text); optional `mime`, sniffed from magic bytes first and the
  filename second. It rides `fs.readFile` and both sides of `git.diffFile`, whose `content` is `""`
  whenever `text` is false and whose `originalOid` is the resolved range start used to address the immutable
  `/blob` side — the host refuses to send a decoded binary, so a client renders byte-only resources from the
  `/files` + `/blob` HTTP routes and uses `hash` as the identity a comment anchor or a revert expectation names),
  the **change-mutation types** — **`LineSpan`** (1-based inclusive; `count: 0` names an insertion point
  *before* `start`), **`RevertTarget`** (`file` = the path's whole change in the scope, or `range` = one
  hunk as **line spans on both sides**, never a patch or a `@@` header: two client diff engines split
  hunks differently, and the client must never dictate bytes) and **`ChangeReceipt`** (the answer to a
  `change.*` call *and* its undo token: `kind` revert/undo, the `before`/`after` hash+length+mode identity with
  `null` meaning absent, and optional `trashed` — for a whole-file removal, the absolute path the trash
  helper received, `<dir>/.thinkrail-revert-<ulid>/<name>`: the file under its own name inside a claim
  folder that is removed afterwards, so it keeps its name in the OS trash and `dirname(trashed)` no
  longer exists),
  `Git*`/diff types — incl. **`GitDiffScope`** (what the Changes
  panel is diffing: `branch` → the workspace's work since diverging from its diff base (the range starts at
  their merge-base, never the base's tip) / `uncommitted` → worktree vs `HEAD` /
  `commit` → one commit, `sha^` vs `sha` / `turn` → the two worktree **tree snapshots** the host took
  around one agent run (`{ id, baseTree, headTree, startedAt }`, both sides immutable, v80) / `isolated`
  → an isolated subagent's base and latest snapshot trees (`{ childSessionId, baseTree, headTree }`,
  v158); omitted on the wire = `branch`, so an older client is unchanged), **`TurnChangeSet`** (one recorded agent run:
  `{ id, workspaceId, sessionId, startedAt, settledAt, baseTree, headTree, changes }` — what the run
  actually left behind, served by **`workspace.turns`** and pushed on **`turn.changed`**,
  `TURN_CHANGES_PROTOCOL_VERSION` = v80),
  **`GitCommit`** (a commit row of the scope menu's list), and **`BranchList`**: `remote` remains the
  canonical full-ref string list, while optional host-authored `remoteGroups` carries each configured
  remote and its `{ ref, branch }` rows for two-layer presentation. The field is additive so a newer UI
  falls back to full refs against an older host; a `null` remote group preserves tracking refs whose
  configuration was removed without inventing ownership in the browser. The two meanings of a workspace's base are
  **two fields**: `Workspace.baseBranch` is *creation provenance* (the ref the worktree was cut from — what
  the receipt's `branch · from baseBranch` shows; for a **user-owned** workspace, whose provenance isn't
  ThinkRail's to claim, it is the repo default as the *initial* review target and the UI shows no `from`)
  and the optional **`Workspace.diffBase`** is the *review
  target* (`workspace.setDiffBase`); every read resolves `diffBase ?? baseBranch` **server-side, in one
  place** — collapsing them into one field would make a re-pointed target lie about where the branch came
  from; **`ProviderStatus`/`ProviderStatusReport`**
  — the auth-provider status rows the Welcome strip renders (per-provider `configured` + auth `kind`:
  oauth / api-key / env / central / other — never credential values; `central` marks a built-in provider
  whose registration the JetBrains AI (Central) extension replaced, derived from registration identity
  alone, never from Central's configuration; plus `canOAuth`/`canApiKey`/`canLogout`,
  which gate the strip's in-app Sign-in / Sign-out affordances — `canLogout` is true only for a removable
  auth.json credential, false for env / runtime / models.json auth the host can't unset; optional
  `warnings`, v99: pi's global `warnings.*` switches keyed by the closed **`ProviderWarning`** code
  (`anthropicExtraUsage`), absent from older hosts, where the client treats them as on); the **in-app login wire** — **`LoginFrame`** (the streamed
  flow updates: `authUrl` / `deviceCode` / `select` / `prompt` / `progress` / `success` / `error`, which
  **accumulate** client-side, never a credential value), **`LoginPush`** (the `provider.login` frame,
  `{ loginId, providerId, frame }`) and **`LoginReply`** (`{ loginId, value }` — the browser's answer to a
  `select`/`prompt`); the JetBrains AI wire (protocol v43) — **`JbcentralStatus`**, nested on
  `ProviderStatusReport`, is the closed host-authored lifecycle: `absent`, `outdated`, `supported`,
  `configured`, `malformed-version`, `probe-failed`, `configuring`, or `load-failed`. Auth rides as a
  **`signedOut` flag on `supported`/`configured`**, and configured status also carries the closed
  **`proxyStopped`** observation; neither is a state of its own because credentials, proxy process health,
  and configuration are independent axes. Both flags are *positively observed negative
  facts* — unavailable or unreadable probes report `false`, so a client never renders a recovery demand the host did not
  substantiate. No proxy port, PID, URL, status text, or diagnostics cross the wire. Only
  parseable safe versions, closed probe/failure reasons, and the current action appear where relevant.
  `configuring` covers both a reviewed CLI action and the coalesced candidate rebuild for the newest watched
  artifact state, except that automatic rebuilds after a candidate failure keep `load-failed` until one
  applies; `configured` means the **current runtime for new work** applied that artifact.
  `load-failed.configured` says whether the latest observed global state requested Central, so the client can
  offer the closed Retry/Disconnect actions without receiving an artifact path. Historical live sessions may
  retain an older runtime and are deliberately outside this status. **`JbcentralInstall`**
  carries the host's per-OS `{platform,shell,command}` official install plan. **`JbcentralActionResult`** is
  the closed `applied` / `failed` union; failure reasons distinguish installation, version probe/support,
  Central action, artifact postcondition, and closed runtime-load failure without carrying messages. There
  are no pending, restart, blocked-session, recovery, migration, compensation, or reattachment outcomes. Raw
  stdout/stderr, generated extension content or paths, proxy URLs/secrets, diagnostics, affected-session ids,
  and raw PI models are structurally absent; server and web map codes to their own generic copy). Protocol
  v59 adds **`JbcentralQuotaSnapshot`**, the separate closed quota read: `hidden`, `available`, `stale`, or
  `unavailable`; only available/stale carry finite recurring `remaining` / `total` numbers and an observation
  timestamp. No account/plan/used/top-up/refill field or raw failure text exists;
  the **theme/config selection** — **`ThemeId`** is an open string on the wire, because the host persists
  opaque selections while the independently shipped web client owns the available manifest catalog;
  **`ThemeMode`** is the closed `"fixed" | "system"` behavior and **`SystemThemePair`** carries one opaque
  light id plus one opaque dark id. `AppConfig.theme` remains the reversible fixed choice in both modes;
  `AppConfig.systemThemePair` is absent until system mode is first configured, then survives returns to
  fixed mode. Effective appearance never crosses the wire: every system-mode client resolves the same pair
  against its own operating-system color scheme. `THEME_SYSTEM_PROTOCOL_VERSION` pins this to v58.
  These fields are additive on purpose: replacing `theme`
  with a nested object would break old clients (or create two fixed-theme authorities), while encoding a
  pair inside the opaque id would turn a simple id into an unvalidated mini-protocol. A later web client
  hides the controls against an older host using that feature-introduction constant;
  **`ComposerGrowthLimit`** (`"compact" | "roomy" | "half-chat"`) is the closed, server-synced composer
  height preference: 6 visual lines, 10 visual lines, or 50% of the mounted chat panel respectively;
  `"half-chat"` is the default, and the web owns translating these semantic ids into geometry;
  **`LINE_WIDTH_COLUMNS`** owns the shared 40–240 integer contract for the independently bounded
  chat/file visual wrap columns, with a per-**`LineWidthKind`** (`"chat" | "file"`) default of 80 / 120 —
  chat is a reading measure, files keep a code-width column; the wire still carries both values, so a
  default change needs no protocol bump; **`isLineWidth`** is the one validator consumed
  on both sides of the wire;
  **`SUBAGENT_SETTINGS_PROTOCOL_VERSION`** pins the global/workspace controls to their v57 wire
  introduction so a later web client hides them against an older host without comparing against the moving
  latest protocol; **`JBCENTRAL_QUOTA_PROTOCOL_VERSION`** likewise pins the v59 quota read + settings;
  **`WINDOWS_SHELL_SETTINGS_PROTOCOL_VERSION`** pins the v62 Windows-shell setting so a later web client
  hides it against a host that can preserve but cannot apply that config field;
  **`PLAN_REVIEW_SUBAGENT_PROTOCOL_VERSION`** pins the v67 review reshape — the reviewer chat is gone, so
  `TodoPlan.reviewerSessionId` and `ReviewComment.reflection` left the wire, `todo.startReview` returns
  a bare ack, and its detached failure arrives on the additive `review.failed` push (`ReviewFailedPayload`)
  since the review has no chat to carry it. An older client reads the dropped fields as absent, so the pin
  is what lets a client tell "this host has no reviewer chat" from "this host is older" rather than inferring it;
  **`AppConfig`** (`{ theme, themeMode, systemThemePair?, analyticsEnabled, analyticsConsentConfirmed, terminalReplayKb,
  terminalWindowsShell, composerGrowthLimit, questionPanelHeight, chatLineWidth, fileLineWidth, chatLineWidthBounded,
  fileLineWidthBounded, voiceInputEnabled, customLayoutPresets, worktreeDirectory?, defaultModel?, defaultEffort?, reviewModel?, reviewEffort?,
  favoriteModels, recentModels, reviewAutoFix, reviewAutoFixRounds, agentReviewEnabled, subagentsEnabled, subagentMaxConcurrent,
  subagentAccess, subagentMaxDepth, subagentBackgroundCommands, subagentPeers, subagentTreeTurns, subagentTreeTurnsMax,
  subagentTreeCostUsd, subagentHostMaxConcurrent, subagentStrongestModel, subagentFastModel,
  subagentAdvisorModel, jbcentralQuotaEnabled, jbcentralQuotaRefreshSeconds, disabledExtensions, extensionSettings, otherAgentSkills,
  onboardingDismissed, interfaceFont, codeFont, codeFontSize, terminalFontSize, codeLigatures, fontWeightOffset,
  keybindings, pullRequestFilters }` — an extensible
  bag; the five font fields join at v102 and normalize together through `normalizeFontSettings` (host load, web
  store, fonts runtime). `codeFontSize` keeps its v102 meaning (code blocks and the terminal; the editor and diffs
  render `editorDelta` smaller). **`terminalFontSize`** (**`TERMINAL_FONT_SIZE_PROTOCOL_VERSION`** = v143) is `null`
  by default — the terminal follows the code size — or a whole number in `TERMINAL_FONT_SIZE` (10–24,
  `isTerminalFontSize`); `normalizeFontSettings` reads anything else, or its absence, as `null`. It is purely
  additive, so nothing migrates: an older client never sends it and its saves leave a stored value alone, an older
  host keeps it as an unknown config key, and a client of an older host hides the row, since that host rejects the
  unknown key. The line-width fields join the wire at protocol v61, `terminalWindowsShell` at v62, and
  `voiceInputEnabled` (default `true`) with voice input at v107, and `questionPanelHeight`
  (**`QUESTION_PANEL_PROTOCOL_VERSION`** = v114; whole percents `QUESTION_PANEL_HEIGHT_PERCENT` 40–100,
  default 70 since 2026-11-17, `isQuestionPanelHeight`) caps the chat's interaction dock; a client of an older host hides
  the setting and uses the default. `onboardingDismissed` (v94, default `false`)
  records that the user finished or skipped the cold-start onboarding wizard, so it never returns.
  `otherAgentSkills` (**`OTHER_AGENT_SKILLS_PROTOCOL_VERSION`** = v108, default `false`) is the host-wide
  opt-in for other agents' user skill directories and Claude plugins: every listed skill is resent in every
  request, so a machine with several agents installed must not pay for their catalogs by default (#1210). A
  client of an older host reads the absent field as `true`, which is what that host does. **`DEFAULT_MODEL_PROTOCOL_VERSION`** pins
  v72's AppConfig `defaultModel`/`defaultEffort` and host-side default resolution; the Settings controls are
  hidden against older hosts. `defaultModel` is a full allowlisted `WireModel`, `defaultEffort` is an optional
  `ThinkingLevel`, and `settings.update` accepts `null` to clear either optional value.
  **`MODEL_PICKER_PROTOCOL_VERSION`** (v77) pins the picker's host-kept lists: **`favoriteModels`** (full
  `WireModel`s in the user's display order — the client writes the whole list through `settings.update`,
  identity by `sameModel`) and **`recentModels`** (newest-first, at most **`RECENT_MODELS_LIMIT`** = 5,
  **host-maintained**: it is excluded from `AppConfigUpdate`, and the host appends on every explicit model
  choice — a `session.create` that names a model and every `session.setModel`). Both default to `[]`, so a
  client gates only on the version, never on field presence. Snapshots in either list are re-pointed to the
  live catalog by the client before rendering; a model that left the catalog is simply not offered.
  `terminalWindowsShell`
  (`"auto" | "pwsh" | "powershell" | "cmd"`, default `"auto"`) is read only by `server/terminal` on
  Windows and ignored elsewhere — see
  `submodule-server-terminal`'s shell-selection decision for what each value spawns.
  **`PROJECT_TEMPLATE_PREVIEW_PROTOCOL_VERSION`** pins v63's additive project-located `template.list` /
  `template.get` reads, allowing Create Workspace to preview global plus current-checkout project templates
  without sending host paths; older hosts retain a global-only fallback.
  **`REF_RESOURCE_PREVIEW_PROTOCOL_VERSION`** (v135) adds an optional **`baseRef`** beside `projectId` on
  those reads and on `skill.list`: the host answers from the project's resources as they are at that ref (what
  a worktree cut from it will hold) instead of the current checkout, and falls back to the checkout when the
  ref does not resolve. The dialog sends it only on a v135+ host; an older host would ignore it. `themeMode` defaults to `"fixed"`
  and no pair, preserving both legacy configs
  and the explicit Dark default; `subagentsEnabled` is the host-wide subagent default (`true` for current
  behavior), overridden only by `Workspace.subagentsOverride`; `subagentMaxConcurrent` (whole number in
  **`SUBAGENT_MAX_CONCURRENT`** = 1–16, default 4, validated by `isSubagentMaxConcurrent`; on the wire from
  **`SUBAGENT_CONCURRENCY_PROTOCOL_VERSION`** = v79) is how many subagents one chat — and, from v150, each
  subagent — runs at once — more spawns queue — overridden only by `Workspace.subagentMaxConcurrentOverride`;
  the **subagent ceiling**
  (**`SUBAGENT_CAPABILITIES_PROTOCOL_VERSION`** = v149, validated by `isSubagentAccess`,
  `isSubagentDepth`, `isSubagentTreeTurns`, `isSubagentTreeTurnsMax`, `isSubagentTreeCostUsd`,
  `isSubagentHostMaxConcurrent`) is `subagentAccess` (`"read-only" | "verify" | "edit"`, ordered
  `SUBAGENT_ACCESS_LEVELS`, default `edit` — the most any subagent may do; a request for more is refused;
  `verify`, read-only plus the project's check commands, joins at v151 and an older host refuses it), `subagentMaxDepth` (`SUBAGENT_DEPTH` 1–4, default 2),
  `subagentBackgroundCommands` (default `true`), `subagentPeers` (v156, default `true`: chats may start peer
  chats), `subagentTreeTurns` (`SUBAGENT_TREE_TURNS` 1–10000,
  default 200, `null` = off), `subagentTreeTurnsMax` (the most a parent may raise a tree's budget to,
  default 600), `subagentTreeCostUsd` (0.01–10000 dollars, default `null` = off) and
  `subagentHostMaxConcurrent` (`SUBAGENT_HOST_MAX_CONCURRENT` 1–64, default 16, global only — runs across the
  whole host), and from v158 `subagentIsolatedMax` / `subagentIsolatedAgentApply` (Isolated subagents). The whole shape landed at v149 with only access in effect; from
  **`SUBAGENT_NESTING_PROTOCOL_VERSION`** = v150 every field does ([[module-pi-subagents]] Capabilities and
  Nesting): children spawn down to the depth, run background commands, share the per-request budgets, and the
  host cap holds. A workspace's raised `treeTurns` lifts the effective maximum with it; the cost cap has no
  maximum a chat may raise to; the **subagent models** (v151, global only) are `subagentStrongestModel` and
  `subagentFastModel` (`SubagentTierModel`: `"auto"`, the default, or a `WireModel`; `isSubagentTierModel`)
  and `subagentAdvisorModel` (`SubagentAdvisorModel`: `"strongest-other-provider"` — the default —,
  `"strongest-same-provider"` or a `WireModel`; `isSubagentAdvisorModel`, `SUBAGENT_ADVISOR_POLICIES`),
  value keys reset to their `DEFAULT_CONFIG` values; `isWireModelRef` is the shared structural check for a
  stored model; **`settleIdleDays`** (default `7`, `null` = never; on the wire
  from `WORKSPACE_SETTLE_PROTOCOL_VERSION` = v78) is the idle window after which a quiet workspace settles
  into its project's shelf — a host-wide number because "how long is quiet" is a habit, not a project fact;
  **`settledRemovalDays`** (default `null` = never, 1–365, `isSettledRemovalDays`; v144) is how long a row
  stays settled before the client suggests reviewing it for removal — opt-in because removal deletes chats;
  **`projectsFolder`** (default **`DEFAULT_PROJECTS_FOLDER`** = `~/thinkrail`, `isProjectsFolder`: at most 4096
  characters without NUL that, trimmed, is rooted — `~`, `~/…`, `/…`, a drive `C:\…` or a UNC `\\…` — so
  every consumer can resolve it; stored trimmed; on the wire from
  **`PROJECTS_FOLDER_PROTOCOL_VERSION`** = v136) is the host folder new projects, dialog clones and agent
  clones start in — a malformed update is refused with **`PROJECTS_FOLDER_INVALID`** — and
  **`projectsFolderNoticeShown`** (default `false`) is the host-owned marker that the first agent clone told the
  user about it: like `recentModels` it is absent from `AppConfigUpdate` (the agent's `open_project`, which
  refuses a host folder that is not a repository with **`PROJECT_NOT_REPOSITORY`**, sets it);
  **`worktreeDirectory`** (optional; `isWorktreeDirectory`: the same length and NUL rules, but absolute only —
  `/…`, `C:\…` or `\\…`, no `~`; stored trimmed; cleared with `null`; unset is `<dataDir>/worktrees`; on the
  wire from **`WORKTREE_DIRECTORY_PROTOCOL_VERSION`** = v145, and a malformed update is refused with
  **`WORKTREE_DIRECTORY_INVALID`**) is the root new managed worktrees go into as `<root>/<project slug>/<branch>`
  — it never moves existing worktrees ([[submodule-server-workspaces]]); `agentReviewEnabled` (default `false`, on the
  wire from `AGENT_REVIEW_SETTING_PROTOCOL_VERSION` = v68) gates the worker's in-session `request_review`
  tool and applies live to open sessions — the Review button is independent (see [[submodule-server-host-plan-review]]); `reviewAutoFixRounds`
  (whole number in **`REVIEW_AUTO_FIX_ROUNDS`** = 1–10, default 3, validated by `isReviewAutoFixRounds`; on the wire from
  **`REVIEW_FIX_ROUNDS_SETTING_PROTOCOL_VERSION`** = v137) caps how many automatic fix rounds one plan step gets while
  `reviewAutoFix` is on and, from v154, how many times a reviewer agent runs in one review loop whatever
  `reviewAutoFix` says — a client of an older host hides the row, since that host rejects the unknown key; `disabledExtensions` (default `[]`, on the wire
  from `EXTENSION_CATALOG_PROTOCOL_VERSION` = v82) names the host-registry extensions the user switched off —
  unknown names are kept and ignored, and the host applies it to new and open sessions (see
  [[submodule-server-extensions]]); `extensionSettings` (`ExtensionSettingValues`, default `{}`, on the wire from
  `EXTENSION_SETTINGS_PROTOCOL_VERSION` = v105) maps extension name → setting key → boolean for the settings
  an `ExtensionCatalogEntry` declares — an absent key means the descriptor's `default`, and
  `settings.update { extensionSettings }` merges per key; `pullRequestFilters` (default `{}`, from v133)
  maps a project id to the pull-request completion's last `PullRequestFilter` (`isPullRequestFilter`
  validates one; `DEFAULT_PULL_REQUEST_FILTER` is all open including drafts), and
  `settings.update { pullRequestFilters }` merges per project, `null` forgetting one; `keybindings` (`KeybindingOverrides`, default `{}`,
  on the wire from **`KEYBINDINGS_PROTOCOL_VERSION`** = v123) maps a command id — the app's or a web
  extension's — to the user's chords, replacing its defaults (`[]` unbinds, an absent id keeps them); an
  update replaces the whole map, unknown ids are kept, and a malformed value is refused with
  **`KEYBINDINGS_INVALID`** (a client bug Error Tracking tells apart); `customLayoutPresets` is the bounded
  resource-free catalog and is the **only** layout value synchronized by the host; current/default preset
  and group limits are web-local); `analyticsEnabled` is the additional-data preference and host gate,
  default `false`, while `analyticsConsentConfirmed` defaults `false` and records completion of the initial
  choice. `ANALYTICS_CONSENT_PROTOCOL_VERSION` pins this v65 contract so newer clients do not show a consent
  flow against older hosts that cannot persist it. The initial dialog first writes the enabled preference
  alone, then completion and the current preference together; Privacy Settings writes both together. An older
  client's preference-only write cannot create the new confirmation. The installation id remains entirely
  server-side; basic events are not controlled by either flag, see [[submodule-server-analytics]]) carries
  it with the **`DEFAULT_CONFIG`** fallback (persisted host-side
  as `config.json`, delivered in
  `server.welcome`, mutated via `settings.update`). Every new user chat receives the resolved model and
  effort explicitly, so the session agrees with `model.default`; explicit request fields win individually,
  while an effort-only request uses the configured or fallback model. Plan-review subagents keep their own model policy.
  **`SurveyInvitationResponse`** is the closed `"postpone" | "never"` action accepted from the automatic
  survey invitation. No usage count, eligibility, dismissal state, or client identity crosses the wire.
  Contracts deliberately exports no theme catalog enum/list/labels: a future manifest can mint an id
  unknown when the host was built, and a client missing it resolves a same-appearance bundled fallback;
  **`SpecGraphNode`/`SpecGraphSnapshot`** — the
  Specs-viewer read DTOs, **mirrored** (like `PiEvent`), never imported from `pi-spec-graph` — the wire
  carries only what the panel renders (`type`/`status` stay `string`: tolerate whatever is on disk);
  **`TodoItem`/`TodoGroupItem`/`TodoPlan`/`TodoArtifact`** + the **`TodoStatus`/`TodoOrigin`/
  `TodoArtifactKind`** unions — the in-chat plan
  DTOs, **mirrored** from `pi-todos/core` (never imported), carrying the chat's per-session TODO list.
  `TodoGroupItem` additionally carries **`status: TodoGroupStatus`** — the group's *task* lifecycle
  (`pending`/`active`/`done`), **derived by the host** from the steps (`pi-todos`' `groupStatus`) rather than
  stored: shipping it means the truth table has one home and no client re-derives it. A `commit`
  artifact additionally carries **`files?: GitFileChange[]`** (path + status + `+/−` — the same rows
  the Changes panel renders at the commit scope) — host-derived from git by `todo.list`'s decoration
  (same one-home rationale), never stored; absent = the sha no longer resolves, degrade silently.
  `TodoItem.summary` / `TodoPlan.summary` are the agent's completion notes (per step / whole plan, as
  stored) and `TodoItem.verification` the separate self-reported check line (exact command + result, or
  "not verified" — clients render it as a badge labeled as the agent's own claim, never a host gate).
  `TodoItem.commitSubject` is the third stored done-time field: the git subject the host commits the
  item's delta under (the `title` is the plan step for the panel, this is the line that lands in the
  repository's history — see [[submodule-server-todos]]). It is on the wire because the DTO mirrors the
  stored item, not because any client renders it today; **`TodoItem.review?: TodoReviewInfo`** (+ the **`TodoReviewState`** union) is the host-derived
  review decoration, present only on reviewable items (those with a host change set): `state`
  (`unreviewed`/`reviewed`/`changes_requested` — `unreviewed` = no stored record), `revision` (commit
  count — 1 TODO = N commits), `unreviewedShas` (commits since the user's watermark — the "changed since
  review" delta), `feedback` + `at`. Review state lives in a host sidecar, never the agent-writable plan;
  see [[submodule-server-todos]]. **`TodoPlan.unattributed?: GitFileChange[]`** is the host-derived
  remainder shipped by the same `todo.list` decoration, present only when non-empty: the worktree's
  uncommitted rows attributed to no item of the plan — the changes that would otherwise be invisible in
  the review map (derivation and rationale: [[submodule-server-todos]]).
  **`TodoPlan.adoptedCommits?: TodoItem[]`** is the committed counterpart, shipped by the same
  decoration and present only when non-empty: the `base..HEAD` commits owned by no item, surfaced as
  **wire-only `done` items** (`origin: "adopted"`, `id: "commit:<sha>"`, one `commit` artifact) so a
  chat that committed without planning still shows — and can review — that work. They are never stored;
  the **`"adopted"`** member of `TodoOrigin` exists only on the wire (derivation: [[submodule-server-todos]]).
  **`DelegationRunDetails`** + the **`DelegationRunStatus`** union — the subagent Agent-card DTO,
  **mirrored** from `pi-delegation` (never imported): rides `tool_execution_update.partialResult`
  (REPLACE), the final `Agent` tool result, and the `subagent-completion` custom message; the
  child transcript itself is read via `subagent.getTranscript`, keyed
  `(workspaceId, parentSessionId, childSessionId)` — its result also carries the run's current
  registry `status` (absent once the host no longer knows the run), the client's poll-while-live
  signal. The completion message's tag + pairing live in
  `wsProtocol` (the value-bearing half), mirroring the tool-response posture exactly: the
  **`SUBAGENT_COMPLETION_CUSTOM_TYPE`** constant (mirrors `pi-subagents`' `SUBAGENT_COMPLETION_MESSAGE`,
  never imported — the DTO posture again), **`SubagentCompletionMessage`** (the compile-held tag↔details
  shape, its details **`SubagentCompletionDetails`**: the run details plus the optional
  **`CompletionDelivery`** marker mirrored from `pi-subagents`) and the shared
  **`isSubagentCompletionMessage`** guard — wire data is untrusted, so the
  details validate through **`isDelegationRunDetails`** (domain): the **closed status union**, every
  required **numeric usage field**, `durationMs`, every present optional display field as a string, and a
  present `thinkingLevel` as one of pi's closed levels, never just "an object is present" (PR #303 review finding). That validator is the one home for the
  shape check — the web's Agent-card reader
  narrows through it too — plus **`customMessageText`** — the one text extraction over
  `WireCustomMessage.content` (string | blocks; a malformed block reads as empty), shared by the web's event reducer and hydration so the
  background result row's report text derives once.
  **User runs (v152, `SUBAGENT_USER_RUN_PROTOCOL_VERSION`).** `subagent.start({workspaceId, sessionId,
  agent, task}) → {childSessionId}` starts a detached child of the chat for the user with no turn by the
  chat's model ([[module-pi-subagents]] User runs); it fails with `SUBAGENT_REFUSED` (the refusal text as
  the error message), `SUBAGENT_NOT_READY` or the usual `RESOURCE_UNAVAILABLE`. It answers once the child
  exists, so an isolated agent's answer waits for its worktree: the client waits
  **`SUBAGENT_LAUNCH_TIMEOUT_MS`** for it and for `subagent.decidePlan` — the host's
  **`ISOLATED_COPY_TIMEOUT_MS`** (one dependency folder's copy-on-write copy) plus
  **`ISOLATED_SETUP_TIMEOUT_MS`** (the project's setup command when nothing could be copied) plus one
  `SLOW_GIT_TIMEOUT_MS` — so a slow setup never reads as a failed launch the user would resubmit. At launch the chat records a
  **`SUBAGENT_USER_RUN_CUSTOM_TYPE`** (`subagent-user-run`) message whose **`SubagentUserRunDetails`**
  (`childSessionId`, `roleName`, `task`) validate through **`isSubagentUserRunMessage`**; it never opens a
  chat round (`opensChatRound`). The run's summary and completion carry the optional `startedBy: "user"`
  (`SubagentResourceSummary`, `SubagentCompletionDetails`), and a catalog entry carries `modelInvocable:
  false` for an agent only the user may start (absent = the chat's agent may too). An older host lacks all
  of it, so the client checks the version before offering `@agent`.
  **Plan decisions (v153, `PLAN_DECISION_PROTOCOL_VERSION`).** A run that wrote a plan carries
  `plan: SubagentPlan` (`path`, `writtenAt` = the file's rounded mtime right after the write) in its
  `SubagentCompletionDetails` and in its `Agent` / `get_subagent_result` result details; **`readSubagentPlan`**
  is the one defensive reader. `subagent.decidePlan({workspaceId, sessionId, childSessionId, planPath,
  decision, model?}) → PlanDecisionDetails` records the user's one decision on a plan of that chat:
  `decision` is a **`PlanDecision`** (`PLAN_DECISIONS`: `here` | `worker` | `isolated` (v158) | `best-of`
  (v159) | `aside`, checked by **`isPlanDecision`**; `best-of` is recorded by `subagentBatch.startBestOf`
  and refused here), `model` (a `provider/id`) only with `worker` / `isolated`. It fails with **`PLAN_DECIDED`** (a decision
  for that plan exists or is in flight), **`PLAN_NOT_FOUND`** (no such plan in the chat, or its file is
  gone) or the `subagent.start` codes for a worker. The chat records a **`PLAN_DECISION_CUSTOM_TYPE`**
  (`plan-decision`) message whose **`PlanDecisionDetails`** (`childSessionId`, `planPath`, `writtenAt`,
  `decision`, for `worker` `workerSessionId` and the chosen `model`, for `best-of` (v159) `batchId`) validate through
  **`isPlanDecisionMessage`**; only `here` opens a chat round (`opensChatRound`), as it wakes the chat.
  **`planDecisionKey(path, writtenAt)`** names one plan as written — the same file rewritten later is
  another plan with its own decision — and is the key host and client both match decisions by.
  **Review loops (v154, `REVIEW_LOOP_PROTOCOL_VERSION`).** A run of a `report: findings` agent (the
  reviewer) carries `reviewLoop: SubagentReviewLoop` (`id`, `round`, `rounds` — the loop's limit, `costs` —
  each round's cost so far) in its completion and its `Agent` / `get_subagent_result` result details;
  **`readSubagentReviewLoop`** is the one defensive reader. Its findings are `ReviewComment`s with
  **`loop: ReviewLoopRef`** (`id`, `round`, `childSessionId`), and the latest decision on one is its
  **`triage: ReviewTriage`** (`action` `fix` | `dismiss` | `escalate`, optional `reason`, `by` `agent` |
  `user`, `at`). `resolve_comment` records a **`ReviewAgentOutcome`** (`resolved` | `dismissed` |
  `escalated`). **`review.commentOverride({workspaceId, commentId, action, note?}) → ReviewComment`** is the
  user's override (`ReviewOverrideAction`, **`REVIEW_OVERRIDE_ACTIONS`** `fix` | `dismiss`, checked by
  **`isReviewOverrideAction`**); the chat receives it as a `todo-review-fix` message whose
  `ReviewFixDetails.override` names the action (its `itemId` / `itemTitle` are then empty).
  **Subagent questions (v155, `SUBAGENT_QUESTIONS_PROTOCOL_VERSION`).** A run's summary carries
  `questions?: SubagentQuestionSummary[]` (`questionId`, `question`, optional `options` / `context` /
  `approval`, `path` — the asker's role lineage below the chat, `route` `parent` | `user`, `state` `open` |
  `answered` | `declined` | `cancelled` | `interrupted` (archived after a restart), `answeredBy`, `answer`,
  `overridden`, `askedAt`, `answeredAt`) ([[module-pi-subagents]] Questions). A question waiting for the user
  is the session's `needsInput` arm **`subagent-question`** (below); **`subagent.respond({workspaceId,
  sessionId, questionId, response, override?}) → Ack`** answers it — `response` is a plain answer string or
  the result the dock's `ask_user_question` card produced, and `override` replaces an answer the subagent's
  parent gave. A question that no longer takes that reply fails with **`QUESTION_CLOSED`**; an unknown chat
  or question with `RESOURCE_UNAVAILABLE`. A parent's held question is a **`SUBAGENT_QUESTION_CUSTOM_TYPE`**
  (`subagent-question`) message in its transcript.
  **Peer chats (v156, `PEER_CHATS_PROTOCOL_VERSION`).** A chat another chat started as its peer
  ([[module-pi-subagents]] Peers) carries **`peerOf: PeerLink`** on its `SessionSummary` and
  `SessionStateRecord` (`spawnerSessionId`, `roleName`, `notify` — a **`PeerNotify`** `auto` | `stuck` | `off`,
  **`PEER_NOTIFY_POLICIES`**, checked by **`isPeerNotify`** — `access`, the peer's effective file access, and
  `orphaned: true` once the spawner is deleted, which also reads `notify: "off"`); a `session.created` with it
  is how a client learns a peer appeared. **`session.setPeerNotify({workspaceId, sessionId, notify}) →
  {peerOf}`** changes the policy; an orphaned peer fails with **`PEER_ORPHANED`**, anything else unknown with
  `RESOURCE_UNAVAILABLE`. A spawner's **`SessionResources.peers?: PeerResourceSummary[]`** lists its peers
  (`sessionId`, `roleName`, `title`, `state` — a **`PeerState`** `working` | `needs-you` | `idle` — `notify`,
  and `lastReport` `{outcome, text, at}`). The peer's run-opening task is a **`PEER_TASK_CUSTOM_TYPE`**
  (`peer-task`) message whose **`PeerTaskDetails`** (`spawnerSessionId`, optional `spawnerTitle`,
  `roleName`, `task`) validate through **`isPeerTaskMessage`**; what it reports is a
  **`PEER_REPORT_CUSTOM_TYPE`** (`peer-report`) message in the spawner whose **`PeerReportDetails`**
  (`peerSessionId`, `roleName`, `title`, `outcome` — a **`PeerOutcome`** `completed` | `failed` | `length` |
  `interrupted` | `stopped` | `needs-user` — and `delivery`) validate through **`isPeerReportMessage`**.
  `AppConfig.subagentPeers` (default true) and the workspace's `SubagentCeilingOverride.peers` resolve to
  `SubagentCeiling.peers`. All of it is optional, so an older client ignores it; no legacy projection.
  **history-search read DTOs** — **`HistoryScope`** (the overlay's cycle: this chat → workspace →
  project → everywhere); **`PromptHit`** (a recalled prompt; carries optional `messageIndex` +
  `anchorText` — the kept-newest occurrence's jump anchor) and **`MessageHit`** (a full-text
  conversation match; assistant-only — a user-role hit only ever duplicates its own `PromptHit`'s text,
  so the jump affordance lives there instead; `messageIndex` anchors jump-to-message into
  `session.getMessages` order, `anchorText` makes the anchor drift-tolerant), and
  **`HistorySearchResult`** (the prompts + full-text messages sections, with totals and indexing status);
  the **search palette DTOs** (`SEARCH_PROTOCOL_VERSION`, v106): **`SearchKind`** (`transcript` / `file` /
  `spec` / `section` / `plan` — chats and workspaces are the palette's own rows; `section` from
  `SPEC_SECTIONS_PROTOCOL_VERSION`, v113, a ranked spec section that replaced a spec's line-level body hit), **`SearchContext`** (the active workspace + context project the
  host turns into its one file/spec root), **`SearchHit`** (a union per kind over **`SearchHitBase`** — a stable
  `kind:id[:locator]` id, title / subtitle, the shared matcher's `MatchTier` + `score` and highlight `ranges`
  so the browser merges host hits with its local ones by the same rule, and the `projectId` / `workspaceId`
  every hit opens in — with each kind's own required target: a file's root-relative `path` and byte `size`
  when readable, a spec's `path` / `specId` / `size` (its title, id or path matched), a section's `path` / `specId`, its
  best line as `snippet` and **`SearchHitSection`** — the heading trail, its 1-based `line`, and how many of
  the query's words the section holds (`matched` of `terms`) — a plan's `sessionId`, a transcript's `sessionId` / `messageIndex` + `anchorText`; a size lets the client
  decline to preview a large file; nothing else rides the wire — sort keys stay on the host), **`SearchGroup`** (one per kind:
  capped `hits`, the true `total`, a lifecycle `state` — `ready`, `indexing` (never loaded: the client
  polls), `refreshing` (a reload runs behind these hits: the client re-asks quietly), `failed` (the last
  good hits may stay) — and an independent **`SearchGroupCut`**: `time` when the scan ran out of budget,
  `fileList` = how many files of the root are listed when a limit cut the list), **`SearchQueryResult`** (the groups), **`SearchPreviewTarget`** / **`SearchPreviewResult`** (the
  `chat` target only, with the hit's `anchorText` so the host can re-find a message compaction moved: a
  bounded transcript window or `unavailable` — files and specs render client-side over `fs.readFile`), and the limits `MAX_SEARCH_QUERY_LENGTH`,
  `MAX_SEARCH_GROUP_LIMIT`, `MAX_SEARCH_PREVIEW_BYTES` (the preview pane's
  read cap); the matcher gains the `content` tier for
  body/transcript matches, always below every field tier; the **Find in Files DTOs**
  (`TEXT_SEARCH_PROTOCOL_VERSION`, v112): **`TextSearchMatch`** (a matching line — 1-based `line`, the
  first match's 1-based UTF-16 `column` + `length` so a client can open the file at it, the line `text`
  cut around that match and the `[start, end)` `ranges` of every match inside it), **`TextSearchFile`**
  (one root-relative `path` with its matches, the grouping unit), **`TextSearchBatch`** (the `seq` it
  answers, the `root` workspace the paths belong to, a slice of files, and on the last batch
  `done: { reason: TextSearchEnd, files, lines }` — `complete` / `limit` / `failed`) and the limits
  **`TEXT_SEARCH_LIMITS`** (`lines` 2 000 matching lines, `fileBytes` 1 MB, `lineChars` 400,
  `minQuery` 2, `maxQuery` 200 — the host enforces them, the client renders them);
  the **review DTOs** — **`Review`** (one open review per workspace; `baseSha` — the reviewed diff's
  ORIGINAL side (the branch range's fork point, what that diff actually displays — never the target's
  tip, which can carry upstream commits the review never showed) pinned to a **full commit oid at
  creation**, immutable for the review's life — plus **`fileSessions`**, key → that
  key's review chat: one chat per file, pinned on first send, the **empty key** being the anchorless
  whole-change-set bucket, pinned the same way so a second overall remark continues one discussion —
  and **`doneFiles`**, same keys: files whose review the user marked finished, so a fully-resolved
  file leaves the list only on their say-so; optional **`guide`** — a **`ReviewGuide`**: the newest
  plan-step verdict's `summary`, its ordered `readingOrder` of `ReviewReadingStep { path, why }`, the
  verdict and provenance, host-written so the Changes review tab can walk the reviewer's story), **`ReviewComment`** (`kind`
  inline/diff/file/review; `status` draft/sent/resolved/
  dismissed — orthogonal to **`anchorState`** anchored/moved/outdated; per-comment `sessionId` — the
  chat it was sent into; a review loop finding's `loop` and `triage`, v154 above), **`ReviewAnchor`** (`path` + `side` + `contentHash` + an ordered **`ReviewSelector`**
  fallback chain: `lineRange` / `textQuote` / `diffHunk` / `structural` / `region` — `structural` is the
  typed-by-scheme slot for document models with stable identities (`json-pointer`, `ipynb-cell`,
  `table-cell`, `md-heading`, plus whatever scheme a renderer mints: unknown schemes cross the wire
  verbatim, only the shape is checked) and `region` is normalized `0..1` geometry with an optional
  1-based `page` for paged media, so a comment can name an image region or a notebook cell instead of a
  line; Ask-agent hunk comments populate `diffHunk` with the exact displayed hunk header, and `contentHash` is sha-256 over the
  resource's BYTES (byte-identical to the former text hash for valid UTF-8).
  **`REVIEW_RICH_ANCHORS_PROTOCOL_VERSION`** pins the additive `region` member and the now-populated
  `structural` slot to v74, so a renderer-rich client tells a host that preserves them from one that
  predates them instead of having a region anchor silently dropped; a `side: "base"` anchor additionally carries **`baseRef`**, the ref
  its lines and fragment were captured against, since the two diff sides are two line spaces, plus the
  **`scope`** it was captured in — the diff identity that reopens the one surface rendering that blob),
  **`ReviewSnapshot`** (`{ review, comments }` — the `review.get`
  read and, with `workspaceId`, the `review.changed` push payload **`ReviewChangedPayload`** —
  full-snapshot so replay is idempotent);
  **prompt-template DTOs** — **`TemplateScope`** (`"global"` | `"project"` — where a template lives),
  **`TemplateInfo`** (metadata only: name, optional `description`/`argumentHint`, `scope`, `filePath` —
  what `template.list` returns; deliberately body-free so a listing never ships every file's full text),
  and **`Template`** (`TemplateInfo` + full `content` — frontmatter + body — the by-name
  `template.get`/`template.save` shape);
  **layout preset DTO** — portable **`LayoutPreset`**, the bounded resource-free frame grammar synchronized
  in `AppConfig.customLayoutPresets`: center topology, left/right/bottom group geometry, visibility/folds,
  bottom alignment, and singleton tools (`plan`, the TODO List, is accepted from
  `LAYOUT_PLAN_PRESET_PROTOCOL_VERSION` = v94, `artifacts` from `ARTIFACTS_PROTOCOL_VERSION` = v121, `context`
  from `CONTEXT_BREAKDOWN_PROTOCOL_VERSION` = v146, `resources` — the Resources tool — from
  `RESOURCES_TOOL_PROTOCOL_VERSION` = v147), but no workspace, file, diff, chat, document, terminal, preview,
  attention, or current/default-selection identity. Every current-layout type—including the projected
  `WorkspaceLayoutDocument`, `WorkbenchFrame`, and `WorkspaceViewState`—is web-local and deliberately absent
  from contracts. There is no current-layout method or push channel.
- **nativeClient.ts** — type-only optional native-client capabilities outside the host wire. The desktop
  update bridge exposes a monotonic state snapshot, prompt check/download/install actions, failed-operation
  identity, and state subscription without exposing feed selection. Available, byte-transfer, preparation,
  ready, and installing are distinct states. While installing, the snapshot carries a coarse install step
  and a bounded log of structured events (`diagnostic` alone carries raw SDK text). After a relaunch it carries the durable last-install result as data, never as display
  text: outcome, from/to version, native failed step, raw cause, and saved log. Only
  `dismissInstallResult()` clears it. The window-controls bridge exposes the same
  snapshot/action/subscription shape for window state. The shortcuts bridge pushes quit-hint changes
  (`hidden` / `armed` / `release` / `quitting`) and `NativeCommand` ids (today `close-item`, close the
  focused in-app item, and `open-settings`, open Settings unless a modal is open), and its one action `quit()` asks the host for an ordinary coordinated quit. The
  notification bridge exposes `show({ title, subtitle?, body, silent? })` (fire-and-forget OS notification,
  no callback or id) and an optional `isWindowFocused()` that reports OS-level window focus — true even
  when DevTools has renderer focus, unlike `document.hasFocus()`. The deep-link bridge pushes
  `NativeOpenFileRequest` (`file`, `line`, optional `column`) from an OS `thinkrail://` URL; it is a
  desktop-only subscription seam, not host-wire state. The page-zoom bridge's action
  `request(action, source?)` asks the native side to step (`in` / `out`) or reset its page zoom and returns
  nothing; `source` (`NativePageZoomRequestSource`: `shortcut` / `wheel` / `palette` / `settings`) says who asked.
  `current()` is the last zoom the native side reported (`null` before the first report) and
  `subscribe(listener)` reports each zoom it applies with its `NativePageZoomSource` (a request source,
  `gesture` for a finished pinch, or `restore` for the remembered zoom re-applied on load). The web keeps no
  zoom state of its own: it reads these. `NativePageZoomAction` is the one definition of the actions; the
  desktop's zoom chords send the same ones. The clipboard bridge's one action `read()` answers what the
  system clipboard holds when the webview hid it from a paste: an image (its MIME type and bytes), the files
  a file manager copied (path, name, size, and an image file's bytes while they fit the read's budget),
  `oversized` (an image past that budget), `unreadable`, or nothing. A browser
  connection has none of these bridges and renders none of their affordances.
- **quitConfirmation.ts** — the single home of the quit-confirmation gesture shared by the desktop main
  process (macOS Cmd+Q, key state polled through CoreGraphics) and the web shell (Linux Ctrl+Q, key state
  from keydown/keyup). `QUIT_CONFIRMATION` holds the 1200 ms hold, 500 ms double-press window (measured from
  the first release), and 40 ms poll. `createQuitConfirmation` is the state machine over injected
  `readHeld` / `canShowHint` / `now` / `every` / `onHint` / `quit`: `press(held)`, `sync()` (re-read held
  now), `cancel()` (a confirmed gesture quits, an unconfirmed one hides), idempotent `quitNow()`, and `reset()` (back to idle, hint hidden; for a client whose quit request failed). A
  quit fires only once the chord is released. It lives here, not in `shared`, because `apps/web` may import
  only contracts and two copies of the gesture would drift; it is framework-free and touches no global,
  so it stays within the no-runtime-deps rule. Each client keeps only a thin key-state adapter.
- **`HostUpdateNotice`** — the optional host-wire CLI lifecycle: current version, newer available version,
  channel, and an optional closed `available | running | succeeded | failed` status (absent means the legacy
  v64 advisory). `host.updateAvailable` publishes full replacements. Protocol v70 adds parameterless
  `host.update`; no output, arbitrary diagnostic, feed URL, artifact, platform path, or shell command crosses
  the wire.
- **wsProtocol.ts** — `WS_METHODS` (`project.*` — incl. **`project.close`** (mark the stable record
  closed without deleting associated state), **`project.rename`** (`{ id, name }` → the updated `Project`;
  changes only the display `name` — path, slug, and id stay — and broadcasts the full `project.updated`;
  `PROJECT_RENAME_PROTOCOL_VERSION` pins its v85 introduction so a newer client omits the action against
  an older host), **`project.move`** (`{ id, targetId, placement: "before" | "after" }` → the moved
  `Project`; places one open repository project next to another — never the Chats container — and
  broadcasts each record whose `rank` changed; `PROJECT_ORDER_PROTOCOL_VERSION` pins its v117
  introduction), **`project.inspect`** (classify a path) + **`project.init`**
  (`git init` + commit, then open) + **`project.create`** (`{ parentPath, name, displayName? }` → the opened
  `Project`: make the folder `name` under `parentPath`, creating missing parents, then the same bootstrap as
  init, and name the project `displayName` — what the user typed — when it differs from the folder;
  `ONBOARDING_PROTOCOL_VERSION` pins its v94 introduction together with `AppConfig.onboardingDismissed`
  and `provider.detect`). **`PROJECT_CLONE_PROTOCOL_VERSION`** (v95) gates
  **`project.cloneDestination`** (`{ parentPath, name }` → `{ path }`, resolved absolute destination
  after host validation), **`project.clone`** (`{ operationId, url, parentPath, name, depth? }` →
  opened `Project`, or `null` after cancellation and cleanup), and **`project.cancelClone`**
  (`{ operationId }` → ack). Operation ids are scoped to the requesting client; cancelling an absent
  operation is harmless. Clone revalidates the destination, so preview never reserves it. Reconnect
  replays the original request; a 30-minute host deadline is shorter than the client's 31-minute wait.
  + **`project.hasSpecs`** (lazy per-project "contains a registered
  spec?" for the Welcome screen — a full-tree walk, so requested only for the shown project,
  never eagerly for every project) / `workspace.*` — notably **`workspace.list { projectId,
  includeDiffStats? }`**, where omitted/true preserves the existing full rows with computed aggregates and
  `false` returns the same authoritative membership/order without the synchronous per-workspace diff-stat
  fan-out used nowhere by navigation restoration / `fs.*` (**`fs.readFile`** answers
  `{ content, meta: ResourceMeta }`; with `maxBytes` (v106, the search palette's preview) a larger file is
  refused with `FILE_TOO_LARGE` before it is read) / `git.*` / **`spec.graph`**
  (the Specs-viewer whole-graph read, per workspace) / **`todo.*`** — **`list`**/**`add`**/**`update`**/
  **`remove`**, the chat's per-session TODO plan (keyed by `workspaceId` + `sessionId`; `add` tags the
  item `origin:"user"`), plus the review ops **`review`** (approve: record `reviewed` + the sha
  watermark), **`requestFix`** (record `changes_requested` + feedback, then the host fires the fix
  package into the item's own chat — detached, rolled back on a pre-turn rejection) and
  **`startReview`** / **`reviewAll`** (the AGENT review: a hidden review subagent gets the item's
  package and returns a structured verdict; findings arrive as `author: "agent"` review comments;
  `TodoItem.review` carries `reviewing` while the verdict is pending and `reviewedBy` on an agent
  approve. `reviewAll` reports the count it started, and `alreadyRunning` when the plan's serial chain
  is still busy) / **`terminal.*`** — **`reserve`** (idempotently establishes a host-catalog tab
  without starting its PTY; `INITIAL_TERMINAL_TAB_KEY` names the one host-seeded tab that every frontend
  may place passively) / **`attach`** (idempotent get-or-create keyed by `(workspaceId, tabKey)`,
  returning `created` + the `replay` to repaint; the only way a PTY is born, and it replaced
  `create`+`alive`) / **`list`** (the host owns the tab list) / `write` / `resize` /
  **`close`** (by `tabKey`, refusing a busy shell unless `force`) / **`resolvePaths`** (v142,
  **`TERMINAL_LINKS_PROTOCOL_VERSION`**; the terminal's Mod+click link lookup: `{ id, candidates }` — the PTY id
  plus at most **`MAX_TERMINAL_PATH_CANDIDATES`** (64) path strings of at most **`MAX_TERMINAL_PATH_LENGTH`**
  (4096) each, exactly as printed minus any `:line:col` — answers `{ targets }`, one **`TerminalPathTarget`** per
  candidate in order: `{ kind: "file" | "dir", relPath }` (worktree-relative, POSIX) for an entry that exists
  in the PTY's own workspace, else `{ kind: null, relPath: null }`. Which workspace owns a path is the same
  answer `workspace.resolvePath` gives, so a path inside another open workspace, under `.git`, outside every
  workspace, or reached through an escaping symlink is never confirmed and the answer cannot probe the rest of
  the disk; the lookup never creates or provisions a workspace. An unknown id, or a PTY attached to another client
  (the attachment `write` and `resize` require), is the same error, and a malformed
  candidate list is rejected before any candidate is looked up) / `model.list` + **`model.refresh`** (awaits the host's
  single-flighted catalog refresh and returns **`RefreshedModels`** — the post-refresh list plus
  **`complete`**, whether that pass settled inside the host's capped wait, since only a settled list is
  authoritative; `force` bypasses pi's 4h freshness throttle, so a user-initiated refresh actually fetches) /
  **`model.default`** (the host-resolved model and compatible effort: AppConfig's default model when
  available, otherwise the first model in the host's settled available list, otherwise `null`; effort is
  `defaultEffort ?? "medium"`, clamped with Pi's `clampThinkingLevel` when a model exists) /
  **`model.contextSettings`** / **`model.setContextWindow`** (v76; both return
  **`ModelContextSetting[]`** — the eligible OpenAI models' `provider`/`id`/`name`, pi's effective
  `contextWindow`, and the explicit models.json `override` or `null` for pi's default. The mutation takes
  `{target: "available" | {provider,id}, contextWindow: number | null}`: `null` removes the override;
  a number must satisfy **`isModelContextWindow`** within the target's
  **`modelContextWindowLimits(provider)`** — **`MODEL_CONTEXT_WINDOW_LIMITS`** (272,000–1,000,000) for
  `available` and every provider but a custom server's — the app's editing policy rather than a verified
  provider capacity, enforced on both sides. From **`CUSTOM_MODEL_CONTEXT_PROTOCOL_VERSION`** (v116) the
  list also carries every available `custom-*` provider model (`isCustomEndpointId`), editable only by a
  targeted save within **`CUSTOM_MODEL_CONTEXT_WINDOW_LIMITS`** (1,024–10,000,000: a guard against typos,
  wide enough for any served window); an older host refuses that target as ineligible. External values
  outside a range are read without clamping, and the `available` target covers only settings
  **`isSharedModelContextTarget`** accepts (not a custom server's, and no override or one inside the
  range): an override the app could not have written is changed only by naming its `{provider,id}`. Saves emit the
  existing `provider.changed` invalidation; no AppConfig state or raw configuration crosses the wire) /
  **`cacheWarming.get`** / **`cacheWarming.set`** (v111, `CACHE_WARMING_SETTINGS_PROTOCOL_VERSION`; both
  return a **`CacheWarmingSetting`** — pi's `cacheWarming` mode, one of **`CACHE_WARMING_MODES`** `off` /
  `streaming` / `idle` tested by `isCacheWarmingMode`, and `source`: `user` when pi's global `settings.json`
  names it, `default` when the host's own default, **`DEFAULT_CACHE_WARMING_MODE`** (`streaming`), applies. The mutation takes `{mode}`; a write pi's
  settings loader would silently skip fails with **`CACHE_WARMING_WRITE_FAILED`**. The value lives only in
  pi's file; no AppConfig field mirrors it) /
  **`customEndpoints.list`** / **`customEndpoints.probe`** / **`customEndpoints.save`** /
  **`customEndpoints.remove`** (v101, `CUSTOM_ENDPOINTS_PROTOCOL_VERSION`; the user's OpenAI-compatible
  servers stored as pi `models.json` providers whose ids carry **`CUSTOM_ENDPOINT_ID_PREFIX`** (`custom-`,
  tested by `isCustomEndpointId`). A `CustomEndpointModel` carries only what a server reported —
  `contextWindow` / `maxTokens` / `reasoning` / `vision` / `chatTemplateThinking` are `null` when it did
  not say (distinct from an explicit `false`, so a re-detect can clear a capability), and a `tools` hint is
  never saved. A listed `contextWindow` is the detected one; a window the user set is a
  `model.contextSettings` override and never travels in a draft. `chatTemplateThinking` is additive on the wire: a draft without it is read as `null`, so an
  older client never changes a saved thinking format. Probing takes `{baseUrl, apiKey? | endpointId?}` (an `endpointId` without `apiKey` reuses
  that endpoint's saved key host-side, only for its unchanged address) and returns either the normalized
  `baseUrl` with the models, or a closed `CustomEndpointProbeFailure` (`invalid-url`, `unauthorized`,
  `timeout`, `unreachable`, `not-openai` with an optional HTTP `status`, `no-models`) so the client
  localizes it. Saves take a `CustomEndpointDraft` (absent `id` = add; absent `apiKey` = keep, `""` =
  clear). From v138 (`CUSTOM_ENDPOINT_API_PROTOCOL_VERSION`), `CustomEndpointApi` is the closed choice
  `openai-completions` / `openai-responses`: a draft's optional `api` selects the provider API; omission
  preserves an existing API or defaults a new server to Chat Completions. Every list/save/remove returns
  `CustomEndpoint[]` (`id`, `name`, `baseUrl`, `api`, `hasApiKey` rather than the key, models); `api` is
  optional only because older hosts omit it, meaning Chat Completions. Clients connected to an older
  host omit the field and cannot select Responses. A save or removal that changes `models.json` emits
  `provider.changed`) /
  **`model.clampThinking`** (pi's
  `clampThinkingLevel` for a `{model, level}` pair — the pre-session picker's effort adjustment, so no
  client re-derives pi's policy) / **`provider.status`**
(the auth-provider status report; every read revalidates host-side) / **`provider.detect`** (v94: the
  **`DetectedAccount`** list — accounts other local tools are already signed in to, each naming the pi
  provider whose own sign-in it suggests plus an optional plan label; a hint only, never a credential) /
  the **`provider.*` in-app login**
  (**`loginStart`** — mints a `loginId` and runs pi's login flow **detached** (`type` `"oauth"` |
  `"api_key"`, issue #97 — both auth routes ride one channel; a flow can take minutes and must
  not sit on the request nor block the WS pump) / **`loginReply`** — answers a live `select`/`prompt`,
  correlated by `loginId` / **`loginCancel`** / **`logout`** / **`disableWarning`** (v99,
  **`PROVIDER_WARNINGS_PROTOCOL_VERSION`**: `{ warning: ProviderWarning }` turns off pi's global
  `warnings.<warning>`, the chat notice's "Don't warn again"; no client-side way to turn it back on) /
  the **JetBrains AI** set **`jbcentralConnect`** / **`jbcentralDisconnect`** /
  **`jbcentralStartProxy`** / **`jbcentralUpdate`** / **`jbcentralLogin`** (native global Central actions
  returning `JbcentralActionResult`; none accepts an executable, artifact path, output, URL, or secret from
  the client) / **`jbcentralQuota`** (v59; optional `force` bypasses completed-cache age but still joins an
  in-flight read; disabled/unhealthy returns `hidden` without invoking quota)) /
  the **background-creation set** (v104, **`WORKSPACE_CREATION_PROTOCOL_VERSION`**; a client facing an
  older host falls back to `workspace.create`): **`workspace.startCreate`** (`{ projectId, name?, baseRef?,
  kickoff? }` → a **`WorkspaceCreation`** as soon as the host has reserved its branch and path — the
  checkout runs afterwards; `kickoff` is a **`WorkspaceKickoff`** `{ text, images?, model?, thinkingLevel? }`
  the host holds and sends as the first chat message once the workspace exists, so it survives the window
  closing) / **`workspace.listCreations`** (every creation the host still holds, all projects — a
  (re)connecting client's hydration) / **`workspace.retryCreation`** (`{ id }`; cleans up an `interrupted` or
  `failed` creation and runs it again from the start) / **`workspace.dismissCreation`** (`{ id }` → `{ kickoff? }`; cleans up and drops
  an `interrupted` or `failed` creation, returning its full kickoff so *Edit & retry* can prefill the
  dialog). A creation's `state` is `running` while the host works on it, `interrupted` when the host
  restarted mid-create (never resumed on its own), `failed` with `failure: { message, code?, cleanedUp? }` (git's text,
  for display; `code` is one of `WORKTREE_ADD_FAILED`, `WORKTREE_CHECKOUT_FAILED`,
  `WORKTREE_CHECKOUT_STALLED`, `WORKSPACE_PATH_TAKEN`; `cleanedUp` only when a partial folder or branch existed
  and the host removed it); `phase` is `preparing` (fetch + worktree registration) or `checking-out` (with
  `progress: { done, total }` files once git reports it); `kickoff` on the wire is only a preview
  `{ text, imageCount }` — images stay host-side. `workspace.create` stays: it starts a creation and
  resolves the finished `Workspace` /
  **`workspace.listExisting`** (the selected project's unattached Git worktrees, with detached rows
  disabled by status) / **`workspace.openExisting`** (revalidate + register one branch-backed checkout as
  `kind: "external"`, emitting the ordinary `workspace.created`, without mutating Git or disk) /
  **`workspace.resolvePath`** (`{ path }` → `WorkspacePathMatch | null`, v119,
  **`WORKSPACE_PATH_RESOLVE_PROTOCOL_VERSION`**: the open workspace that holds an absolute native path, matched
  on real paths so a symlinked or `/tmp`-style spelling of either side still matches; `null` outside every
  open workspace and for `..`, `.git` or a root itself — [[submodule-server-workspaces]]) /
  **`workspace.rename`** (`{ id, name }` → the locked updated `Workspace`; managed worktrees only;
  changes the display name while preserving the Git branch + cwd, and broadcasts the ordinary full-snapshot
  `workspace.updated`; `WORKSPACE_RENAME_PROTOCOL_VERSION` pins its v55 introduction so a newer client with
  this action omits it against an older host) / **`workspace.openReview`** (the active
  branch's optional `OpenBranchReview` metadata; optional `allowCached: true` permits a settled host
  cache hit while omission preserves the original force-fresh behavior for older independently shipped
  clients; ordinary concurrent lookups share the in-flight generation; a fresh lookup starts a new generation, and callers of the superseded generation adopt the newer generation's answer) / **`workspace.branchStatus`** (v87, same
  params and freshness rules → `BranchStatus`; supersedes `openReview` for v87 clients, which stays for
  older ones; v88 adds `skipFetch: true` — a CI poll: a fresh review lookup without fetching origin) /
  **`workspace.push`** (v87, `{ workspaceId, branch, confirmBase? }` → `{ dirtyFiles }`: publish or
  push the branch to `origin` without touching any PR; a branch that is its own base is refused unless
  `confirmBase: true`, and `branch` — the one the user saw and confirmed — must still be the live branch; `PUSH_AUTH_FAILED` as for `pr.open`) / **`pr.preview`** (v87 adds optional
  `source: "plan" | "commits" | "template" | "empty"` and `template`, makes `sessionId` optional, and
  returns the discovered `templates` and `planAvailable`; an older client's `{ sessionId }` call keeps the
  plan body — `host` sends it `source: "plan"` explicitly, since a v87 source-less default may be `commits`) / **`pr.generate`** (v87, `{ workspaceId, sessionId?, template? }` → `{ body: string | null }`,
  a best-effort one-shot draft; `null` when no model answered; `pr.open` v87 accepts no `sessionId` when
  the caller supplies the `body`, and an optional `branch` — the branch the draft was composed for — that
  must still be the live branch, as for `workspace.push`) / the v88 **review actions** (`REVIEW_ACTIONS_PROTOCOL_VERSION`), each
  naming the `branch` the user saw and, for a PR, the `number` it showed: **`pr.ready`** / **`pr.reopen`**
  (`{ workspaceId, branch, number }` → `Ack`), **`pr.merge`** (`… , method: "squash" | "merge" | "rebase",
  deleteBranch` → `MergePrResult { merged, branchDeleted, deleteError? }` — `merged: false` when GitHub only
  queued it (merge queue / auto-merge), in which case the branch is never deleted; a merge that landed while
  the branch deletion failed is a success with the reason), and **`workspace.deleteRemoteBranch`** (`{ workspaceId,
  branch }` → `Ack`; `PUSH_AUTH_FAILED` as for a push) /
  the v133 **pull-request reads** (`PULL_REQUEST_REVIEW_PROTOCOL_VERSION`, gating the prompts'
  pull-request completion so a newer client sends the command as typed against an older host):
  **`pr.list`** (`{ projectId, filter: { scope: "review-requested" | "mine" | "all", drafts, author? },
  query?, cursor? }` → `PullRequestPage { pullRequests, nextCursor?, unavailable? }` — one page of the
  project's open GitHub pull requests matching the filter and the typed words, most recently updated
  first, each a `PullRequestSummary` with `baseRef` already resolved on the local remote and
  `reviewRequested` for the signed-in `gh` user, **without `size`**; when it cannot list, an empty page
  with the reason — `missing` / `unauthenticated` (the `GhSetupProblem` pair), `not-github`, or
  `failed`), **`pr.authors`** (`{ projectId, cursor? }` → `PullRequestAuthorPage { authors, nextCursor? }`,
  the logins of the open pull requests' authors, 100 pull requests a page, each login once per page —
  the client merges pages; an empty page when it cannot read), **`pr.sizes`** (`{ projectId, numbers }` → `PullRequestSizeEntry[]`, the diff stats of the
  rows on screen, leaving out any it could not read) and **`pr.get`** (`{ projectId, number }` →
  `PullRequestSummary | null` with `size`, in any state, `null` when it does not exist or cannot be
  read; `reviewRequested` is always `false` there) /
  **`project.setTrust`** (persist a project's trust grant → the updated `Project`; gates its committed
  cross-agent skill aliases; `resources: true` also grants pi-level resource trust, see Project trust) /
  **`skill.list`** (a pre-session, skill-only `SlashCommandInfo[]` preview for a `projectId`, resolved from
  that project's current checkout — or, with v135's optional `baseRef`, its resources at that ref — with its
  **project-scoped aliases gated by trust**; the eventual worktree session is authoritative) / the **Skills-manager set** — **`project.aliasSkills`** (present committed alias
  names, for the presence-gated notice's count) / **`project.acknowledgeSkills`** (confirm skills that
  appeared after trust) / **`project.setSkillEnabled`** (project baseline) / **`project.setGroupEnabled`**
  (turn a plugin / source tier / `@plugins` on/off at the baseline) / **`project.setCheckCommands`**
  (v151: `{ id, commands }` replaces `Project.checkCommands`, normalized by `normalizeCheckCommands` —
  trimmed, deduplicated, blank lines dropped, at most `CHECK_COMMANDS` 20 single-line commands of 200
  characters, anything else refused; `commands: null` re-seeds them from the project's `package.json`
  scripts, or clears them while the project's pi resources are untrusted → the updated `Project`, also
  published) / **`workspace.setSkillOverride`**
  (per-workspace on/off/clear → the `Workspace`) / **`workspace.setSubagentsOverride`**
  (`"on"` / `"off"` / `null`-to-inherit → the updated `Workspace`) /
  **`workspace.setSubagentMaxConcurrent`** (a `SUBAGENT_MAX_CONCURRENT` number / `null`-to-inherit → the
  updated `Workspace`, v79) / **`workspace.setSubagentCeiling`** (`{ id, patch: SubagentCeilingPatch }`:
  a value sets that override field, `null` clears it back to global, `SUBAGENT_CEILING_OVERRIDE_KEYS` and
  `isSubagentCeilingValue` validate; → the updated `Workspace`, v149) / **`workspace.setDiffBase`** (re-point the diff target,
  `null` clears it back to the creation base — echoes the updated `Workspace` **and** broadcasts
  `workspace.updated`, so every client converges on the push) / **`workspace.watchReady`** (await the
  fresh watcher's conservative startup nudge before a skill-loading client captures its freshness baseline;
  `{ startupNudge }` is true unless the watcher was already known ready, so a replayed response can supply
  the client's conservative fallback when the event push was lost or startup failed; an optional
  `prewarm: true` marks the started watcher as prewarm-only — the host keeps those in a globally bounded,
  evictable pool and any real preflight/read promotes them out of it, see the server `watch` SPEC) / **`git.status`** +
  **`git.diffFile`** (whose two sides ride with `ResourceMeta` and whose `originalOid` freezes the range's
  original side for `/blob`), both
  taking an optional **`scope: GitDiffScope`** (an unresolvable scope — a commit a rebase removed — is
  *rejected*, which the panel reads as "reset the scope" instead of staying wedged on a dead sha) /
  **`git.listCommits`** (the workspace branch's own commits, `<diff base>..HEAD`, newest first, capped
  host-side — the scope menu's lazily-fetched list) / **`workspace.turns`** (`{ workspaceId }` → the
  workspace's recorded agent runs, oldest first, capped host-side) / the **`change.*` write path**
  (`CHANGE_MUTATIONS_PROTOCOL_VERSION` = v75) — **`change.revert`** (`{ workspaceId, path, scope,
  target, expect: { originalHash, modifiedHash } }` → `{ receipt }`: the client names *what it saw*, the
  host re-derives the change from its own reads under a per-workspace lock, and either side's hash
  mismatching is `STALE_VIEW` with nothing written — the agent keeps working during review, so
  compare-and-swap is the whole protection; symlink and mode-only inputs are `UNSUPPORTED_CHANGE`) and **`change.undo`** (`{ workspaceId, receiptId, expect:
  { modifiedHash } }` → `{ receipt }`: receipts are the inverse, which is why the UI offers *Undo*
  instead of a confirmation on every hunk; the `undo` receipt it answers with is itself undoable once, so
  redo needs no third method). Receipts live in host memory only (per workspace: at most 20, at most
  64 MiB of held bytes, oldest evicted first, the newest always kept; dropped with the workspace): git
  and the OS trash already back recovery, so a data-dir format would buy nothing — hence
  `RECEIPT_UNKNOWN` rather than a wire promise of durability / **`git.prefetch`** (best-effort background fetch of a
  remote base — the New-Workspace dialog's freshness warm-up; always acks `{ ok }`, and when the fetch
  actually moved the local remote-tracking ref the host follows up with pathless `workspace.fsChanged`
  frames to the workspaces whose diff base that ref is, so their git-derived reads re-converge) / **`skills.state`** (`SkillCatalogEntry[]` — full catalog +
  per-skill `decision` + `group` — for a `workspaceId`) / **`extension.list`** (`ExtensionCatalogEntry[]`,
  no params — the host registry joined with `disabledExtensions`; v82, **`EXTENSION_CATALOG_PROTOCOL_VERSION`**;
  the Settings switch writes `settings.update { disabledExtensions }`; installed extensions add
  `extensions.*`, § Installed extensions) /
  **`extension.query`** (`ExtensionQueryParams` `{ extension, method, params? }` → `unknown`; v130,
  **`EXTENSION_QUERY_PROTOCOL_VERSION`**: one query of a host-registry extension's server half (reads, and
  writes only to the extension's own data folder or the workspace's Artifacts).
  The payload is the extension's own, versioned by its catalog `apiVersion` rather than by the protocol,
  and the extension validates `params`; refusals are `EXTENSION_DISABLED` / `UNKNOWN_EXTENSION_QUERY`) / **`packages.*`**
  (installed pi packages; v99, § pi packages below) / **`project.skills`** (the same, project-scoped, for
  the pre-session manager) / **`session.reloadResources`** (re-scan skills + rebuild the system prompt for one
  running session; rejected while streaming) /
  `session.*` — `create`/`prompt`/`steer`/`followUp`/**`clearQueue`** (drain Pi's steering+followUp
  queues, returning complete `SessionQueueContent`; Pi itself emits the emptying `queue_update`; optional
  `requireTextOnly` rejects without draining when the host has observed queued images, which is the manual
  compaction precondition)/**`removeQueued`** (`{ kind, index }` → `RemovedQueuedMessage`: drop or extract ONE
  queued message with its complete content — the strip rows' edit/remove; position-addressed because Pi's
  queue entries are bare strings with no id, and the host emulates per-item removal over Pi's all-or-nothing
  `clearQueue`, see the server agent SPEC)/**`abort`** (ordinary abort preserves queued lanes for Interrupt;
  `{ restoreQueue: true }` atomically drains complete content before signalling abort and returns it after the
  session reaches idle, which is Stop's lossless path)/`dispose`/**`delete`**/`setModel`/
  `setThinkingLevel`/`compact`/`getStats`/`getCommands`/`extUiReply`/**`respondToTool`** (the inline
  reply to an interactive tool call, correlated by tool call id)/**`list`**/**`getMessages`** (the
  read side) / **`settings.update`** (merge + validate + persist a top-level partial `AppConfig`; rejects a
  non-object payload or unknown key and drops retired keys; when present, `customLayoutPresets` and
  `systemThemePair` are complete replacements; entering system mode requires a complete existing-or-incoming
  pair. A legacy `{ theme }` mutation without explicit `themeMode` means a fixed-theme selection and exits
  system mode; returns the merged config) /
  **`environment.get`** / **`environment.update`** (`HOST_ENVIRONMENT_PROTOCOL_VERSION`, v91; the stored host environment — optional pi config folder
  plus ordered `{ name, value }` variables — outside `AppConfig`, never broadcast or in `server.welcome`
  because values may be secrets; `get` → `HostEnvironmentStatus` with `restartRequired`, `launchOverridden`
  names and the `effectiveAgentDir`; `update` replaces the whole record and returns
  `{ ok: false, issues }` per field/row index instead of saving anything when it is invalid) /
  **`feedback.respond`** (`{ action: SurveyInvitationResponse }` → ack; persists postpone or the permanent
  dismissal; neither stops message counting) /
  **`feedback.survey`** (`{ language? }`, the client's UI language → `{ survey: AppSurvey | null }`; the
  launched survey named `in-app-feedback` in the PostHog translation that language matches, with
  `AppSurvey.language` naming it, or the original text without `language`; null when it is off or this id
  and iteration were already submitted) /
  **`feedback.survey.submit`** (`SurveySubmitParams { submissionId, surveyId, iteration, language?, answers, others? }` → ack;
  `language` echoes `AppSurvey.language`; `answers` hold only picked choices (as shown), ratings and open text,
  while a choice question's typed **Other** text travels in `others`, so it is never read as a choice;
  one call when the user presses Send, whatever the analytics setting; fails with `SURVEY_INVALID`,
  `SURVEY_UNAVAILABLE`, `SURVEY_CHANGED` (the survey moved to another id or iteration — the client reloads
  and restarts) or `SURVEY_NOT_SENT`; `FEEDBACK_SURVEY_PROTOCOL_VERSION` pins both methods and the
  invitation channel to v97; `SURVEY_TRANSLATIONS_PROTOCOL_VERSION` pins `language` and `others` to v98 —
  a client sends a pre-v98 host the older shape, Other text inline in `answers` and no `language`, and a
  submission without `others` is read in that shape) /
  **`client.reportError`** (`ClientErrorReport { kind: render | window | rejection, type, stack?,
  boundary?, chunkIds? }` → ack; `chunkIds` maps stack URLs to PostHog source-map chunk ids; a fire-and-forget UI error for host error tracking — the payload is raw and untrusted,
  the host is the only sanitizer; `CLIENT_ERROR_REPORT_PROTOCOL_VERSION` pins its v90 introduction so a
  newer client never sends it to an older host) / the **`chat.*` set** from `CHATS_PROTOCOL_VERSION` (v109) —
  **`create`** (`{ model?, thinkingLevel? }` → `ChatCreateResult`: the `kind: "chat"` workspace plus the
  one session it owns, created by the host in one call), **`delete`** (`{ workspaceId }` → ack; the only
  teardown door — transcripts and folder to the Trash, `session.delete` refuses a chat) and **`inspect`**
  (`{ workspaceId }` → `ChatInspection { files, truncated }`, the confirmation's file count — `truncated`
  when the host's walk stopped at its entry or time budget, so the folder may hold more),
  and from `CONTINUATION_PROTOCOL_VERSION` (v110) **`continue`** (`{ workspaceId, projectId }` →
  `{ operationId }`: bind one in-memory continuation and ask the chat's agent for a summary) and
  **`continuationStatus`** (`{ operationId }` → `ChatContinuation` — the host-owned phases `requested →
  summarizing → creating → started | failed | lost` with the created `workspaceId` / `sessionId` and
  `firstMessage: sent | failed` reported apart; after a restart a linked operation answers `started`
  from its `continuedTo` link, any other `CONTINUATION_UNKNOWN`; the same shape rides the scoped
  `chat.continuation` push); the custom messages **`continue-in-workspace-request`** (`ContinueInWorkspaceRequestDetails`,
  the host's card in the source chat) and **`chat-handoff`** (`ChatHandoffDetails`: the clamped summary
  — `CHAT_HANDOFF_SUMMARY_MAX_LENGTH` — plus the source chat, the new chat's first message); and
  `Workspace.continuedTo: ChatContinuationLink[]` on a chat record (each link names its `operationId`) /
  **`search.query`** + **`search.preview`** (the palette's host
  providers from `SEARCH_PROTOCOL_VERSION`, v106: `{ query, kinds?, context, limit? }` → per-kind
  groups with the shared matcher's tiers; a preview is a bounded
  transcript read that never attaches a session) / **`search.text`** (Find in Files from
  `TEXT_SEARCH_PROTOCOL_VERSION`, v112: `{ seq, query, context, caseSensitive, wholeWord }` — a plain
  substring over the same one root as the `file` kind; answers `{ seq }` at once or `{ seq, superseded }`
  for a `seq` older than the client's latest, and streams the matches on the addressed
  `search.textResults` push; `seq` is the client's monotonic counter, never reused across a reload) /
  **`history.search`** (the prompt-recall + conversation-search read; results capped,
  recency-ordered; the messages section is assistant-only — a user-role hit surfaces as a jumpable
  `PromptHit` instead, never a separate `MessageHit`) / the **`review.*` set** — **`get`** (the open
  review + comments, lazily created; re-anchored on read) / **`commentAdd`**/**`commentUpdate`**/
  **`commentDelete`** (authoring + manual resolve/dismiss; delete is DRAFT-only — a sent comment is a
  record, and resolved is final: no reopen and no
  worktree rollback on the wire; `commentAdd` takes the diff tab's
  `scope`, which is what lets the host resolve a base-side anchor's `baseRef` — and is persisted on the
  anchor) / **`sendComment`** (one comment → its FILE's review chat, created on the file's first send
  then `followUp`ed) / **`sendBatch`** (all/selected drafts, grouped per key into each key's chat;
  answers with **every** session it touched, in group order — naming only the first left the other
  chats invisible while their comments already read as sent) — both carry **`ReviewSendResult`**: `session.create`'s shape
  plus **`reused`**, the one fact only the host knows (was this chat followed up into, or created now?).
  A reused chat may be one the client has never seen — a second client, or this one after a reload,
  since review state and pi transcripts both outlive the host — so it must be HYDRATED, not opened as
  new; opening it as new shows a blank conversation for comments already marked sent / **`fileDone`**
  (mark a fully-resolved file's review finished; rejected while anything is unresolved — a new
  comment re-opens the file) / **`close`** (the atomic Clear: archive the current review's non-draft
  records, discard drafts, replace the active review, and publish the fresh open snapshot to every client)
  — plus
  **`template.*`** — prompt-template CRUD
  (**`template.list`**, **`template.get`** — reads accept one optional location, `workspaceId` or
  `projectId`, and reject both; no location is global-only, while either located form merges project over
  global; **`template.save`**, **`template.delete`**) — all
  read/write pi's prompt dirs (global + project), so templates stay CLI-portable,
  `WS_CHANNELS` (`server.welcome` — which carries the initial `config: AppConfig` alongside **`projects`**
  (open records) and **`recentProjects`** (all known records, open + closed, minus closed records whose
  folder is definitively gone), plus optional
  **`hostUpdate: HostUpdateNotice`** and **`hostPlatform`**
  (`darwin | linux | win32`, optional for older hosts) — the OS the *host* runs on, so a client that
  offers host-executed commands (the PR setup dialog) picks the right ones instead of guessing from
  the browser / **`host.updateAvailable`** — the backward-compatible full CLI-update snapshot: initially
  published when a launcher finds a newer release, then replaced as a v70 host-run moves through
  running/succeeded/failed; absent on discovery failure/no-update / **`project.updated`** — the
  full persisted `Project` snapshot after open/reopen/close/rename/move, including `closed` membership and `rank`, so every client
  atomically converges its rail + Recents without optimistic removal / `pi.event` / `pi.extensionUi` /
  **`session.created`** (the initial `SessionSummary`, broadcast when a new host-owned session registers so
  other frontends can list it in history without opening local placement) / **`session.deleted`** (workspace +
  session id; a non-replayable domain event broadcast after permanent deletion so every client removes the chat
  and blocks stale hydration) / **`settings.changed`** (the full `AppConfig`, including custom preset definitions, broadcast so every
  client converges) / **`feedback.interview`** (an empty, addressed invitation sent only to a protocol v97
  client when the launched in-app survey is eligible; not broadcast, subscribed, or replayed) / **`feedback.githubStar`**
  (`GithubStarAsk { stars: number | null }`, the addressed one-time GitHub star ask with the host-read star count, sent
  only to a client at `GITHUB_STAR_PROTOCOL_VERSION`, v103; not
  broadcast, subscribed, or replayed) / **`provider.login`** — the session-less
  in-app login stream (a `LoginPush`
  per frame, keyed by `loginId`; the sibling of `pi.extensionUi`, since a login runs on the Welcome screen
  before any session exists) / **`provider.changed`** — a data-free invalidation broadcast after a watched
  Central state/rebuild result changes the host-authoritative provider status or current model generation,
  or a provider login (not an MCP sign-in) succeeds;
  clients re-read `provider.status` and invalidate `model.list`, so no raw provider/model data rides the push /
  `terminal.data` + **`terminal.exit`** + **`terminal.detached`** (the addressed terminal channels — sent to
  the single *attached* client rather than broadcast, so a shell's bytes never
  reach another browser; `terminal.data` may carry `truncated` when the host had to drop held output,
  `terminal.detached` says another client took the tab over) / **`search.textResults`** (the addressed
  Find in Files stream — `TextSearchBatch`es sent only to the socket whose `search.text` they answer,
  never broadcast or replayed; a client drops a batch whose `seq` is not its latest) / the **workspace lifecycle
  trio** — **`workspace.created`**
  / **`workspace.updated`** / **`workspace.removed`** — registry membership changes fanned out to every
  client so it stays shared domain state (architecture #9), all emitted by the server's `workspaces`
  publisher (never a per-client optimistic mutation). `created`/`updated` carry the **full persisted
  `Workspace` snapshot** (idempotent under the transport's last-value replay, so e.g. an agent rename
  racing a manual one merges by `id` — never a delta); `removed` carries a **`WorkspaceRemoved`** id
  pair (`{ projectId, id }` — the record is already gone) / the **creation pair** (v104) —
  **`workspace.creationChanged`** (the full `WorkspaceCreation` snapshot on every state, phase or progress
  change; progress is throttled host-side) and **`workspace.creationRemoved`**
  (**`WorkspaceCreationRemoved`** `{ id, projectId, workspace?, sessionId?, kickoffError? }`: with
  `workspace` when the creation became that workspace (same id; the ordinary `workspace.created` also
  fires), plus `sessionId` of the chat the host started from the kickoff or `kickoffError` when that chat
  could not start; without `workspace` when it was dismissed) / **`review.changed`** — a workspace's review
  state changed (emitted by the server's `reviews` publisher on every mutation — UI edits, agent
  `resolve_comment` calls, re-anchoring — so all clients converge, same pattern as the trio) /
  **`turn.changed`** — the `TurnChangeSet` the host just recorded for a settled agent run (emitted by the
  server's `turns` publisher; every client appends it to the workspace's list) /
  **`workspace.fsChanged`** — the worktree
  change-notifier push (**`WorkspaceFsChangedPayload`**: `{ workspaceId, paths, truncated, skillChange }`,
  worktree-relative deduped paths, capped — `truncated` means the generic path list is incomplete and must
  be treated as a wildcard; `skillChange: "none" | "detected" | "unknown"` is an **independent semantic
  fact**, accumulated before that cap, so a concrete non-skill overflow stays `none`, a skill path omitted
  after the cap stays `detected`, and only a pathless platform/startup uncertainty is `unknown`; a pathless
  non-truncated/`none` frame is a whole-workspace invalidation such as repo-metadata drift); an
  **invalidation nudge, not data**: clients re-read via the existing read methods, so a duplicate/replayed
  frame is harmless.
  The `WsMethodMap` typed request/result map +
  `WsParams`/`WsResult` helpers, and `PROTOCOL_VERSION`. A private type check ties `WS_METHODS` to `WsMethodMap`
  in both directions, so a method in one and not the other fails to compile. Request ids are also the reconnect idempotency key:
  an unresolved client replays the same frame/id, and the host returns the one cached result for
  `(clientKey, requestId)` instead of executing the handler again. Two client→host frames that are *not* requests close
  that loop (hence **`WsClientMessage`**, discriminated on the key): **`WsAck`** (`{ ack: string[] }`) names
  responses the client has *read* — the only thing that distinguishes a reply the page received from one that
  died in a socket buffer, and so the only thing that lets the host free a retained result — or requests whose
  client deadline fired, which the host then abandons ([[submodule-server-host]]); an older host ignores a receipt
  for work still running, so this needs no protocol bump — and **`WsResume`**
  (`{ resume: string[] }`), sent on every (re)connect ahead of the replays, names the complete set the page
  still considers unresolved, so the host can release everything else. `resume` exists because a receipt is only
  as reliable as the socket carrying it and nothing would ever re-send a lost one: restating the live set beats
  confirming the confirmations. This behavior is protocol-versioned — a replaying UI must never run against a
  pre-dedup host. **`WS_MAX_FRAME_BYTES`** (16 MiB, UTF-8 bytes) is the largest client→host frame: the
  host's `maxPayloadLength` and the size above which `WsTransport.request` refuses to send. A frame over it
  would close the socket and be replayed on every reconnect, so a message's `REQUEST_IMAGE_BASE64_BUDGET`
  (12 MiB) stays under it with room for the text. It equals Bun's default, which every earlier host
  already enforced, so it needs no protocol bump.

## Chat Resources

The current-chat resource view is a projection of two existing capability owners, not a generic
process API. `CHAT_RESOURCES_PROTOCOL_VERSION` (71) gates its methods and affordances; hosts through
v70 must not receive these requests. No native Pi background-task protocol is implied. The command DTOs mirror [[module-pi-background-commands]]
without importing that package. Subagents retain their Pi child session ids and delegation statuses.

- `session.resources({workspaceId, sessionId})` returns separate command and subagent summaries:
  every live record plus the newest twenty finished ones per kind — from v150 across the chat's whole
  delegation tree, windowed by top-level run (*Nesting*). The snapshot echoes workspace and session identity. Commands mirror the owner's bounded
  snapshot; subagent summaries carry only
  child/parent ids, role, task, status, creation time, the child's actual `model` (`provider/id`) and
  effective `thinkingLevel` (both optional — absent from an older host), optional abort reason,
  `detached: true` for a background run (from the child's `info`; absent for a foreground run and from
  an older host) and — once terminal — the run duration [[module-pi-delegation]] measured
  (`durationMs`) and, from a v96 host, the finish time (`finishedAt`); not usage or reports.
  Subagent role/task summaries are capped at 200/2,000 characters. A running command may carry
  `ports: CommandPort[]` (`port`, `url`, `listening`) — the local addresses its output printed (the owner's
  `addresses`) with the host's latest TCP answer; settled and archived commands carry none. It is additive and
  optional, so an older host simply sends none and needs no protocol bump.
- **Nesting (v150, `SUBAGENT_NESTING_PROTOCOL_VERSION`).** A subagent started by another subagent carries
  `spawnedBy` (its parent's child session id) and `depth` (from 2; absent = a direct child), while
  `parentSessionId` stays the chat. A command a subagent started carries `ownerSessionId` (that subagent)
  while `sessionId` stays the chat. The snapshot, history pages, `backgroundCommand.output/stop`,
  `subagent.stop` and `subagent.getTranscript` accept any node of the chat's tree. An older client shows
  the tree as one flat list and its controls still work. `resourceParentId(record)` names a record's
  parent node (`spawnedBy` / `ownerSessionId`; undefined for the chat) and `resourceRuns(records)` groups
  subagents and their commands into **top-level runs** under the outermost held ancestor (a record whose
  parent is not held roots its own run; the chat's own commands belong to none) — the one grouping host and
  UI share. The window and the pages are subtree-closed by run: the snapshot holds every run with a live
  node whole plus the newest twenty finished runs whole (by the run root's history cursor, with no node cap)
  and the chat's own commands as before; `session.resourceHistory` with `kind: "subagent"` pages finished
  runs before a cursor taken from the oldest held run's root, whole, with the runs' commands in the page's
  `commands`; `limit` and `hasMore` count runs, and a page holds at least one run and otherwise stops before
  100 nodes. The tallies count every finished subagent at any depth and only the chat's own commands, so
  `history.commands` and a `command` page cover the chat's own commands alone. Folded into v150 (unshipped:
  no host serves v150 without it); a pre-v150 host's direct children are one-node runs, so the client
  pages it the same way. Finished records outlive the host ([[submodule-server-resource-history]]) but never carry authority: neither archived records,
  historical tool acknowledgements nor persisted PIDs make anything stoppable after a restart.
- **History (v96, `RESOURCE_HISTORY_PROTOCOL_VERSION`).** The snapshot adds `history`: per kind, a
  `ResourceTally` of every finished record by `ResourceOutcome` (`done` / `failed` / `stopped` /
  `interrupted`). `interrupted: true` on either summary means the host or the chat's teardown ended the
  run, and such a run always travels with a terminal status — the owner's, or `stopped` / `aborted` when the
  owner never settled it (`interruptedResource`) — so an older client reads it as Stopped, never as a live
  row it cannot stop. `isLiveResource` is false for it whatever status it last reported.
  `session.resourceHistory({workspaceId, sessionId, kind, before?, limit?})` pages one kind's finished
  records newest first (default 20, at most 100) after an opaque-to-the-UI `{at, id}` cursor taken from
  the last row it holds and answers `{kind, items, hasMore}` (from v150 the subagent kind pages runs, *Nesting*). Order, outcome and cursor are the shared
  pure helpers `resourceHistoryCursor` / `compareResourceHistory` (finish time, else start time; id breaks
  ties), `resourceOutcome`, `isLiveResource` and `resourceRecordId` over the `ResourceRecord` union, so the
  host and the UI never derive them twice.
- `backgroundCommand.output({workspaceId, sessionId, commandId})` returns the current bounded
  `{available: true, command, output: {text, truncated}}` — from a v96 host also the archived tail of a
  finished command the owner no longer holds — or `{available: false}` for an unknown, foreign or
  unarchived command after validating its parent. Output REPLACES the previous snapshot; truncation is
  explicit. It accepts no filesystem path or PID.
- `backgroundCommand.stop({workspaceId, sessionId, commandId})` and
  `subagent.stop({workspaceId, parentSessionId, childSessionId})` request cancellation of one owned
  resource. Known terminal resources are idempotent successes; unknown, expired or foreign ids
  share the `RESOURCE_UNAVAILABLE` error code. Unavailable parent sessions use that same code.
  A successful `Ack` acknowledges intent, not observed termination.
- `subagent.stopAll({workspaceId, parentSessionId})` captures the currently active direct children,
  requests every cancellation before returning `Ack & {targeted: number}`, and never waits for child
  settlement; stopping a node stops its subtree ([[module-pi-delegation]]), so the count stays the direct
  children while every descendant stops too. The individual subagent stop follows the same intent-only acknowledgement rule. Neither
  operation stops the parent, removes child records, or disables future launches; lifecycle invalidations
  report eventual settlement.
- `session.resourcesChanged` is a scoped `{workspaceId, sessionId}` invalidation on membership or
  lifecycle changes. Clients reread the snapshot; output bytes do not ride a broadcast or transcript
  tool update after the start acknowledgement. Existing `subagent.getTranscript` remains unchanged.

`DelegationRunDetails.abortReason` mirrors the optional string owned by [[module-pi-delegation]].
Historical details without this field stay valid; non-string values are rejected by its guard. User
Stop uses `"user"` so the portable completion owner can suppress idle-parent wake-up without a
wire-owned cancellation registry.

`background-command-completion` is a displayed Pi custom message, not a catalog update. Its guarded
wire details contain terminal snapshot metadata without the full command, plus the owner's bounded
plain-text diagnostic excerpt and truncation flag, and the same optional `delivery` marker as a
subagent completion (`wake` | `run` | `appended` — how the result reached the agent; absent in
transcripts written before it, which keep the old round rules). The guards do not validate it; the
shared `completionDelivery(details)` reader returns the marker or `undefined`, so an unknown value
reads as absent everywhere. **`opensChatRound(message)`** is the message-level twin of the chat's
turn-level `opensRound` ([[submodule-web-chat]]): a user prompt other than a control message, a
`todo-review-fix`, a continuation request, a handoff, or a completion not delivered as `run`. The host
uses it to cut artifact round markers where the chat cuts rounds; a web test pins the two together. The conversation may render that historical notice,
but must never infer current resource authority from it; logs and controls still use scoped reads.

Every read/control validates workspace membership and parent lineage, not merely a syntactically
valid id. Parent and child session ids use Pi's canonical grammar, including internal dots; workspace,
command, and transcript authority still comes from their owning registries rather than the spelling of
an opaque id. The start capability stays agent-facing; there is no browser shell-execution method.
Reconnection invalidates old control authority until hydration completes; transient read failure
must not become a successful empty snapshot. Unsupported hosts clear earlier resource projections.
Recent command output is ephemeral; completed-message excerpts and child transcripts have their
own existing Pi transcript persistence, not a second wire-owned history store.

## Project trust

`PROJECT_TRUST_PROTOCOL_VERSION` (81) gates the generalized project-trust surface: the trust summary and
the pi-level resource grant. A client talking to an older host sends neither.

- `project.trustSummary { projectId }` returns `ProjectTrustSummary` for the generalized trust notice: the
  project checkout's alias skill names and the kinds of its own pi resources a pi-level grant would load
  (`piResources: ProjectResourceKind[]`, empty when none), so the notice names exactly what is there and
  says it runs code only when `extensions` or `settings` are among them, plus how many `.pi/mcp.json`
  entries would then await approval (`mcpServers`).
  An older host only answers `project.aliasSkills`, which the client reads as "aliases only". It reads the
  project's own checkout and takes no `workspaceId`: trust is per project, and two of the surfaces that show
  it (the Welcome notice and New Workspace) run before the workspace they lead to exists; the Skills dialog
  adds its worktree catalog's untrusted aliases client-side.
- `project.setTrust` takes an optional `resources: true`: the grant then also trusts the project's own pi
  resources (`Project.piResourceTrust` — settings and extensions run code). Without it a grant sets the
  alias trust only, so a surface that does not name what pi-level trust loads (an older client) never
  enables it; `trusted: false` revokes both.
- `Project.checkCommands` (v151) is the list a `verify` subagent may run besides read-only commands. Absent
  means not seeded yet: the host seeds it from `package.json` only once the project's pi resources are
  trusted (running a check runs repository code), then it is the user's list (`project.setCheckCommands`).
- `Project.isolatedCopyPaths` and `Project.setupCommand` (v158) are an isolated subagent's dependencies:
  the git-ignored paths its worktree gets as copy-on-write copies (seeded at the first isolated start with
  the ignored `node_modules` folders down to 3 levels and `.env*` files; `normalizeIsolatedCopyPaths` keeps
  them relative, `..`-free and within `ISOLATED_COPY_PATHS`) and the command that installs them where
  copy-on-write is unavailable (seeded from the lockfile like the checks once trusted, `""` = none, at most
  `SETUP_COMMAND_MAX_LENGTH`). `project.setIsolatedCopyPaths({ id, paths })` and
  `project.setSetupCommand({ id, command })` set them; `null` re-seeds.

## MCP servers

`MCP_PROTOCOL_VERSION` (83, after the extension catalog at 82) gates the `mcp.*` methods, the `mcp.status` channel and the optional
`SessionResources.mcpServers` list; a client talking to an older host sends none of them and treats the
missing list as "no MCP". The engine is pi's built-in MCP ([[submodule-server-agent]]); these DTOs mirror
what the host reads from pi and from the two `mcp.json` files, never pi's own types — the web depends on
contracts only.

- The project record carries the per-project policy the host applies when a chat loads its servers:
  `Project.mcpApprovals` maps a repo-defined server name to the fingerprint of its whole `.pi/mcp.json`
  entry (the entry loads only while it still has that fingerprint, so an edit lapses the approval), and
  `Project.mcpOverrides` holds the project's enablement and exposure of user-level servers, never written
  to `.pi/mcp.json`; `Project.mcpToolGrants` (`McpToolGrant`: the "Always allow" pi tool names plus the
  `target` hash of the command + args or URL they were granted for) is likewise record-only;
  `ProjectTrustSummary.mcpServers` counts the repository's entries (see Project trust).
  That count is optional because project-trust hosts predating MCP omit it; clients interpret absence as zero.
- Every request names its target: `workspaceId` for configuration (project scope = that workspace's
  `.pi/mcp.json`; `user` = the global file), plus `sessionId` for per-session actions (`reconnect`,
  `setSessionOverride`, `readOutput`). The host has no notion of an "active workspace".
- **User-level servers without a workspace** (`MCP_USER_SERVERS_PROTOCOL_VERSION`, 125). `mcp.list`,
  `mcp.login`, `mcp.logout`, `mcp.testConnection` and `mcp.readLog` take `workspaceId` optionally;
  `add` / `update` / `remove` take it optionally only at `scope: "user"` (`McpScopeTarget`), and the host
  refuses project scope without one (`MCP_CONFIG_INVALID`). Without a workspace the list holds the user
  servers alone with `statuses: []`, the global file's `configErrors`, and `handledElsewhere` from pi's
  global settings only (no chat is consulted); mutations reconcile every workspace's live chats; probes
  run against the global file with no project policy, and their `provider.login` pushes carry a
  `LoginPush.target` (`McpLoginTarget`, whose `workspaceId` is optional) that names no workspace.
  **`mcp.setUserServer { name, expectedFingerprint, enabled?, exposure? }`** is the no-workspace switch: it merges only those keys into the user entry of
  the global `mcp.json` (pi's writer semantics — `enabled: true` is removed as the default; exposure is
  `deferred` / `direct` / `hidden`), so it applies to every project without its own override and to the
  pi CLI, refused like `update` when the entry no longer has the rendered fingerprint. Inside a workspace
  the switch stays `setProjectOverride`, a record write; the global file is never written by a toggle
  there.
- `mcp.list` returns the configured `McpServerSummary` set (scope, defining file, the `fingerprint` of the
  defining file's entry as rendered, masked endpoint, configured and effective exposure, enablement,
  project override, repo-approval state, pi-equivalent config error — one per named entry, an entry that
  is not an object included). `fingerprint` is the row's identity for a rewrite or removal at either
  scope; `approval.fingerprint` is the repository content whose approval is tracked — the same value on a
  project row, the folded `.pi/mcp.json` override's on a user row — and is what `mcp.approve` takes. The additive optional
  `effective` flag identifies the definition actually admitted by the host loader, independently of
  displayed override diagnostics; login/logout/test actions belong only to that row. Older hosts may
  omit it, in which case clients must not infer authority for ambiguous same-name rows. Together with
  the configured set the response carries the live
  `McpStatusSnapshot` per session; snapshots carry a monotonic per-session `generation` so a stale push
  never overwrites a newer one. A live chat has a snapshot from the moment it opens: until pi answers, and
  again after each reload, the servers it starts read `starting`. `configErrors` (`McpConfigFileError`:
  the file's path and the pi-equivalent message, masked) lists problems with a whole file — unparsable
  JSON, `mcpServers` not an object, a mistyped top-level key — that no server row can carry; older hosts
  omit it. `handledElsewhere` marks a host
  where a user-installed extension or `-builtin:mcp` owns MCP and management is read-only; pi settings
  are read even with no chat open (`by: "pi settings (-builtin:mcp)"` — Settings recognises that exact
  value to say which entry to remove, so it stays stable), a replacing extension is seen through a live
  chat (`by` = its path), and with pi's MCP client enabled but a live chat of the workspace still without
  `/mcp` (started while it was off, not yet reloaded) `by` is the bare `"pi settings"` — also stable:
  Settings recognises it as a transient state and re-reads until that chat reloads or goes away, when the
  list turns writable without `handledElsewhere`.
- `MCP_TOOL_GRANTS_PROTOCOL_VERSION` (84) adds the optional `McpServerSummary.alwaysAllowed`
  (`{ tool, label }`: grants still valid for the effective entry, listed on that row only) and
  `mcp.revokeToolGrant { workspaceId, name, tool }`, a record-only mutation like `setProjectOverride`.
  An older host never lists grants, so a client needs no gate to hide the revoke.
- Mutations (`add`, `update`, `remove`, `setUserServer`, `setProjectOverride`, `approve`, `shareWithRepo`, `revokeToolGrant`) re-check that
  ownership and the current project policy in the same synchronous step as the write and fail with `MCP_HANDLED_ELSEWHERE` where
  `mcp.list` would set `handledElsewhere`, so a stale client cannot write while another manager owns MCP; they return the fresh
  list without waiting for the open chats to reload; `mcp.status` pushes report each reload, so the returned
  snapshots may predate it. `setProjectOverride` writes the project record, never the tracked
  `.pi/mcp.json`; `shareWithRepo` is the explicit write into it. `setProjectOverride` merges the fields it
  carries into the latest stored override atomically (a client sends only what changed, so concurrent
  clients do not overwrite each other's setting). Enablement must be boolean and exposure one of
  `deferred`, `direct`, `hidden`; malformed runtime values fail with `MCP_CONFIG_INVALID`. `setSessionOverride` is the chat-resources
  "Disable in this chat": it applies to `mcp.json` servers only — a `SessionResources.mcpServers` row with
  `registered: true` is a server an extension registered (its `transport` is that registration's), and
  disabling it fails with `MCP_CONFIG_INVALID`; where MCP is handled elsewhere it fails with
  `MCP_HANDLED_ELSEWHERE`. `mcp.reconnect` resolves once pi reconnected the server and rejects with pi's
  failure (masked) — pi's notices for it never appear in the chat — and fails with `MCP_HANDLED_ELSEWHERE`
  likewise.
- Writes into the repository (`approve`, `shareWithRepo`, and project-scope `add` / `update` / `remove`)
  need the project's pi-level trust and fail with `MCP_CONFIG_INVALID` without it, since an untrusted
  project's repository entries are not even listed; `setProjectOverride` is record-only and stays available.
- A write never approves repository content the user has not reviewed. A project-scope `add` of a new name
  is the user's own entry and is approved as written. A project-scope `update` carries approval to the
  written entry only when the entry on disk was approved at its current fingerprint (otherwise the rewrite
  stays pending). Every `update` or `remove`, at user and project scope alike, names its target as
  `McpRenderedTarget`: the `McpServerSummary.fingerprint` the client rendered the row with is required
  (`expectedFingerprint`), and the host refuses, file untouched, when the entry in that scope's file no
  longer has it — so a stale Edit or Remove never rewrites or deletes content the user has not seen,
  whether a checkout changed the repository entry or another client or editor replaced the user entry
  under an open dialog. The field is required rather than optional on the wire: the MCP surface ships
  whole at `MCP_PROTOCOL_VERSION`, so there is no older host or client to tolerate. The
  host validates `scope` itself; anything but `user` / `project` is rejected before any path is chosen. `shareWithRepo` refuses when the project file already defines that name or
  holds an override that is not approved at its current fingerprint.
- `mcp.login` / `mcp.testConnection` check MCP ownership in the same synchronous step that starts the
  probe, like the mutations; they return a `loginId` and reuse the `provider.login` frame family
  (`LoginPush.target` identifies the server); those pushes reach only the connection that started the
  operation, and a reply or cancel from another connection fails with `LOGIN_NOT_OWNER`. They and
  `mcp.logout` fail with `MCP_HANDLED_ELSEWHERE` where `handledElsewhere` is set, and with an "already
  running" error while a sign-in for that server runs anywhere — another Settings operation or a chat's
  `/mcp login <name>`. An operation still open after 10 minutes, or whose client the host has reaped after
  the reconnect window, ends with an `error` frame ("Sign-in timed out." / "Sign-in cancelled.").
  `mcp.testConnection` judges the transport of the actual admitted configuration, not an approved but
  invalid project row that the loader skipped. Mutations and probes reject if workspace identity, cwd or
  project trust changed during async ownership resolution; no stale project grant admits a new operation.
- `McpToolDetails` mirrors pi's result details for `mcp__*` and the three MCP resource tools;
  `McpResultSummary` is the host-written, bounded, base64-free presentation summary under
  `details.thinkrail` that lets cards render identically live, after reload and on another client.
  `mcp.readOutput` serves a result's recorded `fullOutputPath` only and reports `expired` when the temp
  file is gone.
- `mcp.readLog { workspaceId?, name }` returns `McpServerLog`: the server's latest lines (at most 200, oldest
  first) from pi's shared `mcp.log` and its rotated copy — the `notifications/message` log messages servers
  send pi, attributed by each entry's `[<server>]` head — masked like `detail`; `text` is empty when the
  server logged nothing there. It needs no session: pi keeps one log per agent directory.
- States (`McpServerState`) are one vocabulary for host snapshots and the rows a client derives:
  `starting`, `connected`, `needs-sign-in`, `failed`, `disconnected`, `disabled`, `disabled-in-project`,
  `disabled-in-chat`, `pending-approval`, `invalid-config`, `pending-reload`, `not-running`,
  `handled-elsewhere`, `unknown`; the host never sends `not-running` / `handled-elsewhere`. `detail` is
  pi's status text for the server and `configError` the pi-equivalent validation message; pi does not
  redact either (a connection error or a stdio server's stderr tail arrives verbatim), so the host masks
  credential-looking values in both — and in MCP sign-in `error` frames — before they reach any client.
- Error codes: `MCP_CONFIG_INVALID` (pi-equivalent validation failed, or a write precondition above does
  not hold), `MCP_PATH_UNSAFE` (symlinked or non-regular project config path), `MCP_HANDLED_ELSEWHERE`,
  `LOGIN_NOT_OWNER`.

## pi packages

`PI_PACKAGES_PROTOCOL_VERSION` (100) gates the `packages.*` methods, the `packages.changed` channel and
the `disabledPackages` setting. The DTOs describe what the host reads through pi's `DefaultPackageManager`
and what it loaded, never pi's own types.

- **`parsePiPackageInput(raw)`** (value export from `domain`) is the one reading of the Install field,
  shared by the web dialog (echo, display name) and the host (`installPiPackage`, which receives the raw
  text), so both agree by construction. It returns `{ source, local, bareName? }` and never throws: a
  pasted `pi install [flags] <source>` line yields its source with `local: true` for `-l` / `--local`
  (the dialog then selects the repository scope when one is available); a
  `https://pi.dev/packages/<name>` or `https://[www.]npmjs.com/package/<name>[/v/<version>]` URL
  (percent-encoded or not; a malformed encoding falls back to the raw text) yields `npm:<name>[@version]`;
  a pasted command is read with shell quoting and backslash escapes (`pi install -l "./my tools"`,
  `./my\ tools`) and names nothing when it has zero or several source words;
  a bare npm spec (`@scope/name`, `name`, either with `@version`) yields `npm:…` with `bareName` set
  unless it ends in an extension-file suffix (`.ts`, `.js`, …), which stays a path — the host prefers a
  folder or file of that bare name when one exists next to the workspace, as pi's CLI would read it.
  Everything else — `npm:` / `git:` / `builtin:` / `file:` sources, git URLs, absolute, `~` and
  relative paths — is returned trimmed, so pi's own syntax keeps working unchanged. Deliberately not
  inferred: `owner/repo` as a git shorthand (pi reads it as a path).

- **`PiPackagesCatalog`** — `agentDir` and `settingsPath` (the effective pi folder; a client never hardcodes
  `~/.pi/agent`), `projectSettingsPath` + `projectTrusted` when read for a workspace, then three groups:
  `packages: PiPackageSummary[]` (one per declaration, with or without loadable resources; a
  declaration with no install on disk has no `installedPath` and is the "Not installed" row; a user
  declaration pi leaves aside because the repository declares the same identity is a row marked
  `shadowed`), `loose: PiLooseExtension[]` (extensions pi discovers outside
  any package — `<agentDir>/extensions`, `.pi/extensions`, explicit `extensions[]` entries) and `builtins:
  PiBuiltinExtension[]` (the two pi built-ins the host runs, `mcp` and `tool-search`). There is no
  "installing" row: installing is the Install dialog's request, and a source declared but absent from
  disk is pi's to install at a chat's next load — until then it is listed as not installed so it can be
  removed.
- **`PiPackageSummary`** — `identity` (the host-wide switch key: npm by name, git by repo without ref, local
  by resolved path — except a repository declaration's local source inside the worktree, keyed by the
  repository (its main worktree) and the worktree-relative path so every worktree of the project shares
  the switch and unrelated repositories do not; the host closes the switch
  over pi's own equivalence, so switching off any declaration of a package switches off its aliases too), `source` **as declared** (`npm:@scope/pkg@1.2.0`, `../pkgs/tools`), `kind`, `scope`,
  `name` / `version` / `description` from its `package.json`, `installedPath`, `switchKeys` (every
  `disabledPackages` key that covers the package: its own `identity` and those of pi-equivalent
  declarations — a client switching a package on removes them all, off adds `identity`), `enabled`
  (the host's effective state: `false` when any of `switchKeys` is in `disabledPackages`; a client
  renders it as is, never recomputes it), `shadowed` (a user declaration pi leaves aside because the
  repository declares the same identity outright; a repository `autoload: false` override is a delta
  over the user install, so its resources land on the user row and nothing is shadowed), `supersededBy`
  (`{ name, title }` of the ThinkRail extension, on now, whose `supersedesPackages` names this installed
  package — host sessions leave its extensions out, so the row says it is replaced rather than showing a
  package that never loads as merely enabled; absent otherwise and before v130; a switch of that
  extension re-lists through `packages.changed`), and
  `resources: PiPackageResource[]` — every extension, skill and prompt file (themes are terminal-only and
  never listed) with pi's `enabled` (read-only here: a resource inside a package is switched with its
  package), pi's `pi config` display name, and for an extension some loader has recorded the `tools`
  and `commands` it registered or its load `error`. Every row
  action names its target as `{ source, scope, workspaceId? }`: the same npm package may be declared at
  user and project scope, and only the switch keys on `identity`.
- Methods: **`packages.list { workspaceId? }`** (user scope alone without a workspace; repository
  resources only when the project is pi-trusted) / **`packages.install { source, scope, workspaceId? }`**
  (resolves to the new row with `enabled: true` — the host clears its `disabledPackages` entry — and is a
  plain long request: the client sends a generous `timeoutMs`; a timeout does not mean failure, the
  install may still complete on the host) / **`packages.remove`** / **`packages.update { packages }`**
  (pi updates every declaration of an identity at both scopes together) / **`packages.checkUpdates`**
  (the `{ source, scope }` declarations pi reports a newer version for — pi reports no target version
  and skips pinned npm versions; `force` bypasses the host's short cache for the manual check) / **`packages.setResourceEnabled { path, type, scope, enabled }`**
  (top-level resources only, written in pi's own format: a `±` pattern in the scope's resource array for
  a loose file, `±builtin:<name>` in the scope that decides a built-in — the catalog's
  `PiBuiltinExtension.scope`, which a client must send back; a resource inside a package is refused with
  `PACKAGE_SOURCE_INVALID`) / **`packages.reveal { path }`**
  (opens the install folder or a loose file's folder; the path must be in the current catalog). The
  package switch is `settings.update { disabledPackages }`, converging on `settings.changed` like the
  extension switches. **`packages.changed`** (no payload) tells an open page to re-list after an outside
  edit, a chat load that installed something, an update, or a package or extension switch.
- Error codes: `PACKAGE_SOURCE_INVALID` (also an unsupported `type` / `scope`, validated at the boundary),
  `PACKAGE_OFFLINE` (npm/git only; local installs work offline), `PACKAGE_UNTRUSTED`, `PACKAGE_UNKNOWN`,
  `PACKAGE_INSTALL_FAILED` (with its two named causes, `PACKAGE_NOT_FOUND` — npm found no such package
  or dependency — and `PACKAGE_REGISTRY_UNREACHABLE`; all three carry pi's text, npm's output included),
  `PACKAGE_REMOVE_FAILED`, `PACKAGE_UPDATE_FAILED`,
  `PACKAGE_SETTINGS_WRITE_FAILED`, and `PACKAGE_INSTALLED_UNLISTED` — the declaration was persisted but
  the host could not produce the row; of the install codes only `PACKAGE_SOURCE_INVALID`,
  `PACKAGE_OFFLINE`, `PACKAGE_UNTRUSTED`, the three install-failure codes and `PACKAGE_SETTINGS_WRITE_FAILED`
  are raised before anything is written, and a client may claim "nothing was added" only for those. A
  client that does not know a newer code shows the message and makes no such claim.

## Installed extensions

`INSTALLED_EXTENSIONS_PROTOCOL_VERSION` (131) gates what the host adds for extensions authored outside
the repository ([[module-thinkrail-extensions]] § Installed extensions): the extra `extension.list`
fields, the `extensions.*` methods, the `extensions.changed` channel and `packages.install`'s `installed`
kind. Below it a client sees installed extensions as ordinary `extension.list` rows; built-in rows mean
what they always did.

- **`ExtensionCatalogEntry`** gains `kind` (`builtin` | `installed`; absent from an older host, read as
  built in). An installed entry adds `source` (the declaration in `extensions.json`, exactly as written —
  the target of the methods below), `version`, `state` (`InstalledExtensionState`: `loaded` — also a
  web-only extension; `failed` — install or load error, a duplicate name; `incompatible` — the manifest's
  `api` is not this host's major or is a newer minor), `error` (the reason, the host's or pi's text) and
  `web` (`ExtensionWebHalf`, `{ url, api?, styles?, shadowed? }`: host-relative URLs, only when the extension is
  loaded, compatible and has a web half, whether switched on or off; `api` repeats the manifest API for the web loader (absent on older hosts; no API 1.1 contributions then); `shadowed` names the tools its server
  half registers that the host keeps, which the client never draws with this web half's renderers). `name` is the npm package name — the key of
  `disabledExtensions` and `extensionSettings` as for a built-in; `title` is the manifest's, else the
  name; `description` the package's. An installed entry's `settings` carry the extension's own `title` /
  `description` (`ExtensionSettingDescriptor`), which a client shows instead of locale keys.
- **Web half route:** `GET /extensions/<encodeURIComponent(name)>/<token>/<manifest path>`
  (`EXTENSION_ASSETS_ROUTE`, a value export, is the `/extensions/` prefix) — the token
  changes with the files, so the response is immutable; a client uses the URLs as given.
- **`packages.install`** returns `PackageInstallResult`: the pi package row with `installed: "package"`,
  or for a package whose `package.json` carries a `thinkrail` manifest `installed: "extension"`, the
  `extension` entry, and the same fields shaped as a user-scope row with no resources (so an older
  client's dialog still names what landed). Like a package, a confirmed extension install turns it on:
  its `name` leaves `disabledExtensions` (its `extensionSettings` values are kept). The host fetches and
  inspects first and declares last, so for an extension `PACKAGE_SOURCE_INVALID`, `PACKAGE_OFFLINE`,
  `PACKAGE_INSTALL_FAILED`, **`EXTENSION_SCOPE_UNSUPPORTED`** (an extension asked for at repository
  scope) and **`EXTENSIONS_FILE_INVALID`** are all raised before `extensions.json` is written.
- **`extensions.remove { source }`** (drops the declaration; the host-owned install folder goes at the
  next host start; a folder source's own folder is never touched) / **`extensions.update { source }`** (a fresh install of the
  source in a new folder, or a re-load in place for a folder source; the old install stays when the new
  one fails) / **`extensions.checkUpdates { force? }`** (the npm and git `{ source }`s with a newer
  version, cached briefly unless `force`) — each resolves `Ack` / the list once the host reconciled.
  Codes: **`EXTENSION_UNKNOWN`** (no such declaration), **`EXTENSIONS_FILE_INVALID`** (`extensions.json`
  does not parse, so the host will not rewrite it), and the package codes `PACKAGE_SOURCE_INVALID`,
  `PACKAGE_OFFLINE`, `PACKAGE_INSTALL_FAILED`, `PACKAGE_UPDATE_FAILED` for the install pipeline both share.
- **`extensions.changed`** (no payload) follows every reconcile that changed what `extension.list`
  reports; a client re-lists.

### Community catalog (Browse)

`EXTENSION_BROWSE_PROTOCOL_VERSION` (132) adds the in-app Discover tab's catalog read and one field:

- **`extensions.browse { force? }` → `ExtensionBrowseResult`** (`{ generatedAt, extensions:
  ExtensionBrowseEntry[] }`): the website's `catalog.json` ([[module-thinkrail-extensions]] § Catalog) as the
  host fetched and validated it ([[submodule-server-extension-catalog]]), each `ExtensionListing` (`name`,
  `version`, `title?`, `description`, `author?`, `api`, `halves` ⊆ `server`/`web`, `install`
  = `npm:<name>`, `npm`, `repository?`, `publishedAt`) plus **`installed`** — an installed extension already
  has that name. A listing carries no image: the host ignores a catalog entry's `image`
  ([[submodule-server-extension-catalog]]), so no author-chosen URL reaches a client. The host caches the file for minutes; `force` refetches. Codes: **`EXTENSION_CATALOG_OFFLINE`**
  (`PI_OFFLINE`), **`EXTENSION_CATALOG_UNREACHABLE`** (network, timeout, HTTP status) and
  **`EXTENSION_CATALOG_INVALID`** (not the expected shape). `api` is passed through uninterpreted; the client
  decides whether this app can load it.
- An installed **`ExtensionCatalogEntry`** also carries **`api`** (the manifest's, when it was read), so a
  client can say whether an `incompatible` extension needs a newer ThinkRail or was built for an older one.

## Voice input

`speech.ts` (re-exported from `index.ts`) is the wire for local dictation, from **`SPEECH_PROTOCOL_VERSION`**, v107:

- **Control on the main wire.** `ServerWelcome.speech` seeds a **`SpeechStatus`** (a v107 host always
  sends it):
  - `supported` — whether the host platform has a pinned runtime;
  - `install` — `not-installed` | `installing` with phase, byte progress and model | `ready` | `failed`
    with a `SpeechErrorCode` and the still-`usable` model after a failed switch;
  - `runtime` — `managed` or a user's own `path` install, with version and backend;
  - `engine` — `stopped` | `starting` | `ready` | `failed`;
  - `diskBytes`, and per-model `downloadBytes`.

  Every change is pushed whole on `speech.changed`, so there is no status read method. `speech.install {model}` starts or switches a model
  (progress arrives on the channel, and the result acks the start). `speech.cancelInstall` and
  `speech.remove` delete only ThinkRail's own files. The model choice is install state, not an
  `AppConfig` key.
- **Audio on a side socket.** **`SPEECH_SOCKET_ROUTE`** (`/speech?client=&protocol=`) carries one
  dictation at a time, outside the JSON request wire. Its replay cache hashes and retains every
  request, which cannot absorb 20 ms audio frames.
  - Client to host: `SpeechClientMessage` JSON (`start`, then `stop` to commit), with mono
    little-endian PCM16 binary frames at
    **`SPEECH_SAMPLE_RATE`** (16 kHz) in between.
  - Host to client: `SpeechServerMessage` JSON (`ready`, `partial` replacing the previous partial,
    `final` committing it, `error {code}`, `ended`).
  - `parseSpeechClientMessage` / `parseSpeechServerMessage` are the only readers. Both reject anything
    outside these closed shapes.
- Transcripts never enter the main wire, persistence, or error reports.

## Normalized session state

`SessionState` carries orthogonal host facts: `execution` (`idle | running`) plus stable `runId`, nullable
`needsInput` (stable `interactionId`, `tool-response | dialog | subagent-question`; a waiting tool call carries
its `toolCallId`, a pending dialog its exact replayable request, and from v155 a subagent's question waiting
for the user its `childSessionId`, `questionId`, `path`, `question` and the `ask_user_question` `args` the dock
renders, under `interactionId` `subq:<questionId>` (`SUBAGENT_QUESTION_INTERACTION_PREFIX`), which never names
a tool call; the chat's own question or dialog takes precedence and the oldest child question comes first; a
client below v155 receives `null` instead of that arm, so it never lights a dot it cannot answer), nullable latest `completion` (stable id and explicit
`succeeded | failed(error|length) | interrupted | cancelled` outcome), Pi's queue count, the live
`backgroundWork` flag (the session still owns running background commands or subagents), and the
owner-global `completionUnread` receipt projection (held false while an idle session has background work).
`isSessionWorking` is the one *working* test: `execution` running or `backgroundWork`; an older host omits
the flag, which reads as false. `SessionStateRecord` adds session/workspace/project
attribution plus the chat's `title` and `firstPrompt`; `SessionSummary.state` carries the exact attached
session's state.

`session.stateList` is an authoritative all-workspace snapshot of every top-level live or disk session and
fails rather than returning an incomplete scan. `session.state` pushes a full record after the causative Pi
event. `session.acknowledgeCompletion` compare-and-sets one exact completion id; needs-input is never
acknowledgeable. `session.nudge` atomically no-ops for needs-input, queues while the agent can drain
input, and prompts an idle session. During settlement hooks nudges and composer input remain cancellable
in their original lanes until delivery after the hook. These coordinated methods start at
`SESSION_STATE_PROTOCOL_VERSION`; older hosts simply
provide no cross-workspace state.

`workspace.markUnread` / `workspace.markRead` (`{ id }`, v86, **`WORKSPACE_READ_STATE_PROTOCOL_VERSION`**)
are the explicit read gestures over the same receipts. *Unread* relights the workspace's most recently
active idle, unblocked, background-free session whose latest completion is read and not cancelled, and
answers that `record` (or `null` when none qualifies); *read* acknowledges every unread completion in the
workspace and answers the changed `records`. Both cover disk-only sessions, never touch needs-input, and
converge other clients through `session.state` pushes. A pre-v86 host offers neither, so clients hide them.

The request registry also keeps `session.activityList` returning literal `[]` for one compatibility window,
so an already-loaded old client clears retired markers after reconnect. No activity push or type returns.

## Get right

- **Mirrors are not version-pinned in comments.** A shape re-declared here because its real home is
  Node-only carries *what* it mirrors, never *which pi version it was last checked against*: those
  markers had to be hand-edited across several files on every bump and nothing verified them. A
  UI-relevant lifecycle member must be explicit here (especially the host-enriched `agent_settled`, and
  `entry_appended`, which the host projects to `{ entryType }` so the UI can refresh stats, or to a
  `message_end` for an extension notice);
  UI-irrelevant session events may remain unmodelled and ignored. Re-audit a
  mirror when a bump's changelog touches it, not because a comment names a version.
- **Type-only, from the package roots, always** (type-only imports are erased by
  `verbatimModuleSyntax`, so the web bundle stays provider-free; the pi-ai provider/API subpaths
  statically import the Node SDKs — never touch them). The `/base` entries existed only in 0.79.8–0.79.9.
- **Path fields carry a spelling contract** (architecture Decision 22). `Project.path` and
  `Workspace.worktreePath` are the host's resolved absolute spelling. Every workspace-relative `path`
  (`FileNode`, `GitFileChange`, `ReviewAnchor`, `ReviewReadingStep`, `WorkspaceFsChangedPayload.paths`) is
  POSIX `/` and inside the worktree. Absolute paths pi reports (tool arguments, a transcript `cwd`) may use
  either separator; consumers compare them only after normalizing.
- `Model` is generic — expose as `Model<any>`.
- `AssistantMessageEvent` (the streaming deltas) is nested under `message_update.assistantMessageEvent`,
  never a top-level event `type`.
- Internal relative imports are **extensionless** (`./domain`), not `./domain.ts` — `composite` emits
  declarations, which is incompatible with `allowImportingTsExtensions`.
- **Bundle gate:** `bun build` the web app and confirm **no** `@anthropic-ai/sdk` /
  `openai` / `node:fs` appears.

## Consumed by

`web` (types + the runtime exports listed above) and `server` (same, + mapping `session.*` to `AgentSession` methods). The
shell panels need `domain` + `wsProtocol`; the `pi` types + `PiEvent` are the wire for the agent session.
