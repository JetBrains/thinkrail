---
id: module-server
type: module-design
status: active
title: Engine host (server library)
parent: architecture
depends-on: [module-contracts, module-shared, module-channel]
tags: [host]
references: [module-artifact-tests]
---

## Responsibility

The engine host as an embeddable library. Serves the browser↔host wire (`Bun.serve` HTTP+WS, static SPA)
and runs the `pi` agent in-process via `createAgentSession`. Launched in-process by `apps/cli` and the
Electrobun `apps/desktop`; it has no standalone entrypoint of its own (a `dev.ts` boots it for development /
e2e).

## Boundary

- **Owns:** the HTTP+WS server, static serving, the WS dispatch registry, server-side feature services
  (project/workspace/git/fs/terminal + the in-process `AgentSession` manager), and `~/.thinkrail`
  persistence.
- **Public surface:** `createServer(options) → Promise<RunningServer>`
  (`{ port, ownerToken, fingerprint, claimToken, relay, relayLink, onRelayLink, startAttributionClaim,
  stop, shutdown }`; options include `tls`, `behindProxy`, `socket`, `publicUrls`, `relay`, `relayLink` and
  `gateway`, [[submodule-server-host]] § Listeners, § Relay and § Gateway) — saved-choice attribution waits for the launcher's
  explicit UI-readiness call; `stop()` is synchronous resource disposal for low-level tests (Linux worktree
  watchers finish closing over the next turns, see `watch`) while `shutdown()` is the idempotent,
  bounded production lifecycle (settle sessions + drain turn receipts/analytics and dispose sockets/PTYS/watchers)
  every launcher must await — the public
  factory starts Central artifact watching and applies the initial current PI runtime before binding a socket
  or exposing handlers—falling back to a plain runtime with closed `load-failed` status when the configured
  Central extension fails—so every embedder gets the same bootstrap invariant — and
  `bootHost(options) → BootedHost` (the process-boot wrapper: installs crash logging, resolves the
  login-shell environment only when the launcher opts in with `resolveShellEnv: true`, applies the stored
  host environment ([[submodule-server-environment]]), pre-warms the
  same initialization before choosing a port, awaits `createServer`, and installs SIGINT/SIGTERM graceful-shutdown handlers), both re-exported from
  `host/` with `ownerUrl` / `claimUrl` / `ownerLinkUrl` (the package re-exports exactly these launcher names, not `host`'s
  HTTP layer); `bootGateway` + `BootGatewayOptions` + `RunningGateway` + `gatewayLinkUrl` + `requestGatewayAdminLink` + `GatewayAdminLink` (from
  `gateway/`, for `thinkrail gateway`) and `createGateway` + `GatewayOptions` (an embedder's, and the
  e2e admin-page fixture's, gateway over its own spawner); `detectPublicIp` + `CertificateIdentifier` (from `tls/`, for
  `serve --public` to choose its identifiers), `storedOwnerToken` (from `people/`, for
  `thinkrail claim-link`), `bootRelay` (from `host/`, the relay role alone for `thinkrail relay`) and
  `mintPairingToken` + the relay's types (from `relay/`, for `thinkrail relay-token`); plus `registerBundledRuntime` (+ its types, re-exported from `agent/`) — the compiled-binary
  seam by which a launcher that cannot path-load the bundled pi extensions (no `node_modules` inside a
  `bun build --compile` binary or packaged Electrobun server runtime) injects them as value-imported factories + a staged skills dir (registry extensions need no injection — their factories arrive through the
  static import graph), injects
  the staged macOS/Windows OS-trash helper paths, and registers pi's statically-bundled provider flows
  (the OAuth flows + the Bedrock module) that pi otherwise reaches through binary-hostile
  variable-specifier dynamic imports (see the agent SPEC). Build-only
  **`@thinkrail/server/build-support`** is the single manifest of bundled extension entries, skill roots,
  per-platform `bun-pty` libraries, and trash helpers consumed by both launcher packagers. Artifact
  fixture/assertion runners live in [[module-artifact-tests]], not in this library. The package also exposes the
  **`@thinkrail/server/agent` subpath export** (the `agent` barrel): the
  server-side session surface for the **headless workflow-test harness** (`e2e/workflows/`), which
  drives real in-process sessions through the production wiring without booting the HTTP host — a
  deliberate second entry that avoids evaluating `host` (Bun-only: `Bun.serve`, `bun-pty`) under the
  node-run e2e worker. Not for `apps/*` use — the web/CLI boundary rules are unchanged.
