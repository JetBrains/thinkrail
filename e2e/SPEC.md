---
id: module-browser-e2e
type: module-design
status: active
title: Browser E2E harness
parent: architecture
depends-on: [module-server, module-web, module-cli, module-desktop, module-shared, module-artifact-tests]
references: [module-ci-release]
tags: [testing, playwright, e2e]
---

## Responsibility

The real-browser system gate for ThinkRail's host/UI integration: build the shipped web client, boot an
isolated host, seed real git and persistence fixtures, drive Chromium (and WebKit for the questionnaire
specs) through the wire, and clean up every machine-global resource it used. The default suite excludes provider-backed `@agent` tests; those remain
explicit, authenticated, on-demand runs.

## Execution model

The session-state mark-read/unread case also checks the corresponding chat tab's live attention marker
alongside the workspace indicator, without changing tab selection.

Per-test isolation is `resetState()` in `fixtures/app.ts`: it clears the host's `projects.json`,
`workspaces.json`, every chat in `chats.json` and the `chats/` folders, turns, reviews, artifact indexes and
kept copies, worktrees and pi
sessions, and resets the fixture repository, so a chat without a project created by one test never
reaches the next. The Chats container the host ensured at boot is kept (an empty `chats/` root and the
record), because a fresh install always has it: a cold start in a test is the cold start a user gets.
Before the files go, the reset tells the lane's host to dispose of what it still runs for each persisted
workspace, over the wire: live agent sessions and every terminal (forced `terminal.close`).
Deleting `workspaces.json` alone left each test's shell PTYs alive in a host that serves a whole lane.
On macOS, which allows 511 PTYs by default, eight lanes exhausted them halfway through the suite, and
every later terminal failed to start. A full run now peaks at about 37.

The Chromium project emulates the Desktop Chrome device, whose user agent is Windows, but
`navigator.platform` still reports the host. On a macOS host the app therefore picks ⌘ chords and labels
while Monaco, reading the user agent, picks Ctrl. A test written against Ctrl/Alt chords or their
labels calls `useLinuxKeyboard(page)` (`fixtures/app.ts`), which gives its pages the Linux platform CI
reports. A test that presses Playwright's host-based `ControlOrMeta` instead asserts its labels with
`keysPattern`, and native text editing uses the host's gesture (`Meta+ArrowDown` on macOS,
`Control+End` elsewhere). Apple chords and labels are covered by the unit tests, which pass a platform
explicitly.

`bun run e2e` is the complete no-agent gate. It builds the web bundle once and runs machine-adaptive,
process-level Playwright shards. A shard owns one host and one Playwright worker; serial execution inside
that lane preserves the suite's destructive reset semantics, while lane-qualified state and ports make
lanes independent. The runner lists the selection once, in parallel with the web build, and deals the listed
tests round-robin to the lanes through Playwright's `--test-list`; the parent runner merges their blob
reports into one normal result. It also merges shard failure ids into Playwright's root last-run file,
so `--last-failed` remains a valid serial repair loop. No-agent coverage is identical whether the count
is one or many.

On CI, Playwright retries a failed test once, and a test that passes on that retry counts as flaky. The
HTML report is uploaded when a job fails and also when any test was flaky. `flakyReporter.ts` runs after
the HTML reporter, from the merged lane report and from the source, binary and desktop configs, and writes
`FLAKY.txt` (the flaky tests' titles) into the report folder. The upload step keys on that file. So a flake
that the retry hid still leaves its failed attempt's error context and the retry's trace, instead of
nothing.

The automatic count is half the available CPU parallelism, clamped to 1–8. Developers may explicitly
select 1–16 lanes; `e2e:serial` is the stable debugging fallback. A focused invocation carrying Playwright
arguments defaults to one lane unless its shard count is explicit, so an iteration on one spec stays cheap.
CI splits the suite across machines with `THINKRAIL_E2E_JOB_SHARD=k/N`: the invocation runs slice `k` of
`N`, and its local lanes subdivide that slice, so the union of all jobs is exactly the suite whatever
lane count each job picks. Shards are dealt, not cut: a job takes every `N`th listed test from
position `k`, and each of its `L` lanes takes every `L`th test of that slice. Playwright's own `--shard` splits the
alphabetical list into contiguous equal-count blocks, which put the heaviest specs together in the first
block and left that shard minutes behind the rest. Dealing spreads every spec across all shards, so lanes
balance without recorded timings that would drift. A test list selects by file and title path, so listing
rejects a title it could not select exactly once (a duplicate or prefix title path, a title with `›`, a line
break or surrounding spaces) instead of risking a skipped or doubled test. Listing also forbids `test.only`:
a dealt list would otherwise run every test a lane was given. A spec in serial mode (`describe.serial` or
`mode: "serial"`, found in its source) is one unit: all its tests go to the same lane in file order, since
its steps share state (`voice-input.spec.ts` installs voice once for the tests after it). The runner owns shard selection; an explicit
`--shard` argument is rejected whenever a job slice or more than one lane is in play.
Every public browser E2E runner owns one process-lifetime idle-sleep assertion on macOS before setup or
build work begins; source, agent, full, binary, and desktop modes all receive it. The assertion uses the
system `caffeinate` executable with idle-system-sleep scope and the owning runner pid, so display sleep stays
available and abrupt owner exit releases it. A private inherited owner marker makes composed full-run phases
reuse the parent's assertion rather than multiplying helper processes. Other operating systems are a no-op,
and a macOS host that cannot establish the assertion fails before spending test time.
Direct no-agent use of the Playwright config remains self-contained and builds the web app when the shard
runner has not already done so. Real-Central execution enters through the public `e2e:agent` or `e2e:full`
runner; direct Central-mode test execution is rejected (while `--list` remains available), because the public
runner must own the build before giving Playwright its credential-stripped environment. Standalone agent
runs always build outside `--list`; ambient skip-build cannot suppress that phase. Only the full runner's
post-build internal readiness marker may select the already-built agent plan. The plan then adds both
skip-build and a dedicated Central-runner authorization marker to the Playwright environment; Central
execution requires both, so skip-build alone cannot bypass the public runner. A focused `e2e:full` invocation
lists the selection independently in no-agent and agent mode, runs only phases with selected tests, and fails
when neither mode selected anything; the argument-free full gate and its two-phase `--list` behavior stay
unchanged. The no-agent, agent, and full runners own the trees they launch. When full composes a phase runner,
an internal parent-owner marker leaves full as the only signal manager; standalone no-agent and agent runners
retain ownership. On POSIX, the owner snapshots every descendant PID with its safe non-runner process group,
forwards SIGINT/SIGTERM to each tracked group exactly once and individually only to PIDs without such a group,
then force-kills those same non-overlapping targets after a bounded grace even if the root exited. Windows
first snapshots and retains
descendant PIDs through PowerShell's `Get-CimInstance Win32_Process`, gracefully falls back when unavailable,
and uses `taskkill /T` before a root fallback; force targets every retained PID with `taskkill /T /F`. Managed
roots are process-group leaders only on POSIX. On Windows they remain non-detached with `windowsHide: true`,
so their ordinary Playwright, host, and build descendants inherit a nonvisual console instead of allocating
visible console windows; Windows tree termination does not depend on detachment. Unit coverage pins only
this platform-to-detachment selection; native window visibility is verified with a manual Windows console
probe. This guarantee does not extend to the separate binary or desktop artifact runners. Tests for primary-modifier
chords read the page's browser-reported platform through one fixture helper and inject Meta on Apple or
Control elsewhere; hard-coding the runner host's modifier would exercise the wrong product branch under
browser/platform emulation.

Provider-backed browser tests (`e2e:agent`) use a dedicated serial real-Central mode; the separate
headless workflow suite keeps its local PI-auth mode. Concurrent provider turns would alter rate limits,
cost, and determinism, so neither is sharded. The agent runner builds the web artifact under the caller's
normal environment, then removes PI's complete ambient provider/cloud credential environment surface before
starting Playwright or any host. The hosts also receive the same complete hermetic `PATH` as the default
suite: the fake bin plus `/usr/bin`, `/bin`, `/usr/sbin`, `/sbin` on POSIX; on Windows, where none of those
exist, the fake bin plus the directory of the runner's `git.exe`, `%SystemRoot%\System32` and `%SystemRoot%`.
Those ambient Windows directories are not lane-owned, so setup fails closed if any holds a `pi`, `air` or
`code` under any `PATHEXT` suffix (a `.cmd` forwarder to git cannot replace them: Bun rejects cmd.exe
metacharacters in `.cmd` arguments, which the host's `git --format=%(…)` calls carry), and every host-PATH
`pi` guard resolves names with those suffixes. This split is load-bearing: build
tooling may need developer-installed executables and caller environment, while exact-model preflight must
prove Central without an API key, token, Google ADC/project/location, or AWS profile/key/token/container/
web-identity/config source making another provider available. A drift canary derives every uppercase
environment literal from pi-ai's pinned credential-discovery distribution and requires it in the denylist;
defensive cloud-source extras remain even when that distribution does not currently name them. No host may
discover a real `air`, `pi`, or editor executable. The compiled-binary and
packaged-desktop suites remain distinct artifact gates. Each has one lane-free, non-overlapping namespace
per machine; any artifact run and `e2e:serial` still run sequentially in the same worktree. Artifact
runners take the same `THINKRAIL_E2E_JOB_SHARD=k/N` and deal their slice the same way across CI machines,
each booting its own artifact host; the desktop runner lists while its host starts. A passed-through
Playwright `--shard` still works for local use. A future launcher or
deployment adds another host adapter for this same suite, never copied feature specs; shared behavior is
therefore proven through every composition root.

The focused `compaction.live` probe exercises manual compaction, continuation and restored context
through a real provider. It lowers only the disposable lane's `keepRecentTokens` and disables automatic
compaction to keep the request small and deterministic, restoring the settings bytes in `finally`.
It neither changes the provider/effort selection nor proves removal of a fixed output cap; the focused
SDK reserve-independence canary owns that assertion.

The focused `outputs.live` probe also requests a report in an explicit project directory outside
`.thinkrail/context/`, checking the actual file, its final handoff, and the absence of an artifact copy
or publication attempt. This complements the default Outputs case and `artifacts.live`'s temporary-file
protection; only the tagged live probes spend provider tokens.

`reveal-file-actions.spec.ts` exercises OS reveal from Files rows, file/diff tab menus and the Active
tab palette through the existing `fs.reveal` contract. Its socket observer acknowledges the request
without launching a file manager. It checks clicked versus active paths, compact folders, keyboard
menus, preview retention, host-platform labels, old hosts, reconnect gating and error feedback.

## People and devices

`access.spec.ts` drives the whole people flow through the real host and two browsers: the owner invites
"Olya" as a Prompter from Settings → People & devices and copies the link (its token only in the fragment;
a QR code beside it); a second context with `ANONYMOUS_STORAGE_STATE` opens it, sees the Join page with the
name prefilled and the fragment gone from the address, and gets a six-digit code that the owner's pending
row shows too; after Approve it loads the app as Olya, where `access.state` over its own socket answers
`ACCESS_DENIED`, Settings has no People & devices, and it can start a chat without a project. Revoking her
device from the owner's list closes her socket, her page locks itself, and a reload stays Locked. Another test has an owner's desktop and phone
learn of a waiting request from its one toast and the Settings badge, open People & devices from it, and lose
both once it is approved. A third,
anonymous context sees only the Locked page, with the fingerprint and no wire socket. Tailscale mode runs
behind `fakeTailscaleServe` (`fixtures/tailscaleServe.ts`), a loopback proxy standing in for `tailscale
serve` that sets the identity headers on every request and WebSocket upgrade, as serve does: the owner
turns on *Use Tailscale identity* and *Behind tailscale serve* with *Ask me*; an anonymous context opening
the proxy's origin waits on "Waiting for approval" with its login while the owner's list shows the login
with a Tailscale tag and no code; Approve opens the app as that person (no `access.state`), and turning the
mode off locks the page again. `afterEach` turns the mode off and removes every person but the owner and
every open invite and waiting join over the wire, since `access/` survives the per-test reset. Its shots under `e2e/screenshots/access/` are review evidence only. The proofs, rate
limits, claim, CSRF header, redirect and admin-only push are unit-covered in `packages/server`.

`gateway.spec.ts` (Chromium) covers the team gateway's admin page ([[submodule-web-gateway]]) against a
real gateway that `fixtures/gatewayServer.ts` runs in its own Bun process on a temp directory, serving the
built `dist/gateway/`. Its spawner is the one stand-in: each person's "host" is a tiny page on a unix socket
of its own that names its person and whether the gateway's signed principal is that person (the signature
itself is unit-covered). The claim link makes the first browser the admin; it creates an invite, a second
anonymous context joins and shows a code, the admin approves the same code, and the joiner lands on their
own host's page — on its own origin, a port other than the gateway's, with an `HttpOnly`, `Strict`
cookie named by that port, from where the admin API's state cannot be read; opening `/gateway/` again
hands them back there — while the admin's list shows that host running. The admin's "Open my workspace"
lands on a third origin, their own host's. A shared provider saved with a key shows
"Key saved" and never the key, whose field is empty again on Edit; switching the Spawner setting to containers
(a second stand-in of that kind) first asks in a dialog (Cancel changes nothing), then says so and marks the joiner's running host "Restart to use the new
spawner" until Restart starts it under the new one; removing the person locks their page.
A second test runs its gateway with real person hosts (`gatewayServer.ts … hosts`: each a
`fixtures/gatewayHost.ts` process, `bootHost` on a socket with `--gateway-secret-file`'s link, a data and
agent dir of its own under the temp directory, onboarding dismissed over the wire): Ada shares one of two
seeded chats on her host, Dana — another gateway person, signed in only on the gateway — opens the link,
is carried through the gateway page to Ada's port, joins with no device key by the code Ada approves, sees
only that chat as herself, and Ada's revocation sends her to "not shared" with the way back to her own
host. Both tests stop their gateway by waiting for it and its hosts to exit before the temp directory goes (`stopGateway`), and the chat is seeded under the people folder found by its path, not by searching for `/data/`. Its shots under `e2e/screenshots/gateway/` are review evidence only. Routing, the handoff, port-bound
sessions, the guest check, the admin API's origin check, signatures, the model proxy and usage are
unit-covered in `packages/server`.
Another has the admin Stop a member's host while two of their pages are open: it stays stopped, a reloaded page
says so with a Try again, and after Start the open page connects by itself.
A third stops such a gateway with its hosts and starts it on the same data and ports: a member's open page
stays as it is while nothing answers, then signs in again without a click, on the same chat with its unsent text.

## Phone: Web Push and Remote control

`remote-control.spec.ts` drives [[remote-access]] Decision 10 through the real host. Headless Chromium
denies notifications and reaches no real push service, so the spec stands in for both ends:

- **The browser's push service** is CDP's `ServiceWorker.deliverPushMessage`, which hands the registered
  `/sw.js` a real push event; the worker's `showNotification` is replaced (through Playwright's service
  worker handle) by a recorder, since a denied permission would refuse it. The test pins the shown title,
  body, tag and route, beside the manifest and worker being served, and Settings → Notifications saying the
  owner-token page is no device that can get push.
