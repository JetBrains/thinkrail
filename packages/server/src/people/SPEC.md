---
id: submodule-server-people
type: submodule-design
status: active
title: people — the host's identity, owner token, people and devices
parent: module-server
references: [remote-access, submodule-server-access, module-contracts, submodule-server-tailscale, module-channel, submodule-server-relay]
---

## Responsibility

Who may connect to this host and how they prove it. `access` decides what a principal may do; `people`
owns the stored facts a principal is built from and the flows that hand one out. Everything lives under
`<dataDir>/access/`, written 0600 through a temporary file and a rename.

- **Identity** (`identity.json`): the host's Ed25519 key pair. `publicKey` is the base64url raw key,
  `hostId` the first 16 base32 characters of its SHA-256 (lowercase), `fingerprint` four groups of four hex
  digits of the same hash for a person to compare with the terminal, and `linkFingerprint` the whole hash
  (base64url), which every claim and invite link carries as `fp` so a client checks the key it pins. A corrupt or inconsistent file is
  regenerated (devices then re-join: their keys are filed under the old `hostId`).
- **Channel key** (`channel-key.json`, `channelKey.ts`): the X25519 static key of the host's end-to-end
  channel ([[module-channel]]) with its binding, the identity's Ed25519 signature over it. It is loaded on
  first use (`state.channelKey.keys()`, asynchronous because `channelKeysFrom` takes an asynchronous
  signer), created when missing or corrupt, and rewritten when the stored binding no longer matches the
  identity; a regenerated identity keeps the X25519 key and rebinds it. `whoami` advertises
  `channelPublicKey` and `channelBinding` beside `hostPublicKey`, which a pairing device pins.
- **Owner token** (`owner-token`): 32 random bytes, base64url. Its holder is `LOCAL_OWNER`
  ([[remote-access]] Decision 3: authority is a credential, never "it came from loopback").
  `THINKRAIL_OWNER_TOKEN` overrides it for one process (dev, e2e); a rotation writes a new file token and
  replaces the override. Compared in constant time over SHA-256 digests. `storedOwnerToken()` reads the
  current data dir's token without creating one, for a local command such as `thinkrail claim-link` that
  talks to the running host. `readOwnerToken(dir, env)` is the same for a given access directory; the gateway's
  `claim-link` reads the gateway's own directory with an empty environment, since `THINKRAIL_OWNER_TOKEN` is a
  host's token and would be refused there ([[submodule-server-gateway]] § The way back in).
- **People** (`people.json`, version 1): `{ ownerPersonId?, people: [{ id, name, createdAt, grants,
  devices: [{ id, name, publicKey, createdAt, lastSeenAt? }], identities? }], tailscale? }`. A person
  holds at most one host grant `{ role, on: "host" }`, which `setRole` replaces, and any number of
  **scoped grants** `{ role, on: { kind: "project" | "workspace" | "session", id }, expiresAt? }` from shares
  (below); `addGrant` replaces a grant on the same resource, `removeGrant` ends one, and both move the
  person's authentication generation on, so their connections reconnect with the grants they now hold.
  `identities` are keys that sign a person in without a device key — today only `tailscale:<login>` — and
  each is held by one person at most; `tailscale` is the Tailscale mode setting (below), defaults when
  absent or malformed. Both fields are optional, so the file stays version 1. The owner person is created as "Owner"
  with an owner grant on first need (`ownerPerson()`); it cannot be removed or given another role. A device
  key is registered at most once on the host. `touch` writes `lastSeenAt` at most once a minute per device;
  it is only status, so a failed write (a full disk) is logged and fails no request or channel.
  Reads are cached on the file's mtime, size and inode; a file that does not parse is set aside
  (`people.json.corrupt-<ms>`) and the host starts with no people.

