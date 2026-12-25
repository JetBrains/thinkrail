---
id: submodule-cli-attach
type: submodule-design
status: draft
title: attach — a terminal client for a host's chats
parent: module-cli
depends-on: [module-contracts, module-channel, submodule-channel-link]
references: [remote-access, submodule-server-host, submodule-server-people, module-ext-ask-user-question]
tags: [remote]
---

## Responsibility

`thinkrail attach` drives a host's chats from a terminal ([[remote-access]]: one more client of the
same host, over the same wire as the browser). It lists projects → workspaces → chats with their state,
attaches to a chat — its transcript, a composer that prompts or steers, the `ask_user_question` card —
and detaches on Ctrl+C while the chat keeps running on the host. It renders what the host reports and
keeps no domain state of its own.

## Boundary

- **Public surface (`index.ts`):** `runAttach(argv, io?)`, `AttachIo`, `attachDir()`.
- **Files:** `args.ts` (pure `parseAttachArgs`, `ATTACH_USAGE`), `store.ts` (device key and paired
  hosts), `pair.ts` (pairing through a link, its names and refusals), `wire.ts` (the wire client),
  `connect.ts` (the two connections), `clean.ts` (host text made safe to print), `model.ts` (pure state and reducers), `render.ts` (pure lines and
  list items), `controller.ts` (the client without a terminal), `tui.ts` (the `@earendil-works/pi-tui`
  binding), `run.ts` (the subcommand).
- **Allowed deps:** `@thinkrail/contracts` (wire types, method and channel names, access constants),
  `@thinkrail/channel` (stream framing) and `@thinkrail/channel/link` (`pairDevice`, `openHostLink`),
  `@thinkrail/server`'s `dataDir` and `storedOwnerToken`, `@thinkrail/shared/version` and `/secretFile`,
  the launcher's `../args` (flag values, `localOriginOf`) and `../claimLink` (`runningServe`, `ownerRequest`),
  `@earendil-works/pi-tui`, Bun and `node:` globals.
- **Forbidden:** server internals; `@earendil-works/pi-coding-agent`; the ask-user-question packages (the
  card reads the call's arguments and builds the answer shape from the wire, defensively); recomputing
  what the host reports.

## Connections

- **Local** (no `<host>`): the data dir's owner token (`storedOwnerToken`) on `/ws?owner=`, at `--url`,
  else the running `thinkrail serve` (`serve.json`), else `http://127.0.0.1:24242`. The token opens
  everything on this machine, so it only ever goes to a loopback address (`isLoopbackUrl`): another `--url`
  is refused with a pointer to `--pair`, an https host is reached at loopback with TLS checked against
  the name its certificate holds, no redirect is followed and no `HTTP_PROXY` is used. A `whoami` with the token as a bearer first proves the host is reachable and
  takes this data dir's token, so a wrong port fails with a sentence, not a retry loop.
- **One release.** A client and a host work together only at the same version and protocol
  ([[remote-access]] Decision 9); a host that sends no version
  runs from source and counts as `0.0.0-dev`, a source CLI's own version. Each welcome is checked before anything is sent or replayed: another
  release ends the client with which one to update and exit code 1, also when the host was replaced while
  the client was reconnecting. When the protocols differ, the message gives both and names the side with the
  lower one; with equal protocols it gives the versions only.
- **Paired** (`<host>`: a saved name from `hosts.json`, else a host id or origin, else a host name only one
  saved host has; one that several share names none of them): `openHostLink` with the
  pins from pairing and the CLI's release, then one `wire` stream per connection, its head the `/ws`
  path and query. The link reconnects the channel; a stopped link (refused or revoked, other keys, other
  release) closes the wire for good, which ends the client with what to do and exit code 1.
- **The wire client** speaks the web transport's protocol (`?client=` / `?protocol=`, id-correlated
  requests, batched `{ ack }` for every reply, `{ resume }` then the replay of every unanswered request on
  each welcome), so a request in flight across a reconnect is answered once. It reconnects with doubling
  waits (0.5 s to 10 s) until a connection ends `final`.
- **A request over `WS_MAX_FRAME_BYTES`** is refused with `FRAME_TOO_LARGE` before it is queued: a host drops
  the connection on such a frame, and the replay would drop every next one.
- **A frozen connection** ends by itself in 20 to 25 s (`LIVENESS`, both connections): a ping every 5 s, dead
  when its answer, or the opening of the socket, is missing for 20 s; other messages from the host do not count, as they do not show that what the
  client sends arrives. The local one uses WebSocket pings, the
  paired one the channel's. The next connection then replays what is unanswered. The limit is not shorter
  because a WebSocket's pong waits behind the message being received: on a slow line a large transcript
  must fit in it.
- **A request without an answer in 60 s** fails as `WireTimeoutError`. `reached` tells whether it ever went
  out: such a message may still run on the host, and the composer says so instead of just giving it back.

## Device and pairing

