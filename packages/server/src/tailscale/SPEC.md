---
id: submodule-server-tailscale
type: submodule-design
status: active
title: tailscale — tailnet identity from LocalAPI and tailscale serve
parent: module-server
references: [remote-access]
tags: [remote, public-surface-checked]
---

## Responsibility

Tell the host who a tailnet request comes from, when the host runs next to `tailscaled`. Tailscale ACLs
decide who reaches the host at all; a reachable tailnet login is a person with no invitation, provisioned
on first visit by the caller ([[remote-access]] Decision 2). This module only answers the questions —
*is a logged-in tailscaled here*, *who is this peer*, *which login did `tailscale serve` vouch for* — and
never decides whether Tailscale mode is on, provisions people or grants anything.

## Boundary

- **Owns:** the LocalAPI client (`createLocalApi` → `status()`, `whois("ip:port")`), the serve-header
  reader (`identityFromServeHeaders`), the tailnet peer test (`isTailnetAddress`, `tailnetWhoisAddress`)
  and the 30 s cached detection (`createTailscaleDetector`).
- **Public surface:** `createLocalApi`, `LocalApi`, `LocalApiOptions`, `TailscaleStatus`, `TailscaleWhois`,
  `identityFromServeHeaders`, `ServeIdentity`, `isTailnetAddress`, `tailnetWhoisAddress`,
  `createTailscaleDetector`, `TailscaleDetection`, `TailscaleDetector`.
- **Allowed deps:** `log` (the throttled warning), `@thinkrail/shared/loopback`, Node/Bun built-ins (`node:fs`, Bun `fetch` with
  `unix`). A leaf: never `host`, `access` or a feature module.
- **Forbidden:** shelling out to the `tailscale` CLI, talking to the Tailscale control plane, persisting
  anything.

## LocalAPI

- **Where it is.** Linux and the BSDs: the unix socket `/var/run/tailscale/tailscaled.sock`
  (`socketPath` overrides it). macOS: the GUI app serves LocalAPI on `127.0.0.1:<port>` behind a
  same-user proof token, found — in Tailscale's own order — through the standalone app's
  `/Library/Tailscale/ipnport` (a symlink whose target is the port; a plain file is accepted) plus
  `sameuserproof-<port>` (the token), else the App Store app's
  `$HOME/Library/Group Containers/*.io.tailscale.ipn.macos/sameuserproof-<port>-<token>` (newest file
  wins). An open-source `tailscaled` on macOS is reached only through an explicit `socketPath`. Windows is
  unsupported: discovery answers null.
- **How it is asked.** Every request carries `Sec-Tailscale: localapi` and `Host: local-tailscaled.sock`
  (tailscaled refuses requests without them, its CSRF and DNS-rebinding guard), plus Basic auth `:<token>`
  on macOS. `status` asks `/localapi/v0/status?peers=false` so a large tailnet's peer list is never
  transferred. A discovered endpoint is kept until a request to it fails, then discovery runs again (the
  macOS app picks a new port and token on restart); an absent one is looked for on every call.
- **Failure is null, never a throw.** A 2 s timeout bounds each request. No endpoint (Tailscale not
  installed or not running here) and whois 404 (the peer is not on the tailnet) are ordinary answers:
  null, nothing logged. Anything else — timeout, refused connection on an existing socket, a non-404 HTTP
  status, a body that is not the expected shape — is null plus one `log.warn` per 10 minutes per client,
  with a bounded message and no error object: these are environment states, not ThinkRail faults, so
  nothing reaches Error Tracking and no `CodedError` code exists.
- **Identity.** `whois` maps `UserProfile.LoginName` / `DisplayName` (falls back to the login) /
  `ProfilePicURL` and the node's `Name` (trailing dot dropped), `StableID` and `Addresses` (prefix length
  dropped). A **tagged node answers null**: its profile is the shared synthetic `tagged-devices` login, so
  attributing it would merge every tagged machine into one person. `tailscale serve` withholds identity
  from tagged nodes for the same reason.
- `status` reports `backendState` as tailscaled spells it; `selfDnsName`, `tailnet` and `magicDnsSuffix`
  are empty strings while the node is not logged in.

## Tailnet peers

`isTailnetAddress` is true for Tailscale's address ranges only: IPv4 `100.64.0.0/10` (CGNAT space,
also in its IPv4-mapped `::ffff:` form a dual-stack socket reports) and IPv6 `fd7a:115c:a1e0::/48`, in
any spelling (compressed, upper case, bracketed, with a zone). `tailnetWhoisAddress(address, port)` is
the `ip:port` WhoIs takes for such a peer — unmapped IPv4, `[ip]:port` for IPv6 — or null for any other
peer, so a caller never asks LocalAPI about a LAN or loopback address.

## Serve headers

`identityFromServeHeaders(headers, remoteAddress)` trusts `Tailscale-User-Login`, `Tailscale-User-Name`
and `Tailscale-User-Profile-Pic` **only when the TCP peer is loopback** (127.0.0.0/8, `::1`, IPv4-mapped
127.x): `tailscale serve` proxies from loopback, deletes client-supplied copies of these headers and sets
them from its own WhoIs. A request marked `Tailscale-Funnel-Request` (public Funnel traffic, which serve
never gives an identity) or without a login answers null. Serve RFC 2047 Q-encodes non-ASCII values
(`=?utf-8?q?…?=`); those are decoded, and an undecodable value counts as absent.

**Hazard:** loopback is not a credential on a machine other OS users share ([[remote-access]] Decision
3) — any local process can send these headers to a loopback listener. The caller turns serve-header trust
on only for a host bound solely to loopback behind `tailscale serve` on a machine whose local users are
trusted; the address it passes is the socket peer, never a forwarded-for header.

## Detection

`createTailscaleDetector({ localApi, now })` returns a `detect()` that is `available` only for
`backendState === "Running"`, with `selfDnsName` and `tailnet` when known. One probe serves every call
for 30 s, concurrent calls included, so a settings page or a per-connection check never floods LocalAPI.
