---
id: submodule-web-host-shell
type: submodule-design
status: draft
title: hostShell — the desktop's trusted shell over several hosts
parent: module-web
depends-on: [module-contracts, module-locales, module-ui]
references: [remote-access, module-desktop, submodule-desktop-hosts, submodule-web-host-surface]
tags: [ui, remote, security]
---

## Responsibility

The trusted shell of [[remote-access]] Decision 7: a second page of the web build (`shell.html`) that the
desktop opens in its window as packaged code (`views://web/shell.html`, never a host's origin). Once a
server is added it shows every host in one tree with attention across hosts, switches the window between hosts, and holds Add
server. It never runs a host's code: each host's workbench is a **surface**, a separate view in that
host's own origin and store, and the shell only places, shows and hides it and exchanges the small
protocol of [[module-contracts]] § Host shell with it.

## Layout

While this computer is the only host there is no column: its surface fills the window and is the app a
person without servers knows, project list included. The column appears with the first server and goes with
the last, without mounting a surface again. The shell tells each surface which it is (`hosts`, after every message
the surface sends, since a reloaded page has forgotten it), and opens Add server when the local host's surface
asks (`add-server`: its Settings and palette offer it); it ignores that request from any other host.

With servers, a left column — a drag header (the macOS traffic lights sit in its inset), the host tree, Add server —
beside the active host's surface. Each host section shows its status (`connecting`, `connected`,
`unreachable`, `needs update`, `access revoked`, `identity changed`), the projects its surface reported
with their attention markers, and the active project's workspaces. Selecting a host shows its surface; a
project or workspace also sends the surface `navigate` with that route. A host that cannot serve its
surface shows a status card; `needs update` carries the update action (the host's own update, or the
desktop's own update check when the desktop is the older side). The card is the only place to start it, because it
says first that the host restarts and its agents stop. While the update runs the card says so; afterwards it says
what went wrong, or gives the command to run on a host that cannot restart itself (`updateOutcome`). A port below 1024 needs
`setcap` on the program that runs the host, and the host cannot say which one that is or how it was started: the card
gives that command with a path to fill in, and separate steps to find the path and restart for a host started by hand
and for the user service. It never picks a program or a service itself. Check again keeps
that command in view while it reconnects. Removing a host asks first. For assistive technology the selected host, project and workspace carry
`aria-current`, the open project `aria-expanded`, and Add server's progress and pairing code sit in a
`role="status"` region.

## Surfaces

`SurfaceFrame` mounts one surface per host that can serve one and keeps it while hidden, so its tabs and
layout survive a switch. In the desktop it is Electrobun's nested native webview (`<electrobun-webview>`),
sized with an important utility because Electrobun's own size rule beats every layered one ([[electrobun-compatibility]]):
a remote host's is `sandbox`ed, so it reaches no native bridge, and the local host's is not (it is this
machine's own host); its preload comes from the bridge (`surfacePreload`). Without that element (the
browser suite) it is a frame. The preload carries the host's saved preferences, so it is read once per
surface URL and kept with that surface alone: a later read differs and would make the open page anew. A surface that has told the shell nothing
when its host drops never loaded, so it is made again when the host is connected again. A native view lies above the page, so every surface is hidden while a shell
dialog is open. The shell tells the desktop which surface is shown (`surfaceShown`, null behind a dialog or a status
card), so a menu command never reaches a page nobody sees; a view's visibility is applied once Electrobun has created it. A view whose area changed while it was hidden is made one
pixel shorter for a moment when it is shown, because Linux keeps its old size otherwise ([[electrobun-compatibility]]). Surface messages are accepted only through `readSurfaceEnvelope` from that host's origin
(a frame's `event.origin`, the native view's current URL); `navigate` goes out addressed to it
(`postMessage` with that target origin, or `executeJavascript` into that view). A surface made anew — its
entry point changed after a host update — opens on the route it last reported.

## Add server

The dialog asks for the person's name for every link that makes a new person: a claim, and an invite that is not for
another device of somebody (`device=1`), filled with the name the invite proposes. It shows each step and, for a join
that waits, the six digits. `update-needed` turns its button into
"Update and add", which repeats the SSH add with `update`. A name typed for one link is never sent with another:
a changed link starts again from the name it proposes. A dialog that was closed
ignores its late result: a claim already sent still ends ([[submodule-desktop-hosts]] § Add server), and the next dialog may be
open by then. Only `keepRunning` is shown even so: the shell opens that command in a dialog of its own.

## Browsers

A plain browser tab stays one host ([[remote-access]] Decision 6): the bridge exists only in the desktop's
shell window, and without it `shell.html` says the page belongs to the desktop app. Cross-site frames lose
their cookies (third-party cookie rules), so a browser opens each host at its own address instead.

## Boundary

- **Public surface:** the `index.ts` barrel — `HostShell`, `hostShellBridge`; `main.tsx` is the page's
  entry.
- **Allowed deps:** `contracts` (host-shell types and envelope checks), `ui`, `@thinkrail/locales/react`,
  `themes` (the first-paint theme), `components` (attention markers, quiet scroll), React, Remix Icon.
- **Forbidden:** `store`, `transport`, `shell`, `panels`, `extensions`, `hostSurface` — the shell has no
  host connection and loads no host code.