- **Allowed deps:** `contracts` (types + WS constants), `shared` (`shellEnv` and the Central adapter),
  `@thinkrail/channel` (`host`'s `/channel` endpoint, `people`'s channel key and the `relay`,
  [[module-channel]]), `bun-pty`,
  `@earendil-works/pi-coding-agent` + `@earendil-works/pi-ai` (runtime), `extension-api` (`./server` types; `./installed`, the manifest reader, from `extensions/installed` only)
  + every `thinkrail-extensions/*` **server subpath only** (the registry's composition edge; the host no
  longer depends directly on a pi package an extension owns), `pino` + its pretty/rolling
  destinations (host diagnostics), `jsonc-parser` (targeted shared Pi configuration edits), Bun/Node.
- **Deployment obligation:** product behavior lives in the owning server feature module and is composed by
  `host`; launchers only supply boot options and packaged resources. When a demonstrated second environment
  needs a different implementation, the owning feature defines one narrow injected port rather than a
  host-wide platform adapter.
- **Forbidden:** importing `web`/`cli`/`desktop`; being bundled into the browser; branching product behavior
  on launcher identity.

## Internal modules

Each lives in `src/<name>/` as a bounded sub-module: a `SPEC.md` (its own boundary) + an `index.ts`
**barrel** that is its only public surface. Siblings import a module **through its barrel, never its
internals**. The edges between them are owned here (see the dependency graph), not in the leaf specs.

