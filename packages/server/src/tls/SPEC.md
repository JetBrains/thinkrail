---
id: submodule-server-tls
type: submodule-design
status: active
title: tls — built-in ACME certificates
parent: module-server
depends-on: [module-contracts]
references: [remote-access]
tags: [remote, tls, public-surface-checked]
---

## Responsibility

Gives a node a browser reaches (`thinkrail serve --public`, `thinkrail relay`) a browser-trusted
certificate with no domain, no Caddy and no ACME dependency ([[remote-access]] Decision 8): a minimal
RFC 8555 client, the PKCS#10 request it finalizes with, a manager that keeps one certificate valid on disk
and in memory, and detection of the host's own public address. `host` serves with it
([[submodule-server-host]] § Listeners): `bootHost({ acme })` builds the manager, `http01Handler` answers
on port 80 and every `onChange` moves the https listener onto the new certificate.

## Boundary

- **Owns:** the ACME protocol (JWS, nonces, account, order, http-01, finalize, download), CSR/DER encoding,
  `<dataDir>/tls/` (account key, certificates), renewal timing and backoff, and the public-address rule.
- **Public surface (barrel):** `createAcmeClient`, `AcmeError`, `LETS_ENCRYPT_DIRECTORY`,
  `LETS_ENCRYPT_STAGING_DIRECTORY`, `createCertificateManager`, `SHORTLIVED_PROFILE`, `createTlsStore`,
  `tlsDir`, `detectPublicIp`, `isPublicIp`, `type AcmeClient`, `type AcmeClientOptions`,
  `type AcmeFailureReason`, `type CertificateOrder`, `type Http01Responder`, `type CertificateManager`,
  `type CertificateManagerOptions`, `type ServedCertificate`, `type CertificateIdentifier`,
  `type StoredCertificate`, `type TlsStore`.
- `testAcme.ts` is test-only, outside the barrel: a strict DER reader, a CSR parser, a fake CA that issues
  chains, and `startFakeAcme`, an RFC 8555 server on `Bun.serve` (JWS and nonce checks, `meta.profiles`,
  http-01 that fetches the token back, pending polls with `Retry-After`, injected problems).
- **Allowed deps:** `@thinkrail/shared` (`CodedError`, `writeSecretFile`), `persistence` (`dataDir`), `log`, and Bun/Node
  built-ins (`node:crypto` keys, signatures and `X509Certificate`; `fetch`) — no npm package.