- **The host's push service** is the fake behind **`THINKRAIL_E2E_PUSH_OUTBOX`** (the `webServer` sets it
  to `<data dir>/push-outbox`): `packages/server/src/dev.ts` hands `bootHost({ push: { fetch } })` a fetch
  that writes each push (endpoint, headers, base64 body) as one JSON file there and answers 201. It is a
  `dev.ts` seam, so the test is tagged `@dev-seam` and the artifact runners skip it.
  `fixtures/webPush.ts` makes a device's receiver (a P-256 key and `auth` secret, an
  `fcm.googleapis.com` endpoint so it passes the allow-list), reads the outbox and decrypts a push
  (RFC 8291) to assert what the device would show.

The Remote control test opens a seeded chat as the owner, opens Remote control and checks the invite link
(`/join`, no query, `fp`, `device=1`, `to` = the chat's route) and its QR; a 393×852 touch context opens the
link anonymously, joins as "Test phone" without a name field, and the owner approves it by its code in the
dialog; the phone lands on that chat in the mobile shell and the dialog lists it. The phone then subscribes
over its own socket (an unknown push service is refused with `WEB_PUSH_ENDPOINT_REFUSED`), *Open on my
devices* reports one device, and the one recorded push decrypts to `{ title: the chat, body, route: the
chat route }`. `afterEach` revokes the owner person's devices and removes every other person, invite and
join over the wire, and empties the outbox. The session-state triggers (needs input, completion, delay,
throttling, recipients) are unit-covered in `packages/server` (`push/triggers.test.ts`,
`host/push.test.ts`): the no-agent suite has no run that reaches needs-input or a completion live. Its shots
under `e2e/screenshots/remote-control/` are review evidence only.

## Share

`share.spec.ts` drives a shared chat ([[remote-access]] Decision 2, [[submodule-server-host]] § Share)
through the real host and two browsers, tagged `@dev-seam`. The owner opens the fixture project and two
projectless chats seeded on the `e2e-apikey` login fixture's model, and signs that provider in through
Settings, so a guest's message is accepted by pi: its user message (and its `thinkrail-author` entry) is
persisted, and the turn then fails, since the fixture never streams. The owner shares one chat as
Prompter from its header (named, 1 day, approval on) and checks the link's `to` is the chat's route; an
anonymous context joins through it, the owner approves its code in the Share dialog, and the guest lands on
that chat. The guest's tree holds that one chat and no project, its own sockets list only that chat
(`session.list`, `session.stateList`), and the owner's header shows her initial. While she types, the owner
reads "Misha is typing…" until she sends; her message reaches the owner with "Misha · Misha's laptop", and
her own view names no author.

Another test shares one chat of a project's Default workspace and joins it on a desktop and on a phone. It
opens each panel and chip the guest is offered, finds none for Specs, Files, Review and Artifacts, and
records every WebSocket reply: none may be `ACCESS_DENIED`.

`viewer.spec.ts` joins a host-wide Viewer and opens three seeded chats: a question answered after a restart
shows its receipt, and there are no suggestion chips, no Try again and no plan composer or Add task.

**No real tool call.** The no-agent suite runs no model, so nothing reaches the guest tool policy here.
Its gating, owner-only routing (`pi.extensionUi`, `session.state`'s `awaitingOther`, the `extUiReply`
refusal), steer and follow-up attribution and the command proceeding once allowed are pinned with a faux
model in `packages/server/src/host/share.test.ts` and `agent/guestPolicy.test.ts`. The e2e hands the
approval to the owner's page through the extension-UI test seam (as `extension-dialogs.spec`: the request
on `pi.extensionUi`, `session.state` kept waiting on it), checks the card's words, the call's input and the
three choices, that the guest's page shows none, and that *Allow once* replies `once`. Revoking the share in
the dialog then locks the guest's page. `afterEach` removes every other person, invite and join and signs
the provider out. Shots under `e2e/screenshots/share/` are review evidence only.

## Desktop host shell

`host-shell.spec.ts` covers [[module-desktop]] § Hosts and surfaces without Electrobun, because Playwright
cannot drive nested native webviews. `fixtures/hostShellHarness.ts` runs the desktop's real `HostManager`
([[submodule-desktop-hosts]]) beside the lane host: it starts a second host with `thinkrail serve` and
pairs with it by the claim link that host prints (so its surface is a real channel, link and entry
point), and saves one more host whose fake channel endpoint admits the device with an older release (a
real `version_mismatch`). The test serves `shell.html` from the lane host and installs the two bridges
the desktop's preloads would (`page.addInitScript`): the host-list bridge in the page, backed by the
harness's HTTP API through `exposeFunction`, and in each surface frame a surface bridge whose messages
are `postMessage`s, so the shell's and the surfaces' origin checks run for real. The lane host listens
on `localhost`, and frames share cookies only within one site, but an entry point serves neither that name
nor a page another port frames ([[submodule-channel-link]] § Entry point). So `fixtures/frameableEntry.ts`
stands in front of it on `localhost` and passes each request on as the desktop's own webview sends it; the
entry point's origin rule is covered by its unit test, not here. It asserts the tree lists every host with
its status, the shell's `navigate` reaches the local surface, that surface starts with Projects closed, switching to the second host and back keeps the local surface's
terminal tab and the very same page, and the stale host shows "Needs update" with both releases. Another
test moves the second host's surface to a project (the frame's bridge reports the route, which the harness
keeps as the desktop does), selects and removes other hosts, and expects the very same page. A last one
stands a plain element in for Electrobun's webview, whose preload differs on every read, and expects the
local surface's element to stay when another host is removed. Another stops the second host before the
shell opens: its status card shows, its first load is made to fail once it is back, and after one more
restart its page appears. The Add server dialog's SSH answers are the harness's own: it asks before an older
ThinkRail is replaced, and ends on the command that keeps the host running. One test starts the harness
`alone`, with no saved host: there is no Hosts column and the project list has its menu, Settings and the
palette open Add server, the added host brings the column and closes Projects (its menu stays one click away),
and removing it brings the list back, all in the very same page with its terminal tab. Another
reloads the project home beside the column: Projects that a person opened there stays open.

## Custom model servers

`settings-custom-endpoints.spec.ts` uses a disposable loopback OpenAI-compatible server, including
Chat Completions and Responses streams. It covers detection, saved API selection, a real pi request
through each API, editing and removal. The Responses case also checks that re-opening the dialog keeps
the selected API, preserves a handwritten `input: ["text", "image"]` declaration, and sends a real
attachment as Responses `input_image` content; no external provider tokens are spent. An older
advertised host version hides the choice and receives the legacy save payload.

## Repository cloning

`clone-project.spec.ts` clones disposable local `file:` repositories through the Welcome and rail menus,
checking shallow/full history, project-home adoption without an agent, destination collision protection,
URL correction, the host's destination and URL refusals worded in the interface language (Russian), the
parent picker, preview gating and old-host hiding. Cancellation UI coverage holds a
wire reply to prove that an ack does not unlock the form before cleanup completes; real process teardown
and cleanup are exercised separately by the projects and subprocess unit tests. No production Git
credentials or remote repositories are used.

## Worktree directory

`workspaces.spec.ts` sets Settings → Workspaces → Worktree directory through **Browse…** (the
`THINKRAIL_PICK_DIR` pointer names a disposable folder under the lane's folder, after a relative draft is refused
inline), then checks that the next workspace's worktree is `<root>/sample-project/<branch>` while the one
created before stays under `<dataDir>/worktrees`. Its `finally` clears the setting over the wire, removes the
folder and prunes the fixture's worktree registry, since `config.json` survives the per-test reset. The
nesting refusals and pinned cleanup root are unit-covered in the workspaces module.

## Repeat hint

`repeat-hint.spec.ts` seeds three pi sessions under other cwds (one a day, so the hint's ≥ 2-day rule
holds) and drives the real host: the Settings switch is off by default and turns the hint on; a bare
URL draft shows nothing; the PR-review text gets the skill pick, its editor shows the exact sandboxed
`~/.agents/skills/<name>/SKILL.md`, and the saved file is asserted byte for byte; the template save puts
the URL into `$1`; a rule-like text appends to the personal `AGENTS.md` (the worktree's stays untouched);
"Don't suggest" persists hashes only; a paste sent at once still shows the after-send hint; the New
workspace dialog offers personal targets only and puts the command into its prompt. In the chat the
command reaches the composer only after the idle session reloaded, so the skill and template tests
assert it there — a reload that failed would leave the composer untouched. A routed socket that fails
`authoring.targets` proves the skill and rule editors name the failure instead of only disabling Save.
Each test removes the skills, templates, `AGENTS.md` and
`repeat-hints.json` it may have written and switches the setting back off. Its PNGs under
`e2e/screenshots/repeat-hint/` are review evidence.

## Chat resource controls

`subagent-settings.spec.ts` exercises Settings → Subagents through the real host: existing global and
workspace delegation/concurrency controls, phone containment, and global role switches. Holding the
client's own `settings.changed` push proves a role switch renders only the authoritative push; reload
proves persistence. One two-window test holds the peer's pushes so it switches a different role off from
the same stale snapshot; both windows then converge with both roles off.
A disconnected host retires the catalog controls until protocol negotiation completes again; reconnect
restores the page. Portable extension tests separately exercise
launch rejection and ongoing completion delivery; these no-agent browser probes make no agent calls.

Resource wire coverage opens persisted chat fixtures through the real UI and checks the authoritative
catalog's session/workspace scope, missing-output result, unavailable controls and empty stop-all.
Its wire connection uses the launched page's port, not the source host's fixed port: binary and
packaged-desktop adapters launch different endpoints for the same test.
Historical fixtures are seeded before entering their workspace, so discovery does not race a just-created
placement's persistence during browser reload. It never seeds a running resource or turns transcript
text into execution authority. The empty-catalog UI probes cover the More menu's keyboard path into the
Resources tool, the absent bubbles, the tool's no-chat state, welcome/reconnect hydration and old-host
capability hiding using real responses; the old-host probe changes only the advertised protocol version.
The retirement probe supplies a completed child and persisted-form transcript at the wire seam, previews it
from the tool's row with Enter and keeps it with a double-click, then downgrades the next welcome; the UI,
reconnect and capability retirement remain real. This terminal-only fixture is not evidence of
agent resource execution. The history probe writes a chat's resource archive (finished commands with one
log tail, subagents, and runs a dead host left in flight) to the lane's data dir at the wire seam, just
before the host's first resource read of that chat, so the real host loads it the way it would after a
restart; it proves quiet sections collapsing to their header and opening straight into history, a real `session.resourceHistory` page, the archived log and an
interrupted run's missing log in resource tabs, and the row highlight following the active resource tab. An archived in-flight record carries no
authority — the host reads it as interrupted — so this is not a seeded running resource. `resetApp` clears
the archive with the rest of the lane's state. Tagged provider-backed probes launch real commands and
children through agent tools, inspect bounded plain-text logs/transcripts in resource tabs opened from
the Resources tool, verify chat isolation, reload and completion while the tool is closed, and exercise
individual Stop and confirmed Stop all. They never
select a model or seed a running-resource catalog. SDK faux-provider unit tests are not evidence of
browser agent execution. `attention-background-work.live` pins the background-work unread hold end to end:
while a real background command or detached subagent runs after the parent settled, the host never
publishes an unread completion and the worktree row shows running, not a dot; with the window unfocused
(a seen result is read at once), the dot lights only after the woken turn and the running badge clears.