- `<dataDir>/attach/device.json` (0600 in a 0700 directory, written through `writeSecretFile`) holds the device's
  Ed25519 key (PKCS#8) and the X25519 secret its channel key is rebuilt from (`channelKeysFrom`), made on
  first use. `hosts.json` (0600) holds each paired host's origin, id, name, fingerprint, pins and a local
  name (the host name's slug, numbered on a clash; re-pairing a host replaces its entry, but an entry pinned
  to another key is never replaced).
- `--pair <link>` takes a claim or invite link and pairs through `pairDevice`. Every claim and invite link
  carries the host key's fingerprint in its fragment (`fp`, base64url SHA-256 of the raw key,
  [[module-contracts]] § Access), and `pairDevice` checks it against the `hostPublicKey` of the very
  `whoami` the pins come from before the claim or join is posted: a link without `fp` is refused as no
  pairing link, and a mismatch sends nothing. The display fingerprint is printed once paired.
- Names: `--name` (default `CLI on <hostname>`), and the person's name from `--person`, else the invite's
  `name`, else the OS user name — none for an invite that adds a device to an existing person
  (`device=1`). A join that waits for approval prints the six-digit code. Without a terminal, pairing
  ends after saving the host.

## Screens and state

`model.ts` is pure and owns every derivation; `render.ts` turns state into lines and list items; both are
unit-tested without a terminal.

- **Lists.** Projects (the welcome's open ones, `compareProjectRank`), a project's workspaces
  (`workspace.list`), a workspace's chats (`session.list`, newest first, plus *New chat*). Each row shows
  its most urgent chat state from `session.stateList` and `session.state` pushes: *needs input* (any
  `needsInput`), *working* (`isSessionWorking`), *failed* (a failed completion),
  *interrupted* (a run the host or its crash cut off), else *done* (with *unread*). Titles fall back to the first prompt. A reply for a screen already left is dropped.
  A deleted chat or removed workspace leaves the lists and the states above it at once, before the list is
  read again, and a person inside it goes back to the list it was in, which says why. Only the list asked for
  last is shown, so an older reply never brings a deleted row back.
  *New chat* in a chat without a project, which holds one conversation (`CHAT_HAS_SESSION`), makes and opens
  a new chat beside it, as the web does.
- **Transcript.** `session.getMessages` hydrates the chat (and re-opens a disk-only one); until it
  answers the chat's `pi.event`s are dropped and the composer sends nothing. Then `message_end` appends each
  transcript message and the streamed reply renders from each `message_update` snapshot, never from
  deltas ([[module-contracts]] § `SessionEventPayload`). Shown: user prompts (control messages hidden),
  assistant text, one dim line per tool call, failed tool results, displayed custom messages, a
  compaction marker, and one line after the last message while the chat is *interrupted*.
- **Untrusted text.** Every text a host sends (names, branches, its version, messages, errors) passes
  through `clean.ts` before the terminal, on the screens and in every line `runAttach` prints before and
  after them, so no control character or escape sequence it holds reaches the terminal.
- **Composer.** Enter sends `session.steer` while the chat works, else `session.prompt`. Each chat has its
  own editor, so text typed in one never goes to another. Text the client could not send (the chat is still
  loading, the host refused it, it timed out) comes back to that chat's editor whole, pastes included, before anything typed
  since; several come back in the order they were sent. A draft over 50,000 characters comes back with its two
  ends as text and its middle as one paste, because the editor lays out every character of a long line on each
  edit; it is sent whole. If an end itself has the text the editor shows for a paste (`[paste #1 …]`), the whole
  draft is one paste, because the editor would replace that text too. Each failed submission has its own notice in
  its chat: in the footer, and as *message failed* on the chat's row in the list; another chat never shows it. An accepted message drops the
  notices that were there when it was sent, an accepted answer only those of earlier answers. The header
  scrolls away in a long chat, so in a chat the footer carries the notices and the lost connection.
- **Question card.** When the chat's `needsInput` is a `tool-response` whose call in the transcript is
  `ask_user_question`, the card shows each question in turn: its options, *Other…* (type an answer; Esc
  goes back to the options) and, for a multi-select question, ticks and *Done*; there *Other…* adds its
  text to the ticked options. The last answer sends `session.respondToTool` with
  `{ answers, cancelled: false }` in the tool's own shape (`option`, `custom`, `multi`; an `option` also
  carries the preview fields of the option it names); a refusal reopens the
  card at that last question, with the earlier answers and the ticks kept. While the chat is read again the card
  sends nothing. The card closes when the
  host's state stops waiting. Other interactive tools and extension dialogs show as *needs input* only.
  An own answer is typed in an editor of its question, apart from the chat's composer: when the question closes
  meanwhile (another client answered it), its text is never sent as a message. Going back to the options or to
  the list keeps it, but another call never sees it: a call is known by its message's time and its id, as some
  models use an id again (`PendingQuestion.occurrence`).
- **Keys.** Enter opens or sends, Esc goes back a level, Ctrl+C (or SIGTERM/SIGHUP) detaches: the wire
  and the link close, the terminal is restored, and the host keeps running the chat.

## Verification

`attach.test.ts` runs a real `createServer` with a fake OpenAI-compatible model in `models.json` and
drives the whole subcommand through a scripted terminal: the lists with their states, attaching, a
prompt recorded in the session and its streamed reply, an `ask_user_question` answered by option and by
Other (the model receives the answer), steering a working chat; a pairing link without `fp`, or whose
`fp` is wrong, refused with the host still unclaimed; pairing through a claim link and attaching over the channel, then
again by the saved name, until revoking the device ends both clients. `args`, `model`, `render`, `store`, `wire` and `pair` tests cover the pure parts.
