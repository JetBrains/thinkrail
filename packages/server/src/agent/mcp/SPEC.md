---
id: submodule-server-agent-mcp
type: submodule-design
status: active
title: "agent/mcp — host-owned MCP layer: pi-parity config loader, writers, fingerprints, per-session host extension"
parent: submodule-server-agent
depends-on: [module-contracts]
tags: [mcp, pi]
---

## Responsibility

What ThinkRail owns around pi's built-in MCP: at the configuration layer, reading the two `mcp.json`
files exactly as pi does, editing them safely from a long-lived multi-client process, and the two
host-only derivations — the exposure normalization that stands in for codemode, and the per-entry
fingerprint behind repo-server approvals; at the session layer, the per-session host extension that
guards calls and the per-server lock that keeps two sign-ins for one server from running at once; and
reading one server's lines from pi's shared MCP log. The engine (connections, OAuth, tools) stays pi's;
this module never opens a connection.

Upgrade removal gates live in [[pi-compatibility]]; the contracts below own the implementation detail.

## pi facts (`@earendil-works/pi-coding-agent`, the catalog-pinned version)

pi does not export `loadMcpConfig` / its own `validateMcpServerConfig` / its writers, and a host-supplied
`loadConfig` replaces pi's loader wholesale — so `config.ts` is a **port** of `dist/core/mcp-servers.js`
and `dist/extensions/mcp/config.js` (MIT) around pi-mcp's exported validator of the shared fields. The rules that matter for safety are the same by
construction and pinned by `config.test.ts`, which runs the same fixtures through pi's installed loader
(reached by its dist path, since the package `exports` map hides it) and ours: server-name charset,
the shared `enabled` / `protocol` / `description` / `timeout` fields,
exposure values and the `codemode-deferred` alias, `toolExposure` shape, `type: "sse"` rejection,
URL/`headers`/`args`/`env`/`cwd` typing, OAuth (`callbackUrl` loopback-only, `callbackPort`
consistency, CIMD constraints, `authServerMetadataUrl`), `auth.provider` only with https or loopback and
**never in the project file**, project override entries (`enabled` / `exposure` / `toolExposure` only, on
an existing global server, reported merged with `scope: "global"` and an `override` path), and the
`-`/`_` namespace clash. The port checks in pi's order (shared fields, transport fields, exposures,
`auth`), so an entry with several mistakes reports pi's first error. Re-verify on every pi bump; a
parity failure is a port bug, never a reason to relax a rule. One leading UTF-8 BOM is ignored consistently by the loader, writers, and raw-entry
occupancy/fingerprint reads. A successful edit writes ordinary JSON without the BOM; a refused edit or
removal of an absent name preserves the original bytes. This keeps Windows-authored files editable
without bypassing approvals or treating an occupied name as absent.

## What's here

- `summaries.ts` — `summarizeMcpServers()`: one `McpServerSummary` per entry as written (an override-only
  project entry folds into its user-level server with both its `approval` and its validation error;
  an entry that is not an object
  keeps its row with pi's `must be an object` error), with scope, defining file, the `fingerprint` of
  the row's own raw entry (`fingerprintMcpEntry` over the entry as written in the defining file, at both
  scopes — the identity a rewrite or removal must present), transport, masked endpoint (`maskMcpEndpoint`), whether this row is the admitted effective definition,
  configured vs effective exposure and enablement (record
  overrides and admitted repo overrides applied), OAuth applicability, replacement of a user-level server,
  approval state (`approved` / `pending` / `changed` against the current fingerprint), the configured
  description and pi-equivalent config errors (both through `redactMcpText`), and on the effective row the
  `alwaysAllowed` tools whose grant still matches its target. `summarizeMcpConfigErrors()` is the file-level rest (unparsable
  JSON, `mcpServers` not an object, a mistyped `autoEnableCodemode`) as `{ source, message }`, masked, for
  `McpListResult.configErrors`: for the first two pi's loader lists none of that file's servers, so without
  it Settings would read "no servers".
