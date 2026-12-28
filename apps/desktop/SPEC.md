---
id: module-desktop
type: module-design
status: active
title: Desktop launcher/client (Electrobun)
parent: architecture
depends-on: [module-server, module-contracts, module-shared, module-channel]
tags: [desktop, launcher, packaging]
references: [submodule-web-navigation, module-artifact-tests, module-ci-release, submodule-web-shell, module-cli, remote-access, submodule-desktop-hosts, submodule-web-host-shell, submodule-channel-link]
---

## Responsibility

The native Electrobun launcher/client over the existing web UI and wire. It embeds the local host in the
Electrobun Bun process, serves the packaged web artifact on one loopback origin, and shows it — beside any
paired remote host — in one window: a trusted shell page with one surface per host (§ Hosts and
surfaces). `apps/cli` remains the sibling browser launcher and release rollback.

## Boundary

- **Owns:** Electrobun configuration and lifecycle; native window policy, including the per-platform
  title-bar treatment and the window-chrome geometry it publishes to the web client; local `bootHost()` startup;
  packaged resource staging; the PI-compatible server-runtime bundle; desktop route preload/persistence;
  the remembered native page zoom (*Native page zoom*);
  a bounded generic client-preference adapter under stable backend-profile/window identity; and the
  opt-in live-window test seam. Standalone artifact harnesses belong to [[module-artifact-tests]].
- **Public surface:** the packaged desktop application and its installers. No test-helper library is
  exported by the application package.
- **Allowed deps:** `server` for the embedded host and build-support manifest; `channel` (keys, and the
  `link` subpath for remote hosts, from `hosts/` only); `shared`
  for release identity, its Windows file identity and the early `resolveShellEnv()` start; `contracts`
  for compatibility/native-bridge types and the shared `createQuitConfirmation` rule; the completed built
  web artifact; Electrobun `2.0.8` and its generated SDK; build-only `resedit` to close the Electrobun 2.0.8
  Windows executable-identity gap (below); shared's native icon set as build input; Bun/Node.
- **Forbidden:** spawning the CLI or a second engine process; implementing ordinary product feature or
  agent/domain logic; importing web source at runtime; introducing a desktop-only wire or UI state model;
  storing one active location on the backend; or bundling CEF without a new acceptance failure that
  justifies it. Native shell, lifecycle, and packaging concerns are the only desktop-specific behavior.
- **Sub-module:** `hosts/` ([[submodule-desktop-hosts]]) — the saved hosts, their links and entry points,
  Add server; it may use `@thinkrail/channel` and `@thinkrail/channel/link` and never Electrobun.

## Profile and topology

One Electrobun Bun process owns the native shell, the local host and every remote host's link and entry
point on the same event loop; the accepted in-process crash trade-off is unchanged. The host binds loopback port `0`
and its actual port forms the local surface's origin. The packaged `web/dist`, `/ws`, `/files`, and SPA fallback
therefore remain same-origin and the web client has no desktop branch. A dynamic loopback port is never
persisted.

Desktop, CLI, and source hosts do not exclude one another by data directory. Every launcher binds an
independent serving port and initializes its own in-process services. If multiple hosts use the same mutable
state, their persistence and event streams are not coordinated and concurrent changes may overwrite one
another.

## Startup and packaged runtime

1. Resolve app resources and set `BUN_PTY_LIB` to the staged current-target FFI library before any server
   import. Electrobun emits an ordinary JavaScript entry, not a `bun build --compile` executable, so it
   does not embed `bun-pty`'s library.
2. Read Electrobun's bundle metadata, then leave the bundle. Electrobun's launcher starts the main
   process with cwd inside the replaceable bundle (`app/bin`, `Contents/MacOS`), and Electrobun 2.0.8
   resolves `../Resources/*.json` against cwd and caches the result: `PATHS` and `BuildConfig` at import,
   and `Utils.paths` version info on first use. Its native updater locates the bundle from the executable
   path and only falls back to cwd, but the ordering stays one rule for all of them. Startup reads
   `Utils.paths.userData` and creates the update controller, keeping its first `getLocalInfo()` and its
   status subscription in one continuation. Only then does it `chdir` to the user's home, on every
   platform and before the server import, so every later child starts outside the bundle. That covers
   host-owned spawns, in-process extensions, MCP servers and editors alike. A failed `chdir` is logged and
   startup continues. An update-metadata failure here is not fatal either: Electrobun 2.0.8's
   `getLocalInfo()` configures the native updater and throws when that fails, for reasons that have nothing
   to do with whether the app can run (an install outside the per-user data root, a home directory reached
   through a symlink, a missing `HOME`). Startup reports it and continues with updates disabled
   ([[submodule-desktop-updates]]). Post-mortem: in 2.0.5 that call only read `version.json`, so startup
   treated its failure as fatal; left as it was, the 2.0.8 bump turned every such install into "ThinkRail
   failed to start", and the Windows desktop smoke caught it on the upgrade PR.
   Unless the neutral or hidden artifact modes are set, startup then opens a small, centered, frameless
   splash.
   - It reads "Starting ThinkRail…", or "Finishing update to X…" when the update journal is pending,
     from the saved native labels (`desktop.splash.*`, the desktop fills in `{{version}}`).
   - Its content is a `data:` URL given at creation. The SDK delays `html:` content behind a 100 ms timer,
     which the synchronous server import would block. Startup awaits the splash's own `dom-ready`,
     bounded to 500 ms, before that import.
   - It closes when the main window first reaches `dom-ready`, and the main window is activated.
   - Before the startup error dialog it is hidden, not closed: as the last window it would trigger
     `exitOnLastWindowClosed` before the dialog appears.
   - Closing the splash before the main window exists quits ThinkRail. Closing the main window before
     it is ready also closes the splash, so the last window still goes and quit runs through the
     coordinator. A splash the user closed natively is never closed again.
   - The main window, RPC, navigation rules and first-`dom-ready` readiness are unchanged. Creating the
     main window early on a splash page was rejected: it would move origin-dependent navigation, readiness
     and host-bound RPC ahead of host boot.
3. Start `resolveShellEnv()` right after the `chdir`, so the login shell it spawns also starts outside the
   bundle, then dynamically import the separately built, unpacked `server-runtime.ts` resource, and await the
   shell env before `startDesktopHost()`. A Dock/Finder launch pays for the login-shell probe (~100 ms on a
   typical profile, seconds on a slow one); overlapping it with the splash and the bundle import hides up to
   that time. The bundle's own `shellEnv` copy is a separate module instance, so the run is cached on a
   `Symbol.for` global key: its `bootHost()` call awaits the same run instead of probing again. That bundle is
   built with pi's `PI_BUNDLED_NODE=true` define, which makes PI use its embedded-modules extension loader
   (static jiti with Babel bundled, plus virtual modules) for external extensions such as Central. Without the
   define a single-file bundle is treated as a plain Node runtime and PI's lazy Babel `require` cannot resolve
   inside it ([[submodule-server-agent]] owns the seam). Flattening PI into Electrobun's normal entry is still
   forbidden: it would load `bun-pty` before `BUN_PTY_LIB` is set.