| module | owns | spec |
| --- | --- | --- |
| `host` | `Bun.serve` HTTP+WS, static SPA, the WS dispatch registry, channel publish, the end-to-end `/channel` endpoint for installed clients | [host/SPEC.md](src/host/SPEC.md) |
| `access` | principals, grants and the one authorization check every wire request, byte route and side socket passes | [access/SPEC.md](src/access/SPEC.md) |
| `people` | the host's Ed25519 identity and its bound X25519 channel key, the owner token, people with their devices and host grants (`<dataDir>/access/`) | [people/SPEC.md](src/people/SPEC.md) |
| `tailscale` | tailnet identity next to `tailscaled`: the LocalAPI client (status, WhoIs), `tailscale serve` header trust from loopback, tailnet peer addresses, cached detection | [tailscale/SPEC.md](src/tailscale/SPEC.md) |
| `spawner` | one host per person under their own OS user: the `HostSpawner` contract and the Linux OS-user backend, for the gateway | [spawner/SPEC.md](src/spawner/SPEC.md) |
| `gateway` | the team server (`thinkrail gateway`): its own people, one host per person through the spawner, each on a port (origin) of its own, routing to it over its socket with a signed principal, the admin API, and the model proxy for admin-shared keys (`<dataDir>/gateway/`) | [gateway/SPEC.md](src/gateway/SPEC.md) |
| `relay` | the relay role (a home host reachable through its owner's server: host links, installed clients' channels as opaque streams, browser https per host port, limits) and a host's link to its relay (`<dataDir>/relay/`) | [relay/SPEC.md](src/relay/SPEC.md) |
| `push` | standard Web Push to a device's installed PWA: the host's VAPID key, RFC 8291 encryption, the send, the push-service allow-list, the device → subscription store (`<dataDir>/push/`) and the session-state triggers | [push/SPEC.md](src/push/SPEC.md) |
| `tls` | built-in ACME (Let's Encrypt) certificates for a host browsers reach: the RFC 8555 client, CSR, renewal manager (`<dataDir>/tls/`) and public-address detection | [tls/SPEC.md](src/tls/SPEC.md) |
| `persistence` | JSON domain/config state under the data dir | [persistence/SPEC.md](src/persistence/SPEC.md) |
| `hostState` | the check that keeps the data dir and the pi agent dir from being served as a project or a file | [hostState/SPEC.md](src/hostState/SPEC.md) |
| `log` | explicit leveled diagnostics → pretty stderr + agent-oriented JSONL under `<dataDir>/logs` (pino-roll daily/10 MB rotation, 14 rotated + active); arbitrary console output stays terminal-only | [log/SPEC.md](src/log/SPEC.md) |
| `settings` | server-synced app config, including the shared custom-layout-preset catalog and Central quota preferences (never current/default layout) | [settings/SPEC.md](src/settings/SPEC.md) |
| `environment` | the stored host environment (pi config folder + variables) applied to `process.env` at boot | [environment/SPEC.md](src/environment/SPEC.md) |
| `locales` | the user's local language files in `<dataDir>/locales/`: validate, watch, `locales.list`/`changed` | [locales/SPEC.md](src/locales/SPEC.md) |
| `themes` | the user's theme files in `<dataDir>/themes/`: read, watch, `themes.list`/`changed` (the client validates) | [themes/SPEC.md](src/themes/SPEC.md) |
| `fonts` | the user's font files in `<dataDir>/fonts/` (in-house sfnt reader, uploads, watch) and the OS's installed families: `fonts.list`/`installed`/`changed` | [fonts/SPEC.md](src/fonts/SPEC.md) |
| `speech` | on-demand local voice input: pinned `nemo-speech` + Nemotron download, PATH reuse, `speech.*` state | [speech/SPEC.md](src/speech/SPEC.md) |
| `projects` | stable known-repo registry: open/recent views + lossless close/reopen (validate, dedupe, slug) | [projects/SPEC.md](src/projects/SPEC.md) |
| `workspaces` | workspaces = `git worktree`s on their own branch | [workspaces/SPEC.md](src/workspaces/SPEC.md) |
| `git` | the `git(cwd, args)` runner + worktree status/diff vs base + branch list | [git/SPEC.md](src/git/SPEC.md) |
| `subprocess` | `runBounded(argv, …)`: one child, one budget, killed by process group on expiry | [subprocess/SPEC.md](src/subprocess/SPEC.md) |
| `github` | read-only local `gh` auth status (shell-out) for the New-Workspace surface | [github/SPEC.md](src/github/SPEC.md) |
| `branch-review` | best-effort GitHub PR / GitLab MR for a workspace branch, with an open PR's checks, review decision, and merge state; a project's open GitHub PRs for the New Workspace picker | [branch-review/SPEC.md](src/branch-review/SPEC.md) |
| `pr` | `pr.open` / `workspace.push`: push the workspace branch + open/update its GitHub PR, body from the plan, commits, or a template; ready / merge / reopen it and delete its remote branch | [pr/SPEC.md](src/pr/SPEC.md) |
| `fs` | read dirs/files inside a worktree (path-contained), the Files tree's copy, rename, move + delete-to-trash, and the one byte classification (text/mime/sha-256) | [fs/SPEC.md](src/fs/SPEC.md) |
| `changes` | host-owned revert of a hunk or a file's whole change in the worktree, with undo receipts | [changes/SPEC.md](src/changes/SPEC.md) |
| `turns` | per-agent-run worktree snapshots → the change set each run produced (`workspace.turns`, `turn.changed`) | [turns/SPEC.md](src/turns/SPEC.md) |
| `trash` | move a path to the OS trash through the bundled helpers (never `unlink`) | [trash/SPEC.md](src/trash/SPEC.md) |
| `artifacts` | the workspace's agent artifacts (`.thinkrail/context/` files with hard-linked kept copies, attribution to the writing chat) and the ignored outputs of its agent runs | [artifacts/SPEC.md](src/artifacts/SPEC.md) |
| `resourceHistory` | the durable per-chat archive of background commands and subagents behind Resources (records + command log tails) | [resourceHistory/SPEC.md](src/resourceHistory/SPEC.md) |
| `spec` | the worktree's spec-graph snapshot (`spec.graph`) + project-level `projectHasSpecs`, via `pi-spec-graph/core` | [spec/SPEC.md](src/spec/SPEC.md) |
| `todos` | a chat's per-session TODO plan read/write (`todo.*`), via `pi-todos/core` | [todos/SPEC.md](src/todos/SPEC.md) |
| `reviews` | draft review comments on files/diffs: store + anchoring + context-package render | [reviews/SPEC.md](src/reviews/SPEC.md) |
| `watch` | per-worktree fs watcher → debounced `workspace.fsChanged` invalidation push | [watch/SPEC.md](src/watch/SPEC.md) |
| `terminal` | workspace-scoped `bun-pty` terminals | [terminal/SPEC.md](src/terminal/SPEC.md) |
| `agent` | in-process pi sessions + current/retained runtime generations + one-shot completions | [agent/SPEC.md](src/agent/SPEC.md) |
| `images` | image bytes off the WebSocket: `ImageContent` → `WireImage` reference projection, the bounded reference cache, and `GET /images/…` | [images/SPEC.md](src/images/SPEC.md) |
| `extensions` | the server registry of ThinkRail extensions — built in (`@thinkrail/ext-*/server`) and installed at runtime (`installed/`: `extensions.json`, install root, descriptor loader, web-half assets): the runtime list, inline flattening, owner-scoped skill resolution | [extensions/SPEC.md](src/extensions/SPEC.md) |
| `extension-catalog` | the community extension catalog (`catalog.json`) fetched, validated and cached for the in-app Discover tab (`extensions.browse`) | [extension-catalog/SPEC.md](src/extension-catalog/SPEC.md) |
| `auth` | provider status/login plus native JetBrains Central lifecycle and quota orchestration | [auth/SPEC.md](src/auth/SPEC.md) |
| `assist` | ad-hoc one-shot tasks (plan summaries, PR descriptions) on a cheap model, best-effort | [assist/SPEC.md](src/assist/SPEC.md) |
| `analytics` | always-on basic events + sanitized error reports, and preference-controlled optional insights → PostHog sink (privacy contract in its spec) | [analytics/SPEC.md](src/analytics/SPEC.md) |
| `feedback` | host-scoped usage count, addressed survey invitation lifecycle and the launched PostHog survey | [feedback/SPEC.md](src/feedback/SPEC.md) |
| `dialog` | the host's native folder picker | [dialog/SPEC.md](src/dialog/SPEC.md) |
| `editors` | detect installed editors/IDEs, launch one at a worktree, reveal a worktree in the file manager | [editors/SPEC.md](src/editors/SPEC.md) |
| `history` | prompt recall + conversation search over pi's session files | [history/SPEC.md](src/history/SPEC.md) |
| `search` | the search palette's host providers (file names and specs from one root, plans, chat transcripts — chats and workspaces are the palette's own rows) and the transcript preview, ranked with the shared matcher; Find in Files' bounded text search over the same root | [search/SPEC.md](src/search/SPEC.md) |
| `templates` | file CRUD over pi's prompt-template dirs (global + project scoped) | [templates/SPEC.md](src/templates/SPEC.md) |
| `authoring` | the repeat hint's other two saves: a new skill (`SKILL.md`) and a rule appended to the loaded `AGENTS.md`, their targets, and existing skill bodies | [authoring/SPEC.md](src/authoring/SPEC.md) |

