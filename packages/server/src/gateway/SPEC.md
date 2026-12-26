---
id: submodule-server-gateway
type: submodule-design
status: active
title: gateway — the team server, one host per person, routing and the model proxy
parent: module-server
depends-on: [module-contracts]
references: [remote-access, submodule-server-spawner, submodule-server-people, submodule-server-host, submodule-server-tls, submodule-server-agent, module-cli, submodule-web-gateway, submodule-web-access]
tags: [remote, public-surface-checked]
---

## Responsibility

The *gateway* role of [[remote-access]] Decision 5 (`thinkrail gateway`, [[module-cli]]): a team server
where people sign in, each gets their own ThinkRail host under their own OS user ([[submodule-server-spawner]]),
every request of theirs is routed to that host, and admin-shared provider keys stay on the gateway behind
a model proxy. It never runs an agent, a workspace or any host feature itself: a person's host is an
ordinary single-owner host ([[remote-access]] Decision 1) that trusts the gateway's signed principal on its
unix socket only ([[submodule-server-host]] § Gateway).

## Boundary

- **Public surface (barrel):** `createGateway`, `GatewayOptions`, `RunningGateway`, `bootGateway`,
  `BootGatewayOptions`, `gatewayLinkUrl`, `requestGatewayAdminLink`, `GatewayAdminLink`.
- `createGateway` is the role itself (tests pass a fake spawner, and a `spawnerChoice` to switch it);
  `bootGateway` is the launcher's: logging, the Spawner setting's backend over `runCommand` (§ State,
  `spawnerSetting.ts`), a stop on SIGINT / SIGTERM; `gatewayLinkUrl` is
  `<origin>/gateway/claim#k=<token>&fp=<linkFingerprint>` (`RunningGateway.linkFingerprint`, so the claim
  page checks the key that answers, as on a host), or `/gateway/join#…&device=1` for one more device of the admin;
  `requestGatewayAdminLink` is `claim-link`'s side of § The way back in.
- **Allowed deps:** `host` (its HTTP layer only: `cleanStart`, `listen` with https and renewal swaps, `certifiedServer`
  for each person's port on the same certificate, the request guard, `forwardedRequest`,
  `createAccessRoutes` over the gateway's own people state, `cookieValue`, `viewTokenOf`), `people` (the flows, the store,
  `createPeopleState`, the link and signed-principal codec), `spawner`, `tls` (the
  certificate manager for `--public`), `access` (`hasHostAccess`, `ANONYMOUS`), `log`,
  `persistence` (`dataDir`), `@thinkrail/contracts` (the gateway wire, [[module-contracts]] § Gateway),
  `@thinkrail/shared` (`CodedError`, the secret-file helpers), `node:net` (`isIP`), Bun.
- **Forbidden:** booting a host in its process (`createServer`, `agent`, any feature module), reading or
  writing a person's data directory, and sending a shared key anywhere but its provider.

## State

Everything lives under the gateway's directory (`<dataDir>/gateway`, `/root/.thinkrail/gateway` for a root
gateway), written 0600 through a temporary file and a rename. A change of providers, tokens, ports or
`host-spawners.json` counts only once it is written, so one that failed can be tried again. One of
these, or `removals.json` or `held-hosts.json`, that cannot be read stops the start (`GATEWAY_STATE_UNREADABLE`, naming it): an
empty guess would bring back a removed person's host, a revoked token or a second host.

- `spawner.json` — the **Spawner: OS users / containers** setting, `{ kind: "os-user" }` (also when the
  file is absent) or `{ kind: "container", engine: "docker" | "podman", image, network? }`, read at boot
  (`readSpawnerSetting`, `isSpawnerKind` guarding the kind; anything unreadable is `SPAWNER_INVALID_SPEC`
  and the gateway does not start). `gatewaySpawner` builds the backend through `createSpawner(kind, …)`
  ([[submodule-server-spawner]] § Choosing a backend) with the layout its specs need: the OS-user socket in
  the person's runtime directory and the data dir in their home (`OS_USER_LAYOUT`), or the container
  socket under `/run/thinkrail-containers/<user>/` and the data dir under the container's home. It is set
  by `thinkrail gateway --spawner …` ([[module-cli]] § Team gateway; `bootGateway({ spawnerSetting })` builds
  it first and keeps it) or by the admin page's Spawner control (the admin API's `spawner`,
  `GatewayOptions.spawnerChoice`): the new setting's backend is built first — one it refuses, an image it
  cannot use, changes nothing (`invalid-request`) — then written and used for every host started from then
  on. **Running hosts keep theirs until restarted:** a restart, or a start once the host is seen stopped,
  uses the new one; `GatewayHost.outdated` names the earlier setting of a host that still runs, or cannot be
  asked, so the page blames the right engine. The gateway keeps the setting beside the backend
  `SpawnerChoice.build` answers, which stays the builder's own object (a class instance works).
  **Data does not move:** an OS-user host keeps its data in the person's home, a container host in its own
  volume, so a person starts empty on a backend they never used and finds the old data when the setting goes
  back.
