---
id: submodule-web-gateway
type: submodule-design
status: active
title: gateway — the team gateway's admin page
parent: module-web
depends-on: [module-contracts, module-locales, module-ui]
references: [submodule-server-gateway, submodule-web-access, remote-access]
---

## Responsibility

The page a team gateway ([[submodule-server-gateway]]) serves at `/gateway/`: signing in to the gateway,
and for its admin the surface that runs the team. It is a second Vite entry (`gateway.html`, `vite build
--mode gateway` into `dist/gateway/` under base `/gateway/`), so it shares the app's sources, tokens,
primitives and `en.json` keys (`gateway.*`) but none of the workbench; the gateway serves it from the same
web build it ships, and it never shares asset URLs with a person's host, which owns `/` and `/assets/`.

## Boot

`main.tsx` applies the theme and font hints, points `access` at the gateway (`setAccessEndpoint`:
`/gateway/access/`, `/gateway/claim`, `/gateway/join`, home `/gateway/`) and runs `bootAccess`
([[submodule-web-access]]): the Claim, Join and Locked pages and the device-key sign-in are the host's, with
a device key kept under the gateway's own `hostId`. A signed-in person who is no admin goes straight on to
their own host (`GatewayOpenHost`, with words if that fails); the admin gets the surface.
When the gateway does not answer who the browser is (busy, or just restarting), the page says so and asks again
every few seconds (`bootAccess(retry)`), so a tab returns by itself and never guesses that it is signed in.
While a host starts, both waiting pages (`GatewayOpenHost` and the first state load) show one line of text over
loading rows in a box of fixed width, so the rows have a width inside the centred page.

**Opening a host** (`openHost`): each person's host runs in its own origin, a port of the gateway
([[submodule-server-gateway]] § Origins), and this origin's cookies never count there. The page asks
`POST /gateway/handoff` for that origin and a one-time token, then submits a hidden form posting the token
to `<origin>/gateway/sign-in`, which signs that origin in and lands on its `/`.

**A destination** (`hostDestination`): a host origin that sent a browser here without a session names its
port and path (`?port=…&next=…`), and a Share link's fragment rides along. Any signed-in person, the admin
too, then goes there instead (`GatewayOpenHost`): the handoff names the port and the link token's
`inviteId` (`tokenIdOf`), the form posts `next` and carries the fragment in its action, so the host page
opens the Join page with the link ([[submodule-server-gateway]] § Guests). A refused handoff says the host
is not shared with them and offers their own workspace. While an admin's Stop holds, the handoff to their own host
answers `host-stopped`: the page says an admin stopped it and offers Try again, which
loads the page again for the same place, so it signs in first if the gateway restarted meanwhile.

## Surface

`GatewayApp` loads `GET /gateway/api/state` at once and every 5 s, and every action answers the new state
(`api.ts`, `POST` with the access request header); a refusal shows its closed code's words
(`gatewayErrorKey`). `GatewayAdminView` is props-driven:

- **Waiting for approval** (only while some join waits): name, device, the six-digit code, Approve / Deny. A person who will be an admin (role `owner`, not a new device) carries a *Will be an admin* tag, and Approve asks first.
- **People:** name, an Admin tag, revoked models, the host's status from the spawner (with its error's
  words), Start or Restart / Stop, Revoke / Restore shared models, and Remove with a confirmation (never for
  the admin person). Under each person their devices with when each was last seen (`PersonDevices`): Add a
  device shows a one-time link there, which joins as that person, and Revoke, with a confirmation, ends one
  (never offered for the admin person's last device, which the gateway refuses). A waiting device says it
  is one.
- **Invite:** how long the link works (`InviteExpiry` of [[submodule-web-access]], 24 h unless changed; a device link always 24 h), Create invite link (optionally as an admin: the switch asks first and resets after the invite); the link (`inviteLink` on the page's origin, so
  `/gateway/join#k=…`) is shown with Copy until its invite is used, cancelled or expired, live invites with their expiry and Cancel.
- **Shared providers:** name, API kind, base URL, models (or every built-in model) and "Key saved"; Add / Edit
  open a form whose API-key field is a write-only password input — empty on edit keeps the stored key while the
  base URL stays at the same origin (elsewhere Save waits for a key), and nothing ever fills it back. The base URL follows the kind until the admin edits it.
- **Spawner** (only while `GatewayState.spawner` is present): what new hosts start under — OS users, or
  containers of an engine, image and optional network — and Save once it changed. A change of kind or
  engine first asks "Switch the spawner?": chats and files do not move (each backend keeps its own copy, a
  person starts empty the first time they use one), and switching back brings them back; a person's row says
  "Restart to use the new spawner" while their host still runs under an earlier setting (`GatewayHost.outdated`).
- **Usage:** per person and provider, requests and input / output / cache-read tokens, newest first.
- "Open my workspace" opens the admin's own host the same way (`openWorkspace`).

## Boundary

- **Public surface:** none: an entry, imported by nothing.
- **Allowed deps:** per [[module-web]]'s graph: `access`, `themes`, `fonts`, `i18n`, `lib`, `contracts`, `ui`,
  `@thinkrail/locales/react`, React, Remix Icon.
- **Forbidden:** `transport`, `store` writes, `panels`, `shell`, `chat`; a provider key in any state it
  keeps.
