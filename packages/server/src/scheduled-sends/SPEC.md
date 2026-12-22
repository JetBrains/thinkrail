---
id: submodule-server-scheduled-sends
type: submodule-design
status: active
title: scheduled-sends — chat messages sent at a set time
parent: module-server
depends-on: [module-contracts]
---

## Responsibility

Holds chat messages the user scheduled for later (`session.schedule`), keeps them across reloads and
restarts in `scheduled-sends.json`, and hands each one to its chat when its time comes. It owns the timer,
the store and the per-chat list the `session.scheduled` channel carries; it does not know how a message
reaches pi.

## Boundary

- **Public surface (barrel):** `startScheduledSends(host)` / `stopScheduledSends()`, `scheduleSend`,
  `listScheduledSends`, `unscheduleSend`, `sendScheduledNow`, `forgetScheduledSends`,
  `forgetWorkspaceScheduledSends`, the
  `ScheduledSendsHost` seam, `MISSED_AFTER_MS` and `PAST_TOLERANCE_MS`.
- **Allowed deps:** `contracts` (`ScheduledSend`, limits), `persistence` (`loadScheduledSends` /
  `saveScheduledSends`), `log`, `@thinkrail/shared/codedError`.
- **Forbidden:** importing `agent`, `workspaces` or `host`. `host` injects `deliver` and `notify` (it
  pushes `session.scheduled`).

## Delivery

- **One path.** `host` delivers a due message exactly like the composer's Send → Queue: it re-attaches
  the chat (`agent.ensureSessionAttached`) and calls `agent.followUpSession` inside the same
  `sendUserMessage` wrapper (`ackSend` window, analytics). An idle chat starts a run; a running chat
  queues the message behind the current turn. There is no second admission path, so scheduled and manual
  follow-ups share every ordering and acknowledgement rule.
- **Removed only after acceptance.** A record stays in the store while it is `sending`; it is removed when
  `deliver` resolves, and marked `failure: "failed"` when it throws. `deliver` answers `gone` when the
  chat or its workspace no longer exists; such a record is dropped, since nobody can see it.
- **Stop.** `stopScheduledSends` closes delivery before a graceful shutdown settles the sessions. A send that
  waits for its turn does not start. `deliver` gets `isOpen` and checks it after it attached the chat, then
  answers `stopped`. Those records stay stored for the next start; a record whose message the chat already
  took is still removed.
- **Order.** One chat's due messages go out one after another in `sendAt` order (a per-chat promise
  chain); different chats do not wait on each other. One timer is armed for the earliest pending record.
  It wakes at least every 30 s to read the wall clock again, so a clock change or a sleep cannot delay a send.
- **Missed, not surprising.** At start, a pending record whose `sendAt` passed more than
  `MISSED_AFTER_MS` (2 min) ago is marked `failure: "missed"` and is not sent: the host was not running
  at its time, and a message that runs agent work hours late should be the user's choice. A host that was
  running but asleep sends late messages on wake.
- `sendScheduledNow` clears a `missed` / `failed` mark (or skips the wait) and delivers at once.
  `unscheduleSend` returns the complete content (text and images) for Edit, and `null` for a record that is
  gone or already `sending`. `forgetScheduledSends` drops a deleted chat's records.
  `forgetWorkspaceScheduledSends` drops every record for a removed workspace. Both publish the
  remaining list for each affected chat so the web store drops empty entries.

## Validation

`scheduleSend` needs non-blank text or at least one image, a `sendAt` no more than `PAST_TOLERANCE_MS`
(1 min) in the past and no more than `SCHEDULED_SEND_MAX_AHEAD_MS` (7 days) ahead, and at most
`SCHEDULED_SEND_LIMIT` (20) records per chat; it refuses with `SCHEDULE_INVALID` / `SCHEDULE_LIMIT`.
A save that fails leaves the in-memory list as it was and rejects the request.

## Store

`scheduled-sends.json` is `{ version: 1, scheduled: PersistedScheduledSend[] }`, written atomically by
`persistence`. A record carries its chat's `workspaceId` and its images; the wire shape (`ScheduledSend`)
carries only `imageCount`. Malformed records are dropped on load; an unreadable file is set aside.
While the file can be neither read nor set aside, the scheduler refuses changes and reads it again every 30 s,
so the stored records are never overwritten.