- `host-spawners.json` — where something of a person's may still run: the setting their host was last
  launched under (`host`) and those whose backend gave them an account that outlives it (`accounts`; a backend
  with `retire`, so OS users). **Decision: one record decides which backend is asked, and unknown means refuse.**
  - Written before a launch, once the backend answered `status`: a launch that cannot be recorded does not
    happen, and a backend that never answered is not recorded, so switching back from it works.
  - `host` is cleared only once that backend's `stop` succeeded, `accounts` only once a removal closed them. A
    status read has no effect at all: it stops nothing, writes nothing and forgets nothing.
  - A start, stop, restart, removal and status go to the recorded backend, after a gateway restart too. A
    host seen stopped under an earlier setting is stopped there for good, then the record moves on, only when
    somebody acts: the next start, or an admin's stop or restart. So an earlier engine is given up only after
    each person's host was started, stopped or restarted since the switch.
  - While the recorded backend does not answer or cannot be built, the host's status is unknown and every
    action on it is refused; none falls back to the current setting. Its engine has to come back first. *Why:*
    a second host for one person, or a removal that closes the wrong backend, is worse than a refused start.
    An admin who gave an engine up for good, and knows none of its hosts run, sets the person's `host` to
    `null` in the file while the gateway is stopped.
  - `PersonHosts` runs one launch, stop or removal at a time per person across backends. A Stop ends
    every start asked for before it, which is refused and never starts the host again. It then **holds** until an
    admin presses Start or Restart (`held-hosts.json`): no request, guest question or gateway restart starts the
    host meanwhile, every open connection to it ends at once, also when the stop itself fails, the admin's list says so (`GatewayHost.held`, also after a stop that failed), a page opened on it goes to the gateway, and the
    handoff there answers `host-stopped`, which that page explains with a Try again. A Restart asks for its own start at once, so the requests waiting before and during it share that
    one start under the new setting. That start waits for the stop and fails with it, so a host that could not be
    stopped is not launched over; the next request tries again.
- `access/` — the gateway's own people store, identity and owner token ([[submodule-server-people]]); its
  people are not any host's people. In-memory sessions, invites and joins end with the process, as on a
  host; a browser signs in again with its device key. The owner token serves only § The way back in.
- `local/gateway.sock` — the 0600 socket for commands of the gateway's own user, in a 0700 folder made at
  boot (§ The way back in).
- `providers.json` — the shared providers `{ id, name, kind, baseUrl, models, apiKey, createdAt,
  updatedAt }`. The key is write-only: no answer of the admin API, no push and no log carries it; an edit
  without a key keeps the stored one only while the base URL stays at the same origin, else it is refused, so
  a key never reaches a service it was not given for. `id` is minted from the name (lowercase, dashes), never
  one `usage.json` still counts under, and never changes.
- `model-tokens.json` — one model-proxy token per person, `trg_` + 32 random bytes, issued on first need;
  an admin revocation replaces it with `{ revokedAt }`, and restoring issues a new token, so a leaked old
  one stays dead. Lookup is by SHA-256 of the token.
- `removals.json` — people whose removal has begun and not finished (§ People and hosts), so a failed or
  interrupted one still refuses their host after a gateway restart.
- `held-hosts.json` — people whose host an admin stopped and nobody started since; a removal's end drops theirs.
- `usage.json` — per person and provider: requests, input, output, cache-read and cache-write tokens and
  the last use, written at most every 2 s and on stop.