4. The runtime value-imports the three bundled pi-package factories (`pi-spec-graph`,
   `pi-thinkrail-workflow`, `pi-todos`) and calls `registerBundledRuntime()` with those factories, the
   staged skills (every `BuildRuntimeSources.skillRoots` entry copied into one dir under its `route` —
   host roots under `host/`, a registry extension's under `extensions/<name>/` — duplicate routes rejected), and
   macOS/Windows trash helpers. ThinkRail extensions from the server
   registry ([[submodule-server-extensions]]) need no generated entry: their factories reach the bundle
   through `@thinkrail/server`'s static import graph. The generator's key map must satisfy every key of the server-owned
   `BundledExtensions` contract, so adding a required launcher field fails desktop typecheck instead of
   producing a packaged-only `undefined`. It then calls `bootHost({ resolveShellEnv: true, … })` on loopback port `0` with the staged web
   directory, baked version and release-only analytics key, `desktop` analytics provenance, and, only when packaged, the launcher-supplied
   `Utils.openExternal` callback used by the host's one-shot browser attribution claim. The callback passes through
   `DesktopHostOptions` and the generated runtime. The first native-window `dom-ready` explicitly calls the
   proxied `host.server.startAttributionClaim()` readiness method; host boot and elapsed time do not start a
   saved-choice claim. The launcher registers `thinkrail` as a macOS URL scheme (`app.urlSchemes`);
   the only deep-link surface is the `open-url` path below. The runtime also passes `appRoot`
   (`runtimeDir/..`, i.e. `Resources/app`) so error-report frames are rooted at the packaged app, and returns
   `reportDesktopError` as `DesktopHost.reportError`.
5. Restore the valid route fragment and bounded client-preference map for
   `{ backendProfileId: "local", windowId: "main" }`. The window loads the shell page
   (`views://web/shell.html`, § Hosts and surfaces); the local host's surface loads
   `http://127.0.0.1:<port>/?owner=<token>` with the route fragment after it: the host's owner token
   (`DesktopHost.ownerToken`, [[submodule-server-host]] § Access) makes this webview the local owner, and
   the host answers with a redirect that drops the parameter and sets an HttpOnly owner-session cookie
   (named by the port, in memory for the host's life), so the token never stays in the address, the saved
   route or a cookie. No surface navigates to another origin (external links go to the OS browser), so no
   other local service ever receives that cookie. The route is appended to the fresh origin; the
   preference map is serialized as data and prepended to the preload source so the web client can hydrate
   before React mounts despite the changing port. Open one normal native `BrowserWindow` with the system
   renderer. On Linux it is created hidden and shown right after its constructor attaches the webview
   (`webviewFocus.ts`): Electrobun 2.0.8 shows a visible window before attaching the WebKitWebView and
   never focuses it, and GTK 3 picks a window's initial focus widget only when the window is first shown,
   so without this the page holds no keyboard focus until Tab or a click, and the first arrow or Tab only
   moves GTK focus into the webview. The window still appears at creation and the splash hand-off is unchanged; the hidden
   and neutral modes never show it. macOS and Windows keep Electrobun's show-at-creation, as nothing
   reproduced there. Electrobun has no webview focus call, so GTK focus lost mid-session is not restored
   ([[electrobun-compatibility]]).

The runtime bundle is built with `--outdir` + `--entry-naming` (Bun refuses external maps with
`--outfile`). Only in a credentialed release build (`THINKRAIL_SOURCEMAPS_RELEASE`, [[module-ci-release]])
does `preBuild` emit an external map, inject the PostHog chunk id itself, upload a `.js` copy + map with
`posthog-cli sourcemap upload` through the root `posthog-cli` script (the web package's checksum-verified
runner), and delete the map: posthog-cli's own `inject` skips `.ts` files and would
push Bun's `// @bun` pragma off line 1, so the registration statement becomes line 2 and the map shifts
one line. The chunk id is a UUID hashed from the release, the code **and** its map: Bun emits
byte-identical JS for a different checkout path (the generated entry's absolute imports live only in
`sourcesContent`) or a comment-only source change, and posthog-cli's symbol-set upload fails on an
existing chunk id with different content. `preBuild` also refuses to stage web `.map` files.

Handled native-shell failures that carry an error (keyboard state, update
listener/lifecycle/journal, native-label and page-zoom writes, leaving the bundle working directory,
Windows window icon, Windows taskbar identity, startup) go through `errorReporting.ts`'s
`desktopError(scope, message, error)`:
the `[desktop] …` console line stays, and once the host has booted the error is forwarded to
`DesktopHost.reportError` as a sanitized `desktop` error report ([[submodule-server-analytics]]); before
that it is console-only. Uncaught main-process faults need no seam — they share the host's process
handlers. `updates` reaches this sibling helper directly.

The Electrobun entry bundle contains native-shell code only. A static server import there is forbidden:
it can load `bun-pty` before `BUN_PTY_LIB` and bypass the defined server-runtime build. Startup
failure is logged through the shared crash path, shown in a native error dialog, and exits without leaving
a hidden host.

Packaged resources remain physical and unpacked: web assets and skills are read through filesystem paths,
the PTY uses FFI, trash helpers are executable sidecars, and the preload is read as source text. ASAR is
not part of this design.

## Hosts and surfaces

The window is a trusted shell ([[submodule-web-host-shell]]) over one surface per host ([[remote-access]]
Decision 7). The shell page is packaged code at `views://web/shell.html` with its own preload
(`shellPreload.ts`) and RPC (`ShellRpc`: the host list, select, Add server, update, remove, a surface's
preload); it never loads a host's code. `HostManager` ([[submodule-desktop-hosts]]) owns the hosts: the
local host's surface is its own origin; each remote host has its own `serveEntryPoint` on a loopback port
of its own, so its surface is an origin of its own too. While no server is saved the shell draws nothing beside
the local surface, so the window is the plain app; its Hosts column appears with the first server.

**Embedding.** Surfaces are Electrobun's nested native webviews (`<electrobun-webview>` in the shell page),
which the shell places over its main area and hides with `toggleHidden` — a hidden surface keeps running,
so switching hosts keeps its tabs. Frames were rejected: on Electrobun 2.0.5, when this was decided, the message bridges answer in
every frame and its internal dispatcher runs `webviewTagExecuteJavascript` in any view id a caller names
([[electrobun-compatibility]]), so a host's script in a frame would reach native code and the shell's own
page. A *non-sandboxed* nested view has the same internal bridge, so a remote host's surface is created
`sandbox`ed: verified on macOS (2026-12-09, a probe app on Electrobun 2.0.5), a sandboxed view has no
`bunBridge` or `internalBridge` in any frame, still runs the custom preload, and its
`__electrobunSendToHost` messages arrive as that view's `host-message` events — attributed to the view
by native code — both in Bun and on the shell's tag element. The local host's surface stays a full view
(Electrobun's own RPC and drag regions): it is this machine's host, whose extensions already run in this
process.

**Binding.** `surfaces.ts` binds every view `BrowserView.on("created")` reports: a view the shell window did
not make, one at an origin no host serves, or a remote host's view that is not sandboxed is removed at
once. A bound view gets the window's navigation rules for its own origin, the external-link path (only
the active surface opens the OS browser), and an RPC with the `DesktopRpc` handlers scoped to its host. A
sandboxed view's RPC travels as `{ thinkrailRpc }` host-message events one way and `executeJavascript`
into a hidden receiver the other (`surfaceSeed.ts`); the preload picks that transport when the page has no
Electrobun bridge.

**Native bridges in the active surface.** The surface preload is the old main-window preload, seeded per
host (`__THINKRAIL_INITIAL_SURFACE__`, the host's preference map, the surface's share of the window chrome
— the Windows caption buttons' right inset, and the macOS left inset only while no Hosts column holds the
traffic lights; the share is sent again when the column comes or goes). Menu commands and the quit hint
go to the surface the shell says is shown (`surfaceShown`): behind a shell dialog or a status card there is none, so
Command-W cannot close a tab nobody sees. The end of the hint goes to every surface, so one hidden meanwhile keeps none. Linux Ctrl+Q comes from the active surface; window controls and zoom requests
are answered only from it. The Linux clipboard reader is the local host's alone: a remote page could read the
clipboard at will, and the main process sees no paste action in a sandboxed view that would tell a real
paste from the page's own call, so a remote surface gets no bridge (`surfaceBridges`) and its request is
refused. Pasting there stays the page's own paste event, and WebKitGTK hides copied files from it, so the chat says so and points to the paperclip (`pasteLosesFiles`). Zoom stays one remembered value per installation, applied to every surface.
Notifications come from any surface, so a background host still raises attention. The desktop's own
updater bridge and the native menu labels belong to the local surface only. Routes and preferences persist
per host (`backendProfileId` is `local` or the host's id). Deep links open in the local surface and select
it. A sandboxed surface has no drag regions: its header neither moves nor zooms the window (the shell's header
does). The surface also gets `__THINKRAIL_NATIVE_SURFACE__` ([[submodule-web-host-surface]]): it posts
envelopes as host-message events and receives the shell's through `executeJavascript`, named by the shell
origin `views://web`.

**Readiness and probes.** The startup splash, the ready file, deep-link delivery, the attribution claim and
the update check start at the local surface's first `dom-ready`; the navigation,
window-controls and page-zoom probes run in the local surface's view. The neutral e2e window has no shell.

## Native application menu

The shell installs Electrobun's native application menu before creating the main window. Native roles,
not browser-level key handlers, own standard editing commands so Command/Ctrl-C, V, X, A, Z, and Shift-Z
flow through the operating-system responder chain across ordinary inputs, Monaco, xterm, and future
webview surfaces without competing with their local key handling.

macOS receives the conventional application, Edit, and Window role menus. Windows receives the supported
Edit role menu. Linux skips registration because Electrobun 2.0.8 does not support application menus
there; WebKitGTK keeps its renderer-native editing behavior. macOS Command-H, Option-Command-H, and Command-M carry explicit
accelerators because role items get no default shortcut. Settings… (Command-comma, after About), Quit, and Close
are custom-action items, not roles; see Confirmed quit and close. Their labels, plus the Edit and Window menu
titles, are the `DESKTOP_MENU_KEYS` of [[module-locales]]; the native error dialogs (startup failed,
restart-to-update failed) and the startup splash use its `DESKTOP_DIALOG_KEYS`. The web pushes the active language's labels for both
through the preload's `__THINKRAIL_NATIVE_MENU__` bridge (`menuLabelsChanged`); the main process sanitizes
each label (non-blank, ≤ 80 chars for menu items and ≤ 200 for dialog text, else English), reinstalls the
menu, and — outside the neutral e2e host — saves them to `<userData>/native-labels.json`. The next start
installs the menu with the saved labels and a startup failure, which can happen before the web loads,
reads its dialog text from that file (English on first run or any read error); the desktop never resolves
a language itself. Role items keep OS-provided labels. The policy is platform-pure and the packaged
ready seam reports whether registration ran, so unit tests pin menu composition while expanded-app smoke
pins production wiring.

### Confirmed quit and close

Command-Q (`quit-shortcut`) must be confirmed: hold it for 1200 ms, then release Q or Command; or press
it again within 500 ms of releasing the first press, then release. A single tap expires silently. A
keyboard quit never fires while the chord is held, so key-repeat cannot leak Command-Q into the next app.
Electrobun fires the menu action on every press and every OS key-repeat with no repeat flag, so
`quitShortcut` drives the shared contracts `createQuitConfirmation` rule (the one copy of the gesture, also
used by the web shell for Linux Ctrl+Q) and feeds it key state from CoreGraphics (`keyState.ts`, Bun FFI, HID system state,
no extra permission) and polls it while engaged. The hold counts only the non-modifier keys down when
the action fires, because the menu matches Q by character and its physical key differs per layout (AZERTY,
Dvorak); a key-repeat press keeps that set and never adds to it, so a key pressed later never counts as the hold. A menu click arrives as the same action with no key down and a left mouse-up newer than the
last key-down, so it quits directly. A keyboard or VoiceOver menu pick (Ctrl+F2, Enter; VO+Space) arrives
with Command up and its last key-down newer than the last modifier change, so it quits directly too. A
late-handled tap arms instead: its Command release is a modifier change newer than Q's key-down. A
late-handled press where Command is released but Q stays down can pass as a menu pick; handling takes
milliseconds, so this is accepted. Key state unreadable
at press quits directly; unreadable while armed cancels, unless release was already reached. With no visible hint (window minimized, no surface shown, or host boot before the window and RPC exist), a press skips
confirmation and quits on release. The menu listener is attached right after the menu, so quit works
during boot; commands drop until the window exists. Every
confirmed quit goes through the quit coordinator. Dock Quit, Apple Event quit, and update restart bypass
the menu and stay direct. Hints travel as the `quitHintChanged` message. Quit stays outside the command
channel: main owns it, it needs key state, and it must work while the webview hangs.

On Linux no app menu exists, so the web shell owns Ctrl+Q: it confirms the same gesture from
keydown/keyup and calls `NativeShortcutsBridge.quit()`, the `quitApp` RPC request, which starts the same
quit coordinator without awaiting shutdown. Windows binds no quit chord; Alt+F4 stays the OS window close
and its ordinary shutdown.

Other menu shortcuts are forwarded `NativeCommand`s: the menu action is the command id (an exhaustive `Record<NativeCommand, true>` gates it) and main sends
`nativeCommand`. A shared `repeatGate` makes them edge-triggered: after a forward with a key down, further
actions drop until no non-modifier key is down, so key-repeat never fires a command twice — a genuinely
held key keeps producing key-down events (macOS auto-repeat) and the latch holds while they flow. The
latch also releases when the state reads a key down but no key-down event has arrived for 2.5 s — longer
than macOS's slowest delay-until-repeat (~1.8 s), so a held key's first repeat still finds the latch armed: a
synthetic-input stack (KVM-over-IP, remote desktop) that loses a key-up packet leaves a phantom "down"
that produces no events, and without this staleness release every gated command stays dead until restart
(#1199). A click with no key down, or unreadable key state, always forwards; unreadable event freshness
falls back to trusting the state. Command-W (`close-item`) asks the web client to close
its focused item or do nothing; it never closes the native window. Command-comma (`open-settings`) asks it
to open Settings; the web decides whether a modal blocks it. The preload exposes hints and commands
as the frozen non-enumerable `__THINKRAIL_NATIVE_SHORTCUTS__` `NativeShortcutsBridge` (built by
`shortcutsBridge.ts`) on every desktop platform; only the macOS menu sends events today. On Windows and
Linux the web shell owns Ctrl+W / Ctrl+F4 (close item) and Ctrl+, (Settings) through its command table.

The preload also exposes the frozen non-enumerable `__THINKRAIL_NATIVE_NOTIFICATIONS__`
`NativeNotificationBridge` ([[module-contracts]]) on every desktop platform. It has two capabilities:
`show({ title, subtitle?, body, silent? })` forwards a `showNotification` RPC request to the main
process, which calls Electrobun `Utils.showNotification` (native OS notification center); delivery is
best-effort, so a failed request is dropped rather than surfacing an unhandled rejection.
`isWindowFocused()` returns whether the native window holds OS-level focus; the main process tracks this
via `BrowserWindow` `focus`/`blur` events and pushes the state to the renderer through a
`windowFocusChanged` RPC message, which the preload caches synchronously. This correctly reports `true`
when DevTools or other in-window chrome has renderer focus, unlike `document.hasFocus()` which returns
`false` in that case. **Platform caveat:** on Windows, DevTools is a separate native window; focusing it
fires `blur` on the main `BrowserWindow`, so `isWindowFocused()` falls back to the same limitation as
the browser channel. On macOS, DevTools is docked and the main-window focus is preserved. Electrobun
2.0.8 has no application-level activation signal; a cross-window solution requires a future API. The web
client detects this bridge by capability and routes its attention notifications through it instead of the
page Notifications API — the web shell keeps no desktop branch.
Electrobun 2.0.8 reports notification clicks on macOS only (`Utils.onNotificationClick`); the desktop does
not subscribe, so the native notification carries no click action on any platform.

**Focus is checked twice on macOS, at two moments.** The web decides at dispatch: it sends nothing while the
window holds OS focus. macOS decides again at presentation: `nativeNotification.ts` passes
an explicit `showWhenFocused: false`, which tells macOS to drop a banner that arrives while ThinkRail is the
active app (omitting the option means `true`). The second
check covers a user who clicks back into the window between dispatch and presentation, and it also means an
active app with an unfocused window (minimized, say) shows no banner. That is what Electrobun 2.0.5 did
without being asked; 2.0.8 made presenting while active its default (`showWhenFocused: true`), and keeping
the old behaviour was an explicit product decision on the 2.0.8 upgrade. Two things guard it.
`nativeNotification.ts` checks its options literal against the SDK's `NotificationOptions`, so the desktop
typecheck fails if a release renames or drops the option; `nativeNotification.test.ts` pins the value the
launcher sends. Neither shows what macOS does with it, so every Electrobun bump repeats one check on a
packaged macOS build: with a session finishing in the background, ThinkRail frontmost with its window
minimized shows no banner, and another app frontmost shows one. That check was not run on the 2.0.8
upgrade; the behaviour there rests on the source ([[electrobun-compatibility]]).

Each chord has exactly one owner: a native menu accelerator (forwarded as a `NativeCommand`) or web
keydown, never both, because the webview still receives keydown for accelerator chords. Native owns chords
the OS or browser reserves (Command-Q/W/H/M); web owns Ctrl+Q/W/F4 where no native menu claims them.

## Native page zoom

Command/Ctrl-`+` (`=`), `-`, and `0` zoom as a browser's default action: the desktop preload listens after
page handlers and yields any chord a handler already claimed with `preventDefault` (Monaco's `Mod+K` folding
chords end on these keys), then sends a typed one-way request to the main process. A handler that only stops
propagation also keeps the chord, so zoom is inert while such an input has focus. The main process steps from
the webview's current native zoom to the adjacent bounded browser-style factor, so zoom changed outside the
shortcuts cannot desync it.

Off Apple platforms the preload also claims Ctrl+wheel (`createPageZoomWheel`, a non-passive window
listener that yields a wheel a page handler already claimed, such as the Mermaid fullscreen view or the
Session Insights chart) and sends one `in`/`out` step with source `wheel`. Pixel, line or page deltas are
converted to pixels. Neither engine reports a notch as a fixed size — WebKitGTK reports about view
height^(2/3) px (54 px at 400 px tall, 84 at 780), Chromium/WebView2 120 px divided by the current zoom — so
any single event of 50 px or more is exactly one step, and only smaller (precision-touchpad) deltas
accumulate, one step per 100 px in one direction; a reversal starts over and a step clears what was pending,
so no notch is swallowed or doubled. WebView2 zooms natively on Ctrl+wheel, which the claim replaces so
the zoom is applied, remembered and shown like any other; WebKitGTK has no such zoom (Ctrl+wheel used to
scroll the page there). macOS has no Ctrl+wheel zoom (its pinch is handled below).

On macOS, WebKit's two-finger pinch lifecycle drives that same native page zoom continuously. The preload
yields gestures claimed by page content and forwards validated scales; the main process captures native zoom
at gesture start and applies each absolute scale against that baseline, bounded to 50%–200%, so updates never
compound or introduce a second zoom owner. The web app owns no duplicate shortcut, gesture, or zoom state.

**Remembered zoom.** The main process is the only zoom owner and remembers its value per installation in
`<userData>/page-zoom.json`, a versioned `{ version: 1, zoom }` document (`pageZoomStore.ts`), written to a
`.partial` file and renamed over the old one, as the update journal does. Reads are bounded like
`routes.json`'s: a missing, oversized, unreadable, wrong-version or non-finite value reads as 100%, and every
value is clamped to 50%–200% (`clampPageZoom`, beside the step factors in `pageZoom.ts`). An unchanged value is
not rewritten, and a failed write is reported (`page_zoom`) while the in-memory value stays current. Zoom is
per device, so it is neither a host `AppConfig` field nor a key of the web's client-preference map (the web
would become a second owner); no wire protocol changes.
- **Restore.** The store is read before the main window opens; every main-window `dom-ready` applies its
  value with `setPageZoom`, so a reload keeps it whether or not the native zoom survives reload by itself.
- **Save and push.** Every zoom the main process applies — a chord, a palette or Settings request, the pinch
  at gesture end (intermediate pinch scales are applied but neither saved nor pushed), and the `dom-ready`
  restore — is saved and pushed to the webview as `pageZoomChanged { zoom, source }`, the source being
  `shortcut`, `wheel`, `palette`, `settings`, `gesture` or `restore`.
- **Zoom changed outside the handlers** (any native zoom path the preload does not claim) is saved from `getPageZoom()` on the main
  window's `will-close` and on `before-quit` while the window is still open. `will-close` covers the last
  window closing, whose quit runs only after Electrobun has removed the webview; after `close` the getter
  would read Electrobun's 100% fallback, so nothing is saved from it. Nothing is saved from it before the
  first `dom-ready` restore either: until then the webview reports its default 100%, so closing or quitting
  during load would overwrite the remembered zoom.
- The neutral e2e host window restores, saves and pushes nothing.

The web app claims the main-row `Mod+0` (focus Projects, [[submodule-web-keybindings]]) in its capture
phase, so the preload yields it and reset stays on `Mod+Numpad0`: the numpad key types `0` for the preload's
`key` match and is not the web's `Digit0`. The preload also exposes the frozen non-enumerable
`__THINKRAIL_NATIVE_PAGE_ZOOM__` `NativePageZoomBridge` ([[module-contracts]]) on every desktop platform
(`createPageZoomBridge`): `request("in" | "out" | "reset", source)` sends the same `pageZoomRequested`
message as the chords, which send source `shortcut` (an omitted source reads as `palette`); `current()` is the
last pushed zoom (`null` before the first push) and `subscribe` fans each `pageZoomChanged` out with its
source. The web palette's Zoom in / Zoom out / Reset zoom rows ([[submodule-web-shell]]) call it with
`palette`, so a keyboard without a numpad can still reset zoom; they display `Mod+=`, `Mod+-` and
`Mod+Numpad0` and bind nothing. Settings → Appearance's Interface zoom row ([[submodule-web-panels]]) steps and
resets through it with `settings`, and the shell toasts the `shortcut`, `wheel`, `gesture` and `palette` pushes.

## Native clipboard (Linux paste)

WebKitGTK ≥ 2.50.3 (CVE-2025-13947) hides pasted and dropped files from the page: verified on 2.52.6, a
file-manager copy pastes as `types: ["text/uri-list"]` with empty data and no files, a copied image as an
empty paste, and a file-manager drag drops `text/uri-list` + `text/html` with empty data. On Linux only
(`needsNativeClipboard(navigator.platform)`) the preload exposes the frozen non-enumerable
`__THINKRAIL_NATIVE_CLIPBOARD__` `NativeClipboardBridge` ([[module-contracts]]); the web asks it only for a
paste that may hide files and keeps no desktop branch ([[submodule-web-chat]]). Its `read()` is the
`readClipboard` RPC request (5 s request limit); the main process answers through `nativeClipboard.ts`.

**Async helpers first.** On Wayland (`WAYLAND_DISPLAY`) `wl-paste`, on X (`DISPLAY`) `xclip`, each spawned
without blocking the host and killed (`SIGKILL`) at its timeout: list the targets (`wl-paste --list-types` /
`xclip -o -selection clipboard -t TARGETS`, 1 s); read the offered ones of `text/uri-list`,
`x-special/gnome-copied-files` and a text target (1.5 s each) until contracts' `copiedFilePaths` yields
local paths — bare paths in the text only when a file target is offered too, so a text-only clipboard is a
file list only as `file://` URIs or GNOME's copied-files text (Nautilus 3.30–3.38 offers just that) and a
copied path stays text; else read the first offered image type (`image/png`, then jpeg, webp, gif, bmp) as
the owner's own bytes, cut off past the budget (`oversized`). The whole read has a 4 s deadline, under the RPC's limit.
A helper that is missing or exits non-zero (nothing copied, or a compositor without data-control) yields to
the next and last to Electrobun, which answers an empty clipboard at once; one that times out answers
`unreadable` — the owner is hung, and falling back would hang the host instead. Verified with the real
`xclip` on a private Xvfb display: an image or URI-list owner reads in under 10 ms without an Electrobun call,
a stopped owner is killed at 1 s and reads `unreadable`; in the packaged app a Nautilus 3.30–3.38 text copy
pastes as chips and two copied paths as text. pcmanfm/libfm offers only `text/uri-list`,
`x-special/gnome-copied-files` and `application/x-kde-cutselection` (verified), so without a helper its copy
is `unreadable` and the web says so.

**Electrobun only when no helper answers** (neither installed, or both refuse): `Utils.clipboardAvailableFormats()`
(`text`, `image`, `files`), `files` or `text` → paths from `Utils.clipboardReadText()` by the same rule,
`image` → `Utils.clipboardReadImage()` (a PNG). These are synchronous FFI calls that `dispatch_sync` onto the GTK main
thread while the Bun thread — the in-process host — waits: `availableFormats` alone is three GTK waits, each
up to GTK's ~30 s selection timeout when the owner stops answering, `readImage` decodes the owner's image and
re-encodes it as PNG inside its wait, and Electrobun never frees that PNG (a leak per image paste). On a
private Xvfb display with a responsive owner each call took under 1 ms (40 ms for the first image decode).
Removal gate: [[electrobun-compatibility]].

Either way, each listed regular file comes back with name and size, and an image file (contracts'
`attachmentImageType`, so HEIC, TIFF and AVIF too) with its bytes while one read's image budget lasts
(24 MB of raw bytes in total, at most 32 files): past it the file comes by path, and the web refuses it on an
image error chip rather than copy it. The host copies the other files by path at send time
([[submodule-server-host]]).

## Native window chrome

The web topbar ([[submodule-web-shell]]) is the window's title bar wherever the framework lets native
controls survive without a native strip. Electrobun 2.0.8 exposes no caption-colour API on any platform
(macOS and Windows only follow the system light/dark setting), so a theme-coloured title bar means
removing the native strip and letting the web header occupy it. The policy is platform-pure
(`windowChrome.ts`, pinned by unit tests) and spread into the main `BrowserWindow`:

| platform | `titleBarStyle` | native controls | published insets | header drag |
|---|---|---|---|---|
| macOS | `hiddenInset` — transparent strip, hidden title, full-size content view | AppKit traffic lights stay at their default position, which centres the 12px buttons at 16px (measured on a packaged build) — the centre of the topbar's 32px row, so no `trafficLightOffset` is passed (40px-topbar builds passed `{ x: 0, y: 4 }`) | left `64px` — the traffic-light zone (7 + 3×12 + 2×8 = 59px on the spacing grid) | yes |
| Windows | `hiddenInset` — Electrobun creates `WS_CAPTION \| WS_THICKFRAME \| WS_SYSMENU \| WS_MINIMIZEBOX \| WS_MAXIMIZEBOX` and strips the caption in `WM_NCCALCSIZE`: resize borders and the DWM shadow survive, no native caption buttons | none native; the web renders minimize / maximize-or-restore / close ([[submodule-web-shell]]) and drives the window over RPC | right `138px` — three 46px caption buttons | yes |
| Linux | `default` | GTK/WM decorations | none | no |

**Windows.** Electrobun enables WebView2's non-client-region support, so the header's
`app-region: drag` is a real `HTCAPTION` hit: Aero Snap, drag-from-maximized, double-click-to-maximize and
Alt+Space come from the OS, not from Electrobun's raw-input mover. Its `hiddenInset` style carries the
system-menu, minimize and maximize bits, and a maximized window is clipped to the monitor work area, so
maximize leaves the taskbar visible. Post-mortem: through Electrobun 2.0.7 the style omitted
`WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX` (blackboardsh/electrobun#558), so maximize covered the
taskbar and the double-click and system-menu behaviours were inert; `windowsFrame.ts` ORed the three bits
onto the HWND through `user32.dll` after window creation. 2.0.8 sets them itself and the helper is gone.
The HTML controls call `minimizeWindow` / `toggleMaximizeWindow` / `closeWindow` requests;
close goes through `requestClose()`, the same path as the native X, so the quit coordinator still owns
shutdown. The main process publishes `windowStateChanged { maximized, fullScreen }` on every `dom-ready` and
on `resize` when it changed, and the preload exposes the `NativeWindowControlsBridge`
(`__THINKRAIL_NATIVE_WINDOW_CONTROLS__`, [[module-contracts]]) only when the injected seed says
`windowControls`. Known gaps, accepted rather than patched with a window subclass: the top edge is not a
resize hit (Electrobun 2.0.8 still folds it into the client area) and Windows 11 Snap Layouts do not appear on
hover over the HTML maximize button (that needs `HTMAXBUTTON`, which nothing short of WebView2's prerelease
window-controls overlay provides). PR #469 explored keeping DWM's own buttons through a runtime-compiled HWND
subclass and WebView2 region masking; it was set aside as too heavy to verify.

Linux is not planned: `hiddenInset` is a no-op under GTK and `hidden` removes decorations together with
WM-provided resize handles. Fully custom macOS chrome (`titleBarStyle: "hidden"` with drawn traffic lights)
was rejected because the platform provides real ones.

**Geometry contract.** The desktop publishes two CSS custom properties on `<html>`, the two insets, plus the
`data-window-chrome-drag-region` attribute (`drag` | `no-drag`), which tells the page whether its header is
the title bar. The drag flag rides only the initial preload global (it is a per-policy constant);
geometry updates arrive as `windowChromeChanged { insetLeft, insetRight }`. The web consumes the properties
with `0px` fallbacks, so a browser-hosted client and the neutral E2E-host window (`about:blank`, no
preload) are unaffected and the *web client still has no desktop branch*. The preload validates geometry,
keeps only the latest value while the document root is absent, and flushes it at `DOMContentLoaded`, so a
pending startup write cannot overwrite a newer native state. The right inset is `138px` on Windows and `0px` elsewhere; the seed additionally carries the
per-policy `windowControls` flag, which the preload turns into the optional controls bridge.

**Fullscreen.** macOS native fullscreen auto-hides the traffic lights with the menu bar, and a Windows
fullscreen window is a bare `WS_POPUP`, so fullscreen zeroes both insets and the web hides its controls when
`windowStateChanged` reports `fullScreen`. The main process publishes geometry on every webview `dom-ready` (a reload during
fullscreen must not inherit the windowed insets) and on `resize` only when the geometry changed. The
neutral E2E-host window (`THINKRAIL_DESKTOP_E2E_HOST=1`) keeps the default native chrome and publishes
nothing.

**Dragging.** The desktop's only contribution is the `drag` flag: the web header's `window-drag` utility
resolves to `-webkit-app-region: drag` only when `data-window-chrome-drag-region` says so (an attribute, because
Chromium 156 WebView2 computes a `var()` app-region as `none`), and Electrobun's
own injected preload rewrites app-region declarations from same-origin stylesheets into a mirrored custom
property it hit-tests against on `mousedown`. A decorated window (Linux, the neutral window)
publishes `no-drag` and so never acquires a second, partial drag strip.

**Title-bar double-click.** Electrobun owns it. Its preload reports a primary `mousedown` on a drag
region with the click count, and the native window applies the user's `AppleActionOnDoubleClick` on
release: unset, `Maximize` or `Zoom` zooms, `Minimize` miniaturizes, `Fill` uses AppKit's fill action
where it exists, and `None` does nothing. Exactly the area that drags the window therefore also zooms it,
and the `window-no-drag` action cluster does neither. Windows gets the same from its `HTCAPTION` drag
region. The desktop adds nothing, and must not: a second handler toggles the window twice. Post-mortem:
through Electrobun 2.0.7 the framework implemented dragging only
([electrobun#561](https://github.com/blackboardsh/electrobun/issues/561)), so the desktop preload forwarded
header `dblclick`s and the main process read the preference and zoomed or minimized
(`titleBarDoubleClick.ts`). That path zoomed for `Fill`, since the private `_zoomFill:` was unreachable, and
yielded to a page handler that called `preventDefault`; the native path does neither. 2.0.8 ships the
behavior and the helper, its RPC message and its smoke probe are gone. A synthetic DOM `dblclick` does not
reach the native action, so no automated check covers it: after an Electrobun bump, double-click the header
of a packaged macOS build by hand.

## Navigation and window security

The shell window navigates only within `views://web/`; each surface only within its own exact loopback
origin (the rules below, per surface view). User-requested external URLs
open through the OS exactly once instead of replacing the app surface. Native navigation rules enforce
confinement: navigation-event responses cannot cancel it. The launcher passes the shell's as the
window's `navigationRules` option, which Electrobun installs before the first load, and `surfaces.ts` sets a
surface's with `setNavigationRules` when it binds the view: block everything, then allow the origin,
`about:srcdoc`, and same-origin `blob:`, then block the origin's `WORKSPACE_VIEW_ROUTE` (`/view/`) again
(last match wins). HTML, SVG and notebook previews update `srcDoc` in place and
every srcdoc load is policy-checked, so blocking `about:srcdoc` blanks them; `blob:` keeps downloads
working. Agent mockups do not run their scripts in the desktop window at all: Electrobun's internal RPC
runs JavaScript in any view its caller names without checking ownership, so the frame scoping of its
bridges (present in 2.0.8's source on every renderer, unprobed on a packaged Windows build) would be the
only barrier; the web app keeps them static there ([[module-resource-renderers]],
[[electrobun-compatibility]]). Post-mortem: through Electrobun 2.0.7 the `navigationRules` constructor option was
documented but never reached native code, so the launcher called `webview.setNavigationRules` after creating
the window, which left the first load unconfined. On macOS the rules cover main-frame navigations only
(Electrobun 2.0.6); WebKitGTK still checks subframe loads, which is why `about:srcdoc` stays allowed.

Every external link activation reaches the OS exactly once.
A same-window navigation to an external URL is cancelled by the rules and reported through `will-navigate`.
A `target="_blank"` link never opens a window: WebKitGTK and WebView2 report it through `new-window-open`,
and on macOS the rules cancel it first and report `will-navigate`. Cmd/Ctrl-click keeps Electrobun's own
preload path, which emits `new-window-open`. `window.open` of an external URL is the one case the desktop
preload still handles: it turns the call into a same-window navigation on every platform, because
WebKitGTK sends `window.open` to a `create` signal that Electrobun 2.0.8 does not report
([[electrobun-compatibility]]). The launcher listens on both channels and opens the HTTP/HTTPS/mailto
allowlist below. Same-origin URLs stay in the window, except a same-origin `/view/` URL, the host's browser
view of a workspace file ("Open in browser"): it is external by intent, the preload routes its
`window.open` like an outside link, the trailing block rule cancels it, and the OS opens it. The URL
carries this launch's port, so one kept after a restart no longer resolves. Post-mortem: through Electrobun
2.0.7 WebKitGTK and WebView2 reported nothing for a `_blank` link either (the WebView2 half was
[electrobun#569](https://github.com/blackboardsh/electrobun/issues/569)), so the preload also turned
external link clicks into same-window navigations. 2.0.8 handles `NEW_WINDOW_ACTION` and
`NewWindowRequested`, and that half is gone. On Windows a cancelled navigation may still send its GET request (WebView2's documented behaviour); the
window stays on its page and never commits the URL. Post-mortem: before the rules were applied explicitly,
every navigation was allowed. A non-`_blank`
external navigation replaced the app with the external page, which then also received the desktop
preload bridge, and macOS opened `_blank` links twice.

Navigation listeners use the SDK emitter's webview-scoped `will-navigate-<id>` and `new-window-open-<id>`
channels; the unscoped payload has no webview id, and the instance listener's typed event list omits
popups. Payload types are derived from SDK event factories, not copied into local declarations. Detail
can be a raw URL, a popup object, or serialized navigation JSON; bounded decoding retains only a string
URL and the HTTP/HTTPS/mailto allowlist, which the preload routing reuses.

**Deep links.** The packaged macOS app registers `thinkrail://` through `app.urlSchemes`; LaunchServices
registers it only for a copy in `/Applications`. Electrobun 2.0.8 has no Windows or Linux scheme
registration, so there the scheme is not registered and such a link does nothing. `deepLink.ts` accepts
exactly `thinkrail://open?file=<absolute path>&line=<1-based>&column=<optional>` (`line` defaults to 1,
positions are whole numbers up to 2,000,000, unknown parameters are ignored). Values decode like
`decodeURIComponent`, not form encoding, so an unencoded LocatorJS template keeps `+page.svelte`'s `+`. Any
other scheme, host, port, user info, path or fragment, a duplicated parameter, a relative path, a `..`
segment, a control character, or an over-long URL/path rejects the whole link — the link names a file and
nothing else; it never navigates the webview or runs anything. `entry.ts` evaluates `deepLinkBootstrap.ts`
before `index.ts`, so its `open-url` listener exists before `electrobun/main` installs the native URL handler
that delivers a cold-launch URL ([[electrobun-compatibility]]); the bootstrap holds requests until the first
`dom-ready`, after which each one unminimizes, shows and activates the window and is sent as a
`NativeOpenFileRequest` over the `openFile` webview message. The preload queues any that arrive before the web
client subscribes. The web client opens only files inside already-open projects' workspaces, which the host
matches on real paths, see [[submodule-web-shell]]; containment, `.git` and symlink escapes stay the host's
`fs.readFile` checks.

A desktop preload sends typed, one-way route, local-preference and page-zoom
messages, and is the only writer of the window-chrome CSS properties described above. It wraps
`history.replaceState` and `history.pushState` before page scripts and also reports initial/hash/pop
navigation, because Electrobun's native navigation events do not observe History API route changes. The
main process accepts messages only from the main window. Routes persist as bounded fragment strings in a
versioned channel-scoped document; unreadable/invalid state falls back to `#/v1`. Preferences persist in a
separate bounded, versioned generic string map scoped by `{ backendProfileId, windowId }`; each value is capped
at 256 Ki characters and the complete document remains capped at 1 MiB. The native side validates only
size/shape and never learns feature meaning. Its frozen preload adapter exposes `getItem`,
`setItem`, and `removeItem` only, with writes returning over the typed one-way channel. Malformed messages
are ignored; a filesystem refusal is logged without changing the in-memory document or terminating the
client. The web feature still owns each value's validation and default. The web router remains the route
grammar validator, and the preload exposes no host/domain capability.

Webview-to-main RPC uses Electrobun's default loopback WebSocket on every platform. Post-mortem: Electrobun
2.0.1 bound its fixed default port `50000` with address reuse on Windows, so a second running Electrobun app
(another ThinkRail channel included) shared the port and received this webview's socket traffic; every
request timed out and every message was lost. The launcher stripped the injected socket-port globals from
the Windows preload to force the native host bridge. Electrobun 2.0.5's core binds the host transport with
`SO_EXCLUSIVEADDRUSE` on Windows and moves to the next free port, injecting the port it actually bound, so
that workaround is gone. Since 2.0.8 the socket upgrade also needs a random per-view token, so another
local process cannot take over a view's connection.

The host reads the staged preload bundle and passes its JavaScript **source text** to
`BrowserWindow.preload`. A `views://` preload URL is forbidden: Electrobun 1.18.1 resolves it on macOS but
injects the literal URL as code on Linux.

## Microphone

Voice input ([[submodule-web-speech]]) records in the page through `getUserMedia`. The page is the
host's loopback origin, a secure context, and navigation rules keep every other origin out of the native
webview, so granting the microphone to the webview grants it only to ThinkRail's own UI.

- **macOS.** `build.mac.entitlements` sets `com.apple.security.device.audio-input` to boolean `true`,
  which the hardened runtime needs before TCC can prompt. Hutch 0.31.0 would also sign a custom usage
  string as a string entitlement. Instead `postBuild` replaces Hutch's generic
  `NSMicrophoneUsageDescription` in `Info.plist` with ThinkRail's dictation text before hashing and
  signing. Unsigned channel builds reuse the hook at `postWrap` for the self-extractor's separate plist
  ([[electrobun-compatibility]]). The first dictation shows macOS's own prompt, plus the Electrobun
  WKWebView wrapper's per-origin "Microphone Access" dialog.
- **TCC attribution.** macOS asks the *responsible* process. A ThinkRail launched from another app's
  terminal (`bun run desktop:dev` inside ThinkRail) is attributed to that parent app. If the parent's
  `Info.plist` has no `NSMicrophoneUsageDescription` (any release before voice input), TCC cannot
  prompt, and WebKit denies `getUserMedia` within milliseconds. This was seen with a dev build started
  from ThinkRail canary 0.4.0-nightly.3 (`responsible_path` in the `tccd` log). Test the microphone
  with an app opened through LaunchServices (Finder or `open …/ThinkRail-dev.app`).
- WebKit also hides `navigator.mediaDevices` entirely in an app whose own `Info.plist` lacks the
  usage string (checked with a minimal WKWebView probe), so the page reports an unsupported browser
  there.
- **Windows.** `build.win.autoGrantPermissions: ["microphone"]` answers WebView2's permission request
  without a dialog. Auto-grant applies to every origin the webview loads, which here is only ours.
- **Linux.** Unconfigured. Whether WebKitGTK prompts or grants by default is unverified.
- **Release signing.** Verify the boolean on both the sealed app and `Contents/MacOS/bun` with
  `codesign -d --entitlements - --xml`, and the usage string in the app's `Contents/Info.plist`.
- **Unverified.** The Linux behavior is checked on release builds, not in CI.

## Lifecycle

Every quit path calls the shared idempotent asynchronous server shutdown once, including a startup
failure after acquiring the host but before the native window or quit listener is ready. Shutdown ownership
begins as soon as the host is acquired. It settles/aborts active agent work within its bound, drains
analytics, disposes server resources and PTYs, and closes sockets.
Electrobun's synchronous `before-quit` callback cancels quit while that promise is pending and retries
`Utils.quit()` under a completion guard. Startup failure also requests quit directly through that coordinator
in the error-dialog finalizer, so even missing quit interception or a failed dialog cannot bypass shutdown.
Abrupt death relies only on operating-system process cleanup.

Artifact tests drive this same entrypoint through opt-in environment/ready/control seams: isolated user
data, a hidden neutral window for browser-backed tests, host/launcher ids and origin on DOM-ready, and
normal quit. Native UI smoke records every external open instead of launching the user's browser, plus
each `will-navigate` verdict and main-frame commit, in the navigation probe file. It
also requests navigation probes aimed at a test-supplied cross-origin loopback origin: a scripted
navigation, a plain link, a `_blank` link, `window.open`, and an in-place `srcdoc` update. With a window-controls probe file,
`window-controls-maximize` / `window-controls-restore` click the HTML caption button once it carries the
expected label, and the launcher records every window-control request it handles plus the last published
`NativeWindowState`. With a page-zoom probe file (`THINKRAIL_DESKTOP_PAGE_ZOOM_PROBE_FILE`) the launcher
writes `{ zoom }` read back from `getPageZoom()` after each `dom-ready` restore. These hooks need the live window; their standalone
drivers and assertions live in the test package, which product code never imports.

## Build and release

The package pins the Electrobun `2.0.8` npm bootstrap as a build-only dependency. That exact pin selects
its paired Hutch `0.31.0` toolchain and SDK; direct global Hutch invocation and floating version overrides
are not part of the build path. Every bump re-checks the removal gates in [[electrobun-compatibility]]. The
pin must publish a core for every shipped target; 2.0.5 was the first release with a macOS x64 core, so Intel
Macs build from the same unmodified `electrobun build` path as every other target; both macOS
architectures target macOS 14 or later and build only on a native runner. The application explicitly
selects the Bun main process (`build.mainProcess: "bun"`, Electrobun's default since 2.0.4). The packaged
Bun is `1.4.4`, pinned by `build.bun.version` even though it equals Electrobun 2.0.8's default, so a
framework bump cannot silently move the runtime. Hutch resolves that field like the other toolchain
versions (`configuredToolchainVersion`), but `ElectrobunConfig` does not type it, so the config passes the
Bun block as a named value. `buildConfig.test.ts` asserts that it equals the root `packageManager` pin,
which keeps the packaged runtime aligned with [[architecture]]'s root toolchain contract. Electrobun's own
suite runs only on its default Bun; when that default diverges from the pin, desktop smoke and e2e are the
gate for this runtime.

The package runs the official `electrobun build` / `dev` commands. Configuration reads the same shared
version module as the launcher, without an environment-version bridge. One documented `preBuild` hook
builds the shared web artifact and stages the application-specific PTY/trash/skill resources and PI
runtime. The hook invokes the real Bun CLI both to read the
`@thinkrail/server/build-support` manifest (which value-loads the server extension registry and with it
the pi graph — Cottontail's module runtime cannot evaluate that graph; `typebox`'s `String` export is the
first casualty) and to bundle the separately staged `.ts` server runtime rather than changing PI's
bundler. That split dates from Hutch running hooks under Cottontail. Hutch has run them under Bun by
default since 0.28.2, but still switches to Cottontail when the environment selects it
(`HUTCH_RUNTIME=cottontail` and three legacy variables), so the child Bun processes stay
([[electrobun-compatibility]]). Its transient factory entry is removed
even on failure. Staged resources include the workflow SPEC consumed by the bundled skills. A documented
`postBuild` hook removes staging after the framework has copied it; a failed build's staging is replaced
at the next pre-build. On Windows that hook also brands the bundled executables (below) after Hutch's
icon embed and before release compression, wrapping, and signing. Builds in one worktree remain
sequential.

Electrobun's platform icon configuration points at the native icon set in `packages/shared/assets`:
the macOS iconset, the Windows multi-resolution ICO, and the Linux PNG. [[module-shared]] owns their
artwork, generator and frame sizes, and the CLI's Windows binary embeds the same ICO ([[module-cli]]).
The browser favicon and in-app shell mark are separate web-owned surfaces.

On Windows, Hutch embeds the ICO in the setup/extractor executable and `bin/launcher.exe`, and the
shortcuts and the Installed-apps entry point at the launcher. No release action substitutes a second
installer icon. The running app, however, is `bin/bun.exe`, and there Electrobun 2.0.8 / Hutch 0.31.0 leave
three gaps, closed by the project:

- **Icon group.** Hutch adds group 1 to `bun.exe`, but Bun's own named `IDI_MYICON` stays and is what
  the shell picks first. The uninstaller gets no icon at all.
- **File properties.** Hutch writes no VERSIONINFO. `bun.exe` keeps Bun's ("Bun"/"Oven"), so Task
  Manager lists the app as Bun; the launcher and uninstaller have none.

  `postBuild` closes both gaps. It rewrites the resources of `bin/bun.exe`, `bin/launcher.exe` and
  `Resources/uninstall`: every icon entry is replaced by one group 1 with all frames, and VERSIONINFO
  comes from [[module-shared]]'s `windowsFileIdentity`. Rewriting drops `bun.exe`'s now-invalid Oven
  certificate entry; release signing covers every PE afterwards ([[module-ci-release]]). Hutch's Win32
  resource update already drops the signature bytes but keeps their directory entry, which then points
  past end of file. Branding therefore clears the entry and cuts any signature bytes before parsing,
  rather than relying on the PE library's signed-file bypass, which still reads to that offset. Windows
  PR CI builds and smokes the desktop app, so a branding defect fails the PR ([[module-ci-release]]).
- **Window icon.** Electrobun registers its window class without an icon, never sends `WM_SETICON`, and
  its Windows `setWindowIcon` is a stub. Startup therefore loads `Resources/app.ico` (Hutch's copy of the
  ICO) through `user32` and sends it to the splash and the main window, sized for the window's DPI. A
  failure is reported and non-fatal.

  `WM_SETICON` stores the handle rather than copying the icon, so each icon must outlive its window.
  They are set once per window and never destroyed: four handles for the life of the process, which
  the OS reclaims at exit; nothing grows, so a `DestroyIcon` pass would only matter if icons were
  re-applied. They are not re-applied on `WM_DPICHANGED` either: after a move to a monitor with another
  scale, Windows rescales the loaded frames, so the Alt+Tab and Task Manager icon can read slightly soft
  until a restart. The native caption icon is never shown (`hiddenInset` with the app's own controls),
  and a pinned taskbar button takes its icon from the launcher. Re-applying would mean subclassing the
  window procedure from Bun FFI with a callback on the native message thread, which is out of proportion
  to that effect; the decision is deliberate.

Removal gates for both live in [[electrobun-compatibility]].

**Taskbar identity.** A pinned shortcut targets the launcher while the window belongs to `bun.exe`, and
Electrobun sets no AppUserModelID. Without one, Windows derives each side's identity from its own exe
and shows them as two taskbar buttons (blackboardsh/electrobun#514). The desktop therefore names
itself:

- **Process ID.** The first thing startup does, before any window, is set an explicit per-channel ID
  derived from the product name: `JetBrains.ThinkRail`, `JetBrains.ThinkRail.Nightly`,
  `JetBrains.ThinkRail.Dev`. Stable and nightly stay separate apps.
- **Shortcut IDs.** Once the main window first reaches `dom-ready` and readiness is reported, the desktop
  writes the same ID onto every shortcut whose target is this install's `bin\launcher.exe`:
  - the Start-menu shortcut Electrobun records in `<channel root>\.electrobun-uninstall.json`
    (schema 1; any other schema is ignored);
  - the taskbar pins in `User Pinned\TaskBar` and `User Pinned\ImplicitAppShortcuts`, so pins made before
    this change group too.

  The Desktop shortcut is left alone. Grouping does not need it, and rewriting desktop shortcuts has
  moved their desktop icon before (Firefox bug 633728).

  `WScript.Shell`, which Electrobun uses, cannot set the ID, and Electrobun rewrites its shortcuts on
  install and update. The stamp is therefore idempotent and runs on every launch, after the UI has
  loaded, inside a COM apartment that lasts only for the stamp. How it works:
  - It uses `ShellLink` + `IPropertyStore` COM calls through Bun FFI, which the Windows PR job exercises
    against real shortcuts. A PowerShell `Add-Type` helper was rejected: it compiles C# on every launch.
  - A candidate's target is first compared by file name, so a foreign pin's target (possibly on a
    network share) is never resolved on the host's thread.
  - Every candidate is opened read-only; only a shortcut to this launcher that needs the ID is reopened
    for writing, so a foreign read-only or ACL-restricted pin is never a failure.
  - A write counts only on `S_OK`.
  - Failing HRESULTs carry an `HRESULT_XXXXXXXX` code for error tracking.
- **Limits.** Shortcuts to other targets are never touched. That includes pins made from the running
  window before this change, which point at `bun.exe` and stay separate. Failures are reported and
  non-fatal. An unreadable manifest is reported too, and the pins are still stamped.

Removal gate: [[electrobun-compatibility]].

Electrobun's `build.views` owns the browser preload bundle; `build.copy` owns physical resource inclusion.
There is no custom SDK resolver, SDK metadata validator, or Electrobun command runner. App-local Hutch
configuration selects Bun as package manager, retaining the workspace catalog and `bun.lock`.

Hutch owns the generated `.hutch/devkit` projection and download cache. The projection and transient
`.cottontail-tmp` loaders are ignored and excluded from repository source-boundary scans, never edited
or committed. Framework builds prepare it
implicitly; typecheck runs the standard `electrobun prepare` command before TypeScript. Preparation errors
propagate normally, and a fresh machine needs network access. Ordinary install, web-only development/
builds, and unit tests do not prepare the native SDK.

Desktop typechecking consumes the official SDK's `.ts` sources through the same baseUrl-free paths used
by editor tooling; no handwritten API declarations or shadow typecheck config exist. Explicitly approved,
and temporary, desktop alone sets `noImplicitReturns: false` because Electrobun's browser and native SDK
sources fail it (`api/browser/index.ts`, `api/sdks/main/proc/native.ts` in 2.0.8); every other base flag
stays on. The flag cannot be scoped to the SDK files, so it also
stops checking desktop's own source, which passes it today. Its removal gate
([blackboardsh/electrobun#590](https://github.com/blackboardsh/electrobun/pull/590)) lives in
[[electrobun-compatibility]]. The
setting applies to the desktop compilation, including imported workspace source; every other package
retains its separate unchanged strict check, and `skipLibCheck` cannot exclude imported implementation
`.ts`. Post-mortem: through Electrobun 2.0.7 the SDK sources also failed `exactOptionalPropertyTypes`
(Electrobun issue #516) and desktop turned it off; 2.0.8 type-checks under it and the override is gone. The direct-source
approach follows the v2 migration guide and avoids a second declaration-generation pipeline. Canonical
main imports use `electrobun/main`; the preload retains `electrobun/view`, and the RPC schema retains its
`bun`/`webview` keys.

Reference: [official v2 migration](https://framework.blackboard.sh/electrobun/guides/migrating-to-v2/).

Desktop installers ship beside the CLI artifacts for macOS ARM64, macOS x64, Windows x64, Linux x64, and
Linux ARM64. Nightly maps to Electrobun canary and stable maps to stable. Standard formats are DMG on
macOS, a setup-EXE-plus-payload ZIP on Windows, and a setup tar.gz on Linux. The release pipeline
retains the existing `thinkrail-desktop-*` download aliases; its collector selects the exact framework
artifact for the channel and native target. Runtime updating is integrated below; feed
publication remains release-owned and gated by the target policy.

### Signing

Only `THINKRAIL_RELEASE_SIGNING=1` on a native macOS or Windows `canary` or `stable` package enables
JetMinds signing. Ordinary builds, dev and Linux require no credentials. The release workflow supplies
the identity and authentication environment and verifies the artifacts ([[module-ci-release]]).

- **macOS.** `build.mac.bundleMode: "expanded"` ships the runnable app without a self-extractor.
  Hutch writes final version metadata, signs nested code and the app with Developer ID, notarizes and
  staples it before creating the `.app.tar.zst`, then creates, signs, notarizes and staples the DMG.
  Hutch merges the microphone entitlement with its Bun defaults (JIT, unsigned executable memory and
  disabled library validation). No release hook re-signs or modifies the sealed app.
- **Windows.** After branding, Hutch signs and verifies payload PEs (including the extensionless
  `uninstall` helper), wrapper and setup using its Azure Artifact Signing provider. Configuration reads
  `ELECTROBUN_AZURE_SIGNING_ENDPOINT`, `ELECTROBUN_AZURE_SIGNING_ACCOUNT`,
  `ELECTROBUN_AZURE_SIGNING_PROFILE` and `ELECTROBUN_WINDOWS_SIGNING_DLIB` only for these builds.
  The release uses Hutch's signed payload directly, without extracting and repacking it.

Linux uses native WebKitGTK without CEF and declares Ubuntu 24.04+/glibc 2.38 plus `libgtk-3-0`,
`libwebkit2gtk-4.1-0`, `libayatana-appindicator3-1`, and `librsvg2-2`. Desktop notifications also need
`libnotify-bin`: Electrobun shows them by running the `notify-send` it provides, and without it they are
dropped. On NVIDIA Wayland, WebKitGTK's DMA-BUF renderer fails to create GBM buffers (`Failed to create
GBM buffer … Invalid argument`, `X11 Error: GLXBadWindow`) as Electrobun loads and again when the main
window is created, so the window stays blank (white, or solid gray). `entry.ts` imports
`linuxWebKitRenderer.ts` before `deepLinkBootstrap.ts` (which loads `electrobun/main/events`) and before
`index.ts` constructs the splash and main `BrowserWindow`. On import the module calls
`applyLinuxWebKitRendererWorkaround(process.env, process.platform)`, which sets
`WEBKIT_DISABLE_DMABUF_RENDERER` to `"1"` on Linux when that variable is absent, in `process.env` and through
libc `setenv`, because Bun keeps `process.env` writes out of the native environment WebKitGTK reads. A value the user already
exported is preserved, including `"0"` as an explicit opt-out. macOS and Windows environments stay
unchanged. `LIBGL_ALWAYS_SOFTWARE` and `WEBKIT_DISABLE_COMPOSITING_MODE` stay CI-only Xvfb flags and are
never shipped as user configuration. Drop the workaround once a packaged Linux desktop on NVIDIA Wayland
creates its GBM buffers and paints the UI with the variable unset ([[electrobun-compatibility]]).

## Auto-update policy

Desktop updates check after window readiness and on a jittered six-hour schedule, but stop at an available
release. Downloading and installation each require an explicit user action; closing Settings or quitting
normally installs nothing. Same-version and downgrade manifests are ineligible.

Production checks are enabled only in packaged supported stable/canary applications whose stamped release
metadata supplies a nonempty HTTPS updater base URL. That metadata is the sole feed authority, and its address
belongs to a domain we control ([[module-ci-release]] § Desktop updater qualification); development
and standard artifact-test seams expose no updater. Installations stay on their packaged channel, while the UI
calls Electrobun's canary channel **nightly**. Release qualification belongs to [[module-ci-release]].

Electrobun calls and lifecycle state stay behind the desktop `updates` module; controls stay in the web client
and graceful host shutdown stays in server. The frozen optional `__THINKRAIL_NATIVE_UPDATES__` preload bridge
exposes typed state, check/download/install actions, and subscription without importing the desktop SDK into
web code. **Install & Restart** applies the prepared release through the existing quit coordinator; active
agents and PTYs may terminate, with no second confirmation or renderer-preparation handshake. The bridge
also carries the attempt's steps and log and the durable post-relaunch result, which the web presents.
[[submodule-desktop-updates]] owns the attempt and its journal.

Quit coordination preserves its completion action. Electrobun's native updater (2.0.7 and later) asks
the `before-quit` handlers for approval before it arms its replacement helper, so the first `applyUpdate()`
returns on the coordinator's veto with nothing armed, as the TypeScript updater of 2.0.5 did. The update intent waits for the same
idempotent host shutdown, waits for that first SDK call to settle, and then resumes `applyUpdate()` under the
completed guard; ordinary completion still calls only `Utils.quit()`. A failed second handoff reports a
native error and exits instead of leaving a serverless window. SDK replacement rollback is not
application-health or user-data rollback. Existing installations without update code/feed identity require
one manual bootstrap installation.

The swap is a directory rename, and Windows refuses to rename a directory while any live process's current
directory is inside it. Before startup left the bundle (startup step 2), long-lived children inherited `app\bin`:
the JetBrains Central proxy daemon started from a pi `session_start`, editors, MCP servers. Any of them
made the helper's `app → app.previous` rename fail with `AccessDenied` for its whole retry window, roll
back, and relaunch the old build. POSIX renames are unaffected. Children started by a build without this
rule keep the old cwd, so the first update from such a build may still need them ended once. The step is an
Electrobun workaround; its two removal gates live in [[electrobun-compatibility]].

Reference: [pinned updater approval and handoff](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/core/updater.zig#L547-L583).

## Verification

[[module-artifact-tests]] owns expanded-app/first-install smoke, shared host probes, native navigation/
preload verification, and installer isolation. Every native release target must pass both smoke layers;
[[module-browser-e2e]] additionally covers wire-backed behavior against the packaged host. No platform's
native result is inferred from another platform's run. Signed download acceptance requires the private
release checks described in [[module-ci-release]].

## Deferred

Shared/remote backend profiles, profile selection, multi-window routing, Windows/Linux URL-scheme
registration, and CEF. Removing Electrobun workarounds follows [[electrobun-compatibility]]. The update
feed publication described above remains release-owned.
