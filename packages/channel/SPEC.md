---
id: module-channel
type: module-design
status: draft
title: channel — the end-to-end Noise channel with multiplexed streams
parent: architecture
references: [remote-access]
tags: [remote, security, public-surface-checked]
---

## Responsibility

The end-to-end channel of [[remote-access]] Decision 6. It carries the ThinkRail wire and the host's HTTP
byte routes between an installed client (desktop, CLI, another host) and a host over any route that
forwards bytes in order (a direct WebSocket, Tailscale, a relay). It gives confidentiality and integrity
end to end, mutual authentication against identities pinned at pairing, and many independent
flow-controlled streams over one transport. It is pure TypeScript with no I/O of its own and runs
unchanged in Bun and in browsers.

## Boundary

- **Owns:** the Noise handshake (rev 34, implemented here), the identity binding, the frame format,
  stream multiplexing, flow control, liveness, and the HTTP-over-stream and messages-over-stream
  conventions.
- **Public surface:** `acceptChannel`, `connectChannel`, `createChannelKeys`, `channelKeysFrom`,
  `verifyBinding`, `ChannelError`, `wsTransport`, `memoryTransportPair`, `ServerSocketTransport`,
  `streamTransport`, `streamCloseCode`, `HTTP_STREAM_KIND`,
  `encodeHttpRequestHead`, `decodeHttpRequestHead`, `encodeHttpResponseHead`, `decodeHttpResponseHead`,
  `streamBody`, `type StreamBody`, `encodeStreamMessage`, `StreamMessageReader`, `writeStreamMessage`, `readStreamMessages`,
  `type StreamMessage`,
  `type AcceptOptions`, `type AdmitDecision`, `type ConnectOptions`, `type ChannelCloseEvent`,
  `type ChannelErrorCode`, `type ChannelKeys`, `type ChannelKeySource`, `type ChannelPeer`,
  `type ChannelStream`, `type ChannelTransport`, `type HttpHeaders`, `type HttpRequestHead`,
  `type HttpResponseHead`, `type MemoryTransportOptions`, `type SecureChannel`, `type ServerSocket`.
- **Allowed deps:** `@noble/curves` (X25519, Ed25519), `@noble/ciphers` (ChaCha20-Poly1305),
  `@noble/hashes` (BLAKE2s, HMAC), all pinned in the root catalog; web-standard globals
  (`TextEncoder`, `WebSocket`, timers). Nothing in the workspace.
- **Link subpath:** `@thinkrail/channel/link` ([[submodule-channel-link]]) is the Bun-only client half
  — pairing, a reconnecting link to a paired host and the loopback entry point. It is the package's only
  I/O and its only workspace edge (`@thinkrail/contracts`, for the host's access API); the root never
  imports it.
- **Consumers:** `packages/server`, `apps/cli` and `apps/desktop` may depend on it. `apps/web` must not:
  a browser trusts the node whose HTTPS origin serves its code, so it reaches hosts over HTTPS and never
  runs this channel ([[remote-access]] Decision 6). `scripts/check-module-boundaries.ts` enforces both.
- **Forbidden:** routing, persistence, key storage, resumption, any transport of its own.

## Keys and binding

A node's identity is its Ed25519 key, the same key the access module stores. Noise's `25519` is X25519,
so each node also holds a separate X25519 static *channel key*, bound to the identity by
`binding = Ed25519.sign(identity, utf8("thinkrail/channel-binding/v1") || x25519Public)`.
`createChannelKeys({ signingPublicKey, sign })` makes a fresh channel key; `channelKeysFrom` rebuilds it
from a stored secret. `sign` is async so a non-extractable WebCrypto key works; both functions verify
the binding they produce and fail with `identity_mismatch` when `sign` does not hold `signingPublicKey`.
`verifyBinding` is strict RFC 8032 verification (no ZIP-215 leniency) and returns `false` for malformed
input.

## Handshake

- **Patterns:** `Noise_IK_25519_ChaChaPoly_BLAKE2s` when the initiator pins the responder's static key
  (a paired host); `Noise_XX_25519_ChaChaPoly_BLAKE2s` for first contact, where the initiator pins only
  the signing key. `connectChannel` picks IK exactly when `expect.staticPublicKey` is given; the
  responder reads the pattern from a one-byte tag (`1` IK, `2` XX) before each Noise message. The
  protocol name, mixed into the handshake hash, authenticates the tag.
- **Prologue:** `utf8("thinkrail/channel/v1")` followed by the caller's optional prologue; both sides must
  pass the same one.
- **Identity record:** each side's static-key-bearing message carries
  `u16 len | signingPublicKey | u16 len | binding [| u32 len | payload]`. Each side verifies the peer's
  binding against the static key the handshake authenticated; the initiator also checks the signing key
  against `expect.signingPublicKey`. XX checks the responder before the initiator reveals its identity
  in message 3.
- **Admission:** the responder calls `admit(peer)` once it knows the initiator's identity (IK message 1,
  XX message 3) and before it sends anything decryptable that the initiator would accept: in IK before
  message 2, in XX before the first transport frame. On `ok`, the responder sends an `ACCEPT` frame
  carrying the admit payload; the initiator answers with an empty `ACCEPT`, and only that answer opens
  the responder's channel. *Why:* IK's first message is replayable, so without the answer a replay
  would open a phantom channel for a pinned device. A replay still reaches `admit`, so `admit` must not
  treat a call as proof that the device is live.
