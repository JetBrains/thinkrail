---
id: submodule-server-people
type: submodule-design
status: active
title: people — the host's identity, owner token, people and devices
parent: module-server
references: [remote-access, submodule-server-access, module-contracts]
---

## Responsibility

Who may connect to this host and how they prove it. `access` decides what a principal may do; `people`
owns the stored facts a principal is built from and the flows that hand one out. Everything lives under
`<dataDir>/access/`, written 0600 through a temporary file and a rename.

- **Identity** (`identity.json`): the host's Ed25519 key pair. `publicKey` is the base64url raw key,
  `hostId` the first 16 base32 characters of its SHA-256 (lowercase), `fingerprint` four groups of four hex
  digits of the same hash for a person to compare with the terminal. A corrupt or inconsistent file is
  regenerated (devices then re-join: their keys are filed under the old `hostId`).
- **Owner token** (`owner-token`): 32 random bytes, base64url. Its holder is `LOCAL_OWNER`
  ([[remote-access]] Decision 3: authority is a credential, never "it came from loopback").
  `THINKRAIL_OWNER_TOKEN` overrides it for one process (dev, e2e); a rotation writes a new file token and
  replaces the override. Compared in constant time over SHA-256 digests.
- **People** (`people.json`, version 1): `{ ownerPersonId?, people: [{ id, name, createdAt, grants,
  devices: [{ id, name, publicKey, createdAt, lastSeenAt? }] }] }`. Grants are host-wide in this version: a
  person holds one `{ role, on: "host" }`, which `setRole` replaces. The owner person is created as "Owner"
  with an owner grant on first need (`ownerPerson()`); it cannot be removed or given another role. A device
  key is registered at most once on the host. `touch` writes `lastSeenAt` at most once a minute per device.
  Reads are cached on the file's mtime, size and inode; a file that does not parse is set aside
  (`people.json.corrupt-<ms>`) and the host starts with no people.

## Flows

`flows.ts` holds the flows as functions over one `PeopleState` (identity, store, owner token and the
in-memory parts below, with an injected clock); `service.ts` keeps the process's state for the current data
dir (`peopleState()`), and `resetPeopleState()` forgets the in-memory parts as a restart does. A refusal
is an `AccessFlowError` with a closed `AccessErrorCode` ([[module-contracts]] § Access): an expected
outcome, never reported to Error Tracking.

- **Challenges** (`challenges.ts`): 32 random bytes, single use, 2 minutes, at most 1024 live (the oldest
  is dropped). A proof uses its challenge up before its signature is checked, so neither a failed nor a
  replayed proof can be retried with it.
- **Proofs.** A device signs a domain-separated transcript with its Ed25519 key: `session`
  (`"thinkrail/session/v1" || hostPub || challenge`), `claim` (`… || tokenId`) or `join` (`… || inviteId`),
  all built by contracts so the browser builds the same bytes. A claim or join also sends an HMAC-SHA256
  keyed by the link's token over `devicePub || challenge`: proof that the device read the link, while the
  host only ever receives the token's id, `base64url(SHA-256(token))`. The scheme is #1090's
  (`remote/pairing.ts`).
- **Claim token** (`tokens.ts`): one at a time, 10 minutes, minted at boot while the host has no owner
  person and re-minted on demand. `claim` is allowed only while no owner person exists; it creates the owner
  person (with the name the device gave) and its first device, and signs it in.
