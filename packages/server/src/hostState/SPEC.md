---
id: submodule-server-host-state
type: submodule-design
status: active
title: hostState — the host's own folders are never served
parent: module-server
references: [remote-access, submodule-server-persistence]
tags: [public-surface-checked]
---

## Responsibility

Say whether a path is the host's own state: the ThinkRail data dir (the owner token, identity, registries)
and the pi agent dir (provider credentials, transcripts). Reading either makes the reader the owner, so
neither is a project, an attached worktree or a served file, for any role, the owner included.

## Boundary

- **Owns:** `isHostState(path)` (the path is one of those folders or inside it), `holdsHostState(path)` (one
  of them is the folder or inside it) and `assertOutsideHostState(path, use?)`, which refuses both with
  `CodedError("HOST_STATE")`.
- **Served inside the data dir:** what ThinkRail itself creates there to be worked in: anything below
  `<dataDir>/chats/` and `<dataDir>/worktrees/`, and a recorded managed workspace (one without a `kind`)
  under a worktree directory configured inside the data dir. An attached or default workspace never opens
  an exception, so a record that names host state stays unreadable. The exception holds only for a state
  folder that contains the served one: a data or agent dir nested in a worktree is still state.
- **Comparison:** each side goes through its nearest existing ancestor's `realpath`, then by name, then by
  file identity (`dev`/`ino`) along the path's ancestors. A symlink, a folder that does not exist yet and
  another letter case on a case-insensitive volume therefore name the same folder.
- **Public surface (barrel):** `isHostState`, `holdsHostState`, `assertOutsideHostState`.
- **Allowed deps:** `persistence` (`dataDir`, `chatsRoot`, `realThroughAncestors`, workspace records), pi's
  `getAgentDir`, `shared/codedError`; Node `fs`/`path`.
- **Forbidden:** other feature siblings and `host`; deciding by role (that is [[submodule-server-access]]).

Doors that ask: `projects` (inspect, open, init, create, clone, on the named folder and on the repository
root git answers), `workspaces` (attaching a worktree), `fs` (every contained path), `reviews` (anchor
text), and the palette's text search through the injected `fs.readableFileSize`.
