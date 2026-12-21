---
id: submodule-server-settings
type: submodule-design
status: active
title: settings — server-synced app config
parent: module-server
depends-on: [module-contracts]
---

## Responsibility

The server-synchronized app config: opaque fixed-theme selection, fixed/system mode and optional light/dark
pair, the optional root for newly created managed worktrees, additional-analytics preference and first-run dialog completion marker, host-owned new-chat model and
effort defaults, terminal replay budget and Windows shell preference, chat composer growth preset, chat/file
visual line widths plus independent pane bounds, bounded custom layout-preset catalog, JetBrains quota
display/cadence, the host-wide subagent default, plan-review policy, the host-registry extensions the
user turned off, the UI language preference (`locale`), and the user's keyboard bindings (`keybindings`). `defaultModel` / `defaultEffort`
select the defaults every new chat receives (unset model means pi's `settings.json` default when available, else the preferred available model — pi's provider default, else the first — among non-environment connections, then among all available connections; unset effort means medium);
`reviewModel` / `reviewEffort`
select the reviewer runtime (unset means that same new-chat default); `reviewAutoFix: false` records a `request_changes`
verdict and waits instead of auto-sending a fix, and `reviewAutoFixRounds` (1–10, default 3, value-checked like
`subagentMaxConcurrent`) caps the automatic fix rounds per plan step while it is on and, whatever
`reviewAutoFix` says, the reviewer runs of one review loop ([[submodule-server-host]] Review loops). **`favoriteModels`** is the picker's starred list in display
order — a whole-list client write, validated as model-shaped entries and deduped by `sameModel`;
**`recentModels`** is host-owned: `noteRecentModel(model)` (called by `host` on an explicit `session.create`
model and every `session.setModel`) puts the model first, dedupes, caps at `RECENT_MODELS_LIMIT`, persists and
publishes, while a client-supplied `recentModels` in `settings.update` is dropped before validation so no
client can rewrite the host's record of what was chosen.
The module reads, normalizes, persists, caches, and broadcasts values that intentionally follow the owner
across frontends.

Current workbench frame, workspace resource placement, current/default preset selection, side/bottom group limits, selection, and focus are explicitly absent. Those are frontend-surface-local view state under [[submodule-web-shell-layout-state]]. Built-in layout presets remain web-owned.

A numeric setting is bounded by its consumer when that domain owns the safety cap—for example `terminal`
clamps `terminalReplayKb`, so a hand-edited config cannot exhaust memory. Settings validates the shared
40–240 line-width contract and custom layout presets because it owns their cross-frontend storage contract.
It also validates the global `jbcentralQuotaEnabled` boolean and whole `jbcentralQuotaRefreshSeconds`
interval (`1–3600`, default 30), because those values govern host process cadence across every frontend.

## Boundary

