---
id: submodule-server-push
type: submodule-design
status: active
title: push — Web Push to a device's installed PWA
parent: module-server
references: [remote-access]
tags: [remote, public-surface-checked]
---

## Responsibility

The host's half of standard Web Push ([[remote-access]] Decision 10): it tells a phone's installed PWA
that a chat needs input or finished. The push goes through the browser vendor's push service, is
signed with the host's own VAPID key and is encrypted to the device. Everything is built on
`node:crypto`. Nothing calls the module yet: the phone work adds the wire method that stores a
subscription and the notifier that sends.

## Boundary

- **Owns:**
  - the host's VAPID key pair (`<dataDir>/push/vapid.json`) and the RFC 8292 authorization;
  - RFC 8291 `aes128gcm` payload encryption;
  - the send to a push service;
  - the device → subscription store (`<dataDir>/push/subscriptions.json`).
- **Public surface (barrel):** `loadVapidKeys`, `VapidKeys`, `sendWebPush`, `SendWebPushOptions`,
  `WebPushResult`, `WebPushUrgency`, `WebPushFetch`, `MAX_WEB_PUSH_PLAINTEXT`,
  `createPushSubscriptionStore`, `PushSubscriptionStore`, `DeviceWebPushSubscription`,
  `WebPushSubscription`, `parseWebPushSubscription`.
- **Allowed deps:** `persistence` (only `dataDir`, for the default folder); `node:crypto`, `node:fs`,
  `node:path`. The caller injects `fetch` and the clock.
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
  - Each device id has at most one subscription, stored as `{ version: 1, subscriptions:
    [{ deviceId, endpoint, keys: { p256dh, auth } }] }` with mode 0600.
  - The store reads the file once when it is created and atomically replaces it on each change.
  - `upsert` accepts only what `parseWebPushSubscription` accepts and throws a `TypeError`
    otherwise. It drops any other device that holds the same endpoint, so re-pairing a browser never
    produces double notifications.
  - `remove(deviceId, endpoint?)` given the endpoint a `gone` reply was about removes the
    subscription only while it is still that one. A device that re-subscribed while that push was in
    flight keeps its new subscription.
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
- **Endpoints are not allow-listed.** The only requirement is `https:`. Endpoints come from devices
  the host already admitted. An allow-list of the known push services would stop a paired device
  from aiming the host's blind POST at an arbitrary URL, but would refuse self-hosted push services.
  The phone work decides.
