---
id: submodule-web-access
type: submodule-design
status: active
title: access — who this browser is to its host, and the Claim, Join and Locked pages
parent: module-web
depends-on: [module-contracts, module-locales, module-ui]
references: [remote-access, submodule-server-host, submodule-server-people, submodule-web-panels, submodule-web-navigation]
---

## Responsibility

Before the app connects, find out who this page is to its host and get it signed in, or show the one page
an unknown browser may see. The host's side is [[submodule-server-host]] § Access; the flows and proofs
are [[submodule-server-people]]'s.

## Boot

`main.tsx` awaits `bootAccess()` before `initTransport()`:

1. A `/claim#k=<token>&fp=<fingerprint>` or `/join#k=…&fp=…` link is read and its fragment removed at once
   (`takeAccessLink`), so the token is kept neither in the address nor in history. A `?owner=<token>`
   (a launcher's URL served by the dev server, which the host never redirected) is moved onto the whoami
   request, where the host exchanges it for an owner-session cookie, and removed from the address too.
2. `GET /access/whoami`. A host that does not answer it — down, or older than v149 — leaves the decision to
   the app's own connection, unless the page holds a link: its fragment is already gone from the address, so
   `main.tsx` shows `AccessUnanswered` and asks again until there is an answer, sign-in included, and the link
   goes on from there. `bootAccess` takes that wait as `retry(holdsLink)`, null to leave it to the app; the
   gateway's page, which has no connection of its own, always waits.
3. A page that holds a device key for the host's `hostId` signs in with it (challenge, the `sessionTranscript`
   signature, `POST /access/session`) and asks again when it is anonymous, or is known by its tailnet login
   alone (`fromTailnet`): a paired device is that device, not whoever Tailscale mode would make of its login.
   Without a key the host knows, the tailnet person stands.
4. A known page opens the app, at its link's route when it carries one. A **share link** (a join link with a
   route, not for a device) that a signed-in person other than an owner opens is asked for first, as them
   (`openShare`: the same proof, no names), so the chat is added to the person they are: a share that needs
   approval shows the waiting page, one that does not opens the chat. The host adds no device for it, so a browser
   that holds no key signs the proof with one it does not keep, and an approval opens the app without a sign-in. One that is
   spent (`unknown-token`, `expired`) opens the chat when they already reach it, so an old link still leads
   there; any other refusal, or no answer, says why, since the link may have given them more. Every such
   page has a button back to the app. Any other link is dropped: a host invite gives a signed-in person
   nothing, and an owner needs no share. An anonymous page with a link shows **Claim** or **Join** when the link's `fp` is the SHA-256 of
   the host key whoami answered (`keyFingerprintOf`, base64url — the host builds the same value), and
   **Wrong host** when it is not or the link names none; otherwise **Locked**.

**Another node's flows.** `setAccessEndpoint({ route, claimPath, joinPath, home })`, called once before
`bootAccess`, points every request, the link paths and where a signed-in page goes at another node's
routes; the team gateway's page uses it for `/gateway/access/*` ([[submodule-web-gateway]]). The default is
the host's own. A known page's boot answer carries its `who`.

`watchAccess()` (after `initTransport`) asks again each time the connection drops: a host restart forgot
the session, so the page signs in again with its key before the next reconnect; a revoked device or a
rotated owner token gets no principal, and the page reloads into Locked. An answer that a newer welcome
overtook is ignored. A welcome as another person than before (a restarted host in Tailscale mode takes a paired
device for its login) reloads the page, which then boots as who it is.

**The owner's page after a restart** holds no key, only an owner session that ended with the process. When the
host did not answer for a while and then does not know the page, the page is not reloaded: `KeptLock` covers it
with an opaque modal `<dialog>` (which also makes everything below inert; `watchAccess` listens for keys before the app renders and stops them while the page is covered, so no shortcut or Escape reaches it) and the transport keeps
reconnecting. Opening the new owner link in another tab of the browser sets the cookie, so the next reconnect
gets a welcome and the cover goes, with what was typed still there, once whoami names the owner and the `hostId` the page
booted from: another host may have taken the port, and its owner gets a reload instead. Only an answer that comes
while that connection is still open counts; one that names nobody is asked for again, and a page that never learned
its host reloads rather than waiting under the cover. A welcome as anybody but the
owner reloads the page, so nobody else sees what was on it. *Why not a session that survives the restart:* an
open page sends its cookie to whatever program answers on that port while the host is down, and today that
cookie is worthless once the host is back; a stored session would make it a working owner credential. *Why
not sign loopback in:* other users of the computer reach loopback too.