**MCP servers** coverage (`mcp-settings.spec.ts`) runs the server package's stdio fixture through the
absolute path of the runner's `bun`, since the host's hermetic `PATH` has none. It adds a user server
through the Settings form while the workspace's persisted chat is open (entering a workspace auto-opens
its latest chat, so the test waits for that tab first instead of racing it), sees it Connected · 4 tools
once that chat reloads, opens it from the Resources tool as a preview tab — its detail lists the chat's seeded
`mcp__fixture__echo` call (transcript text, not execution authority) and expands it into the transcript's
card body — and disables it for that chat from the detail header, then removes it; it opens a chat from a not-running
server's row, reconnects that server per chat once it fails and shows its masked log, and names an
unreadable user `mcp.json` with an edit hint; and it proves a repository-defined server flags the chat's
attention marker, waits for Review & approve, and starts once approved. With no workspace open, it lists
the user servers (On, no per-chat action, the project-servers line instead of that group), adds one
through an Add dialog that offers User scope only, switches it off for every project (the entry's own
`enabled: false` in the lane's user `mcp.json`, removed again when switched back on) and removes it
through the Delete key's confirmation, focus landing on the remaining server. Each test removes the `mcp.json`
it wrote (the lane's agent dir or the fixture repository's `.pi/`) in `finally`, so no later scenario
starts servers.

Native wheel probes target the actual transcript viewport again after clicking a floating Latest
button; a pointer left at a removed overlay is not evidence of a gesture delivered to the scroller.
A probe that interrupts a Latest return clicks and interrupts in one task, moving from the current
position: resetting `scrollTop` without a scroll event can make the hook's observed delta zero when the
return's first frame happened to cover exactly the probe's step, so no detach is seen.
Disclosure-anchor probes place the complete header below the real sticky breadcrumb before asserting
fixed-position behavior. Intersection with the scroller alone does not prove that a header is unobscured.
Programmatic disclosure-anchor probes activate inside the sampling evaluate, so the first post-change frame
is always measured, and a disconnected anchor fails as a remount instead of reporting a detached node's zero
rect.
Pierre surfaces paint plain text first and replace their rows when the worker's highlight lands, which
is late on slower hosts such as the compiled-binary and packaged-desktop artifacts; pointer probes wait
for highlighted tokens (`pierreHighlightedTokens`) before measuring or dragging rows. The plain pass
already colours every token with `--code-foreground`, so a highlighted token is one coloured by any
other `--code-` role: matching the plain pass let a probe measure a row the highlight then replaced.
A following probe that lets actionability scroll an off-screen transcript control into view first
waits for the chat to settle (`waitForScrollStability`: `data-scroll-moving="false"` and unchanged scroll
geometry across frames; `clickTranscriptControl` settles, then clicks). That scroll is not reader input,
so an active placement motion restores the latest edge; on slow runners the restore lands between
mousedown and mouseup, or puts a preview iframe under the pointer, and the click is lost while the action
reports success. Settling cannot stop a motion that later growth starts, so the probe first waits for the
control's own content (a preview's frames or notice), and a click after a dialog waits for it to hide.
`visualize.spec.ts` and `tool-file-links.spec.ts` click every transcript control this way: a file card's
fixed-height preview is taller than the transcript beside the default bottom terminal, so its toolbar
sits above the fold at the latest edge, and each tool-step expansion moves the edge a following chat then
animates to.
An anchored extension prompt reveals itself from wherever the chat stands on its first frame. Asked while
the chat-open placement still holds the latest edge, its growth is pinned first and a prompt taller than
the transcript beside the default bottom terminal (an approval with a 40vh argument list) shows its
bottom; asked once the chat has settled, it shows its question. `extension-dialogs.spec.ts` settles the
chat before asking and again before measuring, then scrolls the list into view before reading its end.
Entering a workspace auto-opens its latest chat, and a pending questionnaire there claims focus and reveal
at once. Workbench shortcuts pressed afterwards are user input, and the card yields to them. Questionnaire
attention coverage therefore closes and reopens the chat after arranging the workbench.
Reconnect auto-open coverage (`chat-history.spec.ts`) drops the page's socket with the host running and,
once the probe has forwarded the new connection's `session.list` answer, renames the current chat over a
second wire. A new title on the tab means the page handled that answer, so a chat the pass opens from its
local runtime is already placed. A chat it must read first opens only after that read, which the rename
does not wait for, so the probe also asserts that no new `session.getMessages` for that chat went out on
the new socket (a replayed read keeps its id): the pass sends the read while it handles the answer.
First-entry close coverage holds the initial catalog answer after restored tabs appear, closes an inactive
chat, and then releases the answer or reconnects. A never-placed chat with unfinished work must appear
in the background before the probe asserts the closed chat stayed in history and the current tab kept
focus; this positive barrier waits for the delayed passive pass without sleeps.
Showing a side or the bottom focuses its selected tab (its edge-rail control when no tab renders) one
animation frame after the region renders; a probe that then focuses inside the shown region first waits
for that endpoint, or a late frame moves focus away from the probe's target.
A keybinding override set over the host wire (`fixtures/keybindings.ts`) reaches the page as the
`settings.changed` push on the page's own socket, and the wire's reply does not wait for the page to
handle it, so a key pressed right after the reply can still meet the old binding. A probe sets the override
before it opens the surface that reads it, since every later reply on the page's socket comes after the
push, or waits for the rebound chord to show (`aria-keyshortcuts`, a key cap) before its first press.
Monaco wheel probes reach the editor through an actionability-checked `hover()`, never a measured box:
a box read before the editor's layout settles can be a stale one whose centre lies under the left panel's
resize separator. Each CDP wheel event scrolls Monaco 50 px whatever its delta (one synthetic tick), so a
probe that must scroll an element out wheels until it observes the element gone rather than sending one
large delta.

## Installed extensions without the built-in ones

`bun run e2e:unbundled [playwright args]` proves that a shipped extension works the same as a package. It
stages the seven real extensions as packages outside the repository
(`scripts/check-extension-packages.ts --stage`), builds the app with none of them in its code or its
Tailwind scan (`build:unbundled`), boots the ordinary host with its composition lists and reserved names
emptied (`fixtures/unbundledHost.mjs`), installs the packages through `extensions.json`, and runs the
extensions' own specs unchanged. `resetState` restores that set between tests.

- **Looks.** Every `shot()` in these specs also compares the computed styles of every element on the page,
  and its `::before` / `::after`, with the same DOM under the ordinary build's stylesheet
  (`fixtures/nativeStyles.ts`), so `bun run build:web` must have run. Both are measured in one task:
  only CSS can differ. `unbundled/cascade.spec.ts` covers the states no spec visits (hover, focus, width):
  each extension's classes must have the ordinary build's rules in its order.
- `unbundled/` holds the specs that make sense only in this mode; the source, binary and desktop runs ignore it
  (`SEPARATE_SUITES`).
- `THINKRAIL_E2E_STANDALONE_EXTENSIONS=<folder>` reuses a staged set while iterating. Keep it outside the
  repository: inside, a missing dependency would resolve to the workspace's.

## Render profiling harness

`bun run perf:render [--runs N] [--out file] [--cpu N] [--scenario a,b] [playwright args]` is an opt-in
measurement run, never a gate. It builds `apps/web/dist-profile` (see [[module-web]]), boots the ordinary
isolated host on it through `e2e/playwright.perf.config.ts`, and runs `e2e/perf/*.perf.ts` — a pattern the
default config does not match. It uses the worktree's serial lane (port block and state dir), so do not
run it alongside another serial E2E run in the same worktree. Defaults: 5 runs, output
`$TMPDIR/thinkrail-render-profile.json`. Unknown `--scenario` names fail before the build. A failed
Playwright run writes no output, so the last good file survives.