- **Forbidden:** `host` or any feature module, listening on a port, choosing the directory or the
  identifiers (the launcher's flags), and any third-party lookup of the public address.

## ACME client

`createAcmeClient({ accountKey, fetch?, sleep?, maxPolls? })` → `obtainCertificate({ directoryUrl,
identifiers, profile?, csr, http01 })` → the PEM chain. Every call reads the directory and posts
`newAccount` (`termsOfServiceAgreed: true`; the CA answers an existing key with its account URL), so the
client keeps no state between orders.

- Requests are flattened JWS, ES256 (P-1363 signature), `jwk` for `newAccount` and `kid` after it; each
  response's `Replay-Nonce` is the next nonce, else `newNonce` is asked with `HEAD`. A `badNonce` is retried
  once with the nonce it carried.
- `newOrder` carries `identifiers` (`ip` per RFC 8738, `dns`) and the draft-ietf-acme-profiles `profile`
  only when the directory's `meta.profiles` lists it; otherwise the CA's default profile applies.
- Each pending authorization's http-01 key authorization (`token.` + the RFC 7638 account-key thumbprint)
  is provided through `Http01Responder` until it settles, then withdrawn. Authorizations, the order and
  finalization are polled with POST-as-GET, waiting `Retry-After` (2 s without one, 30 s at most) up to 30
  times.
- Failures throw `AcmeError` — `CodedError("TLS_ACME_FAILED")` with a `reason` from the closed
  `AcmeFailureReason` set: the step (`directory` covers nonces; `challenge` covers authorizations) or
  `rate-limited` for the CA's `rateLimited` problem or HTTP 429 at any step, with its `retryAfterMs`. The
  reason is the error's own field, not a `WsErrorDetail`: the code is host-only ([[module-contracts]]),
  logged for Error Tracking and worded by the launcher. The message carries the CA's problem detail.

## CSR

`createCsr(identifiers, { publicKey, privateKey })` builds the DER PKCS#10 request with the in-house
encoder in `der.ts` (SEQUENCE, SET OF sorted by encoding, OID, INTEGER, BIT/OCTET STRING, UTF8String,
context tags): version 0, the subject, the P-256 SPKI, an `extensionRequest` with one subjectAltName of
`iPAddress` (4 or 16 bytes) and `dNSName` entries, signed ecdsa-with-SHA256. The subject CN is the first
`dns` identifier of at most 64 bytes; an IP-only request has an empty subject, since a CA may read a CN
as a DNS name and Let's Encrypt omits the CN from IP certificates anyway.

## Certificate manager

`createCertificateManager({ identifiers, directoryUrl, profile?, store, acme, waitForFirst?, now?, schedule?, random? })`.
Identifiers are validated and canonicalised first (RFC 5952 IPv6, lower-case hostnames with a dot, no
wildcard — http-01 cannot prove one); an invalid list throws `TypeError`.

- **Profile:** `shortlived` when any identifier is an IP address (Let's Encrypt issues IP certificates only
  under it, valid about 160 h), else the CA's default, unless `profile` says otherwise.
- **Storage:** `<dir>/<name>.pem` (0600) holds the PKCS#8 key and then the chain, replaced in one step, so a
  write that fails leaves the previous pair whole; `<name>` is the first identifier with characters outside `[A-Za-z0-9.-]` replaced by `_`, plus an
  8-hex hash of the directory URL for any directory but Let's Encrypt production, so a staging certificate
  is never served as a production one. A stored pair is used only when the key matches the certificate and
  its SANs cover every identifier; otherwise it is replaced. `account.json` (`{ version: 1, key: <JWK> }`,
  0600) holds the account key; an unreadable one is set aside as `.corrupt-<epoch>` and a new account made.
- **Start:** loads the stored pair, obtains one if it is missing or due, and resolves with `current()`. It
  rejects with the failure only when there is nothing to serve; the retry is scheduled either way. With
  `waitForFirst` it logs the failure and the next try and resolves once a retry succeeds (null after `stop()`):
  a service manager starts a process that ended again within seconds, which would forget the backoff and order anew.
- **Renewal:** due once less than a third of the validity remains; checked every hour ±10 % (jitter, so
  hosts do not renew in step). Each renewal uses a new P-256 certificate key.
- **Backoff:** after a failure, 1 min doubling to 6 h, never sooner than the CA's `Retry-After`, however long (a wait past one timer's limit runs over several); a success
  resets it. A failure never deletes or overwrites the stored or served certificate, even an expired one,
  which stays served until a renewal succeeds. A certificate that cannot be written is still served from
  memory, so a full disk never burns the CA's duplicate-certificate limit.
- `current()` → `{ cert, key, notAfter }` or null; `onChange(listener)` fires on every replacement (load
  included) and returns an unsubscribe; `http01Handler(request)` answers `GET`/`HEAD`
  `/.well-known/acme-challenge/<token>` with the key authorization (`application/octet-stream`), 404 for
  an unknown token, and null for any other path; `stop()` cancels the next check.

## Public address

`detectPublicIp(interfaces = os.networkInterfaces())` returns the first non-internal interface address
`isPublicIp` accepts, IPv4 before IPv6, or null. `isPublicIp` accepts only global unicast: IPv4 outside the
IANA special-purpose blocks (private, CGNAT, loopback, link-local, documentation, benchmarking, multicast,
reserved) and IPv6 inside `2000::/3` outside `2001::/23`, `2001:db8::/32`, `2002::/16` and `3fff::/20`.
Behind NAT the answer is null and the launcher requires `--ip` or `--domain`; no outside service (nor the
ACME server) is asked, so detection never leaks that a host exists.
