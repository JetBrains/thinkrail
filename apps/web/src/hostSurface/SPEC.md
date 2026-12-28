---
id: submodule-web-host-surface
type: submodule-design
status: draft
title: hostSurface — one host's workbench as a surface of the desktop shell
parent: module-web
depends-on: [module-contracts]
references: [remote-access, submodule-web-host-shell, submodule-web-shell]
tags: [ui, remote]
---

## Responsibility

The surface's half of [[module-contracts]] § Host shell. When the desktop's preload installed
`__THINKRAIL_NATIVE_SURFACE__`, the app is one host's surface: `isHostSurface()` is true from the first
module, the shell hides its own project navigation ([[submodule-web-shell]]), and `startHostSurface()`
tells the shell this host's `overview` (repository projects, the workspaces the store knows, attention
and running markers, the active project and workspace) and `route` as they change — at most every 250 ms,
only when they differ, the first one throttled too, since `startApp` runs at module load where
`check:i18n` refuses a read of the global translator — and follows the shell's `navigate` by setting the fragment, which the
navigation module validates like any incoming route. The surface has no project tree to load workspace lists, so it loads the selected project's list itself
through the loader `startHostSurface` is given (`main.tsx` passes the one the tree uses), once per project.
A shell message counts only through
`readShellEnvelope`: from the shell's origin and addressed to this page's origin. A plain browser has no
bridge and nothing here runs.

## Boundary

- **Public surface:** the `index.ts` barrel — `isHostSurface`, `startHostSurface(loadWorkspaces)`.
- **Allowed deps:** `contracts`, `store` (the state the overview reads), `@thinkrail/locales/react`.
- **Forbidden:** `shell`, `panels`, `transport`, `hostShell`.