- `worktreeDirectory` — the optional root of future managed worktrees (`isWorktreeDirectory`, absolute on this
  host's own platform; no `~`, because the value is a path the workspaces module joins directly), trimmed on
  write, cleared with `null`. A malformed update rejects with `WORKTREE_DIRECTORY_INVALID`; a malformed stored
  value is dropped, so the workspaces module uses its `<dataDir>/worktrees` default. Wire-gated by
  `WORKTREE_DIRECTORY_PROTOCOL_VERSION` (v145). Settings only stores it: whether a root is usable (not inside a
  managed workspace, a creation, a user's checkout or the Chats root) is decided per creation in
  [[submodule-server-workspaces]], since projects and workspaces change after the setting is saved. Changing it
  never moves existing worktrees.
- `projectsFolder` — the default parent for new projects and clones (dialogs and agent `open_project`): a
  rooted host path (`isProjectsFolder`: absolute or `~`-relative — a relative value would save and then fail
  in every consumer — and absolute on this host's own platform, so `C:\code` or `~\code` is refused on
  macOS/Linux where `resolveProjectPath` could not use it), trimmed on write, default `~/thinkrail`; a malformed update rejects with
  `PROJECTS_FOLDER_INVALID`, a malformed stored value falls back to the default. `projectsFolderNoticeShown`
  is host-owned like `recentModels`: only `markProjectsFolderNoticeShown()` sets it, and it is not an update key.
- `settleIdleDays` — the Settled-shelf idle window: a positive integer number of days (clamped to 1…365) or
  `null` for never; default `7`. Validated like every other known field; a hand-edited non-number falls
  back to the default rather than disabling settling.
- `settledRemovalDays` — days settled before the client suggests removal: 1…365 or `null` (default, never).
- **Owns:** cached current `AppConfig`; `getConfig()`; `updateConfig(partial)` (reject a non-object or unknown key → merge → validate known fields → persist → publish the merged `AppConfig` and successful applied `AppConfigUpdate`); the font settings' shape (`interfaceFont` / `codeFont` through `isFontChoice`, `codeFontSize`, `terminalFontSize`, `codeLigatures`, `fontWeightOffset`), each normalized back to its own default on load — which family a choice names, and whether it renders, is the client's; line-width and resource-free custom-preset validation/normalization; custom-preset safety caps; `setSettingsPublisher`; and `resetConfigCache` for tests.
- **Public surface (barrel):** `getConfig`, `updateConfig`, `setSubagentEnabled`, `noteRecentModel`, `markProjectsFolderNoticeShown`, `setSettingsPublisher`, `SettingsPublisher`, `resetConfigCache`, plus pure custom-preset normalization used by host startup after persistence load.
- **Allowed deps:** `persistence` (`loadConfig`/`saveConfig`); `contracts` (`AppConfig`, `LayoutPreset`,
  `isTerminalWindowsShell`, `isKeybindingOverrides`); `shared` (`CodedError`).
- **Forbidden:** host or another feature sibling; current-layout document/snapshot types; workspace ids/resources; current frame validation; owning WS channels; or importing web preset definitions.

## Get right

- **Converge on broadcast, no client optimism.** `updateConfig` persists before replacing the live cache or publishing; a failed write changes neither runtime reads nor frontends. The publisher receives the full merged config for broadcast and the applied partial update so host consumers can distinguish an explicit field write from an unrelated merge. Every frontend, including the initiator, adopts `settings.changed`. `server.welcome` seeds the same cached value.
- `terminalWindowsShell` defaults to `"auto"`; persisted values fall back through persistence's shared
  `isTerminalWindowsShell` guard, while a wire mutation outside the closed shell union rejects the complete
  update before cache, persistence, or broadcast changes. Settings owns validation and synchronization;
  `terminal` owns executable resolution and spawning.
- `questionPanelHeight` defaults to 70 and accepts only whole percents from 40 through 100 (`isQuestionPanelHeight`); a malformed stored value falls back to the default and an invalid update rejects the complete mutation. The default was 60 until 2026-11-17, and since every save writes the whole config most users had 60 stored, so a stored 60 in a config saved before then (no `configVersion`, see [[submodule-server-persistence]]) loads as 70 once; any other stored value is kept, and a 60 chosen afterwards stays 60. A 60 deliberately chosen before the change is indistinguishable and also becomes 70 (accepted by the user).
- `chatLineWidth` defaults to 80 and `fileLineWidth` to 120 (`LINE_WIDTH_COLUMNS.default`); both accept only finite integers from 40 through 240. Every settings write persists the whole config, so a stored width keeps its value across a default change — there is no migration; their `Bounded` switches independently default to `true`. A malformed stored field falls back without discarding valid siblings; any invalid supplied field rejects the complete mutation before cache, persistence, or broadcast changes.
- `subagentsEnabled` defaults to `true` when absent so old config preserves current behavior; a present non-boolean update is rejected before cache, persistence, or broadcast changes. Settings owns only that global default; workspace override and effective-value resolution stay outside this module.
- `terminalFontSize` (v143) is `null` — the terminal follows `codeFontSize` — or a whole size in
  `TERMINAL_FONT_SIZE` (`isTerminalFontSize`); an update with any other value rejects the complete mutation,
  `null` is stored as `null` (it is a value, not a wire-only clear), and an absent or malformed stored value loads
  as `null`. `codeFontSize` keeps its meaning, so an older client, which never names the field, saves font
  changes without touching a stored terminal size.
- `onboardingDismissed` defaults to `false` when absent or malformed on disk; a present non-boolean update is rejected like the other boolean fields. Only the web onboarding wizard reads it.
- `subagentMaxConcurrent` (per-chat concurrent subagents) defaults to 4 when absent or malformed on disk; a wire update outside `isSubagentMaxConcurrent` (whole 1–16) rejects the complete mutation — never clamped. Like `subagentsEnabled`, settings owns only the global value.
- The subagent ceiling keys (`subagentAccess`, `subagentMaxDepth`, `subagentBackgroundCommands`, `subagentPeers`, `subagentTreeTurns`, `subagentTreeTurnsMax`, `subagentTreeCostUsd`, `subagentHostMaxConcurrent`, and from v158 `subagentIsolatedMax` and
`subagentIsolatedAgentApply`; ranges in [[module-contracts]]) default when absent or malformed on disk, and a wire update outside its contracts validator rejects the complete mutation — never clamped. Settings owns only the global values; the workspace override and the resolved ceiling are the host's. The subagent model keys (`subagentStrongestModel`, `subagentFastModel`, `subagentAdvisorModel`: an auto policy or a `WireModel`) follow the same rule with `isSubagentTierModel` / `isSubagentAdvisorModel`; the model shape check is contracts' `isWireModelRef`, shared with `defaultModel` / `reviewModel` / `favoriteModels`.
- `disabledExtensions` lists host-registry extension `name`s the user switched off; absent means `[]` (every
  extension on). A wire update must be a list of non-blank strings or the whole mutation is rejected;
  duplicates are deduped, and **unknown names are kept** — the registry, not settings, decides what a name
  means, so a stale entry for a removed extension never breaks boot or a later update. A malformed stored
  list keeps its valid names. Settings owns only the list; `host` turns it into the agent's resolver and the
  live tool refresh ([[module-server]] § host-mediated policy).
- `extensionSettings` maps extension `name` → setting key → boolean; absent means `{}` (every declared
  default applies). A wire update must be an object of non-blank names to objects of non-blank keys with
  boolean values, or the whole mutation is rejected; it is **merged per key** into the stored map, so a
  Settings switch never resets an extension's other settings. Like `disabledExtensions`, undeclared names
  and keys are kept and inert — the registry's descriptors decide what a key means.
- `pullRequestFilters` maps a project id → the pull-request completion's last `PullRequestFilter`
  (v133; absent means `{}`). An update must map non-blank ids to valid filters or `null`, or the whole
  mutation is rejected; it is **merged per project** (`null` forgets one), so two windows remembering
  filters for different projects never overwrite each other. Malformed stored entries are dropped on
  load. A closed project's entry is kept and inert.
- `keybindings` maps a command id to the user's chords (`[]` = unbound; absent = the command's defaults);
  absent means `{}`. Settings checks **shape and grammar only** (`contracts`' `isKeybindingOverrides`):
  non-blank ids, lists of `isKeybindingChord` strings; a malformed value rejects the whole mutation with
  the `CodedError` `KEYBINDINGS_INVALID`. An update **replaces the whole map** (an editor writes every
  binding it keeps) and dedupes each list; **unknown ids are kept** — an extension may be switched off or
  not installed, and which chord a command may take (no plain keys, conflicts) is the client's resolver's
  rule ([[submodule-web-keybindings]]). On load, malformed chords are dropped, an entry left with none falls
  back to its defaults, and a stored `[]` stays unbound. Gated on `KEYBINDINGS_PROTOCOL_VERSION` (v123):
  an older host rejects the key, so the client sends it only above the gate (`supportsKeybindings`).
- `disabledSubagents` lists agent definition names switched off globally; absent means `[]`. Validation,
  dedupe and unknown-name retention are `disabledExtensions`'; `host` turns it into the agent's live
  per-name resolver ([[submodule-server-host]]) and [[module-pi-subagents]] enforces it.
  **`setSubagentEnabled(name, enabled)`** (the `subagent.setEnabled` write) validates a non-blank string and
  a boolean, then adds or removes only that name against the latest cached list and calls `updateConfig`
  synchronously: with no await between read and write, concurrent intents for different names from
  different windows both survive without another state owner, and an invalid intent or failed write
  changes nothing. Whole-list `settings.update` stays accepted; the UI uses the per-name write. Accepted
  limitations: the list is global by name, so disabling a project role `deploy` in one workspace also
  disables an unrelated `deploy` elsewhere, and a disabled name no longer listed stays disabled but is not
  shown; with every role disabled the `Agent` tool stays registered with an empty roster — the delegation
  switch (`subagentsEnabled` or the workspace override) is how to remove it.
- `disabledPackages` is the same shape for installed pi packages, keyed by the package identity the
  catalog reports (`PiPackageSummary.identity`); it exists because pi has no "whole package off" setting
  and writing pi's per-resource filters would reset a user's own filters on re-enable. Validation,
  dedupe and unknown-key tolerance are identical to `disabledExtensions`.
- `locale` is `"system"` (default) or a canonical BCP-47 tag (`isLocalePreference`: `pt-BR`, not
  `pt-br`). Settings never checks that a language is available — bundled catalogs belong to the web build
  and local files to [[submodule-server-locales]] — so a tag whose file was deleted persists and returns
  with the file. A malformed stored value falls back to `"system"`; a malformed update rejects the whole
  mutation.
- JetBrains quota display defaults on and its interval defaults to 30 seconds when either stored field is absent/invalid. Wire updates reject a non-boolean flag or a non-integer/out-of-range interval atomically; they never clamp a caller's value into a different persisted choice.
- Theme availability/labels/palettes, operating-system appearance, and the effective theme are not server concerns. `theme` remains the opaque fixed choice; `themeMode` defaults to `"fixed"`, and `systemThemePair` remains absent until first use. A persisted pair is retained only when both slots are strings; malformed pairs are dropped, and system mode without a retained pair normalizes to fixed without replacing a valid fixed id. A missing/invalid mode also normalizes to fixed while an independently valid dormant pair may survive. Entering system mode requires a complete valid-shaped existing-or-incoming pair; a pair mutation replaces both slots atomically. Unknown ids remain persisted for each independently shipped frontend to resolve by required appearance.
- A `settings.update` carrying `theme` without explicit `themeMode` is a legacy-compatible fixed-theme action and sets mode to `"fixed"`. Thus an old client connected to a system-configured host can never appear to change only itself: its deliberate theme choice exits system mode through the ordinary persist-before-broadcast path.
- Retired host-layout and chat-message-order fields, and the host-owned `recentModels`, are dropped from an update without error rather than persisted or broadcast, so older clients that still send them keep working. Layout instantiation and transcript order are frontend-local preferences.
- **Update keys are a closed set; stored keys are not.** `updateConfig` rejects a non-object payload and any key outside `AppConfigUpdate` plus the retired keys, before cache, persistence, or broadcast changes. The accepted set is compile-checked against `AppConfigUpdate`, so a contract change that adds or removes a key fails the build until the set matches. Unknown keys already on disk still load and survive later valid updates, so an older host keeps a newer host's settings. A newer client must gate any new key on the host protocol version, as `THEME_SYSTEM_PROTOCOL_VERSION` gates appearance settings; an older host rejects the whole update rather than persisting an unknown key.
- **An accepted key is value-checked before it reaches the merge; only the effort levels are trusted.** `terminalReplayKb` must be a finite number (its range stays with `terminal`, which clamps on read), `composerGrowthLimit` one of the closed growth presets, and `defaultModel` / `reviewModel` `null` or model-shaped like a `favoriteModels` entry, alongside the typed checks the other fields already have. A malformed value rejects the whole update before cache, persistence, or broadcast changes, exactly like an unknown key. `defaultEffort` / `reviewEffort` carry pi's `ThinkingLevel`, for which `contracts` has no runtime list, so they pass on the wire type alone and the new-chat resolver clamps an unknown level through pi; adding a level list to `contracts` is the way to close that, not a settings-local copy.
- Custom layout presets are a complete top-level catalog replacement, not a nested per-item patch. Each value is bounded, resource-free, uniquely identified, uses only the current preset schema, and contains no workspace/tab/session/terminal identity. A malformed persisted member is isolated during config validation; a wire mutation with any malformed member is rejected as a whole. No alternate config key or old preset schema is read or upgraded.
- Deleting or editing a custom preset changes only the shared definition. It cannot mutate any frontend's instantiated frame or local default selection.
- Analytics preference and first-run dialog completion are validated booleans. The dialog may persist the
  default-on preference alone; a preference-only write never infers completion. Confirmation without a
  preference is rejected, and changing a confirmed decision writes both fields. The delivery gate belongs to
  [[submodule-server-analytics]]; the dialog lifecycle belongs to [[submodule-web-panels]].
- `null` clears optional `defaultModel`/`defaultEffort` and `reviewModel`/`reviewEffort` overrides; it is a wire-only sentinel and never persists.
- Stored `favoriteModels` / `recentModels` that are not arrays fall back to `[]` on load without discarding valid siblings; a wire `favoriteModels` with any non-model member rejects the whole update.
