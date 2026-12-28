---
id: submodule-server-resource-history
type: submodule-design
status: draft
title: resourceHistory — the durable archive behind a chat's Resources
parent: module-server
depends-on: [module-contracts, submodule-server-persistence]
references: [submodule-server-agent, submodule-web-chat-resources]
tags: [resources, persistence]
---

## Responsibility

Keep every background command and subagent a chat ran — its summary and, for a command, the retained log
tail — so Resources still shows the chat's whole history after a host restart. The live owners
([[module-pi-background-commands]], [[module-pi-delegation]]) stay in-memory and unaware of it; `agent`
feeds it their lifecycle and asks it for what they no longer hold. It records what the owners reported and
never grants control: nothing here is live authority.

## Boundary

- **Owns:** `<dataDir>/resource-history/<workspaceId>/<sessionId>/` — `index.jsonl` plus `logs/<commandId>.json`
  (`{ text, truncated }`) — and a bounded in-memory cache of loaded indexes.
- **Public surface (barrel):** `recordResource`, `finishedResources`, `pageResources`,
  `archivedCommandOutput`, `removeWorkspaceResourceHistory`, `resourceHistoryRoot`, and the
  `ResourceHistoryScope` / `ArchivedOutput` types.
- **Allowed deps:** `contracts` (the resource record vocabulary and ordering), `persistence` (`dataDir`),
  `log`; `pi-schema` and `shared/checkedJson` for the private schemas of an index line and an archived log; Node `fs`/`path`/`crypto`.
- **Forbidden:** `agent` or any live owner, pi, sessions or transcripts; deciding liveness itself (the caller
  passes the ids its owners still report); stopping or reading live work.

## Format and invariants

- The index is append-only JSON lines `{ kind, summary }`; the last line per `kind:id` wins and an identical
  summary is never appended twice, so a record costs one line per reported status. Lines that do not parse
  or fail the shape guard are skipped — a torn last line from a crash is one such line, and the next append
  starts on a fresh line so it cannot swallow it.
- Writes are synchronous: a graceful shutdown's terminal edges arrive right before the process exits, and an
  awaited write could be lost. A finished command's log is written atomically before its index line, so a crash
  between the two leaves an unclaimed log rather than a claimed missing one. Write failures are logged, never
  thrown into the owners' lifecycle; after a failed append the next one starts on a fresh line, in case the
  failure left a partial one.
- An index line is checked where it is read, by a schema held to the contracts summary types: it needs its `kind` and the required fields of its summary, and any other
  line is skipped. Optional summary fields and unknown fields are kept as read. An archived log needs a string `text`
  and a boolean `truncated`, else it reads as absent.
- **Interrupted is derived, never stored by a reader:** an archived record still in flight whose id no live
  owner reports was cut off — the host died or the chat was torn down — and reads in the wire form
  `interruptedResource` defines (terminal status plus `interrupted: true`; no finish time, ordered by its
  start). A crash-interrupted command therefore has no log; one cut off by a graceful teardown was already
  recorded, with its log, by `agent`, which alone decides when a teardown cut a run off.
- Storage ids are validated before any path is built; an unsafe workspace, session or command id is
  ignored, never escaped.
- History is unbounded per chat by decision (user-settled, 2026-10): every record and every log tail lives as
  long as the workspace. Chat deletion leaves it in place — a chat restored from the OS trash gets its history
  back, as its subagent transcripts do — and workspace archive removes the workspace's directory.
- Several hosts may share a data dir but not a live chat (as pi's transcripts already assume); concurrent
  writers to one chat are last-writer-wins.
- History starts with the host that introduced the archive: runs from before it are not reconstructed
  from transcripts, whose status, role and timing cannot be recovered faithfully (user-settled, 2026-10).

## Verification obligations

Upsert/dedupe, survival across a fresh module instance (the restart), derived interruption against a live
set, log round-trip and its absence for a crash, torn/foreign line tolerance and recovery after a failed append, newest-first paging from a
cursor, unsafe-id refusal, and workspace removal on disk and in cache.
