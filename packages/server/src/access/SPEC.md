---
id: submodule-server-access
type: submodule-design
status: active
title: access — principals, grants and the one authorization check
parent: module-server
references: [remote-access, module-contracts, submodule-server-people]
---

## Responsibility

Who a connection acts as and whether it may do what it asks. A **principal** carries **grants**; a grant
gives a **role** on the whole host or on one resource (project, workspace, session, terminal, dialog)
and everything inside it, optionally until an expiry. `authorize` / `authorizeAccess` are the only
authorization decision in the host: every wire request (by its method's `METHOD_POLICIES` entry,
[[module-contracts]] § Method access) and every HTTP byte route and side socket (by `host`'s
`routeAccess`) pass through them before a handler runs. The product and roadmap are in [[remote-access]].

Three kinds of principal reach the check. **`LOCAL_OWNER`** (`kind: "owner"`, one `owner` grant on the
host) is the holder of the owner token. A **person** (`kind: "person"`) is a signed-in device: it carries
the person's grants plus its `personId` and `deviceId` (a stored device's id, or the `tailscale:<login>` key
a tailnet request was attributed by), by which revocation finds its connections.
A resolved owner or person principal also carries the `generation` it was resolved at, which
[[submodule-server-people]] moves on when it signs a person out everywhere, removes or re-roles them, changes
their grants or rotates the owner token. A revoked device does not move it: `isCurrentPrincipal` finds the
principal's own device gone, and the person's other devices stay current. **`ANONYMOUS`**
proved nothing and holds no grant. Which one a request is, `host` decides from its
credentials through [[submodule-server-people]]; this module never sees a credential.

## Boundary

- **Owns:** `Principal` (with optional `personId` / `deviceId` / `signInId` / `generation`), `Grant`, `Role` (`ROLES` is contracts'
  `ACCESS_ROLES`: `viewer` → `read`, `prompter` → `write`, `full` → `execute`, `owner` → `admin`;
  `ROLE_ACCESS`, contracts' `ROLE_METHOD_ACCESS`), `LOCAL_OWNER`, `ANONYMOUS`, `authorize`, `authorizeAccess`, `liveGrants`, `hasLapsed`, `hostRoleOf` (the highest
  live host role, or null) and `hasHostAccess` (a host grant reaching a level — e.g. who receives an
  admin-only push), the catalog checks `holdsGrant` (any live grant reaching a level), `canReach` (a grant
  on the resource or on something it lives in) and `canSee` (that, or a grant on something inside it),
  `AccessDeniedError` (`CodedError("ACCESS_DENIED")`), and the `ResourceLocator` port through which it
  learns where a resource lives.
- **Public surface:** the `index.ts` barrel.
- **Allowed deps:** `@thinkrail/contracts` (the method table and access levels), `@thinkrail/shared`
  (`CodedError`). A leaf: it never imports `host` or a feature module; `host` injects the locator built
  from live state (workspace → project, session → workspace, terminal → workspace, dialog → session).
- **Forbidden:** knowing transports, sockets, requests or storage; deciding what a connection is (that is
  the transport's authentication, which hands it a principal).

## Rules

- **A host grant covers everything** whose access level its role reaches. Without one, a request that names
  no resource acts on the whole host and is refused.
- **Every named resource must sit inside a grant** whose role reaches the method's level: the resource
  itself or any resource it lives in. A named resource that only locates another named one (the
  `workspaceId` beside a `sessionId` of that workspace) is not checked on its own; one that does not
  contain the other is.
- **A resource the host cannot place is refused** (an unknown or not-yet-loaded session, a closed
  terminal) unless a host grant applies.
- **An unknown method needs host `admin`**, so a method added to the handlers without a policy is never
  reachable by a scoped principal.
- **Shared and catalog methods** ([[module-contracts]] § Method access). A `shared` method that names no
  resource needs only some live grant at its level, not a host grant: it reveals no project, workspace or
  chat (models, themes, a device's own Web Push). A `lists` method is a catalog: with nothing named, any live
  grant admits it; a resource it names needs only to be **visible** (`canSee`) — granted, inside a grant, or
  holding one — so a person given one chat lists the project and workspace around it. The catalog's
  handler then answers only what the grants reach; that filtering, and the same `canReach` / `canSee` test
  for every push, are `host`'s ([[submodule-server-host]] § Share).
- Expired grants count as absent. `liveGrants` drops them where a principal is built, so `hasLapsed` — a grant
  ran out since — tells `host` which open connections to close. Refusals are expected outcomes: they are not reported to Error Tracking.