- **Refusal:** both sides fail with `refused`. IK closes the transport (code 4403) without message 2;
  XX sends an encrypted `CLOSE` with the reason, which the initiator reports as `ChannelError.reason`.
- **No fallback:** an IK initiator never accepts an XX answer; it fails with `identity_mismatch`. A
  responder that cannot decrypt IK message 1 (the initiator pinned a stale static key, or the prologues
  differ) fails with `identity_mismatch` too.
- **Failure codes:** before the channel opens, a failing side closes the transport with 4400
  `protocol`, 4401 `identity_mismatch`, 4403 `refused` or 4408 `timeout`, and the peer maps the code
  back. A responder whose `admit` throws closes with 1011 and rethrows; the peer reports 1011, like any
  other code, as `closed`. A handshake that exceeds
  `timeoutMs` (default 15 s, `admit` included) fails with `timeout`. These transport codes are
  unauthenticated hints; only an encrypted `CLOSE` is the peer's word.

## Frames

After the handshake, each transport message is one frame encrypted with the split CipherStates
(ChaCha20-Poly1305, nonce = counter, empty associated data). Each CipherState rekeys per Noise after
every 2^32 messages. Every message stays within Noise's 65535-byte limit, so a stream's kind and
header, like the handshake payload, must fit one message (a larger one throws `RangeError`). Plaintext is
`type u8 | streamId u32 | body`, integers big-endian:

| type | id | body | meaning |
|---|---|---|---|
| 1 `OPEN` | stream | `u16` len + utf8 kind, `u32` len + header | open a stream |
| 2 `DATA` | stream | ≤ 65514 bytes | data |
| 3 `CREDIT` | stream | `u32` bytes | grants the peer more send window |
| 4 `END` | stream | — | half-close |
| 5 `RESET` | stream | `u16` code + utf8 reason | abort a stream |
| 6 `PING` / 7 `PONG` | 0 | `u64` nonce | liveness |
| 8 `CLOSE` | 0 | `u16` code + utf8 reason (≤ 1024 bytes) | close the channel |
| 9 `ACCEPT` | 0 | empty, or `0x01` + payload | handshake completion (§ Handshake) |

The initiator opens odd ids, the responder even ids, each strictly increasing. A frame for a stream that
already finished is ignored. A frame for an id never opened, an unknown type, a failed decryption, or
any malformed body closes the channel with `protocol`.

## Flow control

Each stream starts with a 256 KiB window in each direction. `write` splits data into `DATA` frames and
queues them when the window is exhausted. It resolves once the last byte is handed to the transport and
rejects with `closed` if the stream is reset or the channel closes first. `bufferedAmount` counts the
bytes written but not yet handed over, synchronously, like a WebSocket's: it is 0 right after a write
the window and transport could take, which lets a host account a stream exactly as it accounts a socket. The receiver returns credit as
the consumer finishes each chunk (the `onData` handler returns or its promise settles). Credit is
batched to at least 32 KiB, or sent when the consumer is idle. A sender that exceeds its window is a
`protocol` failure, so no stream ever holds more than one window unread. Data from all streams is sent
round-robin, and pauses while the transport's `bufferedAmount()` is at or above 1 MiB (polled every
10 ms). Control frames (`CREDIT`, `PING`, `PONG`, `RESET`, `CLOSE`) never wait behind data. Streams and
their data buffer until `onStream` / `onData` are attached. `END` is delivered after the data before it.
An `onData` handler that throws or rejects resets its stream with code 1, `consumer failed`. `onReset` runs for
every reset its owner did not ask for: the peer's, the channel's close and a failed `onData` handler's;
only the owner's own `reset()` stays silent.

## Liveness and closing

Each side sends `PING` every `keepaliveMs` (default 25 s). A `PONG` missing for `deadMs` (default 60 s)
closes the channel with `timeout`. `close(code, reason)` sends an encrypted `CLOSE`, then closes the
transport. `onClose` receives `{ code, reason }`. `error` is added when this side detected the failure
(`protocol`, `timeout`; it sends `CLOSE` with the matching 44xx code and the error code as reason) or
when the transport dropped without a `CLOSE` (`closed`). Closing resets every open stream with the
channel's code and reason. Listener exceptions are rethrown on a microtask, as with event listeners,
and never mistaken for a protocol failure.

