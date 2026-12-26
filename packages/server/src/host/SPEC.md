---
id: submodule-server-host
type: submodule-design
status: active
title: host — the browser↔host wire
parent: module-server
depends-on: [module-contracts, module-channel]
tags: [host, public-surface-checked]
references: [submodule-server-tls, submodule-web-access, remote-access, submodule-server-relay, submodule-server-push]
---

## Responsibility

The wire and composition root: `Bun.serve` HTTP+WS, static SPA serving, the WS method→handler registry,
channel fan-out, and the process-boot wrapper both launchers share.

## Subagent catalog

`subagent.list` takes an optional `workspaceId`, never a caller cwd: the host resolves the registered
workspace and passes its worktree and `admissionContextFor(...).piResourceTrusted` to agent's metadata-only
`listSubagentCatalog`, so without a workspace or pi-resource trust only built-in and personal definitions
are read. Each read rediscovers files; there is no catalog state or push. `subagent.setEnabled` delegates
to settings' `setSubagentEnabled` ([[submodule-server-settings]]). The host injects
`getConfig().disabledSubagents` as agent's live per-name resolver and resets it on stop. Wire shape and
gate: [[module-contracts]].

## Chat attachments

`attachments.ts` writes the files a prompt attaches into `<worktree>/.thinkrail/context/attachments/`
(`ATTACHMENTS_DIR`), or `<dataDir>/attachments/` when no workspace is named (New Workspace, whose worktree
does not exist yet), and answers `ChatAttachmentResult`: the worktree-relative path, or the absolute one
under the data dir. Two doors, from `CHAT_ATTACHMENTS_PROTOCOL_VERSION`:

- **`PUT /attachments/<name>[?workspace=<id>]`** (`CHAT_ATTACHMENTS_ROUTE`), behind the
  `CHAT_ATTACHMENT_UPLOAD_HEADER` preflight guard, the fonts route's pattern: file bytes travel over HTTP,
  never the socket. 413 `too-large` past `CHAT_ATTACHMENT_MAX_BYTES` (checked on `Content-Length` and while
  streaming; a partial file is removed), 404 `unknown-workspace` (also a chat being deleted), 400
  `invalid-name`, 500 `unwritable`; any other method 405.
- **`attachments.copyLocal { workspaceId?, path }`** copies a local file a desktop paste named (a file
  manager's copied path, [[module-desktop]]) at send time. **Trust:** it reads any absolute path the host
  user can read, so it is an `execute` method ([[module-contracts]] § Method access): only a principal
  that may run commands reaches it, and such a principal already has the same reach through terminals and
  the agent's shell, so the door adds no capability. It refuses a
  relative path, anything but a regular file (opened `O_NONBLOCK` and checked on the open handle, so a FIFO
  or device swapped in cannot hang the host) and a file over the limit.

The folder is flat: a base name is flattened (no separators, Windows-reserved characters replaced, control
characters refused), cut to 250 UTF-8 bytes at a code point (the extension kept, at most 32 bytes), so the
largest suffix still fits the file system's 255-byte name limit, and a taken name becomes `name-2.ext`,
`name-3.ext`, … `name-1000.ext` through `O_CREAT | O_EXCL | O_NOFOLLOW`, so nothing is overwritten and a
symlink holding a name is skipped. `.thinkrail/context` is
seeded by shared's `seedArtifactsDir`; it and `attachments/` must be real directories (a symlink anywhere
below the worktree root is `unwritable`) whose real path stays inside the worktree. A workspace write
nudges `fsChanged`. Nothing cleans the folder: sent messages keep naming its files, and Artifacts shows them.

## Repeat hint

A chat without a project (`isChatWorkspace`) resolves to no save location: `authoring.targets`,
`skill.create` and `rule.append` offer and accept personal targets only there. `repeatHint.ts` composes the hint's leaves ([[submodule-server-history]], [[submodule-server-authoring]],
[[submodule-server-templates]]); the handlers resolve `workspaceId` → worktree or `projectId` → the
project's checkout first. `history.repeat` answers `null` while `repeatHints` is off; otherwise it reads
the index's `sessions()` (all of them for a person who reads the whole host, else only the chats that person may read, as `history.search`), the muted entries (`repeat-hints.json`) and, as covered bodies,
every template (global + that location) and every pi-native skill, then `findRepeat`. A match's hashed
shingles stay in a small in-memory map keyed by fingerprint, so `repeatHint.report` can mute a text by
similarity while only the fingerprint crosses the wire; `never` and the three saves mute (a host restart
between match and report degrades to the exact fingerprint). Each report is one `repeat_hint` event.
`skill.create`, `rule.append` and `template.save` with a `sessionId` end with agent's
`requestSessionReload`, so the saved command expands in that chat (`deferred` while it works). A
`reloaded` is then checked: the chat's `skill:<name>` / `<template>` command must point at the written
file (real paths compared), else `unavailable` — pi drops an untrusted project's skills and resolves a
name collision to another file, so a reload alone proves nothing. The
file is written first, so a reload that throws (a closed or unknown chat) is logged and answered as
`none`, never as a failed save — a retry would otherwise hit "already exists".

## Access

Every connection carries a principal ([[submodule-server-access]]): `ClientData.principal` for a wire
client, and the principal an HTTP request is served for. `fetch` picks it once per request, before anything else
(`accessAuth.ts` over [[submodule-server-people]]), answers the `/ws` and `/speech` upgrades itself and hands
every other request to `handle(request, url, { principal, address, cookies })`, which never reads a
credential. That first part is `route(incoming)` (`incoming.ts`'s `Incoming`: the request, the URL the browser
used, the rate-limit address, the guard, the TCP peer, the cookie names and an `upgrade` that hands a socket
to its handler), so a listener's `fetch` and a request the relay forwarded (§ Relay) are served by one path:

- **Owner credentials.** `?owner=<token>` or `Authorization: Bearer <token>` matching the owner token,
  or the `tr_owner_<port>` cookie naming a live owner session, make the request `LOCAL_OWNER`. A
  non-socket `GET` carrying `?owner=` is answered `302` to the same path and query without it
  (contracts' `sameOriginPath`, so a path like `//name` never leaves this origin; `Referrer-Policy: no-referrer`), and a valid token is **exchanged** for an in-memory owner session (the live one the browser already holds, else a new one)
  ([[submodule-server-people]]) set as `tr_owner_<port>=<session>; HttpOnly; SameSite=Strict; Path=/;
  Max-Age=<400 days>` (`Secure` over https): the launchers open their client with `?owner=` once, and
  neither the address bar nor any cookie ever holds the persistent token. The `/ws` and `/speech`
  upgrades keep the query, so a raw socket client authenticates with it.
- **Device sessions.** The `tr_session_<port>` cookie names a live session: the person principal with
  their grants, `personId` and `deviceId`.
- **Tailscale mode** (`requestAccess`, `tailnetIdentity.ts`), only while the setting is on and nothing
  above matched: a request whose TCP peer (`requestIP`, never a forwarded-for header) is a tailnet
  address is asked about through LocalAPI WhoIs, at most once per 30 s per peer IP (answers, failures
  included, are cached; at most 1024 IPs). A peer at one of this machine's own addresses
  (`networkInterfaces`) stays anonymous and is never asked about: WhoIs would name the machine's login, and
  any OS user's program here can connect from that address. With serve trust on, a loopback peer's `tailscale serve`
  headers name the login instead. Serve trust is a separate admin switch, because loopback is no
  credential ([[remote-access]] Decision 3): any local process, or another reverse proxy in front of the
  host, can send those headers to it. So a host running `behindProxy` never trusts them, whatever was stored:
  `requestAccess` ignores the setting, `access.setTailscale` refuses to turn it on, and `access.state` says
  `behindProxy` and shows it off. The login goes through [[submodule-server-people]]'s
  `attributeTailnet`; a person or join it added publishes `access.changed`, and an anonymous login's
  `waiting` reaches `whoami` as `tailnet`. A host with the mode off never asks LocalAPI; `createServer`'s
  `tailscale` option replaces the LocalAPI client (tests).
- **Otherwise** the request is `ANONYMOUS`.
- **Cookie names carry the port** the host listens on (`accessCookieNames(port)`, [[module-contracts]]),
  not the request's `Host` (the Vite dev proxy and a TLS proxy present other ports); through a relay, the
  port the relay gave this host (§ Relay), since every host on a relay shares its hostname. Cookies ignore ports,
  so every host on one hostname receives every such cookie; each reads only its own name, so two hosts
  never take or overwrite each other's sessions.
- **Residual risk: other services on the same hostname.** A browser sends `127.0.0.1`'s cookies to every
  port of `127.0.0.1`, so a local service on another port that the user browses — possibly another OS
  user's — receives the owner or device session cookie and can replay it to this host. What bounds it:
  the cookie is a session, not the owner token, so it dies with the host process, a token rotation
  (owner sessions) or a revocation (device sessions), and sign-out drops it with whatever it has open; and the launchers open
  `127.0.0.1`, never `localhost`, so the `localhost:<port>` dev servers most tools print never see it.
  Full isolation needs a hostname of its own per host (a `*.localhost` name per port); not done, because
  WebKit's resolution of `*.localhost` is not guaranteed. The desktop webview loads only the host's own
  origin and never navigates elsewhere ([[module-desktop]]), so desktop sessions are not exposed.

Then:

- **`/access/*`** (`accessRoutes.ts`) is public: `GET whoami` (`AccessWhoami`: host id, fingerprint, name,
  public key, the channel key and its binding (§ Channel), protocol version, the launcher's `publicUrls`,
  the request's principal summary, and a waiting tailnet login's `tailnet`), `GET challenge`, and `POST session`, `claim`, `join`, `join-status`, `sign-out` (which drops the owner
  session and every session of the device its cookies name, clears both cookies and closes the connections those sessions opened, once
  the answer is out) and `claim-link` (host admin only, else a plain
  403: a fresh claim token while the host has no owner person, `already-claimed` after, with the
  `linkFingerprint` its link carries) and
  `owner-link` (host admin only: `AccessOwnerLink`, a link that pairs one more device as the owner person —
  the claim while there is none, else an invite for the owner person without approval — which the desktop's
  SSH bootstrap mints with the owner token it read over SSH, and `thinkrail claim-link` on the host itself). JSON in and out with `Cache-Control: no-store`; every
  `POST` must carry `X-ThinkRail-Request: access` (`ACCESS_REQUEST_HEADER`, a non-simple header, the same
  CSRF rule as fonts and attachments) or is 403 `missing-header`, and a `POST` (any method but `GET` /
  `HEAD`) whose `Origin` is present but not its own `Host` is refused by the request guard first (§ Get
  right). A refusal is `{ error: AccessErrorCode }` with 400 / 401 / 403 / 404 / 409 / 410 / 413 / 429. A
  session answer, and no other, sets `tr_session_<port>` (`HttpOnly; SameSite=Strict; Path=/`, 14 days):
  a claim or join answer passes through a relay in the clear, and an installed client never needs a
  session ([[submodule-server-people]] § Flows). A
  body is read chunk by chunk from `req.body` and cancelled the moment it passes 16 KiB (413
  `too-large`), and refused before reading when `Content-Length` already says so: a chunked upload
  declares nothing. An anonymous address gets 30 requests a minute, 300 challenges, and 10 failed proofs
  (`invalid-proof`, `unknown-device`, `unknown-token`, `unknown-join`) a minute, after which the proof
  routes answer 429 until the window turns. Asking `whoami` is free and a `session` sign-in counts only when it
  fails: after a restart every open tab of everybody behind one address signs in again within a second, and
  that must not use up what stops guessing. Challenges have a budget of their own, well under what
  [[submodule-server-people]] keeps, so one address cannot push out another's. The other exemption is a **valid** `join-status` poll — a
  well-formed body naming a live pending join — which spends its join's own budget instead (40 a
  minute per join id; the page polls every 2 s), so a joiner behind a busy address still learns the
  outcome. Every other poll (malformed, missing the header, an unknown or decided join) spends the
  address's budget like any request, so polling cannot be used to probe or flood unmetered. A sign-in, a claim or a join calls `onChanged`, which publishes
  `access.changed` (a sign-in moves the device's last seen).
- **Socket admission:** an anonymous `/ws` or `/speech` upgrade is answered 401. `/ws` awaits a bounded
  recent-folder refresh before upgrading, so it resolves the principal **again after that await** (401
  if it is gone by then): a device revoked, a person re-roled or an owner token rotated meanwhile is
  refused or admitted with its new grants, never on what it held before. And `open()` (`ClientLifecycle.open`
  for a wire client, the `/speech` handler for voice input) closes at once, without registering it, a
  socket whose principal is no longer current (`isCurrentPrincipal`,
  [[submodule-server-people]]): a revocation between the upgrade and `open()` finds no registered client
  to close. The socket then keeps the principal it was admitted with for its whole life.
- **Wire:** each new request is checked by `access.authorize(principal, method, params, resourceLocator)`
  before `handleRequest`; a refusal answers `ACCESS_DENIED` at once, is never cached,
  and is not reported to Error Tracking. A request the replay cache already ran for the **same person** (its
  fingerprint starts with the principal's id) is answered with its own saved reply and not checked again:
  carrying it out may have taken away what the check looks for (a guest's answered dialog, a deleted chat).
  Another person under the same client key and request id is refused, never handed that reply.
- **HTTP and side sockets:** `fetch` asks `refusedRoute` (`accessGate.ts`) next. `routeAccess.ts` names
  what each route needs: `/files`, `/blob`, `/view` read the workspace in their path; `PUT /attachments`
  writes its `?workspace=` (or the host); `/images/<sessionId>/…` reads the chat in its path; fonts are read
  by any granted principal (`shared`) and uploaded at `admin`; `/extensions` are a `shared` read (a guest's
  page loads the extension halves that render its chat); `/speech` is a host-wide write; the static app, `/health`, `/access/*`,
  the `/ws` upgrade (past admission) and the `/channel` upgrade (its handshake admits, § Channel) are
  public (the wire is checked per request). A refusal is a plain 403.
- **Wire:** the `access.*` methods (`accessWire.ts` over [[submodule-server-people]]'s management) are
  host `admin` in `METHOD_POLICIES`, except `access.viewToken`, a `read` on its workspace that mints for
  the requesting socket's principal (`RequestContext.principal`; § Boundary, `/view/`). Every change publishes `access.changed` (the whole `AccessState`)
  through `publishScoped`'s `access: "admin"` filter, so only connections whose principal holds host admin
  hear it (and nothing is computed while none is open); sign-ins, claims and joins over HTTP publish it too.
- **Revocation:** revoking a device, removing a person, changing their role or giving them another share (approved,
  or joined without approval: it may replace a higher role or a later end) closes every live client,
  `/speech` socket, channel and channel speech relay (the `SideConnection`s) whose `principal.deviceId` /
  `personId` matches, after the people state dropped their sessions; a role change's connections reconnect
  on their session cookie, or their device key, with the new grants. Access that ends by time does the same: a
  principal is resolved with its live grants only, and once a second every connection holding one that has
  since run out (`hasLapsed`) is closed. **Terminals follow:** `open()` takes from the client key every terminal
  whose workspace the new principal does not reach at `execute` (`detachClientTerminals`), so neither a lowered
  role nor another person under a reused client key keeps receiving output. A
  rotated owner token closes every owner-token connection on the next tick, after the reply carrying the
  new token has gone out, so the rotating client can sign itself in again with `?owner=`.
  `access.setTailscale` turning the mode or serve trust on or off, or changing the owner's logins, closes
  every tailnet-attributed connection (`deviceId` a `tailscale:` key) on the next tick the same way: it
  reconnects and is attributed afresh. `access.tailscaleStatus` answers the 30 s cached detection.
- **`server.welcome.access`** carries the socket's `AccessPrincipalSummary` (`{ kind, personId?, name?,
  role }`; the owner-token holder is named by the owner person when one exists).
- **`resourceLocator`** places a resource from live state: `getWorkspace` (workspace → project),
  `getSessionWorkspaceId` (a loaded session → workspace), else the workspace whose pi session folder holds
  `*_<sessionId>.jsonl` (agent's `diskSessionIds`; each folder read at most once per 2 s, so unknown ids
  cost nothing more; a placement is remembered, seeded by listed and published records), `terminalWorkspaceId`, `extUiSessionId`
  (a pending extension dialog → session). *Why the folder read:* a share names a chat a restart did not load,
  and the welcome must place it before any scan runs.
- **Boot and stop:** `createServer` mints a claim token while the host has no owner person;
  `RunningServer.claimToken` is that token while it is unused and unexpired, and `claimUrl(origin, token,
  linkFingerprint)` the link `serve` prints (`/claim#k=<token>&fp=<RunningServer.linkFingerprint>`), also
  on the relay's origin once a relay link opens. `stop` forgets the in-memory people state (device and
  owner sessions, challenges, links), as a restart does: a browser tab the CLI opened is signed out with it
  and signs in again from the new printed link. `RunningServer.ownerToken` / `BootedHost.ownerToken` hand
  the current token to the launcher, `ownerUrl(origin, token)` is the `?owner=` URL it opens its own client
  at, and `fingerprint` is what `serve` prints for the claimer to compare.
- **Public URLs:** `createServer({ publicUrls })` (`serve` passes them) are the origins people reach the
  host at; `whoami` and `access.state` advertise them, and the web's invite links open on one of them
  ([[submodule-web-access]]).

## Listeners

`listeners.ts` owns every socket the host listens on; `server.ts` hands it the one `fetch` + `websocket`
pair, so all listeners serve the same handlers.

- **https:** `createServer({ tls: { certificates, httpPort? } })` takes [[submodule-server-tls]]'s
  certificate manager (`bootHost({ acme })` builds it for `serve --public`: Let's Encrypt, or
  `directoryUrl`). `httpPort` (80) comes up first, answering `http01Handler` and redirecting anything else
  (`308`) to the same path on https at the request's hostname and the https port; then `start()` is awaited
  and the main listener serves its certificate. A failed first certificate stops both and fails
  `createServer`; with `acme.waitForFirst`, which a service sets, the start waits for a retry instead
  ([[submodule-server-tls]]), the challenge port still up. **Renewal:** Bun's `server.reload` swaps handlers but keeps the TLS context (checked on
  Bun 1.4.5), so `onChange` stops the old listener without closing its connections (`stop(false)`: open
  sockets and keep-alive requests finish on it) and binds a new one on the same port in the same tick;
  drained old listeners are dropped at the next swap. `stop` stops the manager and every listener, and so does
  any step of the start that fails, also after they are up: `createServer` runs in `cleanStart`, which undoes
  the finished steps, last first (the relay role, the relay link, the listeners, the timers), and then rejects. An unowned host's claim token is minted once the listeners are up, so waiting
  for a certificate takes nothing off its ten minutes.
- **Unreadable requests:** every listener (these, the relay's and the gateway's model proxy) serves through
  `plainFailures`: a request whose URL does not parse, because its `Host` is malformed, is a plain 400 before any
  handler sees it, and a handler's fault is logged and answered with a plain 500. Without it Bun answers with its
  development page, which names this machine's folders and source files. Turning that page off
  (`development: false`) also makes Bun share the port with any process of the same user, so `plainFailures`
  sets `reusePort: false`: a taken port refuses the start with `PortInUseError`, which names it.
- **One certified port:** `certifiedServer` is the main listener's half that serves a started manager's
  current certificate on one port and rebinds it on every renewal; the gateway serves each person's port
  with it on its own manager ([[submodule-server-gateway]] § Origins).
- **Behind a proxy:** with `behindProxy` (`serve --behind-proxy`, bound to 127.0.0.1) `forwarded.ts`
  rebuilds the request URL from `X-Forwarded-Proto` / `X-Forwarded-Host` (first value) and the rate-limit
  address from `X-Forwarded-For` (last value), only when the peer is loopback. Everything that reads the
  request URL — `Secure` on credential cookies, the `/view` policy's base, redirects — then sees the
  origin the browser used, and the request guard checks the forwarded host (allowed only as below) and
  compares `Origin` with it.
- **Allowed hosts:** the request guard (§ Get right) also allows the host names of `publicUrls`, so
  `serve --public --domain` and `--behind-proxy --domain` need no `THINKRAIL_ALLOWED_HOSTS`; IP literals
  are allowed anyway.
- **`Secure` cookies:** a credential cookie is `Secure` whenever that request URL is https, directly over
  TLS or through a trusted proxy.
- **One certified port:** `certifiedServer` is the main listener's half that serves a started manager's
  certificate and rebinds on renewal; the relay role's ports use it too (§ Relay).
- **Unix socket:** `socket` adds a listener on that path for the same handlers, created under a 0177
  umask and chmod 0600 (a leftover socket file that refuses connections is replaced; one
  that answers, or whose state cannot be told, refuses the start, as does any other file). Requests on it carry
  credentials like any other; it exists for a gateway that spawns hosts ([[remote-access]] Decision 3).
  `fetch` learns which listener a request came on (`ListenerKind`, `tcp` | `socket`): only the socket may
  carry a gateway-signed principal (§ Gateway).

## Gateway

A host a team gateway spawned ([[submodule-server-gateway]]) is booted with `createServer({ gateway })`
(`bootHost({ gatewaySecretFile })`, `serve --gateway-secret-file`) and runs as one person's ordinary,
single-owner host. `gatewayAccess.ts`:

- **Owner from boot.** The link's person becomes the owner person at boot ([[submodule-server-people]]
  § Gateway-spawned hosts), so no claim token is minted.
