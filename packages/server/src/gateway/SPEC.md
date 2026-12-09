---
id: submodule-server-gateway
type: submodule-design
status: active
title: gateway — the team server, one host per person, routing and the model proxy
parent: module-server
depends-on: [module-contracts]
references: [remote-access, submodule-server-spawner, submodule-server-people, submodule-server-host, submodule-server-tls, submodule-server-agent, module-cli, submodule-web-gateway]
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
  `BootGatewayOptions`, `gatewayClaimUrl`.
- `createGateway` is the role itself (tests pass a fake spawner); `bootGateway` is the launcher's: logging,
  the OS-user spawner over `runCommand`, a stop on SIGINT / SIGTERM; `gatewayClaimUrl` is
  `<origin>/gateway/claim#k=<token>&fp=<linkFingerprint>` (`RunningGateway.linkFingerprint`, so the claim
  page checks the key that answers, as on a host).
- **Allowed deps:** `host` (its HTTP layer only: `listen` with https and renewal swaps, the request guard,
  `forwardedRequest`, `createAccessRoutes` over the gateway's own people state, `cookieValue`), `people`
  (the flows, the store, `createPeopleState`, the link and signed-principal codec, the 0600 file
  helpers), `spawner`, `tls` (the certificate manager for `--public`), `access` (`hasHostAccess`), `log`,
  `persistence` (`dataDir`), `@thinkrail/contracts` (the gateway wire, [[module-contracts]] § Gateway),
  `@thinkrail/shared` (`CodedError`), Bun.
- **Forbidden:** booting a host in its process (`createServer`, `agent`, any feature module), reading or
  writing a person's data directory, and sending a shared key anywhere but its provider.

## State

Everything lives under the gateway's directory (`<dataDir>/gateway`, `/root/.thinkrail/gateway` for a root
gateway), written 0600 through a temporary file and a rename:

- `access/` — the gateway's own people store, identity and owner token ([[submodule-server-people]]); its
  people are not any host's people. In-memory sessions, invites and joins end with the process, as on a
  host; a browser signs in again with its device key.
- `providers.json` — the shared providers `{ id, name, kind, baseUrl, models, apiKey, createdAt,
  updatedAt }`. The key is write-only: no answer of the admin API, no push and no log carries it; an edit
  without a key keeps the stored one. `id` is minted from the name (lowercase, dashes) and never changes.
- `model-tokens.json` — one model-proxy token per person, `trg_` + 32 random bytes, issued on first need;
  an admin revocation replaces it with `{ revokedAt }`, and restoring issues a new token, so a leaked old
  one stays dead. Lookup is by SHA-256 of the token.
- `usage.json` — per person and provider: requests, input, output, cache-read and cache-write tokens and
  the last use, written at most every 2 s and on stop.
- `links/<osUser>.json` — each person's gateway link `{ version: 1, personId, name, secret }`, created once:
  the spawner installs a copy owned by the person beside their socket, which their host reads with
  `--gateway-secret-file`. One secret per person, so a person who reads their own (their agent can) can
  forge principals only to their own host.

## Routing

One https origin (or `--behind-proxy` on loopback) serves:

- `/gateway/` — the admin surface's page and assets from `<staticDir>/gateway/` ([[submodule-web-gateway]]),
  any unknown path answered with `gateway.html`; `/gateway/access/*` — the access routes of
  [[submodule-server-host]] § Access over the gateway's people (whoami, challenge, session, claim, join,
  join-status, sign-out), with the session cookie `tr_gateway_session`; `/gateway/api/*` — the admin API.
- Every other path, for a request whose `tr_gateway_session` names a person, goes to that person's own host
  (`PersonHosts.reach`: `spawner.ensure` once, however many requests ask, then the known socket). HTTP is
  forwarded with `fetch({ unix })`, bodies streamed both ways and `decompress: false`; a WebSocket upgrade
  is accepted and relayed message by message to a Bun client over `ws+unix://<socket>:<path>`. Each request
  and each relayed upgrade carries a fresh `x-thinkrail-gateway-principal` for its person, method and
  target, replacing any the browser sent. The gateway's cookies (`tr_gateway_*`) are taken out of `Cookie`
  and a host's `Set-Cookie` for them is dropped, so a host never sees or plants a gateway session. A
  bodiless request that fails on the socket forgets the host and ensures it once more; anything else
  answers 502, a start that fails 503.
- With no session: `/access/*` is the gateway's own access routes too, so a host page left open across a
  gateway restart signs in again with its stored device key and reconnects; a navigation goes to
  `/gateway/`; anything else is 401.
