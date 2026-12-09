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

Ported in spirit from OLavrik's #1090 draft (`remote/identity.ts`, `remote/deviceRegistry.ts`): the key
shape and the mtime-cached registry, without the Nostr derivation.

## Boundary

- **Public surface:** the `index.ts` barrel.
- **Allowed deps:** `access` (types), `persistence` (`dataDir`), `log`, `@thinkrail/contracts`,
  `@thinkrail/shared`, `node:crypto`, `node:fs`.
- **Forbidden:** transports, requests, sockets and the client registry (`host` owns them); deciding what a
  principal may do (`access`).