- `redact.ts` — the host's one credential mask for text that leaves it. pi redacts nothing in its status
  texts: a connection error, an HTTP error-body snippet and a stdio server's stderr tail (up to 2 000
  chars) arrive verbatim. `redactMcpText` masks, deterministically and idempotently, URL user info and
  credential-named query values (`maskUrl`; any other URL is returned exactly as written), `Bearer` /
  `Basic` credentials (any case), credential-named `key=value` and unquoted `key: value` pairs (as a
  server's stderr prints them; a `Bearer`/`Basic` value keeps its scheme) and quoted `"key": value` pairs, the
  known token prefixes (`gh[pousr]_`, `github_pat_`, `sk-`, `xox[abprs]-`, `glpat-`, `AKIA`), and runs of
  32+ characters that are hex, or mixed-case with digits in the base64url alphabet — `/` and `.` end a
  run, so paths, URLs and package names survive (a standard-base64 secret split by `/` into short parts is
  the accepted miss). It is applied where pi's text becomes a host DTO: both status parsers (every
  `detail` and parsed config error), `summarizeMcpServers` (`configError`), `summarizeMcpConfigErrors`,
  `readMcpServerLog`, legacy-client startup notifications and the sign-in probe's error frames. `maskMcpEndpoint` is the command-line form: the URL, or the command
  with the value after a credential-named flag or assignment, URL-shaped arguments (user info, credential-named query values),
  header arguments (any value after `-H` / `--header`, a credential-named `Name: value` anywhere) and
  token-prefixed arguments masked; `${VAR}` references stay, and arguments with spaces, quotes or nothing in
  them are JSON-quoted so the line is unambiguous (the approve dialog shows it as what runs).
- `status.ts` — parsers for pi's two status texts (`formatStatus` lines `name: state[, N tools] (exposure)`
  with indented errors, and the startup attention notice, whose stateless demoted-tools lines are
  collected redacted into `warnings` without altering server states) and `deriveMcpServerStatuses()`; the formats are
  pinned by fixtures and re-checked on every pi bump; multiline configuration diagnostics do not discard
  valid server rows, and parsed details are redacted before anything else sees them.