`src/index.ts` re-exports `host` + the `agent` barrel's `registerBundledRuntime` seam; explicit package
subpaths expose build support and sanctioned history fixtures without widening the runtime barrel. `src/dev.ts` boots
the host from env via `bootHost` for dev/e2e; `src/devRelay.ts` boots a relay without TLS on loopback
(`bootRelay` without `acme`) and prints its URL and a pairing token as JSON, for the relay e2e.

## Internal dependency graph

`host` is the **only composition root** of a host — it wires each feature's handlers into the WS registry.
`gateway` is the composition root of the gateway role, which boots no host.

- `host` → `access`, `people` (principal resolution, `/access/*`, the `access.*` wire, the channel key and a
  channel's device, the people a push reaches), `push` (the `push.*` wire and the notifier, [[submodule-server-host]] § Web Push; the push text is `@thinkrail/locales`' `EN`, external-style), `tailscale` (Tailscale mode's WhoIs, serve headers and detection), `tls` (the certificate manager `bootHost` builds and the listeners serve), `relay` (the relay role `createServer({ relay })` and `bootRelay` start on the host's listeners, and the host's link to its relay), `projects`, `workspaces`, `git`, `github`, `branch-review`, `pr`, `fs`, `spec`, `todos`, `reviews`, `changes`, `turns`, `watch`, `terminal`, `dialog`, `editors`, `agent`, `auth`, `assist`, `settings`, `environment`, `locales`, `themes`, `fonts`, `speech`, `history`, `search`, `templates`, `authoring`, `analytics`, `feedback`, `artifacts`, `extension-catalog`, `trash` (a chat's folder), `log`, `persistence` (`dataDir`, for the crash report), `images` (the `/images` route, its source seam, and forgetting a deleted chat)