- **Trust on the socket only.** A request on the unix listener carrying `x-thinkrail-gateway-principal`
  is verified before anything else (after the request guard): a forged, stale or replayed one answers 401
  and never falls back to cookies; a valid one is the request's principal (`attributeGateway`: the owner for
  the link's person), re-resolved after the `/ws` folder refresh like any other. Without the header a socket
  request authenticates as usual. The TCP listener never reads the header, valid or not: any local user can
  reach loopback, and any process of the person (their agent) can read the link, so the socket's 0600
  mode and the per-person secret are what bound it — the same reach the owner token already has.
- **Models.** `PUT /gateway/models`, signed as the owner, on the socket only, writes the pushed shared
  providers through `agent`'s `setGatewayModels` (204; 403 for another person, 400 for a malformed body,
  bounded at 4 MiB, above the largest set the gateway's own limits let an admin save). The gateway never routes a browser to it: it keeps `/gateway/*` for itself.
- **Guests.** A request signed for another gateway person carries `gatewayGuest` (their gateway id) beside
  its principal: whoami then says `gatewayGuest: true` (and `viaGateway: true` for every signed request), and
  `/access/gateway-join` redeems an invite for them ([[submodule-server-people]] § Gateway-spawned hosts).
  `GET /gateway/guest?person=<id>[&invite=<id>]`, signed as the owner, on the socket only, answers
  `GatewayGuest { granted, invited }` (`gatewayGuestOf`; 403 for anyone else): what the gateway asks before
  every guest request and handoff ([[submodule-server-gateway]] § Guests). The host closes a guest's
  connections on revocation as for any person, by their person id.

## Channel

`/channel` (`CHANNEL_ROUTE`) is the end-to-end channel of [[remote-access]] Decision 6 for installed
clients ([[module-channel]]). Its upgrade passes the request guard's `Host` check like every request, but
not the `Origin` check (§ Get right): the handshake authenticates the device, whatever page opened it. `channelEndpoint.ts`'s `serveChannel` answers its handshake with the host
channel key ([[submodule-server-people]]) over the channel's `ServerSocketTransport`, which the one Bun
websocket handler feeds, or over a relay's `client` stream (§ Relay). Its streams are served exactly as the same requests would be over sockets, as the channel's device.

- **Admission.** `admit` looks the initiator's signing key up among the devices (`devicePrincipal`); an
  unknown key is refused (in IK the device learns only `refused`). Once the handshake completes, a
  principal that is no longer current (`isCurrentPrincipal`: revoked, removed or re-roled meanwhile) closes
  the channel (4403 `revoked`) before it is registered, and each wire stream's `ClientLifecycle.open` checks
  it again after the folder refresh, as `/ws` does. The channel keeps the principal it was admitted with
  for its whole life, like a socket. `admit` changes nothing, because an IK first message
  can be replayed: the device's last seen moves (`deviceSeen`) and `access.changed` goes out only once the
  channel is open. A failure while a channel is set up is logged and closes that channel alone (1011).
- **Version.** The device's handshake payload is its `ChannelRelease` `{ version, protocolVersion }`; the
  host's accept payload is a `ChannelAdmission` carrying the host's own (`appVersion`, or `source` for a
  build without one, and `PROTOCOL_VERSION`) ([[module-contracts]] § Channel). A release that does not
  match exactly ([[remote-access]] Decision 9) still completes the handshake with
  `refused: "version_mismatch"` in the admission. *Why:* an IK refusal carries no reason, and the device
  needs both versions to say which side to update. Such a channel is registered for revocation and stays
  open for 30 seconds for one `update` stream, which needs `host.update`'s own authorization (host
  `admin`); any other stream, a second one or the end of the wait closes it (4403 `version_mismatch`).
  The host looks for a release right then (its last look may be hours old), installs it and answers
  `HostUpdateAnswer` when the install ended. It then ends itself once, however many devices asked, a second later so the answer still leaves,
  but only when the launcher gave a `restart` that says a service manager starts it again; a failed install
  or a host nothing restarts keeps running. An install that already succeeded is not repeated. *Why:* the handshake already proved the device, so
  asking an older host to update needs no session, which a plain HTTP route would show to a relay.
- **`wire` streams** are wire clients. The OPEN header is the `/ws` upgrade's request head; only its
  `?client=` / `?protocol=` count (`clientDataOf`, shared with `/ws`). `StreamClient` is the stream's
  `HostClient` adapter and drives the same `ClientLifecycle`, so the registry, replay cache, held
  snapshots, slow-consumer quarantine, targeted pushes, terminal latch and reap are one implementation for
  both transports. Each frame is one stream message ([[module-channel]] § Messages over a stream). `send`
  answers as a socket's does: `0` when closed or when the stream's `bufferedAmount` already reaches the
  outbound limit (the quarantine path), `-1` when the frame waits behind the stream's window or the
  transport, and `drain` runs once that backlog is handed off. `close()` ends the stream after what is
  queued; `terminate()` resets it. The `/channel` socket itself never holds more than the channel's
  1 MiB high-water mark, so the limit applies per stream, to what waits in it.
- **`http` streams** are byte-route requests ([[module-channel]] § HTTP over a stream), served by
  `handle` as the channel's principal with no cookie names (`cookies: null`: an `/access/*` sign-in sets no
  cookie and sign-out clears none). `Cookie`, `Authorization` and hop-by-hop headers are dropped from the
  request and `Set-Cookie` from the response, so a channel never reads or mints a credential; `Host` is kept as the request URL's origin, so a `/view` page's policy names
  the origin the client loaded it from. Bodies stream both ways under the channel's flow control, and a
  reset aborts the request's signal (a `/blob` relay kills its `git`). Once the answer is sent, what a
  route left unread of the body is dropped and the rest credited, here and for a relayed request (§ Relay),
  so a refused upload never stays in memory; a route that cancels the body halfway (413) still delivers its
  answer. A response body that fails after its head resets the stream (1011), so the viewer's download
  fails instead of waiting.
- **`speech` streams** are voice-input relays ([[submodule-server-speech]]), refused below
  `SPEECH_PROTOCOL_VERSION` (reset 1008) and, like `/speech`, without a host `write` grant (reset 4403).
  Any other kind is reset.
- **Revocation** closes the whole channel (4403 `revoked`); its wire clients and relays end with it.
- **Rate limit:** 30 handshakes a minute per address (`RateWindow`), counted before the upgrade (429
  past it) and, for a relay's `client` stream, by the address the relay names (the stream is reset 1013,
  which the client's link retries after its backoff). A relay puts `/channel` on the internet, where an
  unknown device would otherwise cost the host one X25519 handshake per attempt.

## Relay

A host behind NAT stays reachable through its owner's relay ([[submodule-server-relay]], [[remote-access]]
Decision 5). `relayHost.ts` keeps the host's one link and `relayStreams.ts` serves what comes over it.

- **The link.** `createServer({ relayLink: { url, token? } })` (`serve --relay-url`) or `access.relayLink`
  (Settings) pairs with the relay at `url` and replaces any other link; the token travels in the
  handshake and only until the relay admits the host once. A start returns to the relay `link.json` names (below)
  without a token, unless it is given a `relayLink` of its own, which it then dials alone.
  `access.relayUnlink` leaves the relay (which keeps the host paired), and `access.relayUnpair` first asks the
  relay over the open link to forget the host ([[submodule-server-relay]] § Identity and pairing), then
  leaves it the same way; without an open link, or when the relay does not confirm, it is
  `RELAY_UNPAIR_FAILED` and nothing changes here. A link that is left or replaced is dropped at once; an open one is closed
  after the reply, which may travel over it, and one still pairing is closed right away, so the relay does not admit it. The host's identity and channel key
  are its people ones, so the relay pins the host by the same key its devices do. Each change of the
  link publishes `access.changed`; `access.state.relay` is `{ url, status, browserUrl?, clientUrl? }`
  (`connecting`, `connected`, `retrying`, `refused`, `mismatch`, `replaced`), and `RunningServer.relayLink()` /
  `onRelayLink` give `serve` the same.
- **Two processes, one data folder** (`serve` and the desktop app) share the host's key and `link.json`, and
  the relay keeps one link per key. The newer process gets it; the older waits at `replaced` and
  takes the link again once the newer is gone, or at once by `access.relayLink` or a restart, which
  replaces the other. *Why no lock:*
  the relay already decides who holds the link, also for a copied data folder on another machine.
- **`link.json` is the folder's choice of relay**: a URL or none, and the assignment beside it. A process writes it in
  two cases only:
  1. *The owner chose in it.* A link writes the URL before the old link is let go; leaving or unpairing deletes the
     file, unless it names another relay by then.
  2. *It holds the open link* and the file still names what it did when this process chose: it adds the assignment,
     or a choice that could not be saved before.

  Every process follows the file: before a waiting one asks, when a link opens and once a minute, one whose relay the
  file no longer names ends its link and leaves the file alone. It does not take up the new choice; the process that made
  it, or the next start, does. A file that cannot be read changes nothing.
- **When the choice cannot be saved** (a full disk, a read-only folder): switching away from a relay the file
  names is refused `RELAY_NOT_SAVED` and changes nothing, since another process would take the old one back. A first
  link, and a start's own `relayLink`, go ahead and are saved later. Leaving always ends the link, then answers
  `RELAY_NOT_SAVED` when the file still names the relay.
- **Public URLs.** While a link is remembered, its `browserUrl` joins `publicUrls` for `whoami`,
  `access.state` and the invite links.
- **`client` streams** are installed clients' channels: after the `/channel` rate limit (by the
  relayed address), `serveChannel` runs over the stream as a nested transport (`streamTransport`).
- **`http` streams** are browser requests, served by `route` exactly as a direct https request: the URL
  is the browser's (`https://<Host>` from the head, the relay's scheme), the address is the one the relay
  names, cookies are read and set under the relay port's names, `Secure` follows the https URL, there is
  no TCP peer (no Tailscale attribution). The request guard for them also admits the relay's host name
  (from `browserUrl`); an IP literal passes anyway, and `Origin` is compared with the browser's
  `Host:port` as always. A WebSocket upgrade (`upgrade: websocket` in the head) is handed over by
  writing a `101` head and running the socket's handler on the stream's messages: `/ws` a wire client
  (`openWireStream`), `/speech` the voice relay (`openSpeechStream`), `/channel` a nested channel.
  Responses keep `Set-Cookie`; hop-by-hop headers are dropped both ways.
- **Signed in, to the relay.** The relay limits strangers apart from signed-in people
  ([[submodule-server-relay]] § Limits) and only the host can tell them apart: an answer carries
  `SIGNED_IN_HEADER` when the request itself proved a live sign-in (`isSignedIn`), as does the `101` of
  `/ws` and `/speech`, and a `client` stream gets `CLIENT_ADMITTED` once its device was admitted.
- **The relay role.** `createServer({ relay: { publicHost, port, hostPorts, limits? } })` (`serve
  --public --relay`) starts `startRelay` on `certifiedServer`s with the host's own certificate manager, so
  one ACME order and one port 80 serve both; `RunningServer.relay` is the running relay. `bootRelay`
  does the same without a host for `thinkrail relay`: logging, the certificate manager (port 80 for
  http-01 and the redirect), the relay, and SIGINT / SIGTERM.

## Web Push

`push.ts` composes [[submodule-server-push]] into the `push.*` wire ([[module-contracts]] § Web Push) and
the notifier; `createServer({ push: { fetch?, subject? } })` injects the push service's `fetch` (the e2e
harness's fake, `dev.ts`'s `THINKRAIL_E2E_PUSH_OUTBOX`) and the VAPID contact (`vapidSubject`: the first
https public URL, else `https://thinkrail.ai`). The VAPID key and the subscription file load on first use.

- **A subscription belongs to the connection's device** (`principal.deviceId`: a device id, or a tailnet
  key, which all of that login's browsers share, each with its own subscription). `push.subscribe` refuses a connection without
  one (`WEB_PUSH_NO_DEVICE`: the owner-token holder is no device), a subscription the store would not
  keep (`WEB_PUSH_INVALID`) and an endpoint off the push-service allow-list (`WEB_PUSH_ENDPOINT_REFUSED`,
  the SSRF guard of [[submodule-server-push]] § Rules), and the send skips and drops any such entry too.
  `push.unsubscribe` drops the subscription at the `endpoint` the browser names, if its device owns it; `push.vapidKey` answers the public key.
- **Notifier.** Every published `session.state` record feeds the triggers ([[submodule-server-push]]
  § Triggers); a trigger waits `PUSH_DELAY_MS` (5 s) and is sent only if `stillDue`, so a chat someone
  watches — whose client acknowledges the completion at once, or who answers at once — buzzes no phone.
  It goes to every device of each person whose grants pass the same `read` check a request naming the
  session passes (`canReadSession`), and always to the owner person's devices; a chat that waits on a
  dialog only an owner answers (the guest tool approval, § Share) buzzes the owner person's devices alone. A
  deleted chat is forgotten.
- **Payload** `{ title, body, route }` (`PushPayload`): the chat's title (or first prompt, at most 100
  characters, else ThinkRail), the reason in the words of the web notifications
  (`notifications.reason.*` from `en.json`'s `EN`, so the text is English until the host learns a
  device's language), and `chatRoute`. Urgency `high` for needs input and an open, `normal` otherwise;
  TTL 24 h; the topic is a SHA-256 of the session id, opaque to the push service, so a newer push about a
  chat replaces one the device has not fetched.
- **Fan-out** sends to each recipient's subscription in parallel; a `gone` answer drops that
  subscription, any other failure is logged at debug and kept.
  A subscription whose device no longer exists (revoked, its person removed) is dropped on the next
  fan-out, so a revoked device never gets another push.
- **`push.test`** sends `push.test.body` to the asking browser alone, the `endpoint` it names
  (`WEB_PUSH_NOT_SUBSCRIBED` when its device owns no such subscription), and **`push.openChat`** sends the
  chat's route to every subscription of the caller's person (the owner person for the owner-token holder)
  but the caller's own `endpoint`: Remote control's *Open on my devices*.
  Both answer `{ sent }`, the devices whose push service accepted.

## Share

Sharing one chat, workspace or project with another person ([[remote-access]] Decision 2,
[[submodule-server-people]] § Invites) and working in it together. `accessGate.ts` holds the checks,
`presence.ts` the presence and interest wire.

- **Catalogs.** The welcome's `projects`, `project.list`, `workspace.list`, `session.list` and
  `session.stateList` keep what the principal **sees** or **reads** ([[submodule-server-access]]): a
  project or workspace it sees (a person given one chat sees its workspace and project), a chat it reads.
  `recentProjects` is empty without a host read grant. A host reader takes the unfiltered fast path.
- **Pushes.** `fanOut` admits a push only to a principal who may hear it (`hears`): a scope's access
  level needs that host grant (`access.changed`, `provider.login`); else a host reader hears everything;
  else the push's most specific resource decides — a **catalog** push (`project.updated`, `workspace.*`,
  `workspace.removed` by its project) reaches whoever sees it, any other (`session.*`, `pi.event`,
  `terminal.tabs`, `workspace.fsChanged`, `turn.changed`, `mcp.status`, `review.*`, artifacts, presence)
  only whoever reads it; a push naming nothing reaches scoped principals only when **shared** (settings,
  provider, locales, themes, fonts, extensions nudges), else only host readers (creations, packages,
  speech, host update). `pi.extensionUi` reaches readers of its chat, and a dialog only those who may
  answer it (`canAnswerDialog`).
- **Dialogs only some may answer.** A dialog's `answerAccess` ([[module-contracts]] § Share) is checked
  before dispatch, beside the method's policy (`authorizeDialogReply`: `session.extUiReply` answers
  `ACCESS_DENIED`, unreported; dialog ids are sequential, so the check is the guard), and when it is shown: a `session.state` record, `session.stateList` and `session.list` give a principal
  who may not answer it `needsInput: null` and `awaitingOther: true` instead (`stateFor`; the record is
  serialized at most twice per publish). `admin` is host admin — the guest tool approval goes to owner
  clients only — and `execute` reaches the chat at execute (MCP confirmations).
- **A guest changes no file the host loads code from.** `fs.copy`, `fs.delete`, `fs.rename` and `fs.move` are
  checked before dispatch too (`authorizeFileChange`): without `execute` in the workspace, every path the
  change touches must pass `isHostLoadedPath` ([[submodule-server-agent]] § Shared chats).
- **Settled questions name only readable chats.** `workspace.list` and the workspace pushes drop a
  `settledQuestions` entry whose chat the principal does not read (`workspaceFor`).
- **Senders.** Every write method that can start a turn hands the agent a `TurnSender` (`senderOf`): the
  author (`authorOf`: the person, the device and its name; none for an owner-token holder before the host
  has an owner person) and `guests`, the principal itself when it does not reach `execute` on the chat
  ([[submodule-server-agent]] § Shared chats). `guestTurns.test.ts` lists every write method as starting a
  turn or not and proves that a guest's turn asks the owner, so a new method has to be sorted there. What
  the host starts later keeps the guests: a workspace creation's record holds its kickoff's sender (a guest
  who retries joins it), a plan review's guests drive its reviewer and its automatic fix, *Continue in
  workspace* and an agent's `start_workspace` carry the source chat's guests into the new chat, and a
  review comment remembers the guests who wrote or edited it, so it asks whoever sends it.
- **History search.** `history.search` answers, counts and pages only transcripts of chats the principal
  reads (the `session.list` rule), and refuses a scope that names anything but its own kind's id
  (`assertHistoryScope`): authorization checks the ids a request names, the search follows its `kind`.
- **Search palette.** `search.query`'s transcript and plan groups reach past the context the request names,
  so `searchAudience` gives the search service the same per-session rule ([[submodule-server-search]]).
- **Lasting approvals.** The host installs people's `guestApprovals` as the agent's `GuestApprovalStore`
  (`setGuestApprovalStore`, reset on stop), so the owner's "allow for this guest in this chat" outlives a
  restart and ends with the grant ([[submodule-server-people]]).
- **Unread stays the owner's.** `session.acknowledgeCompletion` from a principal without a host write
  grant answers the current record unacknowledged: a guest reading a chat does not clear the owner's
  unread. `workspace.settle` ignores such a principal's `observedUnread`, so a workspace with an unread
  result stays active until the owner has read it.
