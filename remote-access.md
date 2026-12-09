---
id: remote-access
type: architecture-design
title: Remote access — hosts, people and clients across machines
status: draft
parent: architecture
references: [submodule-server-access, submodule-server-people, submodule-server-agent, submodule-web-chat, module-contracts, submodule-server-host, submodule-web-access, submodule-server-tailscale, submodule-server-spawner, submodule-server-tls, module-cli, module-channel, submodule-channel-link, submodule-server-relay, submodule-server-push, submodule-web-shell-mobile, submodule-web-notifications, module-desktop, submodule-desktop-hosts, submodule-web-host-shell, submodule-web-host-surface, submodule-server-gateway, submodule-web-gateway, submodule-cli-attach]
tags: [architecture, remote]
---

## Goal

A ThinkRail host and the clients that drive it may run on different machines: a laptop or browser on
the user's own server, a phone on the user's Mac, a team on one server where each person keeps their own
space. Several clients connect to one host, and one client connects to several hosts. No ThinkRail-run
service exists anywhere: everything is on machines the user controls, plus standard pieces they already
trust (Let's Encrypt, the browser's Web Push service, optionally Tailscale).

This spec records the decided architecture. **Built today:** the authorization seam: every wire method,
byte route and side socket passes one check ([[submodule-server-access]], [[module-contracts]] § Method
access), and the host keeps every client in one transport-free registry ([[submodule-server-host]]).
**People, devices, the owner token, claim and invites** ([[submodule-server-people]],
[[submodule-server-host]] § Access, [[submodule-web-access]]): the host has an Ed25519 identity; the
local owner is the holder of its owner token; a person holds a host-wide role and browser devices
(non-extractable WebCrypto keys) that sign in with a challenge; a fresh host is claimed once, people join
by a one-time link the owner approves by a code, and revoking a device or a person ends its connections at
once. **Tailscale mode** ([[submodule-server-tailscale]], [[submodule-server-people]] § Tailscale mode):
when the owner turns it on, a request from a tailnet address is attributed through LocalAPI WhoIs — and,
behind `tailscale serve` with serve trust on, by the headers serve sets, from loopback only — to the person
its login belongs to; the owner's own logins are the owner, and an unknown login becomes a person with
the chosen role or a join the owner approves. **A host on a VPS** ([[module-cli]] § Headless host,
[[submodule-server-tls]], [[submodule-server-host]] § Listeners): `thinkrail serve` runs headless and prints
its fingerprint, public URLs and, while unowned, a claim link with a terminal QR (`thinkrail claim-link`
mints another); `--public` serves https with a Let's Encrypt certificate for the public IP or a domain
(renewed and swapped in without a restart, port 80 for http-01 and the redirect), `--behind-proxy` trusts a
loopback reverse proxy's forwarded headers, and `--install` makes it a user service. `whoami` and
`access.state` advertise the public URLs, invite links use them, and credential cookies are `Secure` on
https. **The end-to-end channel** ([[module-channel]], [[submodule-server-host]] § Channel,
[[submodule-channel-link]]): the host binds an X25519 channel key to its identity and advertises both;
its `/channel` endpoint admits a paired device by its key, checks the release in the handshake
(Decision 9), and serves the device's wire clients, byte routes and voice input over the channel's
streams through the same client lifecycle and request handler as its sockets, never reading a cookie;
revocation closes the channel. An installed client pairs over HTTPS with the same claim or invite links
(`pairDevice`), keeps a reconnecting channel to a pinned host (`openHostLink`), and serves the unchanged
web app against it from a credential-guarded loopback entry point (`serveEntryPoint`); the endpoint
admits 30 handshakes a minute per address. **A terminal client** ([[submodule-cli-attach]]): `thinkrail attach` lists a host's projects,
workspaces and chats with their state and attaches to one — the transcript streaming in, a composer that
prompts or steers, the `ask_user_question` card — either as the local owner (the data dir's owner token)
or, paired once through a claim or invite link (the host's fingerprint checked first when the link carries
it, the device key a 0600 file), over the channel. **Links pin the
host:** every claim and invite link carries the host key's SHA-256 (`#k=…&fp=…`), and `pairDevice` and the
browser's Claim and Join pages check the key that answers against it before they sign or pin anything.
**The relay** ([[submodule-server-relay]],
[[submodule-server-host]] § Relay, [[module-cli]] § Relay): `thinkrail relay` (or `serve --public --relay`)
runs the relay role with a Let's Encrypt certificate and prints its URL — whose fragment is the relay's
key — its fingerprint and a one-time pairing token; a host behind NAT pairs with `serve --relay-url …
--relay-token …` or Settings → People & devices → Remote access and keeps one channel to the relay,
which remembers paired host keys and admits no other; *Unpair from relay* there has the relay forget the
host over that same link, and `thinkrail relay --install` makes the relay a user service as `serve --install`
does. Over that link the relay opens a `client` stream
for each installed client at `wss://<relay>/c/<hostId>` — the client's own channel to the host, passed
through as ciphertext — and an `http` stream for each browser request or socket on the host's own relay
port, where the relay terminates TLS and the host serves cookies as for direct https (Decision 6). It
bounds streams and bytes per minute per host and unauthenticated handshakes per address. **Phones**
(Decision 10; [[submodule-web-shell-mobile]], [[submodule-server-push]], [[submodule-server-host]] § Web
Push, [[submodule-web-notifications]] § Web Push): the web app is an installable PWA whose mobile shell
stacks the same panels as full screens over Projects / Inbox / Settings tabs; its service worker shows
pushes and opens their route, and never serves a fetch. The host sends standard Web Push with its own VAPID
key, encrypted to the device, when a chat starts needing input (once per episode) or its completion lights
up unread, after a short delay that drops what a watching client read meanwhile, to every device of the
people whose grants read the chat and of the owner person, and only to the browser vendors' push services
(an allow-list, so a paired device cannot aim the host's POST elsewhere); a paired device turns on *Push to
this device* in Settings → Notifications. A chat's **Remote control** shows a QR and link that add a device
to the owner person (approved by its code in the same dialog) and open that chat on it, lists the owner's
devices, and *Open on my devices* pushes the chat to them.
**One desktop window over several hosts** ([[module-desktop]] § Hosts and surfaces,
[[submodule-desktop-hosts]], [[submodule-web-host-shell]], [[submodule-web-host-surface]]): the window
is a trusted shell page of packaged code (the tree across hosts with their status and attention,
switching, Add server) and every host's workbench is a surface in its own origin — the local host's own,
each remote host's own `serveEntryPoint` port — shown as Electrobun's nested native webviews, a remote
host's sandboxed; switching hosts keeps the other surfaces alive, and the native bridges follow the
active surface. The desktop keeps each paired host and its device key (0600) in its own user data and
shows `connecting`, `connected`, `unreachable`, `needs update` (with the host's `host.update`, or the
desktop's own update check when it is the older side), `access revoked` or `identity changed`. Add server
takes a claim or invite link, or an SSH host of `~/.ssh/config`: the desktop installs its own release
there with `install.sh`, runs `thinkrail serve --install` on the server's loopback, reads the owner token
over SSH, pairs as the owner through `POST /access/owner-link`, and keeps an `ssh -L` tunnel as the
route. **A browser tab stays one host**: cross-site frames lose their cookies to third-party cookie
rules, so a browser opens each host at its own address and only the desktop shows several.
**Share and working together** ([[submodule-server-host]] § Share, [[submodule-server-people]] § Invites,
[[submodule-server-agent]] § Shared chats, [[module-contracts]] § Share, [[submodule-web-chat]] § Shared
chats): a chat's **Share** mints a one-time link that adds a person with a role (viewer, prompter, full
access) on that chat only, until an expiry, approved by their code unless the owner skips it; the link opens
the chat, a device already on the host takes the grant onto its person, and Revoke ends it (a person left
with no grant is removed). Scoped principals see the projects and workspaces around what they hold and read
only what their grants reach — in every catalog (welcome, `project.list`, `workspace.list`, `session.list`,
`session.stateList`), every push, the chat images (`/images/<session>/…`) and the device's own Web Push.
People in a chat see each other (presence, typing) and whose message is whose: a person's prompts, steers,
follow-ups and answers leave a `thinkrail-author` entry in pi's session, which the transcript and the
first-answer-wins questions and dialogs show. While a prompter's message drives the chat's work — a steer,
a queued follow-up, the subagents and background work it starts — anything the agent wants to do that may
leave the chat (shell and background commands, MCP and web tools, reads or writes outside the workspace)
waits for the owner's approval, once or for that guest in that chat (kept across host restarts until that
grant ends); only owner clients get the question. A
phone hears `pi.event` only for the chat it shows (`client.subscribe`). **The team
gateway** ([[submodule-server-gateway]], [[submodule-web-gateway]], [[module-cli]] § Team gateway):
`thinkrail gateway`, run as root on Linux with systemd, has its own people — the claimer is its admin,
others join by invite and an approved code through the same flows — and starts one host per person
through the OS-user spawner ([[submodule-server-spawner]]) as `serve --socket … --gateway-secret-file …`;
its Spawner setting (`spawner.json`, set by `--spawner …` or the admin page, for hosts started from then
on) can run each person's host in their own Docker/Podman container
instead (a host image at the gateway's release, a volume per person, the socket the only way in), whose
hosts reach the model proxy on the container network's host-side address, never `0.0.0.0`
([[submodule-server-gateway]] § Model proxy).
Each person's host gets its own origin: a port of the gateway's from `--host-ports` (8443–8942), kept
for good, on the same certificate; the gateway's own port keeps claim, join, sessions, the admin API and
page. Signing in there hands the person to their host origin with a one-time token (60 s, single-use,
posted from the gateway origin), which sets an `HttpOnly` cookie named by that port: a port-bound alias of
the gateway session that ends with it. A person's port routes only to that person's host, only for that
person's own session, and the admin API accepts only the gateway origin (`Origin`, `Sec-Fetch-Site`, the
access request header). It routes the person's https and WebSocket traffic to their own host's unix
socket with an HMAC-signed principal (method, target, person, time; 60 s skew, single-use nonces) that the
host trusts on that socket only and never over TCP; there the person is the owner
([[submodule-server-host]] § Gateway). Admin-shared API-key providers (Anthropic Messages, OpenAI-compatible) sit behind a loopback
model proxy (`/llm/<provider>/…`): each person's host gets `gateway-*` pi providers pointing at it with a
per-person token the admin can revoke, the real key never enters a host, usage is recorded per person
from the provider's responses, and personal subscriptions and keys keep working beside them. The admin
page (`/gateway/`, a second web entry) shows people, approvals, invites, each person's host
(start / stop / restart), shared providers with write-only keys, and usage; each person's host is served
on a port (origin) of its own. **Share across the gateway** ([[submodule-server-gateway]] § Guests): a link
another gateway person opens on A's port is carried through the gateway page (the token stays in the
fragment), which hands them to A's port only while A's host, asked over its socket, holds a live grant or
invite for `gateway:<their id>`; there the gateway signs their own id, never A's, they join without a
device key by the code A approves, see only what the grant reaches, and A's revocation cuts them off.
The other routes are decided but not built.
Everything else below moves into the owning module specs as it lands.

