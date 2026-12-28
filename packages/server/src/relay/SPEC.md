---
id: submodule-server-relay
type: submodule-design
status: active
title: relay — the relay role and a host's link to its relay
parent: module-server
depends-on: [module-channel, module-contracts]
references: [remote-access, submodule-server-host, submodule-server-people, submodule-server-tls, module-cli]
tags: [remote, security, public-surface-checked]
---

## Responsibility

The *relay* role of [[remote-access]] Decision 5: a home Mac behind NAT stays reachable through a server
its owner runs. A host keeps one outbound end-to-end channel ([[module-channel]]) to the relay; over it
the relay opens a stream for every installed client and every browser request that reaches it. The
module holds both halves: the relay (`startRelay`) and the host's side of the link (`openRelayLink`,
the remembered link). It never decrypts an installed client's traffic and keeps nothing a host serves.

## Boundary

- **Public surface (barrel):** `startRelay`, `openRelayLink`, `mintPairingToken`, `relayDir`,
  `readLinkRecord`, `writeLinkRecord`, `CLIENT_STREAM_KIND`, `CLIENT_ADMITTED`, `RELAYED_FOR_HEADER`,
  `SIGNED_IN_HEADER`, `type RunningRelay`,
  `type RelayListen`, `type RelayLimits`, `type PortRange`, `type RelayLink`, `type RelayLinkState`,
  `type RelayLinkRecord`, `type RelayAssignment`.