- `log.ts` — `readMcpServerLog(name)` → `McpServerLog`: pi appends every `notifications/message` a
  server sends to one `mcp.log` in the agent dir (rotated to `mcp.log.1` past 5 MiB), one entry per
  message as `<ISO time> [<server>] <level>[ <logger>:] <text>` with continuation lines indented four
  spaces (`formatMcpLogMessage`, so a server cannot forge another's head). `mcpServerLogLines` keeps the
  entries whose head names the server plus their continuations — never a substring match — and the
  latest 200 lines; both files are read (the last 8 MiB each, a missing one is empty) and the result goes
  through `redactMcpText`. The format is pinned by a test against pi's own formatter; re-check it on every
  pi bump.
- `results.ts` — `summarizeMcpResult()`: the `McpResultSummary` the session host's `tool_result` handler
  writes into `details.thinkrail` for `mcp__*` and the three resource tools, built from pi's
  machine-readable result (`structuredContent` = the server's raw `CallToolResult`, or the resource
  payload): block kinds, URIs, MIME types and sizes — never image/audio/blob data — plus the server's own
  `structuredContent`. One byte budget (`MCP_SUMMARY_BYTES`, 64 KiB) bounds the whole summary: blocks are
  kept in order until it is spent (`omittedBlocks` counts the rest, since a server may return thousands of
  resource links with long URIs), and `structuredContent` is kept only if it fits what remains (else
  `structuredContentTruncated`); a resource read keeps only its contents' URIs and types. pi drops
  `structuredContent` from finalized messages, so this is what lets a card render the same live, after
  reload and on another client.
- `management.ts` — `effectiveMcpServerConfig` reads the admitted definition through the same loader
  used by sessions, so probes never infer it from a presentation row. Every writer names its file as an
  `McpConfigFile` — `{ scope: "user" }` (the global `mcp.json`, no worktree needed, so the host can manage
  it with no workspace) or `{ scope: "project", worktree }`. The host composes
  `writeMcpServerEntry` (pi validation plus the project `auth` ban, add vs update, project containment;
  returns a project entry's fingerprint).
  Add requires the name to be absent as an own property in the defining file's `mcpServers`, regardless
  of entry validity: scalar, null and array values occupy the name at both user and project scope, even
  if they appeared after the client's list read. Refusal changes neither file bytes nor approvals.
  Update intentionally still requires an existing object entry; it does not replace malformed
  non-object values. The other helpers are `removeMcpServerEntry`, `mcpEntryFingerprint(file, name)` (the
  fingerprint of the raw entry currently in that file, `undefined` when absent; what the host compares a
  rendered `expectedFingerprint` against before any rewrite or removal), `setUserMcpEntryFields(name, {
  enabled?, exposure? })` (merges only those keys into the user entry through `updateMcpServerConfig`, so
  pi's writer semantics hold and every other key stays; a non-object entry is refused, an empty patch
  writes nothing), and
  `shareMcpOverrideWithRepo` (writes pi's override entry from the record; refuses when the user-level
  server it overrides no longer exists — an override without a definition would be an invalid entry —
  when the project file has any own value that is not an override object, or when it holds an override
  not approved at its current fingerprint, so a share never merges into unreviewed repository content).
  Sharing checks raw repository occupancy independently of validity; rejecting a malformed occupied
  entry preserves the file, approvals and record override. Its user-level definition read and
  written-override verification intentionally remain object-only checks, not absence checks.
- `config.ts` — the port plus the host additions: `loadHostMcpConfig()` is what a session hands pi —
  project-file entries (servers and override-only entries alike) are admitted only when the project
  record's `mcpApprovals[name]` equals their current fingerprint (an unapproved override leaves the global
  server as configured), the record's `mcpOverrides` set `enabled` / `exposure` of user-level servers, an
  optional chat-local disabled set wins over both, and exposure is normalized; `loadMcpConfigFiles()`
  (with the optional `admitProjectEntry` predicate it is built on) returns pi's `LoadedMcpConfig`
  **and** `entries` (every named `mcpServers` value as written — objects and invalid values alike — with
  file, scope and whether it is an override) because pi's merged result loses project provenance, **and**
  `fileErrors` (the file-level subset of `errors`, split into path and message);
  `fingerprintMcpEntry(name, raw)` = SHA-256 over the name and the canonical JSON of the whole raw entry (keys sorted recursively except
  `toolExposure`, whose order is semantic) — never over resolved values; `normalizeExposureForHost()` maps
  unset and `codemode` exposures (server and per-tool) to `deferred` in memory while codemode is not
  shipped. `mcpPolicyOf(project)` reads that policy (approvals, overrides, tool grants) off a project
  record (absent fields read as empty); `mcpTargetOf` / `grantedMcpTools` / `mcpToolLabel` (the tool name
  without `mcp__<server>__`) back the tool grants.
- `sessionHost.ts` — `createMcpSessionHost({ policy, onCommandSettled?, askForToolCall, grantTool })`,
  one per parent session (the manager keeps it on its entry; child sessions get none): a `tool_call`
  handler for every `mcp__*` call whose tool does not declare `readOnlyHint: true`. It skips the question
  for a tool allowed in this chat or holding a valid project grant; otherwise it asks through the injected
  `askForToolCall` (the manager's `selectForToolCall`, so the dialog names `event.toolCallId`, renders
  on that call's card, and carries `event.input` as `toolInput` — the input as it reaches the guard, which
  the prompt lists in full; the title never embeds a preview) with **Deny · Allow once · Allow in this chat · Always allow**, in that order so a
  lasting grant never sits next to Deny on a stacked mobile layout. When Always allow is offered, the
  title's second line states its scope ("Always allow trusts this tool in every chat of this project.
  Manage it in Settings › MCP servers."); the web renders later title lines as supporting text, so the
  copy needs no contract field. Anything but an affirmative answer
  (Deny, dismissal, a user message that answered instead, abort, no UI) blocks with a reason. The only
  abort it wires is the run's `ctx.signal`, passed to the port; a user message pi accepts cancels the
  dialog through the bridge's generic `cancelExtUiForSession` ([[submodule-server-agent]] ›
  `webUiContext`), so the host owns no cancel set or `AbortController` of its own and exposes no cancel
  method. "Allow in this chat" lives in the host object, so it survives resource reloads and dies
  with the session. **Always allow** is offered only when `loaded()` knows the tool's server (pi's
  `ToolInfo.namespace.aliases[0]`); it calls `grantTool(server, mcpTargetOf(config), toolName)` and never
  touches the in-chat set, so a revoke in Settings reaches open chats at their next call. Grants are read
  through `policy().toolGrants` on every call (`grantedMcpTools`): a grant counts only while its `target`
  — SHA-256 of the effective entry's `command` + `args`, or `url`, as written — still matches, so env,
  header or exposure edits keep it and a new command or URL asks again. Tools are keyed by pi's tool name,
  the only name the guard sees (pi's `ToolInfo` carries no raw MCP tool name).
  - **Namespace proxies.** An adapter such as pi-mcp-adapter may register a single `mcp__<server>` tool
    with no tool part and no `namespace`, taking `{ tool, args }` as input. pi's own MCP tools always carry
    a namespace. For such a proxy call, the title names the target from `input.tool`, but only when that
    value is a tool-shaped name (letters, digits, `_`, `.`, `-`, at most 128). Any other value shows an empty
    target, so model-written text never reaches the heading.
  - **What "Allow in this chat" covers.** For a proxy it covers that proxy and target pair, never the whole
    server, matching what the dialog named. A proxy carries no `readOnlyHint` and no namespace, so it is
    always asked and never offered Always allow. Grants live in the project
  record, never in `.pi/mcp.json`, which a repository could ship pre-granted. Its `extensions` also carry the engine (`engine.ts`) with the session's `loadConfig`
  (`loadHostMcpConfig` over `getAgentDir()`, the session `cwd`, `ctx.isProjectTrusted()` and the injected
  project policy). The host extension is an always-loaded inline factory, so its factory starts every load:
  it clears `loaded()` (each server's effective config as pi received it, set again only when the built-in
  starts — a load where another extension owns `/mcp`, or `-builtin:mcp`, leaves it `null`) and keeps that load's `ExtensionAPI` for `registered()` (pi's
  `getMcpServers()`: the servers extensions registered, `[]` once the load is stale). `shutdownEngine(event,
  ctx)` runs the engine's captured shutdown. The manager captures whether `loaded()` was non-null
  before a gated reload: a failed replacement can clear or update that snapshot without successfully
  applying the runtime. Together with any newly loaded engine, that provenance allows the parent
  `mcpSessions` tracked object to retain one retryable failure for immediate, deferred, manual and
  chat-local override reloads, even with no remaining config delta. Only successful reloads clear it;
  this host owns no second failure marker. The optional command-completion callback is supplied by the
  session manager; this child module never imports the status coordinator.