## HTTP over a stream

A stream of kind `"http"` carries one request. Its OPEN header is the request head
`{ method, path (incl. query), headers: [name, value][] }` as compact JSON utf8; the request body follows
as `DATA`, then `END`. The response is `DATA`: a `u32` length-prefixed JSON head `{ status, headers }`,
then the body, then `END`. `decodeHttpResponseHead` takes the bytes received so far and returns
`undefined` until the head is complete; a head over 1 MiB or a malformed head is `protocol`.
`streamBody(stream, first?)` takes over a stream's DATA and END as a `ReadableStream` body (after
`first`, the bytes read past a head): it credits the peer only as the body is read, cancelling it resets
the stream (a third argument `"discard"` only drops the rest and credits it: a host refuses an upload
halfway and still answers on the same stream), and `fail()` errors it for a reset whose `onReset` the caller keeps (the host aborts its
request there too). Ranges,
content types and caching are ordinary headers.

## Messages over a stream

A stream that carries a WebSocket's traffic (the host's `wire` and `speech` kinds) frames each message
as `u32` body length, `u8` kind (`1` text, `2` binary) and the body, so message boundaries survive any
DATA chunking. `writeStreamMessage` writes one (header and body as two writes, so a large body is copied
once); `readStreamMessages(stream, maxBytes, onMessage)` reassembles them, awaits `onMessage` before the
stream credits more data (a slow consumer holds its peer back), and resets the stream with 1009 for a
message over `maxBytes` (refused at its header, before the body is buffered) or 1002 for an unknown kind
or a text message that is not UTF-8 — the codes a WebSocket closes with — and tells the stream's owner
through `onReset`, as the peer's own reset would. `StreamMessageReader` and
`encodeStreamMessage` are the same codec without a stream.

## Transports

`ChannelTransport` is an ordered, message-preserving byte pipe; handshake messages and frames are
WebSocket binary messages. `wsTransport(socket)` adapts a browser/Bun client `WebSocket`
(`binaryType = "arraybuffer"`), queues sends made while it connects, and narrows close codes to the
ones a client may send (1000, 3000–4999). `ServerSocketTransport` adapts a server-side socket (Bun's
`ServerWebSocket` shape, `ServerSocket`) whose handlers call `received` and `closed`; a text message is
no channel traffic and closes it with 4400. Hosts and relays use it.

`streamTransport(stream)` makes a channel stream another channel's transport, so a relay carries a
client's channel to a host inside its own channel with the host ([[submodule-server-relay]]). Each
transport message is one binary stream message (§ Messages over a stream); `close(code)` writes the
code as a final text message (four digits, read back by `streamCloseCode`) and ends the stream. *Why
not RESET:* a reset drops what the receiver has not read yet, so a refusal's code would overtake the
encrypted `CLOSE` before it, while a message arrives after the data before it. The peer's END without
a code closes with 1000, a RESET with its code.
`memoryTransportPair({ latencyMs, bytesPerTick, tamper })` links two in-memory ends for tests. Delivery
is always asynchronous and in order; `bytesPerTick` throttles each direction per scheduler tick and
drives `bufferedAmount`; `tamper` may rewrite or drop a message.

## Deliberately not here

- No routing or relaying: a relay forwards the transport's bytes (through `streamTransport` on the
  host's side) and never sees a key. Reconnecting to a host is the link subpath's, above any transport.
- No persistence or key storage: callers keep the identity key and the channel secret.
- No resumption: a reconnect is a fresh handshake. Replay safety and delivery after a reconnect belong
  to the wire's resume/ack, not to the channel.
- No version negotiation beyond the `v1` prologue; a mismatch fails the handshake.

## Verification

`bun test` in this package covers the IK and XX round trips with payloads both ways, the identity
failures (wrong pinned key, forged bindings, a rotated static key, an XX answer to IK, prologue
mismatch), refusal, handshake and ping timeouts, an IK replay, a flipped ciphertext byte, three 5 MiB
streams through a 1 KiB-per-tick transport with the unread bound checked, transport backpressure,
resets and closes, `bufferedAmount`, the HTTP heads, stream messages split at every size, a real
WebSocket, and a channel nested in another channel's stream (a round trip, an IK refusal's code, a
close delivered after the data before it). The Noise core is cross-checked against the
cacophony vectors for both patterns, embedded in `src/fixtures/cacophony-vectors.json` from
cacophony commit `18b7348c`.