- **Collection.** An init script installs a minimal `__REACT_DEVTOOLS_GLOBAL_HOOK__` before React loads,
  which puts the root in profile mode. Each commit walks the fiber tree DevTools-style (descend only into
  re-rendered subtrees) and records, per component name, commits, self time (`selfBaseDuration`) and
  inclusive time (`actualDuration`, not double-counted for nested same-name instances). Unnamed components
  are labelled by their nearest named owner. Hooks report under their host component. Labels are bundle
  function names: a `$N` suffix marks a name the bundler renamed to avoid a clash (`Markdown$1` is
  react-markdown, not the app's `Markdown`). A named subtree
  (`markdown`: roots `AssistantMarkdown,Markdown`, override with `THINKRAIL_PERF_MARKDOWN_ROOTS`) sums the
  self time and renders of every component under its outermost root, so any markdown engine is counted.
- **Timer precision.** The harness adds COOP/COEP headers to documents and scripts through `page.route` so
  the page is cross-origin isolated (5 µs timers, not 100 µs); the measurement browser disables Chromium's
  local-network-access check, which otherwise blocks the WS from a fulfilled document. A run fails if the
  page is not isolated, or if no profiled commit with nonzero duration was recorded since load, which means
  the host serves `dist/` instead of `dist-profile/`.
- **Scenarios.** Chat streaming seeds a persisted transcript and replays a deterministic Pi event stream
  (`text_delta` chunks, tool calls, `partialResult` updates, `agent_settled`) into the browser at the
  wire seam with fixed pacing; this measures client rendering only and is not evidence of agent behavior.
  Region toggles fold and unfold a right tool group, hide and show the right side, and hide and show the
  bottom over a seeded transcript with a live terminal; it exists to catch a shape change that remounts the
  center or a neighbouring pane (a regression shows up as `ChatView`/`Markdown`/tool-panel mounts rather
  than a handful of chrome updates). Live file edits rewrite a worktree file under an open file tab. Large
  diff opens a 3,000-line Pierre diff and wheel-scrolls it. Runs interleave scenarios; the runner reports
  medians and run-to-run spread.
- **Heavy scenarios** (only with `--scenario`; the default set is the four above). `long-stream` replays one
  ~26k-char seeded markdown answer (headings, nested lists, ts/py/bash/json fences, a GFM table, mermaid) in
  10–60-char deltas every 15 ms; `long-stream-xl` is the same at ~100k chars. `parallel-agents` opens 20
  persisted chats as tabs in one workspace and interleaves 20 replays; `background-agents` streams the 19
  hidden tabs while the visible chat stays idle, so every commit it records is cost the visible UI pays for
  background work. Both then open a hidden tab and assert its streamed text arrived.
- **Weak machine.** `--cpu N` applies CDP `Emulation.setCPUThrottlingRate` for the measured window only.
- **Extra metrics.** Per run: long tasks (count, total, max), rAF frame gaps (p50/p95/max, dropped 60 Hz
  frames), CDP main-thread task/script/layout/style ms and heap delta, scenario counters (deltas, mounted
  chats), and markdown subtree root renders, self ms, and self ms per delta. Main-thread time includes
  Playwright's `routeWebSocket` relay, so compare it only across variants of the same scenario.
- **Variants.** Run the command from a worktree root to measure that worktree; the output records
  `rootDir`, `gitHead`, `dirty` and `dirtyTreeHash` (sha256 of `git status --porcelain` plus `git diff HEAD`;
  untracked file contents are not hashed).

## Desktop-backed mode

`bun run e2e:desktop` runs the complete no-agent suite against the host embedded in the packaged
Electrobun process. A test-only environment seam keeps Electrobun's required native window hidden on a
neutral local page and publishes the dynamic host origin through a ready file. Playwright is therefore the
only hydrated application client: the native webview cannot take over exclusive terminal attachment or
write shared placement while the test page is asserting it. The desktop adapter writes the control file
only after Playwright finishes, then requires normal graceful application exit. A desktop process that is
still alive but writes no ready file within 30 s is killed with its whole process tree and launched once more, after a CI warning
that records whether the X display still answers ([[electrobun-compatibility]]); a second miss, or an
exit before ready, fails the run.

This is separate from `smoke:desktop`: native smoke loads the actual packaged ThinkRail UI in the system
webview, requires DOM-ready plus host health, and quits through the real Electrobun lifecycle. Linux runs
that smoke under Xvfb with software rendering enabled only in the test environment. The split proves both
the native-window path and broad browser behavior without introducing two competing clients.

JetBrains AI coverage uses a stateful, independently authored fake `air` executable implementing only the
argv/exit/postcondition surface ThinkRail invokes (`--version`, `status`, `limit --json`, `agents add pi`,
`agents remove pi`, `gateway start --ensure-updated`, `login`, `update --install`). Its control file holds **space-separated tokens**, because the version a probe reports,
whether credentials exist, and how an action fails are independent facts about a host: a single-valued control
made real combinations unrepresentable, and a state that cannot be reached is a failure mode nothing asserts
(`update --install` refusing while the host is below the minimum needs both at once). It
materializes a test-owned synthetic PI extension written solely against PI's public API; no Central artifact,
source fragment, output string, route, constant, binary, or secret is copied. Like the real artifact it both
introduces a novel provider (never a row) and re-registers the built-in `anthropic` (a configured row
labelled JetBrains AI with no Sign-out, gone again once the artifact is removed). Browser scenarios cover
absent/outdated/malformed probes plus an above-minimum version staying ready, update, sign-in/retry, native
add/remove, synchronous-action
serialization, watched external add/change/remove, successful current-generation cutover for new chats, old
live-chat coexistence after Disconnect, and boot/runtime retention after a closed synthetic-extension load
failure. External replacement waits for the settled configured verdict and verifies that the replacement
model is visible while the old model is gone. A fast candidate may finish before a browser poll observes
`configuring`; that pending-work state is checked with a held candidate in the server unit fixture, not a
minimum-visible-duration assumption in the browser. Unit coverage owns action single-flight, watcher
debounce/coalescing, stale-candidate rejection, boot with and without the opaque extension, and exact-model
no-fallback for new or reattached chats after Central is removed. There is no legacy migration, busy-turn drain, reattachment of live chats, compensation,
affected-chat blocking, or recovery seal to test. Sentinel values in synthetic child output, extension
diagnostics, and provider routing fields
are asserted absent from the closed results and rendered settings surface; structural DTO allowlists and
generic host mapping keep those classes out of WS frames, analytics, logs, and persistence.

Quota coverage adds test-owned structured recurring values and closed failure tokens—never real Central
output. It proves the top-bar readout appears only for healthy + enabled Central, polls at the synchronized
whole-second interval only while visible, deduplicates host reads, retains stale values with Retry, hides on
disable/disconnect, and degrades at mobile width; the Providers card pins default/on-off/interval validation
and persistence. The reviewed-argv assertion rejects any presentation-text quota fallback, while sentinels in
ignored quota fields prove account/plan/used/top-up/refill/diagnostics never cross the wire or render.

The Central specs share one fixture module for panel navigation, lifecycle-state waits, the argv log, and
the out-of-band host mutations — installing/uninstalling the fake by moving it in and out of the lane's PATH
directory, and running it directly as a user's own shell would. A host-side invocation deliberately inherits
none of the host's PATH, so a spec can never reach a real `air`. Because that same log records both
sides, a spec that injects a host invocation asserts *counts* rather than mere presence — that is what
distinguishes "the app reacted to an external change" from "the app re-ran the action".

A second spec covers the lifecycle a user actually walks, one test per situation: Central absent, installed
but signed out, uninstalled while connected, PI disconnected in-app and again on the host, and a host-side
logout. Its load-bearing assertions are the ones a state name cannot express — that an uninstall withdraws
Central's models from new chats while the global artifact survives, so reinstalling repairs by re-probing
instead of a second `add pi`; that a signed-out host is offered Sign in and **no Connect at all**, with the
ready claim replaced rather than annotated; and that a logout leaves the connection intact underneath while the
card renders one state only: the signed-out line without the contradicting "Connected" one, a single Sign in
with Disconnect withheld as well, and both restored once the user signs back in. The reactive guidance keeps
its own spec, driven by the case the probe cannot see: credentials present, `add pi` refused anyway.

The fake models the `Auth` row's shape only — a styled indicator, a padded label, a styled value — and prints
a sentinel line beside it that must never surface in the UI, since the real command prints the user's licence
and server. The cached verdict shapes the suite twice, and both accommodations are deliberately the same
thing a *user* does rather than a reach into the host. A spec that flips the host's credential state waits
the TTL out and refreshes, so the assertion belongs to the card's copy and not to the cache. And because
Connect is withheld while the verdict says signed out, every connect-driven scenario refreshes until the
button appears instead of assuming it — a verdict left behind by an earlier scenario would otherwise hide it,
exactly as it would for someone returning to the panel inside the window. Each state is also captured as a
review PNG under `e2e/screenshots/<group>/`
(gitignored, stable path, one element shot per state, retina, CSS animations fast-forwarded so a
spring mid-flight never ends up in the picture). Screenshots are evidence, never the assertion — a state that only a picture would catch is a missing `data-testid`. Identical files across
scenarios are a finding, not a defect: they are how the suite shows two distinct host situations rendering
one indistinguishable card.

The real-Central agent mode is explicit and read-only. Its setup takes the already-authorized global Central
extension as an opaque source and stages one permission-restricted copy under the lane's isolated HOME; the
host still resolves only the test-owned Central executable, and that executable refuses every mutating
action in this mode. The isolated PI agent directory receives `settings.json` only — never the developer's
`auth.json` or `models.json` — so Central is the sole provider source and unrelated local models cannot enter
the picker. Setup waits for the watched runtime generation to report configured over the public wire, then
requires `model.default` to equal the exact `THINKRAIL_E2E_MODEL` pair (the deterministic suite default is
used when the variable is absent). A missing artifact, failed generation, or unavailable exact pair aborts
before any provider turn; PI's ordinary first-available fallback is never accepted as test configuration.
The same copy and hermetic environment seed the private restart host.

**Session state** coverage seeds complete transcript states and drives normalized host blockers/runs to pin
Projects rail presentation: both needs-input and owner-globally unread results render the same static green
attention dot (“Needs attention”), while genuinely running sessions swap the workspace/project identity
icon for the shared `RunningIcon` brand badge in the row's own colour. The rail must not substitute
question/check/result glyphs or a generic spinner. Running alone has no attention dot; queued, hidden/background, and explicitly stopped sessions stay
quiet; a live blocked question keeps its dot while its orthogonal running badge may coexist. Reconnect/restart
snapshots, direct-versus-passive activation, owner-global clearing, and snapshot
retry are covered; live-agent coverage pins `data-running`/`running-icon` (its strokes animate, and stay fully drawn and still under
reduced motion) and coexistence with
`data-attention`/`attention-dot`. These are stable visual hooks rather than alternate state models. The retired `session.activityList → []` compatibility method
remains a focused handler test.

**Topbar chrome** (`topbar-chrome.spec.ts`) proves the web side of the desktop title-bar contract without a
desktop: it injects the host-published inset properties (`--window-chrome-inset-left|right`) and the
`data-window-chrome-drag-region` attribute from the test and asserts spacer widths, logo/action-cluster offsets, an
unchanged 33px workbench origin, the header's resolved `-webkit-app-region`, and that Update, quota Retry
and Settings all live inside the `no-drag` action cluster. In a plain browser the properties are unset, so
the first scenario pins the zero-inset, `no-drag` baseline and the theme-token header colour.

**Linux paste** (`composer-attachments.spec.ts`) has no WebKitGTK. Its stand-in for the desktop's clipboard
bridge answers through the desktop's own `readNativeClipboard` over a modelled X clipboard (a fake `xclip`
serving the targets a screenshot tool, a file manager or a text owner offers; a smaller image budget), so it
answers what the real reader would. Each paste is the event WebKitGTK delivers: an emptied one for files and
images, a real Ctrl+V from headless Chromium's own clipboard for text. Timing cases swap in a deferred
bridge the test answers by hand, so a send or a chat switch lands while a read is still pending, or hold one
socket method's request or reply in a `routeWebSocket` proxy (a slow `attachments.copyLocal`, a pending
`workspace.startCreate`), releasing it after a cancel; the page's ack of a held reply marks it handled.

Workbench scenarios exercise the normalized frontend-local frame rather than only the pure model: frame
geometry/tool placement survives workspace switches while resource tabs and attention differ; closing a final
resource retains its empty group; explicit group removal rehomes hidden-workspace resources; reload restores
endpoint/surface-qualified local state; a tab initialized with cloned session storage remints its live surface
id and both tabs retain independent frames through reload; a simultaneous second page neither adopts peer
file/terminal/chat placement nor misses the peer-created chat's history-only domain event; custom preset CRUD synchronizes, the local default drives explicit frame Reset, and Apply affects only its page. A pristine or invalid local document starts directly from Balanced, and the suite asserts that no current-layout request exists.