**A page behind a team gateway** (whoami says `viaGateway`, a guest's too) can be signed in only on the gateway's
origin, whose device key this origin cannot read. So once the gateway answers again and does not know the page, the
page loads again: the gateway signs it in and hands it back to the same route ([[submodule-server-gateway]]
§ Origins). While nothing answers it only keeps reconnecting, so it never loads into an error page or in a loop.
Whether a page is behind a gateway counts from the answer that signed it in, never from the program that answers
after the outage. `unsentText.ts` carries the text over: as the page goes (`pagehide`: until then it stays usable and connected, so nothing
typed meanwhile is lost and a cancelled load costs nothing; one is tried again after 30 s, then after twice as long each time, so a slow load can finish), each chat's draft, what is typed in its Plan page's message box (it returns there), and the messages that
got no answer (not one the chat already shows as taken by the host), in the order they were sent, go to this tab's `sessionStorage` under the host and person they belong to, and they return to that
chat's message box when it opens (also on a page that learns who it is only after it connected), with the notice they had, the "may have run" warning when the host may have taken one, or else that it was not sent. Another person
who signs in to the tab does not get them: the text returns only once the connection itself names the same person as whoami. *Known limit:* attached images and files, and text typed in dialogs, are
lost with the load, and so is a text too big for the tab's storage; the shorter ones are kept. A new chat without a
message is not on the host's disk, so when the host restarted too, that chat is gone and its text stays in the tab's
storage, unused, until the tab closes.

**Other tabs** (`otherTabs.ts`): a page that boots signed in says so on a `BroadcastChannel`; a Locked page of
the same origin then asks whoami again and opens the app. It costs no polling, which would eat the address's
budget for claims and joins.

## Device key

`deviceKey.ts` (ported from OLavrik's #1090 `remote-client/deviceKey.ts`): a WebCrypto Ed25519 key pair
whose private key is **non-extractable**, kept by structured clone in IndexedDB (`thinkrail.access` /
`deviceKeys`), one per `hostId`; two pages racing keep the first. WebCrypto exists only in a secure context
(https, `localhost`): without it the Claim and Join pages say the address needs HTTPS (a server with
`thinkrail serve --public`, or Tailscale) and stop. `proofs.ts` builds the requests over contracts'
transcripts: the signature, the HMAC-SHA256 keyed by the link token, the token's id, and the six-digit join
code from SHA-256 of `joinCodeInput`, computed here rather than told by the host.

## Pages

Full-window, one centered card, owned UI primitives, every string from `en.json` (`access.*`):

- **Claim** — the host fingerprint to compare with the terminal, "Your name", "This device" (a guess from
  the user agent), Claim. Neither a claim nor a join answers with a session, so the page then signs in with
  its key (`signInAfterJoin`). The link is spent by then, so when only the sign-in fails, Claim (or Retry, after
  a join) tries just the sign-in again. Success opens the app at `/`, or at the link's route (below).
- **Join** — the same fields, without "Your name" when the link adds a device to an existing person
  (`&device=1` in its fragment; `&name=` starts "Your name" with the invitee's name the owner typed).
  When whoami says `gatewayGuest` — a team gateway's person on another person's host, signed by the
  gateway ([[submodule-server-gateway]] § Guests) — there is no "This device" and no device key: the page
  posts `/access/gateway-join` (`gatewayJoinRequest`: the token's MAC over `gatewayJoinTranscript`, whose
  hash is the code), and once approved it just opens the app, since the gateway's signature is the sign-in.
  Pending shows the code and polls `POST /access/join-status` every 2 s; approved signs in and opens the
  app — at the link's route when it carries one; denied, expired (or a host that forgot the join) say so.
- **Wrong host** — "This link is for another host", the fingerprint of the host that answered; nothing was
  sent to it. A browser already trusts the origin that serves its code, so this guards a link opened on
  the wrong origin (a mistyped address, a stale port, a node that is not the host) rather than the code.
- **Locked** — "This ThinkRail host is private", the fingerprint, "Open the invite link you were sent"
  and, on a host (not the team gateway's page), what its own owner does: run `thinkrail claim-link` on it,
  or on a loopback address open the link ThinkRail printed or stop it and start it again (a second start beside it
  only opens another host on the next free port).
  When whoami says the page's tailnet login waits for an owner (`tailnet.status: "pending"`, Tailscale
  mode asking about new people), it says so with the login instead, and asks whoami again every 5 s: a
  known principal boots the page again at the route it was opened with, another login still waiting shows as
  itself, a refusal shows "Request declined", and no `tailnet` any more falls back
  to Locked.

A refused step shows the error for its closed code. `inviteLink(origin, token, linkFingerprint, …)` builds
the link the owner shares (`AccessState.linkFingerprint`): the token and the fingerprint travel only in the
fragment. Its `route` option (Remote control,
[[submodule-web-panels]]) adds `&to=<route>`, the app route to open once the device is signed in — after
a join or a claim, and at once when a page already signed in opens the link (`bootAccess` replaces the
address with it instead of `/`). Only a route contracts' `isAppRoute` accepts (`/` or `/#/v1…`) is written
or read, so a link can never send the page elsewhere; the navigation restore then validates it as any
fragment ([[submodule-web-navigation]]), and a phone's mobile shell lands on that chat. `linkOrigin(pageOrigin, publicUrls)` picks its
origin: the page's own when it is one of the host's public URLs (`AccessState.publicUrls`) or none is
known, else the first public URL — an owner on `localhost` or an SSH tunnel shares a link others can open.
A `localhost` page of a host with no public URL still yields a loopback link; the dialogs that show links
say so instead of drawing its QR code ([[submodule-web-panels]]).

## Boundary

- **Public surface:** the `index.ts` barrel — `bootAccess`, `AccessBoot`, `inviteLink`, `linkOrigin`,
  `watchAccess`, `AccessScreen`, `AccessUnanswered`, `KeptLock`, `setAccessEndpoint`, `AccessEndpoint`, `InviteExpiry` with
  `DEFAULT_INVITE_MINUTES` (24 h: how long an invite link works, one choice for the People dialog and the
  gateway page), and `tokenIdOf` (a link token's
  SHA-256, which the gateway page sends as a Share link's `inviteId`).
- **Allowed deps:** `contracts` (access wire and transcripts), `store` (the connection status and principal the watch
  follows; the chats' drafts it keeps over a load), `lib` (`isLoopbackHost`, `withRestoredDraft`), `ui`, `@thinkrail/locales/react`, React, Remix Icon.
- **Forbidden:** `transport` (the boot runs before the transport exists; `/access/*` is plain same-origin
  HTTP; `main.tsx` hands `watchAccess` the transport's `leave`), `panels`, `shell`, `chat`.
