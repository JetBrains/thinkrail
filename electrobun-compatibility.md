---
id: electrobun-compatibility
type: architecture-design
status: draft
title: Electrobun compatibility — host adaptations and upgrade removal gates
parent: architecture
references: [module-desktop, submodule-desktop-updates, module-ci-release, module-artifact-tests, module-browser-e2e]
tags: [electrobun, hutch, compatibility]
---

## Responsibility

The upgrade checklist for host code that compensates for a missing Electrobun API, an Electrobun or
Hutch defect, or a packaging constraint. Electrobun owns the native shell and Hutch its build
toolchain. Module specs own detailed rationale; this index records what an upgrade must re-check and
what would let us delete the adaptation. The installed versions come only from `apps/desktop/package.json`
(Electrobun) and the Hutch release that pin pairs with ([[module-desktop]] Build and release), not a second pin here.

## Last re-check

Electrobun 2.0.8 / Hutch 0.31.0 (from 2.0.5 / 0.28.2), every entry, against the installed macOS arm64 SDK
(`~/.hutch/releases/electrobun/2.0.8/macos-arm64/`) and the tagged sources: Electrobun
[`3a618ef`](https://github.com/blackboardsh/electrobun/tree/3a618ef823e6d7755326b8783ca5b9e14b94a209/package) and Hutch [`647ba2d`](https://github.com/blackboardsh/hutch/tree/647ba2d311c28b5d785cbb68aec56c62bd32e595/src). Only the macOS
packaged smoke was run; Windows and Linux outcomes are what the source shows.

**Gates met, workaround removed** (see *Removed*): Windows `hiddenInset` frame controls, macOS title-bar
double-click, explicit navigation rules, preload link-click routing, desktop `exactOptionalPropertyTypes`.

**Source evidence only, packaged check still pending:**

- *Windows frame.* The Windows smoke's window-controls probe proves the HTML button's RPC and the
  `maximized` state only. On a packaged Windows build, check that a maximized window leaves the taskbar
  visible, Alt+Space opens the system menu, and a header double-click maximizes.
- *macOS title-bar double-click.* No real pointer input was sent. On a packaged macOS build, double-click
  the header (it follows *System Settings › Desktop & Dock › Double-click a window's title bar*) and the
  action cluster (nothing happens).
- *Link-click routing on Windows and Linux.* The `desktop-windows` and `desktop-shard` smoke jobs run the
  `_blank` probe.
- *macOS banners while active.* **Not verified on a packaged build.** In source, only an explicit
  `showWhenFocused: false` suppresses foreground presentation: the SDK turns an omitted option into `true`
  (`api/sdks/main/core/notificationOptions.ts`, `options.showWhenFocused ?? true`), and the native handler
  presents a banner whenever the stored flag is true
  ([`willPresentNotification`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/native/macos/notifications.h#L152-L162)). Dropping the
  explicit `false` therefore brings active-app banners back. The option is type-checked against the SDK's
  `NotificationOptions`. To verify, on a packaged macOS build let a session finish in the background:
  ThinkRail frontmost with its window minimized shows no banner, another app frontmost shows one.

**Changed:** *preload new-window routing* is narrowed to `window.open` (below).

**Gate met in source, removal pending:** System32-first `PATH` (below).

**Retained**, with the evidence:

- *History API route reporting*: `package/src/preload/events.ts` is unchanged since 2.0.5; it reports
  `popstate` and `hashchange` only.
- *Preload passed as source text*: the Linux wrapper still injects the preload string as code
  ([`addPreloadScriptToWebView`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/native/linux/nativeWrapper.cpp#L3469-L3471)), where
  the macOS wrapper reads a `views://` preload from disk.
- *Linux window shown after attach*: still `gtk_widget_show_all` + `gtk_window_present` before the webview
  is attached, no `gtk_widget_grab_focus`, and no focus call on `BrowserView` (#142 open).
- *Linux DMA-BUF renderer* and *Linux paste and drop of files*: depend on the system WebKitGTK and GPU
  stack, not on Electrobun; not re-run.
- *Menu commands and Command-Q*: `applicationMenuClicked` still carries `id`, `action` and `data` only.
- *Linux clipboard reads*: `clipboardReadImage` and `clipboardAvailableFormats` still `dispatch_sync_main`
  into `gtk_clipboard_wait_*`, and `proc/native.ts` keeps its "We should free it" note.
- *Static agent mockups*: first half met in source on every renderer, second half not. macOS checks
  `frameInfo.isMainFrame` (2.0.6), and WebKitGTK requires a per-view token handed to the top document
  only (2.0.7). On WebView2 the bridges are host objects registered with
  [`AddHostObjectToScript`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/native/win/nativeWrapper.cpp#L3960-L3962), which
  [WebView2 documents](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2) as applying "only to the top-level document and not to frames"; Electrobun
  registers nothing per frame (no `ICoreWebView2Frame`, no `FrameCreated` handler) and no
  `WebMessageReceived` handler, so a subframe's `chrome.webview.postMessage` reaches nothing. No scripted
  subframe probe was run against a packaged Windows build. The internal dispatcher still runs
  `webviewTagExecuteJavascript` in any view id it is given, with no check that the caller owns it.
- *Windows identity*: Hutch writes no VERSIONINFO, `setWindowIcon` is still a stub on Windows and nothing
  sends `WM_SETICON`, and no AppUserModelID is set (#514 open).
- *Async shutdown* and *resumed `applyUpdate()`*: the updater moved into the native core (2.0.7), but the
  apply still asks the synchronous `before-quit` handlers once and a veto cancels it without arming the
  helper ([`approveApply`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/core/updater.zig#L175-L187)).
- *Cold-launch `open-url`*: the URL handler emits straight into the event emitter; nothing buffers.
- *Leaving the bundle directory*: `Paths.ts`, `BuildConfig.ts` and `Utils.ts` still read
  `../Resources/*` against cwd, and the launcher still starts the main process with cwd in the bundle.
  The native updater now finds its directories from the executable path, with cwd as the fallback.
- *Child Bun processes in `preBuild`*: Hutch runs hooks under Bun by default, but
  [`useCottontailScripts`](https://github.com/blackboardsh/hutch/blob/647ba2d311c28b5d785cbb68aec56c62bd32e595/src/runtime_resolver.zig#L286-L296)
  still switches them to Cottontail on `HUTCH_RUNTIME=cottontail`, `DASH_COTTONTAIL`, `COTTONTAIL_BINARY`
  or `DASH_USE_LOCAL_COTTONTAIL`.
- *Desktop `noImplicitReturns`*: `api/browser/index.ts(178)` and `api/sdks/main/proc/native.ts(3462)` fail
  it (#590 open).
- *Untyped `build.bun`*: `ElectrobunConfig` types `entrypoint` and bundler options there, not `version`.
- *Linux tarball repack*: still
  [`tar -czf … -C staging .`](https://github.com/blackboardsh/hutch/blob/647ba2d311c28b5d785cbb68aec56c62bd32e595/src/electrobun.zig#L3807-L3808) (hutch#7 open).
- *Retried toolchain download*: Hutch retries the core download three times, but the npm bootstrap's own
  download of Hutch (`bin/resolve-hutch.cjs`) does not retry.
- *macOS signing*: the default bundle is still self-extracting, with metadata written after `postBuild`.
- *Linux desktop relaunch*: a CI-log gate; not re-checked here.

**Added:** *updater configuration failure is survivable* (below). `getLocalInfo()` now throws when the
native updater cannot be configured, which the Windows desktop smoke hit on the upgrade PR.

**Accepted gaps:** all five native identity gaps are still present. Notification-click callbacks now exist
on macOS (`notification-clicked`, 2.0.8); the desktop does not use them yet.

**Upstream defaults decided by the user on this upgrade:** the update download shows no percentage and no
preparing step (accepted; the controller's percent path stays dormant), macOS delivers the first click in an
inactive window to the page (accepted; no switch exists), and macOS banners while the app is active are
turned off again (`showWhenFocused: false`).

## Upgrade contract

Every Electrobun upgrade checks each entry against the **installed SDK and Hutch toolchain**, not only
release notes or an upstream issue's status. The upgrade's verification summary names the adaptations
removed, retained with evidence, or changed, and the affected tests run. A new workaround adds an entry
here and rationale in its owning spec; its removal deletes both the workaround and its entry. A
regression test that guards an adaptation stays when the adaptation goes if it still states the
product contract (it then guards upstream's behavior instead). The step-by-step upgrade procedure
lives in the repo skill `.agents/skills/upgrading-core-dependencies` (`playbooks/electrobun.md`); this registry
stays the list of what it re-checks.

## Window and shell

- **Preload `window.open` routing.** Owner [[module-desktop]], `externalNavigation.ts`, `preload.ts`.
  WebKitGTK sends `window.open` to its `create` signal, which Electrobun 2.0.8 does not connect (it handles
  [`decide-policy`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/native/linux/nativeWrapper.cpp#L3641-L3654) only), so a script-opened
  external URL is dropped without a report. The preload therefore turns `window.open` of an external URL
  into a same-window navigation, which the rules cancel and report. It does so on every platform, so
  script opens keep one path and the preload has no platform branch. **Removal gate:** WebKitGTK reports
  `window.open` requests, as WebKit on macOS (`createWebViewWithConfiguration`) and WebView2
  (`NewWindowRequested`) do in 2.0.8. Verify the artifact smoke's `window.open` probe on Linux.
- **History API route reporting.** Owner [[module-desktop]], `preload.ts`. **Removal gate:** native
  navigation events observe `pushState` / `replaceState` and hash navigation. Verify route persistence.
- **Preload passed as source text.** Owner [[module-desktop]], `index.ts`. **Removal gate:** a
  `views://` preload URL loads as a script on Linux (Electrobun 1.18.1 injected it as code). Verify the
  Linux packaged preload smoke.
- **Linux main window shown after its webview attaches.** Owner [[module-desktop]], `webviewFocus.ts`.
  Electrobun (2.0.5 through 2.0.8) shows the window (`gtk_widget_show_all` + `gtk_window_present`) before attaching the
  WebKitWebView and has no `gtk_widget_grab_focus`. On a real display (WebKitGTK 2.52.6, i3, 2026-11-20)
  the window opened with `document.hasFocus()=false` and the first ↓ never reached the page, while
  MiniBrowser on the same host got every key. Created hidden and shown after attach, it opened with
  `hasFocus=true` and every key arrived. There is no webview focus API yet
  ([electrobun#142](https://github.com/blackboardsh/electrobun/issues/142), open on 2026-11-20), so focus
  lost mid-session is not restored. **Removal gate:** Electrobun focuses the webview when it attaches it,
  or #142 ships a webview focus call. Verify on a Linux display, without the helper, that a fresh window
  reports `hasFocus=true` and the first key (xdotool ↓) reaches the page; `webviewFocus.test.ts` goes with
  the helper.
- **Linux WebKit DMA-BUF renderer.** Owner [[module-desktop]], `linuxWebKitRenderer.ts`, `entry.ts`.
  On NVIDIA Wayland, WebKitGTK's DMA-BUF renderer fails to create GBM buffers (`Failed to create GBM
  buffer … Invalid argument`, `X11 Error: GLXBadWindow`) as Electrobun loads and again when the main
  window is created, so the window stays blank (white, or solid gray). `entry.ts` imports this module
  before `deepLinkBootstrap.ts`, which loads `electrobun/main/events`. On import the module sets
  `WEBKIT_DISABLE_DMABUF_RENDERER=1` when the variable is absent, in `process.env` and through libc
  `setenv` (Bun does not forward `process.env` writes to the native environment). A value the user already exported,
  including `0`, is preserved. `LIBGL_ALWAYS_SOFTWARE` and `WEBKIT_DISABLE_COMPOSITING_MODE` stay
  CI-only Xvfb flags. **Removal gate:** drop it once a packaged Linux desktop on NVIDIA Wayland creates
  its GBM buffers and paints the UI with the variable unset. Verify `linuxWebKitRenderer.test.ts` and
  `buildConfig.test.ts` (entry order).
- **Edge-triggered menu commands and Command-Q key state.** Owner [[module-desktop]], `repeatGate.ts`,
  `quitShortcut.ts`, `keyState.ts`. **Removal gate:** menu actions carry a key-repeat flag and their
  trigger (key or pointer). Verify `repeatGate.test.ts`, `quitShortcut.test.ts`, `keyState.test.ts`.

- **Linux paste and drop of files (WebKitGTK, CVE-2025-13947).** Owners [[module-desktop]]
  (`nativeClipboard.ts`, `clipboardBridge.ts`, preload, `readClipboard` RPC) and [[submodule-web-chat]]
  (`attachmentPasteDropHandlers`). WebKitGTK ≥ 2.50.3 empties pasted and dropped files, so a Linux paste
  without files reads the system clipboard natively, and a drop that arrives emptied only explains itself.
  **Removal gate:** the system WebKitGTK hands pasted files to the page (the paste fix ships in WebKitGTK
  2.54) — then drop the bridge, its RPC and the helpers; a drop fix (not merged upstream yet) retires the
  drop notice. Verify with a file-manager copy and a screenshot paste into the composer on the packaged
  Linux app.
- **Electrobun's Linux clipboard reads block the host and leak.** Owner [[module-desktop]]
  (`nativeClipboard.ts`, *Native clipboard*). In 2.0.8 `Utils.clipboardAvailableFormats/ReadText/ReadImage`
  are synchronous FFI calls that `dispatch_sync_main` onto GTK while the Bun thread, which runs the
  in-process host, waits — up to GTK's ~30 s selection timeout per wait when the clipboard owner hangs;
  `clipboardReadImage` decodes and re-encodes the image inside that wait, returns a `malloc`'d PNG that
  `proc/native.ts` copies and never frees (one leak per image paste), and there is no `text/uri-list` read.
  So the desktop reads through `wl-paste` / `xclip` first (asynchronous, killed at a timeout) and calls
  Electrobun only when no helper runs. **Removal gate:** Electrobun offers an asynchronous (or off-main)
  clipboard read that frees its buffer, a URI-list or arbitrary-target read, and a target listing — then
  read through it and drop the helpers; until then a GTK main-thread wait the host does not block on (no
  `dispatch_sync` from the Bun thread) at least lets the fallback stay. Verify against the installed
  `api/sdks/main/proc/native.ts` (`clipboardReadImage`'s "We should free it" note) and its native wrapper.
- **Static agent mockups inside the desktop window.** Owner [[module-resource-renderers]] (the
  interactive-HTML rule), `apps/web/src/shell/nativeBridges.ts` + `AppResourceHost.tsx`. Electrobun 2.0.5
  registered its WebKit message handlers (`bunBridge`, `internalBridge`) for every frame, and the internal RPC
  dispatcher runs `webviewTagExecuteJavascript` in a view id the caller supplies, so any script in a subframe
  — even an opaque `sandbox="allow-scripts"` one — reached native code and the trusted page; the web app
  therefore registers no interactive-HTML globs when its page has a native message bridge. Since 2.0.6
  (macOS) and 2.0.7 (WebKitGTK) the WebKit handlers answer only the main frame, and WebView2's
  `AddHostObjectToScript` scopes the bridges to the top-level document by its documented contract. The
  dispatcher is unchanged in 2.0.8, so the rule stays: frame scoping is the only barrier, and one renderer
  regression would hand a mockup the trusted page. On Windows, the presence of `chrome.webview` in a
  subframe is not bridge access; probe `chrome.webview.hostObjects.internalBridge` instead. **Removal gate:**
  native message handlers answer only the main frame and the internal dispatcher rejects target views its
  caller does not own, on WebKit (macOS, Linux) and WebView2. Verify `nativeBridges.test.ts` and a scripted
  subframe probe against the packaged app.

- **Sandboxed remote host surfaces.** Owner [[module-desktop]] (§ Hosts and surfaces), `surfaces.ts`,
  `surfaceSeed.ts`, preload. For the same reason as the static mockups above — the
  internal dispatcher runs `webviewTagExecuteJavascript` in any view id its caller names — a remote
  host's `<electrobun-webview>` surface is `sandbox`ed, so no frame of it reaches native code or another
  view. Its RPC therefore rides its view's `host-message` events one way and `executeJavascript` the other,
  and it has no drag regions (its header neither moves nor zooms the window). Verified on macOS 2026-12-09 with a probe
  app on Electrobun 2.0.5, not yet re-run on 2.0.8: a sandboxed nested view has neither bridge in any frame, still runs the custom
  preload, and its host messages reach Bun and the host page attributed to it. **Removal gate:** the
  internal dispatcher rejects target views its caller does not own and native handlers answer only the main
  frame, on WebKit (macOS, Linux) and WebView2 — then remote surfaces may be full views with Electrobun's
  RPC and drag regions, and the host-message transport goes. Verify a scripted subframe and a remote
  surface calling `webviewTagExecuteJavascript` on the shell's view against the packaged app.
- **Animation frames in a hidden window.** Owner [[module-desktop]], `hiddenWindow.ts`. The artifact smoke
  and the desktop e2e run the app with `THINKRAIL_DESKTOP_HIDDEN=1`. `<electrobun-webview>` creates its
  native view from `requestAnimationFrame`, which a hidden window never runs, so the host surface was never
  made and the app never became ready. In that mode only, the shell preload runs frames on a timer.
  **Removal gate:** `<electrobun-webview>` creates its view without an animation frame. Verify the desktop
  smoke with the helper removed.
- **A surface's size.** Owner [[submodule-web-host-shell]], `SurfaceFrame.tsx`. Electrobun adds an unlayered
  `electrobun-webview { width: 800px; height: 300px }` to the page's head, first so that app styles win. Tailwind's
  utilities are in a cascade layer, and an unlayered rule beats every layer, so a surface covered only
  800x300 of its window. The tag's `size-full!` is important for that reason alone. **Removal gate:** the default
  size is in a cascade layer, or gone. Verify the "fills the window" case of
  `e2e/host-shell.spec.ts` against the rule the new SDK injects (`api/preload/webviewTag.ts`).
- **A surface resized while hidden (Linux).** Owner [[submodule-web-host-shell]], `SurfaceFrame.tsx`. On Linux a
  hidden view's new size never reaches its page, and asking again for the same size after it is shown changes
  nothing. So after the first server was added, the Hosts column appeared and this computer's page stayed as wide as
  the window, its right side cut off. A view whose area changed while hidden is made one pixel shorter for 100 ms
  once shown, which is a real size change. Seen and fixed in the real app on Debian 13 (Electrobun 2.0.8).
  **Removal gate:** a view resized while hidden has its new size when shown. Verify in the Linux app: add a
  first server, then go back to this computer.
- **The shell page's `viewsRoot`.** Owner [[module-desktop]], `index.ts`. Electrobun 2.0.5 resolves
  `views://` against the process cwd, which startup leaves for the user's home (§ Leaving the bundle
  directory), so the shell window passes `viewsRoot: PATHS.VIEWS_FOLDER`; without it `views://web/shell.html`
  never loads (verified with the same probe app on 2.0.5). **Removal gate:** `views://` resolves against the app
  bundle whatever the cwd. Verify a packaged shell window with the option removed.

## Windows identity

- **Executable icon groups and VERSIONINFO.** Owner [[module-desktop]], `postBuild.ts`,
  `windowsExecutableIdentity.ts`. **Removal gate:** Hutch writes the executable identity and replaces
  the main process's icon groups. Verify `windowsExecutableIdentity.test.ts` and artifact resource checks.
- **Window icon.** Owner [[module-desktop]], `windowsWindowIcon.ts`. **Removal gate:** Electrobun sets
  and refreshes a window icon on Windows. Verify `windowsWindowIcon.test.ts` and the Windows real-window test.
- **Taskbar AppUserModelID.** Owner [[module-desktop]], `windowsTaskbarIdentity.ts`. **Removal gate:**
  Electrobun gives its process and shortcuts a shared AppUserModelID
  ([electrobun#514](https://github.com/blackboardsh/electrobun/issues/514)). Verify
  `windowsTaskbarIdentity.test.ts` and the Windows real-shortcut test.

## Lifecycle and updates

- **Async shutdown behind the synchronous `before-quit`.** Owner [[module-desktop]],
  `updates/quitCoordinator.ts`. **Removal gate:** `before-quit` awaits an asynchronous handler. Verify
  `quitCoordinator.test.ts` and the startup/quit smoke.
- **Updater configuration failure is survivable and names its cause.** Owner
  [[submodule-desktop-updates]], `electrobunAdapter.ts`. Since 2.0.7 `Updater.getLocalInfo()` configures the
  native updater and throws a cause-free error when the core refuses
  ([`loadConfigForRuntime`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/core/updater_protocol.zig#L752-L819)): an install outside
  `<data root>/<identifier>/<channel>/app`, a data root reached through a symlink, a missing home, an invalid
  feed URL. The adapter catches it, disables updates for the run and reads the reason from the core's private
  `electrobun_core_last_error` symbol. **Removal gates:** the fallback goes when `getLocalInfo()` returns
  local metadata without configuring the updater, or cannot fail for a runnable app; the FFI read goes when
  the SDK's error carries the core's reason. Until then, re-check the symbol's name and signature on every
  bump. Verify `startup.test.ts` (the broken-updater case) and a launch with `HOME` unset. The Windows
  desktop smoke always takes this path: its copy of the app runs from the runner's 8.3 temp path
  (`C:\Users\RUNNER~1\…`) and the core answers `UpdaterRuntimePathMismatch`, because the directory the SDK
  derives from `process.execPath` does not match the core's own executable directory. So that job proves
  the fallback, never a configured updater; whether an installed Windows build configures is part of
  updater qualification.
- **Resumed `applyUpdate()` after the quit veto.** Owner [[submodule-desktop-updates]],
  `quitCoordinator.ts`. The native updater asks the `before-quit` handlers for approval and a veto cancels
  the apply. **Removal gate:** the first `applyUpdate()` arms its replacement helper despite
  the `before-quit` veto. Verify `quitCoordinator.test.ts`, `installJourney.test.ts` and updater
  qualification.
- **Cold-launch `open-url` listener before the SDK.** Owner [[module-desktop]], `entry.ts`,
  `deepLinkBootstrap.ts`. `open-url` has no replay, and `electrobun/main` installs the native URL handler
  that delivers a cold-launch link while it loads, so `entry.ts` imports the bootstrap's listener before
  `index.ts` loads `electrobun/main`. The DMA-BUF workaround is imported ahead of the bootstrap.
  **Removal gate:** Electrobun replays or buffers `open-url` for a listener added after startup. Verify
  `buildConfig.test.ts` (entry order), `deepLinkBootstrap.test.ts` and a cold launch from a
  `thinkrail://` link.
- **Leaving the bundle directory at startup.** Owner [[module-desktop]], `index.ts`. **Removal gates:**
  the read-before-`chdir` ordering goes once Electrobun resolves resources from the executable path
  (2.0.8 does so for the updater only, not for `PATHS`, `BuildConfig` or `Utils.paths`);
  the `chdir` goes once its launcher starts the main process outside the replaceable bundle. Verify a
  Windows update with long-lived children.

## Build and typing

- **Desktop `noImplicitReturns` off.** Owner [[module-desktop]], `apps/desktop/tsconfig.json`.
  **Removal gate:** an Electrobun release ships
  [electrobun#590](https://github.com/blackboardsh/electrobun/pull/590). Verify desktop typecheck.
- **Untyped `build.bun` block.** Owner [[module-desktop]], `electrobun.config.ts`. **Removal gate:**
  `ElectrobunConfig` types `build.bun.version`. Verify `buildConfig.test.ts`.
- **Child Bun processes in `preBuild`.** Owner [[module-desktop]], `preBuild.ts`. Hutch has run hooks
  under Bun by default since 0.28.2, but an environment that sets `HUTCH_RUNTIME=cottontail`,
  `DASH_COTTONTAIL`, `COTTONTAIL_BINARY` or `DASH_USE_LOCAL_COTTONTAIL` still runs them under Cottontail,
  which cannot evaluate the pi graph the build-support manifest loads. The child Bun processes keep the
  hook correct under either runtime. **Removal gate:** Hutch runs hooks under Bun unconditionally, or the
  build path pins `HUTCH_RUNTIME=bun` for every `electrobun` invocation. Verify the desktop build and
  artifact smoke.

## CI and release

- **Linux first-install tarball repack.** Owner [[module-ci-release]], `build-binary` `resolve-desktop`.
  Hutch's `createLinuxInstaller` runs `tar -czf … -C staging .`, so the archive has a runner-owned `./`
  entry ([hutch#7](https://github.com/blackboardsh/hutch/issues/7)). **Removal gate:** Hutch archives
  the installer's members by name, owned `0:0`; verify with
  `tar --numeric-owner -tvzf` on the raw `apps/desktop/artifacts` tarball, then delete the repack. The
  `releaseArtifacts.test.ts` no-`./`/root-owner assertion stays as the contract.
- **System32-first `PATH` on Windows packaging.** Owner [[module-ci-release]], `build-binary`.
  **Removal gate:** Hutch invokes Windows bsdtar by absolute path. **Gate met in source:** Hutch 0.31.0
  resolves [`%SystemRoot%\System32\tar.exe`](https://github.com/blackboardsh/hutch/blob/647ba2d311c28b5d785cbb68aec56c62bd32e595/src/toolchain_store.zig#L610-L620) for every tar it
  runs, and so does the npm bootstrap. Removal is pending a Windows channel packaging run without the
  `PATH` prefix: only the release matrix packages a channel build on Windows, so PR CI cannot
  confirm it. Verify `releaseArtifacts.test.ts` ("System32 tar ahead of Git tar") and Windows packaging.
- **Retried toolchain download.** Owner [[module-ci-release]], `.github/scripts/prepare-electrobun.sh`.
  **Removal gate:** `electrobun prepare` retries dropped release downloads itself, including the npm
  bootstrap's download of Hutch. Verify
  `releaseArtifacts.test.ts` (retry assertion).
- **macOS microphone usage text.** Owner [[module-desktop]], `postBuild.ts`. Native release signing
  uses `build.mac.bundleMode: "expanded"` and no longer needs a separate signing pass on the archive.
  Hutch 0.31.0 [writes the entitlement value verbatim](https://github.com/blackboardsh/hutch/blob/647ba2d311c28b5d785cbb68aec56c62bd32e595/src/electrobun.zig#L2811-L2817)
  and [derives the prompt from it](https://github.com/blackboardsh/hutch/blob/647ba2d311c28b5d785cbb68aec56c62bd32e595/src/electrobun.zig#L9680-L9698).
  Keep boolean `true` and replace the generic usage text before signing. **Removal gate:** Hutch can
  emit a custom `NSMicrophoneUsageDescription` separately from the boolean audio-input entitlement.
  Verify the prompt in the dev and release plists and the signed entitlement on both app and Bun.
- **One relaunch of a Linux desktop that never gets ready.** Owner [[module-browser-e2e]], `e2e/run-desktop.ts`.
  Under Xvfb the native wrapper's first `XOpenDisplay` (global-shortcut thread) once never returned:
  no `GlobalShortcut: X11 display opened`, `GlobalShortcut event loop failed to initialize` after 1 s,
  no `GTK EVENT LOOP STARTED`, so `dom-ready` never wrote the ready file. If the process is alive at the
  30 s ready timeout, the runner warns with whether `xdpyinfo` still reaches the display, kills the
  launcher's whole process tree (the Bun host is its child, which a launcher `SIGKILL` leaves running) and
  launches once more; a second miss kills that tree too. **Removal gate:** the `desktop host started but never became ready` warning
  stays out of CI logs for a month, or the warning shows the cause (the display did not answer: an Xvfb
  fault, fixed in the virtual-display step instead).

## Removed

- **Windows `hiddenInset` frame controls** (`windowsFrame.ts`). Electrobun 2.0.8 creates the window with
  [`WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/native/win/nativeWrapper.cpp#L13377-L13384)
  and clips a maximized window to the work area (electrobun#558). Source evidence; the packaged check is
  listed under *Last re-check*.
- **macOS title-bar double-click** (`titleBarDoubleClick.ts`, its preload listener, RPC message and smoke
  probe). Electrobun 2.0.8 applies `AppleActionOnDoubleClick` to drag-region double-clicks
  ([`window_input.h`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/native/macos/window_input.h#L28-L52), electrobun#561). Source
  evidence; the packaged check is listed under *Last re-check*. The old probe dispatched a synthetic DOM
  `dblclick`, which does not reach the native action, so it could not stay as the contract.
- **Explicit navigation rules** (`webview.setNavigationRules` after window creation). The `navigationRules`
  constructor option reaches native code in 2.0.8, before the first load
  ([`createWebview`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/sdks/main/proc/native.ts#L2016-L2055)). `externalNavigation.test.ts`
  and the artifact navigation smoke stay as the contract. Survivor: `surfaces.ts` still calls it for each
  host surface when it binds the view, because the `<electrobun-webview>` tag creates that view.
- **Preload link-click routing** (the click and auxclick half of `installExternalLinkRouting`). Electrobun
  2.0.8 reports and cancels `_blank` link navigations on WebKitGTK
  ([`NEW_WINDOW_ACTION`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/native/linux/nativeWrapper.cpp#L3644-L3654)) and new-window
  requests on WebView2
  ([`NewWindowRequested`](https://github.com/blackboardsh/electrobun/blob/3a618ef823e6d7755326b8783ca5b9e14b94a209/package/src/native/win/nativeWrapper.cpp#L7960-L7980)). The artifact smoke's
  link and `_blank` probes stay as the contract on all three platforms.
- **Desktop `exactOptionalPropertyTypes` off.** The 2.0.8 SDK sources type-check under it (electrobun#516).
- **Windows preload socket-port stripping** (Electrobun 2.0.1 bound a shared fixed port). Gone in 2.0.5,
  which binds `SO_EXCLUSIVEADDRUSE` and injects the bound port ([[module-desktop]]).

## Not temporary workarounds

No custom SDK resolver, metadata validator or command runner; the web-owned title bar; Linux without an
application menu; unsupported DevTools focus; native notifications without a click action (Electrobun 2.0.8
has click callbacks on macOS only, and the desktop does not use them); no macOS banner while ThinkRail is the
active app (`showWhenFocused: false`, against 2.0.8's default); and `thinkrail://` links
only on macOS (`app.urlSchemes` registers nothing on Windows or Linux) are deliberate choices or accepted
gaps in [[module-desktop]]. An Electrobun upgrade does not remove them silently.

These native identity gaps, present in Electrobun 2.0.8 / Hutch 0.31.0, are accepted rather than
worked around; an upgrade that closes one drops it from this list:

- **Linux window icon.** Electrobun resolves its automatic window icon, `Resources/appIcon.png`,
  against the process cwd, which is never the bundle root, so windows carry a generic icon.
- **Linux notification sender.** Electrobun runs `notify-send` without an app name, icon or
  desktop-entry hint, so notifications come from "notify-send" with a generic icon.
- **Linux menu category.** Hutch's `.desktop` template hardcodes `Categories=Utility;`.
- **Windows Installed-apps publisher.** Electrobun's `Uninstall` registry entry has no `Publisher`.
- **Windows setup file properties.** Hutch writes no VERSIONINFO and builds the setup executable in
  its release step, after `postBuild` has branded the other executables.