- `engine.ts` — `createMcpEngine({ loadConfig, lockSignIns?, openUrl?, onCommandSettled? })` →
  `{ extensions, shutdown }`: pi's two built-in descriptors (`mcp` = `createMcpExtension`, `tool-search`),
  `replaceable: true, builtin: true` exactly like pi's CLI; their names are `HOST_BUILTIN_EXTENSION_NAMES`,
  which the pi packages catalog lists as the host's built-ins (the MCP servers page's "Engine features" rows) (pi's `codemode` and `llama.cpp`
  are not loaded by ThinkRail and never appear). Optional host callbacks deliver Settings
  authorization URLs through `openUrl` and invalidate status after mutating commands. Ordinary chats
  never open a browser on the host. The `mcp` factory first registers its own
  `session_start` / `mcp_servers_change` handlers that activate `tool_search` whenever
  `pi.getMcpServers()` is non-empty, so they run before pi's reachability check: extension-registered
  servers bypass the loader's normalization (pi defaults them to codemode, which is not shipped) and
  `tool_search` reaches them. Living inside the replaceable built-in, the activation disappears with it when
  another extension owns MCP, and handling `mcp_servers_change` there does not distort pi's "nobody
  connects registered servers" report. The `mcp` factory hands pi a `Proxy` of the `ExtensionAPI`; every
  member but two is forwarded with `Reflect.get` (pi's API object is never spread, so nothing is read
  eagerly). Each factory load owns a closed flag and one cleanup promise. `on` captures pi's
  `session_shutdown` handlers; both `shutdown(event, ctx)` and the runner's shutdown dispatch close that
  load synchronously and join the same cleanup promise. Pi clears its server list before awaiting
  transport closure (re-verified on every upgrade), so a second raw dispatch would return early: idempotence alone does not preserve
  completion ordering. Reload must await actual cleanup before admitting a replacement, not the bounded
  quit wait. The proxy guards the actual `session_start` and `mcp_servers_change` callbacks, including
  tool-search activation, against a closed load: an earlier async handler can resume the dispatch after
  shutdown has already finished. These guards own only that load's engine resources, not persistent
  session lifecycle state. Re-check these ordering guarantees on every pi bump. Unless the caller passes
  `lockSignIns: false` (only the Settings probe, which holds the lock itself), `registerCommand` wraps
  `/mcp`'s handler: `login <name>` /
  `logout <name>`, parsed the way pi parses them, take `acquireMcpSignInLock(name, "chat")` for the
  command's duration and release it in `finally`; while another holder has it the command posts "A sign-in
  for "<name>" is already running in Settings." (or "in a chat") as a warning and never reaches pi. Status,
  `reconnect`, a bare `login` / `logout` and malformed arguments retain pi's dispatch behavior.
  A mutating command's completion triggers the supplied status invalidation, including failure; status
  reads do not, preventing capture recursion.
- `signInLock.ts` — `acquireMcpSignInLock(serverName, holder)`: the process-wide lock, keyed by pi's
  normalized server namespace (`-` and `_` aliases share it, matching pi credential identity), that Settings probes (`"settings"`) and chats (`"chat"`) share (why and who holds it:
  [[submodule-server-agent]] › MCP servers). It returns `{ release }` (frees only its own hold, so a late
  or repeated call is harmless) or `{ heldBy }`, which callers turn into their refusal.