- **Presence** (`presence.update { sessionId | null, typing? }`, a `shared` read naming the chat): one
  chat per connection in host memory (`createPresence`), `typing` for `PRESENCE_TYPING_MS` unless renewed;
  each change publishes `presence.changed { sessionId, viewers }` — one viewer per person, typing if any
  of their connections types, and the owner one viewer though a connection reported before the host had an
  owner person (under that person's id once any connection has it) — to the chat's readers at v153+. A closing connection leaves, and so does
  one a newer connection under its client key replaces: the page starts with an empty list, so its next
  `presence.update` must count as a change and send it the viewers.
- **Interest** (`client.subscribe { sessionIds | null }`, `shared`): a connection that names chats gets
  `pi.event` only for them (`ClientData.interest`; at most 64; `null`, the default, is every chat). Every
  other push is unchanged, and a reconnect starts at every chat again.
- **Revoke** (`access.revokeGrant`, host admin) closes the person's connections like a role change.

## Boundary

- **Owns:** `incoming.ts` (`Incoming`, `SocketData`), `relayHost.ts` and `relayStreams.ts` (§ Relay),
  `server.ts` (async `createServer` first asks auth to start Central artifact watching and publish
  the initial current PI runtime, falling back to plain PI with closed `load-failed` state when needed, then creates
  `Bun.serve` — every request first through the request guard (§ Get right) — with `/health`, `/ws` upgrade,
  the `/channel` upgrade (§ Channel), a
  **`GET /files/<workspaceId>/<relpath>`** route streaming a worktree file's raw bytes from `Bun.file`
  after classifying only its bounded 8 KiB head (via `fs`'s `resolveWorktreeFile` — path-contained; bad
  id/escape/miss → 404; `Cache-Control: no-store`, because the worktree moves under the URL) so the
  markdown viewer's relative `<img>`s resolve — an optional `?maxBytes=N` (the palette preview's cap)
  answers 400 for a bad cap, 413 before any byte when the file is larger, and otherwise exactly the
  `Content-Length` it announced, so a file growing meanwhile adds nothing — the sibling
  **`GET /blob/<workspaceId>/<oid>/<relpath>`** route serving that path's bytes **at one commit or tree**
  (`git.readBlobStreamAtAsync` behind a 40/64-hex `oid` — a diff range's `resolvedOriginalOid`, so the URL
  names immutable content and answers `Cache-Control: public, max-age=31536000, immutable`; the Git
  primitive requires a blob, so trees/commits/gitlinks are 404 alongside a bad id/oid/escape/absent
  path, and so is a chat without a project, before any git). Before opening a blob body, the route performs a bounded `git cat-file -s`; objects above
  `BLOB_SIZE_LIMIT` (64 MiB — the size of the largest image, PDF or notebook a review surface renders
  in one piece, and the bound on what one `change.revert` receipt may pin) are refused with 413. An
  accepted blob is **streamed**: only its 8 KiB sniff head is awaited for the headers and the rest relays
  `git cat-file`'s stdout chunk by chunk, so concurrent image or PDF diffs cost pipe buffers, not blobs,
  of host memory; the body goes out chunked (a streamed body carries no `Content-Length`), a consumer
  that disconnects kills its `git` — through the body's cancel once it streams, and through the
  request's `signal` while the sniff head is still awaited — and the relay's own deadline is five
  minutes, so a slow reader stalls `git` on the pipe rather than racing the 55 s network budget. Both routes exist
  because `fs.readFile` and `git.diffFile` answer `""` for bytes they must not decode, so a byte-only
  resource is fetched over HTTP instead. Both derive `Content-Type` through the shared byte classifier plus
  filename fallback (falling back to `application/octet-stream`) and
  send `X-Content-Type-Options: nosniff`; active same-origin types (`text/html`,
  `application/xhtml+xml`, `image/svg+xml`) additionally receive
  `Content-Security-Policy: sandbox; default-src 'none'`, so direct navigation cannot execute repository
  script, the **`GET /images/<sessionId>/<sha>`** route, delegated to [[submodule-server-images]]'s `serveImage`.
  It serves chat images as references, by allow-listed raster type only, with `no-store`, and answers
  any method but `GET`/`HEAD` with 405; the host injects its
  source (agent's live lookup plus the tombstone check), calls `forgetImageSession` on every `session.deleted`,
  and calls `resetImages` on stop. Then the **`/fonts/<file>`** route (`fontRoutes.ts`, ahead of the static fallback) over the
  [[submodule-server-fonts]] folder — one of the host's two HTTP write routes (the other is `PUT /attachments/`,
  § Chat attachments, which takes `PUT` only), and besides those and `/images` (GET/HEAD only)
  the only route that checks its method: `GET` serves a font by its extension's type (`font/ttf|otf|woff|woff2`) with
  `Cache-Control: no-cache` (list URLs carry a content version) and 404s any name `fontFileKind` refuses,
  a collection, or a missing file; `PUT` (behind the upload guard below) answers 400 for a refused name,
  else stores the body through `saveUserFont` and answers that file's entry as JSON: 200, 413 `too-large`
  (checked against `Content-Length` before reading and again while streaming), 409 `too-many`, 422
  `unsupported-collection`/`invalid-font`, or 500 `unreadable`; any other method is 405 with
  `Allow: GET, PUT`, the **`GET /view/[~<token>/]<workspace>/<path>`** route (`WORKSPACE_VIEW_ROUTE`, `serveWorktreeView`,
  GET/HEAD only, else 405) — a workspace file for a *browser tab* ("Open in browser"): the same worktree
  resolution as `/files/`, `no-store`, `nosniff`, a web type table for what a page loads (`.css`, `.js`/`.mjs`,
  `.json`, images, fonts, media; text types with `charset=utf-8`), and for HTML/XHTML/SVG `viewPolicy(base)`:
  `sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'`, script, style, image,
  font, media, frame and base sources limited to `base` — the request origin plus `/view/[~<token>/]<workspace>/`, so a
  page loads only its own workspace's files — and `connect-src 'none'; worker-src 'none'; object-src 'none';
  form-action 'none'`. The page's scripts run (it is the user's own file, opened on purpose), but in an
  opaque origin that touches nothing of the app, and with no fetch or WebSocket they cannot reach the
  host's wire; the request guard refuses its `Origin: null` socket as well. **An opaque origin sends no
  SameSite cookie**, and the desktop hands the page to the OS browser, which holds none: so the URL names
  whose read access it uses. `~<token>` is a view token the client asked for when it opened the preview
  (`access.viewToken { workspaceId, path }`, `read` on that workspace; [[submodule-server-people]]): bound
  to that workspace and to the **folder of `path`** — the page, its siblings and their subfolders — for
  15 minutes. `fetch` resolves it (`viewTokenPrincipal` → `viewPrincipal`) instead of the request's
  cookies, on every request: a file outside that folder or workspace, or an expired, unknown or revoked
  token, is anonymous and answered 403 by `routeAccess`, which still requires read on the workspace.
  Revoking the device, removing the person or rotating the owner token drops its tokens. The page's own
  script can read its token from `location.pathname` and send it away by navigation; what it sends reads
  only that folder, briefly, never the principal's whole reach. A plain `/view/<workspace>/<path>`
  keeps working for a cookie-bearing request, without its siblings. Never add CORS headers to it: they
  would let any website read workspace files — any site can make an opaque-origin document, so even
  `Access-Control-Allow-Origin: null` would. Known limitation that follows: what browsers fetch in CORS
  mode from the page's opaque origin — a
  module script by `src` and `@font-face` files — does not load (classic scripts, inline modules,
  stylesheets, images and `data:` fonts do); lifting it needs an isolated preview origin, not CORS, the `fonts` poller's `fonts.changed` nudge reaching
  only sockets whose `?protocol=` is at least `FONTS_PROTOCOL_VERSION`; the **`/extensions/<name>/<token>/<file>`**
  route (`extensionRoutes.ts`, `EXTENSION_ASSETS_ROUTE`, ahead of the static fallback), which serves only
  a loaded installed extension's manifest `web` or `styles` file through the `extensions` barrel's
  `resolveExtensionAsset` — `text/javascript` / `text/css` with `charset=utf-8`, `X-Content-Type-Options:
  nosniff`, `Cache-Control: public, max-age=31536000, immutable` (the token changes with the files) — 404s
  every other name, an unknown extension or a stale token, and answers 405 with `Allow: GET, HEAD` to any
  other method; no CORS, like every route (a cross-origin UI would need it); the **`/speech` socket**
  (`SPEECH_SOCKET_ROUTE`, refused below `SPEECH_PROTOCOL_VERSION`), which shares the one `Bun.serve`
  websocket handler but is tagged at upgrade. Its `open` / `message` / `close` go straight to that
  socket's [[submodule-server-speech]] relay, so it never joins the client registry, the
  replay cache or any channel: binary 20 ms audio frames would otherwise be hashed and retained
  per request. `host` publishes
  `speech.changed` whole to v107 sockets, which also get `ServerWelcome.speech`; static serving with
  `index.html` fallback, the `server.welcome` push, the **`?client=` page identity** read off the socket URL at
  upgrade (threaded to every handler as `RequestContext`; it addresses terminal output but no longer *owns*
  PTYs — see [[submodule-server-terminal]]) plus the **client registry** (`clientRegistry.ts`: one live
  `HostClient` per client key, a newer connection displacing the older; `HostClient` is the
  transport-free face — `ClientData` with its principal, `OutboundSocket` sends, `subscribe` /
  `isSubscribed` — that fan-out, every targeted push, backpressure and the reap use, so a client on another
  transport joins without any publisher changing. A client's whole life is one `ClientLifecycle` in
  `server.ts` — `open` (the current-principal check of § Access, registry, held snapshots, subscriptions, welcome), `message` (ack/resume, replay
  cache, access check, dispatch), `drain` and `close` (reap). A transport only adapts to it:
  `socketClient.ts` wraps a `/ws` socket, and no transport keeps a client type of its own) and the **replay-namespace
  retention timer** that outlives a reconnect (terminals are deliberately untouched by it); the
  **request replay cache** keyed by `(clientKey, requestId)` (the first frame
  owns one handler promise + its
  serialized response, a reconnect replay awaits/returns that same result, a mismatched duplicate is rejected,
  and reaping the client clears its cache — but **only once nothing is in flight**: an unresolved request
  outlives the socket grace window, since the page holds that frame until its *own* deadline (30 minutes for
  the folder picker) and replays it on reconnect, so `clearClient` declines and the reap re-arms rather than
  let the replay start a second execution of a handler that has not finished. Abandoned work (below) still
  holds the reap: the reap's owner cleanup (terminals, interview, MCP probes) must not run while one of the
  client's handlers can still act for it — an `mcp.login` awaiting its ownership guard would otherwise start a
  probe owned by an already-cleaned client.) **Nothing in that cache is ever evicted**, because a
  successful `send` says the bytes were queued, not that the page read them, and a socket that dies holding a
  reply is indistinguishable from one that flushed it — so any result dropped on the host's own initiative may
  be the one a replay is about to ask for. A result leaves only on the client's own word, via two frames handled
  here and never routed to a handler: `{ ack: [id] }` names responses it has **read** (the steady state) and
  requests whose own deadline fired, and `{ resume: [id] }` on each reconnect names everything it still
  considers **unresolved**, freeing all other settled results. A still-running entry that an `ack` names, or a
  `resume` omits, is **abandoned**: the page will never replay that id (ids only grow, and a timed-out id has left
  its queue), so the entry stops counting toward the *live* limit and is dropped — never retained — the moment
  its handler settles; a duplicate frame arriving while it runs still joins the same promise, so abandonment
  cannot cost exactly-once. Before this (#974), a request the page had given up on kept its slot until its
  handler settled, and a result settling after a reconnect went to the dead socket and sat until the next
  `resume`, so enough slow requests filled the namespace and refused every later request from that window.
  Abandoned work is still running work, so it stays bounded (the tracked ceiling below). Each `ack`/`resume`
  that abandons running work logs its per-method counts at `debug`. A host-wide summary logs the accumulated
  counts at `warn` every 60 seconds when nonempty, and flushes the final partial interval on stop. Counts
  clear after each summary; reconnects and new client keys share the same interval. This keeps routine
  polling cancellation from flooding normal support logs (#1448), without losing the affected methods or
  their frequency. The summary retains counts, never request ids or payloads. `RequestAbandonedError`
  (`code: "REQUEST_ABANDONED"`, tagged with the method) is reported once per method per launch and for at most
  10 methods, because it shares the `request` source's fixed per-launch report budget with genuine handler
  failures and the overflow report, and a reload's new client key must not renew it. Requests that settle
  inside the page deadline yet arrive faster than they settle can still fill the live limit; abandonment does
  not address that. `resume` is what makes receipts safe to lose — an ack can die in a socket buffer exactly like
  a response can, and nothing would ever re-send it, so each reconnect restates the whole truth instead of
  confirming the confirmations. Cost is bounded instead by **three hard limits, each enforced where its size
  becomes known**: two entry counts on the way *in* — 512 live entries (pending or settled-but-unread, the
  page's working set) and 2048 tracked entries (live plus abandoned, so a page that keeps timing out a hung read
  cannot start handlers without bound; any finite ceiling eventually refuses a permanently hung workload, and
  4× headroom only buys time to report it) — where a full namespace refuses new ids
  (`RequestReplayOverflowError` → a normal `ok: false`) while still answering every id it holds, and the
  retained bytes on the way *out* of the
  handler, since a response's size is unknowable at admission (`fs.readFile` returns a whole file) and in-flight
  work weighs nothing, so an admission-time byte check would bound the count and nothing else. A result that
  would breach the byte budget is not retained: the entry stays as proof the work ran, so its replay fails
  (`RequestReplayUnretainedError`, `REQUEST_REPLY_NOT_KEPT`) rather than re-executing, and the response the caller was already sent is
  unaffected. Neither limit can cost exactly-once — one refuses work that has not started, the other keeps the
  record of work that finished and drops only its answer. A refusal is `CodedError("REQUEST_REPLAY_OVERFLOW")`
  in the reply's `errorCode`, its message free of the client key because it reaches the page's toast. The
  first refusal of an episode logs a `warn` with what the namespace holds per method — pending, settled and
  abandoned — and reports the error tagged with the method occupying the most entries (the
  refused request is usually a bystander), so a full namespace points at what filled it — a lead, not proof of
  the root cause — instead of vanishing into a debug line (#974). An episode ends only once the namespace is
  below 90% of both counts, so a namespace hovering at a cap
  does not log and report on every freed slot (the `request` report source has a fixed per-launch budget),
  the **`provider.login`** channel publish (the `auth` module's session-less login-frame bridge, wired like
  `pi.extensionUi`), the **`provider.changed`** invalidation broadcast after auth changes the Central status or
  current runtime generation, after every successful in-app provider login (not an MCP sign-in), and after
  every `provider.logout`, so
  other clients and the Welcome surfaces see the new provider (clients re-read status/models), and the `provider.*` handlers—including
  `provider.jbcentralQuota`, whose handler composes `settings`' enabled/interval values with `auth`'s closed
  cached read so the siblings never import each other—the
  **`watch` wiring** (inject the
  `workspace.fsChanged` publish callback into `watch` and inject `agent`'s project-skill path classifier so
  each capped batch carries independent `skillChange: none|detected|unknown` evidence; inject `git`'s
  `ignoredPaths` (`setIgnoredPathsResolver`) without the folders `agent`'s `mayHoldProjectSkills` matches,
  so the Linux watcher still detects a skill edit under an ignored `.claude/` (an ignored folder inside a
  skill is still watched unless its name starts with a dot, like `.venv`), and without `.thinkrail/context`,
  the folders on the way to it and everything under it, so neither its seeded `*` `.gitignore` nor a user
  rule like `.thinkrail/` silences the agent's docs there (the cost: on Linux an ignored tree there takes
  a watch per folder, as with the recursive watcher, so a big built or unpacked tree belongs elsewhere);
  expose
  **`workspace.watchReady`** as the typed preflight that awaits a fresh watcher's conservative startup nudge
  before a web skill-loading flow
  captures its baseline and reports whether the watcher was already known ready (the client's replay-safe
  conservative fallback; its optional `prewarm` flag is forwarded into `watch`'s bounded prewarm-only tier,
  so pre-selection warm-ups never grow the watcher registry unboundedly); plus the **repo-metadata** callback (`setRepoMetaPublisher`) fanned out to **three**
  convergences for a git-metadata write in a watched worktree: `recordWorkspaceHead` (the settled
  lifecycle's commit proxy — stamps activity only when the sha actually moved, see
  [[submodule-server-workspaces]]),
  `syncWorkspaceBranch` (**re-sync a workspace's branch to its live checkout**, any kind — host-mediated,
  since `watch` has no `workspaces` edge, and self-publishing through the workspace-lifecycle tee) **and** a
  pathless, skill-neutral `fsChanged` frame (`paths: []`, `truncated: false`, `skillChange: "none"`) so the
  clients' `HEAD`-relative reads
  (`git.status`, an `uncommitted`-scope diff tab) re-read when a terminal `commit`/`reset` moves a ref;
  the same publish also feeds the **fsNudge seam** (`fsNudge.ts`: `setFsNudgePublisher` +
  `nudgeBaseRefWorkspaces`), the host mediation the `git.prefetch` handler triggers when the app's own
  background fetch **moved** a remote-tracking ref — a write only the project repo's shared `.git` sees,
  invisible to every worktree watcher — fanning the pathless frame to each workspace of that project whose
  diff base is the moved ref (their branch-scope merge-base may have moved — the re-read is idempotent when
  it hasn't; everyone else stays asleep)
  without touching a worktree file; call
  `ensureWatch(workspaceId)` from the
  workspace-read handlers (`fs.*`, `git.status`/`git.diffFile`, `spec.graph`) — a read is the "a client is
  looking" signal; `stopWatch` in `workspace.remove`'s fast path beside `evictSpecIndex`;
  `stopAllWatches()` in `stop()`), `stopJbcentralRuntime()` and `cancelAllLogins()` in `stop()` before the
  socket close,
  an optional boot-time `openProject(projectPath)` (best-effort — a launcher convenience), the
  **analytics wiring** (`initializeAnalytics` at boot from launcher provenance, destination, and per-run
  additional-data suppression; startup grants the additional tier only when `analyticsEnabled &&
  analyticsConsentConfirmed`. After boot, the settings publisher still broadcasts every merged config but
  changes the analytics grant only when its successful applied update explicitly carries `analyticsEnabled`,
  so unrelated writes preserve the current grant and the dialog's preference prime can enable it.
  `analyticsConsentConfirmed` controls the web prompt lifecycle. Its unconfirmed on-prime may enable ordinary
  additional capture, but browser attribution starts only from confirmed-on state: directly after the final
  applied dialog update (the UI is ready), or for a saved choice only through the launcher's explicit
  `RunningServer.startAttributionClaim()` readiness signal after normal UI readiness. Revocation cancels the
  claim generation. Basic
  events remain on in human runs. Consent changes clear additional-event correlation so re-enabling cannot
  reconstruct pre-consent work; campaign-only enrichment is inactive while off and restored from its strict
  server record when on without retrying a consumed claim.
  `shutdownAnalytics()` remains a best-effort drain in `stop()` and awaited by graceful shutdown;
  every capture site lives here, including the existing basic events: `chat_started` in `chatSession.ts#startChatSession`, every chat start's one path (the host's new-chat
  resolution decides `none` for a chat created with no usable model instead of pi's placeholder; otherwise
  the created session's actual model is reported), `message_sent` (via the
  local `trackSend(mode, text)`) after an **accepted** `session.prompt`/`session.steer`/`session.followUp`
  (`prompt`/`steer`/`follow_up`; skipped when contracts' `isControlMessage(text)` — the client's TODO
  wake-nudge rides the same methods and is not a user message; `session.respondToTool` is a tool reply,
  not a message either),
  `provider_login` from the
  login-publisher tee's terminal `success` frames with the method (`oauth`/`api-key`) looked up from
  `loginAnalytics.ts` — the loginId→method map the `provider.loginStart` handler records (and
  `provider.loginCancel` clears; an unknown loginId tracks nothing, fails closed) — +
  a successful `provider.jbcentralConnect`→`applied` (failed actions never count) — per
  `submodule-server-analytics`,
  feature modules never track). Basic login/chat/send events add the closed auth category from their own
  session/login generation, never from a later global runtime; sends snapshot provider/auth before dispatch.
  Opaque-loader provider membership identifies Central without opening its auth/configuration surface.
  Additional setup/run/task/review/PR observations use the closed triggers in
  [[submodule-server-analytics]], with transient consent-scoped correlation and task-artifact reconciliation.
  Host alone mediates these events; analytics initialization emits the packaged-install lifecycle event,
  while no provider-change capture exists.
  Setup observes existing read results, never triggers provider work; only explicit setup mutations count
  (`dialog.selectDirectory` is one: `directory_pick` with a null path as `cancelled`; `project.open` maps the
  projects module's `NOT_GIT` / `ALREADY_OPEN` coded errors to the closed reasons, everything else `unknown`).
  Run timing starts at canonical `agent_start`, with local send intent recorded before calling pi (not
  after `ackSend`); unproven provenance stays unknown and retries remain one cycle until `agent_settled`.
  Accepted queued origins survive send resolution until canonical cycle observation; rejected sends do not
  contribute. Manual and automatic review fixes, continuation requests and destination handoffs
  are internal sends. Staged sends held through Interrupt or settlement detach from the ending cycle immediately. Drop or rejection discards their intent. The host binds the original
  grant and origin only at Pi claim, never by reading consent anew at delivery. A native keeper can
  start a later cycle after an Interrupt timeout or handled replacement. Restaging uses that message's
  original grant, not the edit's. An edit discards only withdrawn intents: empty composer lanes say
  nothing about hidden custom messages. Even clearing the composer queue can retain host messages;
  only Stop clears all queued origins. If a custom turn is still
  in `before_agent_start`, a claimed queued send must keep its marker past prompt resolution until the
  receiving `agent_start` or queue removal. Input hooks can launch a turn and return `handled` before
  claim. Scope preparation independently of admission, including early dialog preparation. Idle
  prompts and native streaming inputs borrow the scope without detaching the original submission:
  a slash command can start a run and queue a second send that outlives it. Only actual extension
  sends inherit the intent. When Pi handles an idle or streaming input without admitting the parent,
  detach that parent. Otherwise a timer wake or a run whose forwarded input was removed can still
  inherit the parent's origin. Each extension send inherits only from its live
  same-session parent, including nested commands and input hooks. Each child has its own intent. If
  admission queues it before another turn's canonical start, transfer that intent to the receiving
  cycle until start or withdrawal; promise completion alone says nothing about delivery. Close the dispatch scope at handler
  return; each in-flight send keeps its own scope until first same-session start, settlement or send completion, including handled or rejected
  admission. A timeout cannot distinguish slow admission from a later timer wake. A command joining an
  active cycle retains its scoped intent until handler return: it can wait for that cycle to finish and
  start a separate one. If Pi defers an extension submission inside the settling hook, bind its own
  copy of the intent to the deferred action before the immediate submission returns. Only executing
  that action restores its scope. Unclaimed sends and unrelated background wakes inherit nothing. Consent clearing preserves pre-grant cycle markers, while settlement, queue clearing,
  session deletion and full host reset release their corresponding transient intent state.
  Task observation reads reduced group state synchronously through the existing pi-free `TodoStore` /
  `groupStatus` boundary before a completion-capable mutation, then reads artifacts after reconciliation;
  wire edits wait for existing artifact work rather than create new Git writes for telemetry.
  Completion evidence and deduplication wait for the workspace's existing reconciliation queue to converge,
  including replacement passes after plan drift, and retain the mutation's original consent grant.
  Empty/newly-hydrated groups and completion by deletion do not count. These memory-only observations
  retain a grant's capture before asynchronous work and never replay across revocation.
  `stop()` → immediate agent-session cleanup, then `persistTerminalSessions()` **before**
  `closeAllTerminals()`, then watcher/socket disposal and `restoreSeamDefaults()`: every resolver,
  handler and publisher `createServer` installed is scoped to the server's lifetime and returns to its
  module default, so a later server in the same process (the unit suite boots many) never inherits a
  stopped one's policy or publish path; `shutdown()` memoizes one asynchronous graceful
  path: bounded `settleSessionsForShutdown()` + awaited `shutdownAnalytics()` + `stopWorkspaceCreations()`
  (running checkouts are killed so the next start reports them `interrupted`) first, then
  `turnTracker.drain()` for the receipts those settlements started, then
  `settleCredentialWritesForShutdown()` — pi's `ModelRuntime.settleCredentialWrites()` on the active
  generation and on every runtime a live chat still holds, because an OAuth refresh spends its single-use
  token before the rotated one is saved (pi #11692) — then `stop()`). The
  bounded settle includes hidden delegation children even when their parent is
  idle, plus child cascades already started by a concurrent removal, so graceful quit does not let a
  background child lose its terminal abort/tool result; `crashLog.ts` (`installCrashLog` — the `uncaughtException`/`unhandledRejection` report
  appended to `<dataDir>/logs/crash.log` and echoed to stderr. Both destinations receive the same
  credential-redacted record, capped at **64 KiB in UTF-8**, including its header and an explicit
  truncation marker, without splitting a UTF-8 character. Structured credential fields are replaced at
  any depth; recognizable credential assignments, authorization/cookie headers, URL userinfo and private
  key blocks in error text are masked too. This is defense in depth, not a guarantee that arbitrary
  project text or unlabeled secrets are safe to share. The crash directory and file are created and
  tightened to `0700`/`0600` on reuse (POSIX permissions; no Windows ACL guarantee). Linked directories
  and linked or non-regular files are refused before chmod/write; a FIFO cannot block the fatal path.
  Then — for the first fault only — an awaited, ≤ 1 s analytics `reportFatalError` (tagged with the crash
  kind) precedes an awaited stderr flush, capped at another 1 s for a broken/stalled sink, and `exit(1)`.
  Later faults in that window are still appended and their stderr writes join the flush, but
  neither re-report nor re-exit: in-process pi means such a
  fault is the whole host's, and a launcher started without a terminal otherwise loses its only trace.
  Never a recovery, and never installed under `NODE_ENV=test` — a unit-test process reports its own
  faults. It renders the throw via the `log` module's `describeError` with a credential-field replacer,
  then redacts and bounds that result before either destination. The synchronous file append and bounded
  stderr write callbacks do not depend on the logger's state; a formatting/file/stream failure cannot
  recurse through the crash handler or prevent termination. Analytics keeps its existing classifier-only
  payload, independent of this local diagnostic record);
  `boot.ts` (`bootHost` → await `initLogging` — debug level when the launcher passed `verbose` — then
  install the crash report, await the login-shell environment when the launcher passed
  `resolveShellEnv: true` (started before `initLogging`), apply the stored host environment
  (`applyHostEnvironment`, before any `getAgentDir()` reader), pre-warm the same runtime initialization
  `createServer` runs (`hostRuntime.ts`'s `initializeHostRuntime`: install the persisted `disabledPackages`
  resolver, then the Central watcher/runtime, so the first generation's user-extension pass never runs a
  switched-off package) before choosing the serving port, await `createServer` (which idempotently enforces
  that bootstrap for low-level embedders), and write the `listening on` info line (see
  `submodule-server-log`); `reportDesktopError(error, scope)` is the desktop launcher's handled-error door
  into analytics (source `desktop`). Its
  SIGINT/SIGTERM handlers await that same shutdown before process exit. Settling aborts streaming sessions
  and waits bounded so pi persists their "Operation aborted" tool results and transcripts land paired,
  except a session blocked on `ask_user_question`: shutdown deliberately leaves that call dangling and the
  next attach repairs it to an answerable ack; explicit user Stop remains the terminal-abort path); `handlers.ts` (the WS method→handler
  registry, typed `WsHandlers = { [M in WsMethodName]: WsHandler<M> }`, so a missing, extra, or mistyped
  handler fails typecheck; `handleRequest` narrows the wire's `unknown` params once, at dispatch, and
  params are not shape-validated at runtime. The registry includes `workspace.rename` as the direct manual door into
  `renameWorkspace(id, name)` (no `branch` option) — the workspaces module changes only the
  display label, persists, and publishes it, so the handler never mutates Git, emits, or patches a client
  separately; `project.rename` and `project.move` likewise delegate to the projects module's `renameProject` / `moveProject`, which own validation and the push; both refuse the Chats container as either end. `client.reportError` hands the untrusted browser report to analytics' `reportClientError` (the
  only sanitizer) and always acks. Error tracking also rides two `server.ts` seams: every failed WS request
  is reported with its registered method (CodedErrors included), and `observeLoggedErrors` routes host
  `log.warn/error(msg, err)` calls as `host_logged` — so host diagnostics that carry an error go through
  the logger, never `console.*`. The host's `resolveNewChatModel` composes AppConfig settings with pi's global default model, the agent's settled available
  model list and Pi thinking clamp; `model.default` and chat creation share that resolver.
  `chatSession.ts#startChatSession` is the one `createSession` call: `session.create`, the review chat,
  Continue in workspace, the creation hand-off's kickoff chat (the New Workspace dialog's and an agent's
  `start_workspace`), and a chat without a project — `chat.create` and recovery through `session.create`,
  inside its per-chat claim, whose `assertClaimed` refuses a chat being deleted before, around and after
  the agent's barrier — all start their chat through it, so no path can diverge on the scratch folder, the
  resolver, the explicit model and effort, or `chat_started`. Its one bookkeeping is `noteNewChat` (recent
  pick + `chat_started`): only a user's pick (`pick` — `session.create`, `chat.create` and a dialog's
  kickoff that **named** a model) is recorded as recent through `settings`' `noteRecentModel`, as is every
  `session.setModel`; a default-resolved creation, the review chat, Continue's destination and an agent's
  `start_workspace` are the host's or the agent's choice, not the user's, and are not recorded. Without an
  explicit model, an available saved model or an available pi global default, the resolver first applies
  pi's model preference to connections whose wire auth kind is not `env`, then to the whole available
  catalog. An ambient API key must not preempt a configured subscription; explicit selections, available
  saved defaults and pi's global default still take precedence, including environment-backed ones. This
  changes only new-chat resolution, never an existing session's model or a failed request's connection.
  `session.disableServerFallback` delegates to agent's `disableSessionServerFallback`;
  `model.contextSettings` and `model.setContextWindow` delegate to agent's `modelContext`
  adapter and return its `ModelContextSetting[]`; the mutation names a provider/model target or all
  eligible pairs, never arbitrary model metadata, and successful saves reuse `provider.changed` to
  invalidate catalogs across clients. The four `customEndpoints.*` methods delegate to agent's
  `customEndpoints` adapter one-to-one; the host adds no state of its own. Existing review chats and plan-review
  subagents keep their own policies — and
  the **Skills-manager set**: `skill.list` / `skills.state` / `project.skills` build
  the admission context from `projects` (+ the
  workspace's `skillOverrides` when workspace-scoped) and pass it into agent's `listSkillCommands`/
  `listSkillCatalog`; `skill.list` and the project-located `template.list`/`template.get` with a `baseRef`
  read from `workspaces`' `previewRefPaths(project, baseRef, [...PROJECT_SKILL_ROOTS, PROJECT_TEMPLATE_ROOT])`
  folder instead of the project checkout (same admission, so trust gates are unchanged), falling back to the
  checkout when the preview is `null`; the **MCP set** (`mcp.*`, `host/mcp.ts`) composes `agent`'s MCP
  service with `projects` (approvals, overrides, pi-level trust) and publishes `mcp.status` snapshots (topic
  subscribed only by clients at `MCP_PROTOCOL_VERSION` or later) plus `session.resourcesChanged`
  invalidations. Every request that names a workspace resolves it and its project; one without (user scope
  only, `MCP_USER_SERVERS_PROTOCOL_VERSION`) resolves none: the list is agent's `listUserMcpServers`,
  mutations and probes are admitted by the ownership guard over agent's `userMcpContext()` (pi's agent dir
  as cwd, untrusted, empty policy, no live owners), project scope is refused with `MCP_CONFIG_INVALID`,
  every write reconciles all workspaces' live chats, and `mcp.setUserServer` checks the global entry's
  rendered fingerprint in the same synchronous step as agent's `setUserMcpEntryFields` writes `enabled` /
  `exposure`. Workspace-scoped management mutations
  and probes re-read both after asynchronous ownership resolution, then check ownership and admit work
  in one synchronous call stack. A changed project identity, cwd or pi-level trust rejects the request
  for retry; approvals and overrides come from the latest record, not the pre-await snapshot. Project
  override patches merge atomically against the latest stored override. Wire enablement must be a boolean
  and record exposure must be `deferred`, `direct` or `hidden`; invalid values are rejected before record
  or per-chat disabled-set mutations. No write approves
  repository content the user has not reviewed: a project-file `mcp.add` (a name the file does not define
  yet) is the user's own entry, so its fingerprint is approved in the same request; `mcp.update` and
  `mcp.remove` read the on-disk entry's fingerprint in the scope's own file (the global `mcp.json` for
  user scope, the worktree's `.pi/mcp.json` for project scope) in the same synchronous step as the write
  and refuse, file untouched, when the request's `expectedFingerprint` differs from it
  (a missing fingerprint is refused at either scope); `mcp.update` carries approval to the written
  fingerprint only when the record approved that on-disk fingerprint — a rewrite of a pending or changed entry stays pending (a toggle rebuilt from a checkout's
  new entry must not approve it); an edit that arrives from the repo stays pending; `mcp.approve` refuses a
  fingerprint that is no longer the one on disk; `mcp.shareWithRepo` refuses when the project file already
  defines that name or holds an override not approved at its current fingerprint, else writes the record
  override as pi's override entry, approves it and clears the record copy. `mcp.revokeToolGrant` removes
  one always-allowed tool from the record and reloads no chat: the call guard reads grants live. After a mutation the affected
  live sessions (all for the user file, the project's for project files and record changes) are
  reconciled — only those whose effective config changed reload, through the gate. The reconciliation is
  started, not awaited (a failure is logged): agent reloads idle chats one after another, so the request
  answers with the fresh list at once and `mcp.status` pushes report each reload. `createServer` starts
  agent's `watchUserMcpConfig` (stopped with the server) and reconciles a workspace's live chats whenever
  its change nudge touches `.pi` or is truncated. Per-chat calls
  (`setSessionOverride`, `reconnect`) require the session to belong to the named workspace; `mcp.reconnect`
  runs agent's `reconnectMcpServer` (pi's notices stay out of the chat; pi's failure, masked, is the
  request's error) and refreshes that chat's status either way;
  `mcp.readOutput` reads agent's `readMcpToolOutput` for a session of that workspace only;
  `mcp.readLog` resolves the workspace when one is named, checks the name against pi's charset and returns agent's
  `readMcpServerLog` (pi keeps one `mcp.log` per agent directory, so it needs no session);
  `mcp.login` / `mcp.testConnection` start agent's probe with the caller's `clientKey` as owner and return
  its `loginId` (`mcp.logout` awaits the probe). Probe admission resolves the valid effective server from
  agent's host config loader with the current trust and policy; missing or invalid targets are refused,
  and Test connection requires that admitted config to be HTTP. An approved but invalid project entry
  never shadows a valid user target merely because its summary looks approved. All three refuse with
  `MCP_HANDLED_ELSEWHERE` wherever
  `mcp.list` would report `handledElsewhere` (the probe's loader forces `builtin:mcp`);
  `provider.loginReply` / `provider.loginCancel` route `mcplogin_*` ids to the probe with the caller's
  `clientKey`, and `createServer` sends probe frames to the owner's socket only, cancels the probes of a
  client when its retention timer finally reaps it (`cancelMcpProbesOwnedBy`, beside `releaseInvitation`;
  never on a mere socket close — a reconnect within the window keeps the key and its sign-in) and cancels
  every probe on stop — `mcp.login` / `mcp.testConnection` pushes go to the starting
  connection only (`ws.send`, not the broadcast topic) and foreign replies fail with `LOGIN_NOT_OWNER`; `session.list` decorates agent's `listSessions` summaries with
  `openTodos: countOpenTodos(…)` per session (a host-only composition of `agent` + `todos` — `agent`
  stays todos-free; a failed count omits the field, never fails the list); **`todo.requestFix`** is the
  same kind of composition (`todos` records + renders the fix package, `agent` delivers): the package is
  fired **detached** into the item's own chat as a **structured `todo-review-fix` custom message** —
  `sendReviewFixToSession` (`fireTodoFixPrompt`), which calls `AgentSession.sendCustomMessage` with the
  rendered package text as `content` (what the agent reads) and `ReviewFixDetails`
  (`buildReviewFixDetails`: item id/title, the feedback note, and slim path/line-resolved findings) as
  `details` (what the chat card renders), `deliverAs: "followUp"` + `triggerTurn` — **not** a synthetic
  user turn (#363). Wrapped in `ackSend` exactly like the old `followUpSession` path, so a pre-turn
  rejection rolls the review record back (`rollbackTodoFix`) and surfaces as an extension-UI notice, so an
  undelivered fix request never strands as `changes_requested`.
  The manual fix package **carries the item's open agent findings** exactly like the automated cycle
  does (`itemFixFindings` — this item's unstale agent-authored drafts by `origin`, `markCommentsSent` +
  `buildSendPackage` under `withReviewLock`): with auto-fix off, the verdict path sends nothing, so
  without this the worker never sees the reviewer's findings and they strand as drafts under a later
  approve. Package rendering happens before those findings are marked sent; every preparation failure
  identity-checks and rolls back exactly the `changes_requested` record this request wrote, plus any
  marks, so it neither strands a failed request nor overwrites a newer decision. The same identity-safe
  compensation runs on detached pre-turn rejection or a queue drop after acknowledgement. Both fix
  senders share a once-only failure handler: `ackSend` bounds the RPC wait, not the lifetime of the
  queued fix. After acknowledgement another request can replace a still-queued one. Stop unwinds
  their identity-checked rollbacks newest first so neither cancelled request survives, while a newer
  approval stays intact. A rollback failure is logged without interrupting queue teardown.
  A manual or automatic fix claims one in-memory per-item latch (`claimItemFix`) before its first
  await and holds it through package preparation and fix-send acceptance/failure, so overlapping
  manual sends are rejected. `isItemUnderActiveReview(sessionId, id)` surfaces both that latch and
  `planReviewQueue`'s active set to any caller that needs to know whether a review is in flight for
  an item.
  **`todo.startReview` / `todo.reviewAll` + `host/requestReview.ts`** compose the agent reviewer. A plan
  step is reviewed by a **hidden, ephemeral delegation child** of the plan session (`agent`'s
  `runReviewSubagent`) carrying OUR reviewer role — `host/reviewerRole.ts` owns the system prompt, the
  read-only tool set, and the fenced-JSON output contract; the review package `todos` renders is a change-set
  **reference only** and never names tools. The child returns final text, the host parses the structured
  verdict (`parseVerdict`, lenient on findings, strict on the verdict word) and owns every state
  transition. There is no reviewer chat, no reviewer-authored tools (`review_verdict` /
  `add_review_comment` / `reflect_finding` are gone with it), and therefore no reviewer session to
  monitor, register, or unstick — the whole crash-recovery surface those needed collapses into the
  awaited promise: a child that errors, aborts, or returns unparsable text rejects, and the `catch`
  clears the item's `reviewing` mark (`cancelTodoReview`) on the spot.
  **Two entry points, one recording path.** The worker's own `request_review` tool (`handleRequestReview`)
  awaits the verdict and returns it as the tool result — the worker reads `composeText` and fixes inline.
  The Start review / Review All buttons (`startPlanReview`) mark the item `reviewing` **synchronously**
  (so the panel shows the pulse the instant the client re-reads the plan) and deliver the outcome through
  the record + the Review tab. **Both** run the review body on the plan's serial chain
  (`planReviewQueue.onPlanChain` — the button path fire-and-forget, the tool path awaited), so a tool
  request never overlaps a button review of another step on the same plan. Both funnel into
  `recordVerdict`: `approve` settles the item (`approveTodoReview(…, "agent")`); `request_changes` files
  every finding into the Review tab (`fileFinding` — an inline comment when `reviews.anchorProblem`
  accepts the position, else review-level; anchor resolution is best-effort so a bad anchor falls back to
  a review-level comment, but a store-write failure propagates and cancels the review rather than silently
  dropping the finding while still spending the cycle) and then spends the fix budget.
  **The round cap is the same on both paths.** `autoCycles` counts the fix rounds actually delivered;
  `canAutoFix = reviewAutoFix !== false && spent !== AUTO_CYCLES_TERMINAL && spent < reviewAutoFixRounds`
  (`todoReviewAutoCycles`, the limit read from config at verdict time, default 3), and the record is
  written with `autoCycles: canAutoFix ? spent + 1 : AUTO_CYCLES_TERMINAL` — a positive count means "the
  worker was actually asked to fix, this item awaits its re-review", the negative terminal mark means
  "the human decides now" and survives a later raise of the limit. Reading the limit at verdict time means
  a fix already sent always gets its re-review even if the limit was lowered meanwhile; only the next
  `request_changes` stops. Recording a round without asking anyone to fix would strand the item:
  `maybeAutoReReview`'s trigger reads exactly that value, and nothing would ever produce the fresh delta it
  waits for. **A round is spent only once the worker accepts the fix.** On the button path `deliverFixToWorker` owns
  the whole critical section — file the findings, record the optimistic round `spent + 1`, select and mark them
  `sent`, then send — with filing through mark held in one `withReviewLock` so no interleaved Review send
  can grab the just-filed drafts before reservation. Failure splits on whether filing completed: a *filing*
  failure throws before any record so the review cancels (`fileFindings` having compensated its partial
  persist), while any *post-filing* failure — a send rejection (worker detached, busy, pre-turn refusal)
  **or any preparation failure** (snapshot/package/mark) — re-records the item terminally
  (`AUTO_CYCLES_TERMINAL`) on top of the optimistic round, alongside the `rollbackSend` that returns any marked findings to `draft`.
  A post-filing failure escaping as a throw would strand the item at the optimistic round — the whole point of
  the unified catch. Leaving that round there would strand the step forever: nothing asked the worker to change anything, so
  no fresh delta can ever reach `maybeAutoReReview`, while a later review would count the undelivered
  round as spent and silently burn part of the budget. A claim the fix latch refuses (a manual Ask-to-fix already in flight) settles
  the same way. On the button
  path a live budget also **delivers the fix to the worker chat** (`deliverFixToWorker`): the item's
  origin-scoped draft findings (`itemFixFindings` — this item, this worker session, non-stale; an
  unscoped sweep would carry other steps' findings into this worker and strand them as falsely-sent) are
  rendered with `renderFixPackage` + `buildSendPackage` and sent as the structured `todo-review-fix`
  message under `ackSend`, with `rollbackSend` returning them to `draft` on rejection or drop. The
  tool path never sends — the worker already has the verdict in its tool result, and a second copy as a
  message would double the instruction. With the budget spent or auto-fix off, both paths leave the
  findings in the Review tab for the user and say so (`composeText`).
  **One review at a time per plan** (`host/planReviewQueue.ts`): `onPlanChain` chains each run onto the
  plan's promise — `enqueuePlanReview` uses it for the detached button path, `handleRequestReview` awaits
  it for the tool path — so Review All starts N steps but runs them serially and a tool request queues
  behind an in-flight button review of a different step. N concurrent provider streams is what the chain
  exists to prevent. The same module holds the per-item claim both entry points check, so a step already
  under review is refused rather than reviewed twice with two verdicts racing onto one record. `todo.reviewAll` reports `{ total }` — the count it actually started — and `alreadyRunning`
  only when it started nothing while the plan's chain is still busy. The module is pure mechanics with an
  injected runner (no agent dep), which is also how `planReview.test.ts` drives the whole verdict →
  record → deliver path without a provider.
  **Auto re-review** (`maybeAutoReReview`, tee'd off the reconcile hook on `isTodoToolEnd`): after a fix
  lands and the worker re-marks the step done, exactly the items with a delivered, not yet re-reviewed round
  (`autoCycles > 0` — terminal is negative — not `reviewing`, `status: "done"`) get re-reviewed. The trigger accepts either a
  fresh commit delta on a `changes_requested` record OR a record reset to `unreviewed` — the latter is
  the path-list fallback (`todos/artifacts.ts` drops the record when the redo can't be committed), where
  a surviving spent cycle is itself the "a fix landed" signal, there being no sha to watermark against.
  An eligible item is **enqueued onto the plan's serial chain even when another review is already running**
  (a fix landing while Review All reviews a different step), and the per-item claim dedupes — it must not be
  dropped when the chain is busy, or a step fixed mid-review would stay `changes_requested` at
  its delivered round forever, since nothing retries once the chain drains.
  **An `approve` never settles an item that still has open findings.** The two rounds of a fix cycle are
  independent runs, so nothing structural connects round 2's approve to round 1's findings: the gate is
  explicit, `itemOpenFindings` checked before `approveTodoReview`. Its set is deliberately WIDER than the
  fix candidates — `itemFixFindings` is `draft`-only (a `sent` finding must not ride a second fix
  request), while the review model counts **both `draft` and `sent`** as unresolved, since a worker that
  fixed the code without calling `resolve_comment` left the finding open. Without the gate the plan reads
  ready-to-ship and Open PR lights up over a comment the Review panel still shows as blocking. The
  **inverse also holds, a `changes_requested` verdict must not outlive its findings:** both human paths
  that close a finding reconcile via `clearChangesRequestedIfResolved` — `review.commentDelete` (deletion)
  and `review.commentUpdate` (resolve/dismiss). When the closed finding was the item's LAST open one
  (`itemOpenFindings` empty) and the item is still `changes_requested`, its verdict record is dropped
  (`dropTodoReviewVerdict`) back to `unreviewed` — ONLY the record: an in-flight review's pending mark
  (its start-SHA watermark) and the auto-cycle count stay, so closing the last finding mid-review/fix can
  neither watermark commits the reviewer never saw nor reset the fix-round cap; the check is a no-op while any finding stays open, so a
  whole-change verdict that never had an inline finding is never touched. The agent's `resolve_comment`
  path (`applyAgentResolution`) is deliberately NOT reconciled here — it lands inside a fix cycle whose
  following re-review re-derives the verdict, and the record is inert either way (the Open-PR gate counts
  open findings, not the record). The plan's review decoration is host-derived
  from that record and `apps/web`'s `useChatTodos` re-reads the plan on any review-snapshot change. A blocked
  approve clears the `reviewing` mark, leaves the record alone, tells the worker to `resolve_comment`
  what it addressed (`composeText`'s third shape) and rides the wire as
  `PlanReviewResult.blockedByOpenFindings` so the card cannot claim the step is done. `resolve_comment`
  stays the WORKER'S tool — `reviews.applyAgentResolution` only resolves a `sent` comment, and only when
  the calling session equals the chat `markCommentsSent` recorded it as delivered to;
  `project.trustSummary` answers the trust notice from agent's `projectTrustSummary(project.path)`;
  `project.setTrust`
  acknowledges the aliases present when it grants alias trust (agent's `listProjectAliasSkillNames`; a grant
  on an already alias-trusted project — the pi-level grant — keeps the acknowledged set, so aliases that
  arrived since stay pending review), sets the alias grant, grants pi-level trust only when the request carries
  `resources: true` (a revoke clears both; an older client's grant is alias-only), and hands the project's
  workspaces to agent's `applyPiResourceTrust` so live chats reload into the new trust (idle now, busy at
  settlement); `createServer` wires `setMcpPolicyResolver` (workspace → its project's `mcpApprovals` /
  `mcpOverrides` / `mcpToolGrants`, fail-closed to none) and `setMcpToolGrantWriter` (an "Always allow"
  answer → `grantProjectMcpTool` on the workspace's project) next to the admission resolver, and injects agent's
  `piTrustsProjectPath` as the projects trust seed
  (`setPiTrustSeed`), so a newly added project starts from pi's own decision; `project.acknowledgeSkills` / `project.setSkillEnabled` /
  `project.setGroupEnabled` / `project.aliasSkills` / `workspace.setSkillOverride` mutate/read the persisted
  toggles; `session.reloadResources` re-scans a running session — the composition stays here; `agent` never
  imports its sibling. `createServer` also wires **`setSkillAdmissionResolver`**, mapping a session's
  `workspaceId` → its project's trust/acknowledged/disabled + that workspace's overrides (fail-closed), so
  `agent` gates skills without importing `projects`/`workspaces`). The sibling subagent policy is composed
  here the same way: `createServer` wires `setSubagentsEnabledResolver` to map an explicit
  `Workspace.subagentsOverride` when present and otherwise use `AppConfig.subagentsEnabled` (unknown
  workspace fails closed), the settings
  publisher asks `refreshSubagentTools()` to reevaluate all live sessions after a global update that
  carries `subagentsEnabled` (likewise `refreshAgentReviewTool()` for `agentReviewEnabled`,
  `refreshSubagentConcurrency()` for `subagentMaxConcurrent`, `refreshExtensionTools()` for
  `disabledExtensions` or `extensionSettings`, and `refreshSkillAdmission()` for `otherAgentSkills`) — not after
  every publish, since `recentModels` now publishes on each model switch and a tool-set rebuild per idle
  session would be pure churn — and
  `workspace.setSubagentsOverride` persists through `workspaces` then refreshes only that workspace. The
  per-chat subagent limit composes identically: `setSubagentConcurrencyResolver` maps a valid
  `Workspace.subagentMaxConcurrentOverride`, else a valid `AppConfig.subagentMaxConcurrent`, else the
  contracts default (`resolveSubagentMaxConcurrent`; an unknown workspace uses the global value — a limit
  has no fail-closed meaning), and `workspace.setSubagentMaxConcurrent` persists then resizes only that
  workspace's service. Extension on/off is global only: `setDisabledExtensionsResolver` returns
  `AppConfig.disabledExtensions` as a set (unknown names are inert), `setExtensionSettingsResolver` returns
  `AppConfig.extensionSettings` the same way (cleared on shutdown), and `extension.list` answers with the
  `extensions` catalog joined with that same setting — the switch itself writes through `settings.update`,
  so there is no extension write method. **Installed pi packages** follow the same pattern one level up:
  `setDisabledPackagesResolver` returns `AppConfig.disabledPackages` (installed by `initializeHostRuntime`,
  before any runtime generation), a change to either list calls
  `refreshExtensionTools()`, and `host/packages.ts` answers the `packages.*` methods by mapping an
  optional `workspaceId` onto the checkout plus a fresh project-trust thunk (`host/mcp.ts`'s shape) and
  delegating to the `agent` façade; a confirmed `packages.install` also drops the new identity from
  `disabledPackages` before returning the row, so a package the user re-installs is on. `packages.reveal`
  opens the catalog-validated folder (a single-file package's directory, never the file) through
  `revealInFileManager`. Boot primes the user settings file and every workspace record's
  `.pi/settings.json` for the packages watch (`primeUserPiSettings`, `primeProjectPiSettings`) and
  routes a `.pi/settings.json` workspace nudge to `handleProjectPiSettingsChanged` only for a project
  whose pi-level trust is granted — an untrusted repository's file never affects resolution, so it must
  not fan out a reload; a `disabledPackages` change also publishes `packages.changed` so a re-enabled
  row regains its chips, and so does a `disabledExtensions` change, since a row a ThinkRail extension
  supersedes carries `supersededBy` only while that extension is on. The channel is subscribed from `PI_PACKAGES_PROTOCOL_VERSION` and published
  through `setPiPackagesPublisher`. **Installed ThinkRail extensions:** `createServer` starts the
  `extensions` runtime (`startInstalledExtensions` over the data dir — a background reconcile that never
  delays the server) and stops it on shutdown; its `onChange` calls the agent's
  `refreshInstalledExtensions()` (package revision bump + `refreshExtensionTools()`, so open chats rebuild
  their loader when the turn ends), publishes `packages.changed` to refresh `supersededBy`,
  and publishes `extensions.changed`, subscribed from
  `INSTALLED_EXTENSIONS_PROTOCOL_VERSION`. `packages.install` returns `PackageInstallResult`: for an
  extension (the agent façade's kind rule) it drops the name from `disabledExtensions` and answers a
  user-scope row shaped for older clients plus the extension's catalog entry; `host/extensions.ts` answers
  `extensions.remove` / `extensions.update` / `extensions.checkUpdates` against the runtime by `source`,
  and `extensions.browse { force? }` (from `EXTENSION_BROWSE_PROTOCOL_VERSION`) by handing the runtime's
  installed names to [[submodule-server-extension-catalog]], which owns the fetch, validation, cache and
  its coded failures. An installed `extension.list` entry also carries its manifest `api` (from the same
  version) so the client can say which way an incompatible extension is out of date.
  The
  two authoritative publishers remain the clients' convergence path; the host-to-agent refresh changes
  runtime capability, not frontend state;
  **extension queries** are composed here too: `extension.query` goes to one `createExtensionQueries` over
  the `disabledExtensions` setting, whose `releaseDisabled()` the settings publisher calls
  (`releaseDisabledExtensionQueries`) on every `disabledExtensions` change. The host also calls it on
  every registry change and at installed runtime stop, so a disabled, removed or replaced extension's
  table is aborted and dropped at once rather than at the next query; `extensionHost.ts` builds each
  extension's `ExtensionHostServices` from projects, workspaces, chats and `agent` — host facts and
  locations only, it parses no transcript: `signal` is the one its table was built with, `dataDir` is
  `<dataDir>/extensions/<name>/` for simple names (including the existing `session-insights` data);
  scoped, dotted, device and installer-reserved names get an encoded single directory under
  `<dataDir>/extensions/.data/` so they alias neither another name nor host state. `log` is the
  `extension:<name>` logger scope. Only `history: true` gets `services.history`, the read-only
  adapter below (installation is consent, not a sandbox). Its `sessionsRoot` is
  the `sessions` folder of pi's agent dir, read live. `sessionScope` reuses `history.search`'s `buildHistoryScope` +
  `historyHiddenCwd` and places a cwd: a registered workspace is `open`; a cwd under
  `<root>/<project slug>/` of an open project, for each of workspaces' `managedWorktreeRoots()` (the
  `<dataDir>/worktrees` default and the configured worktree directory), with no record at or above it is `removed`,
  named by its path below the slug folder (`feat/x`); a chat whose deletion is pending is hidden (`null`);
  anything else is `none`. `removed` and `none` are in an `all` scope, `removed` also in its project's; a
  `chat` scope places nothing, since placement is by cwd. `childTranscriptDirs` is the
  known workspace's delegation folder for the parent, else a scan of `<delegation root>/*/<parentSessionId>`,
  existing folders only, none for an id that is not a pi session id; `sessionStatus` joins `hasSession`
  with `agent`'s `sessionCompletionOf`; `messageAnchor(file, entryId)` reads a `.jsonl` strictly under
  `sessionsRoot` (checked lexically and by realpath; anything else is `null`) and answers `history`'s `locateEntry` — the entry's place in the
  same display projection `session.getMessages` sends, or its nearest shown ancestor — so the chat jump
  never needs a second copy of that pi mirror; `contextWindow(provider, model)` reads the active pi
  runtime's `getModel(...).contextWindow` (catalog plus `models.json` overrides and custom endpoints),
  `null` when the runtime has no such model or fails; `turnReceipts(sessionId)` gathers that session's
  `turns` receipts across the registered workspaces (`listTurns`), oldest first, paths as git reported
  them; `turnTree(sessionId, startedAt, limits)` finds that receipt and reads its `headTree` from the
  workspace's repository (`git ls-tree -r --long`, regular files only — no links or submodules —, then
  each blob), answering `tooLarge` past the file or byte limit (capped by the host at 400 files and 20 MiB) before reading any blob, checking cancellation between files, and `null` when the
  receipt, the workspace or the objects are gone; `services.ensureArtifactsDir(workspaceId)` is outside history and seeds a registered
  workspace's `.thinkrail/context/` with `seedArtifactsDir` (as `workspaceFiles.ensureArtifactsDir` does)
  and answers it absolute and worktree-relative, `null` for an unknown workspace;
  **Review marks are memory-plus-disk, and only the disk half survives a restart.** The serial chain and
  the per-item latches are in-memory; `pending` marks are a disk sidecar. `createServer` calls
  **`reconcilePendingReviewsOnBoot`** once, before the server accepts connections: it walks every project's
  every workspace and calls `todos`' `clearAllPendingReviews(worktreePath)`, which sweeps every session's
  sidecar and drops every `pending` entry unconditionally — safe because nothing has been enqueued in this
  fresh process yet, so every mark found necessarily predates it. Without this, a review in flight at the
  last shutdown would spin `Reviewing…` forever and Review All would skip the item forever (its own
  `reviewing !== true` filter);
  `ackSend.ts` (the send-ack policy — see "Get right"); `titleTool.ts` (the **`set_title` host**, installed through agent's `setTitleToolHost` — the
  composition of `agent` + `workspaces` only the host may make). The main agent names things; the host
  only enforces the write policy (the old host-driven passes — first-words, then a cheap-model refine on
  the first settled turn, then a send-time cheap-model chat title — kept producing names users wanted to
  fix):
  - The calling session must be a live managed session (`getSessionWorkspaceId`); anything else — e.g. a
    subagent child — gets an error result.
  - `chat_title` → `renameSession(…, { onlyIfUnnamed: true })`. `workspace_name` → only when the workspace
    is managed (not `default`/`external`) and not `renamed`, via `renameWorkspace(id, name, { branch })`
    (locks the name; moves the branch only while the workspace is on its own unpublished branch, never an
    adopted one or a detached `HEAD`; when the branch is kept the name is still set and the result text
    says which branch was kept and why — see [[submodule-server-workspaces]]). Published branches finish
    naming without a retry instruction or an owed move; temporarily kept branches can still move on a
    later call after their Git state permits it. A `renamed` record whose `branchNamePending`
    is this chat's session id accepts one more call with a `branch` (`branchMoveOwed`): the name stays, only
    the branch moves. Other chats get "already named". There is no branch-shape gate, so records an older host's
    provisional pass left unlocked are still nameable.
  - The result text states, per target, whether it was applied or kept because it was already named, so
    the agent stops. A `branch` without a usable `workspace_name` is rejected before any write (the slug
    would otherwise be silently dropped while the agent believes it is done). A call without a usable
    `workspace_name` while the workspace is still nameable is rejected the same way: a success result
    that asked the agent to "call again" was ignored live (Opus named the chat, then moved on), and one
    call keeps chat and workspace names in agreement. The first name is final, and a manual rename always wins.
  - `workspaceNeedsName(sessionId)` and the chat-only guard use one pure rule (managed and not `renamed`;
    an owed branch move never counts as unnamed and never re-prompts), so agent's
    turn-start `pending-naming` reminder and the write policy can't disagree.
  - A target the agent never names stays unnamed; there is no fallback.
  - `projectTools.ts` — the **project-tools host** (`setProjectToolsHost`) for `open_project`, composing
    `agent` + `projects` + `git` + `settings` + `workspaces`. `plan` resolves without writing anything but
    an opened record: a path-like input (absolute, `~`, `./` against the caller's worktree, a drive or UNC)
    must already be a repository (`inspectProjectPath`; anything else is `PROJECT_NOT_REPOSITORY`, never
    `git init`), and a GitHub `owner/repo` expands to its HTTPS URL before `validateCloneUrl`, so a bad URL
    fails before any prompt. A URL's **repository key** treats spellings as one repository only where the
    host is known to: on `github.com` (`CASE_INSENSITIVE_HOSTS`) HTTPS, SSH and scp forms, letter case and a
    trailing `.git` collapse to `github.com/owner/repo`; any other host keeps its scheme, port (SSH's 22
    excepted), SSH user (scp or `ssh://` form — `alice@host:shared.git` and `bob@host:shared.git` can be
    different repositories) and path exactly, minus a trailing slash, and a `file:` URL keeps its real path —
    two servers on different ports, or local `widget` and `widget.git`, are different repositories (PR #1535
    review: the first, lossy key returned the wrong project to `start_workspace`). The key is compared with every remote URL — not just `origin`, since a
    fork clone keeps the original as `upstream` — of the open and recent projects (the Chats container
    excluded): an open match returns `open`, a closed one is reopened. Otherwise the destination is
    `<projectsFolder>/<repo>`, or the first free `<repo>-N` past unrelated folders — chosen only after every
    `<repo>`, `<repo>-2` … `<repo>-99` was checked, so an existing clone at a later number is still found; a repository named like a
    Windows device (`con`, `nul`, `com1`, …) gets `<repo>-repo` and a name is capped at 200 characters, because
    the tool has no destination override and the clone door refuses those names; an existing folder
    there with a matching remote is opened instead. A clone plan carries `notice` while
    `projectsFolderNoticeShown` is unset and marks it at once, so the explanation is shown once per host.
    `clone` runs `cloneProject` (full history, pi's signal) and reports a Stop as "nothing was cloned".
    Like an agent's `start_workspace`, nothing here records a setup action.
  - `workspaceTools.ts` — the **workspace-tools host** (`setWorkspaceToolsHost`), composing `agent` +
    `projects` + `workspaces` + `git` for `start_workspace` / `workspace_status`:
    - A spawned workspace goes through the same background creation as the New Workspace dialog
      (`workspaces`' `createWorkspaceWithChat`, the kickoff carrying the prompt, images, model and effort,
      `origin: "agent"`): its creation row and progress show in every client while it runs, and
      `workspaceCreationHandoff` provisions the initial terminal, waits for `ensureWatch`, starts the chat
      through `chatSession.ts#startChatSession` and sends the prompt. The base is the dialog's default
      (`listBranches().defaultBranch` plus its prefetch — not the creation's checkout-HEAD fallback), the
      name an auto `workspace-N` that the child renames itself through `set_title`. The first prompt is
      plain text, so pi's own `/template` and `/skill:` expansion applies. The tool returns once the new
      chat's prompt passed pi's preflight, with the chat's model and effort from the hand-off's outcome
      (host-only; the `creationRemoved` push carries just `sessionId` / `kickoffError`).
    - Projects are the open repositories, matched by id, slug or name (default: the caller's). The
      Chats container is never one ([[submodule-server-workspaces]]): it is never resolved or listed,
      and its chats never match a named status lookup. A chat without a project has no default, so
      both tools refuse a call without `project` and list the open repositories. An unknown or missing
      project's error also names `open_project`, the way to add a repository.
      Attachments resolve against the caller's worktree: images ride as prompt images, and other files
      are listed by absolute path, because the child's worktree only has committed refs.
    - Project, model and attachments are validated **before** any worktree exists. If the chat fails to
      start, or does not take its prompt, after the worktree is created, the workspace is **kept** and the
      error names it (and its chat, once it exists). A creation that fails is discarded, not left as a
      failed row to retry: the agent got the error and decides. Like any creation it still fails
      visibly first — every client toasts the failure (and a hand-off's `kickoffError`), as it does for
      Continue in workspace's creation — because a workspace starting, or not, in the user's project is
      theirs to see even when an agent asked for it.
    - Stop cancels a start in progress: the signal kills the default-base prefetch, and a start stopped
      before the creation starts creates nothing; the creation's abort kills its git work and discards
      the record and anything it cut, and the tool says no workspace was created — or, when that
      cleanup cannot finish, that the partial workspace stays as an interrupted row to retry or dismiss. Once the hand-off runs, the workspace is registered and its chat starts
      regardless: the start completes and reports it.
    - An agent's spawn is not the user's explicit setup operation, so it records no `worktree_create`
      setup action ([[submodule-server-analytics]]); its chat still reports `chat_started`.
    - `origin: "agent"` (persisted on the creation record, so a hand-off replayed after a restart keeps
      it) makes the hand-off send through `ackSend` + `runObservation.send(…, "internal")` rather than
      `sendUserMessage`, and start the chat without the recent-model pick: an agent-sent prompt is not a
      user `message_sent`, never claims the feedback invitation, and its model is not the user's choice.
    - Status reuses existing state only: `listSessions` state (labelled working / needs_you / finished /
      failed / interrupted / idle), the cached `Workspace.review` (no new PR refresh), and diff stats.
      Start and status take their reads and effects as injected deps, so both are unit-tested without
      projects, worktrees or sessions.
  - The **workspace-archive teardown** — the other composition of `agent` + `terminal` + `workspaces` only
    the host may make. `workspace.remove` **rejects a `kind: "default"` workspace loudly, before any
    side-effect** (the record's `worktreePath` is the project folder — the reclaim's `rm -rf` fallback
    must never see it; the UI hides Remove, this guard is for buggy/rogue clients). Otherwise it
    reaps *everything* rooted in the worktree (for a user-owned `kind: "external"` one, everything except
    the checkout itself) but is **non-blocking**:
    it does the fast part synchronously — `forgetWorkspace` (drop the record → gone from `workspace.list`
    immediately) → `evictSpecIndex` (drop the spec cache) → `closeWorkspaceTerminals` (kill its PTYs) —
    **acks**, then runs the slow reclamation in the **background** (`archiveTeardown`, fire-and-forget):
    `removeWorkspaceSessions` (abort a streaming turn, dispose the live sessions, **and** purge pi's
    on-disk transcripts for the cwd) → `reclaimWorktree` (`git worktree remove`; a hard no-op for an
    external one). So the user never waits
    for the git subprocess + session abort. **Ordering holds:** terminals (sync) and sessions (bg, before
    the reclaim) are down before the dir is deleted, since they hold it as cwd, and the workspace's
    todo-mutation queue is settled (`settleChangeArtifacts`) between the two — an in-flight reconcile's
    plan/baseline writes land before the reclaim that sweeps them, never after it into a resurrected dir. Best-effort by contract —
    a failed background teardown is warn-logged, never thrown into the void (nothing awaits it). **Archive keeps the branch but not the chat:** the git branch stays (code is
    recoverable), yet chat history is purged with the worktree — a deliberate scope choice, not a leak.
- **Change mutations are serialized per workspace, on their own chain** (`reviewLock.ts`'s
  `createKeyedLock` mints both): `change.revert`/`change.undo` run under **`withChangeLock(workspaceId)`**
  so two reverts cannot interleave their load→verify→write passes — and the Files tree's `fs.copy` (on the
  destination workspace) and `fs.delete` take the same chain, so a paste or delete never interleaves with
  a revert of the same worktree, while reviews and changes —
  independent resources — never queue behind each other. The agent is deliberately **not** paused: the
  `changes` module's compare-and-swap and `fs`'s per-step identity checks (`ENTRY_CHANGED`) make the
  race safe, and the fs watcher's `fsChanged` tick re-reads
  the open tabs after a write exactly as it does after an agent edit (so both handlers `ensureWatch`
  first). `fs.copy`/`fs.delete` also publish their own invalidation on success through
  `watch.notifyWorkspacePathsChanged` (every path the copy wrote; a deleted folder as an unlisted subtree),
  because the watcher never reports `node_modules` or an unwatched gitignored folder. The named failures travel as `WsResponse.errorCode`
  (`STALE_VIEW`/`SCOPE_IMMUTABLE`/`RANGE_INVALID`/`RECEIPT_UNKNOWN`/`UNSUPPORTED_CHANGE`) through the same `CodedError`
  mapping `UNKNOWN_COMMIT` uses — the dispatch names no codes of its own, so a code added in `contracts`
  and thrown by a feature reaches the client with no host-side allowlist to update. The same reply copies a
  `CodedError`'s `detail` onto `WsResponse.errorDetail`.
- **Review state is host-composed and serialized per workspace** (`reviewLock.ts`): `review.send*` is
  `reviews` (drafts + package) plus `agent` (session) plus `reviews` again (mark sent + link) — a
  check-then-mark straddling an `await createSession(…)`, the review layer's only non-atomic gap.
  **`withReviewLock` covers every review mutation the WIRE exposes, not just sends**, because two different things fall
  into that gap: a second *send* reads the same "drafts, no session yet" and forks the review, and a
  *mutation* invalidates the package already built — a `review.close` Clear landing there strands the
  package: the mark sees a fresh empty review and links the chat to *that*, leaving comment ids
  the agent can never `resolve_comment`. One queue per workspace, so a mutation issued mid-send simply
  happens after it.
  The package prompt is fired **detached** after the mark, so the lock only ever holds session
  creation, and a failed operation releases it rather than poisoning the queue. The plan-review verdict
  path joins the same lock: accepted guide persistence and `deliverFixToWorker`'s
  file→record→select→render→mark pass stay under it, so a Clear cannot separate the guide from its
  findings and an interleaved send cannot grab the candidate ids between those stages. Approvals check
  open findings and record under that same lock; blocked or failed verdicts do not replace the guide. Deliberately unlocked: `review.get` (its load → re-anchor → persist is one synchronous pass,
  and hydration must not queue behind a send) — plus the two mutations that remain fully synchronous,
  `reviews.resolveCommentFromAgent` (the worker tool seam) and `reanchorWorkspace` (the fs-watch tee):
  both re-read the snapshot from disk before writing, and neither removes a comment nor closes the
  review, so landing in a send's gap can't invalidate the package's ids.
- **A review send lands in its explicit chat context, else the key's chat.** Both send
  handlers route through `sendToFileChat`: comments are grouped by `reviews.reviewSessionKey` (the
  anchor's path, or the review-level bucket for anchorless remarks — pinned like a file so a second
  overall remark continues one discussion), and each group lands, in order of preference, in the
  client's explicit chat context (the optional `sessionId` from a chat card or the reviewer's choice), else
  the key's pinned chat (`reviews.fileReviewSession`), else a NEW chat; whatever
  received the package becomes the key's pin (`markCommentsSent`), so the sidebar's "open the
  discussion" always follows the comments. **A send that names its chat is one package**: when the client
  passes `sessionId` every comment goes into that chat in one
  structured message, because grouping exists to route each key to its own chat, and per-key packages into
  the same chat made the agent take one review — a before/after mockup's two files — in separate turns.
  **`review.sendBatch` answers with every session it touched**, in group
  order: a batch spanning two files starts two chats, and naming only the first left the other one
  running unseen while its comments already read as sent (the client opens them all, focusing the
  first). A linked chat that is merely **detached** is
  treated as present: it is `agent.ensureSessionAttached`ed from the persisted transcript and followed
  up into. Review state and pi sessions both survive a host restart, so gating on liveness alone
  (`hasSession`) meant any review chat no client had reopened got a *second* chat and an overwritten
  link. A new session is created only when the file never had one — or, logged as an explicit
  recovery, when the transcript is genuinely gone from disk (there is no UI to close a review and
  start over, so wedging it would be worse); every other re-open failure throws rather than silently
  forking the conversation.
- **Scratch-dir seeding on chat start:** every chat start goes through `chatSession.ts#startChatSession`
  (above), which calls `workspaces`' `ensureWorkspaceScratchDir` before creating the
  session — the Default workspace's gitignored `.thinkrail/context/` lands in the user's repo only when a chat
  actually starts there (and a worktree's deleted scratch dir self-heals). Host-composed — no new module edges.
- **Background workspace creation (v104):** `workspace.startCreate` / `listCreations` / `retryCreation` /
  `dismissCreation` front `workspaces`' creation job, and `createServer` marks leftover running creations
  `interrupted` before it serves, installs the creation publisher (`workspace.creationChanged` /
  `workspace.creationRemoved`, subscribed only by v104+ sockets) and the **handoff**
  `workspaceCreationHandoff` (then replays any handoff a crash cut short): when a checkout finishes it provisions the initial terminal and, when the create
  carried a kickoff, waits for the workspace watcher (`ensureWatch`, the readiness the browser's own chat start
  awaits) and starts the chat through `startChatSession` (the kickoff's model/effort, else the saved defaults)
  and sends its text/images through `sendUserMessage` under the `clientKey` that started (or last retried) the
  creation, so the chat runs even with no window open — an agent's `start_workspace` creation
  (`origin: "agent"`) sends as internal instead (above). **The handoff waits only for pi's preflight, never the agent's turn:**
  `promptSession`'s `onPreflight` resolves once pi has validated the model and auth and started (or queued /
  handled) the run, so the creation is handed back — and its chat opened — within moments; a rejection
  before that point (no model, no API key) comes back as `kickoffError` beside the `sessionId`, and failures
  after it reach the chat through the session's own event stream. Waiting for the whole send ack (up to 10 s,
  or the entire first turn) kept the finished workspace on "Creating…" for that long. An empty kickoff starts
  the chat without a prompt, so the start surface always lands in a chat. The client key is remembered in memory only and dropped after the handoff or
  a successful dismiss. The host installs `projects`' path guard with `workspaces`' `creationOwnsPath`, so
  opening, initializing, creating or cloning a project at or inside a folder that is still being created is
  refused — a half-made worktree can never be adopted while its cleanup may still remove it. It also installs
  `setWorktreeDirectoryResolver(() => getConfig().worktreeDirectory)`, so `settings` stays out of `workspaces`
  and every creation reads the setting as it is planned.
  `workspace.create` stays a start-and-await over the same job (wire and e2e callers);
  its setup observation, like `startCreate`'s, wraps the whole job.
- **Project lifecycle fan-out:** `createServer` installs the `projects` module's publisher and maps every
  authoritative open/reopen/close snapshot to **`project.updated`**. The WS `open` handler subscribes to
  that channel and hydrates two views in `server.welcome`: `projects` (open records only) and
  `recentProjects` (all known records, with closed records whose folder is definitively
  gone omitted). The `/ws` upgrade first awaits `refreshRecentProjectFolders` for at most
  250 ms, so an unresponsive mount delays a connect by that budget at most and an unfinished check leaves
  its record at its last completed result; `open` itself never yields, so `server.welcome` stays the socket's first message (only its size, `incoming`, may go ahead of a large one) and
  both views are read from the current registry in the same tick they are sent. The one full-snapshot
  channel is idempotent and avoids separate opened/closed streams replaying out of order. Every client
  converges its rail + Recents from it; only
  the initiating open flow selects Project Home, while a close fallback remains per-client view state.
- **Workspace lifecycle fan-out:** `createServer` installs the `workspaces` module's publisher
  (`setWorkspacePublisher`), mapping each domain event `kind` → its `WS_CHANNELS.workspace*` channel
  (`created`/`updated` → the full record; `removed` → `{ projectId, id }`) and publishing it. This
  is the **single** place workspace membership changes reach the wire — create/rename/archive all flow
  through it, so every client (including the initiator) converges by reacting, never by per-client optimism.
  The two new channels are `ws.subscribe`d in the WS `open` handler alongside `workspace.updated`.
- **Session-deletion fan-out:** `createServer` installs the agent module's deletion publisher and
  broadcasts each workspace-scoped `SessionDeletedPayload` on `session.deleted`; the WS `open` handler
  subscribes every client so permanent domain deletion converges beyond the initiating page. It remains a
  low-latency event, not a durable queue: a reconnecting client's active-workspace `session.list` is the
  authoritative read-side repair for an event missed while its socket was down.
- **Chat Resources:** the scoped resource read, command output/stop and direct-child stop/stop-all
  handlers enforce each request's exact key set before resolving workspace membership and passing ids plus
  the registry-owned cwd to the agent barrel. Parent/child ids follow Pi's canonical session grammar
  (including internal dots); workspace and command ids retain their owner-specific grammar and authority.
  Missing parents/resources use `RESOURCE_UNAVAILABLE`; output's missing-command result is
  `available:false` only after validating its parent. No client path/PID field is accepted.
  The agent's resource publisher maps to `session.resourcesChanged`, subscribed in the WS open handler;
  this is a catalog invalidation, never an output broadcast. Resource ownership and teardown stay in agent.
- **Session-state composition:** before serving, the host supplies every workspace `{id,cwd}`, initializes
  lifecycle/receipt metadata, and installs the workspace→project resolver. `session.stateList` returns the
  complete all-workspace snapshot.
  - **Coalescing.** Concurrent requests share scans through `trailingSingleFlight`
    (`sessionStateList.ts`): a request never joins a scan that began before it arrived. Such a scan
    could miss a state change the page applied just before asking, and then overwrite it with an older
    record. Every request that arrives during a running scan shares the next one, so a reconnect storm
    costs at most the running scan plus one, never one full transcript scan per request.
  - **Old sockets.** The shared scan covers every workspace, and a socket that cannot see chats gets
    its records filtered by `isChatWorkspaceId`.

  `session.state` broadcasts full records (each carries the chat's `title`,
  so a rename while a client was away reaches it through the next snapshot); completion acknowledgement and
  nudge handlers validate workspace/session identity through the same registry. The WS open handler
  subscribes every client after welcome. `session.activityList` remains an inert `[]` compatibility method
  for one window and has no push channel.
- **CLI update lifecycle:** a launcher may supply one optional asynchronous notice producer, fixed interval,
  and parameterless update runner. `createServer` starts checks after listening without awaiting them and never
  overlaps checks. A newer release becomes the retained `available` snapshot in later welcomes. The v70
  `host.update` request acknowledges after starting one detached, server-single-flighted run; running,
  succeeded, and failed are full replacements on `host.updateAvailable` for every client. Success latches until
  host restart and does not shut down or relaunch the process (only a device of another release asks for that,
  § Channel); failure permits retry and exposes no
  child output or arbitrary diagnostic. Discovery failures preserve known state, shutdown makes late results
  inert, and the host never learns feed, installer, command, path, channel, or version selection.
- **Survey invitation delivery:** the three user-send handlers share one post-`ackSend` path that
  filters control traffic once, tracks anonymous `message_sent`, and records the local feedback count. The
  feedback module's injected publisher maps an eligible claim to addressed `feedback.interview` delivery
  for that request's opaque client key only when its socket-advertised protocol version supports the channel;
  delivery failure or final client reap after the reconnect grace releases the claim, while a transient
  reconnect retains and re-delivers it after `server.welcome`. A host restart has no claim to re-deliver, and
  the welcome clears the frontend's stale popup projection. Popup `feedback.respond` actions are ordinary
  replay-safe requests and never alter the Settings link. A second injected publisher (`canAsk` + `ask`, both
  true only for a v103+ socket) sends the one-time star ask (`GithubStarAsk`, the star count the feedback module
  read) as addressed `feedback.githubStar` to the same client key.
- **Survey submission:** after `initializeAnalytics` the host configures the feedback survey source from
  analytics' `surveyEndpoint()`, so unkeyed, CI and test runs never fetch and `THINKRAIL_POSTHOG_HOST`
  applies. A source dev host fetches only when `THINKRAIL_DEV_POSTHOG=1` and `THINKRAIL_POSTHOG_PROJECT_KEY`
  are both set. `feedback.survey.submit` re-reads the survey list (no cache), refuses with `SURVEY_INVALID`,
  `SURVEY_UNAVAILABLE` (none launched, or already completed) or `SURVEY_CHANGED` (another id or
  iteration, or the translation the user saw is gone), hands the built payload to `captureSurveyResponse`, and records completion only when that
  capture is accepted (`SURVEY_NOT_SENT` otherwise, and when the list cannot be read). Once accepted the
  answer counts as sent: a failed completion write is logged, never reported as unsent, so a retry cannot
  send the answers twice.
- **Chat titles:** `session.rename` resolves `workspaceId` to its cwd and delegates title validation plus the
  unconditional durable write to `agent`; it never patches one client directly. Automatic titles come only
  from the agent's `set_title` (above); sends carry no naming work. Both manual and automatic
  writes converge every client through the existing `pi.event`/`session_info_changed` channel and the
  titled `session.state` record (see Session-state composition), with `session.list` repair; no new push
  channel exists.

- **Chats without a project (`chats.ts`, `gitCeiling.ts`):** `chat.create` makes the folder and record
  ([[submodule-server-workspaces]]), reserves the initial terminal and starts the one session the chat
  owns (host default model, or the dialog's explicit pick) in one call — a chat with no session yet (a
  crash between folder and session) gets it through `session.create`, which otherwise refuses a second
  top-level chat (`CHAT_HAS_SESSION`: a new chat is a new folder). **One lifecycle claim per chat**
  serializes its first session and its deletion: `chat.create`'s start and a recovery hold it, a
  recovery that finds a start in flight joins it (same session, real model and effort — the record is
  published before its session exists), and `chat.delete` takes it over — a start that has not reached
  the agent yet fails `CHAT_DELETING`, one that has is fenced by the agent's barrier below. `chat.delete`
  is the **only teardown door** (`session.delete` on a chat is refused): concurrent calls join; it marks
  the record `deletionPending` before anything destructive, then runs the Trash moves inside the agent's
  `closeWorkspaceSessions` barrier (admission closed, in-flight preparations drained, live sessions
  stopped and disposed, child cascades settled) — only then are the sessions listed, and each transcript
  goes through the agent's trash-based transaction (file by file, never the encoded directory), then the
  chat's delegated conversations (`trashWorkspaceDelegation`, the store to the Trash); then it
  closes terminals, stops the watcher, evicts the spec, review, change and turn sidecars, trashes the
  folder (only one under the chats root), drops the record and publishes the removal; a failure leaves
  the pending record visible with Retry. While a delete runs (`CHAT_DELETING`) or after one that did not
  finish (`CHAT_DELETION_PENDING`, persisted, so also after a restart) every door that would start or
  attach something in the chat refuses before dispatch (`CHAT_RESOURCE_DOORS`: `chat.continue`,
  `session.create`, `session.getMessages`, `session.nudge`, the session-resource reads and stops — they attach a persisted
  parent — `terminal.reserve`, `terminal.attach`; `session.prompt` / `steer` / `followUp` / `abort` name only a
  session, so `withOpenSession` finds its chat and refuses, again after the chat opened), and initial-terminal provisioning skips the record.
  The host never sweeps unknown folders under the chats root. `chat.inspect` counts the folder's files
  for the confirmation as an **asynchronous, yielding walk** (`opendir`, so a directory-heavy scratch tree
  cannot stall the in-process host) within `CHAT_INSPECT_BUDGET` — entries visited, folders included,
  and wall time — answering `truncated` when either runs out; symlinks are counted, never followed, and
  ThinkRail's own `.thinkrail/context/.gitignore` scaffolding is not counted (an empty chat holds no
  files). Every repository door refuses a chat or the container at
  the handler (`REPOSITORY_ONLY_METHODS` — git, changes, reviews, pull requests, turns, diff stats and
  base, and the plan's review doors `todo.review` / `startReview` / `reviewAll` / `requestFix`, which
  would reach a git-backed review snapshot — plus project close/rename/trust/skills,
  `workspace.create`/`listExisting`, `git.listBranches`/`prefetch`, `pr.list`/`pr.get`/`pr.sizes`/`pr.authors`); **the capability matrix of a chat
  is files, terminal and Plan, never git, review or specs**: `fs.readDir` lists a chat's folder without
  the git-ignore decoration, the `/blob` route answers 404 for a chat before any git, the
  Agent-review resolver handed to `agent` answers `false` for a chat (so its sessions get neither
  `request_review` nor its guideline), the specs resolver (`setSpecsEnabledResolver`) answers `false`
  for a chat too (its sessions and their children get no `spec_*` tool and no spec rule), `spec.graph`
  refuses a chat, and host search keeps a chat's root git-free and spec-free
  ([[submodule-server-search]]); the settled lifecycle, turn snapshots, plan artifacts, the plan's
  unattributed-change and adopted-commit reads, head recording and the setup funnel's `project_present`
  skip chats; and
  `applyGitCeiling()` merges `<dataDir>/chats` into `GIT_CEILING_DIRECTORIES` before the server exists
  (the root created first), so git, `gh`, PTYs and pi's bash inherit a ceiling that stops any walk up
  out of a chat folder into a repository that happens to enclose the data dir; `THINKRAIL_DATA_DIR` is set
  to the resolved data dir at the same point, so agent shells find it ([[submodule-server-extensions-installed]]). The container is ensured
  at boot. **Older clients:** one visibility policy, `seesChats(protocolVersion)` (`chats.ts`), decides
  what a socket below `CHATS_PROTOCOL_VERSION` may learn — nothing of the container, its chats or their
  sessions. Its welcome, `project.list` and `session.stateList` omit them; `workspace.list` of the
  container answers `[]` and `session.list` of a chat answers as for an unknown workspace; `search.query`
  and `search.preview` hand the search service the audience, which drops the container (so its chats'
  records, files, plans and transcripts) from the corpora before any provider ranks or pages
  ([[submodule-server-search]]); `history.search` takes its hidden-cwd predicate from `historyHiddenCwd`,
  which holds every chat folder for such a client and, for every client, a chat whose deletion did not
  finish (its transcript may outlive a failed trash), so those transcripts are out of every scope, not
  just unlabelled. Every id-carrying push
  (`project.updated`, `workspace.*`, `session.*`, `terminal.tabs`, `workspace.fsChanged`,
  `turn.changed`, `mcp.status`, `session.resourcesChanged`, `pi.event`) goes through one
  `publishScoped` sender that leaves out the sockets that cannot see a chat or container id —
  `pi.event` is scoped by the workspace the agent publishes beside each event, so a detached session's
  disk-only rename is scoped like a live one's; `pi.extensionUi` for a chat session — live, or still starting
  (an extension's `session_start` notice, an MCP startup notice; `getSessionAttribution`) — goes only to
  sockets that both see chats and fall within the request's own audience (an MCP notice for clients below
  `MCP_PROTOCOL_VERSION` therefore reaches no socket for a chat); `recentProjects` never carries the
  container. Run analytics classify `workspace_kind: "chat"`.
- **Continue in workspace (`continuations.ts`):** one **in-memory** operation per user gesture and source
  chat (`chat.continue { workspaceId, projectId } → { operationId }`). A gesture for the same project
  joins the chat's operation while it is `requested`/`summarizing`/`creating`, and one still being
  admitted (the admission is reserved per source chat before its first await, so two windows on a chat
  whose session is only on disk get one operation); a gesture for another project meanwhile is refused
  (`CONTINUATION_IN_FLIGHT`), never silently folded into the first; after `started` or `failed` a gesture
  starts a new one. The host validates the source (a chat without a project holding a conversation — an
  empty chat has nothing to hand over; and open, per the chat lifecycle above: `chat.continue` is a chat
  resource door, and `assertChatOpen` runs again after every await before the session is attached or
  asked, so a delete that began or failed meanwhile refuses with `CHAT_DELETING` /
  `CHAT_DELETION_PENDING`) and the target (an open repository, never the container), publishes
  `requested`, then delivers a `continue-in-workspace-request` custom message to the source session as a
  **follow-up** (`sendHostMessageToSession` — a card in the transcript, queued behind a running turn,
  never a steer), moving to `summarizing`; the request's acceptance is awaited only for `REQUEST_ACK_MS`
  (a refusal before the turn fails the operation; the turn itself is not awaited). The agent answers
  through the `continue_in_workspace({ summary })` tool ([[submodule-server-agent]]). `applyContinuation`
  is **single-flight**: the operation's one apply promise is stored before its first await, and every
  later call for it — pi runs one response's tool calls in parallel — joins it and gets its result, so one
  gesture makes at most one workspace, chat, handoff and link. The apply revalidates the project, moves to
  `creating`, creates the workspace (default base) through `createWorkspace` — [[submodule-server-workspaces]]'s
  background creation, so its creation row shows in every client while it runs and the creation hand-off
  provisions the initial terminal — and records its id at once, then the chat (host default model, through `chatSession.ts#startChatSession`) and its id, then sends
  the `chat-handoff` custom message — the clamped summary plus a link back, the new chat's first turn and
  run ([[submodule-server-agent]]'s run boundary) — reporting `firstMessage: sent | failed` apart from the
  phase, remembers the link on the source record (`continuedTo` with the `operationId`,
  [[submodule-server-workspaces]]) and ends `started`. A failure after the workspace exists keeps its id:
  a new gesture for the same project inherits it while that workspace still exists in that project, so a
  same-host retry reuses it instead of leaving it empty, and a workspace removed in between is simply
  created again. Both swallowed failures (handoff delivery, the link) are logged with their error. A
  source run that settles without the call after the request reached the agent (`observeContinuation` on
  `agent_settled`, while `isHostMessagePending` no longer holds the request) fails the operation
  ("…without a summary"); a settlement before that — the previous run's, which pi finishes before it
  starts a deferred request's — waits for the request's own run. Stop or failed delivery of a parked
  request (`onDropped`) fails the operation once, even after `ackSend` returns; a queue edit keeps it
  ([[submodule-server-agent]]). A host restart loses every binding, so the tool refuses;
  `chat.continuationStatus` answers a linked operation `started` from its `continuedTo` link and any other
  `CONTINUATION_UNKNOWN` (the client renders the card as `lost` and offers Retry); a restart while the
  workspace was being created also leaves that creation row interrupted, and its Retry builds a plain
  workspace — no chat, no `chat-handoff` message, no link. Phases travel on the
  scoped `chat.continuation` push (sockets ≥ `CONTINUATION_PROTOCOL_VERSION`, and only those that see
  chats); `chat.continuationStatus` answers a client that missed the pushes (a reload, a reconnect). Only
  the initiating client navigates — a web-side rule.
- **Search composition (`search.ts`):** `search.query` / `search.preview` / `search.text` go to one lazily
  created `SearchService` ([[submodule-server-search]]) fed with `listProjects`, `listAllWorkspaceRecords`, the
  history index's `sessions()`, `specSnapshot` and `listStoredPlans`, plus `listWorkspaces` (without diff
  stats) to provision a project's missing Default record and `ensureWatch(id, { prewarm: true })` to watch
  the root a query resolved, and `fs`'s `classifyBytes` as Find in Files' text check; a query carries no client state — the handler passes only the connection's
  audience (`searchAudience`: `{ chats: seesChats(protocolVersion) }`, plus `readsSession` for a principal
  who does not read the whole host). `search.text` is the one stateful request: the
  handler passes the socket's `clientKey`, so the service supersedes an older `seq` and aborts the client's
  previous run; a closed socket cancels its run and a reaped client is forgotten. Find in Files' batches
  ride the **addressed** `search.textResults` push: `createServer` installs `setSearchTextPublisher`, which
  `ws.send`s each batch to the requesting `clientKey`'s socket only (sockets ≥
  `TEXT_SEARCH_PROTOCOL_VERSION`; a gone socket drops the batch, the terminal / MCP-login pattern). The
  `workspace.fsChanged` publisher also
  calls `invalidateRoot(worktreePath)` so a watched workspace's file list and spec snapshot refresh on the
  next keystroke. `fs.readFile` forwards `maxBytes` to `fs`.

**Artifacts wiring** ([[submodule-server-artifacts]]): the `workspace.fsChanged` publisher hands every
batch to `noteArtifactPathsChanged` (it reconciles when the batch is truncated or touches
`.thinkrail/context`, and recounts a recorded ignored output the batch reaches);
the session-event tee maps pi events through `createArtifactEventMapper` (`host/artifactEvents.ts`) into
`observeArtifactSessionEvent`: `agent_start`, `agent_settled`, `tool_execution_start` (call id, name and
args), every assistant `message_end` as `assistant_message` (its text, empty for a tool-call-only turn),
every `message_end` that `opensChatRound` (contracts) says opens a chat round as `round_start` (its
timestamp: queued and steered ones included),
and `tool_execution_end` with the `presented` / `picked` / `published` paths that the enabled extensions'
`artifactTools` declarations ([[submodule-server-extensions]]) read from the call's args and result
`details` — only for a successful call, a throwing declaration logged and skipped; a call's args are
held per session and call id, since providers may reuse ids across chats. Separately, only a successful
pi `edit` end passes the exact spelling from `confirmedEditPath(result.details)` (contracts) to correct
the provisional writer hint after earlier mutations finish. A failed `edit` instead flags `editFailed`
so even the hint is ignored. An `agent_start` also
`ensureWatch`es the workspace in watch's bounded **prewarm** tier, so a working agent nobody looks at is
watched without promoting its watcher for the host's lifetime (on Linux each watched worktree costs one
inotify watch per folder; background runs in big repositories would otherwise exhaust
`max_user_watches` for the workspace the user is looking at). The reconciles at every run start, tool end
and settle do not depend on it. `setArtifactsPublisher` fans
the index's change out as the pathless `workspace.artifactsChanged` nudge to v121+ sockets of that
workspace. `fs.delete`, `fs.rename` and `fs.move` run their mutation inside `withUserRemoval` (a move locks
both workspaces in id order); `fs.reveal` resolves its path through `fs`'s `resolveWorktreeEntry` (contained,
never `.git`) before handing it to `editors.revealItemInFileManager`. `fs.openExternally` (v140) goes through
`resolveWorktreeFile` instead, which also follows a leaf symlink: the OS launcher opens the target, so a link
in place of the file that leads out of the worktree or under `.git` is refused before
`editors.openWithDefaultApp` runs; `fs.copy` and `fs.move` first call `prepareArtifactsDestination` for their
destination folder, and `workspace.remove` / `chat.delete` call `removeWorkspaceArtifacts` once the
workspace or chat record is gone.

`RunningServer.startAttributionClaim()` is the explicit launcher-readiness signal and rechecks the saved
enabled/confirmed choice before entering analytics attribution.

- **Public surface (barrel):** `createServer`, `CreateServerOptions`, `RunningServer`, `HostRelayOptions`,
  `bootHost`, `BootHostOptions`, `BootedHost`, `bootRelay`, `BootRelayOptions`, `BuildKind`, `ownerUrl`,
  `claimUrl`, `ownerLinkUrl`, `reportDesktopError`, `listen`, `certifiedServer`, `plainFailures`, `HostTls`, `cleanStart`, `createRequestGuard`,
  `refusalResponse`, `allowedHostsFromEnv`, `ALLOWED_HOSTS_ENV`, `forwardedRequest`, `createAccessRoutes`,
  `cookieValue`, `viewTokenOf`.
- The names from `listen` on are the HTTP layer the gateway reuses ([[submodule-server-gateway]]);
  `createAccessRoutes`' `state` option serves another people state than the host's.
- **Allowed deps:** `tls` (the certificate manager `bootHost` builds and `listeners.ts` serves); `relay`
  (the relay role it starts and the host's link, § Relay); `contracts` (`PROTOCOL_VERSION`, feature-introduction versions, `WS_CHANNELS`); `@thinkrail/channel`
  (`acceptChannel`, the stream conventions; § Channel); `shared` (`freePort`, `shellEnv` — for
  `boot.ts`; `codedError`; `paths` — the scratch-dir convention `chat.inspect` leaves uncounted); `persistence` (`dataDir` — where `crashLog.ts` writes,
  and the extension host's data and worktree roots); `@earendil-works/pi-coding-agent` (`getAgentDir`, the extension host's
  `sessionsRoot`); `pi-todos/core` (reduced synchronous
  task snapshots, with group status still core-owned); the feature modules it composes (per the parent dependency graph, incl. `fs`'s
  `resolveWorktreeFile`/`resourceMeta` and `git`'s `readBlobStreamAtAsync` for the `/files` + `/blob`
  routes, `fonts`' `fontFileKind`/`saveUserFont` for `/fonts/`, `extensions`' `resolveExtensionAsset`
  for `/extensions/`); Bun/Node.
- **Forbidden:** being imported by any feature module (the gateway, another role's composition root, takes
  only the HTTP layer above); importing `web`/`cli`/`desktop`.

- **Terminal link lookup is composed here (`terminalPaths.ts`).** The `terminal.resolvePaths` handler only
  delegates. `resolveTerminalPaths` validates the wire's candidate list first (an array of at most
  `MAX_TERMINAL_PATH_CANDIDATES` non-empty strings of at most `MAX_TERMINAL_PATH_LENGTH`), then asks
  `terminal`'s `terminalCwds(id, ctx.clientKey)` for the PTY's workspace — an unknown id and a terminal
  attached to another client are the same "Unknown terminal" error, so the lookup is no oracle for terminals
  the caller does not hold. `locateTerminalPaths`
  expands a leading `~` / `~/` to the host's home, and only when some candidate is still relative runs the
  lazy `cwds()` probe (a failing probe leaves the root; relative answers are ignored); the bases are those
  directories then the worktree root. A path on a network root (a UNC `\\server\share` or `//server/share` on
  a Windows host) is dropped before any filesystem call unless the worktree itself lives on that share:
  candidates are printed text sent on a mere hover, and resolving a UNC path makes Windows contact that server
  and authenticate as the user. Every other absolute path a candidate could mean goes through `workspaces`'
  `matchWorkspacePaths` in one batch — the same ownership rule as `workspace.resolvePath`, so realpaths,
  case folding, `.git` and the root itself are decided once for both — and a match counts only when the
  terminal's own workspace owns it: a path in another workspace, a project opened inside the worktree
  included, is out of scope rather than opened in the wrong one. `fs`' `worktreeEntryKind` then confirms it
  exists under the root and says file or folder; the first base where it exists wins. Nothing here ensures,
  creates or provisions a workspace. None of the three features imports another.

- **Settled-lifecycle wiring (`settledLifecycle.ts`).** The host is where the three activity sources meet the
  `workspaces` writers: the normalized session-state publisher stamps `recordWorkspaceActivity(record.workspaceId)`
  whenever a record reports `isSessionActivelyWorking(record.state)` (a user prompt flips it, so both user
  and agent turns count while a settled paused question's metadata updates such as chat renames never
  reactivate it — and the writer's one-per-minute coalescing makes a streaming agent cheap), an accepted
  `terminal.write` stamps the owning workspace only when the accepted chunk contains input other than
  complete terminal focus reports (`ESC[I` / `ESC[O`); an empty chunk or a displaced/no-op write does not.
  `stampTerminalActivity` leaves all bytes for the PTY and skips the activity writer entirely for pure
  focus reports, including its coalesced high-water mark. Mixed input, other escape sequences and partial
  focus sequences still count; xterm emits each focus report as one data event, so there is no cross-write
  parser or buffering that could swallow an Escape key. The repo-metadata
  callback calls `recordWorkspaceHead`, with `watch`'s watch-started nudge wired to `seedWorkspaceHead` so
  first admission seeds and watcher recreation detects a HEAD move made while unwatched. Reading a result, selecting a workspace, or opening
  files never stamps — "looking is not working" is the user-visible rule. `workspace.settle` rejects active
  work via `hasActivelyWorkingSession(id)` before queuing on `withChangeLock(id)`: a running turn may
  finish in the queue without another activity stamp, leaving a new unread result. It captures the
  activity high-water mark before queuing, validates the workspace under the lock, rechecks active work
  there and after session discovery, and skips settling without touching receipts if newer activity
  arrived while waiting on the lock or during `markWorkspaceRead`'s async session scan. The scan also
  compares all unread results and pending questions against `observedUnread` and `observedQuestions`
  from the click, so a reconnect or incomplete snapshot cannot hide unseen work. Otherwise it
  calls `markWorkspaceRead` when session state is initialized (failing the request before saving an override
  if receipting fails, so a hidden `"settled"` override can never sit behind an unread result) and then
  persists the manual override with only the questions present at successful host discovery, never extra
  client observations. `completionUnread: false` lands before `settledOverride: "settled"`;
  `workspace.unsettle` pins active under `withChangeLock`; `workspace.markUnread` acquires `withChangeLock`
  up front before reading the workspace, changing the receipt, and calling `clearWorkspaceSettledOverride` in
  the same locked turn so no delayed reply can reapply a stale unread state; settling never touches disk.
  **`workspace.removeSettled { id, lastActiveAt }`** is the guarded form of the same teardown, for the
  long-settled review (#1264): under `withChangeLock(id)` it keeps the row (`{ removed: false, reason }`)
  when the user pinned it or worked in it since the client looked (`changed`: the first read against the
  client's `lastActiveAt`, every later read against the larger of that and `observedWorkspaceActivity`
  taken synchronously on entry, because the review write below flushes a coalesced stamp the client could
  never have seen, and a stamp on a settled row is never coalesced, so new work still reaches the first
  read), a session there is busy or awaiting input
  (`hasBusySession` or disk-only `hasPendingInputSession`, `running`), strict session discovery fails
  (`unsafe`, before staging the checkout), a fresh review lookup is open (`changed`) or unreliable, or
  `checkWorkspaceRemoval` reports any uncommitted file, unpushed commit, a checkout git cannot move, or an
  unknown answer (`unsafe`). **`workspace.removalCheck { ids }`** (`checkSettledRemoval`) reports those
  same facts, so the review never offers a row the removal will keep: `checkWorkspaceRemoval`'s, plus
  `reviewOpen` from the same `reviewOpen(outcome)` the removal refuses on (`null` when `gh`/`glab` is
  missing or signed out, or the lookup failed). It is read-only — it never records the review, since that
  write flushes a coalesced stamp the client's `lastActiveAt` predates — and accepts the module's 60 s
  cached answer, a few lookups at a time; the removal itself looks up fresh. The removal re-reads the record
  after the awaits, then moves the checkout aside intact with **`stageWorktreeRemoval`** (`git worktree move`,
  atomic and reversible) and takes the final activity decision *before* deleting anything. If the record
  was pinned or worked in, or a session turned busy, it moves the checkout back (nothing is rebuilt, so
  edits made meanwhile survive) and keeps the row (`changed` / `running`). Otherwise it deletes the staged
  checkout with plain `git worktree remove` (never `--force`, no `rm` fallback); if git refuses because a
  file turned dirty, it moves the checkout back and keeps the row (`unsafe`); only once git has deleted it
  does it archive, without a second reclaim. A delete git began but could not finish (a file it could not
  unlink; the registration is already gone, so there is nothing to move back) archives the row like a
  `workspace.remove` whose reclaim failed, with the leftover path logged, and answers removed: keeping it
  would point the row at a missing checkout and answer `unsafe` on every retry. `workspace.unsettle` runs under the same `withChangeLock(id)`, so a pin arriving during the delete waits and then fails on the removed row instead of being silently dropped.
  **The removal fence.** From the moment the checkout is staged until the row is archived or the
  checkout is moved back, `session.prompt` / `session.steer` / `session.followUp` (`sendUserMessage`,
  keyed by the session's workspace) and `terminal.write` (`writeTerminal`'s `admit`, before the PTY sees a
  byte) refuse with **`WORKSPACE_REMOVING`** through the workspaces module's
  `assertWorkspaceAcceptsInput` — the staging reservation itself, not a second lock: `withChangeLock`
  only serializes (a revert or an artifact move holds it too, and a prompt must not queue behind those)
  and `withUserRemoval` tracks artifact paths, so neither can say "this checkout is being deleted". The
  fence goes up synchronously after the last busy check, so no input is admitted between that check and
  the move; a refused input stamps no activity, so it cannot by itself cancel the removal the user
  confirmed, and nothing accepted is torn down with the checkout. A restore lifts it; a restore git
  refuses leaves it up (the checkout is not at its path) until the row is removed or the host restarts.
  One row per request, and the client waits **`SETTLED_REMOVAL_TIMEOUT_MS`** (contracts) for each: four
  times `SLOW_GIT_TIMEOUT_MS`, three for the awaited worktree steps (the staging move, the delete, and a
  move back after a refusal) and one for the checks before them (each of their git steps stops at the 55 s
  network deadline, the review lookup's at 8 s). The default 60 s wait read a removal the host went on to
  finish as refused. Known limit: an external git process that detaches HEAD
  and commits between the final check and git's removal of a clean worktree is not caught (closing it would
  mean holding `HEAD.lock`, which a crash would leave behind). A stop between the two leaves a record without a worktree,
  never a deleted record with work on disk. Starting `pr.open` itself stamps activity before its first
  await (opening a PR is work, so it reactivates a parked row) and persists any returned PR against the
  exact post-dirty-read branch reported by `openPr` (then strips that host-only context from the wire), so
  an external checkout switch during the mutation can neither drop nor misattach the created PR; accepting
  a button/auto plan review stamps activity synchronously too. **Review refresh:** after a
  `workspace.list` reply and on a five-minute timer the host refreshes the `review` snapshot of the rows
  whose PR state can still change the partition — live rows on every pass, **idle-settled rows at most
  every 30 minutes** (a PR opened for a dormant branch from outside ThinkRail must still bring it back,
  but dormant branches are the long tail and must stay cheap), and never rows parked by the user (the
  override wins regardless) or a merged/closed snapshot with a valid terminal time (an incomplete settled
  answer remains live and refreshable; a reopened complete review is caught on activation) — bounded to a
  few concurrent provider calls and riding the module's 60 s cache. Idle refresh pacing is branch-aware,
  so switching branches never inherits the old branch's 30-minute delay. The Default workspace also
  participates on a non-base branch, including when its last review was merged or closed — it never
  enters the Settled shelf, and external PR changes must not require a window-focus event — under the
  same idle pacing, so a dormant Default stays as cheap as a dormant managed row.
  At `agent_settled` (never attempt-level `agent_end`), the host refreshes that workspace's review with
  a fresh lookup after synchronizing its checked-out branch. This catches `gh`/`glab` actions that write
  no local file. Concurrent settlements share the existing `trailingSingleFlight` rule per workspace:
  arrivals during a lookup wait for one subsequent fresh lookup, and the queue is released after its
  latest request settles. No command-string parsing, filesystem-triggered cache bypass, or additional
  timer is needed. Chats and removed workspaces are ignored; a fresh
  `workspace.openReview` or `workspace.branchStatus` for the active workspace also writes the snapshot, so the
  active row is always current. Both writers pass the branch the lookup was made for, and `workspaces` drops an answer whose
  branch has moved underneath it. Every refresh goes through `findWorkspaceReviewOutcome`, which **never looks up
  a review while a workspace of any kind sits on its base branch** (`pr`'s `onBaseBranch`): `gh pr list
  --head main` matches any fork's `main` and would mark the row settled with a foreign PR. It answers a
  reliable `null`, so a foreign snapshot stored earlier is cleared. **Protocol skew:** `RequestContext.protocolVersion` is the socket's
  advertised protocol (absent for in-process callers, who speak the current one); `workspace.openReview`
  (and `workspace.branchStatus`, whose callers are always newer) answers a client older than `WORKSPACE_SETTLE_PROTOCOL_VERSION` with `null` for a merged or closed
  review, because such a client reads any review as an open PR and its plan pane would offer *Push
  updates* that creates a new PR — the host snapshot itself still records the true state. For `pr.open`,
  a compare hand-off with `omittedBody` requires `PR_COMPARE_BODY_PROTOCOL_VERSION`. An older client
  receives an error after the push rather than a link it would open without the description; the error
  asks the user to save their edits before reloading. Compare links with a complete body and direct
  forge results are unaffected. **Branch status / push / generate (v87):**
  `workspace.branchStatus` composes the same review lookup + divergence as `openReview` with `git`'s
  `commitsAheadOf` (ahead of the base), `pr`'s `onBaseBranch`, and the provider of origin's push URL (`originUrls`, as `pr.open` reads it); for an
  origin whose push URL differs from its fetch URL the divergence is `countPushTargetDivergence` against the
  push repository, so the counts describe the repository the Push action delivers to — `published` is the divergence answer itself (its remote ref exists), so the two never disagree; when
  the measurement fails it falls back to the tracking ref only for a single-URL origin, and a split origin
  reports `published: null` (unknown) rather than the fetch repository's answer; `workspace.push` stamps activity
  like `pr.open` and drops the worktree's review cache through `pr`; `pr.generate` is composed here —
  `pr` gathers the bounded input (`prDraftInput`), `assist` drafts — so `pr` gains no `assist` edge. **Review
  actions (v88):** `pr.ready` / `pr.merge` / `pr.reopen` / `workspace.deleteRemoteBranch` delegate to `pr` and
  stamp activity like a push; the snapshot follows on the client's next fresh `workspace.branchStatus`
  (a merged review needs the provider's merge time, which only the lookup has). `skipFetch` on
  `workspace.branchStatus` skips only the origin fetch, never the review lookup. **Backfill:**
  the same post-list pass gives records without `lastActiveAt` their
  stamp from the newest chat's `updatedAt` (`listSessions`), else the worktree's `.git` gitfile mtime
  (managed and external worktrees alike — only the Default row, whose `.git` is the repository itself,
  skips to now), through `backfillWorkspaceActivity` — once per record, since the stamp then exists.
  Per-row backfill/review failures are logged and detached list/timer passes always catch their terminal
  rejection; lifecycle maintenance may degrade, but can never become an unhandled host-fatal promise.

## Get right

- Every registered WS command is debug-traced by **method name only** (`ws <method>` / `ws <method>
  failed`); a name absent from the closed handler registry is traced as fixed `ws unknown method` instead.
  Never trace raw unregistered method names, params, or handler error text, which can reflect credentials
  and user-supplied values; see `submodule-server-log`'s privacy rule.
- WS commands return values directly; only events + extension-UI + **`project.updated`** (published from
  the `projects` module's injected publisher) + the workspace lifecycle trio
  (`workspace.created`/`updated`/`removed`, published from the `workspaces` module's injected publisher) +
  the creation pair (`workspace.creationChanged`/`creationRemoved`, from its creation publisher) +
  **`session.deleted`** (published from the agent module's injected publisher) + **`provider.changed`**
  (published from auth's Central/runtime invalidation seam and on a successful provider login) + **`host.updateAvailable`** (published for each
  retained CLI-update lifecycle replacement) use push channels. Every
  **broadcast** push channel a client should hear must be `ws.subscribe`d in the WS
  `open` handler — the push sender skips a socket that is not subscribed, silently. Six channels are deliberately
  **not** subscribed and not broadcast: `feedback.interview`, `feedback.githubStar`, `terminal.data`, `terminal.exit`,
  `terminal.detached` and `search.textResults` are sent with `ws.send` to one addressed client. Adding an addressed channel means
  wiring a publisher, not a subscription.
- **Terminal backpressure never trusts the `drain` event alone.** A backpressured `ws.send` latches the
  client in `terminalBackpressured` and blocks its batchers, and the batcher deliberately retries only on
  `resume()` — so the latch's lift must be guaranteed. Bun's `drain` is the fast path, but a drain lost
  across a system sleep (observed after a macOS hibernate) left the latch set forever: the tab frozen,
  the pty alive, the recorder still current. A 1s reconciler asks the socket itself: with the flag set,
  `getBufferedAmount() === 0` means the drain the OS never delivered (`drainedClientKeys` in
  `terminalSend.ts`), so the host lifts the latch and resumes that client's terminals. A socket with
  buffered bytes stays latched, and a latch whose socket is already gone is left to `close`/`open`.
  Reloading the client always recovered (open clears the flag and resumes), which is why this hid so long.
- **The composer's image budget stays under the inbound frame cap, never the other way round.** Bun
  closes a socket on a frame over `maxPayloadLength` before any handler sees it, taking every open
  request with it, and the client replayed that frame on every reconnect (#671). `maxPayloadLength` is
  `WS_MAX_FRAME_BYTES` (16 MiB, [[module-contracts]]); the 12 MiB `REQUEST_IMAGE_BASE64_BUDGET` leaves
  room under it for the prompt text, and `WsTransport.request` refuses a larger frame before it is sent
  ([[submodule-web-transport]]). Raising the cap instead was tried and rejected: pi echoes a prompt's
  images back through `pi.event` several times, multiplying the outbound volume against the buffer limit
  below (#1179, #1180); providers also reject a whole request near 20 MB.
- **The outbound buffer limit is 256 MiB (`WS_OUTBOUND_BUFFER_LIMIT_BYTES`), well above any reconnect
  resync.**
  - **The default and the failure.** uWS checks the buffered amount *before* each send. Under Bun's
    16 MiB default, a reply over 16 MiB (a screenshot-heavy `session.getMessages`, 39 MB) was accepted,
    and the next send returned `0`, meaning dropped. The reply path reads `0` as a dead socket and
    closes. The page then re-read every mounted transcript on reconnect (`useTranscriptSync`), and the
    same big reply closed the socket again. That loop ran for hours, with every welcome stacking
    another full `session.stateList` scan until each one was abandoned.
  - **Past the limit, the socket is quarantined, then closed.** Every reply and push goes through
    `sendOrQuarantine` (`socketSend.ts`).
    - **On a drop.** A frame refused with `0` on an open socket warns once, with the method or channel and
      the buffered bytes. The warning carries a `SlowConsumerError` (`WS_SLOW_CONSUMER`), so Error
      Tracking counts how often it happens. From then on nothing more is sent to that socket: replies,
      pushes and terminal output are all held back. `-1` means buffered, and is never resent or closed.
    - **Closing.** `settleSlowConsumer` closes the socket gracefully once its buffer is empty, from
      Bun's `drain` or the 1 s reconciler. If it has not drained 30 s after the drop
      (`SLOW_CONSUMER_DRAIN_DEADLINE_MS`), it `terminate`s the socket instead. The page then replays
      its unresolved ids and re-hydrates (Decision 8). A transcript that was streaming repairs at its
      settlement, as after any reconnect.
    - **Why not close at once.** Closing at once was tried and rejected in review. Bun runs the
      `close` handler, and so starts the 60 s replay reap, the moment `close()` is called. A drain
      that keeps making progress resets uWS's own close timeout, and `terminate()` after `close()` is
      a no-op. A probe reader taking 64 KiB every 250 ms kept a closed socket open for 33 s. So a tab
      draining for over 60 s reconnected after its replay results were gone, and a running
      folder-picker request ran twice.
    - **Test-only seam.** `outboundBufferLimitBytes` on `createServer` lowers the limit for the wire
      test only.
  - **`closeOnBackpressureLimit` is rejected.** It closes with 1006 and discards the buffered frame:
    a probe client received 0 frames.
  - **Why finite, why this value.** Memory grows only while a client reads slower than the host writes,
    up to the limit per socket. A limit of `0` (unlimited) would let one slow client exhaust the host.
    A resync larger than 256 MiB brings the loop back. Since #1180 image bytes leave the socket
    (`WireImage` references), so a transcript's size is its text. The limit still covers the
    composer-restore replies that hand images back inline.
  - **Pushes are sent per socket, never by `server.publish` (#1179).** A native topic publish cannot
    name the socket that dropped a frame, and for a frame under 16 KiB it reports the status from
    before uWS drains its queue. So a burst of small pushes could cross the limit, lose its tail
    (`agent_settled` included) and leave the tab streaming forever while it kept talking to the host.
    `publishScoped` and
    `pi.extensionUi`'s audience filter share one `fanOut` loop: subscription, then the socket filter,
    then `sendOrQuarantine`. A test rejects any `.publish(` call in the server source. Addressed sends
    (search results, MCP login, feedback asks) use the same rule. The terminal publisher keeps its
    own latch and treats a quarantined socket as unavailable.
- **A backpressured socket gets stream snapshots conflated, not dropped (#1179).**
  - **Why.** Streaming is O(n²) on the wire: each `message_update` and `tool_execution_update` repeats
    the whole response or output so far. Without conflation, a slow tab piles that up until
    quarantine.
  - **What is held.** `HeldSnapshots` (`heldSnapshots.ts`) lives on the client's `ClientData`. It
    applies after subscription and audience admission. While `getBufferedAmount() > 0`, it keeps the
    newest serialized frame per session's assistant message or tool call, instead of sending it. The
    frame is serialized once per publication. Host observers still see every event.
  - **Barrier.** Before a later frame of the same session (a non-snapshot Pi event, `session.state`,
    or `pi.extensionUi`), it sends that session's held frames synchronously. It keeps going through
    `-1` (accepted) and stops only if the socket is quarantined. A held frame is therefore exactly a
    delayed send.
  - **Flushing in a pause.** Bun's `drain` fires on writable progress, not on an empty buffer: a
    probe saw it fire repeatedly with tens of MiB still buffered. So `drain` and the 1 s reconciler
    flush held frames only at `getBufferedAmount() === 0`. A flush that hits backpressure stops
    there. A drain that leaves held frames waiting or backpressured does not lift the terminal latch
    either, so continuous terminal output cannot keep the buffer from ever emptying
    (`terminalsMayResume`).
  - **Clearing.** Held frames clear on close or replacement, on `session.deleted`, and on quarantine:
    a quarantined socket takes no new snapshot, and the reconciler clears what it held. They never
    carry over to a reconnect.
  - **Rejected.** Assistant `message_end` does not discard a held partial. A mid-stream client that
    missed `message_start` needs that partial to show the reply while it streams; `message_end` alone
    creates the turn only in a chat the client knows is running.
    Stateless skipping was rejected too, because a tool that goes quiet would show stale output until
    it ends. Dropping held frames at the next session boundary was rejected for the same reason.
  - **Bound.** One frame per pending stream key; there is no byte budget. Quarantine stays the safety
    net for everything else.
- The host is the single place features are wired together — features never reach back into it.
- **Every request passes the request guard (`requestGuard.ts`) before routing, else 403 `text/plain`.**
  It closes DNS rebinding and cross-site WebSocket hijacking without a token or account ([[architecture]]
  Decision 7).
  - **`Host`, every route** (`/health` included). Accepted: an IP literal, `localhost`, the bind host when
    it is a name, any `*.ts.net` name, the host names of `publicUrls` (§ Listeners), for a request the relay
    forwarded the relay's own name (§ Relay), and
    `THINKRAIL_ALLOWED_HOSTS` entries (comma-separated, read once at `createServer`; a leading `.` or `*.`
    also admits subdomains, a `:port` and a final dot are ignored, a name with other letters is compared in its
    ASCII form). Behind a trusted proxy the forwarded host is the one
    checked, and `Origin` is compared with it. A missing `Host`
    passes (no browser omits one), a malformed one is refused, and the 403 names the refused host and the
    variable that admits it. A rebinding attacker controls only a DNS name, so an IP literal is never one.
    `*.ts.net` is trusted by default: only Tailscale publishes those records, and `tailscale serve`
    forwards its MagicDNS `Host` even to a loopback-bound host. Dotless names (MagicDNS short names, LAN
    hosts) must be listed, because a hostile DNS search domain could rebind one.
  - **`Origin`, upgrades and access writes** (`/ws`, `/speech`, and every `/access/*` request but `GET` /
    `HEAD`, which signs in, claims, joins or signs out). A present `Origin` must name the request's `Host`
    (`host[:port]`, the `Host` default port read in the origin's scheme); `null` (an agent-written
    `/view/` page, a sandboxed frame) and every other origin are refused. The scheme is not compared: a
    TLS-terminating proxy (`tailscale serve` HTTPS) shows `https://` while the host sees HTTP, and only
    one server listens on a host:port. A missing `Origin` passes: Bun's and Node's `WebSocket` (the e2e
    wire included) send none, and the threat is a browser. Other HTTP routes need no Origin rule: writes
    need a preflight the host never answers (next rule), and cross-origin reads stay opaque without CORS.
    The access writes get one anyway, on top of their non-simple header (§ Access), because they mint
    and drop the session cookies.
  - Same-origin clients pass unchanged: the Vite proxy keeps `Host` and `Origin` (`changeOrigin` off),
    desktop loads `http://127.0.0.1:<port>`, e2e pages load `http://localhost:<port>`.
  - A refusal warns through `logger("host")` with fixed text and a `RequestRefusedError`
    (`HOST_NAME_NOT_ALLOWED` / `HOST_FOREIGN_ORIGIN`), at most once per code per minute, so a hostile
    page cannot flood the support logs; the refused name never enters the log (request-derived).
- **An upload must carry its guard header, else 403:** a font `X-ThinkRail-Request: font-upload`
  (`USER_FONT_UPLOAD_HEADER`), a chat attachment `X-ThinkRail-Request: attachment-upload`
  (`CHAT_ATTACHMENT_UPLOAD_HEADER`). The host sends no CORS, and checks `Origin` only on socket upgrades
  and access writes ([[architecture]] Decision 7). A cross-origin upload needs a CORS preflight — by the `PUT`
  method, and by the non-simple header whatever the method — which both routes answer 405 with no `Access-Control-*` headers, so another
  website's write never leaves the browser; the same-origin client needs no preflight. Never add CORS
  headers to `/fonts/` or `/attachments/`, and keep the header check should either route ever accept a
  simple method such as `POST`. They are the host's only HTTP writes because the alternatives fail the
  features: base64 over the WebSocket hits the 16 MiB frame cap (CJK fonts run past 20 MB, attachments
  to 100 MB) and a pending frame is replayed on every reconnect, and the host's native file dialog cannot
  take a drag-and-drop or a paste and opens on the host's screen, not a remote browser's.
- **Login-shell environment import is opt-in at boot** (`resolveShellEnv: true`, passed by the dev,
  CLI and desktop launchers). Post-mortem: with it on by default, `boot.test.ts` copied the developer's
  login environment — provider API keys included — into the shared `bun test` process (`bun test`
  drops `TERM=dumb`, so the terminal guard never fired). Later faux-model suites then resolved a real
  provider, timed out, and hung the server suite while spending real tokens. Any embedder or test that
  does not pass the flag keeps the environment it was given.
- Separate host processes do not coordinate mutable state or events. They may use the same data directory,
  but each owns independent in-memory sessions, terminals, watchers, and connected clients; persistence
  conflicts are accepted rather than serialized by the host.
- `shutdown()` is safe under concurrent signal/native-quit calls: callers receive one promise, lifecycle
  work runs once, and resource disposal remains ordered after session settling and turn-receipt draining.
- **A client learns that its connection died** (v155, [[submodule-web-transport]]). The upgrade of `/ws`, directly
  or through a relay, marks the client `pings`: its welcome says so, a `ping` frame is answered with `pong`
  before any request handling, and a frame over 256 KB (its bytes, not its length), terminal output too, is announced with `incoming`. A wire
  stream of a paired device's channel is not marked, because the channel pings itself; only a large welcome is announced there too, since every page bounds the wait for its first message. `thinkrail attach`
  uses WebSocket pings on `/ws` and ignores both.
- **A message is run at most once, over a host restart too** (`receivedSends.ts`). The replay cache dies with
  the process, while a client resends every request that has no reply yet: after a crash the same prompt
  would run again. So `session.prompt` / `steer` / `followUp` record a hash of client, request id and
  payload in `received-sends.json` **before** they run (newest 1000), and forget it when the send is
  refused. A resend found there is refused with **`SEND_ALREADY_RECEIVED`**, never answered `ok`: the
  record cannot tell whether the crash came before the message reached the transcript, so the sender gets
  the text back and is asked to look, instead of a prompt that vanished in silence. A record that cannot be
  written is logged and the message still runs.
- **A message reaches a chat this process has not opened yet** (`reopenSession.ts`). A client resends its
  waiting message right after the reconnect, before any transcript read has opened the chat, so a restarted
  host used to refuse it as an unknown session and the message was gone. `session.prompt` / `steer` /
  `followUp` / `abort` (Interrupt stops before it sends) first open the chat from disk; requests that wait
  for the same chat share one opening and continue in arrival order, and an open chat is never waited for: Stop
  must reach its run before the request after it. The access check has already passed by
  then, on the chat's place on disk, so a guest of the chat gets the same. A chat that is not on disk (a new
  one that never got an answer) or was deleted is still refused.
- **A send (prompt/steer/followUp/respondToTool) is acked when ACCEPTED, not when the turn ends**
  (`ackSend`): pi's send methods resolve only at turn end, and a turn can outlive the client's request
  timeout (long tool rounds and multi-minute reasoning turns are routine) — awaiting completion would
  surface a phantom "request timed out" over a healthy turn. A rejection inside the ack window still fails the request (bad
  model / missing key; for `respondToTool` also an unknown/responded/superseded call —
  `assessRespondability`'s loud verdicts, or a response without a value); later faults reach the client
  via the event stream.

### Drift & overwrite

A finding is anchored to `side:"worktree"` (the live file — it follows the code inline). When a *later*
plan step overwrites the reviewed lines, `reanchor` degrades it to `outdated` (`reviews.ts` reanchor),
but `maybeAutoReReview` triggers on SHA-watermark growth, or (the path-list fallback's equivalent, no
sha to watermark) the record reading `unreviewed` while a spent auto cycle still stands on record — see
`todos/SPEC.md`'s auto-cycle durability. The **derived `stale`** condition guards
this — `anchorState === "outdated"` AND the finding's origin sha superseded on its step
(`todos.reviewedShaSuperseded`). Every agent finding carries `origin` (step + session + reviewed sha,
stamped by `fileFinding` from the review the verdict belongs to); `isFindingStale` drops stale findings
from the auto-fix set. The client badge rides a **server-derived, non-persisted
`stale` flag**: `markClientStale` enriches every snapshot crossing to the client (`review.get` +
the `review.changed` broadcast) — the host is the only ring that can, since staleness joins a finding's
`origin` (reviews) to its step's commits (todos). `stale` is never a persisted field.

Preserving the *original* reviewed code was considered and rejected: reconstructing it after the
fact from `reviewedSha` is unsound (the finding's textQuote came from the add-time worktree, which is not
guaranteed to equal that blob), and add-time snapshotting is real storage cost for low value (a finding
whose code was overwritten is usually moot; its prose body survives regardless). If ever needed, the only
sound route is snapshot-at-add, never freeze-on-drift.

### Persisted delta (whole phase)

One optional persisted `ReviewComment` field carries finding provenance: `origin?: { todoId, reviewedSha,
sessionId }` — **landed**. The wire `stale?: boolean` is derived by the host per client snapshot, never
stored. No new tool parameter, no new `status`/`anchorState` enum value.