Bottom-workbench coverage retains all four alignments with real side-stack ownership of excluded lower
corners, live alignment during side resizing and narrow-width compression, pointer/keyboard persistence of
only the separator-owned side ratio, separator hit areas that leave the preceding panel's scrollbar edge alone, independent height/group resizing, zero-body-space folding with
edge-rail and `Ctrl+F6` restoration, modal-aware visibility chords, PTY continuity while hidden, and process-free default-terminal
reservation. Terminal creation now exercises the host pending-marker handshake plus independent local
placement, not a layout revision or peer geometry synchronization. `tool-rails.spec.ts` covers multiple
sessions per existing pane, independent terminal groups, the pane-cluster rail grammar (clusters mirror
pane order, boundary drops create panes while entry-half drops join one, a tool paints no target on a
terminal strip, the pane-header title drags its tool, an unplaced tool sits dimmed in a trailing cluster),
a terminal pane's selected session surviving fold and reload, linked collapsed regions, keyboard focus without implicit activation, a browser
history workspace switch during a singleton drag, and DOM continuity across shape changes: it stamps the
center tabs, chat input, terminal, Projects tree, and Review panel before each fold/hide/show and asserts
the same nodes survive, which fails if any panel group is remounted. The compressed-resize matrix uses independent cases
with explicit compression assertions, avoiding accidental collapse caused by the rails' occupied width.
`rail-layout-regressions.spec.ts` covers node replacement before bottom measurement, explicit drops into
partially/all-folded destinations (a terminal beside a folded tool pane lands in its own pane), and switch-mid-resize rollback across every resize consumer. It checks
live geometry during the canceled gesture, unchanged persistence, retained DOM, reload, and subsequent
resize usability rather than treating a cancellation toast alone as success. `project-home-chrome.spec.ts`
covers the no-workspace branch: the fresh start screen and Project Home carry the left tool rail and
plain Projects pane header with no right/bottom rail, the rail entry / Hide / `Mod+B` toggle with their
focus endpoints, and rail/header geometry that matches the workbench across a workspace round trip.
`keyboard-regions.spec.ts` walks the Balanced ring with `F6` / `Shift+F6` (from the composer and from
inside xterm), asserting the one `data-region-active` root, its accent line and the absence of any veil
through attributes and pseudo-element styles rather than pixels; the `F6` rhythm (a first press flashes
the frame in place, the next moves and flashes the destination, a click never flashes, the frame clears
on its timer, without its fade under reduced motion); then the focus chords: `Mod+L` from a terminal
(flashing the chat's region), `Mod+0` in the workbench and on Project Home (collapsed pane included),
`Mod+1` / `Mod+2` over a split center,
`` Ctrl+` `` in and back out and with the bottom hidden, `Mod+Shift+E` / `Mod+Shift+G` landing inside
Files in the matching mode, and the palette rows with their chords, run after the palette closes.
`focus-recovery.spec.ts` pins one site per rule of the shell's focus recovery: a deleted Files row hands
focus to the next file in its folder, then the previous; removing an MCP server focuses the next server's
row and then the empty state's Add inside Settings; Enter in a workspace's inline rename returns to the row;
Escape in Plan's add-task returns to its button and Show step focuses the step; the Markdown outline toggle
keeps focus across its two renderings and an entry focuses its heading; One file's Next disabling at the
last file hands focus to Prev; and the safety net lands a removed unmarked control on its region's landing
target while a control the user clicked away from never pulls focus back.
`keyboard-trees.spec.ts` pins the sidebar trees' keyboard model: the Files tree is one Tab stop that
arrows, Home/End, →/← and h/j/k/l walk (another letter does nothing); `S` opens the labelled search field,
which highlights the matches, steps ↓/↑ with wrap, keeps the row on Enter, returns to the start row on Esc
and says "No match"; Enter previews, `Mod+Enter` keeps, Delete confirms and trashes
(focus moving to the next file); after a reload `Mod+Shift+E` lands on the selected row rather than the
first; a workspace row opens its dropdown on Shift+F10 and returns focus on Escape, renames on F2, asks
before removal on Delete, and ← reaches its project; a chat row, in its own flat Chats tree, opens its
menu, ignores F2 and deletes after the confirmation; Specs expand/collapse from the keyboard and Changes
open their menu and kept diff; the Artifacts tree is one Tab stop that ↓ walks, F2 renames, Delete asks
(Escape returns to the row, confirming removes it and focuses its neighbour) and `Mod+Enter` keeps.
`keyboard-toolbars.spec.ts` pins the header toolbars' roving focus (`@thinkrail/ui/toolbar`): the Files
header has exactly one `tabindex="0"`, → moves focus without changing any `aria-pressed`, ←/→ wrap,
Home/End reach the ends, Tab leaves for the tree and Shift+Tab comes back to the last control; in the
Artifacts header ArrowDown on the view menu's trigger opens the menu and Esc returns focus to that trigger,
still the one stop; and Esc on a moved-to Files header control still climbs to the chat feed. It also runs
in the `webkit` project below.
`hint-mode.spec.ts` pins the hint-mode extension: `F` types in the chat input while `Mod+;` there and `F`
elsewhere show labels and the bar, and Esc / `Mod+;` leave them; typing a label presses a rail button,
opens a Radix dropdown (whose open menu then scopes the labels) and focuses the chat input without typing;
the first letter narrows the labels, Backspace restores them and Shift on the last letter only focuses a
Files row; an open Settings dialog scopes the labels and survives the Esc that leaves hint mode; plain `F`
labels Settings from a section tab, a content row and a search result, and typing a label presses it
(nothing in Settings binds `F`); while labels show a tab's hover-only × is revealed (opacity 1, a dashed
outline) and labelled, its label closes that tab and focus lands on the neighbouring tab, and the × hides
again; Shift on a Resources row's revealed Stop label (a mocked running command) focuses Stop, which
stays shown, without stopping it; and
Settings → Extensions lists Hint mode without tool chips, switching it off silences both keys and drops
its cheatsheet rows until it is switched back on. A label is found by its position at the target's
top-left; a target must be scrolled into view and its panel's entrance animation finished before the
labels are taken, since they are measured once (and on scroll / resize).
`keyboard-rebinding.spec.ts` pins Settings → Keyboard's editor against the host: a recorded `Mod+Alt+S`
(its chord slot framed only while recording) splits the group (the old chord no longer does) and shows in the palette and the cheatsheet, and Reset
restores `Mod+\`; Replace moves `Mod+K` to Focus chat input, which it then focuses, leaving the palette
unbound until Reset all; a plain key, `Mod+T` and `Mod+,` show the modifier message, the browser warning
and the desktop refusal, Esc and Tab cancel, ↑/↓ walk rows and a locked row ignores Enter; a second page
sees an override after the broadcast and after a reload; Export writes one entry per row, locked ones
included, and Import's summary of a crafted file (one change, a locked and an unknown skip, one unchanged)
applies it; and with hint mode switched off `Mod+;` goes to the palette without a warning, so switching it
back on marks hint mode's `Mod+;` inactive in Settings and the cheatsheet while `Mod+;` opens the palette
and `F` still starts hint mode. Each test resets the overrides (and re-enables hint mode) over the host
wire in `afterEach`.
`keyboard-chat.spec.ts` pins the chat transcript's keyboard model on seeded chats: `Mod+↑` from the
composer onto the newest message and Esc back with the draft and caret intact (a multi-line draft first
takes the caret to its start), ↑/↓ with k/j and Home/End, ↓/j scrolling a message taller than the
feed 40 px at a time with the cursor kept until its end shows and only then stepping on (k scrolls it
back), Shift+Space / Space / PgUp paging the feed by the viewport less a line, Shift+G / Home reaching the
ends (the latest edge following), →/← and l/h expanding an Activity and walking
its nested Thinking and tool steps, a keyboard expand of the newest Activity in a chat shortened by the
bottom Terminal and focus entering an on-screen step of it leaving follow without scrolling the focused
header or step away, C (clipboard), O (a preview tab) and the Shift+F10 item menu, Tab
walking only the focused item's controls then leaving, PgUp/PgDn from the composer paging the transcript
with focus kept, Latest from the keyboard and a history jump landing on the message, focus parked on the
feed when a wheel scroll unmounts the focused row and the next key bringing it back, newest-first order
(and, in a 200-message newest-first chat whose old messages render taller than their estimates, End
reaching the true bottom on the oldest message and Home the top),
the history overlay's Delete (caret at the end only) and entry menu beside its Tab zoom, Stop returning focus to the composer
(a replayed `agent_start` on the intercepted wire keeps the chat streaming without an agent), and h/l on
a tab strip and j/k on a side rail.
`keyboard-escape.spec.ts` pins the Esc that leaves a text field: from the composer with a draft it parks on
the feed with no ring (draft, caret and the region's accent line kept), where `F` shows hint labels, a
second Esc does nothing, ↓ walks to a message and that message's Esc returns to the composer; the @ menu
takes the first Esc; the TODO rail's input lands on its panel root, from which `F` and `Mod+1` still work;
in Settings it takes four presses to close: Esc in the shortcut filter clears it, the next returns to the
filter's row, the third goes to the section list, the fourth closes Settings; and the terminal's Esc reaches the shell with focus kept. It
also pins the Esc ladder: the TODO input → its panel → the chat feed (no ring, the center's accent line),
and a Files row, the chat's own tab and a top-bar button straight to the feed; with a file in the center,
a Files row, the file's tab and a terminal tab land in its Monaco editor with the tab unchanged, and
Esc in that read-only editor goes back to the file's row; a dialog's button closes the dialog and climbs no further; on Project Home the
Projects tree lands in the main pane.
`keyboard-reading.spec.ts` pins reading files from the keyboard: Enter on a Files row opens the file with
focus in it (the Markdown block cursor), Esc returns to the row (reopening its folder if it was collapsed
meanwhile), a click on a row keeps focus in the tree, and a search-palette file pick lands focus in the file
(a CSV's table); in a Markdown preview j walks the blocks, ↓ scrolls a tall fenced block 40 px at a time
before the cursor moves on (only once its end shows), Space / Shift+Space page and Shift+G / g reach the ends
with the cursor on the last / first block; a parent bullet with 80 nested bullets reads as its own line —
j steps onto child 1 without scrolling and walks the children with the view only ever moving down, Space
from the parent puts the cursor on a child in view, k from child 1 brings the parent's line back into view,
and a focus after a wheel lands on the first child in view, never on the parent; with `reading.bottom`
rebound to Shift+J, Shift+J on the block cursor goes to the file's end with no range while Shift+K still
extends one and Shift+G no longer acts; a CSV scrolls by j (40 px), Space (a page) and l / h sideways,
Shift+G reaches the bottom and Esc returns to its row, and in a 300-row CSV whose last rows are multiline
Shift+G still reaches the true bottom (settled) and g the top; and a read-only code file moves the caret with the view
on j / k (no "Cannot edit" message), pages on Space, reaches its last / first line on Shift+G / g, shows hint
labels on `F` (hint mode's Esc keeps the editor) and returns to the tree on the next Esc, and once a wheel
scrolls away from the caret, j / ↑ step from the first / last visible line instead, so Shift+Mod+M comments on
the text in view — also down one long wrapped line, where the caret's line is on screen but its row is not
(j leaves the caret on the top row, ↑ near the bottom); in a 600-line code file Space / Shift+Space scroll
the view by the viewport less 40 px from where it is, also after a wheel scrolled away from the caret, keep
the caret while it shows and else put it on the first fully visible line (j steps from there), and Space
near the end stops at the end with the caret kept; an HTML file opened with Enter leaves focus on its tab,
never in the frame, so F6 / Shift+F6, the Esc ladder (toolbar, then the row), Mod+1 and Mod+Shift+E all still move it.
`settings-keyboard.spec.ts` pins the Settings frame's keys: opening lands on the current section's tab, and
Tab goes search → the one tab stop of the section list → the section's first row, which is the content's
one row stop before any row is focused, after a section change too; ↑/↓, j/k and Home/End open a section
at once with focus kept on its tab, while other letters do nothing; →, `l` and Enter enter the content on
the row focused there last, else on its first, and ← comes back; Esc steps back — a dirty field
reverts, then its row, then the section list, then Settings closes onto its opener; inside a section one
↑/↓ walk lands on whole rows — a switch row, the filter row (→ reaches Search by keys, Enter enters the
field), a tree's items and a row of buttons — without wrapping, and Home/End reach its ends; a list walks
row by row, → reaches a row's menu button, Delete asks first and focus lands on the neighbour row, Enter
on a row opens it, and Shift+F10 opens the row's menu; a cheap choice is entered with Enter, applies on
each arrow, Esc returns to the row keeping it and → then reaches Reset without touching the value, while
an expensive one keeps a pending pick until Enter applies it (back on the row) and Esc cancels it (back on
the row), and Delete resets either; walking ↓ and ↑ through Appearance lands on whole rows and never
changes the theme; Space on a switch row toggles it and stays; every section opens scrolled to the
top; and, with the Windows native bridge injected, `Ctrl+,` toggles Settings from inside it (reopening the
remembered section) while `Ctrl+W` closes it at once from a field, keeping the edit.
`settings-search.spec.ts` pins search over individual settings: `S` and `/` start it from the section
list, other letters do nothing and `F` starts hint mode; results name their section, ↓ walks in, Enter
jumps to the row — focused itself — and flashes it with the query kept, and Esc walks back out (to the results, then clearing);
j/k walk the results, ↑ on the first returns to the field, Enter in the field jumps to the first, and Space
on a result jumps too, its flash a different fill from the focused row's; the
palette's per-setting row opens Settings on that setting; and a **drift check** reads every entry of
`apps/web/src/panels/settingsCatalog.ts` with its English label from `packages/locales/en.json`, searches
for each label and jumps to it, failing on an entry the search does not offer or one that renders no
`[data-setting-id]`. Exempt are the entries this host cannot show (Updates, the Windows shell) and the
state-gated ones, each pinned where its state exists: signed-in providers (`provider-login`), voice files
(`voice-input`) and a launched survey (`feedback`), offered only while that state holds. Other specs reach
Settings through `fixtures/app.ts`' `openSettingsSection(page, id)` and leave it with `closeSettings(page)`,
which clicks Close: a single Esc no longer closes Settings from a field or a row.
`settings-tree.spec.ts` is the Settings drift walk (`fixtures/settingsTree.ts`' `unreachedInSection`):
for every section in the fixture's default state, then MCP with two user servers and Templates, it walks
with the keys alone — ↑ to the top, ↓ row by row, → along each row's buttons, Enter into a row's control,
in a row with more controls → along them from where → leaves a control without changing it (a choice's
last option, a vertical list, a field's caret end), and Esc back, never pressing a button — and fails on
any tabbable in the content it never reached: by focus, or as the switch, primary or Reset its visited
row operates (Space, Enter, Delete). A field or an option counts only when focus reached it.
`settings-model-context.spec.ts` runs the same walk over Models with the per-model context tree open and
Custom chosen on the shared row and a model, so both Custom fields render, and pins Enter → → on the
shared choice reaching Custom without waiting for the 1M save, whose later reply keeps Custom chosen, and
the next → landing in its field.
`keyboard-review.spec.ts` pins commenting from the keyboard: Tab onto a Pierre diff lands on its cursor
proxy (`review-cursor`: a listbox whose single selected option, its `aria-activedescendant`, names the
line and its place among the stops, while the diff container has no role or tabindex and takes the ring's
outline) and draws the line cursor (j/k and arrows, h/l switching side in split view, Home/End, Shift
extending a range), Enter opens the composer on that range and `Mod+Enter` saves it with focus back on
the line, Tab reaches the card at or below the cursor and `Mod+Enter` / Esc return from it, Delete and
Send keep focus on the card's line and `Shift+Mod+Enter` sends at once (the intercepted
`review.sendComment` never answers, so no chat opens), a virtualized diff scrolls the cursor between far
hunks and Tab back onto the proxy leaves the scroll where it was, Show in file lands in a draft's text
and Tab lands on a sent card, the review tab's `J` stays outside the cursor while `V` passes through, the
cheatsheet highlights the review section and scrolls it into view, a Markdown block range (its proxy
option naming the block and the range) comments on its source lines, an image keyboard frame stores the
drag's normalized region, the swipe divider moves as a slider, and Monaco's `Shift+Mod+M` comments on the
caret line.

## Isolation contract

**Every host is owned by the run's token.** `fixtures/paths.ts` creates `E2E_OWNER_TOKEN` once per runner
process (`THINKRAIL_E2E_OWNER_TOKEN`, inherited by children like the speech run id) and every host — the
source, binary, desktop and restart hosts — starts with it as `THINKRAIL_OWNER_TOKEN`
(`fixtures/owner.ts`). Setup opens the host's `ownerUrl` as a launcher would (`writeOwnerStorageState`:
`global-setup.ts` for the source and binary hosts, `run-desktop.ts` once the desktop host is up) and keeps
the `tr_owner_<port>` owner-session cookie it sets in `E2E_OWNER_STORAGE_STATE`; the configs give every
Playwright context that file through `use.storageState`, which also reaches `browser.newContext()` and API request
contexts, so a page is the local owner without a spec doing anything; a spec that needs an anonymous
browser passes `ANONYMOUS_STORAGE_STATE`. Raw wire clients pass `?owner=` (`fixtures/wire.ts`); sockets a
page opens itself ride on its cookie. The session lives only as long as that host process, so a spec that
restarts its own host (`ask-restart.live.spec.ts`) opens `ownerUrl` again afterwards instead of reloading.
The binary host binds the CLI's default `127.0.0.1`, so its origin is `http://127.0.0.1:<port>`.

The no-agent setup seeds a test-owned empty `models.json` and never reads or copies developer
`auth.json` or `models.json`; provider scenarios use synthetic fixtures, and the separately authorized
real-Central mode keeps its opaque-artifact-only credential contract above. Ambient credential environment
variables still reach the no-agent host, so a check that depends on whether any provider is connected reads
the host's `provider.status` over the wire first, never a one-shot snapshot of UI still loading it. Model-context
coverage exercises the Default / 1M / Custom selector through the real host: shared and per-provider saves,
retained live-chat limits versus new-chat metadata, Custom validation and Apply focus, cross-client
convergence with draft invalidation, sanitized read/write failures with Retry, mobile keyboard use,
and pre-v76 hiding.

General and private-restart fixtures seed additional analytics off with consent already confirmed, so
unrelated scenarios stay unblocked. The shared fixture (`global-setup.ts`) also seeds the automatic survey
invitation as permanently dismissed and the one-time GitHub star ask as already sent: the serial agent lane intentionally accumulates
accepted prompts across scenarios, while dedicated feedback and `github-star-prompt.spec.ts` coverage injects and
asserts the addressed channels directly. The cold-start onboarding
wizard is likewise seeded dismissed (`onboardingDismissed: true`, in the config file and again over the
settings wire, since the host may have loaded its config first), and only `onboarding.spec.ts` re-arms it
over the settings wire, restoring it afterwards. The wizard gate decides once per page load, so that spec's
cold starts settle the host before the first load: after the reset they wait out a provider-runtime
replacement still in flight (`jbcentral` `configuring` keeps reporting the previous runtime's providers),
sign out every stored credential, and fail unless at most ambient env providers remain (those skip). Its
teardown attempts every cleanup step even when one fails. Before any fixture reset
deletes transcript storage, it lists and disposes every live session through the public wire; disposal aborts
and settles an unfinished provider turn first, so a test ending mid-turn cannot recreate a headerless JSONL
behind the next scenario. The reset finds the host's port in the project's `baseURL`, not with an HTTP
request: Playwright keeps one keep-alive socket pool per worker, and the host closes a socket idle for 8–12 s
on its 4 s sweep, so the first request of the next test could land on a socket being closed (`read ECONNRESET`). Consent tests reset the choice over the real settings wire and cover on-by-default preference priming,
Done/ordinary-close acceptance, immediate off refusal, persistence failures and retries, confirmed reloads,
cross-client convergence, prompt priority, and pre-v65 fallback.

Each scenario's app reset also removes the lane fixture repository's `origin` remote: the topbar's Remote /
Pull request segments read the shared repo config, so an origin a push scenario added must never reshape a
later scenario's topbar. The host's 60-second review lookup cache (per worktree and branch, both of which lane
workspaces reuse) outlives the reset, so a scenario asserting a new workspace's Pull request segment first
revalidates with a window focus. The reset also leaves `gh` signed out (no fake-gh scenario), and a signed-out
lookup is unreliable, so it never clears a review a new workspace record already took from that cache: a
scenario that needs a definite "no PR" writes an empty scenario (`writeGhScenario({ prs: [] })`) before it
revalidates.

The app reset leaves host settings alone (theme, system theme pair, message order, extension switches), and
the lane shares one host. A test that changes one restores it before it ends; otherwise later scenarios, or
the same test under `--repeat-each`, inherit it. Host-owned `recentModels` are the exception: every explicit
model pick appends to them and no wire call restores them, so a model-picker scenario never assumes an empty
shortlist — it reveals the provider groups (`revealModelGroups`) and asserts only the head of the recents.
`settings-models.spec.ts` also opens both Settings pairs and the composer on a selected model in a
40-model catalog with provider-qualified IDs, checks that the selected row is visible at phone width,
and copies another row's full ID by keyboard and mouse without changing the pair, closing the picker or
moving focus out of the search field.
The chat-history search index ([[submodule-server-history]]) is host memory too and revalidates lazily, so
a scenario's `history.search` can answer with an earlier scenario's or repeat's deleted chats until it has
read the scenario's own. A scenario that acts on a hit therefore searches for a prompt with a per-run tag,
never a fixed text an earlier run's chat could share, unless an earlier search already returned one of its
own chats.

**GitHub review states** (`topbar-review.spec.ts`) need a real-looking PR without a network. Origin is
`git@github.com:<repo>.git` — what both the host's configured-URL read and `git remote get-url` see — with
`core.sshCommand` pointing at the fake-bin `github-ssh` (`ssh.variant simple`), which serves upload-pack /
receive-pack from a local bare repo, so pushes, fetches, and remote-branch deletion run for real. An
`insteadOf` rewrite cannot stand in: `get-url` expands it, and the host's review lookup would then see a
local path and never find a PR. The lane's fake **`gh`** (`fixtures/fakeGh.ts`, launched by a generated
fake-bin shim under the runner's bun, since the host PATH has none) answers `pr list|view` and `repo view`
from a test-written scenario file, applies `pr ready|merge|reopen` to it, and logs every argv so a spec
asserts the exact mutations. `api graphql` answers the pull-request completion's two queries from the
same scenario: a `search(...)` honours `is:open`, `review-requested:@me`, `author:@me` (the scenario's
`viewer`, default `me`), `author:<login>`, `draft:false` and title words, sorted by `updatedAt`, paged by
the query's `first:` with the offset as cursor; aliased `p<N>: pullRequest(...)` fields return sizes. `pr
view <n>` answers in any state; rows carry `title`, `author` (a login, projected as `{ login }`), size and
`updatedAt` with defaults. `review-pull-request.spec.ts` points the lane fixture repository's own
`origin` at that seam (the reset removes it again), so the completion and the review workspace's
`origin/main` base resolve without a network; signed out, the lane shows the failed-with-Retry state,
because `THINKRAIL_GH_OFFLINE` makes the host's gh setup probe answer `null`. The host keeps successful
pull-request answers for 60 s per repository slug, and a scenario's own success fills that cache, so a
spec that must see a fresh failure names a repository unique to the run (a timestamp and the repeat
index); a spec that changes the remembered filter forgets it again in `finally` over the wire. Without a scenario it fails like an unauthenticated gh, so every other spec
keeps the gh-less behaviour; `THINKRAIL_GH_OFFLINE` still keeps `pr.open` on the compare hand-off. The reset
deletes the scenario and log and unsets the ssh config. The host caches repository merge settings per origin
URL for the whole run, so a spec that sets its own repository settings names its own repository.

`pr-refresh.live.spec.ts` (`@agent`) uses that same isolated GitHub seam: a real agent runs a single
`gh pr merge` against the fake provider, which changes no worktree file. The topbar must show the merged
PR after the turn settles without another focus event or ship action. Host unit probes cover the
Default workspace's periodic pass, cached misses, coalesced settlements, branch switches, and failures;
the live probe qualifies the agent-to-topbar path, not a real GitHub mutation.

**Installed extensions** (`installed-extensions.spec.ts`, `extension-browse.spec.ts`) run the real published
sample, `extension-examples/palette`, never npm or thinkrail.ai.
- **Built before the host.** `bun run build:e2e` builds the web app and the sample (the SDK first, through
  turbo's `^build`); `run.ts` runs `build:extension-fixtures` instead when `THINKRAIL_E2E_SKIP_BUILD` says
  the web is already built (CI builds only the web), `run-full.ts` and the agent plan use `build:e2e`, and the
  binary and desktop runners build the fixtures before Playwright. Turbo caches it, so a repeat costs about
  a second.
- **Folder installs.** The sample installs from its repository folder (loaded in place, never modified);
  failure-path fixtures (`fixtures/extensions/{incompatible,broken-server,throwing-card}`: an API 2.0
  manifest whose server half would leave a marker file, a server half that throws at load, and a UI-only
  extension with a throwing and a working card) are copied into the lane's `extension-fixtures/` per test.
  `fixtures/installedExtensions.ts` declares them by writing the lane's `extensions.json` — the agent
  skill's path — and polls `extension.list` until the host reconciled; the dialog specs use the real
  install dialog, reached as a user does (`openInstallFromLink`: Add extension → Discover → **Install from
  a link…**), and return to the Installed tab (`openInstalledTab`) to find the new row. `resetState()` empties a non-empty `extensions.json`, and the specs' `afterEach`
  also clears the palette's switch and setting, so no installed extension outlives its test.
- **The catalog is a lane file.** Every host gets `THINKRAIL_EXTENSION_CATALOG_URL` = the lane's
  `extension-catalog.json` as a `file:` URL, read even though the suite's hosts run with `PI_OFFLINE`. A spec
  writes the file (or deletes it — the unreachable state) and forces one `extensions.browse` read, so the
  host's cached copy matches before the page asks. Install from Discover confirms `npm:<name>` and, offline,
  ends at the dialog's failure step; the install itself is proven by the folder specs.
- **Live.** `extension-palette.live.spec.ts` (`@agent`) declares the sample before the chat exists (a reset
  empties `extensions.json`), asks the agent for a `color_palette` call and asserts the rendered swatches.

**Voice input** (`voice-input.spec.ts`) never reaches NVIDIA's servers or a microphone.
- Every host gets `THINKRAIL_SPEECH_MANIFEST` pointing at a run-specific manifest in the lane's
  `speech-fixture/` directory, which global setup writes (`fixtures/speech.ts`). The runner creates
  `THINKRAIL_E2E_SPEECH_RUN_ID` once and its child processes inherit it, so config, global setup and
  workers agree on the file while each lane keeps its own directory:
  - The runtime archive is a `file://` tar.gz holding a `nemo-speech` shell wrapper that runs the repo's
    `packages/server/src/speech/fakeNemoSpeech.ts` under the runner's bun. Every 160 ms of audio becomes
    the next word of a scripted sentence.
  - The multilingual model is a few-KB `file://` blob.
  - The English model is served over HTTP from the spec itself on the lane's `E2E_SPEECH_PORT`
    (base + 6), a few bytes at a time, so an install can be caught and cancelled.
- Chromium runs with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`, so the fake
  device's tone streams real PCM frames.
- The host boots before this run's manifest exists (see below) and logs one unreadable-manifest
  warning. Its first speech request then reads the seeded manifest. A run never reuses the previous
  run's manifest name: after an interrupted run, caching that old manifest before global setup
  regenerates the archive would compare the new bytes against the old length and checksum.
- The spec is serial and skipped on Windows, where the wrapper is a POSIX shell script.
- `voice-field-writers.spec.ts` bundles `apps/web/src/speech/field.ts` through
  `fixtures/speechFieldsEntry.ts` (with `bun build --format=iife`) into a bare page, and drives the
  writers directly in Chromium.
  - It pins contenteditable spacing after a typed trailing space, at a new line and between words.
  - It pins the textarea's input event and Enter hold, and the eligibility exclusions.
- `voice-input-blocked.spec.ts` stubs `getUserMedia` with a `NotAllowedError` in an init script. It
  pins the blocked state (enabled, tooltip naming where to allow access) and a retry once access
  returns. Headless Chromium without the fake-UI flag does not deny reliably.
- **Opt-in real engine.** `voice-input.real.spec.ts` runs only with `THINKRAIL_E2E_REAL_SPEECH=1`, which
  also keeps the fixture manifest off the host: `THINKRAIL_E2E_REAL_SPEECH=1 bun run e2e
  e2e/voice-input.real.spec.ts`.
  - It downloads NVIDIA's pinned runtime and the 742 MB model, checked against their SHA-256.
  - Chromium loops `fixtures/speech-audio/dictation.wav` (a 5 s, 16 kHz synthesized sentence) as the
    microphone, and the test asserts that the real transcript reaches the draft.
  - It is never part of `e2e` or `e2e:full`: a run spends a 750 MB download and about 5 minutes.
    `e2e:full`'s no-agent phase clears the variable. With it set, the fake-engine `voice-input.spec.ts`
    skips itself, because its host would have no fixture manifest.

Playwright starts the host (`webServer`) before `globalSetup`, so global setup clears the lane's folder
while a live host writes its logs there; it removes the dir with `removeTree`, which retries the resulting
`ENOTEMPTY` instead of failing the lane.

`terminals.spec.ts` selects real shell output with the mouse and reads Chromium's clipboard after
mouseup. Copy-on-select stays off by default; enabling it through Settings (a client-local preference, so
the test resets it through the row's Reset) applies to the already-open terminal without remounting it. A held drag outlasts the 150 ms settling interval without changing the
clipboard, then writes exactly the selected text on release; the off case keeps the prior clipboard.
These probes preserve the existing explicit copy/paste chord and SIGINT coverage and make no agent calls.

Terminal specs run the runner's real shell, which may drop input typed before its line editor is up: zsh
discards typeahead while it starts and after an interrupt. `runInTerminal` therefore waits until the screen's
last non-empty row ends in a prompt character (`$`, `%`, `#` or `>`, `waitShellPrompt`), so a command is
not sent into a starting or interrupted shell. The wait is bounded (3 s) and then types anyway. A screen
can legitimately show no prompt: the attach-replay spec drops the socket, and bash's first prompt goes
with it. Such a shell is long ready by then.

The shared fixtures wait on slow host steps for longer than Playwright's 5 s default. `openFixtureProject`
waits for the project row and the default workspace row, and `createWorkspaceViaDialog` for the new chat tab,
up to 15 s each (`SLOW_HOST_STEP_MS`). Opening a project creates the default workspace with synchronous git
calls and fsync'd saves before `workspace.list` answers with per-row diff stats, and a new workspace's chat
tab waits for the worktree checkout and the pi session start. On a loaded CI runner, where WebKit specs run
last in each lane, those replies passed 5 s often enough to be the suite's most common flake. They arrive;
nothing is lost. `revealWorkbenchTool` repeats its read-then-click until the rail control reads pressed,
because the app may reveal a tool itself between the read and the click (Review once the active diff gains
its first comment, 250 ms after the last click), and the stale click would then hide it again.

Each lane has one disposable folder (`E2E_LANE_DIR`) with the host's data dir as `data/` inside it, beside
the fixture repositories: the host refuses a project inside its own data dir.

Every concurrent lane derives a distinct data dir, HOME, pi-agent dir, fixture repository, binary cache,
desktop cache/state plus ready/control files, Playwright transform cache, restart artifacts,
picker/editor/provider control files, host/restart/binary/desktop ports, and Central fixture artifacts. The
transform cache is lane-local because Playwright's shared cache assumes a single runner process; sharing it
lets a cold shard consume another shard's partially written transform. Every host (source, binary, desktop,
and the restart spec's own) receives `SHELL` pointing at the lane's fixture `login-shell` next to the
Central/editor stubs: `resolveShellEnv()` always probes the login shell at boot and merges its PATH in, so the
fixture answers the probe (recognized by shared's `LOGIN_ENV_MARKER`) with that marker and the same hermetic
PATH the host was given, and otherwise execs the runner's real shell, keeping terminal specs on a genuine
shell. Without it the probe would merge developer-machine directories into the hermetic PATH (and import the
developer's login environment) and a spec could reach a real `air`, `pi`, or editor. (The `.bun/bin` directory name is historical: it once marked the PATH as complete to a short-circuit
that no longer exists.) Folder selection comes from one picker control file across the source,
binary, and desktop hosts: plain content returns a path and an `error:<message>` directive forces a
platform-independent failure. The source host also receives empty `DISPLAY` and `WAYLAND_DISPLAY`, so a
broken control cannot reach a developer's Linux display; native Linux preflight stays unit-covered. Port
allocation remains stable and collision-safe across
worktrees: the registry claim distinguishes
a lane's logical key while checking staleness against the real worktree path. Legacy plain-path claims are
still valid.

Cross-window placement probes wait for the peer's initial chat hydration before changing its layout;
creating a terminal can legitimately supersede an in-flight passive restore, which is not placement leakage.

A tab-drag probe that commits a drop releases only once its destination reports `data-drop-active="true"`:
dnd-kit drops on the `over` target its renders committed after the last processed move, not at the release
point, so a release that outruns the final move's render lands on the previous position's target — often
none, a silent no-op.

Different worktrees may run concurrently. Two complete E2E invocations in one worktree remain sequential;
the lane ids are deliberately stable across runs so interrupted state is reclaimed rather than leaked.
No path may fall back to `~/.thinkrail`, the developer's HOME/config trees, or the real pi agent dir. The
explicit agent-mode setup is the narrow exception: it reads one known global Central artifact into the
lane-owned copy, never runs from or writes to the source, and removes the copy on setup failure or teardown.
A sandboxed home is handed to every host as **both `HOME` and `USERPROFILE`**: `homedir()` — pi's own home
resolution — reads `USERPROFILE` on Windows and ignores `HOME`, so `HOME` alone would silently leak a
Windows lane into the real profile (see `module-shared`). Every spawner — the Playwright web server, the
artifact and live-restart hosts, the workflow harness, and the artifact probes — takes that home through
`@thinkrail/shared/toolHomes`' `toolHomeEnv`, so each agent tool's config home (what account detection reads)
lands in the sandbox and a new detection source is pinned everywhere at once.

## Boundary

- **Owns:** browser scenarios and fixtures under `e2e/`, their Playwright configuration/runner entrypoints,
  isolation and port-allocation rules, report orchestration, and the public `e2e*` package commands.
  `e2e/fixtures/git.ts` is the one place specs shell out to `git` (`git`, `gitQuiet`, `gitText`, `gitAs`,
  `commitFile`); `gitAs`/`commitFile` pin a throwaway e2e identity so a seeded commit's authorship never
  depends on the developer machine's real git config. `e2e/fixtures/pierre.ts` is the one place specs
  touch `@pierre/diffs`' DOM and worker (`pierreLines`, `pierreLineNumber`, `pierreLineLayout`, `selectPierreLine`,
  `pierreCollapsedContext`, `pierreDeletionsSide`, `holdPierreWorkers`): a Pierre release that renames
  `data-line`, `data-column-number`, `data-unmodified-lines` or `data-deletions` is a one-file repair, and no spec
  encodes how a line is selected. A probe that reveals a line inside a Pierre surface holds the worker script
  (`holdPierreWorkers`) until the reveal is requested: a loaded runner lays the rows out only after the
  reveal, so the line must still come into view then. `e2e/phone-review.spec.ts` is the phone-class gate for the review
  surface — Pierre file rendering, unified-only diffs, tap-to-comment and inline placement at
  `PHONE_VIEWPORT` — reached through the desktop shell: open at desktop width, then resize and hide the
  auxiliary stacks. Its pages have a fine pointer, which keeps the desktop shell at any width.
  `e2e/mobile-shell.spec.ts` is the gate for the mobile shell itself ([[submodule-web-shell-mobile]]): a
  393×852 touch context (`hasTouch`, `isMobile`, so the coarse pointer selects it) opens the fixture project
  from the Projects tree, seeds a waiting questionnaire and a changed file, taps the Default workspace into
  its chat, opens the Changes chip's review and goes back, survives a reload on the chat route, and finds the
  chat in the Inbox with its badge; another opens the Resources screen from the chat's `⋯` menu and from the
  Resources card's Open all, over a faked running command; the last pins that the host serves the manifest (its icons as PNG),
  `/sw.js`, and that the worker registers and activates.
  `e2e/mobile-chat-return.spec.ts` leaves a running phone chat for Files and comes back in mid-run, against a
  local model server whose replies the test holds: a question asked meanwhile is on screen, also in a
  chat the phone loaded but never showed, and work finished meanwhile shows once while the live reply streams on.
  `e2e/share.spec.ts` is the shared-chat gate (§ Share).
  `e2e/remote-control.spec.ts` is the phone's Web Push and Remote control gate (§ Phone: Web Push and
  Remote control).
  `e2e/no-webassembly.spec.ts` launches Chromium with `--js-flags=--jitless`, which removes
  `WebAssembly` from the page and its workers alike, and pins that a diff, a phone-class code file, Monaco
  and a chat fence still show their source as plain text. Source-diff wrapping probes cover the native Pierre
  layout in split and unified views, persistence across reload and the Changes scope toolbar, capability
  gating for rich renderers, and the WASM-free fallback's preserved source markers and bounded DOM.
- **Consumes:** the built web artifact, the host's public boot/wire behavior, sanctioned server test-fixture
  exports, the desktop's clipboard reader (`apps/desktop/src/nativeClipboard.ts`, with a fake helper spawner), CLI binary, the locator, ready-document poller and `within` deadline from [[module-artifact-tests]], shared
  retrying teardown helper, git, Chromium, and Playwright. Standalone native/installer smoke and shared
  artifact probes are owned by that test workspace, outside Playwright discovery.
- **Forbidden:** fake application backends, provider fakes in production boot paths, browser imports into
  product modules, default/no-agent tests depending on developer state, agent tests reading anything beyond
  the explicitly authorized Central artifact, or parallel workers sharing one mutable host.

## Verification policy

`e2e/tsconfig.json` type-checks every `e2e/` TypeScript file as part of root `typecheck:root`. Its
`exclude` list is a shrinking to-do of files with known type errors; fix a file and drop it from the list
rather than adding new entries.

During iteration, run the affected specs and use Playwright's last-failed mode. Flake repairs replace
irrelevant expensive setup with equivalent fixture state and wait for observable readiness; blanket retries,
arbitrary sleeps, and assertion weakening are not synchronization policy. A race guard forces the hazardous
interleaving (held animation frames, a held reply) rather than sampling it in a CPU-throttled loop, whose cost
scales with runner speed and outgrows the test budget on CI. An assertion that something happens without a
settle wait freezes the page clock (`page.clock.pauseAt`) before the gesture, so a regressed timer can never
fire, instead of racing a wall-clock `timeout`; `page.clock.runFor` then plays a settle window out
deterministically. Managed-tree signal coverage judges graceful cleanup only after the runner exits — exit
follows the force phase, so a cleanup marker present then was written before the SIGKILL — and its fixtures
publish markers by atomic rename. The grace runs from forwarding, after the descendant `ps` snapshot; a window
timed from the test's own signal would charge the snapshot's latency to the grace. Live-provider completion waits on
the session's streaming state after response evidence appears; the optional rendered `Done` row is not a
terminal-state contract. Scenarios whose subject is a client-side send transformation assert the exact
outgoing `session.prompt` frame rather than treating a
mounted optimistic transcript row as delivery evidence: a fast provider rejection can add a taller error,
scroll to the latest row, and legitimately virtualize the preceding user row. Chat-order coverage seeds
multi-round transcripts and asserts both latest edges, their physical **Latest** destinations, host-qualified
browser-local persistence, and cross-browser isolation without involving a provider. Hydrated-history
coverage seeds one canonical giant Markdown block and drives real coarse wheel input so initial virtual
geometry cannot clamp before the row mounts. Chat-title coverage uses persisted Pi transcripts to prove the
native `/name` path, open-tab and closed-history inline rename paths, keyboard focus recovery, bounded
long-history scrolling, and reload durability without involving a provider. First-prompt label coverage
(`chat-title-fallback.spec.ts`) seeds unnamed transcripts to pin the host-projected label on the tab strip,
Recently closed and the search palette's chat rows (`data-title-source="prompt"`, full line as tooltip,
word-boundary cut, found by words past the cut), an inline rename that starts from the empty real title and replaces the label, and the instant label
from the optimistic first send; it cannot persist a sent prompt without a provider, so the live path's
durability is the server unit test's. Palette name coverage (`search-palette.spec.ts`) seeds a named chat in
a workspace the page never opened, finds it by a word only its title holds, renames it from a second wire
client while the palette stays open, and pins that the page sent no `session.list` for either. Its preview-cap scenario grows `notes.txt` only once
the palette's host search has settled (no group indexing or refreshing): a re-ask stats the grown file and
switches the pane to too large without reading it, so the refused refresh would never be asked. Find in Files coverage (`find-in-files.spec.ts`) writes its probe
files into the fixture repository as an untracked folder removed after every test — a binary with NUL
bytes so `git grep -I` skips it, and a file past the host's line limit — and pins the chord, grouping
and counts, the Monaco preview and the open-at-line selection overlay, the restored window, smart-case
and the `Aa` / `W` toggles, the limit banner, the Project Home scope entering the Default workspace, the
palette command, double Shift staying inert over the window, the window staying inside a short and a
narrow window (`expectDialogContained`), and the older-host notice with no `search.text` frame on the
wire. Open-in-browser coverage (`open-in-browser.spec.ts`) writes a page and its sibling stylesheet into the
fixture repository and pins the visualize card's action opening a new page at `/view/~<token>/<workspace>/<path>` whose
sibling sheet applies, whose inline script runs and whose `fetch` to the host is blocked, whose token reads
nothing outside the page's folder, the Files tree menu
offering it for an HTML file and not for Markdown, and the file tab's toolbar carrying it — for an `.xhtml`
file too, whose single renderer would otherwise hide the toolbar. Visualize coverage
(`visualize.spec.ts`) independently seeds short historical tool-call/result transcripts through the
sanctioned session fixture before workspace entry. It pins completed/default-expanded diagrams,
inline zoom without viewport growth, fullscreen SVG growth, pan/reset/Escape and claimed WebKit pinch gestures, exact comparison pros/cons
and recommendation, and assistant mermaid fences alongside tool diagrams re-rendering to the host's
`--container-elevated-bg` after selecting a discovered opposite appearance in real settings. Malformed
source is seeded as a successful historical tool result (`isError: false`) so both tool and chat exercise
the renderer's plain-source fallback, not the tool-error branch. File previews write mockups into the shared
fixture repository (removed in `finally`) and pin the HTML renderer in the card, the before/after 2-up diff,
a region comment's Send carrying the card's chat `sessionId` over the wire, HTML design-width scaling and the
width switch, full screen, Open in tab, and a before/after opened as a comparison diff tab (mockups
interactive with scripts only, Preview switching to static frames with same-origin access only, swipe
available) that survives a reload. A huge comparison opts in through Show diff anyway while an unrelated file changes every 400 ms (each
write its own watcher frame, past the 300 ms quiet flush), so updates keep landing inside the expensive first
mount. These regressions need no provider,
prompt submission, route mock, or screenshot. `extension-editor.spec.ts` installs a real pi command package
and exercises composer replacement, paste and a `custom()` command that catches
`EXTENSION_UI_UNSUPPORTED`, asks through the supported input dialog, and writes the answer into its
composer. Cancelling that fallback leaves a draft typed while the dialog was open untouched; these
commands make no provider request. Markdown Mermaid coverage (`markdown-mermaid.spec.ts`) also
pins a small diagram's natural height with only its corner fullscreen button, the tall-diagram cap at two
window heights with its toolbar, zoom/pan inside that fixed viewport, ordinary wheel scrolling of the
surrounding Markdown, and the retained fullscreen path.
Extension on/off coverage (`extensions-settings.spec.ts`) drives the
real Settings → Extensions switch of every shipped extension (`visualize`, `ask-user-question`,
`web-access`, and the web-only `hint-mode` row the host catalog lacks) through `settings.update`, proves it
survives a reload, and seeds a historical `visualize` call that must still render
its diagram and an answered `ask_user_question` call that must still render its record while the extension is
off; each test restores every switch in `afterEach` because the shard shares one host. Insights
coverage (`session-insights.spec.ts`) seeds transcripts with recorded provider/model/usage, failing tool
results, a $0 model and subagents whose child transcripts sit in the host's delegation folder, enters the
Default workspace and waits for its auto-restored chat (a tab activated after the hub opened would hide
it) before driving the hub, the one *Insights* tab per workspace, through its navigation (`hub-nav-*`: the
project views, *Open sessions* with the shown one's sections nested, *Comparisons*). The tests cover: the
project Overview the hub lands on — recent sessions and the 30-day usage at once (its figure's tooltip
naming the start day), the four digest cards' "Loading… N of M sessions" and then their content, each
card's link to its view, a finding's *Show sessions* and a recent row opening the session, and an empty
project's *Show all projects*; Sessions with pi's figures and their provenance (tooltips, outside-subagent
spend, the all-projects grouping, whole columns in the 1920×1080 layout the hub opens in, *Open chat*); the
disabled placeholder and re-enabling through *Open Settings*; the entry points — the chat header's
*Insights* link, the chat tab menu's, a Chats row's and a closed chat's *Open in Insights* adding the chat's
session to the same hub tab, never a second one, the rail icon after the tools in the rail's top group (not
its footer), `⌃⌥I` (asserted as the page's platform writes it) and the palette, and none of them while the
extension is off; the findings count as a footnote on the rail icon and the chat link (the tab menu's item
plain) — none before the hub has read the project (every `findings.count` answer zero with no time), What
to do's count with " · N findings to look at" in their names after, one less right after *Hide*, kept across a reload without
the hub and, after Insights is switched off and on, from the remembered tally (`remembered: true` on the
wire), never for a chat without a project; a session's trace, call details (with the trace's `z` zoom leaving plain `F` to hint mode) and
*Open in chat* landing on the row that holds the call; a failed call folded into a repeat (the command
passed, then failed) shown for a search jump to it and for the Errors filter; turn cards and the actor
timeline; subagent waves, the plan and skill bands and errors as recovery chains (with a
retry key rebound through `settings.update` acting in the trace and shown in its legend, reset in
`afterEach`); context and cache — reached through the Overview's Context link, which reveals the context
half once, a return to the section opening at its top —, cost and files; statistics (What to do, usage by
day, hotspots); Patterns, a slice comparison and a step-aligned diff of two sessions; faceted search
opening a session at a hit; labels with exports of a masked page, a Chrome trace and a fixture into
Artifacts; the navigation's items, What to do's badge, and the hub keeping its open
sessions, route, section and selection across a tab switch and a reload; *Compare with…* and ticks adding
a comparison; *Open in new tab* moving a session or comparison into its own "Insights: …" tab whose
*Insights* crumb leads back; × and *Close all*; and the navigation as a menu in a narrow (700 px) window.
The fixture writer records `durationMs` so the spans are pi's. The app reset leaves the delegation folder
and the extension's data folder (`<data>/extensions/session-insights/`) alone, so the spec removes the
delegation folders it wrote, and before each test switches the extension off over the host wire (the
launched host's port from `baseURL`, as binary and desktop runs listen elsewhere), clears the data folder
and switches it back on: the next query builds a fresh table, so no index, digest or remembered
tally of an earlier test counts in this one (a stale index once answered a later test's badge with a warm
count). Every test opens the hub through one `openHub(page)` (the palette, landing on the Overview), and
those reading the list through `openInsightsPanel(page, { rows })`, which refreshes (`fresh: true`) until
the index is ready and the list holds exactly that test's sessions. The host reads the small fixtures
within its first answer's budget, so the Overview test routes the page's wire (`routeInsightsWire`, which
also records the `findings.count` answers) and, until it lets the host's answers through, turns a complete
`project.overview` answer into a still-reading one (no heavy part, one session short). Its shots under
`e2e/screenshots/session-insights*/` are review evidence only.
Agent naming (`agent-naming.live.spec.ts`) covers the first name/branch move and the published-branch
guard: push an unnamed workspace to a disposable local bare remote, let the real agent name it, and
assert the tool's kept-branch verdict, persisted label, live sidebar and unchanged upstream. No external
Git remote is contacted; the agent phase still requires the ordinary live-provider qualification.
The adaptive-layout cases in `changes-review.spec.ts` and `visualize.spec.ts` keep the displayed
source diff and its Split/Inline control aligned across narrow and wide panes, a code-size change,
Stacked/One-file review switches, and remounts of individual git and two-file comparison tabs. A manual
choice remains local to its tab; another tab continues adapting. Their screenshots are review evidence.
Cases that assert split-side anchors, cursor rows or both long-line columns explicitly choose Split
before interacting with those columns. The large-rewrite case chooses Inline and scrolls across its
equal-sized deletion and addition blocks to verify the first added line enters the viewport while
the diff stays virtualized; it retains the expensive-diff notice and explicit Show anyway step.
`environment-settings.spec.ts` drives Settings →
Environment through rejected and accepted saves and a reload; the host was launched with
`PI_CODING_AGENT_DIR`, so it also proves the launch value stays in use and is reported as set at launch. It
clears the stored record in `afterEach` so no later restart-based spec boots with it. The provider-backed counterpart in
`visualize.live.spec.ts` runs first: with the extension off the agent is never offered `visualize`, and the
existing diagram/comparison tests that follow re-prove the restored tool in the same chat; a last test
asks for a before/after UI proposal without naming the tool and expects mockup files under
`.thinkrail/context/mockups/` shown as a rendered diff, which pins the tool's prompt guideline. MCP tool-card coverage
(`mcp-tool-cards.spec.ts`) seeds historical `mcp__*`, resource and `tool_search` results the same way and pins
the single shared image strip, the collapsed JSON tree, Full output through the real `mcp.readOutput`
(a recorded file and an expired one), Sign in deep links into Settings › MCP servers or Providers according
to pi's reported authentication kind (provider identity remains visible), and the raw-text fallback for a truncated listing; its element shots under `e2e/screenshots/mcp-tool-cards/` are review evidence
only. Questionnaire coverage uses canonical persisted tool-call/ack fixtures (submitting one exercises the
restart-repaired response path) to pin six-question rounds beyond four, the docked sheet (stub in the
transcript, pinned controls around a scrolling body under the 70% cap, restored page, collapse kept across
a chat switch, stub expand-and-focus, the
receipt left in the transcript after answering, the cap following *Question panel height*), coarse-pointer
focus, tabs/question/footer at one y across paging and choosing, notes and Other growing in
place under a height that never shrinks, Discuss marking/cancelling/sending (asserted in the session file),
the receipt's fold, per-question Options and remembered manual fold, and the keyboard model (arrows only
move, Enter picks, Space opens a note, `d` discusses, fields park on their own row, the platform chord
submits or nudges), and an open note closing on a background press or on focus leaving the card without
stealing the press aimed at a row or Add note below it (`ask-user-question.spec.ts`). `ask-previews.spec.ts` writes mockups
into the fixture repository (removed in `finally`) and pins the question preview and the option pane (HTML,
before/after, mermaid, none) at one card height, full-screen keys that never page or skip, a file removed
under its preview, the picked file's path in the persisted answer, and the compare overlay (flip and jump
keys, Current never choosable, Choose and Enter picking and closing it onto the chosen row in One at a time,
Side by side and All, a side-by-side pair whose two frames keep one `scrollTop`
in 2-up and swipe even though the mockups ask for smooth scrolling, All at 1400×900 clipping no HTML frame below its pane and opening a pane alone, keys still working after a
pane title removed the focused control, the receipt's read-only reopen),
and an interactive mockup (`sandbox="allow-scripts"`, its button changes its own page, `fetch`, a
WebSocket to the host and `RTCPeerConnection` all blocked, leaving its page replaced by the notice until
Reload — also when it replaces itself while still loading after forging a tokenless `loaded`, and a
`data:` document it replaces itself with running none of its scripts; the pair above
syncs through the message bridge, read through Playwright's frame API since the frames are opaque);
`plan-ask.spec.ts` adds the same file
preview on the plan page and its live slot taking Esc and a click answer. `ask-keyboard.spec.ts` pins the
card's keyboard pass: F6 and Mod+1 landing on the current option while Mod+L keeps the composer, Shift+Tab
from the composer, Esc back with the question docked, a click answer parking on the receipt without a ring
and a keyboard one in the composer, a question arriving (its seeded session reported idle, then waiting,
through a routed wire, idle from before the workspace is entered: its auto-open would otherwise show the
question waiting and spend that chat mount's one claim) that takes focus from a walked transcript item,
a Tab-focused button, an empty
composer (also after Mod+L, and after a Mod+L that won over an earlier waiting call the wire names) or a
button the mouse focused (Chromium only: WebKit never focuses a clicked button, and every WebKit
`openRound` covers its History-button case), and that announces "F6 to answer" over a typed draft, whose
Esc then goes to the question and back; Esc on a walked message or the parked feed going to the question;
the Mod+L remount race, and a Mod+L question that does not claim again after a tab walk away and back;
the Esc ladder from a Files row to the question; `i` into an HTML frame and Tab back, `c` into compare and Esc back, the collapsed
chords, Skip in the ↓ ring and ←/→ on the footer, arrows, Home/End, a parked note and the footer keys
scrolling a tall docked question's body just enough to show the focused control while the transcript and
the dock stay put, an 8-question card in a narrow dock keeping the open question's tab fully in its strip
on every page change and after a remount while the transcript and page stay put, → past the last question
(option, last tab, card, single question) focusing Submit or asking for a choice, a rebound `d` and a Discuss rebound onto a Mod chord
(over the host wire), a Russian-layout `d` and the card's Settings → Keyboard section; `fixtures/ask.ts` seeds the pending questions for the three card specs.
These four specs, `settings-keyboard.spec.ts` (Settings' tab stops and its Esc hold, which overrides
`defaultPrevented` for Radix alone), `settings-search.spec.ts`, `settings-tree.spec.ts` (the keys-only
reachability walk), `panel-sections.spec.ts` (Tab reaches the Projects panel's section headers) and
`keyboard-toolbars.spec.ts` (the header toolbars' one Tab stop) also
run in a **`webkit` Playwright project**: the macOS desktop
is the system WKWebView, whose Tab skips buttons without an explicit `tabindex` (the regression this lane
exists for). CI installs WebKit with the system libraries it links, not its media plugins (`.github/SPEC.md`);
Linux WebKit may not reproduce the macOS Tab rule,
so the card's markup guard (every control an explicit tab stop) is the platform-independent net. A development
host without WebKit's system libraries runs the lane in the matching
`mcr.microsoft.com/playwright:v<version>-noble` image with the worktree mounted at its own path, a Linux `bun`
release binary, `--network host` (the container's `localhost` resolves to `::1` first, which the wire fixture
cannot reach) and a prebuilt web bundle (`THINKRAIL_E2E_SKIP_BUILD=1`). All of this
runs without provider variability; desktop package tests separately pin the stable
backend-profile/window adapter required across dynamic-port restarts. Streaming-band coverage remains
`@agent` because only Pi's real row growth exercises that lifecycle. Stream-mount coverage injects
synthetic `pi.event` frames into the page wire (`fixtures/streamReplay.ts`) under CPU throttling to prove
a working chat stays shown when it mounts; it is not evidence of provider behavior. Stream-pin coverage
replays a long markdown answer the same way and samples geometry in a `ResizeObserver` registered after the
app's, so it reads what paints: once the edge reaches the pin line at the viewport bottom, every sample keeps it within 2 px and
`scrollTop` never moves back by more than 1 px (a sub-pixel content shrink can clamp it by one).
Its upward-reading case wheels toward history through a long transcript while the answer streams and
samples one `MessageChannel` turn after each frame, i.e. after paint. No sample may move visible
content toward the latest edge, and the content must move by the reader's notches. This is the guard
for the Virtuoso compensation patch ([[submodule-web-chat]]). A second case dispatches an untrusted wheel
while pinned. In Chromium it scrolls nothing, standing in for a notch that WebKit's async scrolling lost
to a pin write. A real notch 400 ms later must then move the content by exactly its delta and detach,
without the pin catching up first. WebKit performs a default scroll for an untrusted wheel, so this case
cannot model the loss there. Frame cases wheel over a visualize HTML mockup until the frame's own scroll
is exhausted, in both its interactive view (provenance from the bridge) and its static view (provenance
from hover). The chained notches must then detach the following reader and move the transcript up. A
mockup whose script keeps moving focus to a far input must leave the reader following, its view never
moving back.
Before handoff, every app-affecting change runs the complete `bun run e2e` no-agent gate. Artifact-only
regressions remain covered by `e2e:binary`, `e2e:desktop`, and their shared host probe: a synthetic
opaque external extension loads with no `pi` executable on `PATH` for default and custom
`PI_CODING_AGENT_DIR`; desktop additionally proves its staged `.ts` PI runtime and physical resources.
Real Central acceptance remains explicitly authorized and isolated: the dedicated `@agent` suite stages
the opaque artifact, validates the exact model, and proves a real turn rather than accepting another
provider or a fake agent.

A file the host rewrites in place (pi's `settings.json`) is read once, after the UI state that the host's
reply settles: a read overlapping the rewrite returns the old bytes followed by the new file's tail, and
`expect.poll` rethrows that parse error instead of polling again. When no UI state marks the write, the poll
parses through a helper that treats a torn read as "not yet".
