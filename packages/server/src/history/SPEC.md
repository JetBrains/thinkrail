---
id: submodule-server-history
type: submodule-design
status: active
title: history — chat-history search index
parent: module-server
depends-on: [module-contracts]
tags: [history]
---

## Responsibility
The `history.search` backend: a **lazy in-memory index** over pi's session JSONL files (prompt recall +
full-conversation matches). Enumerates and reads session files **itself** (async `readdir`/`stat`/
`readFile`, replicating pi's pinned discovery layout below) — it must **never call
`SessionManager.listAll()`** on any search/refresh path: `listAll` reads and JSON-parses *every session
file in full* just to build its `SessionInfo`s (`messageCount`/`allMessagesText` we never use), so an
index refresh through it costs the whole corpus even when nothing changed, on the event loop every live
session shares. **Never writes** session files. Because discovery walks every pi session on disk, the
host handler's `all` scope (`host/historyScope.ts`'s `filter = () => true`) deliberately surfaces pi-CLI
sessions outside any registered ThinkRail workspace too — a bit more than `session.getMessages` itself
ever exposes for a single session, but consistent with an owner-scoped host (no multi-tenant isolation
to preserve).

## Design
- `extract.ts` — pure JSONL→`ExtractedSession | null` (`extractSession`): the session's identity
  (`id`/`cwd` from the header, mirroring pi's own rejection rule — the first parseable entry must be a
  `type: "session"` header with a string `id`, else `null`), its `title` (the **latest** `session_info`
  entry's name, including explicit clears — the same latest-wins rule as pi's `buildSessionInfo`, with
  terminal escapes removed on read so a name already saved with them stays plain, and a name that is only
  escapes is a clear; the 80-character write cap is not applied), and its
  `HistoryEntry[]` — all from **one parse**, so the index never needs a second source (`listAll`) for
  metadata. Pi session files are **trees** (abandoned branches) that compaction rewrites, so it resolves
  the file the way pi does before the client renders it — `parseSessionEntries` →
  `migrateSessionEntries` → `displaySessionProjection` (follow the current leaf, keep summarized turns
  in front of the latest compaction marker, then the same kept tail `buildSessionProjection` returns, with each
  message's source entry) — then indexes the resolved messages, each with its pi entry's id as `entryId`
  (`<id>:<part>` when one entry contributes several messages), which compaction never changes, filtered through contracts'
  **`isTranscriptMessageRole`**, the very guard `getSessionMessages` sends by (one policy, not a local copy
  of it). So `messageIndex` matches the client's `turnIdByMessageIndex` exactly
  (no raw-file-order drift). Abandoned-branch text still never becomes a hit; summarized text does, because
  the same session still renders those turns — minus what the branch's context edits omitted. The
  compaction summary is sent (it renders the client's compaction marker), so it consumes an index slot
  without being searchable.
  The internal
  `TODO_NUDGE_PREFIX` control message (hidden from the transcript on hydrate) is skipped after its index
  slot is consumed, so alignment holds; a **superseded auto-retry attempt** (the shared
  `isRetriedAttempt` reading from contracts — an errored assistant immediately followed by another
  assistant, the adjacent shape pi's `_prepareRetry` produces,
  which hydration renders as no turn / null anchor) is skipped the same way, so a
  failed partial's text never becomes a hit that could only resolve to "couldn't locate the message". Entry text is **full, never truncated** — a hit's `text` is what
  recall inserts and what the overlay's preview presents as the whole prompt, so a cap would silently
  corrupt recall of long pasted-log prompts and make terms past the cutoff unsearchable (the memory
  precedent is pi itself: `SessionInfo.allMessagesText` holds every session's full text in memory). Tool
  results/thinking are not indexed.
- `historyIndex.ts` — `HistoryIndex`: cold build on first search (async per-file IO yields the event loop;
  blocks the search up to a budget, then returns partial with `indexing: true`). Discovery is its own
  async enumeration (see "pi file format" below for the pinned layout): a custom `sessionDir` is a flat,
  non-recursive dir of `.jsonl` files; the default root is `<agentDir>/sessions` — agent dir resolved
  **per refresh** via pi's exported `getAgentDir()`, which reads `PI_CODING_AGENT_DIR` live — holding one
  level of per-cwd directories, including top-level symlinks Pi treats as candidate directories. Broken
  or non-directory symlinks degrade to the same unreadable-directory empty result as Pi. Freshness = `(mtime, size)`
  revalidation throttled to ~2 s (pi appends live messages to the file, so the file IS the live feed — no
  agent-module hook; size is compared alongside mtime so an append landing in the same coarse mtime tick
  still reloads); only a **new or changed** file is read (once, `readFile`) and re-parsed — an unchanged
  corpus costs one `readdir` walk + one `stat` per file, no reads, no parses. A warm revalidation runs in
  the **background** — a bulk change (first refresh after restart, a git checkout) can still mean many
  parses, so a search never blocks on it; results are at most one cycle stale, and the background
  refresh swallows its own errors (an unhandled rejection could crash the in-process host). `indexing` is
  reported whenever any build is in flight (cold OR a background revalidation), so the client's retry loop
  polls until a just-written session lands — read-your-writes without blocking the search. Matching is
  `fuzzy.ts` (below); query length + result `limit` are clamped to the protocol caps,
  `MAX_HISTORY_QUERY_LENGTH`/`MAX_HISTORY_LIMIT`, at both the handler and `search()`. Prompts are deduped
  by normalized text keeping the newest **before** ranking (so "keeping newest" never depends on score),
  then both sections sort by score with a recency tiebreak — or by recency alone when the request asks
  `sort: "recency"` or the query has no positive term (blank, or only `!` terms), which keeps the empty
  overlay in the same newest-first order as the composer's plain `↑` recall. Caps + true totals. Every
  hit carries its matched characters as `ranges` over `text` (raw UTF-16 offsets), and a message hit also
  carries `snippetRanges`, the subset its `snippet` shows, shifted into the snippet's offsets; the
  snippet is windowed around the earliest matched group.
  The messages section (and `messageTotal`) is filtered to `role === "assistant"` only — a user-role hit
  is always a textual duplicate of its own prompt entry (user text IS a prompt in this extraction), so it
  would add no text, only a location; that location moves onto the prompt hit instead, via the two
  fields below.
  Empty or whitespace-only prompt recall skips assistant entries and text matching entirely: every
  user prompt qualifies, so walking and lowercasing long replies would only delay the recent-prompts list.
- `fuzzy.ts` — fzf-parity matching for prompt recall (issue #863), pure, no IO:
  - **Query** (`parseHistoryQuery`): fzf's extended-search syntax over whitespace tokens — a plain term
    is fuzzy, `'term` exact, `^term` prefix, `term$` suffix, `^term$` the whole (trimmed) text,
    `!term` excludes (exact; `!'term` excludes a fuzzy match; `!^` / `!$` anchor), and a standalone `|`
    ORs its neighbours into one group. Every group must match. Operator-only tokens are dropped; a lone
    `$`, or a `|` with nothing to join, is literal.
  - **Case and accents** fold through contracts' `prepareContent` / `foldMatchText` (the palette's
    folding, one owner), and ranges map back to raw offsets through its `at`. Matching is always
    case-insensitive: fzf's smart-case is deliberately left out because the overlay seeds its query from
    the draft, whose capitals would otherwise silently narrow recall.
  - **Whole characters** — a fuzzy term matches character by character, so a character outside the BMP (an
    emoji) counts as one and matches only itself, never two halves from different characters.
  - **Scoring** ports fzf's algorithm under `--scheme=history` (match 16, gap −3/−1, boundary and
    non-word bonus 8 with no extra weight for whitespace or delimiters, camelCase/digit 7, consecutive
    4, first character ×2). Exact, prefix and suffix terms take fzf's linear `calculateScore`; a fuzzy
    term ranks its candidate windows with that linear score and refines the alignment with fzf's V2
    dynamic program — over the whole candidate region when it fits `DP_CELL_BUDGET` cells (prompt-sized
    text, where the result is fzf's), else inside the best window. An OR group scores its best term;
    an entry scores the sum of its groups.
  - **Bounded span** — a fuzzy term's characters must fall within `4 × length + 8` characters. fzf
    has no such rule because its lines are short; history entries include multi-kilobyte replies and
    pasted logs, where an unbounded subsequence matches nearly everything. The bound also keeps the
    scan linear: only occurrences of the term's last character are tried, each window check is
    `O(span)`, and at most `MAX_WINDOWS` windows are scored per term. Measured on a 6.2 MB synthetic
    corpus (3,000 replies of ~2 KB dense with the query's letters plus 3,000 prompts): 10–60 ms per
    query against 3–8 ms for the old substring test, under the overlay's 100 ms debounce.
- Jump anchors are drift-tolerant: hits carry `anchorText` (message-text prefix) the client validates.
  Every prompt hit now also carries its kept-newest occurrence's `messageIndex`/`anchorText` —
  the same two fields `MessageHit` always had — making the prompt row itself jumpable. Both fields are
  optional on `PromptHit` (absent only when the host predates this feature).
- `repeats.ts` — the **repeat hint**'s detector (`history.repeat`): does a composer draft repeat an
  instruction the user already sent in other sessions? Pure functions over `sessions()`'s user entries,
  no IO, no text kept beyond the call:
  - `instructionOf(text)` splits a prompt into its **instruction** (lower-case letter words; a run in
    a script written without spaces — Han, Hiragana, Katakana — is split with `Intl.Segmenter`, and the
    composer's precheck counts it the same way) and its **variables** (URLs, paths and file names with
    `/` or `\` separators, a drive or UNC prefix included, and `#n` numbers — in order, deduped), after dropping fenced /
    inline code and tagged blocks. A `/command`, or fewer than `REPEAT_MIN_WORDS` (8) instruction words,
    is ineligible — a bare URL, a path, `continue` or `try again` never fires (the corpus's most
    repeated "prompts" are exactly those). So is any text over `REPEAT_MAX_TEXT_LENGTH` (4,000 chars,
    contracts — the composer's precheck uses it too), before any parsing: a pasted log is no instruction,
    and the check runs on the shared host. Block detection is linear (`tagRanges` pairs each opening tag
    with the next closing tag of its name in one pass), and covered bodies are parsed once per body text
    (a small LRU), not on every check.
  - Similarity is Jaccard ≥ `REPEAT_SIMILARITY` (0.6) over 3-word shingles of the instruction words —
    the measure session-insights' `repeatedInstruction` rule uses, reimplemented here (the server may
    not import that pi package, and its MinHash clustering over redacted digests is batch-shaped);
    shingle sets are cached per indexed entry (`WeakMap`, so a re-parsed file drops its cache).
    Whole prompts are compared, not sentences: the prompt is the unit the hint saves.
  - `findRepeat` fires only for **≥ 3 other sessions on ≥ 2 distinct local days** (same-day
    duplicates are one task started in parallel workspaces, not a habit), and never when the text
    is similar to a **muted** one or mostly contained in a supplied **covered** body (an existing
    template or skill — pi persists a template's expansion, so its own uses would otherwise count;
    containment, not Jaccard, because a saved body adds its own lines). Replayed over one
    developer's 1611 prompts in send order: without covered bodies 21 sends fire (18 the motivating
    PR-review instruction, 2 a prompt ThinkRail itself sends from a button, 1 an existing template's
    expansion); with that user's 15 templates and skills covered, 2 (the button prompt). A warm
    check over the whole corpus takes well under a millisecond.
  - **Muted** entries (`MutedRepeat`, from `mutedRepeatOf`) are the fingerprint plus the sorted
    FNV hashes of the 3-word shingles — never words — so "Don't suggest" also silences a
    near-verbatim edit of the same text; the host persists them and adds one after every save from
    the hint.
  - The result carries a `fingerprint` (FNV-1a of the instruction words — an opaque name for one
    wording), the count and first date, the **pick** (`rule` when there is no
    variable and the wording is a standing rule; `skill` when it reads as a procedure — several
    sentences, list items, step words, or ≥ 60 words; else `template`) and deterministic **drafts**
    (slug name under pi's skill-name rules, first-sentence description, skill body, template body
    with each variable as `$1…$n` plus `argument-hint`, rule text) — instant, no model call. The
    trailing run of variables is cut from the prose drafts (it is the command's argument); a variable in
    the middle keeps its kind label (`<file>`, `<url>`) in the description and skill body, and its value
    in the rule, which takes no arguments. Nothing else in the prose is rewritten: only the blank
    rewrite the pick uses tidies the spacing a removed variable leaves. Code and
    tagged blocks stay byte for byte in the skill body and the template body (prose cleanup runs only
    between them): what matching ignores is neither a variable nor removed. A text that already holds
    pi argument syntax (`$1`, `$@`, `$ARGUMENTS`, `${…}`) gets `templateBody: null` and the skill pick —
    a template would expand it.
  Scope is every indexed session (habits are personal and cross-project); the handler, not this
  module, gates on the `repeatHints` setting and supplies muted fingerprints and covered bodies.
- `testFixtures.ts` — test-only session-file builders (pinned by A5): `writeFixtureSession` writes a
  minimal but real pi-shaped JSONL, one flat file per session, that `historyIndex` tests, the e2e fixture
  seeder, and its own format-pinning test (`testFixtures.test.ts`) drive against; `defaultSessionDirFor`
  replicates pi's private default-layout directory encoding (not importable — see "pi file format" below)
  so fixtures can land where a real no-arg `listAll()` would actually look. An assistant fixture may carry
  `provider`, `model` and a pi `Usage`, written into its message, so the e2e seeder can stage sessions
  with recorded spend (session insights), and a `custom` fixture message writes a `custom_message` entry
  (an extension's completion message, for turns a background completion starts); the pin test covers them too. `HistoryIndex` itself does not
  read them. A fixture's name entry carries the header's timestamp, never the write time, so entry-time
  figures (session insights' start and active time) stay those of the seeded messages.
  `delegationSessionDirFor(dataDir, workspaceId, parentSessionId)` replicates the host's
  subagent-transcript folder (`<dataDir>/delegation/<workspaceId>/<parentSessionId>/`, agent's
  `delegationRootDir` under pi-delegation's layout), so a fixture written there is a child transcript of
  that parent; the pin test checks it against pi-delegation's `deriveChildSessionFile`.

## On-disk JSONL structure (observed from pi session files)
- **`message` entries:** `{ type: "message", ..., message: { role: "system"|"user"|"assistant"|"toolResult", content: string|array, timestamp: ms-number } }`.
  System messages carry prompt `sections` and/or `toolsAdded`/`toolsRemoved`; the first request persists the
  full system message and later prompt/tool changes persist patches. `isTranscriptMessageRole` excludes system,
  so it renders no transcript row and consumes no `messageIndex` slot. A `toolResult` whose tool ran nested
  calls (`ctx.executeTool`) carries a bounded `nestedCalls` record; it is not a transcript row of its own.
- **`usage` entries:** `{ type: "usage", ..., kind, provider, model, usage, note? }`; they are hidden from the
  conversation tree and context, but pi includes their token/cost data in session totals. Compaction entries may
  carry a `systemMessage` snapshot alongside their summary.
- **`custom_message` entries:** `{ type: "custom_message", customType: string, content: string|array, timestamp: ISO-string, display: boolean, ... }`.
  They have no `message` wrapper and become role `custom` context messages.

## pi file format (`@earendil-works/pi-coding-agent`, the catalog-pinned version)
Verified against the installed `dist/core/session-manager.{js,d.ts}`. Re-verify these facts on a pi bump;
`testFixtures.ts` and `historyIndex.ts` both depend on the discovery layout.
- **Header:** pi writes `{ type: "session", version: 3, id, timestamp, cwd, parentSession? }`; `CURRENT_SESSION_VERSION = 3`.
  `cwd` is `path.resolve` of the cwd the `SessionManager` was handed (pinned in `testFixtures.test.ts`); stored
  directories rely on it to compare by `===` (architecture Decision 22).
  Readers require the first *parseable* entry to be a session header with a string `id` (not necessarily physical line 1).
  `cwd` is recovered from that header; a missing/invalid header rejects the file.
- **Naming and custom directories:** discovery only considers direct children whose names end in `.jsonl`; pi writes
  `<ISO timestamp with ':' and '.' replaced by '-'>_<sessionId>.jsonl`, but the filename otherwise has no meaning.
  `list(cwd, sessionDir)` and `listAll(sessionDir)` use a flat, non-recursive custom directory; custom-list filtering
  still compares the header `cwd` with `cwd`. Subdirectory placement is invisible.
- **Default layout:** no-argument `listAll()` scans `<agentDir>/sessions/` one level deep, considering child directories
  and symlinks, then their direct `.jsonl` children. Unreadable or broken symlink targets contribute no files. Each cwd
  directory is `--<resolved cwd with a leading slash removed and slash/backslash/colon replaced by `-`>--`; `getDefaultSessionDirPath`
  is private, while `getDefaultSessionDir` is not exported from the package root. `defaultSessionDirFor` replicates it.
- **When a file appears:** a new session's file is first written once it holds a user or assistant message
  (setup-only sessions leave no file), so a prompt whose first turn never completes is still on disk.
- **Environment:** `getAgentDir()` reads `PI_CODING_AGENT_DIR` when called, so changing that variable before a SessionManager
  discovery call changes the root used by pi.

## Boundary
- **Narrow read for the search palette:** `HistoryIndex.sessions()` answers every indexed session's
  identity, `title` and entries (read-only) with the same freshness as `search()`, waiting up to the
  build budget for a cold build **or** a warm revalidation, and a `state` (`cold` / `refreshing` /
  `ready`, **`HistoryState`**) instead of the prompt-recall `indexing` flag; the `search` module matches entries with the shared content matcher, so no second
  parse of the corpus exists (prompt recall keeps its own `fuzzy.ts` matcher and `makeSnippet`).
- **Public surface (`index.ts`):** `HistoryIndex` (+ `HistorySession`), `getHistoryIndex()`, `clampLimit`, `extractSession`, `findRepeat` (+ `instructionOf`, `mutedRepeatOf` / `MutedRepeat`, `REPEAT_*` thresholds), `locateEntry` (+ `EntryLocation`: an entry's `messageIndex` and anchor text in the display projection `extractSession` indexes, or its nearest shown ancestor's with `exact: false`, plus the `toolCallId` a text-less one shows — a tool result's call, a tool-call-only assistant message's first — since an empty anchor locates nothing, for extension chat jumps through `host`'s `messageAnchor`), `displayTranscriptMessages`, types. **No test helpers** — `writeFixtureSession`/`defaultSessionDirFor`/`delegationSessionDirFor`
  are disk-writing test-only builders and must not enter the runtime module graph; they're reachable only
  through the server package's dedicated **`@thinkrail/server/history-test-fixtures`** subpath export
  (package.json), the sanctioned test boundary — same pattern as `@thinkrail/server/agent`. In-package
  tests import them relatively (`./testFixtures`); the e2e seeder imports the subpath.
- **Allowed deps:** `@earendil-works/pi-coding-agent` (`getAgentDir` — the default sessions root — plus
  the exported session-tree helpers `parseSessionEntries`/`migrateSessionEntries`/`buildSessionProjection`
  / `sessionEntryToContextMessages` used by `extract.ts` and `displayTranscript.ts`; **not `SessionManager`**
  in production code — see Responsibility. Tests may use
  `SessionManager`, and pi-delegation's layout helpers, to *pin* layout/format facts against the real thing), `@thinkrail/contracts`,
  `@thinkrail/shared/stripAnsi` (session titles, on read), `node:fs`, `node:fs/promises`, `node:path`.
- **`displayTranscript.ts`** is the one display projection `extractSession` and `session.getMessages`
  share: model context still drops summarized turns; the UI/index keep them above the compaction marker,
  each through the active branch's latest `context_edit` for it, as pi projects kept entries — an omission
  (`replacement: null`, e.g. pi 1.5.2's truncated attempt before compact-and-retry) stays dropped, a
  replacement stays applied. Pi's per-entry `projectContextEntry` is not a package-root export, so
  `displayTranscript.ts` mirrors it ([[pi-compatibility]]).
- **Forbidden:** importing `agent`/`workspaces`/`projects` (scope mapping is injected by the host handler
  via the `filter`/`labels` callbacks passed into `search()`); writing anything to disk (`writeFixtureSession`
  is test-only, never called from production code paths).