- `host-ports.json` — each person's port from `--host-ports` (`{ version: 1, people: { <id>: port },
  retired: [port] }`):
  the lowest free one the range never handed out, given on first need and kept for good. The gateway
  listens on a new port before it keeps it, so one another program holds is skipped for that person and
  stays available for a later one; a person's own port, once kept, is never replaced (their handoff is
  `host-failed` while it is busy). A removed person's port
  is never given to anyone else, because the browser keeps that origin's storage (the workbench's local
  state, an extension's) and would hand it to the next holder. A port outside the configured
  range is retired: its person gets a new one, and it is never given again, also once the range includes it.
  The retirement is written once the gateway listens and before it serves any person's port, so a launch that
  fails (a busy port) and is reverted costs nobody theirs. A record that cannot be read stops the start
  (`GATEWAY_STATE_UNREADABLE`), since guessing would give ports out twice. A range with no port left
  answers the handoff `host-failed` (`GATEWAY_PORTS_EXHAUSTED`, logged).
- `links/<osUser>.json` — each person's gateway link `{ version: 1, personId, name, secret }`, created once:
  the spawner installs a copy owned by the person in a root-owned directory, which their host reads with
  `--gateway-secret-file`. One secret per person, so a person who reads their own (their agent can) can
  forge principals only to their own host.

## Origins

**Decision: one origin per person's host** ([[remote-access]] Decision 7). The gateway keeps its own port
for itself — claim, join, sessions, the admin API and page — and serves each person's host on a port of its
own on the same name, so code a host serves (its extensions' web halves) never runs in the gateway's
origin or another person's. One IP or domain certificate covers every port (`certifiedServer` per port on
the gateway's certificate manager, swapped on renewal like the main listener). *Why:* on one shared origin
(as first built) a person's host UI, extensions included, ran beside the gateway session and could call
the admin API with an admin's cookie, and once Share exists it could act as a visiting guest on that
guest's own host. A browser shares cookies across a name's ports, so origins alone do not isolate: every
port reads only its own cookie, sessions are bound to their port, and `Origin` is checked.

- **Handoff.** Signing in happens on the gateway origin only. `POST /gateway/handoff` (the access request
  header; the request guard checks `Origin` on every write there) by a signed-in person, with a
  `GatewayHandoffRequest` body (at most 4 KiB), picks the port: their own when it names none (allocated on
  first need), or another person's for a guest (§ Guests). It binds that port's listener if needed (every
  handed-out port of the range is bound at start, a removed person's too, where it only sends people to sign in) and answers
  `GatewayHandoff { origin, token, expiresAt }`: a token of 32 random bytes for that person's gateway
  session and that port, single-use and valid 60 s (`HostSessions`, in memory). The gateway page form-posts
  it to `<host origin>/gateway/sign-in` (`token=…` and `next=<path>`, at most 4 KiB), which refuses any
  `Origin` but the gateway's (its public origin for that name, or the same name at the gateway's port) and
  uses the token up whatever happens. A good one sets `tr_gateway_host_<port>` (`HttpOnly; SameSite=Strict;
  Path=/`, `Secure` on https, no `Max-Age`) and answers 303 to `next` when it is a same-origin path
  (`isGatewayNextPath`: `/…`, never `//` or a backslash), else `/`; anything else is 403. The form's action
  carries the page's fragment, which the browser keeps across the 303, so a Share link's `#k=…` reaches the
  host page without any server seeing it. Cookies never cross origins: no response on one port sets another's.
- **Host sessions are aliases.** The cookie's value is a fresh random alias of the gateway session the
  token was minted for, bound to its port. Every request on the port resolves the gateway session behind
  it, so signing out on the gateway, a removed person, a revoked device and a gateway restart end it too;
  the first three also close the sockets it relays at once (`SocketRelay.closeFor`), and a request or socket
  that waited for the host to start is refused when the session ended meanwhile.
  Redeeming again for the same session and port answers the same alias (one browser, one cookie jar), with the
  newer invite if it brings one: several tabs return at once after a gateway restart, and replacing the alias
  would refuse the page code the others are still loading.
- **A person's port** routes only to that person's host, for that person's own session or a guest's
  (§ Guests): it reads only its own cookie, and an alias of another port is nobody. Without a session a
  navigation goes to the gateway origin's `/gateway/?port=<port>&next=<path>` (which hands the person off
  to that port again; a port nobody holds sends to `/gateway/` alone), `GET /access/whoami` answers the
  gateway's anonymous whoami — so a host page whose session ended, after a gateway restart too, reloads into
  that by itself ([[submodule-web-access]] § Boot) — and anything else is 401. `/gateway/*` there is the gateway's (`sign-in`; the rest 404), never a host's, so the socket-only
  routes (`/gateway/models`, `/gateway/guest`) stay socket-only.
