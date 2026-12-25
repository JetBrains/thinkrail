---
id: submodule-server-push
type: submodule-design
status: active
title: push — Web Push to a device's installed PWA
parent: module-server
references: [remote-access, submodule-server-host, module-contracts]
tags: [remote, public-surface-checked]
---

## Responsibility

The host's half of standard Web Push ([[remote-access]] Decision 10): it tells a phone's installed PWA
that a chat needs input or finished. The push goes through the browser vendor's push service, is
signed with the host's own VAPID key and is encrypted to the device. Everything is built on
`node:crypto`. `host` composes it ([[submodule-server-host]] § Web Push): the `push.*` wire methods, who
a push goes to and what it says.

## Boundary

- **Owns:**
  - the host's VAPID key pair (`<dataDir>/push/vapid.json`) and the RFC 8292 authorization;
  - RFC 8291 `aes128gcm` payload encryption;
  - the send to a push service;
  - the subscription store (`<dataDir>/push/subscriptions.json`);
  - the allow-list of push services a subscription may name (`isKnownPushService`);
  - when a chat's state is worth a push (`createPushTriggers`, § Triggers).
- **Public surface (barrel):** `loadVapidKeys`, `VapidKeys`, `sendWebPush`, `SendWebPushOptions`,
  `WebPushResult`, `WebPushUrgency`, `WebPushFetch`, `MAX_WEB_PUSH_PLAINTEXT`,
  `createPushSubscriptionStore`, `PushSubscriptionStore`, `DeviceWebPushSubscription`,
  `WebPushSubscription`, `parseWebPushSubscription`, `isKnownPushService`, `createPushTriggers`,
  `PushTrigger`, `PushTriggers`.
- **Allowed deps:** `persistence` (only `dataDir`, for the default folder); `@thinkrail/contracts`
  (session state types); `@thinkrail/shared/secretFile`; `node:crypto`, `node:fs`, `node:path`, `node:util`. The caller injects `fetch` and the clock.
- **Forbidden:**
  - importing `host` or any feature module;
  - deciding who is notified or what a notification says, because the caller builds the payload;
  - logging or reporting, because outcomes are returned to the caller;
  - any npm dependency, including a push library.

## Trust

The browser vendor's push service (FCM, Mozilla autopush, Apple, WNS) is the one third-party service
on the path, and it sees only ciphertext. The payload is encrypted to the device's P-256 key and
`auth` secret, which only the device and the host hold.

The push service does see metadata:
- the endpoint and the timing of each push;
- the body size, since no padding is added;
- the plaintext `TTL`, `Urgency` and `Topic` headers.

A topic must therefore be an opaque id and never content. The VAPID JWT proves to the push service
that a push comes from the key the subscription was created with.

## Rules

- **VAPID key (RFC 8292).**
  - The host has one P-256 key, created on the first `loadVapidKeys()`. The module never rotates it.
  - The file holds `{ version: 1, privateKey: <base64url scalar> }` with mode 0600 in a 0700 folder.
    The public point is derived from the scalar, so the two cannot disagree.
  - The file is created by a no-overwrite link, so two processes racing to create it end up with the
    same key.
  - A file that does not yield a valid key is set aside as `vapid.json.corrupt-<epoch>` and replaced.
    Any other read error throws, so an I/O fault never rotates the key by accident.
  - A new key orphans every subscription made with the old `applicationServerKey`. Push services
    refuse those subscriptions, typically with 401 or 403, which is not `gone`. The PWA therefore compares its
    subscription's key with the host's `applicationServerKey` and re-subscribes when they differ.
- **`applicationServerKey`.** This is the uncompressed point (65 octets, base64url) that the client
  passes to `pushManager.subscribe`.