## Decisions

1. **The host is the single writer and stays single-owner.** Domain state lives on the host and clients
   only display it (Decisions 8 and 9 of [[architecture]] already hold for many clients). Other people
   reach a host through grants; personal isolation is never inside one host process, because an agent
   with a shell can read everything its OS user can.
2. **People live on the host.** A *person* has devices: an Ed25519 key (non-extractable WebCrypto in a
   browser, a 0600 file elsewhere), optionally a passkey on a domain origin, or a Tailscale login. A
   *grant* gives a role (`viewer` → read, `prompter` → write, `full` → execute, `owner` → admin) on the
   host or on one project, workspace, session, terminal or dialog, optionally until an expiry. Pairing a
   device, per-chat Remote control and Share are all grants. There are no cloud accounts.
3. **Owner authority is a credential, never "it came from loopback".** On a multi-user machine any OS
   user can reach TCP loopback. The local owner is the holder of an owner token its own launcher hands to
   its own client (built: the 0600 `<dataDir>/access/owner-token`, opened as `?owner=` and exchanged for an
   in-memory owner session in an HttpOnly cookie named by the host's port), or, for a gateway-spawned host,
   a principal its gateway signs with a per-person secret, honoured on the host's 0600 unix socket only
   (built, [[submodule-server-host]] § Gateway; peer-checked local recovery over a socket is not built). A browser shares a hostname's cookies across
   its ports, so another local service the user browses on `127.0.0.1` sees that session until the host
   restarts; see [[submodule-server-host]] § Access.
4. **One authorization point.** Wire methods are classified by access level and the resources their params
   name; byte routes and side sockets are classified the same way; a request is checked before anything
   runs. Unknown methods need host `admin`.
5. **One node binary, composable roles.** *host* (today's server), *relay* (forwards encrypted streams for
   hosts its owner paired with it, so a home Mac behind NAT is reachable through the user's own VPS), and
   *gateway* (a team server: identity, a spawner that starts one host per person under their own OS user
   or in a container of their own, through one interface, routing, and a model proxy so an admin-shared
   API key never enters a person's host). Host↔host links start as the relay role and grow into clusters.
6. **Trusted code distribution is separate from untrusted forwarding.** Installed clients (desktop, CLI,
   another host) talk to a host over an end-to-end channel: Noise over WebSocket, Ed25519 identities each
   binding a separate X25519 channel key, both pinned at pairing; it crosses any route — direct, Tailscale,
   a relay, later an untrusted node. A browser or PWA trusts exactly the node whose HTTPS origin serves it
   its code: the host itself (its own certificate, or `tailscale serve`) or the owner's relay, which then
   forwards to the host over the host's channel. E2E cannot protect a browser from the node that serves its
   code, so the design does not claim it.
7. **Each host's surface runs in its own origin.** A window is a small trusted shell (the tree across
   hosts, attention, switching, pairing) that never runs host-supplied code; each host's workbench, with
   its extensions, runs in that host's own origin and store. "A window follows a host" switches surfaces
   and keeps the others alive. A node that serves several hosts to browsers gives each its own port on one
   certificate — the relay per paired host, the gateway per person, with its own surface on a port of its
   own — and, since a browser shares a name's cookies across ports, every port reads only its own cookie,
   sessions cross ports only by a one-time token, and node-level APIs accept only their own `Origin`.
8. **Certificates are automatic.** A node a browser reaches gets a Let's Encrypt certificate itself (for its
   public IP, or a domain when given), or sits behind the user's own reverse proxy. Nodes only installed
   clients reach need none.
9. **Versions match exactly for now.** A client and a host compare release identity; a mismatch is
   refused with an update action. A browser gets its UI from the host it uses.
10. **Phones are a PWA** over the same panels in a mobile shell, with standard Web Push (the host's own
    VAPID keys, payloads encrypted to the device). This is the one place a third-party service — the
    browser vendor's push service — carries ThinkRail traffic, and it carries ciphertext only.

## Rejected

- **WebRTC + Nostr signalling + NAT-PMP as the primary route** (the #1090 draft): fails on hard NAT
  without TURN and depends on public third-party relays. WebRTC with a self-hosted TURN remains a possible
  extra direct route under the same identities.
- **A vendor-hosted relay or account service** — excluded by product decision.
- **A relay as a plain TLS-terminating reverse proxy for every client** — gives up E2E for installed
  clients and future clusters.
- **Service-Worker-virtualised byte routes in the browser** — not transparent (sandboxed previews are not
  SW clients; a suspended PWA page loses its channel).
- **A multi-tenant host** — no security boundary while the agent has a shell.
- **One gateway origin for its admin surface and every person's host** (as first built) — host-supplied
  code, an extension's web half included, ran beside the gateway session and could call the admin API with
  an admin's cookie, or later act as a visiting guest on that guest's own host.