- **Forwarding.** HTTP is forwarded with `fetch({ unix })` to the host's socket (`PersonHosts.reach`:
  `spawner.ensure` once, however many requests ask, then the socket it answered: a path the person can
  neither replace nor redirect, [[submodule-server-spawner]] § The held socket), bodies streamed both ways and
  `decompress: false`; a WebSocket upgrade is accepted and relayed message by message to a Bun client over
  `ws+unix://<socket>:<path>`. Each request and each relayed upgrade carries a fresh
  `x-thinkrail-gateway-principal` for the visitor, method and target, replacing any the browser sent. The
  gateway's cookies (`tr_gateway_*`) are taken out of `Cookie` and a host's `Set-Cookie` for them is
  dropped, so a host never sees or plants a gateway session. `Host` is set to the public name the guard
  checked, whatever name a reverse proxy in front called the gateway by. A bodiless request that fails on the socket
  forgets the host and ensures it once more; anything else forgets it too and answers 502, a start that
  fails 503. A host that crashes or goes away under an open relayed WebSocket, or does not answer a new
  one, is forgotten as well, so a page that only reconnects its WebSocket also finds the socket of the host
  its supervisor restarted.
- **Previewed pages** (`/view/~<token>/…`, [[submodule-server-host]]) load their files from an opaque origin,
  which sends no cookie. On a person's port such a `GET` / `HEAD` without a session goes to that person's host
  unsigned: the view token in the URL is its only credential there, for one folder and at most 15 minutes. It
  reaches only a host the gateway already has running, never starts one (a page load then goes to sign in, a
  file of it is 401), and is 401 once the person's removal
  has begun. Signing out on the gateway does not end a token early.
- **The gateway origin** serves `/gateway/` (the admin surface's page and assets from
  `<staticDir>/gateway/`, [[submodule-web-gateway]], any unknown path answered with `gateway.html`, every
  answer `frame-ancestors 'none'` and `X-Frame-Options: DENY` so a host page cannot frame it),
  `/gateway/access/*` (the access routes of [[submodule-server-host]] § Access over the gateway's people,
  session cookie `tr_gateway_session`), `/gateway/handoff` and `/gateway/api/*`. It routes nothing to a
  host: another navigation goes to `/gateway/`, anything else is 404.
- **The admin API accepts only the gateway origin:** an `Origin` other than the request's own, or a
  `Sec-Fetch-Site` other than `same-origin` / `none`, is `foreign-origin` (403) before the admin check, and
  a mutation also needs the access request header, which no simple cross-origin request can carry.
- The request guard applies on every port as on a host: upgrades and writes must come from their own
  origin (the sign-in post excepted, checked as above). Person hosts get the public host names in
  `THINKRAIL_ALLOWED_HOSTS`, since the gateway forwards the browser's `Host` and `Origin` and the host checks
  them again. The model proxy is on neither origin (below). Behind a reverse proxy, the proxy must serve
  each host port as itself, and the gateway needs `--domain` to know its public origin.

## Guests

**Decision: another gateway person reaches a person's host only through that host's own grants.** Share
on a gateway person's host ([[submodule-server-host]] § Share) mints its link on that host's port; the
gateway never decides who may see what there, it only asks. *Why:* the grants, their scope and their
revocation live on the owner's host, which already filters every catalog and push by them; a second copy
on the gateway would drift.

- **Arriving.** A guest (B) opens A's link at A's port without a session there; the redirect carries the
  port and path through `/gateway/` (and the browser the link's fragment). Signed in on the gateway, the
  page asks `POST /gateway/handoff { port, inviteId }`, `inviteId` being the link token's SHA-256 (never the
  token). The gateway asks A's host over its socket, as A, `GET /gateway/guest?person=<B>&invite=<id>`
  (`PersonHosts.guestOf`, starting A's host if it is stopped, and asking once more when the known socket is
  dead; a refusal, a silent host or one an admin stopped meanwhile is not asked again): a live grant for `gateway:<B>` or a live
  invite there hands B off (`forbidden` otherwise and for a removed person's port, `not-found` for one
  nobody ever held), and the alias
  remembers the invite.
- **Routing.** On A's port the visitor is B and the gateway signs B's id, never A's, for every request and
  relayed socket; A's host sees B as the person holding `gateway:<B>`, or nobody
  ([[submodule-server-people]] § Gateway-spawned hosts). `/access/*` (no upgrade) always passes — the
  join, its status polls, whoami — since A's host answers it as it would an anonymous browser. Anything
  else asks A's host first, on every request and never cached: a live grant passes; a live invite lets
  reads (`GET` / `HEAD`, no upgrade) through, which the Join page needs; otherwise a navigation goes back
  to `/gateway/?port=…` (where the handoff now says "not shared") and the rest is 403.
