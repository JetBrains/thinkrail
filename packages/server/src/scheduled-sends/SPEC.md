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
restarts in `scheduled-sends.sqlite`, and hands each one to its chat when its time comes. It owns the timer,
the store and the per-chat list the `session.scheduled` channel carries; it does not know how a message
reaches pi.

## Boundary

- **Public surface (barrel):** `startScheduledSends(host)` / `stopScheduledSends()`, `scheduleSend`,
  `listScheduledSends`, `unscheduleSend`, `sendScheduledNow`, `forgetScheduledSends`,
  `forgetWorkspaceScheduledSends`, the
  `ScheduledSendsHost` seam, `MISSED_AFTER_MS` and `PAST_TOLERANCE_MS`.
- **Allowed deps:** `contracts` (`ScheduledSend`, limits), `persistence` (`withScheduleStore` /
  `rememberScheduleDeletion`), `log`, `@thinkrail/shared/codedError`.
- **Forbidden:** importing `agent`, `workspaces` or `host`. `host` injects `deliver` and `notify` (it
  pushes `session.scheduled`).

## Delivery

- **Admission.** A schedule requires a saved chat transcript. The host checks for deletion before
  attachment and again when Pi claims input. An unavailable chat stays pending for another attempt.
  The host calls `followUpSession` with the composer's analytics scope. Pi decides whether to start a
  run or enqueue after its input hooks. Only the Pi preflight callback confirms acceptance. The
  client's acknowledgement deadline has no effect on delivery.
- **Claims.** The scheduler claims a record before dispatch. A competing host cannot claim or cancel
  the same record. An abandoned claim is held as failed for manual review. A refusal also leaves the
  record available. Successful delivery removes it.
- **Stop.** Shutdown closes admission, cancels the timer and waits for preflights before settling
  sessions. Pi checks admission after input hooks. An unaccepted send stays pending.
- **Order.** One chat's due messages go out one after another in `sendAt` order (a per-chat promise
  chain); different chats do not wait on each other. One timer is armed for the earliest pending record.
  It wakes at least every 30 s to read the wall clock again, so a clock change or a sleep cannot delay a send.
- **Missed, not surprising.** At start, a pending record whose `sendAt` passed more than
  `MISSED_AFTER_MS` (2 min) ago is marked `failure: "missed"` and is not sent: the host was not running
  at its time, and a message that runs agent work hours late should be the user's choice. A host that was
  running but asleep sends late messages on wake.
- `sendScheduledNow` clears a `missed` / `failed` mark (or skips the wait) and delivers at once.
  Edit checks the remaining image budget, then holds the record out of delivery and returns the
  complete content. The client removes it after restoring the draft. A lost response leaves the
  record available for another Edit. `forgetScheduledSends` drops a deleted chat's records.
  `forgetWorkspaceScheduledSends` drops every record for a removed workspace. Both publish the
  remaining list for each affected chat so the web store drops empty entries.

## Validation

`scheduleSend` needs non-blank text or at least one image, a `sendAt` no more than `PAST_TOLERANCE_MS`
(1 min) in the past and no more than `SCHEDULED_SEND_MAX_AHEAD_MS` (7 days) ahead, and at most
`SCHEDULED_SEND_LIMIT` (20) records per chat; it refuses with `SCHEDULE_INVALID` / `SCHEDULE_LIMIT`.
A save that fails leaves the in-memory list as it was and rejects the request.

## Store

Persistence imports the original JSON file once. SQLite immediate transactions read current records
before each mutation. Separate image rows are loaded only for the selected message and deleted with
its schedule. A retired ID remains for eight days to deduplicate retries beyond the scheduling window.
Deletion markers survive an unavailable store and are cleared after a successful commit. The host
refreshes the store at least every 30 seconds to pick up changes from other hosts.
