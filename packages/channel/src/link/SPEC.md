---
id: submodule-channel-link
type: submodule-design
status: draft
title: channel/link — an installed client's channel to a paired host
parent: module-channel
references: [remote-access, submodule-server-host, submodule-server-people, module-contracts]
tags: [remote, security, public-surface-checked]
---

## Responsibility

The client half of [[remote-access]] Decision 6 for installed clients (desktop, CLI, another host),
exported as the **Bun-only** subpath `@thinkrail/channel/link`: pair a device with a host, keep one
channel to it up, ask a host of another release to update, and serve the unchanged web app against it from loopback. The channel itself
([[module-channel]]) stays pure and browser-safe; everything with I/O (`fetch`, `WebSocket`,
`Bun.serve`) lives here.

## Boundary

- **Public surface:** `pairDevice`, `PairingError`, `openHostLink`, `HostLinkStoppedError`,
  `keepChannel`, `type KeepChannelOptions`, `type KeptState`, `type KeptStop`, `requestHostUpdate`, `type HostDialOptions`, `serveEntryPoint`, `type DeviceKey`, `type HostPins`,
  `type PairedHost`, `type PairingErrorCode`, `type PairNames`, `type PairOptions`, `type HostLink`,
  `type LinkBackoff`, `type HostLinkOptions`, `type HostLinkState`, `type HostLinkStop`,
  `type EntryPoint`, `type EntryPointOptions`.
- **Allowed deps:** the channel package's own modules, `@noble/hashes` (SHA-256, HMAC), and
  `@thinkrail/contracts` for the host's access HTTP API and the channel names and payloads
  ([[module-contracts]] § Access, § Channel) — the one workspace edge in the package, allowed by
  `scripts/check-module-boundaries.ts` for `src/link/` only. Bun and web globals.
- **Forbidden:** storing keys or pins (the caller keeps the device key, its X25519 secret and the
  pins); being imported by `apps/web` or by the channel's root.

## Pairing

`pairDevice({ claimUrl | joinUrl, deviceKey, names })` performs the claim or join a browser's Claim and
Join pages perform ([[submodule-server-people]] § Flows), with the same proof bytes from contracts. A link
without its token or its host fingerprint (`#k=…&fp=…`) is `invalid-link`. It reads `whoami`, refuses a
host whose key's SHA-256 (base64url) is not the link's `fp`, a `hostId` or `fingerprint` that is not that
key's own (a host cannot name itself as another), and a channel key whose binding does not verify under
that key (all `identity_mismatch`), and only then takes a challenge and posts the claim or join with the token's id and MAC. `signal` cancels
any of it except a claim already sent, which the host accepts only once; `claimIsRepeatable` lifts that for a
caller that can get another owner link, as the desktop's SSH add can with the owner token. A join
that waits for approval reports the six-digit code through `onPending` (computed locally, as the page
does) and polls `join-status` until the owner decides (`denied` / `expired` are `PairingError` codes;
the host's own refusals keep their `AccessErrorCode`). No answer carries a session: the device's key is
its only credential, used on the channel. A relay on the way still reads the names, the device's public key
and the invite's id, none of which signs anyone in. The result is the host's name, the id and fingerprint computed from its key, and the **pins**
`{ signingPublicKey, channelPublicKey }`, pinned from the link rather than on first use: a node that
answers `whoami` on a plain-HTTP route in the host's place cannot match the fingerprint the host put in
its own link, so nothing is posted to it.

## The link

`openHostLink({ route, pins, deviceKeys, release })` keeps one channel to the host's `/channel`
(`route` is the host's origin or the WebSocket URL), always IK against the pinned keys, with its
`ChannelRelease` as the handshake payload. States: `connecting` → `open` → (drop) `waiting` → … and
the terminal `stopped`. The loop itself is `keepChannel`, which knows no host: a caller gives it how to dial,
how to read the peer's answer and what a close means, and [[submodule-server-relay]] keeps a host's link to its
relay with the same one. A caller whose channel another process can take over (`ended` answers `standby`) asks
for it quietly until it is free; only a refusal for the `inUse` reason or a passing failure keeps it asking,
any other refusal or `identity_mismatch` stops it. A failed attempt or a dropped channel waits `reconnectDelay` — full jitter, a
uniform share of `initialMs · 2^attempt` capped at `maxMs` (500 ms and 30 s by default) — and a
successful open resets the attempt count. It stops for good, never retrying, when the host refuses the
device (`refused`: unknown or revoked), when the host is not the pinned one (`identity_mismatch`), when
the host's admission names another release or refuses it (`version_mismatch`, with both releases, so
the caller can say which side to update), or on `close()`. A revoked device's channel closes, the link
reconnects, and the refusal stops it; a role change reconnects with the new grants. `channel()` answers
the open channel or waits for the next one until its `signal` aborts (a page gives a slow opening up and tries again), and rejects with `HostLinkStoppedError` once stopped.

## Host update

`requestHostUpdate({ route, pins, deviceKeys, release })` dials the same pinned channel once (`dial.ts`,
shared with the link), and when the host's admission refuses this release opens one `update` stream on it
([[submodule-server-host]] § Channel). It resolves with the host's `HostUpdateAnswer` when the install ended,
rejects when the channel closes first or after 10 minutes without an answer, and closes the channel. A host that
already runs this release is left alone (`null`). Nothing travels outside the channel, so no session exists to leak.

## Entry point

`serveEntryPoint(link)` is a `Bun.serve` on `127.0.0.1:0` that maps every HTTP request to an `http`
stream and the `/ws` and `/speech` upgrades to `wire` and `speech` streams (the upgrade's path and query
as the stream head), so the unchanged web app runs against the remote host:

- **Credential.** Loopback is reachable by every OS user and by any web page's WebSocket
  ([[remote-access]] Decision 3), and the entry point acts as the device. So it serves only a request
  carrying its random token: `?entry=<token>` (a `GET` page load is redirected without it, setting the
  `HttpOnly; SameSite=Strict` cookie `tr_entry_<port>`, per port because cookies ignore ports), or that
  cookie. `EntryPoint.url` is the page to open; anything else is 401.
- **Own origin only.** The cookie does not tell pages apart: all ports of `127.0.0.1` are one *site*, so a
  page of the local host or of another entry point sends it too. Every request and upgrade is therefore
  403, whatever its credential, unless its `Host` is exactly `127.0.0.1:<port>` (DNS rebinding) and its
  `Origin`, when present, is the entry point's own; `null` is refused. An absent `Origin` passes (page
  loads, the CLI). An embed (`<script>`, `<img>`, a frame) carries none either, so
  `Sec-Fetch-Site: same-site` (a page of another loopback port) is refused as well. So is `cross-site` for
  anything but a top-level page: a loopback page's embed that a redirect on another site sends here is
  marked so, yet Chromium still adds the `Strict` cookie, and a framed surface could be clicked through.
  This is the host guard's rule ([[submodule-server-host]] § Get right) with a single accepted name,
  restated because this package cannot import the server, and applied here because the host never sees a
  browser socket's headers. The entry point adds no CORS headers.