- **Joining.** The Join page, told by whoami that the request is gateway-signed with no grant, joins without
  a device key (`/access/gateway-join`, [[submodule-web-access]]), so the grant binds to `gateway:<B>`; once
  A approves B's code the next request finds the grant.
- **Revocation** on A's host cuts B off at once: A's host closes B's connections, so the relayed sockets
  close, and the next request finds no grant. Removing B from the gateway ends B's sessions and closes
  B's relayed sockets everywhere, A's port included (`SocketRelay` keys them by visitor). Removing A also
  closes every guest's socket on A's host (`SocketRelay.closeHost`).

## People and hosts

**Decision: from the moment an admin removes a person, their host can only be closed.** `remove-person` first
records the removal (`GatewayStore.beginRemoval`), and `PersonHosts.allowed` is false from then on: `reach`
refuses, so no guest, reconnect, waiting request or admin Start brings the host back, and a start already
under way is refused when it resolves. Their model token names nobody from then on, even if dropping it from the file failed. The close waits for that start and goes to every backend the person's
record names (§ State, `host-spawners.json`), their earlier OS account included; a close that failed is tried
again there, also after the Spawner setting changed, the host was seen stopped or the gateway restarted. Their port then answers as if nobody were signed in, so a guest's page goes back to
`/gateway/`, whose handoff is `forbidden`. *Why:* the person stays listed until their account is closed, and a
guest's page asks again the moment its connection drops.

A person being removed gets no handoff and no new device link either, so nothing of theirs opens until the
removal is done.

- The first claim makes the claimer the gateway's admin (the owner person, role `owner`); `thinkrail
  gateway` prints the claim link while there is none. The admin invites people (`full`, or `owner` for
  another admin) with approval required, and approves the code each joiner tells them.
- **A person has as many devices as the admin approves.** `invite { forPersonId }` makes a link that adds
  one to that person (never a new person, whatever its other fields), approved by its code like any join.
  Every device of theirs reaches the same host, OS account and port, so a lost browser costs nobody their
  chats: the admin adds the new one and revokes the lost one.
- A person's spec: `osUserForPerson(id)`, the socket and data dir of the Spawner setting's layout (by
  default `/run/thinkrail/<user>/host.sock` and `/home/<user>/.thinkrail`; `personSocket` and
  `personDataDir` replace them), the link file, and the env above. After every
  start the gateway pushes the person's models (below).
- The admin API (the gateway origin only, `hasHostAccess(admin)`, `POST` with the access request header,
  answers the whole `GatewayState`): `invite`, `cancel-invite`, `approve`, `deny`, `revoke-device` (people's
  revocation, then that device's relayed sockets close; the admin person's last device is refused, since
  nobody else could let them back in), `remove-person` (their devices, sessions and invites end and
  their relayed sockets close at once, their token is forgotten, their host and OS account are closed for good,
  [[submodule-server-spawner]] § Removing a person, and only then they leave the list; a step that fails, or a
  gateway that stops midway, leaves them listed without access, so the admin can remove them again; their host sessions end with their gateway sessions, their port stays
  retired, and the files stay for the admin), `host` (`start` / `stop` / `restart` through the spawner), `provider`,
  `remove-provider`, `model-access`, `spawner` (§ State; `invalid-request` on a gateway whose backend is
  fixed). `GET state` asks `spawner.status` for every person; a spawner
  failure is the host's `error` code. Refusals are `{ error: GatewayErrorCode }`.

### The way back in

An admin who lost their only browser has nobody to invite them, so `thinkrail claim-link`
([[module-cli]] § Claim link), run as the gateway's user, prints a one-time link: `POST /admin-link` on
`local/gateway.sock` with the owner token mints it with `mintOwnerLink` ([[submodule-server-people]]), the
link `thinkrail serve` gives, with its expiry and single use: a claim while there is no admin, else a join
that adds a device to the admin. The gateway logs that one was made, never the link.

- **Opening the directory is the credential.** Its user can already rewrite the people store, so this adds
  no power. Members, guests, their hosts and their agents run as other users or in containers, where the
  directory is closed to them.
- **A socket, not the TCP port,** so the owner token opens nothing over the network, and the command never
  sends it to another program that took the port while the gateway was down.
- A data directory path too long for a socket (over 103 bytes) starts the gateway without this, with a warning.

## Model proxy

`/llm/<provider>/<rest>` on `127.0.0.1:<llmPort>` (`--llm-port`, 24241). A person's host reaches it there
because it runs on the same machine; the token, not the loopback, is the credential, since any local user
can reach TCP loopback ([[remote-access]] Decision 3).

- **Container hosts** do not share the machine's loopback. When a host's spawner answers `hostAddress`
  (the container backend: its network's host-side gateway from `network inspect`,
  [[submodule-server-spawner]] § Container backend), the proxy also listens on that one address and the same
  port, bound on the first such host's start and kept until the gateway stops, and that host's models push
  names `http://<address>:<llmPort>`. *Decision:* never `0.0.0.0` or `::` (refused even if the spawner said
  so): the bridge's address reaches only this machine and its containers, and each person's token still
  decides every request, so a container reaching another person's token is the only way in, as on
  loopback. The host's firewall must let the container network reach that port. A spawner whose address
  cannot be found or bound pushes no shared providers to its hosts (logged); their own keys keep working.