- **Allowed deps:** `@thinkrail/channel` (the channel, `ServerSocketTransport`, the HTTP and message
  conventions) and `@thinkrail/channel/link` (`keepChannel`), `@thinkrail/contracts` (the relay URL,
  routes, `WS_MAX_FRAME_BYTES`), `people` (`loadIdentity`, `HostChannelKey`, `hostIdOf`, `fingerprintOf`,
  the relay's identity is the same kind of key, in its own directory), `@thinkrail/shared/secretFile`,
  `persistence` (`dataDir`), `log`, Bun.
- **Forbidden:** `host` and every feature module; TLS, certificates and choosing ports to bind (the
  caller's `listen` decides; [[submodule-server-host]] composes it with [[submodule-server-tls]]); reading
  or logging a stream's bytes beyond counting them.

## Identity and pairing

`<dataDir>/relay/` holds the relay's Ed25519 identity and X25519 channel key (`identity.json`,
`channel-key.json`, made by `people`'s primitives), the paired hosts (`hosts.json`) and the pairing
token (`pairing-token.json`), all 0600.

- **Relay URL:** `wss://<publicHost>[:port]#<relay key>` ([[module-contracts]] § Relay); the fragment is
  the relay's Ed25519 key in full, which a host pins. `fingerprint` is the people-format digest a person
  compares with the relay's terminal.
- **Pairing token:** one at a time, 32 random bytes, an hour (`PAIRING_TOKEN_TTL_MS`); only its SHA-256
  is stored, compared in constant time, and a match overwrites it, so it works once. `mintPairingToken`
  replaces the live one: `thinkrail relay` mints one at start, `thinkrail relay-token` another while it runs, which the
  relay reads on the next pairing (the file is read fresh). *Why a file:* the relay is a
  headless service, and a token minted from a second command needs no control socket.
- **Paired hosts:** `{ hostId, publicKey, name, port, pairedAt }`; `hostId` is people's `hostIdOf` of the
  key, the same id the host advertises. Each gets the lowest free port of `hostPorts` (never the relay's
  own port) that the relay can listen on and keeps it, so a host's browser origin and its cookies survive
  restarts. While another program holds a paired host's port, the link is not admitted and the host keeps
  retrying: an assignment never names a port the relay does not serve. The relay process
  is the file's only writer, and the list in memory changes only once the write succeeded; a file that does not parse is set aside (`hosts.json.corrupt-<ms>`).
- **Unpairing** is the host's own request over its link (below): the relay drops it from the file, stops
  its browser port and closes the link, after which its key is refused like any unpaired one and its port
  goes back to the range (the owner's relay serves only the owner's hosts, so the next host on that port
  inherits nothing it could use: device keys are filed by `hostId`, sessions are random). Pairing again needs
  a fresh token.

## The host link

A host dials `RELAY_LINK_ROUTE` and runs the channel's XX handshake against the relay key from the URL
(no static key to pin; the binding proves the X25519 key). Its handshake payload is the hello
`{ name, token?, standby? }`; the relay's `admit` takes a paired key at once, ignoring any token, and an unpaired
key only with a live token, which pairs it then. Anything else is `refused`. The accept payload is the
assignment `{ hostId, browserUrl, clientUrl }`; a host refuses one whose addresses hold control or format
characters or white space (`assignmentFrom`). A new link for a host replaces its old one (closed
4409 `replaced`, `REPLACED_CLOSE_CODE`), but a `standby` hello is refused `in-use` (`IN_USE`) while the host's
link is up, and closed 4409 when that link opened during its handshake. The relay opens streams; the one stream a host may open is `unpair`
(`UNPAIR_STREAM_KIND`), which unpairs it (above) and closes the link 4410 `unpaired`
(`UNPAIRED_CLOSE_CODE`), or resets the stream and keeps the link when `hosts.json` cannot be written; any other is reset. *Why the link:* only the host's own channel proves its key, so
nobody but the host can unpair it, and no relay-side command or file edit is needed.

`openRelayLink` keeps the link up: `connecting` → `open` (with the assignment) → (drop) `waiting` → …,
full-jitter backoff, the loop being `keepChannel` ([[submodule-channel-link]]), and the terminal `stopped` for `refused` (not paired, a bad
token), `identity_mismatch` (not the relay the URL pins), `unpaired` (a 4410 close) or `closed`.
After a 4409 close it is `replaced`: another process with this host's key holds the link, and dialing as
usual would cut it off in turn. It asks with a `standby` hello once a minute, so it comes back when the
other process is gone; a refusal for any reason but `in-use`, or another relay key, stops it. `onStandbyDial`
runs before each such dial, so the caller can close a link nobody wants any more. `close()` also ends a
handshake under way. **A pairing is made when the relay admits the host**, before the host has read the answer: a
link closed until then leaves nothing at the relay and the token usable; closed after, the relay keeps the
host, offline, with its port. *Why not once the host confirms:* an answer lost on the way would leave the host
with a used token and no pairing; so it returns without one, and unpairs over its link.
`RelayLink.unpair()` opens the `unpair` stream on the open link and answers true once the relay closed it
4410, false when no link is open, the relay reset the stream (it could not, or predates unpairing) or did not
answer within 10 s. The token is sent until the relay
admits the host once. The data folder's choice of relay is `<dataDir>/relay/link.json` (`{ url, assignment? }`, no
file for none; deleting it works on a full disk); [[submodule-server-host]] § Relay says who writes it when.
`readLinkRecord` throws when the file cannot be read, so that is never taken for a relay that was left.

## Streams

- **`client`** (`CLIENT_STREAM_KIND`): an installed client's own channel to the host, opened when a
  WebSocket reaches `RELAY_CLIENT_ROUTE` + `<hostId>` on the relay's port or `/channel` on the host's
  browser port. Its head is a request head naming the client's address (`RELAYED_FOR_HEADER`, set by
  the relay alone). The stream carries the socket's binary messages as stream messages and its close
  code as a final text message ([[module-channel]] § Transports, `streamTransport`), so the relay passes
  the client's Noise messages through untouched and never holds a key that opens them. Once the host
  admitted the device it writes the text message `CLIENT_ADMITTED`, which the relay keeps (§ Limits).