- **Authorization.**
  - Each send signs a fresh ES256 JWT with a raw `r‖s` signature.
  - Its claims are `aud` (the endpoint's origin), `exp` and `sub`.
  - `exp` is now + 12 h. RFC 8292 allows up to 24 h; half of that absorbs clock skew.
  - `sub` is a `mailto:` or `https:` URL that the caller passes in; Apple refuses a push without a
    valid one.
  - It is sent as `Authorization: vapid t=<jwt>, k=<applicationServerKey>`.
- **Encryption (RFC 8291 over RFC 8188).**
  - Every message gets a fresh ephemeral ECDH key and a fresh 16-octet salt.
  - IKM = HKDF-SHA-256(salt = `auth`, ECDH secret, `"WebPush: info\0" ‖ ua_public ‖ as_public`, 32).
  - CEK and nonce are HKDF(salt, IKM, the `aes128gcm` / `nonce` infos, 16 / 12).
  - The header is salt ‖ rs = 4096 ‖ 65 ‖ as_public, followed by one record that ends with the 0x02
    delimiter and carries no padding.
  - The plaintext is at most `MAX_WEB_PUSH_PLAINTEXT` (3993) octets, so the whole body fits the 4096
    octets a push service must accept. A larger payload is a `RangeError`.
  - The RFC 8291 Appendix A vector is checked byte for byte.
- **Send.**
  - The subscription is checked exactly as the store checks it. Invalid input is a caller bug and
    fails as a `TypeError` or `RangeError` before any network request. This covers a non-`https:`
    endpoint, a TTL that is not a non-negative integer, and a topic that is not 1–32 base64url
    characters.
  - The request carries `Content-Encoding: aes128gcm`, `Content-Type: application/octet-stream`,
    `TTL`, `Authorization`, and `Urgency` / `Topic` only when given.
  - The request times out after 10 s and does not follow redirects.
  - Results:
    - 2xx → `{ ok: true }`;
    - 404 or 410 → `gone`, and the caller deletes the subscription;
    - any other status → a failure that keeps the subscription;
    - no response (network failure or timeout) → `status: 0`.
  - Delivery problems never throw.
- **Subscriptions.**
  - Subscriptions are keyed by endpoint, each with the device id that owns it. One device id may own
    several, because all browsers of one tailnet login share an id; past 20 the oldest is dropped. They are
    stored as `{ version: 1, subscriptions: [{ deviceId, endpoint, keys: { p256dh, auth } }] }` with mode 0600.
  - The store reads the file once when it is created and atomically replaces it on each change.
  - `upsert` accepts only what `parseWebPushSubscription` accepts and throws a `TypeError`
    otherwise. One it already holds, with the same device and keys, writes nothing, so a browser may hand
    its own over again at any time. It moves an endpoint another device holds to this one, so re-pairing a browser never
    produces double notifications.
  - `remove(deviceId, endpoint)` removes that one subscription, and only while that device owns it. The
    device's other browsers, and one that re-subscribed meanwhile, keep theirs.
  - Reads return copies.
  - A file that is not a version-1 list is set aside, and the store starts empty; phones subscribe
    again the next time they open. Unusable entries are dropped when the file is loaded.
- **Wire door.**
  - `parseWebPushSubscription` takes a browser's `PushSubscription.toJSON()`. It requires:
    - an `https:` endpoint;
    - a `p256dh` that is a P-256 point on the curve, which RFC 8291 §7 requires the sender to check;
    - a 16-octet `auth`.
  - Extra fields such as `expirationTime` are dropped.
  - The wire method that will call it owns its refusal code, so this module adds no `WsErrorCode`.
- **Endpoints are allow-listed.** `isKnownPushService` accepts an `https:` endpoint on the default port,
  without credentials, whose host is exactly `web.push.apple.com`, `fcm.googleapis.com` or
  `updates.push.services.mozilla.com`, or ends in `.notify.windows.com` (WNS). The host's send is a blind
  POST to whatever a paired device subscribed with, so without the list a device could aim it at a
  loopback or intranet address (SSRF). The cost is that a self-hosted push service is refused; no browser
  ships one. The store keeps `https:` only (an older file stays readable); the wire door and the send
  apply the list.

## Triggers

`createPushTriggers()` keeps, per chat, the last normalized session state ([[module-contracts]]
§ Normalized session state) it was shown, and `observe(record)` answers a trigger on a rising edge:

- **Needs input**: `needsInput` went from null to set. That starts an episode; every record until it is
  null again (another question, a dialog after a tool call) belongs to the same episode, so a chat pushes
  once per episode.
- **Completed**: `completionUnread` lights for a completion id not yet handled (`cancelled` never does). A
  completion seen read while no background work holds it is handled, so relighting it by hand (*Mark as
  unread*) never pushes, while one held unread by background work pushes when that work ends.
- **The first record of a chat primes** without a trigger, as the web notifications do, so a host that
  starts, or a chat a client attaches, never pushes for what was already waiting.

`stillDue(trigger)` says whether the chat is still in that episode or has shown that completion
unread ever since (once read it is never due again, even relit by hand), so a caller that delays a push (to let a watching client read it first) can drop it; `titleOf`
is the chat's last title (or first prompt); `forget` drops a deleted chat.