- `writers.ts` — `add` / `update` / `remove` with pi's editing semantics (unknown keys and indentation
  kept; a global server's `enabled: true` / `exposure: "codemode"` defaults are removed rather than
  written; an override entry keeps explicit values), replacing the file atomically (temp file + rename)
  with its mode preserved. A user-file symlink stays a symlink: the writer resolves and atomically
  replaces its real target with that target's permissions, never the link's permissive mode.
  `assertProjectMcpConfigWritable(worktree, path)` is the containment rule for
  project files: the target stays inside the worktree, an existing `.pi/` is a real directory and an
  existing `mcp.json` a regular file — never a symlink, because pi's reader follows links and a
  read-modify-write would copy a foreign file into the repository (`McpConfigPathUnsafeError`,
  wire code `MCP_PATH_UNSAFE`). Writes are synchronous, so one process never interleaves two edits; the
  atomic rename keeps a concurrent `pi mcp add` from ever reading a torn file (a lost update between two
  processes is accepted). `add` creates a missing file and reports whether it replaced a same-name entry,
  `remove` whether the file defined the server, and `update` with `override` adds a missing override entry.

## Boundary

- **Public surface (barrel):** `loadMcpConfigFiles`, `validateMcpServerConfig`,
  `fingerprintMcpEntry`, `normalizeExposureForHost`,
  `globalMcpConfigPath`, `projectMcpConfigPath`, `addMcpServerConfig`, `updateMcpServerConfig`,
  `removeMcpServerConfig`, `assertProjectMcpConfigWritable`, `McpConfigPathUnsafeError`,
  `createMcpSessionHost` + `McpSessionHost` and the option labels `MCP_CONFIRM_DENY` / `MCP_CONFIRM_ONCE` /
  `MCP_CONFIRM_CHAT` / `MCP_CONFIRM_ALWAYS`, `createMcpEngine` (`{ loadConfig, lockSignIns?, openUrl?, onCommandSettled? }`), `HOST_BUILTIN_EXTENSION_NAMES`, `acquireMcpSignInLock`,
  `loadHostMcpConfig` + `McpProjectPolicy` + `mcpPolicyOf`, `summarizeMcpServers`, `maskMcpEndpoint` /
  `redactMcpText`, `readMcpServerLog`, `effectiveMcpServerConfig`, the `management.ts` mutations (`writeMcpServerEntry`,
  `removeMcpServerEntry`, `mcpEntryFingerprint`, `setUserMcpEntryFields`, `shareMcpOverrideWithRepo`) over
  `McpConfigFile`,
  `summarizeMcpConfigErrors`, the status parsers (`parseMcpStatusText`, `parseMcpAttentionNotice`,
  `MCP_ATTENTION_PREFIX`, `deriveMcpServerStatuses`, `ParsedMcpStatus`), `summarizeMcpResult` /
  `isMcpResultTool` / `MCP_SUMMARY_BYTES`, and the types `LoadedMcpFiles`,
  `McpConfigFileEntry`, `McpConfigScope`, `McpServerConfigPatch`.
- **Allowed deps:** `@earendil-works/pi-coding-agent` (types, `CONFIG_DIR_NAME`, `getAgentDir`, and the
  engine factories `createMcpExtension` / `createToolSearchExtension`); `@thinkrail/contracts` (types);
  `@earendil-works/pi-mcp` (the shared entry validator, `isMcpServerOverride`, `mcpNamespace`, and the result types);
  `@earendil-works/pi-schema` (private `schemas.ts` and `results.ts`); `@thinkrail/shared/codedError`, `@thinkrail/shared/checkedJson`; Node `fs`/`path`/`crypto`.
- **Outside data:** `schemas.ts` checks the shape of `mcp.json` once (object root, `mcpServers` an object). An entry's
  shared fields are checked by pi-mcp's own `validateMcpServerConfig`, the function pi calls; `config.ts` adds only what
  pi adds and does not export: exposure aliases, `exposure` / `toolExposure`, `auth`, and the `cimd` callback rule. The
  result is pi's `McpServerConfig` by inference, without a cast, and the error order stays pi's. Raw entries are never
  rewritten, so fingerprints and unknown fields are unchanged. `results.ts` reads a server's result with
  `keepValidFields`: a field of the wrong type counts as absent; its fields are held to pi-mcp's result types.
- **Forbidden:** `host`, `projects`, the web; no connection, OAuth or transport code — those stay in pi.