- **What crosses.** `Cookie`, `Authorization` and hop-by-hop headers never leave the machine (the
  browser sends this machine's cookies for `127.0.0.1`, the local host's owner cookie among them), and
  `Set-Cookie` never reaches the page; `Host` does, so a `/view` page's policy names the entry
  point's origin.
- **Flow control.** Request and response bodies stream under the channel's windows; a socket's messages
  from the host wait while the browser's socket buffers more than 1 MiB, which holds the stream's credit
  back, so the host's own backpressure (held snapshots, quarantine) sees a slow page. A host reset closes
  the page's socket with the reset's code; a page that closes resets its stream.
- **Down link.** Requests and socket upgrades wait for the link's next channel; once it stopped they answer
  502. A page's socket stays connecting while it waits, so the entry point never holds a message: the page's
  own transport keeps its requests, replays them when the socket opens and drops the ones that timed out.
  A request or socket the page gave up meanwhile opens no stream. A dropped channel resets every stream, so the page reconnects as after any host
  restart. A request may wait or stay silent as long as the link does, so the server sets no idle timeout
  (`Bun.serve` cuts a silent request after 10 s by default). Only a response whose stream broke off gets a
  one-second idle timeout: Bun does not always close the connection of an errored body, and the page would
  wait for the rest for ever.

## Verification

`entryPoint.test.ts` sends credentialed requests of every method and both sockets to an entry point over
an in-memory host: its own page and callers without an `Origin` are served; another loopback port, an
opaque or foreign origin and a rebound `Host` get 403 and open no stream; a request
that waits 12 s for the host still gets its answer; while the link is down a page's socket stays
connecting, and what the page gives up never reaches the host.
`pair.test.ts` claims a host that answers with its own id and fingerprint, and refuses one that answers
with another host's.
`keepChannel.test.ts` hands the channel to another process and takes it back, and stops asking once refused for good. `hostLink.test.ts` drives the link against an in-memory host: jittered, doubling waits after drops and
failed attempts, and the stops for refusal, another release and an unpinned host. The server's
`channelLink.test.ts` runs a real `createServer`: a claim and an approved join through `pairDevice`,
the web app's socket (with the page's cookie), byte routes and an upload through `serveEntryPoint`,
the local owner cookie ignored, the speech relay, revocation stopping the link, another release (and its
update request, over `/channel` alone), and an unknown device.
