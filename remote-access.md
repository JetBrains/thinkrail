---
id: remote-access
type: architecture-design
title: Remote access — hosts, people and clients across machines
status: active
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

This spec records the architecture and why; each capability's mechanics live in the spec it links.

- **One authorization point** for every wire method, byte route and side socket, and one transport-free
  client registry ([[submodule-server-access]], [[module-contracts]] § Method access,
  [[submodule-server-host]]).
- **People, devices, the owner token, claim, invites and scoped Share grants**
  ([[submodule-server-people]], [[submodule-web-access]]), with attribution, presence and the guest
  tool policy ([[submodule-server-agent]], [[submodule-web-chat]]).
- **Tailscale mode** ([[submodule-server-tailscale]]).
- **A host on a VPS:** `thinkrail serve`, built-in Let's Encrypt TLS, behind-proxy mode ([[module-cli]],
  [[submodule-server-tls]]).
- **The end-to-end channel** for installed clients and its loopback entry point ([[module-channel]],
  [[submodule-channel-link]]).
- **The relay role** for hosts behind NAT ([[submodule-server-relay]]).
- **Phones:** the PWA mobile shell over the same panels, Web Push, per-chat Remote control
  ([[submodule-web-shell-mobile]], [[submodule-server-push]], [[submodule-web-notifications]]).
- **Several hosts in one desktop window** behind a trusted shell ([[submodule-desktop-hosts]],
  [[submodule-web-host-shell]], [[submodule-web-host-surface]]).
- **The team-server gateway:** one host per person under an OS user or in a container, a per-person
  origin, the model proxy, Share across people ([[submodule-server-gateway]], [[submodule-server-spawner]],
  [[submodule-web-gateway]]).
- **`thinkrail attach`** in a terminal ([[submodule-cli-attach]]).

Not built, by decision: a client/host version compatibility window (versions must match for now), a
native mobile app, a WebRTC route, and host clusters beyond the host↔relay link.

## Decisions

1. **The host is the single writer and stays single-owner.** Domain state lives on the host and clients
   only display it (Decisions 8 and 9 of [[architecture]] already hold for many clients). Other people
   reach a host through grants; personal isolation is never inside one host process, because an agent
   with a shell can read everything its OS user can.
2. **People live on the host.** A *person* has devices: an Ed25519 key (non-extractable WebCrypto in a
   browser, a 0600 file elsewhere), optionally a passkey on a domain origin, or a Tailscale login. A
   *grant* gives a role (`viewer` → read, `prompter` → write, `full` → execute, `owner` → admin) on the
   host or on one project, workspace, session, terminal or dialog, optionally until an expiry. A
   share gives `viewer` or `prompter` only (*Known limit*, below). Pushing, deleting a remote branch and
   opening or merging a PR use the owner's own login, so they need `execute`: `full` already runs `git push`
   in a terminal, and a `prompter` asks the agent, whose command waits. Closing a project and removing a workspace take
   it away from everybody, so they need `execute` too. Pairing a
   device, per-chat Remote control and Share are all grants. There are no cloud accounts.
3. **Owner authority is a credential, never "it came from loopback".** On a multi-user machine any OS
   user can reach TCP loopback, and connect from the machine's own tailnet address, so that address names
   nobody. The local owner is the holder of an owner token its own launcher hands to
   its own client (built: the 0600 `<dataDir>/access/owner-token`, opened as `?owner=` and exchanged for an
   in-memory owner session in an HttpOnly cookie named by the host's port), or, for a gateway-spawned host,
   a principal its gateway signs with a per-person secret, honoured on the host's 0600 unix socket only
   (built, [[submodule-server-host]] § Gateway; an admin who lost their browser
   gets a one-time link from the gateway's root-only socket, [[submodule-server-gateway]] § The way back in). A browser shares a hostname's cookies across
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

## Known limit: Full access is not contained yet

`full` and `owner` are separate roles with separate levels (`execute`, `admin`), and the host refuses a
`full` person every `admin` method. That is a limit on ThinkRail's own requests only. A `full` person's
terminal and the agent they drive run as the host's OS user, so they can read every file that user can,
the owner token included, and act as the owner with it. Give `full` only to someone trusted with the whole
account. Encrypting the token at rest would not change this: the same OS user holds the key.

The follow-up is containment, not another role model. These stay as they are when it lands: the four stored
role names, `METHOD_POLICIES`' levels, and grants. It has to:

1. Run a `full` person's terminals, and the agent's commands and file tools while they drive it, in an OS
   sandbox (bubblewrap on Linux, Seatbelt on macOS) that shows the workspace but not the host's data
   folder, the user's home or the owner's logins, and refuse them where no sandbox works. `guestPolicy.ts`
   already knows whose request a chat's work follows, but records only people below `execute`; it must
   record `full` people too. A terminal must know who opened it, so nobody contained types into the owner's.
2. Close the ways around it: code the host loads from a workspace (`.pi`, `.agents`, git hooks and
   config), symlinks followed by the host's own file reads, services on loopback, and the `execute` methods
   that name a host path or open a program on the host.
3. Review what `execute` may do with the owner's logins (push, pull requests), then let a share give `full`.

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
