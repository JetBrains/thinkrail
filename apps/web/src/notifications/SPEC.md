---
id: submodule-web-notifications
type: submodule-design
status: active
title: notifications — out-of-app attention notifications
parent: module-web
depends-on: [submodule-web-store, module-contracts]
references: [remote-access, submodule-server-host, submodule-server-push, submodule-web-panels]
---

## Responsibility

Raise out-of-app notifications when a worktree needs the user while ThinkRail is not focused — an agent
asks a question, finishes, or fails. The module is a **derived consumer** of session-state transitions:
it introduces no new source of truth, only the client-side pieces the store cannot know — window focus,
a collection window, browser permission, format, and the master toggle.

The trigger is a single signal: the **green attention dot lighting up**
(`needsInput !== null || completionUnread` rising from false to true, the same predicate
[[submodule-web-store]] uses). Every reason is covered uniformly — `ask_user_question`, ext-UI dialogs,
and an unread completion (`succeeded` / `failed` / `interrupted`). A user-cancelled run never sets
`completionUnread` on the host, so it never lights the dot and never notifies. Likewise the host holds
`completionUnread` false while an idle chat still runs background commands or subagents, so the edge fires
only once that work ends (the session shows as running meanwhile). The host already
collapses `agent_end` vs `agent_settled` into `completion`, so this module never listens to raw agent
events.

## Pipeline

Producer → queue → consumer, so the decision to notify is deferred to the moment it matters:

- **Observer** (`useAttentionNotifications`, mounted once by [[submodule-web-shell]]): subscribes to the
  store and feeds each rising edge to the engine. The store notifies on every mutation, so the hook
  gates on `sessionStateClock` before rebuilding candidates — streaming deltas never touch attention.
  The rising-edge decision itself is the pure `attentionObserver` (over `detectAttention`): it primes
  silently on the first installed snapshot and on every reconnect (`connectionGeneration` change) so a
  fresh `installSessionStateSnapshot` never storms.
- **Engine** (`attentionNotificationEngine`): a DOM-free queue with one global collection window
  (`ATTENTION_WINDOW_MS`, 1s). Accumulated edges flush as one batch; the latest event per session wins.
- **Consumer** (flush): emits only when every gate passes — master toggle on, channel permission granted,
  window **not** focused, and the session's dot **still lit** (already-answered edges are dropped) for a
  reason other than this window's own *Mark as unread* (`selectCompletionMarkedUnread`, exact completion
  id; while the request is in flight, only the completions that were relightable when it started) — relighting a result by hand never notifies here, though another
  unfocused window of the same owner may still notify on it. One
  surviving session opens its chat (`activateWorkspaceFromRoute`, landing at the latest message); several
  open the search palette (`openSearch` on [[submodule-web-store]]), whose empty state lists every chat
  waiting for the user, so the user picks the one to attend, instead of landing in a window that may not
  show the right chat.
  `formatNotification` keeps the title as the bold **ThinkRail** mark, the worktree as `subtitle`, and the
  reason as `body` (`N worktrees need your attention` for several); a per-session `tag` lets the browser
  replace rather than stack.

## Channels

The consumer emits through a `NotificationChannel` (permission / requestPermission / show) that
`selectNotificationChannel()` picks by capability — suppression, format, queue, and settings stay
channel-agnostic above it:

- **Web** (`webNotifications`): the page Notifications API. It has no subtitle field, so it folds
  `subtitle · body` into one line, and uses the browser permission flow. It also sets the symbol-only
  ThinkRail icon (`/favicon.svg`, the browser-tab/shell-logo artwork), honored by Chrome/Edge/Firefox;
  Safari ignores a page notification's icon and shows its own. On mobile the constructor can throw
  (Android Chrome needs a Service Worker; iOS Safari needs an installed PWA) and is swallowed as a no-op.
- **Desktop** (`desktopNotifications`): the native OS channel via the frozen
  `__THINKRAIL_NATIVE_NOTIFICATIONS__` bridge ([[module-desktop]]), using `subtitle` as a distinct field.
  The OS owns permission, so `permission()` is always `granted` and the in-app preface never shows.
  Electrobun reports clicks on macOS only and the desktop does not subscribe, so a native notification
  carries no click action.