- **Guest approvals** (`guest-approvals.json`, `guestApprovals.ts`): the owner's "allow for this guest
  in this chat" answers ([[submodule-server-agent]] § Shared chats) as `{ version: 1, approvals: [{ sessionId,
  personId, at }] }`, read on first use, at most 4096 (the oldest dropped). *Why here:* they are part of what
  a grant lets its person do, so they end with it: `revokeGrant` drops that chat's (a chat grant) or all of
  the person's (a workspace or project grant), `removePerson` all of theirs, a share given anew starts
  without them there, and a deleted chat, or each chat of an
  archived workspace, forgets its own (`forgetSession`, through the agent's store). Forgetting never throws:
  a failed save is logged and tried again at the next change, and what was forgotten while the file could not be
  read is left out by the first read that works, so the deletion or removal goes on. Only a share
  given anew needs it saved first (`resetPerson`), so an old approval never comes back with the new grant;
  a file that cannot be read is an error there, never an empty list.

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
  person and re-minted on demand (`mintClaimToken`; `liveClaimToken` is the unused, unexpired one).
  `mintOwnerLink` (behind `POST /access/owner-link`, host admin) answers the claim while there is no owner
  person and else an owner-person invite without approval: how a launcher holding the owner token — the
  desktop after an SSH bootstrap — pairs a device as the owner.
  `claim` is allowed only while no owner person exists; it creates the owner person (with the name the
  device gave) and its first device.
- **Invites**: `{ id, token, role, forPersonId?, requireApproval (default true), name?, scope?,
  grantExpiresAt?, createdAt, expiresAt }`, 10 minutes by default, at most 7 days, in memory only, single
  use. An invite with a **scope** is a **share** ([[remote-access]] Decision 2): it grants its role (`viewer` or
  `prompter`) on that project, workspace or chat only, until `grantExpiresAt` (`grantTtlMinutes` after the
  invite was made; absent, without end), and no host grant. The host checks that the scope names
  something it holds before it mints one. The link carries the
  token and the host's `linkFingerprint` in its fragment (`/join#k=<token>&fp=<fingerprint>`), so neither
  reaches a server log. `join` with approval adds a
  pending join (`joins.ts`) whose six-digit code comes from SHA-256 of the join handshake
  (`joinCodeInput`), which the joining page derives on its own, so both screens show the same digits;
  without approval it adds the device at once. An invite for an existing person adds the
  device to them and keeps their grants; otherwise the person is created with the invite's role, named by
  the device (or the invite's name). A share's join creates the person with just the scoped grant; one for an
  existing person adds the grant to them. A **device already on this host** may open a share (a guest
  given a second chat): it is not refused as `device-registered`, no device is added, and approval (or the
  invite without it) adds the share's grant to that device's person. So does a page whose body says `signedIn`
  and whose request is already somebody's (a tailnet login): it needs no device, so its key is not registered,
  and a request that is nobody's is refused. A share for no more than the role such an opener holds on the host
  adds nothing: it answers `joined`, asks no owner and stays unused, so a teammate who opens a guest's link just
  gets the chat.
  Any other **new device on somebody's request** is a client pairing itself: it is added to that person, so
  nobody becomes two people. It gets all their access, not only the share's, so it always waits for an owner,
  also when the invite needs no approval, and is told `joined` only once it is added. When their host role
  covers the share, the join is for that role on the whole host, without scope or end, and approving it
  changes none of their grants or guest approvals.
  A waiting share join carries its `scope`, so the Share dialog lists it beside its chat.
- **Pending joins**: 10 minutes to decide, a share's never past its `grantExpiresAt`; `approveJoin` adds the person and device in one write, so a failed one leaves the join waiting and a claim or invite link unspent (a tailnet login, or a
  gateway person's key, § Gateway-spawned hosts), after which the waiting device signs in with its own key;
  `denyJoin` refuses. A share given to someone already here first forgets their guest approvals there, then
  writes the grant (and device): a failed write of either gives no access and leaves the join or link to use again.
  A decided or expired join still answers
  `join-status` for 10 more minutes.
- **Only `signIn` makes a session.** A claim or join answers who the device now is and no credential,
  whoever asked: an installed client pairs over plain HTTP routes a relay can read, and then proves its
  key on the channel. A browser follows its claim or join with `POST /access/session`.
- **Sessions** (`sessions.ts`): 32 random bytes per sign-in, 14 days, the expiry moved on by every use, at
  most 32 per device. In memory: a restart drops them and clients sign in again with their device key.
  Sign-out ends all sessions of its device: a device key is one browser, which holds several sessions once it
  signed in again, and never another person's.
- **Owner sessions** (`OwnerSessions`): what `ownerSignIn` exchanges a matching owner token for (the
  launcher's `?owner=` link; a browser that still holds a live one keeps it), 32 random bytes, at most 64 live (the oldest dropped), with no expiry of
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
  removing the person, rotating the owner token or signing out of the session that asked for it drops the
  holder's tokens. So a page that leaks its
  own token by navigation lends nothing but its folder, and only until the token expires.
- **`summaryOf(principal)`** also lists the principal's live scoped grants (`scopedGrantsOf`), so a client
  knows which chats a guest may read or write.
- **`principalFor(credentials)`**: any matching owner token or a live owner session → `LOCAL_OWNER`; else
  a live session whose device still exists → the person principal (and `touch`); else `ANONYMOUS`.
- **Authentication generations.** The store keeps an in-memory counter per person, moved on by
  `setRole`, a grant change, `signOutPerson` and `removePerson`; the owner token keeps one moved
  on by `rotate`. `revokeDevice` does not move it: `isCurrentPrincipal` finds the principal's own device
  gone, and the person's other devices stay current, so a channel they hold open keeps serving streams. A resolved principal carries its counter (`generation`), and `isCurrentPrincipal` tells
  whether it still matches: a principal resolved before such a change is stale even when its session
  survived it (a role change keeps sessions), and so is one holding a grant that has run out since (a
  principal is built with its live grants only) or whose cookie session was signed out. A principal resolved
  from a cookie names that session by an id (`signInId`), never by the cookie's value. The counters need no persistence: a restart drops every
  principal with them. `summaryOf` names the
  owner-token holder by the owner person when one exists, without creating it.
- **Channel devices:** `devicePrincipal(devicePublicKey)` is the person principal of the device holding
  that key, or null; a channel's handshake is the device's proof, so it needs no session. It writes
  nothing: the host calls `deviceSeen` once the channel is open ([[submodule-server-host]] § Channel).

## Tailscale mode

`tailnet.ts`, when the host runs next to `tailscaled` ([[submodule-server-tailscale]] answers who a peer
is; `host` asks it). The setting is `{ enabled, newPeople, serve }` (contracts'
`AccessTailscaleSettings`, default off / `ask` / off); the owner's own tailnet logins are the owner
person's `tailscale:` identities, saved with the setting in one write.

- **Keys.** A login is keyed `tailscale:<login>`, the login trimmed and lowercased
  (`normalizeTailnetLogin`); two logins differing only in case are one person.
- **`attributeTailnet(state, { loginName, displayName, nodeName? })`** runs only for a request no owner
  token, owner session or device session signed in, and only while the mode is on. A login some person holds is that
  person: the principal carries their grants, `personId`, and the key as `deviceId`, so a Tailscale login
  is one of the person's devices ([[remote-access]] Decision 2). An unknown login becomes a person at once
  with the `newPeople` role (`viewer`, `prompter` or `full`; never `owner`, which only the role menu
  gives), named by its display name; or, with `ask`, a **tailnet join** — the same pending join an owner
  approves or denies in People & devices, without a code (`tailnetLogin` instead), approved as
  `TAILNET_APPROVED_ROLE` (`viewer`). One join per login waits at a time; a denied login stays refused for
  the decided join's 10-minute retention, whatever `newPeople` says meanwhile, then may ask or join again. A
  login that becomes somebody without an approval (provisioned, or named an owner login) leaves no join behind. The answer says whether a person or join was
  added (`changed`, so People & devices is told) and, for an anonymous login, `waiting: { loginName,
  status: "pending" | "denied" }`, which whoami passes on.
- A removed tailnet person is provisioned or asked about again on their next visit: Tailscale's ACLs
  decide who reaches the host, the setting decides what a new login becomes.
- View tokens work for a tailnet principal through its key; `viewPrincipal` answers it only while the mode
  is on and a person holds the key.

## Gateway-spawned hosts

`gateway.ts`, for a person's host that a team gateway started ([[submodule-server-gateway]]) and for the
gateway that signs for it; `host` decides where the signature counts (its unix socket only,
[[submodule-server-host]] § Gateway).

- **Link** (`GatewayLink { personId, name, secret }`, `{ version: 1, … }` JSON): the file
  `--gateway-secret-file` names, the gateway's person id the host runs for, their name, and 32 random bytes
  (base64url) the gateway signs with. `readGatewayLink` refuses a missing or malformed file
  (`CodedError("GATEWAY_LINK_INVALID")`); `encodeGatewayLink` / `parseGatewayLink` / `newGatewaySecret` are the
  gateway's side.
- **Signed principal** (`x-thinkrail-gateway-principal`): `v1.<base64url person id>.<ms>.<nonce>.<mac>`, the
  MAC HMAC-SHA256 under the link's secret over `thinkrail/gateway-principal/v1`, the method, the request
  target (path and query), the person id, the time and a 16-byte nonce, newline-joined
  (`signGatewayPrincipal`). `GatewayVerifier.verify` answers the person id only for the right key, a time
  within `GATEWAY_MAX_SKEW_MS` (60 s) of the host's clock either way, and a nonce it has not seen: nonces are
  kept for twice the skew, at most 100 000 live, and a full set refuses rather than forgets one inside the
  window. The MAC is compared in constant time.
- **Attribution** (`attributeGateway(state, link, personId)`): the link's person is `LOCAL_OWNER` — the host
  runs under their OS account, as its launcher would ([[remote-access]] Decision 3) — and
  `bindGatewayOwner` creates the owner person under their name at boot, so such a host is never claimable.
  Anyone else the gateway signs for is the person holding the identity `gateway:<their id>`
  (`isGatewayKey`), with that key as `deviceId`, like a tailnet login, or `ANONYMOUS`, also once their last
  grant has run out, so an open page learns it is locked; a new share finds the same person. View tokens minted
  for a gateway key resolve through the same lookup.
- **Joining as a gateway person** (`gatewayJoin(state, personId, body)`, behind `/access/gateway-join`,
  which `host` serves only for a request its gateway signed for someone other than the owner): the body is
  `{ inviteId, challenge, personName?, mac }`, the MAC HMAC-SHA256 keyed by the invite token over contracts'
  `gatewayJoinTranscript(hostPub, challenge, inviteId)`, whose SHA-256 is also the six-digit code. No device
  key: the gateway's signature says who it is, and the challenge is used up before the MAC is checked, as a
  proof's. It takes a share or a host invite of role `viewer`, `prompter` or `full`, never one for an existing
  person (`forPersonId`: the owner-device link) — those are `unknown-token`. The grant goes to the person
  holding `gateway:<id>`, created with it (named by the body, else the invite) or, for a share, given it
  (`device-registered` for a host invite they already hold); with approval it waits as a `gateway` join
  carrying that key and code, which `approveJoin` admits the same way. `gatewayGuestOf(state, personId,
  inviteId)` answers the gateway's question: `granted` while that person holds a live grant, `invited` while
  the invite is live and one such a join may take.
- On the gateway these flows run on its own origin only. A person's host origin there has no flow of its
  own: its session is a port-bound alias the gateway keeps of a session these flows issued, resolved
  through `principalFor` on every request, so it ends whenever that session does.
- `createPeopleState(dir)` is on the barrel
  for the gateway, which keeps its own people under its own directory with the same flows.

## Management

`manage.ts` backs the `access.*` wire methods ([[module-contracts]] § Access): `accessState` (people with
the owner person first — created on first need — their devices and live scoped `grants`, the pending joins, the live invites, the
public URLs the host hands it, as `whoami` takes them, and the `linkFingerprint` invite links carry),
`createInvite`, `cancelInvite`, `approvePendingJoin` / `denyPendingJoin`, `renamePerson`, `renameDevice`,
`setRole`, `revokeGrant` (ends one scoped grant; a person left with no grant at all is removed, so a
guest whose share is revoked is anonymous again, devices and sessions gone), `revokeDevice`,
`signOutPerson` (all of their access, the person stays listed), `removePerson`, `rotateOwnerToken` (which drops every owner session) and
`setTailscale` (any of `enabled`, `newPeople`, `serve`, and `ownerLogins`, which replaces the owner person's
tailnet logins and takes each from whoever held it; at most 32). `accessState` carries the setting, each
person's `tailnetLogins` and the tailnet joins. Revoking a device drops its sessions and denies the share it waits for;
removing a person drops theirs and forgets their invites and waiting joins. A change that ends something
returns a `Revoked` (`{ deviceId }`, `{ personId }` — a role change and a share given to someone already here
(`approvePendingJoin`, `Joined.revoked`) too, since a connection carries the grants it was admitted
with —, `{ signInIds }` from `signOut`, `{ ownerToken }`, or `{ tailnet }` when Tailscale mode, serve trust or the
owner's logins change), by which `host` closes the live connections it carried.
`peopleDevices` lists each person as a principal of their grants, whether they are the owner person, and
the ids their connections carry as `deviceId` (devices, and tailnet keys only while Tailscale mode is on: the
next push drops a tailnet login's subscription once it is off, and that browser hands it over again when its Settings show push), for what the host sends on its
own: a Web Push reaches the devices of the people whose grants read the chat ([[submodule-server-host]]
§ Web Push). A request naming a person, device, invite or join that is gone throws `AccessTargetGoneError`
(`CodedError("ACCESS_UNKNOWN")`): another owner changed it meanwhile.

Ported in spirit from OLavrik's #1090 draft (`remote/identity.ts`, `remote/deviceRegistry.ts`): the key
shape and the mtime-cached registry, without the Nostr derivation.

## Boundary

- **Public surface:** the `index.ts` barrel. Besides the flows, it lends `loadIdentity`,
  `HostChannelKey`, `hostIdOf` and `fingerprintOf` to
  [[submodule-server-relay]], whose own identity is the same kind of key in `<dataDir>/relay/`, and `readOwnerToken` to
  [[submodule-server-gateway]] (above).
- **Allowed deps:** `access` (types, `ANONYMOUS` / `LOCAL_OWNER`, `ROLE_ACCESS`, `hostRoleOf`, `hasHostAccess`), `persistence`
  (`dataDir`), `log`, `@thinkrail/contracts`, `@thinkrail/channel` (`channelKeysFrom`, the binding),
  `@thinkrail/shared` (`CodedError`, the secret-file helpers), `node:crypto`, `node:fs`, `node:os` (the host name).
- **Forbidden:** transports, requests, sockets and the client registry (`host` owns them); deciding what a
  principal may do (`access`).