- `search` → `contracts`, `git` (`gitAsyncStream` for `ls-files` and `grep`), `log`; `history`, `spec` and `todos` for types only — `host/search.ts` injects every reader (projects, workspace records, the history index's `sessions()`, spec snapshots, stored plans, the file check `fs.readableFileSize` and the text check `fs.classifyBytes`), the Default provisioning (`workspaces.listWorkspaces`) and the root watch (`watch.ensureWatch`, prewarm); it opens no file itself but the bounded text search's direct read of a chat folder's walked files (`git grep` reads a repository's) — files and specs preview client-side over `fs.readFile`
- `hostState` → `persistence` (+ pi's `getAgentDir`, external)
- `workspaces` → `projects`, `git`, `hostState`, `persistence`
- `branch-review` → `git`, `subprocess`, `github` (`ghSetupProblem` — the named reason a pull-request listing failed)
- `pr` → `workspaces`, `git`, `todos`, `branch-review` (provider detection + gh-output parsing + the shared CLI runner), `github` (`ghSetupProblem` — the named compare-fallback reason)
- `projects` → `git` (shared runner), `hostState`, `persistence`
- `git` → `subprocess` (every child that talks to a network or another CLI), `fs` (`resourceMeta`/`decodeText` — a diff side's content classification is the same one `fs.readFile` reports)
- `fs` → `hostState`, `persistence` (workspace lookup), `trash` (`claimAndTrashFile` — the Files tree's Delete, the same claim-then-trash path `changes` uses)
- `changes` → `git` (the scope→range resolver + the original side's blob at its resolved oid), `fs` (path containment + byte identity), `persistence` (workspace lookup), `trash` (a revert that removes a file)
- `turns` → `git` (`snapshotWorktree` + the `turn` scope's `gitStatus`), `persistence` (`turns.json`), `log`; it never imports `agent` — `host` feeds it the session event stream and resolves a session to its workspace, the same composition the run analytics observer uses
- `github` → `subprocess` (the `gh auth status` probe runs under the same bounded runner as `git`/`branch-review`)
- `fonts` → `subprocess` (the installed-font query runs under the same bounded runner)
- `speech` → `subprocess` (PATH probe, archive unpack), `persistence` (`dataDir`), `log`
- `git`, `spec`, `watch`, `terminal`, `settings`, `locales`, `themes`, `fonts`, `analytics`, `feedback` → `persistence` (`locales` also → `@thinkrail/locales` root, external-style: catalog validation and file naming) (`spec` also → `pi-spec-graph/core`, external; `analytics` also → the pi-ai built-in provider/model catalog + `posthog-node`, external—the identity-bucketing vocabulary and delivery SDK)
- `log` → `persistence` (`dataDir`) — and **any feature module (+ `host`) may → `log`**: it is the one
  cross-cutting edge, like `persistence`, exempt from the never-each-other rule (today: `host`,
  `agent`, `workspaces`, `watch`, `git`, `todos`, `reviews`, `analytics`, `resourceHistory`, `artifacts`, `fonts`, `speech`, `search`, `tls`, `relay`). `persistence` never imports
  `log` (would cycle); `initLogging` is called only from `host`'s `bootHost`
- `todos` → `workspaces` (worktree path lookup) + `pi-todos/core` (external, value-imported, pi-free)
- `reviews` → `hostState`, `workspaces` (worktree path lookup), `persistence` (data dir), `git` (the review's baseSha
  resolve, plus the diff range + blob read behind a base-side anchor and the worktree-entry read
  behind a Git-scoped worktree anchor), `fs` (the shared byte
  classification + sha-256 an anchor's `contentHash` is). The `review.send*` flows are
  **composed in `host`'s handlers** (reviews builds the package, `agent` runs the session — no
  `reviews`→`agent` edge; `host` serializes sends *and* review mutations per workspace via
  `reviewLock`, and re-attaches the review's persisted chat via `agent.ensureSessionAttached`), and the
  agent-side `resolve_comment` tool delegates back through a seam
  `host` installs (`agent.setReviewCommentHandler` → `reviews.resolveCommentFromAgent`)
- `environment` → `persistence` (`environment.json`), `log` (+ `@thinkrail/shared/shellEnv` for the launch keys and pi's `getAgentDir`, external); never `settings`
- `assist` → `agent` (the one-shot completion primitive)
- `auth` → `agent` (the current runtime/auth facade plus candidate prepare/activate; one-way, `agent` never imports `auth`)
- `agent` → `log`, `persistence` (`dataDir` for delegation plus session lifecycle/receipt load-save operations),
  `trash` (a chat delete's recoverable transcript move), `resourceHistory` (records its owners' lifecycle and reads
  what they no longer hold), `extensions` (the registry's flattened parent and
  child inline extensions plus, in unbundled dev, its skill roots; the install-time kind rule and the
  shared jiti env lock), `history` (`displayTranscript` — the
  JSONL display projection `getMessages` shares with search so compaction keeps pre-cut turns reviewable),
  `images` (projects every host→page image at its wire seams, and `imageDimensions` for the oversized-image
  guard) — otherwise the pi runtime alone; auth
  passes desired opaque Central paths through its public generation seam
- `extensions` → `@thinkrail/ext-*/server` + `@thinkrail/extension-api/server` (external), `log`; its
  `installed/` sub-module also → `@thinkrail/extension-api/installed` (the manifest reader), `@earendil-works/pi-coding-agent` values (installer, public loader) and
  `typebox` (external); the data dir arrives as a parameter from `host`, so there is no `persistence`
  edge; `buildSupport.ts` (build-only) reads only the built-ins to stage their skill roots
- `extension-catalog` → `contracts` (types), `@thinkrail/shared/codedError`; a leaf whose only outbound request is
  the catalog URL — `host/extensions.ts` passes it the installed names from `extensions`, so it imports neither
- `resourceHistory` → `persistence` (`dataDir`), `log`
- `agent` and `artifacts` share the Node-only `src/piPaths.ts` mirror of pi's local path rules
  ([[pi-compatibility]]). This keeps artifact attribution consistent with tool execution without
  importing the agent or loading pi from the artifact index.
- `artifacts` → `persistence` (`dataDir`, workspace records), `git` (`gitAsync` — the ignored-root listing), `trash` (a discarded kept copy), `log`; it never imports `agent` or `watch` — `host` feeds it session events and change nudges, the same composition as `turns`
- `people` → `access` (principal and grant types), `persistence` (`dataDir`), `log`; the `@thinkrail/channel`
  package for the channel key's binding
- `tailscale` → `log` (the throttled LocalAPI warning); it decides nothing about people — `host` hands its answers to `people`
- `tls` → `persistence` (`dataDir`), `log`
- `relay` → `people` (the identity, its channel key, `hostIdOf` / `fingerprintOf` —
  the relay's own key is the same kind, in `<dataDir>/relay/`), `persistence` (`dataDir`), `log`;
  `@thinkrail/shared/secretFile` (the 0600 files) and the `@thinkrail/channel` package (and its link
  subpath's `keepChannel`). It never imports `host` or
  `tls`: `host` hands it a `listen` that serves its ports with the certificate
- `push` → `persistence` (`dataDir`), `contracts` (session state types); it never logs: `host` decides who a push reaches and what it says, and logs what failed
- `gateway` → `host` (its HTTP layer only: `listen`, `certifiedServer`, the request guard,
  `forwardedRequest`, `createAccessRoutes`, `cookieValue`, `viewTokenOf`), `people` (its own people state
  and flows, the link and signed-principal codec), `spawner`, `tls`, `access` (`hasHostAccess`, `ANONYMOUS`), `log`,
  `persistence` (`dataDir`);
  nothing imports it but the package barrel. `host` reaches the gateway's other half through `people`
  (verifying the signed principal) and `agent` (`setGatewayModels`), never `gateway` itself
- `persistence`, `dialog`, `history`, `templates`, `authoring`, `subprocess`, `trash`, `images`, `access`, `spawner` → (leaves; `access` takes its `ResourceLocator` from `host`; `spawner` takes every side effect injected)

Rules: features never import `host`, and never each other except the edges above. The graph is acyclic.
`agent`'s WS surface (`session.*` + `pi.event` forwarding) attaches to `host`. Features that push on their
own never import `host` either: they expose a **publisher-injection seam** (`setTerminalPublisher`,
`setSessionPublisher` + `setSessionCreatedPublisher` + `setSessionDeletedPublisher` +
`setSessionStatePublisher`, `setLoginPublisher`, `projects`' `setProjectPublisher` for the full-snapshot
`project.updated` lifecycle, `workspaces`' `setWorkspacePublisher` for the
`workspace.created`/`updated`/`removed` lifecycle trio, `settings`' `setSettingsPublisher` for
`settings.changed` (full merged config plus the successful applied update for host-side explicit-field effects),
`feedback`'s addressed invitation publisher, and auth's Central action analytics +
`provider.changed` invalidation publishers) that
`host` installs at `createServer`—so channel/analytics wiring lives only in `host`. Current layout has no
host module, persistence, method, or publisher.

`settings` validates the bounded resource-free custom-layout-preset catalog it owns. Current/default preset,
group limits, frame, workspace resource placement, selection, and geometry never reach the host. The
workspace-create and boot-recovery paths compose `workspaces` with `terminal`: reserve the deterministic
process-free default terminal, then clear the workspace's pending marker only after durable catalog success. No sibling imports
another for that handshake. Terminal links compose `terminal`, `workspaces` and `fs` the same way: `terminal`
names the directories a printed path is relative to, `workspaces` decides which workspace owns each absolute
path (the rule `workspace.resolvePath` uses), and `fs` confirms what exists inside the worktree.
`history` stays registry-free (never imports `projects`/`workspaces`); `host` injects the scope filter
+ labels from the registries at the handler layer (`history.search` handler). `templates` stays
registry-free too — it takes a plain `cwd`, never a `workspaceId`; the `template.*` handler resolves
`workspaceId` → `cwd` via `workspaces` before calling into `templates`. `authoring` is the same kind of
leaf: the repeat-hint handlers resolve the location, read `repeatHints` / the muted fingerprints, gather
covered bodies from `templates` + `authoring`, call `history.findRepeat`, and after a save with a
`sessionId` ask `agent` for the session's resource reload — none of the three leaves knows the others.

Analytics is host-mediated the same way: **every capture call site lives in `host`**. Host translates
existing boot, session, setup, task, review and PR observations into the closed event vocabulary and
syncs the additional-data delivery gate from applied updates that explicitly contain `analyticsEnabled`;
unrelated settings broadcasts preserve the current preference. Correlation stays host-local and clears when
sharing is disabled. `analytics` has no `settings` edge and no feature module knows analytics exists.

The Chat Resources integration adds `agent` → `pi-background-commands` as an external
package edge, alongside its existing delegation packages. `host` continues to compose the wire
through the `agent` barrel; there is no new resource-manager sibling or `agent` → `terminal` /
`subprocess` / `settings` edge. Command lifecycle and bounded output belong to the portable package,
while the manager owns its association with an actual parent session. What must outlive the host — the
chat's finished records and command log tails — lives in the `resourceHistory` leaf, which only `agent`
feeds and reads; `host` reaches it solely through the `agent` barrel.

Subagent availability is also host-mediated: `settings` owns the global default, `workspaces` owns the
optional local override, and `host` injects their effective value into `agent` plus requests live-session
reevaluation after either mutation. No feature imports a sibling to derive the policy.

Extension on/off is host-mediated the same way: `settings` owns `disabledExtensions`, `extensions` owns the
registry and its catalog derivation, and `host` injects the set into `agent` through
`setDisabledExtensionsResolver`, answers `extension.list` by joining the registry catalog with the setting,
and calls `refreshExtensionTools()` after an applied update that contains `disabledExtensions`. There is no
`agent` → `settings` or `extensions` → `settings` edge.

## Get right

- **No process isolation** — a fatal agent/provider fault takes the whole host down (accepted tradeoff).
- **No general cross-process state coordination** — `bootHost` permits multiple hosts to use the same data
  directory. Installation identity, its one-time event claim, and browser-attribution attempts use narrow
  exclusive filesystem operations; other shared persistence has no general lock, transaction, or
  convergence guarantee, so concurrent writes may be last-writer-wins.
- **One graceful shutdown per host** — launchers await `RunningServer.shutdown()`; repeated calls share one
  promise, while abrupt death relies on operating-system process cleanup.
- **WS commands return values directly**; only events + extension-UI use push channels.
- Binds beyond localhost via `host` option (the Tailscale seam); which host names and origins may then
  reach it is the request guard's rule ([[submodule-server-host]]).
- **Tests never see the developer's home** — `bunfig.toml` preloads `test/isolatedHome.ts`, which points
  `HOME` at a fresh temp dir, removed after the run, and clears `CLAUDE_CONFIG_DIR` / `CODEX_HOME` /
  `GEMINI_CLI_HOME` / `PI_CODING_AGENT_DIR` (turbo passes the last one through). Portable
  skill aliases and pi's `~/.agents/skills` otherwise imported the machine's real libraries, so the skill
  catalog budget and its hint made results depend on whoever ran the suite. It also strips PI's ambient
  provider credentials (`@thinkrail/shared/ambientCredentials`, the e2e runner's list): an exported
  `ANTHROPIC_API_KEY` otherwise made the host see a configured provider, changing default models and
  thinking levels and timing suites out on model-catalog refresh (#1615). `test/isolatedHome.test.ts`
  guards it.

## Later

Persistence behind a data layer, `owner` threading.