Selection is capability-detection only (the bridge's presence), never a `desktop` branch. Neither
channel uses the service worker: a fully-closed app has no live client and raises nothing through them.
A closed app is reached only by Web Push (below), which the host sends.

## Web Push

A phone's installed PWA hears about a chat while ThinkRail is closed through standard Web Push
([[remote-access]] Decision 10): the host decides when and to whom ([[submodule-server-host]] § Web Push),
and `public/sw.js` shows the push's `{ title, body, route }` and, on a tap, focuses an open window and
moves it to the route, or opens one there (only an app route, as contracts' `isAppRoute` accepts; anything
else opens `/`). The worker never intercepts a fetch. `webPush.ts` is this device's subscription:

- `browserWebPush()` is the browser's push pieces, or null without a secure context, a service worker
  container, `PushManager` or `Notification`.
- `webPushDevice(port, env)` over the host's `push.vapidKey` / `push.subscribe` / `push.unsubscribe` / `push.test` (the
  injected `WebPushPort`): `state()` is `on` only while the browser holds a subscription made with the
  host's current VAPID key ([[submodule-server-push]]: a new host key orphans old subscriptions) and the host
  took it, which `state()` hands over again each time (the host's store is idempotent), so a registration the
  host refused or lost is repaired or shown as off; `denied`
  when notifications are blocked; `subscribe()` asks notification permission first (the user's gesture),
  replaces a subscription made with another key, subscribes with `userVisibleOnly` and hands its
  `toJSON()` to the host; `unsubscribe()` tells the host, then drops the browser's subscription;
  `test()` asks the host to push this browser alone. Each names the browser's own endpoint, because
  browsers of one tailnet login share a device id. `ownPushEndpoint()` is that endpoint for a caller
  outside Settings (Remote control's *Open on my devices* leaves it out).

Settings → Notifications → *Push to this device* drives it ([[submodule-web-panels]]). A push is not
suppressed by window focus: the host waits a few seconds and drops a push whose chat was read or answered
meanwhile.

**OS-dependent (desktop).** The native rendering is the pinned Electrobun 2.0.8 backend, which takes
`title` + `body` + `subtitle` + `silent` and renders per platform: macOS `UNUserNotificationCenter`
(native title/subtitle/body, OS-requested authorization on first show), Windows a `Shell_NotifyIconW` tray
**balloon** (title + body; `subtitle` folds in as an extra line per the SDK — not a Windows Toast), Linux
libnotify/D-Bus (DE-dependent, Wayland caveats, subtitle folded likewise). On macOS the desktop asks the OS
not to present a banner while ThinkRail is the active app ([[module-desktop]]), so focus is checked at two
moments: by the suppression rule below when the notification is dispatched, and by macOS when it is
presented. A notification dispatched for an unfocused window is therefore still dropped when the app is
active at presentation, whether because the user just clicked back in or because the window is minimized. The macOS bundle id comes from
`apps/desktop/electrobun.config.ts` (`identifier: ai.thinkrail.app`, name `ThinkRail`), and macOS supplies
the app icon (the native call has no icon field). The Windows balloon shows Electrobun's generic
application icon. It carries no App User Model ID of its own, so the sender Windows shows follows the
process's ID ([[module-desktop]]); that attribution is unverified. **Limitation:** the bridge exposes no
way to read the OS permission state, so the desktop channel reports `granted` unconditionally; if the user
has denied notifications at the OS level the call is accepted and silently not shown. Querying/handling OS
permission (and click callbacks) is deferred.

## Suppression

One rule: **window focused ⇒ never notify.** If the window holds focus the user is in ThinkRail and sees
the dot regardless of which workspace/chat is open, so no per-chat visibility check is needed.

The focus signal is **channel-aware**: `NotificationChannel.isWindowFocused()` lets each channel use the
best available API. The desktop channel receives OS-level window focus from the native bridge
(`__THINKRAIL_NATIVE_NOTIFICATIONS__.isWindowFocused()`), which correctly reports `true` when DevTools
or other in-window chrome has renderer focus — the native window is still focused at the OS level. The
browser channel falls back to `document.hasFocus()`, which returns `false` in that scenario; this is a
known browser-API limitation that does not affect end users (only developers with DevTools open).

**Platform caveat (Windows):** on Windows, DevTools opens as a separate native window; focusing it fires
`blur` on the main `BrowserWindow`, so `isWindowFocused()` returns `false` — the same limitation as the
browser channel. On macOS, DevTools is docked inside the same native window and the main-window focus is
preserved. Electrobun 2.0.8 exposes only per-window `focus`/`blur` events with no application-level
activation signal, so a cross-window solution requires a future Electrobun API.

## Permission

Permission is requested at the clearest user gesture. The primary, visible path is the Settings panel
(`panels/NotificationsSettings`): turning the toggle on, or clicking **Allow in browser** when permission is
still `default`, calls `Notification.requestPermission()` directly — present-user acquisition that does not
depend on an out-of-focus event (the panel also shows blocked/granted/unsupported status). For a client
that is already enabled, the in-app preface (`NotificationPermissionPrompt`) is the away-path fallback — shown
before the system request only on the first batch that would actually notify (passed suppression and the
toggle), lowering hard-deny risk. "Enable" calls `Notification.requestPermission()`; "Not now" snoozes for 7
days (`notificationPrompt`, browser-local in `localStorage`); a `denied` state never auto-prompts again and
surfaces a manual re-enable hint. Permission is per-browser, so the snooze is client-local, while the master
toggle is host-synced app config and defaults on (notifications still require the browser grant).

## Boundary

- **Owns:** the attention-notification pipeline, the `NotificationChannel` seam, and both channel
  implementations (browser Notifications API + the native desktop bridge wrapper).
- **Public surface (`index.ts` barrel):** `useAttentionNotifications`, `NotificationPermissionPrompt`,
  `selectNotificationChannel`, `NotificationChannel`, `NotificationPermissionState`, `ATTENTION_WINDOW_MS`,
  `browserWebPush`, `ownPushEndpoint`, `webPushDevice`, `WebPushDevice`, `WebPushState`.
- **Allowed deps:** [[submodule-web-store]] (session-state reads, prompt state, `activateWorkspaceFromRoute`
  and `openSearch` actions), `ui` (the preface dialog), [[module-contracts]] (`SessionState` /
  `SessionCompletion` / `NativeNotificationBridge` types; the push wire types and the base64url codec), `@thinkrail/locales` (notification and preface
  strings, resolved when each notification is built), React, Remix Icon.
- **Forbidden:** a second source of truth for attention; raw agent-event listening; any host/`pi` import;
  `transport` (the push port is injected);
  branching on `desktop` (channel choice is capability detection of the native bridge).

The master toggle (`notificationsEnabled`) lives in app config; its Settings panel is
`panels/NotificationsSettings`, not this module. Multi-client is accepted: focus is client-local, so one
agent event may notify in several connected clients independently.