- The token comes from `x-api-key` or `Authorization: Bearer`; an unknown or revoked token, or one whose
  person is gone, is 401 and an unknown provider 404, before anything is sent upstream. Errors are shaped
  `{ type: "error", error: { type, message } }`, which both SDKs surface.
- **Only the shared models run.** The only request passed on is a `POST` to the path pi uses for the
  provider's kind, `/v1/messages` (Anthropic) or `/chat/completions` (OpenAI-compatible); anything else on
  the account — files, batches, billing — is 404. Every model the body names (`model`, and the
  `models`, `fallbacks` and `tools[].model` a provider may switch to or run) must be on the admin's list,
  else 403; an Anthropic provider shared with every built-in model has no list. The body goes on as it was
  parsed, so what was checked is what is sent, a repeated key included. There is no spending limit per
  person: usage is counted, not capped.
- Upstream is the provider's `baseUrl` plus that path and the query. The person's credentials, cookies,
  hop-by-hop and forwarding headers and `Accept-Encoding` are dropped; the key is set as `x-api-key`
  (Anthropic) or `Authorization: Bearer` (OpenAI-compatible). The answer streams through untouched while
  `UsageMeter` reads usage off it: SSE `data:` events or a JSON body, Anthropic Messages (`message_start`
  then the cumulative `message_delta`), OpenAI Chat Completions (`usage` chunk) and Responses
  (`response.completed`); later counts replace earlier ones. One request is recorded when the body ends
  or is cancelled, with zero tokens when the provider reported none.
- **The person's host side:** after each start, and for every running host when providers or a person's
  access change, the gateway `PUT`s `/gateway/models` on the host's socket, signed as the host's own
  person, with `{ providers: [{ id, name, kind, baseUrl: <proxy>/llm/<id>, apiKey: <token>, models }] }`
  (empty while revoked, or while the proxy is not served where that host reaches it), never following a
  redirect the host answers and never waiting more than 10 s for it (nor for a guest question), so one stuck host
  holds up nobody else; the host writes them as `gateway-<id>` pi providers
  ([[submodule-server-agent]] `gatewayModels`). The real key never enters a person's host, and the person's own subscriptions, keys,
  Central and custom endpoints keep working there beside the team's.

## Runtime: root, for now

The gateway runs as root: `thinkrail gateway` refuses otherwise. Provisioning (`useradd`, the runtime
directories, `systemd-run`) needs root, and so does reaching a person's socket afterwards: it sits in
`/run/thinkrail/<user>/`, mode 0700 and owned by the person, and the gateway connects to its own hard link
beside that directory ([[submodule-server-spawner]] § The held socket), which only root can make. The
commands run directly (`runCommand`, never a shell). The sudoers alternative in
[[submodule-server-spawner]] § Privileges covers every provisioning command for a dedicated
`thinkrail-gateway` user, but not that connect; a non-root gateway needs the person's runtime directory
group-traversable by a gateway group (setgid), the socket group-writable and a link directory of its own,
which neither the spawner nor `serve` does yet. Until then, a root gateway is the supported deployment; only the per-person hosts, never
the gateway, run people's agents.

Under OS users each person's host runs the gateway's own executable as that person, so every folder on its
path, and the file, must be open to other users. `bootGateway` checks that for the setting it starts with and
for one the admin page switches to (`requireSharedBinary`, symlinks followed): a closed one is
`SPAWNER_INVALID_SPEC` naming the file or folder, and the gateway does not start. *Why:* a home folder is
often closed (`/root`, new homes on Debian and Ubuntu), and without the check each person's host failed with
a start timeout that names nothing. It reads mode bits only, not ACLs.
