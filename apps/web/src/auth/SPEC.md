---
id: submodule-web-auth
type: submodule-design
status: active
title: auth — in-app provider login UI
parent: module-web
depends-on: []
references: [submodule-web-store, submodule-web-chat]
tags: [ui, auth]
---

## Responsibility

The client half of in-app provider login: the accumulating client-side **login-state types** and the
**presentational** OAuth dialog that renders them. The dialog is the session-less analogue of
`chat/ExtUiPrompt` — pi's flow, bridged over the wire — but rendered as a modal, because a login runs on
the Welcome screen before any session or chat exists to ask in. (Mirroring the `chat`/ExtUi split, the **frame reducer lives in `store`**,
not here — `auth` stays presentational + types, so nothing here imports `store`.)

## Boundary

- **Owns:**
  - `loginState` — the **types** `LoginState` (+ `LoginInput`/`LoginInputSelect`/`LoginInputPrompt`): the
    client-accumulated state of one login. Its doc pins the accumulation contract the store's reducer
    implements — frames **add**, they don't replace (`url` can be live alongside a paste `prompt`, the
    browser-vs-paste race), `status` goes `active → success/error`. An optional `method` (`oauth` /
    `api_key`) is the route the caller started. `beginLogin` sets it, and also merges it into a
    dialog that earlier frames already created. An optional `target` names the MCP
    server of an MCP sign-in or connection test (`LoginPush.target`). **Types only** (like `chat/types`).
  - `LoginDialog` — **props-driven, no store/transport** (like the chat renderers): renders a `LoginState`
    (an **Open sign-in page** link — a real anchor, so native copy/middle-click work — + **Copy link**;
    never the raw URL text, which can run to hundreds of scope params — a failed clipboard write reveals a
    one-line, selected read-only field instead;
    a device code with a **clickable verification link** that also
    **auto-opens** in a new tab best-effort on arrival; a `select`/`prompt` input — a `select` renders as the
    app's choice cards, its pi terminal phrasing tidied by `loginOptions` (the message loses its trailing
    colon; an option label's trailing `(…)` becomes the card's muted detail line — `(default)` reads
    "Recommended", and pi's terminal jargon `(headless)` is explained in plain words; a prompt's terminal hints become dialog copy — a trailing `(blank for X)` becomes a
    plain "Leave empty for X." sentence (GitHub Copilot's Enterprise-domain step) and "press Enter" reads "choose
    Continue" (Bedrock's credential-chain step)); a `secret`-flagged
    prompt renders **masked** (API keys, issue #97); progress/working spinner — while a sign-in URL is
    live and no required prompt is pending, the spinner reads host copy ("Waiting for you to finish
    signing in…") instead of pi's terminal-oriented progress (loopback ports, callback URLs);
    terminal success/error) and calls back `onReply(value)` / `onCancel()` / `onClose()`. Copy says
    **"Connect"**, not "Sign in" — one dialog serves OAuth and API-key entry alike. An optional `notice`
    slot, which the caller fills, renders under the header except on error. It is how the Anthropic
    extra-usage warning reaches the dialog without `auth` knowing about providers. Themed with token
    utilities only; `@remixicon/react` icons; shadcn `Dialog`/`Button`.
  - `loginOptions` — `loginSelectMessage` / `loginOptionParts` / `loginPromptMessage`: the pure presentation split above;
    `loginOptionParts` takes the caller's translator for the notes it rewrites, while pi's own labels and messages pass
    through in pi's language.
  - `uiOrigin` — `isLoopbackHost` / `uiServedFromLoopback`: whether the UI was opened via a loopback host,
    the dialog's proxy for "the browser runs on the ThinkRail host machine"; `redirectsToLoopback`:
    whether an authorize URL's `redirect_uri` / `callback_url` is an `http:` loopback address.
- **Public surface (barrel `index.ts`):** `LoginDialog`; `LoginState`/`LoginInput*` (types);
  `isLoopbackHost`, which the invite link dialogs in `panels` ask whether another device can open a link.
- **Allowed deps:** `@thinkrail/ui/dialog`, `@thinkrail/ui/button`, `@thinkrail/ui/input` (field chrome) and `@thinkrail/ui/utils` (`cn`); `lib` (`copyText`);
  `@thinkrail/locales/react` (`useT`/`<T>` for the dialog's own copy). (The state types need no imports.)
- **Forbidden:** importing `store`/`transport` (the dialog stays presentational — the **panel** is the
  integration piece, exactly as `chat/ChatView` is for the chat renderers); any `pi`/`server` import.

## Integration (owned by the caller, not here)

- The **store** holds the single `activeLogin: LoginState | null` (flat, session-less), reserves login
  startup synchronously across Providers and MCP before either sends a request, and owns the frame
  reducer (`foldLoginFrame`) — never under a session runtime (that path drops frames pre-session).
  A failed start releases the reservation; a frame may still create the matching dialog before the
  start response. A late response never replaces a different active login.
- The **`provider.login` channel** is routed to `store.applyLoginFrame` in `transport/wireTransport`.
- `panels/ProvidersSettings` (the Providers section of the Settings dialog) is the integration piece: it
  starts a login (`provider.loginStart` with `type` `"oauth"` or `"api_key"` — both auth routes ride the
  same channel, issue #97 — → `store.beginLogin`), mounts `LoginDialog` from `store.activeLogin`,
  wires `onReply`/`onCancel` to `provider.loginReply`/`loginCancel`, and re-fetches `provider.status` when a
  login (or logout) settles; it ignores a login that carries a `target`. That wiring lives once in
  `panels/useProviderAuth`, shared with the onboarding connect surfaces (`ConnectProviderDialog`, the
  wizard's Connect step); exactly one of them mounts the dialog at a time — Settings while it is open.
- `panels/McpSettings` is the second integration piece: `mcp.login` / `mcp.testConnection` return a login id
  whose `provider.login` frames reach only the starting connection; it begins the login with the server as
  `target`, mounts the same `LoginDialog` only for a targeted login, and answers through the same
  `provider.loginReply` / `loginCancel`. The sign-in page still opens only from the dialog's button (the
  desktop shell routes `window.open` to the system browser); the paste field takes the full redirected URL.

## Get right

- **Frames accumulate** — the reducer must not clobber `url` when a paste `prompt` arrives, or vice-versa.
- The dialog is mounted with `key={state.loginId}` so a new login gets fresh local (text/busy) state.
- **Paste fallback, classified conservatively.** pi sends the raced loopback fallback and a *required*
  code prompt (e.g. Anthropic copy-code) identically (`manual_code` → `prompt`), so the dialog infers it:
  a `prompt` is the fallback only when the live URL's `redirect_uri`/`callback_url` is an `http:` loopback
  address. Anything else — an https copy-code redirect, no redirect param, a malformed URL — renders the
  prompt as a normal, visible input with pi's message. This is a presentation heuristic, not proof a
  listener runs (Codex keeps its loopback URL when port 1455 is taken and then needs the paste), so the
  fallback is always one click away and its copy covers both cases: "Sign-in didn't finish? Paste the
  final URL". A remote browser can only finish by pasting (the loopback redirect fails there), so the
  fallback starts **collapsed** on a loopback UI origin (desktop, local dev) and **expanded** on any other;
  an SSH port-forward looks local but still needs it (accepted). Its one-line hint is host copy and
  replaces the prompt's message.
- Device-code **auto-open** is best-effort (a popup blocker may stop the async `window.open`); the clickable
  verification link is the guaranteed fallback, so the flow never dead-ends on a blocked popup.