- **Invites**: `{ id, token, role, forPersonId?, requireApproval (default true), name?, createdAt,
  expiresAt }`, 10 minutes by default, at most 7 days, in memory only, single use. The link carries the
  token in its fragment (`/join#k=<token>`), so it never reaches a server log. `join` with approval adds a
  pending join (`joins.ts`) whose six-digit code comes from SHA-256 of the join handshake
  (`joinCodeInput`), which the joining page derives on its own, so both screens show the same digits;
  without approval it adds the device at once and signs it in. An invite for an existing person adds the
  device to them and keeps their grants; otherwise the person is created with the invite's role, named by
  the device (or the invite's name).
- **Pending joins**: 10 minutes to decide; `approveJoin` adds the person and device, after which the
  waiting device signs in with its own key; `denyJoin` refuses. A decided or expired join still answers
  `join-status` for 10 more minutes.
- **Sessions** (`sessions.ts`): 32 random bytes per sign-in, 14 days, the expiry moved on by every use, at
  most 32 per device. In memory: a restart drops them and clients sign in again with their device key.
- **Owner sessions** (`OwnerSessions`): what `ownerSignIn` exchanges a matching owner token for (the
  launcher's `?owner=` link), 32 random bytes, at most 64 live (the oldest dropped), with no expiry of
  their own: they end with the process, `rotateOwnerToken` or sign-out. The persistent token never goes
  into a cookie, so a cookie leaked to another service on the same hostname
  ([[submodule-server-host]] § Access, residual risk) stops working when the host restarts or the owner
  rotates the token, instead of granting the owner for as long as the token lives.
- **View tokens** (`viewTokens.ts`): `mintViewToken` (behind `access.viewToken`) mints a random token,
  in memory, for the `/view/~<token>/…` URLs a cookie-less page loads ([[submodule-server-host]]), bound to
  its holder (the owner token, or one device and its person), one workspace and the folder of the page
  it was asked for (`viewFolderOf`: a page path that is relative and stays inside; the root for a
  root-level page), for 15 minutes, at most 1024 live (the oldest dropped). `viewPrincipal(token,
  workspaceId, path)` answers the owner or the device's current person principal when the token is live
  and its folder holds that normalized path in that workspace, else `ANONYMOUS`; revoking the device,
  removing the person or rotating the owner token drops the holder's tokens. So a page that leaks its
  own token by navigation lends nothing but its folder, and only until the token expires.
- **`principalFor(credentials)`**: any matching owner token or a live owner session → `LOCAL_OWNER`; else
  a live session whose device still exists → the person principal (and `touch`); else `ANONYMOUS`.
- **Authentication generations.** The store keeps an in-memory counter per person, moved on by
  `setRole`, `revokeDevice` (for the device's person) and `removePerson`; the owner token keeps one moved
  on by `rotate`. A resolved principal carries its counter (`generation`), and `isCurrentPrincipal` tells
  whether it still matches: a principal resolved before such a change is stale even when its session
  survived it (a role change keeps sessions). The counters need no persistence: a restart drops every
  principal with them. `summaryOf` names the
  owner-token holder by the owner person when one exists, without creating it.

## Management

`manage.ts` backs the `access.*` wire methods ([[module-contracts]] § Access): `accessState` (people with
the owner person first — created on first need — their devices, the pending joins and the live invites),
`createInvite`, `cancelInvite`, `approvePendingJoin` / `denyPendingJoin`, `renamePerson`, `renameDevice`,
`setRole`, `revokeDevice`, `removePerson` and `rotateOwnerToken` (which drops every owner session).
Revoking a device drops its sessions;
removing a person drops theirs and forgets their invites and waiting joins. A change that ends something
returns a `Revoked` (`{ deviceId }`, `{ personId }` — a role change too, since a connection carries the
grants it was admitted with — or `{ ownerToken }`), by which `host` closes the live connections it carried.
A request naming a person, device, invite or join that is gone throws `AccessTargetGoneError`
(`CodedError("ACCESS_UNKNOWN")`): another owner changed it meanwhile.

Ported in spirit from OLavrik's #1090 draft (`remote/identity.ts`, `remote/deviceRegistry.ts`): the key
shape and the mtime-cached registry, without the Nostr derivation.

## Boundary

- **Public surface:** the `index.ts` barrel.
- **Allowed deps:** `access` (types, `ANONYMOUS` / `LOCAL_OWNER`, `hostRoleOf`), `persistence`
  (`dataDir`), `log`, `@thinkrail/contracts`, `@thinkrail/shared` (`CodedError`), `node:crypto`,
  `node:fs`, `node:os` (the host name).
- **Forbidden:** transports, requests, sockets and the client registry (`host` owns them); deciding what a
  principal may do (`access`).