- `/llm/*` is 404 there: the model proxy listens on loopback only (below).
- The request guard applies as on a host; upgrades and every write under `/gateway/` or `/access/` must
  come from their own origin. Person hosts get the public host names in `THINKRAIL_ALLOWED_HOSTS`, since
  the gateway forwards the browser's `Host` and `Origin` and the host checks them again.

Only a person's own host is routed today. Reaching another person's host (Share, [[remote-access]]) is
the host's side already — a person holding the `gateway:<id>` identity there is that gateway person — but
needs a route and its own origin per host (Decision 7), which the gateway does not have yet.

**Known limit — one origin.** The admin surface and every person's host share the gateway's origin, so
code a person's host serves (its installed extensions' web halves) runs beside the gateway's session
cookie; an admin's own host's extensions can therefore call the admin API as the admin. Agent-written
`/view/` pages are sandboxed and cannot. Per-host origins close this with Share.

## People and hosts

- The first claim makes the claimer the gateway's admin (the owner person, role `owner`); `thinkrail
  gateway` prints the claim link while there is none. The admin invites people (`full`, or `owner` for
  another admin) with approval required, and approves the code each joiner tells them.
- A person's spec: `osUserForPerson(id)`, the socket `/run/thinkrail/<user>/host.sock`, the data dir
  `/home/<user>/.thinkrail` (`personDataDir` replaces it), the link file, and the env above. After every
  start the gateway pushes the person's models (below).
- The admin API (`hasHostAccess(admin)`, `POST` with the access request header, answers the whole
  `GatewayState`): `invite`, `cancel-invite`, `approve`, `deny`, `remove-person` (people's removal, then the
  person's relayed sockets close at once, their token is forgotten and their host stopped; the OS account
  and files stay for the admin), `host` (`start` / `stop` / `restart` through the spawner), `provider`,
  `remove-provider`, `model-access`. `GET state` asks `spawner.status` for every person; a spawner
  failure is the host's `error` code. Refusals are `{ error: GatewayErrorCode }`.

## Model proxy

`/llm/<provider>/<rest>` on `127.0.0.1:<llmPort>` (`--llm-port`, 24241). A person's host reaches it there
because it runs on the same machine; the token, not the loopback, is the credential, since any local user
can reach TCP loopback ([[remote-access]] Decision 3).

- The token comes from `x-api-key` or `Authorization: Bearer`; an unknown or revoked token, or one whose
  person is gone, is 401 and an unknown provider 404, before anything is sent upstream. Errors are shaped
  `{ type: "error", error: { type, message } }`, which both SDKs surface.
- Upstream is the provider's `baseUrl` plus `<rest>` and the query. The person's credentials, cookies,
  hop-by-hop and forwarding headers and `Accept-Encoding` are dropped; the key is set as `x-api-key`
  (Anthropic) or `Authorization: Bearer` (OpenAI-compatible). The body streams through untouched while
  `UsageMeter` reads usage off it: SSE `data:` events or a JSON body, Anthropic Messages (`message_start`
  then the cumulative `message_delta`), OpenAI Chat Completions (`usage` chunk) and Responses
  (`response.completed`); later counts replace earlier ones. One request is recorded when the body ends
  or is cancelled, with zero tokens when the provider reported none.
- **The person's host side:** after each start, and for every running host when providers or a person's
  access change, the gateway `PUT`s `/gateway/models` on the host's socket, signed as the host's own
  person, with `{ providers: [{ id, name, kind, baseUrl: <proxy>/llm/<id>, apiKey: <token>, models }] }`
  (empty while revoked); the host writes them as `gateway-<id>` pi providers ([[submodule-server-agent]]
  `gatewayModels`). The real key never enters a person's host, and the person's own subscriptions, keys,
  Central and custom endpoints keep working there beside the team's.

## Runtime: root, for now

The gateway runs as root: `thinkrail gateway` refuses otherwise. Provisioning (`useradd`, the runtime
directories, `systemd-run`) needs root, and so does reaching a person's socket afterwards: it sits in
`/run/thinkrail/<user>/`, mode 0700 and owned by the person, so only that person and root can open it. The
commands run directly (`runCommand`, never a shell). The sudoers alternative in
[[submodule-server-spawner]] § Privileges covers every provisioning command for a dedicated
`thinkrail-gateway` user, but not that connect; a non-root gateway needs the person's runtime directory
group-traversable by a gateway group (setgid) and the socket group-writable, which neither the spawner nor
`serve` does yet. Until then, a root gateway is the supported deployment; only the per-person hosts, never
the gateway, run people's agents.