- **`http`**: a browser's request on the host's port, which the relay serves over TLS from the same
  certificate (an IP certificate covers every port). The relay forwards the request head with the
  browser's own headers — `Host`, `Origin`, cookies — minus hop-by-hop and forwarding headers, adds
  `RELAYED_FOR_HEADER`, streams the body, and answers with the host's head (cookies included; its
  `SIGNED_IN_HEADER` stays here, § Limits) and body.
  Browsers send a cookie to every port of an address, so of ThinkRail's own cookies (`tr_*`) a host gets,
  on a request or an upgrade, and may set only those named by its port (`cookies.ts`): one paired host
  never sees or replaces the session a browser holds on another.
  A request body the host did not wait for ends with its answer: the relay stops sending it and resets
  the stream, so a refused upload holds nothing here. A request the browser gives up ends the same way, and
  a socket's stream is ended back when the host ends it.
  A WebSocket upgrade keeps `upgrade: websocket`; a `101` head turns the stream into the socket's
  messages both ways, any other head is answered as a plain response. The relay terminates TLS for this
  traffic, so it sees what a browser sends ([[remote-access]] Decision 6).
- A host that is not linked answers 502; an unknown `hostId` 404.

## Limits

`DEFAULT_RELAY_LIMITS`, overridable per relay:

- **Signed-in traffic per host**: 256 streams (client channels, requests, browser sockets) open at once and
  1 GiB per minute (both ways, fixed one-minute windows).
- **All other traffic per host**: 128 streams and 256 MiB per minute, of which one address may use 32 and
  64 MiB. The two budgets are apart, so strangers who spend theirs neither keep a signed-in person out nor
  cut their socket. An address is an IPv4 address or an IPv6 /64 (`addressShare`), since one machine may
  use all of a /64.
- **Who is signed in is the host's word alone**, given on its own channel: `SIGNED_IN_HEADER` on the answer
  of a request whose cookies or token it accepted, a socket's `101` included, and `CLIENT_ADMITTED` on a
  `client` stream. The stream then moves to the signed-in budget. A later request starts there when it
  brings credential cookies the host last answered so (`KnownSessions`: digests, in memory), so a claim, a
  guessed cookie or a revoked one gains nothing. A first request, and an installed client until its
  handshake is done, draws on its address's share; many addresses together can still use those up.
- Past a limit a request or upgrade gets 503, and the stream whose bytes cross it ends — a response body
  errors, a socket closes 1013, a request body resets
  and, before the host answered, gets 503. A text message counts by its UTF-8 bytes. An errored response, here or when the host's link
  drops, also gets a one-second idle timeout, since Bun does not always close its connection: the client
  sees a failed download, never one that hangs. *Why cut, not throttle:* the bound protects the
  owner's server from abuse, not fairness between a host's streams, and Bun's server sockets cannot be
  paused.
- **Unauthenticated handshakes per address**: host-link handshakes and client connections share 30 a
  minute per address (counted as above; 429 past it), and at most 8 host-link handshakes may be unfinished at once. A
  client's own handshake runs on the host, which has its own `/channel` limit.
- Buffers: a socket's messages to the browser wait while it buffers more than 1 MiB (holding the
  stream's credit back); a stream that holds more than 16 MiB unsent from a socket closes it 1013.

## Verification

`store.test.ts`, `limits.test.ts`, `protocol.test.ts`, `cookies.test.ts` and `sessions.test.ts` cover
pairing, ports, the token, the link record, the meters, the payload codecs, which cookies are a host's
and the known sessions. `relay.test.ts` runs the relay with stand-in hosts. [[submodule-server-host]]'s `relay.test.ts` runs a TLS
relay, a real host and an installed client in one process: the owner links through `access.relayLink`,
a browser gets the app and an anonymous `whoami` at the relay port (the Locked page) and signs in with a
`Secure` cookie named by that port, an installed client's channel crosses `/c/<hostId>` end to end with
a marker that never appears in the bytes the relay forwards, unpaired keys, used tokens and a wrong
relay key are refused, and the limits cut streams, bytes and handshakes.
