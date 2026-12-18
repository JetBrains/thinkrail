---
id: submodule-web-chat
type: submodule-design
status: active
title: chat — pi conversation UI primitives
parent: module-web
depends-on: [module-contracts]
tags: [chat]
---

## Responsibility

The chat/agent conversation UI: **presentational React primitives** that render pi's **canonical
message / content-block model**, a **tool-renderer registry** (the extension point), and `ChatView`
(the app-integration layer). Hand-rolled — pi ships no web UI, and the official
`@earendil-works/pi-web-ui` (MIT, **Lit**, runs the agent in-browser / "Direct Mode") is the canonical
event→render *reference* we learn from but do **not** adopt (architecture + framework mismatch with our
host-runs-pi / typed-WS / React+shadcn model). Built so others can reuse/contribute (extraction-ready as
a future `packages/chat-ui`). Built-in tool renderers live in the child
[tools/SPEC.md](tools/SPEC.md); extracted extension renderers live in [[module-thinkrail-extensions]].

## Rendering model — rows and progressive disclosure

The transcript is pi-canonical turns (`ChatTurn` in `types.ts`: user/assistant are pi messages; `system`,
`error`, `retry` are web-local notices; `compaction` carries both the live lifecycle and the durable summary
record pi leaves where it replaced earlier messages), but the list renders **derived rows, not raw turns** — folding
spans assistant-message boundaries (pi emits one assistant message per tool round), so a per-turn item
model can't group. The pure **`deriveRows(turns, toolResults, isStreaming, isSpec?)`** (`rows.ts`) walks
blocks in order into rows; `ChatTurnView` dispatches on row kind:

- `user` / `system` / `retry` — 1:1 renderers. A user message that is Pi's canonical expanded skill block (`<skill name="…" location="…">`) renders
  as one **collapsed skill-invocation card** rather than exposing the full `SKILL.md`: the skill name is
  always visible, any request supplied after `/skill:<name>` stays visible as ordinary user text beneath
  it, and disclosure reveals the exact persisted instructions as Markdown. Parsing comes from `lib`'s
  anchored Pi-format mirror (browser code cannot value-import Pi); the disclosure rides the shared fold
  cache, so a manual choice survives virtualization. A user message that IS a review context package
  (`reviewPackage.ts` recognizes the `<review …>` header + `<comment …>` items the server's
  `packageRender` emits — the parser is the read half of that format, pinned in unit tests against the
  renderer's verbatim output) renders as a **compact card**: the one-sentence
  summary ("Sent 3 review comments on script.ts") with the COMMENT rows right under it — no file
  level: a send is one message per file, or one message for every file when it names its chat (a chat
  card's own chat or the open chat — see the host's send routing), and a package that spans several files
  prefixes each row with its file instead (`packageFileLabels`: the shortest trailing path that tells the
  package's files apart, the full path as its tooltip), so a before/after review's rows stay attributable
  without a file row that would mostly hold one entry. Each row is one comment (`▸ L2 · the remark…`, one line), unfolding to its full text plus
  the quoted `<fragment>` verbatim — or the comment's `<locator>` line(s) when the position has no
  source text — in monospace, height-capped. Attribute and locator values are read back through the
  renderer's own escaping, so a path or node ref carrying `" < > &` or a newline round-trips exactly.
  Everything is parsed from the MESSAGE itself — never the review snapshot, which the next review
  replaces — so any transcript answers "what was sent" forever, on any client; the comment-row folds
  ride the shared fold cache (keyed
  `rowId:<content-key>`), surviving virtualization. A **plain** user bubble (not a skill/review card)
  whose text exceeds **500 characters** collapses to a `line-clamp` preview + a `Show more`/`Show less`
  toggle **inside the card** (within its padding, directly below the message body, so line-clamp truncates
  only the body's own element — never the control) once the agent has started responding to it: `UserTurn`
  folds on `useFold(`${id}:user-collapse`,
  !agentResponded)`, so the fallback is *expanded* until the agent responds and *collapsed* after — with
  the shared cache's "a manual toggle always wins over a fallback flip" giving exactly the required
  behavior (shown expanded right after send; auto-collapses the instant the agent produces anything;
  a manual `Show more` then survives continued streaming). The shared `deriveMessageActions` classifier
  derives `agentResponded` from chronological rows (a later `markdown`/`tool`/`activity`/`divider` row
  exists after this user row, **or** it is the trailing user row while `isStreaming`) and every transcript
  integration supplies that state to the renderer. It remains client view state only, with no wire impact.
  Below 500 chars the bubble is unchanged. When expanded, a large body is height-capped with an internal
  scroll (`max-h-[60vh] overflow-y-auto`) so a huge paste never balloons the row into a multi-thousand-px
  DOM node; and `estimateChatRowHeight` estimates a large user row at its collapsed size (the resting
  state) rather than its full wrapped height — both prevent the virtualizer from over-reserving space and
  stranding a phantom empty gap during streaming. The retry countdown carries a `source` (`turn` =
  pi `auto_retry_*`; `summarization` = compaction/branch-summary `summarization_retry_*`, pi ≥0.81.1) —
  the flows can overlap mid-run, each keeps exactly one indicator (re-scheduling replaces, each source's
  end event clears only its own), and `RetryIndicator` labels them apart ("Retrying" vs "Retrying
  summarization"). **`ErrorTurn`** is a persistent failure notice
  (provider/model error, an unrecovered `length` truncation, or a rejected send), drawn in the shared
  [[web-notices]] style: neutral fill, error border and icon, **Try again** in a footer row. It is **never folded**, so
  a failed turn can't look like nothing happened. A provider error that matches a known
  model-unavailable signature (`model_not_found`, Anthropic's `not_found_error` on `model:`, OpenRouter's
  `No endpoints found`, Bedrock's model access denial, …) leads with a localized "pick another model"
  notice above the provider's verbatim text, since these are account/plan limits a retry cannot fix. A
  **subscription-limit** error (`subscriptionLimit`: Claude's "Third-party apps now draw from your extra
  usage", ChatGPT's Subscription Sharing limits and Codex's "You have hit your ChatGPT usage limit") keeps
  the provider's text unannotated — it already says what happened — and swaps **Try again** for that
  provider's usage-page link plus **Open provider settings** (`openProviderSettings`, omitted without a
  provider); a retry fails until the user adds usage, waits for a reset, or connects an API key or another
  provider, after which any send continues the same chat (#1147). The signatures are a data table of pattern →
  usage URL + link label; linkifying URLs inside the error text was rejected because Anthropic's carries no
  scheme. Neither affordance goes stale, so historical matching turns keep them. A **rejected-fallbacks**
  error (`fallbacksRejected`: a proxy or gateway refusing pi's Anthropic server-side refusal fallback —
  "does not support fallback field", `fallbacks: Extra inputs are not permitted`, an unknown/unrecognized
  `fallbacks` argument) leads with a localized explanation above the provider text, since a retry sends the
  same field again. On the current failure (the `try-again` recovery) with a v126 host, **Try again** becomes
  **Turn off fallback and retry** (`disableServerFallback`, supplied by `ChatView`): `session.disableServerFallback`
  turns fallback off for the model of the request that failed (the host reads it from pi's last assistant
  message, not the chat's current model) and rebinds the chat to the updated model only if it is still on
  that model, then the ordinary `Try again.` send follows — also after `SERVER_FALLBACK_NOT_USED` (no failed
  request, or its model declares no fallbacks, e.g. a non-Fable turn whose error merely matched), since a
  plain retry is then the answer. Another fallback model behind the same proxy fails once and offers the
  same repair. The button is pending while it runs; a failure shows a localized alert line and
  keeps the button. Historical matches keep the explanation only; an older host keeps plain **Try again**.
  Only the current settlement-derived failure carries the
  web-local `try-again` recovery action; its **Try again** button sends one visible ordinary `Try again.` user
  message through `ChatView`'s existing immediate-send path. Rejected sends, extension notifications, and
  generic app errors stay non-actionable because the missing prompt or repair may not be in Pi's context.
  The optimistic user append consumes the action immediately, and any later `agent_start` consumes it for
  other-client/custom-message starts, so a historical error never regains the affordance. Live settlement
  and transcript hydration share the same assistant-failure classifier and action derivation, so reload
  cannot turn the latest unresolved failure into success or lose its recovery; recovered historical
  `length` attempts followed by later work are not re-labeled as current failures.
- `compaction` — a 1:1, fold-breaking row with two sources that converge. Live `compaction_start` /
  `compaction_end` events produce `CompactionNotice` (see the store SPEC): running "Compacting context…"
  (spinner), done **"Context compacted"** (+ "— resuming…" while pi's overflow retry continues the run, +
  tokens before→after when the result carried them), failed with the actionable error text, or cancelled as a
  muted notice. These states are assertable via `data-testid="compaction-notice"` +
  `data-status="running|done|failed|cancelled"`. A successful live end asks the app-integration transcript
  synchronizer to read Pi's canonical summary-plus-tail; reconnect does the same for a runtime from an older
  connection generation. **No snapshot is installed while its host summary is streaming**, whether the need
  came from reconnect or compaction: Pi's persisted `session.messages` omits the in-flight assistant partial,
  and a revision fence cannot protect an update already folded before the read began. The synchronizer waits
  for settlement and re-reads rather than deleting that partial and clearing its correlation id. A pending
  connection-generation sync dominates even when the same read also satisfies an unresolved compaction need.
  Transient transcript-read failures retry with a bounded backoff; only exhaustion
  raises the refresh error, and a new generation/compaction key gets a fresh budget. Store reconciliation
  replaces only host-derived conversation state and preserves browser-local state. The persisted
  `compactionSummary` then becomes the same row in place (the live id,
  estimated-after count, and live `resuming` flag survive when they still apply). The host's display
  transcript keeps the turns Pi summarized **above** that marker so the same session can still scroll
  back through them; only the model's context is the summary-plus-kept-tail. Its `summary` opens on click
  (`data-testid="chat-compaction"`). Hydration/reopen starts directly from that same durable form. Both forms
  share the **"Context compacted"** title; only facts unavailable after reload disappear.
- `markdown` — a non-empty assistant text block (react-markdown + remark-gfm + code highlighting). Safe
  worktree-relative links in assistant prose open the target in ThinkRail through `ChatTurnView`'s existing
  workspace-file callback. A positive `:line` suffix on a file-shaped destination, such as
  `src/example.py:10` or `README.md:10`, opens the same preview and reveals the one-based line in source view.
  An optional `:column` after the line, such as `src/example.py:10:5`, is accepted so the first number
  stays the line; the column is ignored today. Encode a literal trailing colon as `%3A` in a filename
  such as `src/report%3A10`.
  The path is validated separately from the line. Absolute paths are accepted only inside the active worktree;
  a destination that is not an opened file keeps anchor behavior only when it can leave the app — a URL
  scheme the sanitizer accepts or a protocol-relative URL (new tab), or a fragment — and otherwise renders
  as text (below). Percent-encoded file paths are decoded once before validation, so encoded
  separators and traversal cannot bypass containment. A narrow assistant-only URL transform preserves
  recognized Windows drive-letter anchor paths, including Markdown's percent-encoded backslash form, until
  validation; drive-rooted containment compares case-insensitively while preserving the linked path's casing.
  Ahead of that transform, an assistant-only remark transformer (`remarkWrittenPathDestinations`) restores a
  link or definition destination exactly as written when it contains a backslash and has no URL scheme.
  CommonMark would otherwise read `\.` or `\_` as escapes and turn `C:\repo\.thinkrail\x.md` into a dead link;
  in an agent-written path a backslash is a separator (architecture Decision 22). It reads the source from the
  parse's own file, because `BlockMarkdown` parses each block separately and positions are block-local. Repo
  Markdown in the file viewer keeps CommonMark semantics, matching GitHub's rendering.
  Every other value delegates to react-markdown's default sanitizer. A destination that sanitizer
  rejects — an outside-workspace Windows path, a `file:` URI, or an unsafe scheme — and one it keeps but
  that has no scheme — an outside relative path (`../x.md`, `..\x.md`), a POSIX absolute path outside the
  worktree, or any file link when no opener is wired — render as non-navigating text, because such an
  `href` resolves against the app's own origin and the host answers every unknown path with the app, so
  the link would open ThinkRail itself (#1621). The generic `Markdown` primitive's `Anchor` applies the
  same rule to every link it renders — subagent output, background and web results, plan and TODO
  summaries — and the assistant fallback renders through it rather than a copy. The generic `Markdown` primitive remains props-driven and
  receives the workspace-file opening only as an `a` component override at the assistant-turn integration edge;
  accepted workspace targets render as button controls without a raw browser `href`, so alternate native
  anchor activation cannot escape into the SPA fallback. That override keeps a stable component identity
  while its workspace inputs are unchanged: workbench focus can rerender a chat row between pointer-down and
  click, and replacing the control in that interval cancels activation. A fenced
  ```mermaid block renders as a themed diagram via `@thinkrail/ext-visualize/web`'s `MermaidView` (bounded
  inline pan-zoom, fullscreen, error → source fallback) — uniform across every `Markdown` surface (chat, file/specs
  preview); until mounted it renders as highlighted source, so static contexts (`RenderedDiff`'s
  `renderToStaticMarkup`) degrade to code exactly like highlighted blocks do.
  Assistant text renders per top-level block (`BlockMarkdown`): `markdownBlocks` splits it with the `marked`
  block lexer, and each block is a memoized react-markdown render, so a streamed delta re-parses only the
  tail. Blocks are direct children of the prose `div`, separated by the same `"\n"` the whole-document
  render emits. The splitter is per instance and incremental: it re-lexes from the last closed block that
  has two blocks after it. A block is closed when it ends in a blank line or in an ATX heading, a rule, or a
  fence that CommonMark also closes, unless raw HTML (an open tag, or an unended `<!--`, `<?`, `<!X`,
  `<![CDATA[` on any line) or an open fence (also inside a list item or quote) may still continue it.
  Each token's blank-line check looks only at the previous token's trailing whitespace, so one long block
  costs linear time. Invariants: incremental split equals fresh split; block render equals whole-document
  render, except for the known gaps below; a link or footnote definition (also inside a list item)
  renders the message whole for the rest of the stream once its line has ended (a half-streamed
  `[Label]: x` line re-checks on the next delta); fallbacks (open HTML, lazy lines, indented code, a
  fence only `marked` closes, lexer output that is not lossless) only merge blocks, never split them. `marked` over a micromark split: its block lex is several times
  faster than a micromark parse, and the split runs on top of the per-block micromark render; the cost is
  about 12 KB gzip in the eager bundle. The `BlockMarkdown` memo needs stable `components`, so callers memoize
  them. Known gaps, where `marked` and micromark read the structure differently and a block can render
  differently from the whole document: raw HTML lines (comments) lazily continuing a list; a lazy line that
  `marked` ends a block on and micromark continues; an HTML block that `marked` lets swallow a link
  definition; a blockquote and indented code that `marked` folds into a list, splitting off a later
  non-1 ordered list that micromark reads as a paragraph; an empty list item with a trailing space before
  a table; an unclosed fence in a list item followed by 2+ blank lines and a dedent; one construct with no closed block, such as a list whose items run on through lazy lines,
  re-lexes from the start on every delta; when blocks merge or the message turns whole, the moved blocks
  remount, so a code block re-renders from the highlight cache (highlighted at once on a hit), a Mermaid diagram redraws, and focus
  or a selection inside them is lost; kept blocks hold substrings of older stream texts, about 1 MB for a
  110k-char message, until the row unmounts.
- **Configurable transcript measure** — the host-synchronized `chatLineWidth` (40–240, default 80)
  is an approximate CSS `ch` text measure because chat retains its proportional reading font. `ChatView`,
  the store-aware integration boundary, applies it to one centered outer column shared by every transcript
  row and sticky activity breadcrumbs; ordinary row gutters sit outside the measure,
  and user bubbles retain their 85% maximum inside it. Composer/header/history chrome remains
  pane-width. With `chatLineWidthBounded` (default `true`), the column is capped by the mounted chat pane;
  without it, the column keeps its configured measure and the transcript viewport scrolls horizontally from
  its left edge — but the right-aligned **user side** is additionally clamped to the pane width (a
  container-query cap keyed off `data-line-width-bounded=false`), so a user message never lands past the
  visible viewport and clips on the left; only assistant/tool content uses the full measure. Code blocks
  and tables retain their own inner scrolling. This changes presentation only:
  canonical turns and the props-driven row renderers never acquire settings state.
- **Content-width blocks** — with Fit to pane on, a block whose content is wider than the column grows past
  it: the frame of a renderer registered `width: "content"` (`visualize`, `bash`, `read`, `edit`, `write`;
  the `ToolCard` root, the routine step body or the bare row) and the tables and fenced code of assistant
  text (`BlockMarkdown`'s `wideBlocks`; user bubbles and other Markdown hosts stay column-bound). One CSS
  utility (`contentWidth.ts`) sizes them: `max-content`, at least the parent's width, at most the parent's
  width plus the transcript's free space (`100cqw − --chat-transcript-width`), centered on the parent. A
  row's direct child thus spans at most the pane minus both gutters, centered on the column; an indented
  parent (an activity step) keeps its inset out of the cap, so no block crosses a pane gutter. Wider
  content scrolls inside the block. The bounded scroller is the inline-size container, so `cqw` excludes
  its scrollbar; `--chat-transcript-width` is a registered `<length-percentage>` (`tokens.css`), so its
  `ch` resolves once at `ChatView` and a block in a code font reads the rows' width. A content-width card's
  header is inline-size-contained, so a long summary never sizes the card. Fit to pane off keeps every
  block at column width. Content without intrinsic width (Monaco, iframe and diff file previews) stays
  column width; growing it would take JS measurement. *Rejected:* #732's ResizeObserver-driven gutter
  (duplicated the CSS, drifted at its breakpoint), a full-pane-width row with an inner text measure
  (touches every row type and the virtualized list's measurement), per-tool-name width lists.
- **Message copy** — plain user bubbles and the **round's concluding assistant answer** carry a
  hover-revealed (`group`/`opacity-0 group-hover:opacity-100`) **`CopyButton`** (`chat/CopyButton.tsx`,
  `data-testid="chat-copy"`) that copies the full message **source** — `userText(message.content)` for a
  user bubble, the markdown `text` for an assistant row — never the collapsed preview or any UI chrome.
  Only the **final** `markdown` row of a round is copyable, not the intermediate narration the agent emits
  between tool steps: `deriveMessageActions` marks a markdown row final when no later
  `markdown`/`tool`/`activity` row precedes the next round opener (see `divider`) (`finalAnswerRowIds`, supplied by every
  transcript integration as `isFinalAnswer`); a non-final markdown row renders plain, without the action.
  A later `tool`/`activity` row holding only suggestions calls (`carriesComposerSuggestions`) does not
  count. Rounds recorded before the call moved ahead of the final answer end with that row
  (*Composer suggestions*).
  Both go through **one shared layout**, `MessageWithCopy` (in `turns.tsx`): a `relative` wrapper that
  overlays the action **inside the role's bottom corner on the same line as content** — bottom-left for
  an assistant answer (`left-0 bottom-0`), bottom-right for a user bubble (`right-0 bottom-8`, aligned
  within the bubble's existing vertical padding) — never in a row below it. The user bubble stays
  content-only: the button is positioned against the outer wrapper, not injected into the bubble markup.
  The message content reserves one horizontal `size-24` band on the action's side (`pl-24` for the final
  assistant Markdown wrapper, `pr-24` for the user bubble) instead of a vertical band, so text and the
  large-message toggle cannot sit beneath the hit target. Final-answer list markers stay inside their
  content box rather than painting back into the assistant's action band. A list item's first paragraph
  is inline so loose-list text shares the marker's first line (#506); later paragraphs and nested lists
  remain blocks. The assistant wrapper removes
  only its final Markdown block's trailing margin to align the action with the actual final line;
  inter-block and leading margins stay unchanged. `MessageWithCopy` also carries the
  `data-testid="chat-message"`/`data-role` hooks the jump/flash + tests rely on. `CopyButton` is a
  self-contained presentational primitive that copies through the shared `copyText()` (`@/lib`) — the
  one clipboard-write path with its degradation baked in — flipping to a local ~1.2s `Copy`→`Check` icon
  only when it reports success; it does **not** reach the store toast the way `panels/PlanPane` does,
  keeping the message renderers props-driven. It also serves model-ID rows; optional mouse-down, click and
  keyboard handlers let a nested copy action keep focus in the search field and stop the enclosing
  command item from selecting, without replacing clipboard handling or success feedback.
  Skill-invocation and review-package cards keep their own disclosure UI and carry no copy affordance.
- `tool` — a **primary** tool call: the collapsible `ToolCard` frame (collapsed unless registered
  `defaultExpanded`; errors auto-expand; a manual toggle wins), or a `"bare"` renderer that owns its
  frame. A `"bare"` call on a dead message (`stopReason` aborted/error — pi never executes those calls)
  renders as errored rather than staying interactive forever. Every renderer invocation — registered or
  fallback, routine or primary, card or bare — passes through one common result-content layer. Once a result
  completes, each valid canonical image block appends a bounded in-card preview with an explicit full-screen
  dialog action; multiple images retain block order. This is content-type behavior, not a `read` special case,
  and it does not promote or auto-expand the tool.
  - **Bytes load over HTTP.** A result image arrives as a `WireImage` reference (#1180,
    [[submodule-server-images]]), and the preview fetches it from the host, so it works for paths outside the
    workspace and for MCP images. Previewable blocks need a host reference or non-empty inline data, and one
    of `contracts`' shared raster media types (PNG/JPEG/GIF/WebP). Malformed shapes and unsupported media
    types are ignored.
  - **`ChatImage` renders every chat image** (tool thumbnails, full screen, and the attachment dialog) and
    stays presentational. A small `ChatMediaContext` supplies `resolveUrl` (the transport's `hostUrl`) and a
    `retryEpoch`. `ChatView` provides it, and its epoch advances when that chat's reconnect transcript resync
    lands. `SubagentTranscriptPane` provides it too, and its epoch advances per poll.
  - **The box is reserved.** The `<img>` carries the host-sniffed `width`/`height`. `ChatImage` owns its
    sizing through a `fit` (`thumbnail` caps at 240px, `screen` caps at 78vh). The height attribute stays
    definite while `w-auto` follows the aspect ratio, so the box exists before the bytes arrive and when
    they fail. Callers never pass size classes, because `w-auto` or `h-auto` on a sized image would
    collapse that box.
  - **The tile.** "Image unavailable" overlays that same box, with a minimum size when the box is unknown
    or small. It shows the label and an explicitly tabbable Retry (macOS WebKit skips buttons without a
    tab stop).
  - **Retry.** Retry makes a cache-busting reload. The tile retries by itself when the epoch advances,
    and stays up until the new load succeeds, so there is no flicker. It never retries on the raw
    reconnect, because after a host restart the image is servable again only once the transcript re-read
    has re-registered it.
  - **Keys are occurrences.** An image's React key is its slot (owner identity plus ordinal), never its
    content, so repeated images do not collide. An attachment dialog opened on the optimistic echo also
    stays open when the host's message replaces the echo.
- `activity` — one contiguous run of routine work stays one **collapsed outer disclosure** whose header
  summarizes every atomic step (thinking blocks + routine tool calls). Expanding it preserves tools before
  the first thought as direct rows, then renders each non-empty thinking block as a nested disclosure. When
  that block's first non-empty line is a complete standalone Markdown strong span (`**…**` or `__…__`),
  its folded header surfaces the model-authored inner text in place of the redundant visible `Thinking`
  label, using the row's ordinary inherited weight while retaining its default text colour, before the
  trailing tool/character metadata; the teaser truncates before that metadata and
  disappears when expanded, where the disclosure retains the generic label and contains the exact text.
  Blocks without that convention keep the generic label while folded. Semantic breadcrumb and assistive
  labels remain `Thinking` in every state. Every following routine
  tool call stays under that thought until the next thinking block or activity boundary. Those thinking
  groups are siblings **inside** the outer run, even across assistant-message
  boundaries; the hierarchy is presentational, never invented pi entry parentage. A single atomic step
  still renders directly. Non-empty text, primary tools, and non-assistant turns break the outer run. Only
  its trailing instance carries the live ticker. Errored routine tools get **no special treatment**
  (deliberate — agents often recover; `ErrorTurn` and primary error-auto-expand are the safety nets).
- `backgroundCommandCompletion` / `subagentCompletion` — the **result** of background work at the
  point **the agent received it**: a `background-command-completion` or `subagent-completion` custom
  message, or — when the agent pulled a finished result itself — the terminal `get_subagent_result` /
  `background_command output` step (`pulledResults.ts`; only the first receipt per run, and never when
  the transcript also holds a push for that run, so transcripts written before the delivery fix keep
  their single row instead of gaining a second). The start (a routine tool call / a frozen `Agent`
  card), the live phase and the "finished, not yet looked at" signal live in Resources
  ([[submodule-web-chat-resources]]). Both render as **one collapsed row** in the Resources
  grammar (`BackgroundResult.tsx` wrapping `resources`' `ResultRow`, [[submodule-web-chat-resources]]):
  state, run time, exit badge or usage counters, and a one-line teaser (the command's last output line,
  the report's first line). **Always collapsed by default, failures included** — the red state carries
  the signal and the agent's reaction follows directly; the old always-open 240px log read as an
  unexplained box. Expanding shows the bounded excerpt (escaped plain text, wrapped, natural height, no
  inner scroll) or the report Markdown without pi-subagents' `Subagent "x" (id) status:` header. The open
  action comes from `ChatActions.resultOpener`: it opens that resource's **preview tab** (*Resource tabs*) —
  a command only while the client holds it (the snapshot's window or a page loaded past it), a subagent
  always (its transcript needs only ids); a command it does not hold has no action. A row whose
  details carry a `delivery` marker leads with whether the agent received it ("Agent received") or will
  react with the user's next message (`appended`). The rows never infer current resource authority.
  Never folded into activity groups.
- `reviewFix` — a `todo-review-fix` custom message (#363): a plan-review verdict's fix request the host
  delivers to the worker chat as **structured `ReviewFixDetails`** (not a synthetic user turn). Rendered as
  a compact `ReviewFixCard` (`turns.tsx`, `data-testid="review-fix-card"`) — a one-line summary
  (`Requested a fix on “<title>” · N findings`), the optional feedback note, and the findings as
  fold-out comments via the shared `ReviewPackageComments` (`ReviewPackageComments.tsx`, the fold-out
  row primitive), path/lines pre-resolved server-side. That shared list + the `ReviewFixComment`→
  `ReviewPackageItem` mapping (`reviewPackage.ts`) are reused by the review-package card and the
  `request_review` verdict card ([[submodule-chat-tools]]).
  Distinct from the file-chat review-comments card above: that path stays a `<review …>` **user** message
  parsed by `reviewPackage.ts` (own `review-package-*` testids); only the todo-fix path is structured.
  Never folded into activity groups.
- **Round openers.** A round opens at a user prompt *or* at an incoming event that wakes the agent on
  its own — a background result or a `reviewFix` request (`opensRound` in `rows.ts`; its message-level
  twin `opensChatRound` in contracts is what the host cuts artifact round markers by, and a hydration test
  keeps the two in step). Before this, a
  result arriving after a settled round silently merged into it: that round's divider vanished and
  reappeared below the reaction with the whole background wait in its elapsed time. Now the earlier
  divider stays put, the reaction gets its own divider timed from the event's message timestamp, and an
  opener never closes a round itself (a user-stopped result with no reaction gets no divider). The same
  boundary drives `deriveMessageActions` and receipt matching. The persisted `delivery` marker decides
  which results are openers, so live and hydrated chats agree: `run` (delivered into a run already
  going — the common case since results arrive at the agent's next step) stays inside its round and
  does not end the narration before it as a final answer; `wake` and a result without a marker (older
  transcripts) open one; `appended` (shown without waking — a stopped result, or one held when the
  user stopped the parent) is unanswered, so the round closer goes before it.
- `divider` — the round-end summary (`TurnDivider` + pure `turnDivider` deriver), anchored the instant a
  round ends. It is **one footer line centered between two thin rules**, led by the outcome and time —
  “Done in 42s”, “Stopped after 5s”, “Error after 12s” — then tool-call count and the round's chips, each an `InlineButton` set in the line's own type
  ([[module-ui]] § Inline actions). In a narrow column the items wrap as whole units and the rules shrink away. The store's textless success
  marker renders no row; it times the round and marks it done. The
  outcome comes from the round's last reply first (a failed or `aborted` reply), then the closer, so a
  reloaded chat, which has no success markers, reads the same as a live one. Only a closer error (one with a
  `failure`) counts; a failed rename or an extension notice never relabels a round. A round cut short
  by a steer (last reply `toolUse`) has no outcome and keeps the plain time — except a reply ending in a
  qualifying suggestions call (`endingSuggestionsCall`, the predicate the chips use, *Composer
  suggestions*). In rounds recorded before the call moved ahead of the final answer, that call ended
  the run, so a reloaded round reads done like the live one. A
  generic "`toolUse` with every result in" rule was rejected: pi persists no `terminate`, and a crash
  after an ordinary tool batch looks the same. Times under 1s are dropped;
  an instant error with nothing else to report is the bare rule. The written files show as **two chips
  split by owning tool** — “N specs” and “N files changed”. The split is a **partition** (a path lands on
  exactly one side, never counted twice) computed in the deriver from the injected `isSpec` predicate — the store's
  `specPathMatcher` over the workspace's spec graph, plus `spec_create`'s target, which is a spec by
  construction even before the graph snapshot catches up. Why it matters: a spec is often **gitignored**
  scratch (`.thinkrail/context/`), so counting it as a "changed file" deep-linked the user to a Changes view
  that structurally cannot show it. Each chip now routes to the panel that owns the artifact.
  **Every chip is a disclosure, whatever its count**: it expands the round's set as a list right here in
  the transcript (`ArtifactChip` + `ArtifactList`), each row deep-linking one path. A chip with one
  artifact expands a one-row list too, so a click on a chip always means "show the round's list" and
  opening a file is always a row click. *Superseded (2026-12, user-settled):* a one-artifact chip used to be
  a direct deep link, so the same click sometimes expanded the chip and sometimes navigated away. The set is kept in the chat rather than framed over the panels on purpose: it belongs to *this
  round*, while the panels show *now* — a round from days ago would mark rows that have since moved on (or,
  for Changes, are no longer in the diff at all). It also keeps the count honest: clicking "5 files changed"
  can never quietly surface just the first one, and the handlers take exactly ONE path, so nothing
  downstream has to guess which of several the user meant.
- A third chip, **“N artifacts”**, lists what the round left in the artifacts folder — which the git receipt
  below cannot see, the folder being ignored. `ChatTranscript` hands `deriveRows` this chat's
  `sessionRoundArtifacts`: the live artifacts whose host **round markers** ([[submodule-server-artifacts]])
  include one of this chat's rounds, filtered to what the Artifacts view in use shows
  (`selectArtifactsRoundFilter`): the published files under Outputs, the results under Smart, every
  artifact file under List and Tree — so the chip and the panel never disagree. A round keeps those whose marker falls in its window — the same
  opener-to-next-opener rule as the receipts below; the host stamps a round with the delivered prompt's own
  timestamp, so a follow-up queued into a running agent gets its own round — and a later round that touches
  a file again lists it too without taking it from the earlier one. Rows are named by their path inside the artifacts folder; the chip reveals the
  Artifacts tool and a row opens its file through the transcript's `onOpenFile`.
- The chips are a **switch, not independent folds**: at most one list is open, choosing another
  side replaces it, and re-choosing the open one clears the selection. That invariant is *structural* — the
  divider stores the **selected key** (`useSelection`, one entry per divider row), so no state exists in
  which both are expanded. Expanding also **reveals the owning singleton side tool** (`onReveal` → the
  store's arrangement-agnostic tool-reveal intent, with `focus: false` so keyboard focus stays on the chip
  and Tab still reaches the list) without surfacing any path, which is what makes the pair
  read as switching between Specs and Changes; closing is “never mind” and leaves the tool where the user
  last sent it.
- **The host's turn receipt beats tool arguments.** `deriveRows` also takes **this chat's** recorded agent
  runs (`store.turnsByWorkspace` filtered by `sessionId` in `useDividerSources`, shared by `ChatTranscript`
  and the composer's outcome flash — a workspace's other chats write files too); `matchTurnReceipt` joins them to a round by the run's start time, from the
  round's opener up to (excluding) the *next* opener. Both timestamps come from the host, and pi timestamps
  the user message before starting the run, so no clock-skew allowance belongs here: shifting the
  interval backwards steals receipts when prompts are less than a second apart. The canonical user echo
  replaces the optimistic message while retaining its row identity and attachment labels, so live receipts
  use the host clock even when the browser clock differs. When a round has a receipt
  the files chip lists *those* paths with per-file `+/−` counts and reads `N files changed · +a −r` —
  tool arguments miss shell writes, formatters and renames, while the snapshot is what the agent actually
  left behind (see the server `turns` SPEC). Tool paths are canonicalized against the workspace before
  merging receipts; `spec_create` classification survives a pending graph refresh, so one spec can never
  appear in both chips or twice under absolute and relative paths. Several runs in
  one round (a steer, a retry) merge into one receipt spanning the first run's base tree to the last run's
  head tree under its own scope id (`first..last`), so it never shares a review tab with the last run alone. A **Review turn** chip appears beside the files chip and calls `onReviewTurn(scope)`, which
  `ChatTranscript` routes to `requestChangesView(workspaceId, null, scope)`: the Changes panel adopts the turn
  scope and opens the review tab for it; the chip's `+a −r` is summed over the files it counts (specs
  are their own chip), and a multi-run round's per-file stats are the last run's for that path — the
  review tab shows the true first-base → last-head diff. Without a receipt (older host, zero-change run) the divider
  behaves exactly as before; a receipt whose snapshot has since been pruned still renders (the client cannot
  know), and the pruning surfaces only when *Review turn* is clicked — as the review tab's scope-aware
  `UNKNOWN_COMMIT` notice.

- `continuationRequest` / `handoff` — the two host-authored cards of **Continue in workspace**
  (`isContinueInWorkspaceRequestMessage` / `isChatHandoffMessage`, both open a round like `reviewFix`):
  `ContinuationRequestCard` names the target project and shows the operation's host-owned phase from
  `ChatActions.continuationOf` — asking, summarizing, creating, "Continued in a new workspace" with
  **Open** (`openWorkspace`), or the failure reason / "host restarted" with **Retry**
  (`retryContinuation` asks the host again for the same project); `HandoffCard` renders the clamped
  summary as Markdown under "Continued from “<title>”" with **Open the original chat**
  (`openHandoffSource`, which opens through `openWorkspace` once it has the Chats container's id). The
  renderers stay props-driven: `ChatTranscript` supplies the actions and the phase lookup from the
  store's `chatContinuations` slice, and the app-integration module **`continuations.ts`** owns every
  continuation read and the follow (it never imports `panels`, which reuses it). The card's lookup is a
  pure store read; an effect in `ChatTranscript` over its cards' operation ids and the welcome generation
  asks `chat.continuationStatus` for each one the slice does not know (a reload) — once per connection
  (`refreshContinuation`, keyed by the welcome generation), so a read that failed is asked again on the
  next connection, never on every render; after each welcome `useContinuations` — mounted once by
  `Shell` — asks again for every operation still `requested`/`summarizing`/`creating` and every one this
  client started, card or not, so a disconnect cannot strand a card mid-phase. A reply is installed only
  on the connection it was asked on and only if no push replaced the record meanwhile (the push is
  newer); the host's `CONTINUATION_UNKNOWN` (neither held nor linked — a restart lost it mid-flight)
  becomes `lost`, or drops a started-here operation no card shows. Only the initiating client follows
  `started` (`followContinuation`, once, through `openWorkspace` — a follow a reconnect overtook is armed
  again and followed on the connection that overtook it), and a failure is told once. A Retry from the
  card (`requestContinuation`) registers the new operation as initiated, so this client follows it like
  the original gesture.

Row/step ids are stable across streaming snapshots (the outer run's first atomic-step id, each thinking
block's message-anchored index, and each tool's own id — pi appends, never reorders), so fold state survives
re-derivation and virtualization: **every fold surface (outer activity groups, nested thinking groups, tool
rows, `ToolCard`, the divider's artifact chips) records manual toggles in the shared `foldState` cache**
(`foldState.ts`, keyed by row/step id. Two hooks over that module: **`useFold`** for independent booleans,
and **`useSelection`** for a single-choice group — the divider's chips, which store the *selected key* under
`${rowId}:artifacts` rather than a boolean per side, so "only one list open" cannot be violated;
the `AskUserQuestionCard` pattern, see [[module-ext-ask-user-question]]; deliberately
never evicted — growth is bounded by manual toggles). A manual toggle always wins — over auto-expand
defaults *and* over a virtualization remount. `FoldGeometryProvider` is the transcript's explicit pre/post
change seam: every fold header registers a stable row-derived id through `useFold`, including `Collapsible`
and fallback-driven auto expansion/collapse. It routes detached anchor stabilization through
`ReadingBandController`'s single motion channel and refreshes from the changing row's measured geometry.
The correction lands in the change's first frame (the motion's frame, the row's resize observation as
backstop), never in the React commit: a commit-time `scrollTop` write reaches Virtuoso's synchronous scroll
handler before its ResizeObserver measures the changed row, so it windowed stale sizes — an above-viewport
expansion emptied the list and remounted every row, including the reader's anchor, within one frame. The
correction is still pending only until that first frame or backstop write: native input or a newer fold change
arriving before it applies it exactly once (a newer change thereby accepts a synchronous, pre-measurement write
for the overlap). Afterwards nothing is pending, so a resumed stabilization interrupted again never re-applies
it over reader movement whose scroll event is not yet handled.
A wholly offscreen disclosure preserves the visible transcript by its own row-height delta. If a sticky
breadcrumb collapses the disclosure body that contains the reader's viewport, that content no longer has a
surviving anchor, so the collapsed original header takes its place at the viewport boundary. Reader input or
a newer reveal supersedes only the stabilization's scroll leg and cannot strand an in-flight runway release.

**Message-order projection.** `deriveRows` remains canonical and chronological. The pure
`projectRows(rows, chatMessageOrder)` partitions that sequence at user rows (a pre-user notice span is its
own group); oldest-first returns the input unchanged, while newest-first reverses the group order **and**
every group's top-level rows: `1,2,3 | 4,5,6 → 6,5,4 | 3,2,1`. Stable row ids survive verbatim, so folds,
flashes, tool state, and history anchors do not fork. The projection never reaches inside one row: Markdown
paragraphs/code, a tool card body, review-package comments, and an Activity row's own disclosure hierarchy
retain their semantic order. Virtuoso and DOM traversal consume the projected rows; Pi turns, persistence,
stream status, and every non-presentation derivation remain chronological. `chatPreferences.ts` owns the
closed preference and its oldest-first default, then hydrates the store before React mounts. Browser clients
read/write a host-qualified localStorage key and synchronize that key across same-origin tabs; a native shell
may inject the same narrow string-storage adapter under its stable backend-profile/window identity so a
dynamic loopback port cannot erase the preference on restart. It never enters `AppConfig`, so choosing
newest-first cannot change another browser, device, host, or native window.

**Sticky activity breadcrumb.** While the transcript's top visible content remains inside expanded
Activity → Thinking → tool disclosures whose original headers have scrolled above the viewport, one
opaque compact row overlays the scroller with that active root-to-leaf path. Segments join only after
their own header crosses the top, leave at sibling/end boundaries or when folded, and include the active
leaf tool. A segment label scrolls and focuses its original header just below the sticky row without
changing fold state; its separate chevron writes through the existing fold-state source. The trail is
always one line: metadata truncates before names, then a narrow pane preserves the outermost and active
segments while compressing middle ancestry to `…`. It never reflows transcript content, creates parallel
navigation/fold state, or disturbs Virtuoso's mode-aware latest-edge, reading-band, and jump-to-message behavior.
The root-to-leaf labels and chevrons are distinct keyboard targets in a labelled navigation region; visual
entry/exit obeys reduced motion.

**Transcript keyboard model** (`transcriptNavigation.ts`, `useTranscriptNavigation.ts`, `TranscriptItem.tsx`).
The transcript is one Tab stop: the Virtuoso list is a labelled `role="feed"` of focusable `<article>`s —
every row, plus each step of an expanded Activity and each tool of an expanded Thinking step — all
`tabIndex=-1` (focused only by the model; the feed's Tab handling enters on the cursor item, so no article
is tabbable on its own, which Biome's non-interactive tabindex rule requires) with the cursor marked
`data-transcript-current` (the shell's landing skips a remembered item without it). Articles in a feed, not tree items: items hold rich
content and their own controls, which a treeitem's name would flatten and its role forbids; rows carry
`aria-posinset`/`aria-setsize`, and expansion stays on each item's existing toggle (`aria-expanded`).

- **Built from data, not the DOM.** The visible items derive from the projected rows plus the fold cache
  (`foldOverride`), in visual order for both message orders (rows reverse, steps inside a row never do),
  so a move can target a row Virtuoso unmounted. The sidebar trees' rule (`lib`'s `resolveTreeMove`)
  resolves → and l (expand, else first child), ← and h (collapse, else parent); Enter toggles.
- **Reading keys** (user, 2026-11-20; `@thinkrail/ui/reading`, [[module-ui]]). ↓/j and ↑/k **scroll
  before they step**: while the current item's own extent (`ownReadingSpan`: up to its first nested item,
  so an expanded group's header steps into its steps) reaches past the viewport edge in that direction, the feed
  scrolls `READING_LINE` (40 px), clamped so the edge lands exactly in view; only then does the cursor
  move to the neighbouring item, revealed minimally (a short item whole, a tall one its near edge plus a
  line), so a tall message is read to its end instead of skipped. A cursor item wholly off screen
  re-anchors to the first (↓) or last (↑) visible item without scrolling. Space/PgDn and Shift+Space/PgUp
  scroll a page (`readingPage`: the viewport less a line) and keep the cursor while its item still
  shows, else move it to the first visible item. g/Home and Shift+G/End go to the ends: the cursor
  takes the first or last item and the feed scrolls to that extreme — an item of a latest row through
  `scrollToLatest`, so reaching it re-follows; a history edge at once (a mounted target takes focus
  synchronously, so Home then j still walks from the first item). A history bottom then converges:
  `revealRow` aligns the last row's end and, on "found", the feed takes the exact extreme again — one jump
  uses Virtuoso's estimated `scrollHeight` and stops short of history taller than its estimate; a top
  needs no second pass, as nothing above `scrollTop` 0 can grow. Line and page scrolls are
  keyboard-provenance scrolls through the scroll hook's `keyboardScrollBy` / `scrollPage` (a reader
  moving toward history detaches, one reaching the latest edge re-follows), never `revealElement`.
  PgUp/PgDn used to jump to the farthest mounted item in a viewport (replaced, 2026-11-20). Keys are
  unmodified, IME-safe and read only on the article itself (inner controls keep theirs). The arrow twins, the reading twins g / Shift+G (`reading.top` /
  `reading.bottom`, shared scope `reading`), C (`transcript.copy`) and O (`transcript.open`) are
  rebindable local keys of scope `transcript` ([[submodule-web-keybindings]], *Local keys*), matched by
  physical `code` (a Russian layout's `с` copies) through `useLocalKeys`, which `useTranscriptNavigation`
  hands the controller on every render; the arrows, Home/End, PgUp/PgDn, Space, Enter and Esc are
  locked. Expansion clicks the item's own toggle (`data-activity-node-toggle`, `data-chat-item-toggle`),
  so fold-geometry preservation still runs.
- **Item actions.** C copies the message source, a thought's text or a tool call's result text (nothing
  for an Activity group, a running tool or a skill/review card) with a "Copied" toast; O opens the path of
  `read`/`edit`/`write` and the single-spec tools (`spec_create`/`spec_get`/`spec_update`) through the same
  `onOpenFile` preview open a click uses; Shift+F10 / Menu opens a keyboard-anchored `DropdownMenu` with
  the applicable Expand/Collapse, Copy, Open file, and focus returns to the item. A context menu was
  rejected: it would take native right-click copy. Esc returns to the composer through `refocus()`, draft
  and caret intact. **Esc on the parked feed does nothing** (user, 2026-11-16) — not even
  `preventDefault`, so no other listener reacts — and only an item's Esc returns: an extra Esc after
  leaving the composer never throws the reader back into the field; `Mod+L` returns. **While a docked
  question waits**, Esc on the feed or an item goes to its `[data-focus-claim]` instead, revealed
  (`focusAndReveal`; unconfirmed with the user, the recommended answer): the question is the chat's focus
  home. The controller learns of it through the `waitingQuestion()` option `ChatView` passes down (the
  dock's claim, else `null`), and `transcriptKeyAction` turns Esc into `question` when one waits.
- **Scrolling stays the controller's.** A line step reveals a mounted target through `keyboardScrollBy`
  (above); a Tab or ←/→ target that sticks out is revealed with `revealElement` (`nearest`,
  user-navigation; nested items keep the breadcrumb inset in both), an unmounted one with `revealRow`
  and focused on "found"; an unmounted latest row itself returns to the edge instead, so
  reaching the newest item re-follows rather than detaching. Focus always uses `preventScroll`, and a
  target already on screen only moves focus, so walking visible items never detaches a following reader
  — except on the latest row: a keyboard expand there (→/l, Enter, the menu's Expand) and focus entering
  one of its nested steps leave follow through the scroll hook's `leaveFollow` (`readerLeft` while
  following). Nothing scrolls and a working agent shows **Follow response**; an in-view `revealElement`
  was rejected because its reveal releases a working chat's runway, which can move the view. Both are
  explicit reading actions: following the growing row to its edge would carry the focused header or step
  off screen, and leaving before the toggle lets the fold anchor hold the header. Detaching only through
  a reveal made the outcome depend on whether the expand's growth was measured before the next key
  (PR #1382; flaky on a short, terminal-open chat).
- **Virtualization.** When the focused item's row unmounts (a wheel scroll), its layout cleanup moves
  focus to the feed (`tabIndex=-1`, no ring) before the browser drops it to `<body>`, so the shell's
  recovery never sends it to the composer. The cursor survives; the next navigation key or Tab on the
  feed reveals and refocuses it, and a cursor inside a group that was folded falls back to its nearest
  visible ancestor.
- **Tab.** Entering from outside lands on the cursor item when it is on screen, else the newest message,
  else the topmost visible item, so Tab never scrolls the reader away. Inside, Tab walks only the focused
  item's own controls — natively when the browser's next stop is one of them, so focus scrolling keeps its
  keyboard provenance — and the next Tab leaves to the first stop after the transcript (Shift+Tab: before
  it). Other items' controls stay pointer-focusable and are skipped by intercepting Tab, not by rewriting
  every control's `tabIndex`, which streamed, expanded, remounted and extension-rendered controls would
  each have to keep in sync. The cursor item carries no `data-focus-default`: the composer stays the chat
  region's default landing, and F6 returns to the item through the region's remembered focus
  ([[submodule-web-shell]]) — **unless a docked question waits**: its `[data-focus-claim]` (the current
  option) wins F6, Mod+1…9 and the recovery safety net, so the keyboard lands where the agent is blocked.
- **Ways in.** A bare Esc in the composer with no mention or slash menu, no slot session open and no live
  table or code block claiming it (*Live tables*, *Live code*) leaves it
  for the feed: the feed carries `data-focus-park`, the shell's landing for a field's Esc
  ([[submodule-web-shell]], *Esc leaves a text field*), so the composer has no code for it. Focus rests on
  the feed with no ring and the draft and caret stay; `F` starts hint mode at once and ↑/↓ or j/k start
  walking from the cursor (the parked-feed rule above), the page keys page the feed without a cursor and
  g/G/Home/End go to an end with it. **While a docked question waits** the same Esc,
  draft or not, lands on its `[data-focus-claim]` (the shell's landing prefers a claim to the park), and
  the card's own Esc returns to the composer, so Esc toggles question ↔ composer (user, 2026-11-17). A
  plain Shift+Tab in the composer (no template slots, no open menu) goes to the docked
  question's `[data-focus-claim]` when one waits (`Composer.onShiftTabOut`, wired in `ChatView`, revealed
  through `focusAndReveal`), never to its Skip button, which the browser's own order would reach first. In the composer, Mod+↑ (`composer.enterTranscript`, rebindable; checked before plain ↑ recall) focuses the newest content item (a
  trailing round divider is skipped) when the draft is empty or one visual line, or the caret is already at
  its start; otherwise it first moves the caret to the start. PgUp/PgDn there page the transcript with
  keyboard provenance (the same `readingPage` as the feed's) and keep focus. `ChatTranscriptHandle.focusNewest()` / `scrollPage()` are the seams.
  **Latest** activated from the keyboard (`detail === 0`) parks focus on the feed, returns to the edge and
  focuses the newest item once it mounts; **Stop** refocuses the composer explicitly; a jump-to-message
  focuses the row it revealed.

## Extension point — the tool registry

`toolRegistry.tsx` is **THE extension point**; a tool has two decoupled sides joined by **tool name**:
the **capability** registers with the pi session server-side (custom tool or pi extension/skill), the
**presentation** registers here. The registry `Map` and fallback renderer stay app-local;
`extensions/registerWebExtensions()` feeds the ordered descriptors from `extensions/registry.ts`
into it at app bootstrap (`main.tsx`), before any lazy view loads: the plan and review panes derive
interaction state from the registry's `interactive` registrations, so the registry must be complete before
the first transcript is read, not only once the chat view mounts. Built-in app renderers retain their local
side-effect registrations (`tools/register`, loaded with `ChatView` and with `ResourceTab`, whichever entry
chunk mounts first).
Render contracts (`ToolRenderProps`, `ToolStatus`, registration metadata) and pure argument/result
helpers come from `@thinkrail/extension-api/web`, not chat internals. `Markdown` imports the named
`MermaidView` from `@thinkrail/ext-visualize/web` for fenced mermaid; highlighted fences and `CodeBlock`
remain app-local. A registration is:

- a **renderer** (the specialized card body; `ToolRenderProps` carries `toolCallId`/`args`/`result`/
  `status`/`workspaceRoot`/`streaming` plus an optional shell-injected `onOpenFile` callback — enough to
  stay props-driven; the common invocation seam decorates its completed canonical image results
  consistently), plus optionally
- a **`summary`** — a pure one-liner for collapsed headers and activity-step rows,
- a **`chrome`** — `"card"` (default, the `ToolCard` frame) or `"bare"` (owns its frame; for
  interactive/primary tools like `ask_user_question`),
- for **built-in** registrations only, a **`frame`** (`BuiltInToolOptions`, read through `getToolFrame`) —
  `"card"` (default, the bordered elevated box) or `"row"` (the same `ToolCard` without box: a header
  line styled like an activity step and the expanded body indented behind a hairline; `Agent` uses it).
  It is host-local so the extension contract does not grow for one presentation choice,
- a **`width`** — `"column"` (default) or `"content"` (the frame may grow past the transcript column; see
  *Content-width blocks*), read through `getToolWidth`,
- **`interactive`** (fill `ToolRenderProps.interaction`, below) and **`dock`** (with `interactive`: a call
  the host awaits renders in the interaction dock, the transcript row as its stub — read through
  `isDockedTool`),
- **`composerSuggestions`**: a reader whose strings become the composer's suggestion chips when the call
  ends a finished turn (*Composer suggestions*, below), read through `readComposerSuggestions`,
- **prominence metadata** — `prominence`: `"routine"` (default, incl. unregistered tools — enters the
  outer Activity run, directly before the first thought or under the current nested Thinking disclosure)
  or `"primary"` (escapes the fold; `"bare"` chrome implies it **unconditionally**, even
  over an explicit `prominence: "routine"` — a self-framed renderer can't live inside a fold's step
  rows, so a misregistration must not silently break the fold), and `defaultExpanded` (a
  primary card renders expanded once complete, e.g. `visualize`). Read through the single
  **`resolveProminence`** seam — where a per-user override map (settings) can plug in later.

Every registry read (renderer, summary, chrome, width, prominence) goes through one resolver: the exact tool
name — a built-in registration first, else, among installed extensions whose renderers are currently
registered, the one listed first by the host (the accepted loading window is in
[[submodule-web-extensions]]) — else the longest app-local prefix registration
(`registerToolRendererPrefix` — today only `mcp__`, because pi names MCP tools per server), else the
default. A built-in exact name always wins, an empty prefix never matches, and
extension descriptors stay exact-name only. An installed exact name that the extension's own server half
registers never takes a name under an app prefix — the host's MCP tools beat an installed one on the
server — and the loader never registers an installed renderer for a name the host keeps over that
extension's server half (its `web.shadowed`). A card for a tool the extension's server half does not
register is the extension's documented purpose and is accepted: a web half may draw a host MCP tool
(`mcp__<server>__<tool>`) or a host tool that has no card of its own (`set_title`, `grep`), while the host
still runs the tool; only a built-in card is never replaced.
The order mirrors which tool the server actually runs (built-in
tool-name precedence, host-owned tools before installed ones, then pi's first registration wins), so a
card does not draw over another tool's result outside that window.

**The registry is subscribable.** Installed web halves register after first render
([[submodule-web-extensions]]): `reserveInstalledOwner(owner)` fixes an owner's precedence slot when its
load starts (host-list order, independent of which bundle finishes first),
`setInstalledToolRenderers(owner, toolRenderers)` replaces that owner's set atomically in its slot, and
`removeInstalledToolRenderers(owner)` drops it and its slot, revealing the next owner of the same name (a
failed load instead keeps an empty set in its slot).
Every change publishes a new immutable `ToolRegistry` snapshot (with a `revision`). Readers take it through
`useSyncExternalStore` hooks — `useToolRegistry()` for derivations, `useToolRenderer(name)` for the
renderer itself, `useToolRegistryRevision()` — and pass the snapshot as the optional trailing `registry`
argument of every resolver and derivation (`deriveRows`, `deriveInteractionStates`,
`latestPendingInteraction` / `dockedInteraction` / `pendingInteraction`, `sessionGlance`,
`estimateChatRowHeights`, `deriveMessageActions`, `deriveComposerSuggestions`, summaries, chrome, width,
prominence, docking). A version counter beside an
unchanged `getToolRenderer(name)` call is not enough: the React Compiler memoizes that call by its
arguments, so the snapshot has to be an argument. The structure matters too: an unregistered tool is a
routine step inside a collapsed activity group, so a late primary registration turns it into a card row
and its removal turns it back. Without the argument the live snapshot is read, which keeps imperative
callers and tests unchanged. Built-in registration at bootstrap behaves as before. In dev, registry state
lives in `import.meta.hot.data`, so a hot update of the registry keeps every registration.

Unregistered tools fall back to `DefaultToolRenderer`. **Every renderer renders inside its own
`ToolRendererBoundary`** — in `ToolRendererBody`, in the composer dock (`DockedTool`) and on the plan page
alike, built-in or installed: a
renderer that throws shows `DefaultToolRenderer` for that one row (chat wraps it in
`data-testid="tool-renderer-fallback"`) while the card chrome, result images and every other row keep
working. The boundary gives the renderer another try when the renderer identity (an update), the
`toolCallId`, the call's `status` or its `streaming` flag changes — so a card that threw on partial arguments
renders once streaming ends or the result arrives (a result lands with the status change) — but not on
other prop changes such as each streamed argument delta, so a permanently broken card retries a bounded
number of times per call rather than on every render. It reports
through `components`' `reportBoundaryError` (reportId `tool-renderer`, classifier only) **once per renderer
function**, so a broken card in fifty rows is one report. A registration's `summary` runs outside any
boundary (card headers, activity steps), so a throwing summary reads as no summary and reports once
(`tool-summary`); a throwing `composerSuggestions` reader likewise reads as no suggestions
(`tool-composer-suggestions`). Effects and event handlers are not caught by a boundary; they reach the window-level
error reports. A new render site of a registered renderer must keep the boundary.

A tool that needs user input mid-run takes one of two routes:
- the extension-UI bridge (`pi.extensionUi` → `ExtUiPrompt`, below);
- for a rich inline card, rendering from its `toolCall` args and replying through the props-only
  **`ToolRenderProps.interaction`**. `ToolRendererBody` fills it through `useToolInteraction`
  (`toolInteraction.ts`), and the plan page does the same for its card. The adapter reads `ChatActions`,
  `interactionState`, the fold-geometry context and the store's `protocolVersion` (passed as
  `hostProtocol` so a renderer can withhold an affordance an older host cannot serve), binds
  `focusTranscript` to this call's `focusToolCall`, and fills `interaction` for every tool whose renderer
  is registered `interactive` (`isInteractiveTool`) — it knows no tool by name. It hands the docked call's
  transcript row `placement: "stub"` (the context's `dockedToolCallId`) and the dock's copy
  `placement: "dock"`. Its `state.accepting` is
  true only while the host's `needsInput` names this call (`awaitingToolCallIdOf`, carried in the
  interaction context; a pre-v93 host's `kind: "question"` / `question:<id>` is read the same way for one
  compatibility window) or no host state has arrived yet, so a call the host is not waiting on (another
  package's same-name tool, a call to the switched-off tool) cannot submit a response. `respond(value)`
  forwards the value as is through the transport's `respondToTool` (`session.respondToTool`, or the
  retired `session.answerQuestion` below `TOOL_RESPONSE_PROTOCOL_VERSION`); the tool validates its
  shape. The renderer never reads those contexts itself.

Worked example: the `ask_user_question` flow in [tools/SPEC.md](tools/SPEC.md).

**Extension dialogs ask inside the chat, never in a modal** (`ExtUiPrompt.tsx`). Every pi
`select`/`confirm`/`input`/`editor` request renders as an inline prompt under the shared
`AttentionLine` (`@thinkrail/ui/attention-line`: "Your input is needed · Agent is waiting", also used by
`ask_user_question`): a select is
one button per option in the extension's order with no extra Cancel (a chat message is the escape: the
host cancels every pending dialog when it accepts a user message, and the prompt says so in a footer
hint — "Sending a chat message cancels this request."), confirm is Cancel/OK, input and editor a field
plus Cancel/Submit. The title's first line is the question and names the region and its fields
(`aria-labelledby`, the hint as `aria-describedby`); later lines are muted supporting text, so a host
can add context without a contract field. Option buttons (`Button outline m`, the button system's one documented wrapping exception) wrap long
labels, and below a 28rem prompt
(`@container` / `@max-md`) every row stacks into one column so no two choices sit side by side by
accident (the MCP order keeps Deny furthest from Always allow). It never takes focus from the composer.
**Arrival:** `ChatTranscript` keeps one always-mounted polite live region outside virtualization and
fills it a frame after each new request ("Your input is needed: <question>"), once per request. An
anchored prompt reveals itself once (`revealChatElement`, `automatic-attention`, `block: "nearest"` under
the breadcrumb inset; the first pointer/key/wheel yields), and only if it mounts within two frames of its
request arriving in an open chat view; a view opened with the request already pending never reveals it.
The live region and the needs-input marker still tell the user. A later reveal would take the reader away
from where they scrolled or jumped, for example a Jump-to-message that lands near the card. The second
frame is margin: a tool row that arrives with its dialog had its card mounted before the first frame in
every measured Chromium run (prod and dev, up to 6x CPU throttle). *Trap:* a StrictMode re-run, or a new
tool row that Virtuoso draws a commit late, queues the prompt's frame after `ChatTranscript`'s, so the
prompt decides when it mounts (`PendingExtUi.revealOpen`) and `ChatTranscript` only closes the window.
**Bounds:** the docked prompt is capped at 60% of the chat height (`max-h-[60cqh]`); its body (question,
field, select options) scrolls while Cancel/Submit and the hint stay put, and the editor is capped at
40%. On the way out, answering unmounts the focused control, so
when the prompt still holds `:focus-visible` focus it hands focus back to the composer
(`ChatActions.focusComposer`) instead of stranding it on `<body>`; a tap/click answer leaves focus alone. `ChatTranscript` owns the session's
`pendingExtUi`, its `session.extUiReply`, and `PendingExtUiContext`. The typed input/editor draft and
the reveal state belong to the request, not the prompt: folding a group open or shut, virtualization and
the dock-to-card move remount the prompt, and both must survive them; a reply or dismissal ends the
request and its draft with it. `usePendingExtUi` keeps both in a `WeakMap` in `useState`, keyed by the
store's request object, so a chat-view remount drops the draft. *Trap (#1357):* a `let` inside the memo
that builds `PendingExtUi` is not per request. The React Compiler creates closures that capture no
reactive value once per chat view, so every later input or editor dialog showed the last typed text, and
no anchored dialog after the first revealed itself. *Rejected:* the request id as the key (the host
numbers dialogs `extui_<n>` from 1 again after a restart). A request whose `toolCallId` is in the
rows (`rowsHaveToolCall`) asks **on that tool**: the tool shell — `ToolCard`, the routine step row and a
bare tool's wrapper — renders `ToolPromptSlot` under its header regardless of the tool's own fold, so no
renderer needs prompt code (the MCP approval included). A request carrying `toolInput` lists it **inside
the prompt frame**, between the question and the options: one `ToolArgList` row per argument (the
`key / value` list `McpArgs` shares), wrapping, bounded to 40vh with its own scroll — never truncated,
never behind "Show more" — so what is approved sits inside the box the user answers, whether the prompt is
anchored or docked. The tool card keeps the reader's fold. *Rejected:* auto-expanding the awaiting card —
the arguments landed outside the prompt, and a call the transcript does not hold (an MCP `codemode`
nested call) has no card at all. A collapsed Activity or thinking group shows just the awaiting step under
its header (`AwaitingStep`) and folds back once answered; it never writes fold state, so the reader's
manual collapse survives. Any other request (no anchor, or one the transcript does not hold) docks between the transcript and the composer (above the composer in oldest first, under the header's
composer in newest first), outside the virtualized list so it is visible in
both message orders. *Rejected:* keeping the modal for non-MCP extensions — every dialog had the same
"strange popup" problem, and an anchored prompt shows exactly what is being approved.

## Interaction seams

- **Transcript/shell split** — `ChatView` (the exported integration component) splits into a churn-isolated
  `ChatTranscript` child that owns the per-delta transcript rendering — subscribing (via `useShallow`) to the
  streaming runtime fields it renders from (turns, toolResults, currentAssistantId, toolResponses,
  turnIdByMessageIndex, isStreaming, settlementTick, hostState, syncedConnectionGeneration, eventRevision) —
  and owns the scroll container and
  rows — plus a chrome shell that reads only granular rarely-changing fields, so text/thinking/tool deltas
  no longer re-render header/composer/queue/dialogs; completion-ack, location-reveal, and the ask-focus
  scope live in the child (a private refactor; `ChatActions`/`InteractionStatesContext` are provided by
  `ChatTranscript`). The shell still reads `turns`/`toolResponses`/`toolResults`, but only through
  shallow-compared derived selectors (recent prompts, plan glance) that stay stable across streamed deltas,
  so it does not re-render on them.
- **Interaction dock** — the live form of a docked interactive call renders between the transcript and the
  composer stack (above it in oldest first, mirrored under the header in newest first), not
  in the transcript. The docked call is the session's latest pending interaction (`latestPendingInteraction`)
  whose tool registered `dock`, whose arguments are complete and that the host awaits (`dockedInteraction`:
  `awaitingToolCallId` unknown or naming it — the `accepting` rule). `ChatTranscript` derives it from the
  states it already computes, publishes `dockedToolCallId` in `InteractionStatesContext`, and **portals** the
  call's renderer (`placement: "dock"`, keyed by call, inside its own providers and `ResourceScopeProvider`)
  into an always-present, empty-when-idle `chat-dock` slot that `ChatView` places between the transcript
  region and the widgets / notices / composer (mirrored above the transcript in newest-first, *Idle island*). Inside `ChatView`'s size container its
  `max-h` is the *Question panel height* setting in `cqh` (`--question-panel-height`, set beside
  `--chat-transcript-width`), and as a shrinkable `min-h-0` item it lets the transcript shrink to nothing at
  100%. The transcript's scroller ResizeObserver keeps the latest edge pinned while following and the
  reading position while detached, so opening, collapsing and closing the dock need no scroll code.
  *Rejected:* a self-subscribing dock component in `ChatView` sharing the plan page's
  `PlanInteractionCard` — a second runtime subscription, a second provider stack and a second focus scope
  to reconcile with the transcript's. An unanchored extension prompt keeps its own dock inside the
  transcript region, above this one.
- **Composer suggestions** — a row of one-click next messages directly beside the composer (between it
  and the dock and notices; below the header in newest-first), rendered by `ChatView` for top-level chats only.
  Subagent transcripts never mount `ChatView`. `deriveComposerSuggestions` (`composerSuggestions.ts`)
  reads them from the transcript alone, so nothing new is stored. Chips show only when all of these hold:
  - the session is idle with nothing queued;
  - walking back over `system` turns and finished text-only replies (`stop`, no tool calls: the final
    message written after the call), the first other turn is a finished assistant message whose
    **last** tool call has a `composerSuggestions` reader ([[module-extension-api]]);
  - that call's result is `done`;
  - the message holds no interactive call;
  - the owning extension is switched on (registrations carry their extension's name).

  Any other later turn (an error, a retry, an unfinished or failed reply, more tool work, the next user
  message) clears the row, and a reload restores it. The final message comes after the call because
  text before a tool call can reach the user only as a server summary ([[module-pi-next-steps]],
  *Decisions*). Rounds recorded when the call came last qualify the same way.
  The row shows at most one chip per send key — nine — whatever a reader returns.
  A call that wasn't last in its message never qualifies: the work went on beside it. A click, or the chip's key, goes through `performSend(text, [], "send")`, the same
  draft-free path as Try again, so the composer draft survives. Shift+click, or the chip's edit key,
  instead puts the text into the input (`ComposerHandle.insertAtCaret`: the whole text into an empty
  input, else at the remembered caret with a separating space) and focuses it, sending nothing. A chip
  used by click or keyboard vanishes with the row; the shell's focus recovery then lands on the input,
  the chat region's `data-focus-default`, so the row needs no focus-list markup of its own. The keys
  are the rebindable **global** chords `suggestions.send1…9` (`Alt+1…9`) and `suggestions.edit1…9`
  (`Shift+Alt+1…9`, [[submodule-web-keybindings]]) and act **from anywhere except the terminal, the code
  editor (Monaco), an open dialog and hint mode** (user, 2026-11-20 — this reverses the earlier "only in
  the chat's input or conversation" rule, under which a chip could not be sent from the Files tree, a tab
  strip or the question card). Every mounted `ChatView` registers its chips — session, root element,
  strings, send and edit — in `suggestionTargets.ts` (`registerSuggestionTarget`, dropped on unmount);
  `shell`'s binder resolves the **target chat** at the press (`suggestionTargetFor`): the chat containing
  focus — even one without chips, so a press in one chat never sends another's — else the chat the shell's
  Mod+L / history target names (`selectHistoryTarget`: the active center tab when it is a chat, else the
  workspace's last chat tab), and consumes the press (`preventDefault`, a repeat does nothing) only when
  that chat shows chip N, so with no chip an Option chord still types its character
  ([[submodule-web-shell]], *Global chords*). A send leaves focus where it was; an edit focuses the input.
  Each chip leads with a small muted number (`Keycaps`, `aria-hidden`, so its name stays the text), and its
  tooltip caps and `aria-keyshortcuts` come from the resolved global chords, which `shell` passes down
  (`suggestionShortcuts`, like `landingChord`). The copy is host keys (`chat.suggestions.*`): the row is
  generic, and the extension supplies only the strings.
- **Structured tool-file navigation** — `ChatView` accepts an optional `onOpenFile(path)` from the shell and
  passes it through every `ToolRenderProps` path (routine, primary, card, or bare). The shared tool-file
  primitive offers that action only for a non-empty relative path or an absolute path contained by
  `workspaceRoot`; URLs, escaping relatives, and foreign absolute paths remain selectable text. Renderers
  source candidates only from explicit tool args/details — never regex guesses over Bash output, code, or
  prose. A standalone renderer has no callback and therefore stays inert. The callback's preview-slot
  semantics belong to [[submodule-web-panels]].
- **Tool file previews** — `ChatTranscript` wraps its row list in [[module-resource-renderers]]'
  `ResourceScopeProvider` with the chat's `{ workspaceId, sessionId }`, memoized on the two ids (one provider
  above the list, like the fold geometry). A tool card can then render
  [[module-resource-renderers]]' `ResourcePreview` for a workspace path and its review sends route to this
  chat — the renderer never learns workspace or session ids through props, and chat never imports panels.
- **`ChatActions`** — a React context (provided by `ChatTranscript`, `null` standalone): how a renderer talks
  **back** to the agent — or asks the integration layer to open something — without importing
  store/transport. Today: `respondToTool(toolCallId, response)` —
  it rejects when the host refuses (unknown/responded/superseded call), and the caller owns the failure UX —
  plus `focusComposer()`, for a renderer that resolves *itself*: it unmounts the control the user was
  standing on, and focus would otherwise fall to `<body>` and swallow every following keystroke (the same
  stranding the history overlay's dismiss refocus avoids). Only the card's own reply path (and its Esc) calls
  it. Plus `focusToolCall(toolCallId)` — the click hand-off: the transcript navigation's `parkOnToolCall`
  moves its cursor to the call's row (`rowIdForToolCall`) and focuses it without scrolling, or the feed
  when Virtuoso has unmounted it; `mayClaimFocus(toolCallId)` — false only for the question this
  session's last served composer-focus request won over (`selectQuestionMayClaimFocus`, below);
  `toolInteraction.ts` binds it per call, so the SDK's `mayClaimFocus()` stays argument-free; and
  `landingChord`, the resolved `region.next` label the shell
  passes `ChatView`. Plus `openSubagentTranscript(childSessionId)` — the subagent
  cards' transcript link (no provider → the cards hide the action).
  Plus `openWorkspace({ workspaceId, projectId, sessionId? }, gone?)` (`openWorkspace.ts`), the one way
  a card opens another workspace's chat: the `start_workspace` card, Continue in workspace's Open and
  follow, and the handoff's source. A workspace the store holds is activated under its own project while
  that project is open (closing a project keeps its workspace rows cached, so a held row alone proves
  nothing). An unknown one first reloads that project's `workspace.list` — `addWorkspace` drops a `workspace.created`
  push for a project whose list was never loaded — and is activated only if that read, on the same
  connection, shows it in a project still open, and only if neither a newer open nor any navigation while
  the list loads (the store's `isNavigationChange`, as the palette navigator watches — so away and back
  counts too) overtook the read: an overtaken open decides silently (`false`), so neither a slow list nor
  a Continue follow pulls the user back from where they went. A deletion-pending, vanished or unreadable
  workspace is never activated, and the user is told why (`gone`, a card-specific message); a reconnect
  that overtakes the read decides nothing (`null`), so the follow is armed again. Next to
  it sits `WorkspaceName` — an injected component that renders a workspace's **live** store
  name, so a renderer can show an up-to-date name without importing the store. The `start_workspace`
  card uses both and hides the open action when there is no provider.
  `openWorkspacesSettings()` (Settings › Workspaces) is supplied by `ChatTranscript` on every host for the
  `open_project` card's projects-folder link.
  `openProviderSettings()` (Settings › Providers) is supplied by `ChatView` on every host — the MCP
  cards' provider-backed sign-in and the subscription-limit `ErrorTurn` use it. `disableServerFallback()` is supplied only
  from `SERVER_FALLBACK_PROTOCOL_VERSION` (v126) and only consumed by the rejected-fallbacks `ErrorTurn`. The optional MCP actions —
  `readMcpOutput(toolCallId)` (`mcp.readOutput` for this chat) and `openMcpSettings()` (Settings › MCP
  servers) — are supplied (through `ChatTranscript`'s provider) only on an MCP-capable host;
  without them (older host, the plan page's provider, or `null`) the MCP cards hide Full output and Sign in
  ([tools/mcp/SPEC.md](tools/mcp/SPEC.md)). Optional `findModel(ref)` resolves a run's `provider/id`
  against the full model catalog (`ChatView` over `useModelCatalog`, hidden models included — a run may use
  one); without it a run label shows the raw reference.
- **Run model label** (`ModelEffortLabel.tsx`): `ModelEffortPill` is the model picker trigger's content
  (glyph · name · effort bars and level word), extracted so `RunModelLabel` renders a delegation run's
  model exactly like the composer pill: catalog name via `ChatActions.findModel`, else the raw
  `provider/id` with the level word but no bars (there is no model scale to place it on); the raw
  reference is also its tooltip. The picker's `thinking-selector` test id stays its own. A run
  without `thinkingLevel` shows the model alone; one without `model`, nothing.
- **Subagent transcript view** (`SubagentTranscriptPane.tsx` — an integration file):
  `SubagentTranscriptPane` renders a hidden child's **read-only** transcript with the
  same primitives (`messagesToRuntime` → `deriveRows` → `ChatTurnView`), fetched via
  `subagent.getTranscript` keyed `(workspaceId, parentSessionId = this chat, childSessionId)`. It is the
  body of a subagent's resource tab (*Resource tabs*), which the subagent cards'
  `ChatActions.openSubagentTranscript(childSessionId, roleName)` and a Resources row open as a preview. It renders under a `null` `ChatActions` provider so nothing inside can
  talk back (and a nested transcript link cannot exist). *Superseded (2026-12, user-settled):* the
  `SubagentTranscriptDialog` modal over the whole workbench — one way to read a transcript, and a tab can
  sit in a split beside the chat. Liveness comes from the
  **host** with each response: `subagent.getTranscript` carries the run's current registry `status`
  (absent once the host no longer knows the run — restart, dispose). The mounted pane keeps exactly one
  read in flight, scheduling the next ~2.5s poll only after a response while status is queued/running —
  never from this chat's own runtime, whose frozen background ack can't tell a live run from one lost to
  a restart. A terminal/absent status or the wire's permanent `SUBAGENT_TRANSCRIPT_NOT_FOUND` stops;
  plain transport failures retry while the pane stays mounted with a capped backoff. Poll snapshots
  hydrate with child-scoped ids derived from each persisted message's role/timestamp/index, so an
  append-only refresh preserves row identity and manual folds instead of remounting the transcript.
  Works during the run, after completion, and after a host restart (transcripts persist on disk; only
  the in-memory registry is lost — and its absence is precisely what stops the polling).
- **`interactionState`** — the interactive-tool lifecycle seam: the pure
  `deriveInteractionStates(turns, toolResponses, toolResults)` + `InteractionStatesContext`/
  `useInteractionState` (provided by `ChatTranscript`, and also by the plan page's `PlanSessionLive` so the
  SAME registered card can be answered from the plan — see `panels/SPEC.md`; `null` standalone). It
  covers every tool call whose renderer is registered `interactive`; the response is opaque (`unknown`) —
  the card reads its own shape. A live blocking call resolves through its native tool result (its
  `details`); a restart-repaired pending marker resolves later through a `tool-response` custom message
  (`ask-user-answers` in older transcripts); a live call the user typed past returns that same marker
  natively, so "superseded" (pending marker + later user turn) reads identically whether the session was
  live or restored; a stopped/error/length result is
  terminal because Pi never executes tools from a length-truncated assistant response. "Answered /
  superseded / stopped / awaiting" is therefore derived once from all three transcript
  projections and consumed by the card (as `interaction.state`) and plan glance, keeping both
  props-driven everywhere else.
  The same seam supplies an opaque **per-mounted-ChatView focus scope**: an awaiting card claims attention
  once within that scope (so Virtuoso remounts cannot steal focus), while a fresh mount creates a new scope
  and may focus the still-pending question again. "Fresh mount" is broader than closing/reopening the chat:
  `CenterTabs` renders only the active tab's body, so **every switch back to the chat tab** — from a file,
  a diff, another chat — is a new scope and re-claims attention for a question still waiting. That is the
  intended read (you returned to the chat that needs you), not just a side effect. It carries no store or
  transport state.
- **Hydration** (`hydrate.ts`) — the pure
  `messagesToRuntime(TranscriptMessage[], lastSettlement?, { idScope? })` converter (read-side counterpart
  of the event reducer; a synthesized failure turn carries its `failure` kind and the provider message, worded at render by `errorTurnText`): rebuilds `{ turns, toolResults, toolResponses, turnIdByMessageIndex }` (a
  `HydratedRuntime`) from a persisted transcript so a reconnecting/second client renders identically to
  the live path (same `raw` result shape). One-shot consumers keep freshly minted ids; a repeated-snapshot
  consumer supplies its session scope to derive stable role/timestamp/index ids for persisted turns. When supplied, the live summary's `lastSettlement` is authoritative; otherwise only the
  final conversational assistant can synthesize an error/length turn, placed by the same
  `insertRoundCloser` rule as the live settlement marker (below). Compacted historical length attempts
  followed by later messages remain history, not a stale current warning. One retry-presentation rule on
  both paths: pi persists a superseded auto-retry attempt ("keep in session for history") that the live
  reducer dropped on `auto_retry_start`, so hydration hides an errored assistant message immediately
  followed by another assistant message — exactly the adjacent shape `_prepareRetry` produces
  (`isRetriedAttempt`); a terminal failure — errored
  assistant followed by a user message or nothing — stays visible, its failure reported by the trailing
  settlement-derived error turn. It also
  returns `turnIdByMessageIndex` (message-position → minted turn id) — the jump anchor map a
  history-search "jump to message" deep link (`chatLocationRequest`, see `store/SPEC.md`) resolves
  against; entries are `null` for a `toolResult` or non-turn `custom` message (a `subagent-completion`
  message maps to its own completion turn's id; text-less, it is still never an anchor match) and for a
  `compactionSummary` (its own turn, but never a search hit — the host's index consumes the same slot, so
  the two stay aligned), and a message that
  ended in `stopReason: "error"` maps to its own assistant turn's id, never the synthesized error turn's.
  `custom` messages: a tool response (`readToolResponseMessage`: `tool-response`, or the retired
  `ask-user-answers`) indexes into `toolResponses` (never a turn — the interactive tool's card is its
  rendering); `subagent-completion` **becomes its own `subagentCompletion` turn** (the result
  row is transcript-positioned, so it maps its message index too); `todo-review-fix` **becomes its own
  `reviewFix` turn** (same positioning); unknown customTypes are ignored. No
  store/transport/highlighter.
- **Composer focus on arrival** (`composerFocusRequest`, see `store/SPEC.md`): `ChatView` subscribes to
  `selectComposerFocusRequested` for its own chat. When it holds, the view serves the request
  (`serveComposerFocusRequest`) and refocuses its composer, so typing goes straight to the chat a palette
  pick opened. A request with `dismissHistory` (the shell's `Mod+L` and the palette's focus command, and
  Artifacts' Mention in chat) is the explicit one: it first closes this chat's history overlay and drops a
  pending open of it, and its refocus opens an empty island (*Idle island*); every other request is
  automatic focus and leaves it compact. **Serving wins only over the question already waiting**: the
  view reads the session's waiting call at that moment (`awaitingToolCallIdOf` of its host state) and the
  same store action records it as the runtime's `composerFocusWonOver`; only that question is denied the
  focus claim — on this mount and
  every remount (a tab switch away and back) until it is answered; a question that arrives later claims as
  usual. The record lives on the session runtime, not in `ChatView`, because the losing question must not
  claim again after a remount. It replaced a per-mount latch (#1416) that, once set by any served request,
  silenced every later question of the mount (the "arrows don't work on Linux until Tab" report). An
  unknown host state records nothing.
- **Extension edits to the draft** (`composerEdit`, see `store/SPEC.md`): pi's `setEditorText` /
  `pasteToEditor` reach the chat as its runtime's pending edit. `ChatView` applies it in a layout effect
  through **`ComposerHandle.applyEdit(kind, text, chips?)`** and then consumes it, so an edit for a chat that is
  not shown waits for its composer to mount. `applyEdit` goes through `replaceDraft`, the path
  `insertText` and the mention/slash picks use, so it ends a template slot session and history recall
  like they do. A replacement puts the caret at the end. A paste replaces the selection of a focused
  composer, as pi's TUI editor pastes at its cursor, and appends to an unfocused one. Neither moves
  focus: only a composer that already holds it gets the new caret.
- **Jump-to-message** (`chatLocationRequest` — set by `useHistorySearch.ts`'s `openMessage` on Enter over
  a mapped message hit; see `store/SPEC.md` for the store-level request/clear contract and
  the workbench shell integration's open/reopen/hydrate half) — `ChatTranscript` is the sole consumer. Once
  `rows.length > 0`,
  it resolves the target through the pure **`locateChatRow`** (`chatLocation.ts`): a request naming a
  `toolCallId` lands on that call's row — its own `tool` row or the `activity` row grouping it
  (`rowIndexForToolCall`, which reads the rows, so it works for a live runtime too); otherwise, or when the
  chat does not show the call, it resolves the request's `messageIndex` via `runtime.turnIdByMessageIndex` (present only on a
  *hydrated* runtime — a live/already-open session's runtime, built by the event reducer, never carries
  one), falling back to scanning `turns` for the newest whose own text contains `anchorText`'s prefix — the
  same fallback also covers a hydrated map entry whose turn no longer contains the anchor (e.g. the
  transcript changed underneath it). The fallback never runs with an empty (or blank) prefix, which every
  turn would match: a text-less target (a tool result, a tool-call-only assistant message) resolves only
  through its `toolCallId` or the map. The resolved turn maps to a row via the pure **`rowIndexForTurn(rows,
  turnId)`** (`rows.ts`), called with the projected rows — a turn's own row for
  `user`/`system`/`error`/`retry`, or its first `:text:` row for `assistant` (whose turns dissolve
  into `markdown`/`tool`/`activity` rows, never a row of their own); an `assistant` turn with no text row
  lands on its first tool call's row (`rowIndexForToolCall`), flagged nearest
  — then a cancellable, non-animated materialization derives the target from Virtuoso's measured size
  snapshot (with conservative estimates only for never-measured rows) before the controller-owned centered
  pixel correction. Materialization remains pending until the exact row stays mounted and measured at that
  alignment across stable frames; a transient mount during Virtuoso's estimate correction is not success.
  It never starts Virtuoso's internally retrying `scrollToIndex`, so reader takeover can cancel every
  outstanding write. Its lifecycle is keyed to request identity rather than streaming row-array churn, and
  its live row-index resolver follows projections that change while the request is pending. A request
  naming a tool call that sits inside a group (an activity group, a thinking step's tools) opens those
  folds first (`locateToolItem` finds the call's transcript item and the folds around it, `expandFolds`
  opens them whether mounted or not) and, once the row is found, brings the call's own item into view
  (`block: "nearest"`). A transient flashed item (`TranscriptProvider`'s flash context, rendered by
  `TranscriptItem` as `data-flash` + a `bg-primary-subtle` transition, cleared after 1600ms) — that call's
  item, else the row — draws the eye only after the row mounts, and the same "found" result focuses the row
  (with `preventScroll`, in whichever transcript mounted for the jump), so the keyboard lands where the
  reader looks.
  A landing that stands in for the target — the request is `approximate` (the host anchored the nearest
  shown ancestor), the named tool call is not in the rows, or a text-less assistant message stands on its
  first tool call — also toasts "showing the nearest message" (`chat.transcript.locatedNearest`) once the
  row is found. Resolving a row, explicit reader cancellation, or
  exhausting the bounded materialization wait (toasted as "couldn't locate the message") clears that exact
  still-current request; an older effect may not clear a newer jump. Cancellation is the user-wins failure
  path and is intentionally silent rather than restarted against the reader. Effect teardown defers its
  identity-checked clear for one microtask: an immediate StrictMode or replacement mount claims the same
  request first, while a real unmount terminates it. `ChatTranscript` is its only terminal consumer, so an
  unresolved current request must never linger.
- **Open at the current alignment target** — `ChatMessageOrder` chooses the physical latest edge: bottom
  for oldest-first, top for newest-first. The reading band is the only mount placement owner. It places
  once, after the first row mounts, from the work state at that moment: an idle oldest-first transcript jumps
  to the final row without animation and holds it through measurement frames (motion kind `mount`); an idle
  newest-first transcript stays at the native zero scroll origin; a working transcript reconstructs directly
  at the pin line (the viewport bottom) with only the room its active response needs and holds it through the same measurement frames,
  re-applied without animation and never backward, so row measurement cannot push the live edge off screen.
  The mount target skips the tall-arrival cap, so a short viewport still lands the edge at the pin line.
  Virtuoso gets no `initialTopMostItemIndex`: it hides the list until a scroll to that row sees no size
  change, which a streaming final row never allows, so a returning or just-opened working chat stayed blank.
  Placement stays pending while native input is pending and while a working transcript has no stream edge
  yet. A stream that starts during the idle hold cancels the hold and re-places at the pin line. Reader takeover,
  a new turn, or any controller reveal or anchor stabilization (jump-to-message, automatic card reveal,
  fold) cancels a pending placement; that motion then owns the position. Switching order re-arms placement
  because preserving a pixel position across total reversal has no stable meaning. There is no
  intermediate wrong-edge paint or cross-order animation. Initial virtual geometry is
  **row-aware**: each projected row receives a conservative estimate derived from prose wrapping, block
  breaks, and physical fenced-code lines without splitting one canonical Markdown block. The estimates mirror the
  rendered row chrome (row and bubble padding, paragraph gaps, the prose line height, the height floor) and move with it: a density
  pass once left them stale, which flipped Virtuoso’s measurement corrections from growth to shrink and stranded
  a newest-first return-to-latest detached (`chat-scroll.spec.ts`). The user's Density setting moves only the
  activity chrome ([[web-spacing]]), so activity rows and card-chrome tools (a ToolCard header, interactive or
  not; a `bare` tool such as `present_files` has none and keeps its estimate) are estimated from the live
  `--activity-row-height` (`readActivityRowHeight`, read when `density` changes, which also clears the estimate
  cache, like a message-order switch); prose, bubbles and row padding stay fixed at every stop. Bounded pixel and
  item overscan lets nearby outliers replace estimates before coarse input exhausts a false range. Native
  wheel physics remain untouched. `chat-history.spec.ts` pins the default latest edge and tall-history
  geometry; `chat-order.spec.ts` pins both projections.
- **A detached reader keeps their place across remounts** — only the selected tab's body is mounted, so
  switching chat tabs unmounts the transcript (#971). On unmount the transcript writes the session
  runtime's `readingAnchor`: the topmost visible row id and its offset from the viewport top while
  detached, or `null` while following. It is a row anchor rather than a pixel `scrollTop` because the
  remounted list re-measures its virtual rows, so a pixel offset drifts. A mount that finds an anchor
  detaches instead of placing, materializes the row through the same cancellable measured-size
  materialization as row reveal (never Virtuoso's retrying `scrollToIndex`), writes the exact offset at
  once, and holds it with the anchor-stabilization motion through measurement frames. The reader stays
  detached, so the streaming pin and the on-screen guard stay idle: a working chat returns showing
  **Follow response**, and settlement leaves the restored content where it is. A settlement that lands
  before the row materializes skips its row-reveal cancellation while the restore's reveal generation is
  still current, so the restore survives it; reader input, a reveal, or teardown still ends the restore.
  Reader input during that wait wins; a row that never materializes within the bounded wait (for example
  after compaction) returns to the latest edge, or to the pin line while working. A following reader saves
  `null` and gets the ordinary mount placement above, so a streaming chat keeps following on return. Neither a pending
  placement nor a pending restore writes an anchor, so a StrictMode re-mount or a quick switch away cannot
  overwrite the reader's place with a transient position. `chat-scroll.spec.ts` pins both orders, idle,
  working, and settling before the row materializes.
- **Alignment is explicit, not inferred from proximity** — `useChatScroll` owns two orthogonal facts:
  actual work (`agent_start` through `agent_settled`) and alignment (`following` or manually `detached`).
  Following while working means the configured response window; following while idle means the physical
  latest edge. Detached while working shows the order-aware **Follow response** button; detached while idle
  shows **Latest**. Automatic focus, row measurement, content growth, programmatic reveal, and Virtuoso's
  convenience edge thresholds can never create or clear detachment, so the button always means that a
  person took over.
- **Reader intent and exact-edge rearm** — wheel, trackpad, touch, scrollbar, and navigation-key input
  detaches only when it can cause or has caused real viewport movement; pushing outward against the current
  physical edge is a no-op for a following reader, while a detached reader already exactly at that edge
  (reader-preserving room can leave nothing to scroll) rearms on the same push. Potential native input
  pauses competing controller motion, and blocks new automatic motion until it resolves, without changing
  alignment (continuous following writes nearly every frame, so a write landing between the reader's
  gesture and its scroll would otherwise swallow it). An interrupted return remains logically moving while
  awaiting a wheel or navigation-key default action; an explicit pointer hold is stationary. If no movement
  follows, alignment resumes after the bounded input-intent window rather than on the next frame, because an
  embedded webview may apply default wheel scrolling after that frame. A further native input inside that
  window extends the pause, and the paused motion and its deferred settlement or rows carry over to the
  last input. It never first resolves the earlier input. Resolving re-applied the deferred pin inside the
  new input's own handler: one catch-up write of everything that streamed during the pause (246–492 px
  measured). Chromium painted it as a jump toward the latest edge under the reader's notch. WebKit's
  async scrolling let the write win over the notch, so the reader stayed following and every notch in
  the window was eaten (6 of 12 replays with a fast stream). A takeover drops a pending pause rather
  than applying it. Known limit: in WebKit a pin write committed just before the very first wheel event
  can still swallow that one event. The pause it starts then lets the next event through. Movement into
  history detaches once;
  native movement that interrupts an active alignment also detaches even when directed toward latest, unless
  that movement itself reaches the exact edge.
  Explicit text selection and user-invoked message/history, breadcrumb, or tool-page navigation also detach.
  Wheel and key events inside a frame reach only the frame's document, so a scroll the browser chains out of
  it carries no intent of its own; a visualize HTML mockup is one such frame. While a following reader
  watched a stream, the on-screen guard restored that scroll and the pin kept writing, so the chat jumped
  back on every notch and could not be scrolled up from over the frame. Two sources now give such input
  provenance:
  - A frame that runs scripts reports its trusted wheel and scroll-key input through its own bridge
    (`FRAME_INPUT_EVENT`, [[module-resource-renderers]]). The transcript treats that report like a wheel
    over itself.
  - A frame that cannot run scripts (`iframe[sandbox]` without `allow-scripts`) counts when the pointer is
    over it or it has focus. Then any transcript scroll no script made is reader movement, unless it lands
    exactly on the latest edge (a clamp). The desktop window always shows mockups static, so there
    this is the path that applies.

  A scripted frame's hover or focus is never provenance: its own `focus()` scrolls the transcript, and
  counting that detached a following reader with no input (review of #1600). A script-capable frame without
  a bridge (none among the app's own frames) keeps the old behavior.
  Pointer provenance survives release long enough for native scrollbar-track animation, keyboard provenance
  covers focus-induced scrolling from interactive transcript controls, and both expire on scroll-end or a
  bounded timeout so later geometry cannot inherit them. Movement that script makes through the scroller's
  `scrollBy`/`scrollTo` (Virtuoso's estimate-to-measurement corrections, `scrollToIndex`) is subtracted from
  observed movement and never carries reader direction, and a scroll-end that closes only such movement ends
  no intent: a 1px correction for rows mounting above an oldest-first reader once read as touch momentum
  toward latest, and its scroll-end ended the momentum before it reached the edge. The hook shadows the
  scroller's own `scrollBy`/`scrollTo` for its lifetime and restores them on cleanup; this relies on
  Virtuoso moving its scroller only through those two methods (verified for react-virtuoso 4.18.7, re-verify
  on upgrade), and only displacement those calls apply synchronously is attributed.
  `patches/react-virtuoso@4.18.19.patch` (root `patchedDependencies`, ESM build only — every consumer
  imports it) makes Virtuoso's upward scrolling compensation consume each `lastJumpDueToItemResize` once.
  Unpatched, that value changes only with `scrollHeight`, so a clamp jump already paired with its own shrink
  at the bottom is added again to the next unrelated measurement: an item shrinking by 297 px just before the
  first wheel notch up turned a 1 px correction into `scrollBy(298)`, the browser clamped it to the latest
  edge, and the notch was lost. The 80-column default (#732) produced that geometry. Resetting the jump on
  every height-preserving scroll state was rejected: one usually lands between a jump and its shrink, and
  the correct `-211 + 212` pairing became `scrollBy(-211)`. Upstream: petyosi/react-virtuoso#1571 (4.18.23
  consumes the jump once, #1572). The same patch makes the compensation amount the displacement of the
  first item that starts inside the viewport (else the item covering its top), in Virtuoso's list
  coordinates, instead of the change in total list height. Upstream treats every height change while
  `scrollDirection` is `up` as growth above the viewport, so each line of a streaming row, which grows at
  its bottom, answered a reader scrolling up with `scrollBy(+line)`. In long transcripts (row 0
  virtualized away) this undid 1.0–1.4k of 1.2k px of upward wheel in Chromium and WebKit, and reading
  felt like the chat jumping up and down. Rejected: an anchor at or below the viewport top regardless of
  visibility, because a tool step appended inside the working row (not always the last row) was then
  compensated as if above (27 px). Also rejected: correcting Virtuoso's `scrollBy` in the hook, which
  cannot see the painted position between a React commit and `ResizeObserver` delivery, so it cannot
  tell a real compensation from a spurious one. Bun skips a patch for a mismatched version silently, so
  "scrolling up through variable-height history never jumps visible content" in `e2e/chat-scroll.spec.ts`
  and "a reader scrolling up through a streaming answer is never pushed back toward the latest edge" in
  `e2e/chat-scroll-pin.spec.ts` are the guards. Removal gate: a Virtuoso release that consumes the jump
  once and whose upward compensation ignores growth at or below the viewport (upstream `main` still uses
  the total-height delta). A return gesture rearms
  once only when it reaches the physical latest edge within the shared 1px geometry tolerance; directions
  invert with order, and touch/trackpad intent survives through momentum. No 50px near-edge threshold and no
  geometry change alone may rearm. Expanding or collapsing an Activity, Thinking, tool, or message
  disclosure is a geometry change rather than navigation: it preserves alignment, retargets the current
  latest/response destination while following, and leaves a detached reader's visible anchor fixed. An own
  Send deliberately reattaches and places its user row at 10% of transcript height clamped to 48–80px; a
  queued/background continuation preserves a detached reader when it starts.
- **Streaming response movement exists only during work, and it pins the response edge** — while following,
  the view stands still while the active response fills the room below its prompt. Once the response edge
  reaches the pin line, the bottom of the viewport, the view is pinned: each content change moves it by exactly
  the growth, so the edge stays on the line. The pin runs in the before-paint content-change path (the
  Virtuoso height callback and the scroller resize observer, both inside `ResizeObserver` delivery) as one
  instant `scrollTop` write with no easing and no threshold, so growth and its compensation paint in the
  same frame; a write in the next animation frame paints one frame late and reads as jitter. Virtuoso answers
  some growth of the streaming row with its own `scrollBy`, because the row's top is above the viewport; the
  on-screen guard below restores that unowned move and the controller then re-applies the pin in the same
  call, from the same geometry read, as one `scrollTop` write. Restoring without re-pinning painted the edge
  20–70 px below the line for a frame, in about half of the Chromium replay runs. Window steps (hold until
  the pin line, then one eased ~220 ms move to a higher line) were tried and rejected: with a fast model they
  measured as a 120–240 px jump every ~0.5 s, growth landing in a step's last frame became a 20–100 px snap,
  and WebKit showed three times more snaps. Peers (shadcn Message Scroller, T3 Code, Zed, OpenCode) pin per
  frame at the viewport bottom, and so does the pin line here: it is fixed, not a setting. The trade-off is
  that the line being read moves with the stream; a reader who
  wants it still scrolls away and detaches. The pin publishes no state: following, moving, and runway change
  only on real transitions, so the pin itself adds no React commits. It never moves backward. Measuring inside
  delivery has a benign cost: Virtuoso re-attaches its item-list observer on every list render, so a resize
  answered in delivery leaves a same-depth notification for the next frame and the browser fires its
  ResizeObserver loop notice on most streaming frames, which client error reporting drops
  ([[submodule-web-transport]], #1668). The transcript's work-status row used to re-render Virtuoso's
  header and viewport on every delta, and their shallower notifications let the browser deliver within the
  frame; moving the row to the island exposed the notice. Synthetic room
  is **derived, never accumulated**: while pinned it is exactly the part of the pin destination beyond the
  natural scroll range; before the edge reaches the line it is the reader-preserving remainder, recomputed
  before paint on every content change, so growth consumes it one-for-one while neither the visible content
  nor the scroll range moves. Content that shrinks while pinned leaves the edge above the line; the
  on-screen guard below restores the anchor before paint and the room absorbs the loss, and later growth
  consumes it before the pin resumes. Newest-first uses older projected content as room where available
  and keeps any synthetic remainder after the oldest group. Synthetic room never splits a reversed request/answer group. **Follow response** and an
  exact-edge return make one eased ~220 ms motion to the pin line when it is ahead, then the pin takes over.
  Reader takeover never moves the reader: room shrinks only as far as the reader's current position allows
  (the document may end exactly at their viewport bottom), and later growth or upward reading consumes the
  rest. A reveal that releases room (tool attention, jump-to-message, breadcrumb) suspends the pin while its
  target is still the newest row, because it is about to place the viewport itself; the first new latest row
  after it (for example the answer that follows a resolved question) ends the suspension. Suspending for the
  rest of the response froze following after every question card and then flew 2–2.6k px at settlement. A
  settlement that lands while native input is still pending defers its return until that input resolves, and
  drops the return if the input detached.
- **A tall arrival shows its start** — in oldest-first the controller treats the response edge as it stood
  100 ms ago (the newest edge position at least that old) as the edge the reader has seen. When content
  taller than the visible space (the viewport minus the turn inset) arrived within that window — typically
  a diagram or card that renders at once, possibly in several quick layout steps — the follow destination
  is capped so the seen edge lands at the turn inset, the same place an own prompt lands. Counting every
  pinned edge as seen let a card that lands in several quick steps pin past at full speed, because no
  single step was tall. A 300 ms seen-edge look-back capped plain text: a fast replay (≈900 px/s) in the
  ≈300 px chat viewport of a 1280×720 window crossed the threshold and stalled the pin every few lines;
  streamed text needs over 2k px/s to do that within 100 ms. Growth within 300 ms of the cap engaging
  belongs to the arrival; each later growth releases the cap by twice its own height, at most twice the
  visible space, until it reaches the pin line, and the pin moves to the capped destination on that same
  content change without easing, so the block advances at twice reading pace instead of flying by (one
  mermaid card measured a 1.5k px glide in under a second). A cap release resets the seen edge to the edge
  on the pin line. A second tall arrival inside the 300 ms arrival window never pushes an active cap
  further. The cap is evaluated wherever the follow destination is, so it also bounds an explicit return
  already in flight. Positions are kept relative to the topmost visible row rather than document
  coordinates, and each evaluation re-expresses them relative to the current one,
  so height changes above the viewport (Virtuoso replacing an estimate, a code block highlighting) neither
  trigger nor misplace the cap, rows may unmount, and a block that grows above rows that already follow it
  (WebKit renders a diagram after the next turn's row exists) still counts. Anchoring to the last row
  instead missed exactly that case. A width reflow, a reader's own disclosure toggle, and a fresh mount
  re-take the seen edge instead of counting as an arrival; an automatic expansion (a card opening when it
  completes) still can. A Markdown mermaid fence replaces its own source in place, so its rendered top
  sits above the old edge by the source height and the cap shows the diagram from that point. Newest-first
  prepends its latest rows, so edge growth there is not appended content and the cap does not apply.
  **Follow response**, an exact-edge return, a new turn, reader takeover, and a room-releasing reveal
  clear it. Settlement ends the cap like any other following settlement: content still unseen below gets
  the one forward move to the end. Detaching the reader there instead surfaced **Latest** without anyone
  taking over and stranded plain text answers whose deltas arrived in large bursts.
- **Following keeps what is on screen still** — while a following reader watches an oldest-first stream,
  the topmost visible row is the view's anchor: only the controller's own writes and reader input may move
  it. After every layout that changes the item list (before paint) and on any scroll the hook did not cause,
  an anchor that moved is restored in the same frame, adding synthetic room when the scroll range shrank.
  A scroll that lands exactly on the shrunken range's end is a clamp and is left to the before-paint path,
  which runs after Virtuoso's own size compensation; restoring it from the scroll event made Virtuoso read
  the clamp as upward reading and compensate the restore away (an 844 px jump in Chromium).
  Two measured causes motivate this, and both also appeared without virtualization: an answered question
  card collapsing by 400–800 px (the browser clamps the range, then Virtuoso's size compensation scrolls the
  rest), and WebKit resetting `scrollTop` (627 → 0) when a tool row appears beside a re-rendered text row,
  with no script write, focus, or scroll-anchoring involved. The guard is idle while the reader is detached,
  while native input is pending, during reveal, fold-anchor, and settlement motions, and for 1.3 s after a
  turn anchor hands placement to Virtuoso (its `scrollToIndex` retries while sizes keep changing; later
  retries target the same turn position), so it never fights a placement someone asked for. The synthetic
  room is always mounted (zero height when unused) so the guard can grow it synchronously; room left behind
  is reader-preserving and later growth consumes it. Changes that announce themselves avoid the clamp
  entirely: the fold seam (disclosures, and the question card's own submit, which swaps the card for a small
  "Answer sent" state) reserves room for the changing row's whole height before the DOM changes while a
  following reader watches a stream, then trims it to what the reader's position needs. That trim counts
  content shorter than the viewport, because the true natural scroll range is then negative; clamping it at
  zero under-reserved by the shortfall and let a short transcript slide 280 px down after an answer.
- **Settlement never moves a reader who took over, and never moves content backward** — every
  `agent_settled`, never `agent_end`, ends response movement. In oldest-first a following reader whose
  content already ends inside the viewport stays exactly where it is: the remaining synthetic room becomes
  reader-preserving room that disappears as the reader scrolls up or the next turn starts, never by sliding
  what is on screen. Removing it at settlement slid every finished answer down by up to its synthetic
  room (≈100 px measured) and, after an absorbed card collapse, by several hundred px. Only when unseen
  content remains below does a following reader make one smooth forward move to the physical latest edge;
  newest-first keeps its one smooth return to its top latest edge. A detached reader's visible content
  stays exactly where it is and only the affordance changes from **Follow response** to **Latest**. Returning
  detached readers at settlement was the largest measured yank (tens of thousands of px) and contradicted
  reader-wins. The store exposes a monotonic per-session settlement tick alongside `isStreaming`, so a start
  and settlement coalesced into one React render cannot strand an optimistic turn inset or runway. Delayed
  virtual measurements retarget that same bounded return rather than creating a hard-pin loop. If reader input
  intersects settlement, either idle reattach path carries the partial room-to-zero leg forward instead of
  leaking hidden runway. A rejected immediate prompt likewise cancels its locally armed turn state.
- **Stable work-status geometry** — the transcript carries no work-status row: the live phase lives on the
  composer (*Idle island*), whose island keeps one height idle and working. Starting, changing, or ending
  a phase therefore moves neither transcript alignment nor composer. *Superseded (2026-12):* a fixed 40px
  slot at the logical latest edge, empty while idle, cost that room permanently and duplicated the island.
- **Tool attention preserves alignment provenance** — an automatic attention reveal (an anchored extension
  prompt on arrival) leaves following or detached exactly as it found it and cannot expose the button. A
  reader who was already detached keeps the affordance because of that prior action. A docked interactive
  call never reveals: it renders outside the list (the interaction dock below). All attention, history,
  breadcrumb, and row reveals route through the same controller. A history row outside
  the virtual DOM gets a bounded, hook-owned materialization from Virtuoso's measured size snapshot; once
  mounted, its centered correction uses the controller, so no independent retry can outlive reader
  cancellation or compete with settlement. Size-aware `nearest` keeps a
  tall target's useful leading edge visible.
- **One cancellable, retargetable motion owner** — renderers and projections never scroll themselves.
  New-turn placement, contextual-button returns, settlement, and explicit reveals share one
  non-overlapping channel whose destination can retarget as Virtuoso measurements or
  runway changes land; the streaming pin writes only while that channel is idle. Corrections continue the
  current motion instead of launching overlapping eases or alternating hard writes. The first real reader
  movement cancels it synchronously and native physics win.
  Newest-first header deltas preserve a detached historical anchor; viewport resize re-evaluates the live
  pin without moving a response that has not reached the pin line. Initial/order placement is direct, and reduced motion
  makes every programmatic destination immediate while preserving identical state and final geometry.
  A destination is also reached at the position the engine actually produced for it: WebKit (the macOS
  desktop WKWebView) truncates fractional scroll writes where Chromium rounds, so a write can land almost a
  pixel short of `GEOMETRY_EPSILON`. That evidence holds only while the requested destination, the achieved
  position, and the scroll range are all unchanged. The streaming pin uses the same evidence, so it does not
  rewrite a position the engine already truncated. An instant return to the pin does not re-evaluate
  synchronously; the next content change does. Judging convergence by distance alone once made a
  reduced-motion follow re-enter itself until the stack overflowed (#1046) and kept an animated follow
  easing forever.
- **No hidden motion owners** — nothing but the controller and the reader may move the viewport. The
  transcript scroller opts out of browser scroll anchoring (`overflow-anchor: none`): Virtuoso excludes its
  items, but Chromium otherwise anchors to the header/footer and counter-scrolls a reader while the response
  grows below them. The oldest-first top inset is constant rather than toggling with synthetic room; toggling
  shifted a reader's content by the 48–80px inset on detach where no anchoring compensates (WebKit).
  Synthetic room reconciles before paint in the same frame as an item-list resize, so the scroll range and
  scrollbar never flap between frames. Virtuoso's resize handling runs without its animation-frame deferral,
  so above-viewport measurement corrections land before paint. The wheel listener stays non-passive: a
  passive one lets Chromium apply the scroll before the wheel event reaches the hook, so the movement arrives
  without reader intent and neither detach nor exact-edge rearm fires. Scrolling stays responsive because a
  streaming delta re-renders only the rows whose content changed, keeping the main thread free.
- **Pull-request argument** (`Composer` + `PullRequestCompletionMenu` + `usePullRequestCompletion`) —
  when a completed command declares `argumentCompletion: "pull-request"` (the `reviewing-a-pr` skill), the
  text after it is a search instead of a message, through `prompt`'s argument step. `ChatView` (and New
  Workspace) run `usePullRequestCompletion(repositoryProjectId, query)`: `null` for a chat without a
  project or a draft that is not such an argument, so nothing is requested otherwise. The list loads
  the moment the command is completed — the first page at once, a typed search after a 250 ms pause —
  as `pr.list` pages of 20 without sizes, then one `pr.sizes` for the page; **Show more** (also the last row ↑/↓ reach, so Enter pages) fetches the
  next cursor; a number, `#N` or link goes to `pr.get` instead and is accepted only for the same
  repository. Rows: waiting for your review first, then the rest; the active row (and Show more) scrolls into view as
  the keys move it. The filter row (scope Waiting for me
  / Mine / All open, Drafts, Author) is a toolbar: Tab from the prompt enters it,
  ←/→ and Home/End move (`@thinkrail/ui/toolbar`'s `handleToolbarKeyDown`; it keeps no roving Tab stop of
  its own, because Tab and Escape leave the whole menu), Tab or Escape returns. The Author list holds everyone with an open pull request
  (`pr.authors`, 100 pull requests a page, most recently active first), not only the loaded rows' authors: it
  opens on a name search ranked like the slash menu, ↑/↓ walk the search and the names, scrolling to its
  end loads the next page, and it keeps loading while a search shows fewer than 30 names; the loaded authors start over each time the
  Author list opens (the host's 60 s cache makes that cheap), and on Retry, so an empty or failed
  listing never sticks, and a rejected page stops further loading until then. **Mine** and an explicit
  author exclude each other — GitHub ORs two `author:` qualifiers — so picking an author leaves Mine for
  All open and choosing Mine clears the author; a change is remembered per project on the host
  (`rememberPullRequestFilter`) and seeds the next opening. Enter inserts the PR's link and a space; the
  argument then counts as complete and the menu stays closed for a focus note. The chat's menu carries a
  one-line notice that a workspace with work of its own reviews elsewhere (the skill hands off). Shift+Enter
  or an empty list let Enter send the draft as typed. The command and a recognised link are tinted in
  the editor using inline decorations.
- **Composer & chrome** — `Composer` (prompt field + send/steer/followUp/abort, `@`-mentions (`mentionLookup` splits the typed
  query into the folder `fs.readDir` lists and the name prefix, reading a typed `\` as a separator), `/`
  commands + template **slot sessions** (Tab-through placeholders — see the Template slots bullet
  below), image paste/drop — routed through **`imageAttachment.ts`**: `fileToAttachedImage` decodes in
  the browser and downscales anything over a **1568px long edge** (`fitWithin`; Claude's standard-tier
  edge — an oversized image in history 400s every later turn once the provider's >20-image 2000px cap
  kicks in, and pi's own resizer is deliberately off server-side). An image passes through
  byte-identical only when within pixel bounds **and** a provider-accepted type (png/jpeg/gif/webp)
  **and** under the provider's **4.5MB encoded-base64 ceiling** (`IMAGE_MAX_BASE64_BYTES`, shared via
  `contracts` — pi's own headroom under Anthropic's 5MB API limit; the wire carries base64, so the
  ceiling is measured on `data.length`, with `base64EncodedLength` sizing a raw File before encoding);
  anything else re-encodes through canvas, walking a **JPEG quality ladder** while the encoding
  exceeds the ceiling (a within-bounds multi-MB GIF or a small BMP would 400 the request just like an
  oversized side). An undecodable file falls back to raw **only when its media type is
  provider-accepted** (`ACCEPTED_IMAGE_TYPES`, shared via `contracts`); undecodable + unsupported
  (HEIC…) is **refused** (`fileToAttachedImage` → `null`) — raw pass-through would 400 every later
  turn — and surfaced as a dismissible error chip (`composer-image-error` testid) in the attachment
  strip, cleared on send. The chat's image draft belongs to its browser-local `SessionRuntime`,
  beside the text draft: ready images, pending decodes, errors and the decode generation survive
  file/chat tab and workspace remounts. `usePromptImages` accepts that owner from `ChatView` through
  `Composer`; other prompt dialogs keep a local owner. The draft model (`PromptImagesState` /
  `newPromptImagesState`) belongs to `store`. Decode completion updates the owner's current
  state atomically, so concurrent or remounted decodes share one request budget. Every new owner and
  reset gets a fresh opaque generation; a late completion cannot populate a reset or closed/reopened
  session. Session/workspace retirement releases the draft with its runtime. This state is never
  persisted or added to a wire contract. One message's batch is also bounded by
  **`REQUEST_IMAGE_BASE64_BUDGET`** (12MB of base64 — under the 16MB `WS_MAX_FRAME_BYTES` with room for
  the text, since a bigger frame would close the socket; the server's `imageGuard` keeps its own 24MB
  budget for the whole context): files that would push the batch over it are refused with the same
  error-chip surface. The server's `imageGuard` extension is the second line of defense for history. While files are still decoding, a placeholder chip renders
  (`composer-image-pending` testid) and sends are held (`canSubmit` is the one reading — `submitText`
  refuses, the send button disables) — a send mid-decode would otherwise go without the image and strand
  it on the next message. A held send keeps its text: the composer's own gestures leave the draft in
  place, and `insertAndSubmit` (the overlay's ⌘/Ctrl+Enter, whose text is not in the draft yet) parks it
  there instead of dropping it. The pending chip shows `filename · W×H` (the picked file's name; mime text appears only in the
  hydrated-turn fallback when no name survived) (`composer-image` testid +
  `data-width`/`data-height`/`data-mime` — the `e2e/composer-images.spec.ts` hooks; both chip skins
  share `FileChip.tsx`). **Chips are bounded, and the label is the only part that gives way**: a chip is
  `max-w-full` and truncates its `label`, while the icon, the `meta` suffix and the trailing action are
  shrink-free — filenames are user-controlled, and an unbounded chip would push its own Remove button
  off a phone viewport (and be clipped by the transcript scroller's `overflow-x-hidden`). So whatever
  must stay readable at any width goes in `meta`, not `label`: the `· W×H` size, and an attach error's
  reason (its filename truncates — the reason is what the user can act on, and a phone has no tooltip
  to fall back to) — and `openHistory` on its
  imperative handle → `onHistoryOpen`) plus the shared `prompt` module's **slash-completion
  primitive** (filter/menu/caret + Up/Down, Enter/Tab, Escape); `HistoryOverlay` (the history-recall/search overlay `Composer` opens —
  presentational, driven entirely by `useHistorySearch.ts`'s state + callbacks, plus **Save as template**
  and one-click **Trash chat** actions on mapped hits (`ChatView` owns `session.delete` + the idempotent
  store deletion fold; success closes the overlay, failure toasts; `session.deleted` also drives that fold
  in every connected client), and a
  **zoomed-stage preview pane** + **scope picker** — see the next bullet),
  **`ModelEffortPicker`** (the one **model · effort pill** — or, as `variant="bubble"`, the composer's
  glyph-only bubble trigger over the same popover, its effort on a ring or, given `frame`, on the button's
  own border —, also mounted by `NewWorkspaceDialog` in
  pre-session mode and by Settings › Models for its Chat model and Review model pairs — the Settings
  props are below). Decision: a chat's model and effort
  are **one fact with two parts**, shown by one borderless trigger (`[vendor glyph] name ▂▄▆ level
  [connection glyph] ▾` — the effort bars light the level's rank among the model's reasoning levels,
  `litBars`, in the level's **tone** — cool blue for off/minimal/low, accent for medium/high, warning
  amber for the costly tiers, so cost reads before the word does) and chosen in one popover where the
  **effort control sits under the model list and follows the chosen model** — so the levels on offer are
  always *that model's* `thinkingLevels` and a
  disabled-effort state cannot exist. The flow is **click model → slide effort**: picking a model applies
  it at once and keeps the popover open (hover never changes anything — an earlier hover-preview made the
  effort row jump as the pointer moved); the effort control is a **slider**: a thick rail hiding a
  cool→warm gradient (`feedback-info` → `primary` → `feedback-warning`) that the handle uncovers as it
  moves, the level word and its glyph riding on the handle, one clickable label per level beneath (the
  user's saved `defaultEffort` dotted — the web never guesses the host's fallback level), a one-line
  hint, and a warning caption on the costly tiers (`COSTLY_LEVELS`: xhigh, max). A native `<input
  type="range">` drives it — drag, click-to-snap, touch and ←/→ for free — and every change applies at
  once while the popover stays open; the footer offers "reset to ‹default›" while the level differs from a
  saved default. The handle's position is the one inline style (a `--effort` custom property, the
  normalized-geometry exception), colour stays in tokens, and `motion-reduce` flattens the spring.
  Escape, an outside click, or clicking the already-current model closes. `onSelect({model, level?})`
  is the model callback (level present only
  when a typed `opus high` chose both at once), `onSelectLevel` the level-only one, and the caller — never
  the picker — talks to the host (`ChatView` chains `session.setModel` → `session.setThinkingLevel`
  behind one selection counter that every model *or* effort pick advances, so the chained level is sent
  — and on failure rolled back — only while that pick is still the newest: A·high then B·low can never
  land A's level on B, and B·high then a slide to medium can never let B's response re-send high). When a
  catalog refresh leaves a session on a level its model no longer offers, `ChatView` asks the host's
  `model.clampThinking` and applies the answer — the reconcile `NewWorkspaceDialog` already runs for its
  pair, and the same clamp pi applies at request time — so the pill and slider show the level pi will
  actually use rather than a stop the rail does not have.
  Rows are **two lines**: the name, then `provider · [kind glyph] what it draws on · price · context`.
  The row tooltip exposes the complete friendly name, provider-qualified ID and connection detail, and the
  row's copy action — named with the full ID, so the row's accessible name carries it once — writes the
  exact canonical `model.id`, including path prefixes, without selecting the model, closing the picker or
  taking focus from the search field. On a coarse pointer the copy action shows only on the highlighted
  row, so an invisible target never sits at every row's edge. Search continues to match both name and full ID. The list reads **Default
  row** (pre-session callers only, `defaultOption`: what the host would pick, checked while the caller
  follows it) → **Pinned** → **Recent** (the host's list minus pinned models) → provider groups, folded behind one
  "All models" row while a shortlist exists and expanded by search. Opening without a query highlights
  and scrolls to the current model in Pinned, Recent, or its provider group. While a shortlist exists, a
  current model that is neither pinned nor recent leads the Recent group for display only — the host's
  recents are unchanged — so the shortlist stays folded and Enter never switches to another model. Following the host default instead highlights the Default row.
  This is cmdk's initial value, not controlled highlight state: subsequent keyboard navigation, search
  and catalog refreshes stay owned by cmdk, and reopening resolves the current selection again.
  When popover fitting changes the list's dimensions after its initial scroll, the list reveals cmdk's
  highlighted row again by adjusting only its own scroll position, without moving the surrounding dialog.
  Each provider group is collapsible: its
  header is itself a cmdk row (`model-group-toggle`, `aria-expanded`, Enter toggles) carrying the match
  count, and a picker opens with every group collapsed except the current model's (none when that model
  is pinned); a search opens every matching group, each still collapsible for that search. The header
  reads as a section header (emphasis-weight name, vendor glyph), each group after the first is set
  off by a divider, and its rows are indented under the header and drop their own vendor glyph and
  provider word (the header carries both) — a flat, unpadded list made headers and models hard to tell
  apart. Pinned models are never repeated inside groups. A group lists its models newest first by the
  version in the name (`newestFirst`; pi has no release date): parenthesised suffixes and parameter
  sizes (`120B`, `8x22B`) are not versions, equal versions keep pi's order, and names without one go
  last. The sort is display-only and per group — provider order, Pinned, Recent and the Default row
  keep their own order, the catalog itself is never reordered, and a search still ranks rows by score
  (ties fall back to this order). Headers, counts and rows are matched by the pickers' own cmdk `filter`
  (`chat/pickerGroups.ts`, a port of cmdk's default scorer), so a header matches when any of its models
  does and its count equals the rows it reveals. With no query and no models the list reads "No models to
  show. Connect a provider, or show hidden models in Settings → Models → Visible models."; "No models
  found." appears only for a query. Hidden models never reach either picker: callers pass `store`'s
  `selectPickerModels`, which keeps the current model. **Settings mounts the same picker** with three
  additive props the composer never passes: `canSetDefault={false}` drops **Set as default** (the Chat
  model row *is* the default, and the Review pair must not overwrite it), `tabIndex={0}` gives the
  trigger the explicit tab stop WebKit's Tab needs, and `fitContainer` bounds the popover's position,
  height and width by `container` — the dialog's transformed, overflow-clipped root, which would
  otherwise cut off whatever pokes past it. The popover renders into that root (so the modal's scroll
  lock lets the wheel reach its list), outside the section pane, so Settings' arrow walk never sees the
  picker's keys: Enter or Space on the trigger opens it, the picker's own keys apply inside, Escape
  closes it with focus back on the trigger, and the search field holds focus, so plain F types and hint
  mode comes with Mod+;. A trailing query word that names a
  level the highlighted model supports (`opus high`) pre-selects it — pi's `model:level` idiom typed
  with a space — and `/model [query]` in the composer opens the picker prefilled instead of sending
  text. The second row line **says what the user actually pays** (`kindLabel` / `costLabel`): the
  connection glyph — **key** = API key, **∞** = subscription, **{ }** = environment key, a **JCP** tag =
  JetBrains AI (Central proxy) — then the plan/variable/key word and, only where the provider bills per
  token (`auth.kind` api-key / env), `$in / $out per M`; group headers add the provider's connection
  detail. The **vendor glyph** (`ProviderGlyph`) is a monochrome `currentColor` mark from
  `generated/providerGlyphs.ts`, which `scripts/generate-provider-glyphs.ts` extracts at build time from
  the dev-only `@lobehub/icons-static-svg` set (`provider-glyphs:check` guards drift, like the colour
  pipeline); the pi-provider-id → mark mapping lives once in `scripts/providerGlyphs.ts`, vendors reached
  through several pi providers share a mark, and an unmapped provider renders a monogram. Marks are never
  tinted with brand colours — the colour system owns colour. Pinned/recents/default come in through
  **`useModelPreferences(models)`** (the one store+transport seam both callers share: lists re-pointed to
  the live catalog with vanished models dropped, `toggleFavorite` as a whole-list `settings.update`,
  `setDefault` writing model + effort together, all gated on `MODEL_PICKER_PROTOCOL_VERSION` so an older
  host shows neither pin toggles nor sections). The footer holds **Set as default** (reads "Default for new
  chats" once the pair matches) and the **Refresh** row (`force: true`, spins and reads "Updating…" while
  the awaited refresh runs; opening fires an unforced read served from the host snapshot). The web still keeps **no
  enumeration of the level vocabulary**: rows are `WireModel.thinkingLevels` verbatim, the host clamps,
  and `LEVEL_HINT` is a partial record of qualitative copy a level may simply lack. Rows follow the
  **live catalog** — `ChatView` resolves the session's model through `store`'s `selectCatalogModel`
  before passing it down, so a `model.refresh` that changes what a model supports changes the offered
  levels with it), `SessionStatsBar` (the pi-style usage formatters), `ChatHeader` (the **Chat header**: a fixed
  **panel-header row** — `h-panel-header-row` (`--panel-header-row-height`, 28px at the default density), the shared
  structural geometry with workbench Group Headers and the Changes toolbar, not a value pinned here; it never
  scrolls. Its right side keeps only the **cost** and a short **context** figure (`▰▰▱ 31%`, a button that
  opens the Context tool) and a `⋯` menu (`chat-header-more`) — user decision 2026-12, made with the idle
  island so the header has room for it. The menu lists the full usage line (cost, ↑ ↓ R W), the context
  window, the rows `ChatView` builds with the pure `chatHeaderItems` (Resources with its live count, which
  reveals the Resources tool; MCP attention; Skills with its stale state), the `links`, and extension status texts. The trigger carries an
  attention dot (`headerNeedsAttention`: MCP attention, stale skills, or a link with a badge) and
  `data-resources-active` (the Resources count, for tests and assistive state). Below the `@md` chat width
  the cost/context figures leave the row; the menu's usage line keeps them. `links` are one row per chat
  action the shell offers (an extension panel opened for this chat, in a tab): `ChatView` receives
  them as its `chatActions` prop (`lib`'s `ChatAction`, [[submodule-web-shell]] § Extension panels) and
  shows them once the chat has a session file (the store's `selectChatPersisted`), so chat never reads
  the extension registry. An action carrying a `badge` (resolved by the shell) shows its count as a
  `components` `CountBadge` footnote after the label: the row's accessible name reads "<label> · <badge
  label>" ("Insights · 3 findings to look at", `badgedName`). *Superseded (2026-12):* header links, the
  Resources button and the Skills pill side by side in the row. Every action opens a tab; nothing shows beside the chat inside its tab (user
  decision 2026-11-30, [[module-ext-session-insights]] § Decisions). Its Skills row opens the Skills
  manager; the presentational **`SkillsButton`** pill remains `NewWorkspaceDialog`'s trigger), and **`SkillsDialog`** (the **Skills manager**: a catalog
  grouped by source with **sticky section headers** — the first-party **ThinkRail** and **Pi** groups lead
  (above the All-plugins master, which governs only the plugin groups), then Personal / **a group per
  installed Claude plugin** / the repo's Project skills last — each with its admission verdict,
  project-trust (the same `projectTrust` derivation and copy as the Welcome notice — `useProjectTrustSummary`
  plus this catalog's untrusted aliases, so a worktree-only alias still shows — so in a chat it is the place
  to grant pi-level trust, and its `project.setTrust` carries `resources: true` exactly when it named the
  project's Pi resources), re-confirm-new, a per-group track/thumb **switch** + an **All-plugins** master, and per-skill
  switches. Each skill row reads as a name (card title) over its description clamped to two lines (full text
  on hover), so a scan of similar "Use when…" lines still tells skills apart. Switch position plus semantic colour carries state without visible On/Off text; the switch target
  alone mutates, while unavailable controls keep the existing trust/parent explanation and acknowledgement
  behavior. It runs in **two modes** via an optional `workspace` prop: chat (`skills.state`, per-workspace
  skill overrides, + a **Reload** that applies changes to this chat's session via `session.reloadResources`,
  disabled while streaming) or project (`project.skills`, per-project-baseline toggles, no session) — the
  latter reused by `panels` pre-session). Group state reads through the contracts' `isSkillGroupEnabled`
  with `store.otherAgentSkills`, so the switches match the host gate; while that host default is off and a
  Personal or plugin group stays off, a `skills-other-agents-off` note points to the per-project switch and
  Settings → Skills. A `skills-size` line shows the loaded skills' count and an estimated listing
  size (`skillCatalogSize`: name + description + path + per-entry markup at ~4 chars/token, an estimate
  rather than pi's figure; a `manualOnly` skill counts as on but costs nothing, since pi never lists it).
  Up to the host listing budget's floor (`SKILL_LISTING_MIN_TOKENS`) it is the per-request cost; past it,
  the line says each request lists at most `SKILL_LISTING_MAX_TOKENS` of it and the agent searches for the
  rest, since the model's window sets the budget in between. Past that ceiling it turns warning colour with
  a hint to switch unused groups off. All props-driven; behavior detail lives in the components' jsdoc.
- **Attachments (`promptImages.tsx`, `attachments.ts`)** — any file, picked, pasted or dropped, joins one
  draft beside the images (`PromptImagesState.files`: picked bytes or a local path; browser-local, never
  persisted). **Classification:** contracts' `attachmentImageType` — a raster image by type or extension,
  HEIC, TIFF and AVIF included, so one the webview cannot decode keeps its error chip on every path — takes
  the image path above and goes to the model only, never to disk; SVG and every other file becomes a file chip (kind icon, name, size, "→ workspace"), refused onto an error chip over
  `CHAT_ATTACHMENT_MAX_BYTES` (100 MB) or on a host below `CHAT_ATTACHMENTS_PROTOCOL_VERSION` (images still
  work there). **The paperclip** (`AttachFilesButton`, composer bottom row and New Workspace) is an
  `IconButton` (an explicit `tabIndex={0}`, the tab stop WebKit's Tab needs) over a hidden
  `<input type="file" multiple>`: the webview's own chooser (GtkFileChooserNative
  on Linux), never Electrobun's synchronous `openFileDialog`, which would block the in-process host. Open
  returns focus to the field, the input's `cancel` event to the paperclip. **Send:** `Composer.onSubmit` may
  answer a promise; until it settles the draft is held (field read-only, chips locked, a "Copying files…"
  chip, sends refused) under an `AbortController` kept on the draft (`PromptImagesState.upload`, so a
  remounted composer still reaches it). Esc in the field or the chip's × aborts it: the upload stops, nothing
  is sent, the draft stays as it was — at once, also while a pasted file's host copy is still out (its late
  answer only records the path, so the retry doesn't copy it twice; [[submodule-web-transport]]). The field's own editing keys are inert meanwhile — ↑/↓ recall, the `@` and
  `/` menus (hidden) and template-slot Tab — so a cancel gives back exactly the held text; Esc, Shift+Tab to
  the chips and the other focus moves still work. Whatever reaches the composer meanwhile merges instead of being lost —
  restored queue text (Stop, Edit on a queued message, a failed queued send) goes above the held text
  (`withRestoredDraft`, the one rule), restored images join as new chips, history Insert / Insert-and-send,
  a suggestion and a template add their text the same way, and an extension's composer edit waits for the
  hold to end. An accepted answer removes only what it sent — the held text (`withoutSentDraft`) and the
  chips present at submit; a refused one, or `onSubmit` throwing (*Couldn't send*), keeps everything with
  the reason on the command-error chip, and each file the host already wrote keeps its path
  (`PromptFile.copied`), so a retry does not copy it twice. `ChatView` hands the files to transport's `uploadPromptFiles` in order —
  picked bytes over HTTP (`PUT /attachments/`, never the socket), a pasted local path by name
  (`attachments.copyLocal`) — then sends the text with contracts' `withAttachedFiles` trailer (the
  `start_workspace` format) listing the worktree-relative paths. New Workspace has no worktree yet, so it
  copies into the host data dir, lists absolute paths, and its file chips name ThinkRail's attachments
  folder ("→ attachments"), never the workspace. `/compact` and `/name` refuse a draft with files as
  they refuse one with images. The sent bubble shows the trailer as plain text. **Keyboard:** the strip is one
  horizontal `listbox` stop with a roving active option (`chipKeyAction`: ←/→/Home/End move, Delete lands on
  the chip that takes the removed one's place, Backspace on the one before, the last removal or Esc returns
  to the field); × is `tabIndex=-1`, for the mouse and hint mode. In New Workspace the strip precedes the
  field in DOM, so the browser's order holds. The composer's strip sits above the shell in DOM while its Tab
  place is between the model picker and the field, so there it leaves the browser's sequence and the
  composer routes it: field Shift+Tab → chips (after a waiting question's claim), chips Shift+Tab → picker,
  picker Tab → chips (the picker forwards its trigger's keys, `onTriggerKeyDown`, only outside an IME
  composition), chips Tab → field. **Paste and drop** (`attachmentPasteDropHandlers`): drop works
  anywhere on the composer (`onDragOver` on the fieldset). WebKitGTK ≥ 2.50.3 empties pasted and dropped
  files (CVE-2025-13947), so a paste without files asks the optional native clipboard
  (`__THINKRAIL_NATIVE_CLIPBOARD__`, feature-detected — the web has no desktop branch) only when it may hide
  files (`pasteMayHideFiles`: a `Files`, `text/uri-list` or image type, empty text, or text that is a file
  list by contracts' `copiedFilePaths` — `file://` URIs or GNOME's copied-files text, never bare paths, which
  paste as text); that paste is taken over and, when the bridge has nothing, its own
  text takes the chat's normal paste transaction (including folding and undo) or the workspace textarea's
  `execCommand("insertText")` fallback. Announced files the desktop could not
  list toast "Couldn't read the copied files" (a rejected read counts as `unreadable`). The read is pending work on the
  draft it was pasted into (`reserve()`: the "Attaching…" chip, sends refused, so Enter cannot send the text
  ahead of the screenshot) until its answer is applied; a paste during an upload is ignored. A late answer
  applies only to that draft's generation, so a reset or reopened draft drops it; a chat switched away from
  still gets its chips (the paste's owner), while the text fallback needs its own field still mounted —
  otherwise it is dropped rather than typed into whichever field has focus. A copied image becomes `image.<subtype>` (`image.png` for a
  screenshot); copied files arrive with their image bytes or as local paths, and an image file the desktop
  sent without bytes (past its budget) or an `oversized` image lands on the error chip "too large to paste",
  never in the workspace. A drop that announces `Files`, or a URI list it hands over empty
  (WebKitGTK's view of a file-manager drag, `dropHidesFiles`), carries nothing and toasts — "Drag and drop
  isn't available on Linux" where the desktop bridge is present, else the neutral "The dropped files didn't
  come through" (a WebKitGTK browser, say); the composer accepts such drags (`dragMayCarryFiles`) and cancels a link
  dropped outside the field. Removal gate: [[electrobun-compatibility]].
- **Live session telemetry follows Pi's finalized boundaries.** `SessionStatsBar` renders only the host's
  authoritative `session.getStats` snapshot; the web never derives billed totals or context usage from
  message content. Totals include delegated subagent spend, which the host records into the parent as pi
  `usage` entries after each response of a running subagent and at its run's end, so the toolbar moves
  while a subagent works instead of jumping when it finishes. The mounted chat refreshes on mount/reconnect, after each finalized message, compaction,
  settlement, and appended spend- or context-bearing entry (`usage` from subagent runs or cache warming,
  `compaction`, `branch_summary`, `context_edit`), and after Pi accepts a model change (`ChatView` calls the store's
  `invalidateSessionStats`, so every reader of the tick — the header and the Context tool — re-reads on it). A reconnect read may race a restarted host before
  transcript sync has reattached the persisted session, so that sync edge retriggers the read. Consecutive
  Pi events batched into one store commit
  collapse to one read, and a response superseded by a newer session revision, host generation, or unmount
  is ignored. Text deltas do not trigger reads because Pi itself cannot finalize new usage until the message
  boundary; transient read failure keeps the last good snapshot rather than replacing it with guessed state.
  The context figure (`▰▰▱ 31%/200k`) is a button when the chat passes `onOpenContext`: `ChatView` asks the
  layout to reveal the **Context** tool (`requestToolView`), whose breakdown of that window — by system
  prompt, tools, skills, project context and messages — the host computes too ([[submodule-web-panels]]).
- **Composer document.** The chat alone hosts Tiptap 3 / ProseMirror: one mounted editor, one undo history.
  The redo keys (`Shift-Mod-z`, `Mod-y`) are consumed even with nothing to redo: ProseMirror's keymap
  retries a failed shifted letter without Shift, so a Ctrl+Shift+Z whose key reads `z` (Caps Lock, or
  Playwright on Linux CI) ran undo (CI finding, 2026-12).
  The draft stays a plain string with chip ranges for pi, templates, history and extensions. Only an explicit `@` file pick or Artifacts mention collapses a path; directory picks
  keep completing. A plain clipboard paste over 10 lines **or** 1000 UTF-16 units after newline normalization
  collapses in place; converting a paste is explicit only (*Explicit paste conversion*). No disk write,
  placeholder syntax or automatic recognition on recall. Clipboard and
  submission expand atoms in order, including indentation and line breaks. Only recognized slash commands
  without a folded paste trim surrounding whitespace. Recognize commands from the session snapshot plus
  native commands, independently of menu refreshes; native parsing must not trim again. Template mirrors
  copy chips with the slot text; removing unfilled markers shifts ranges without reformatting other text,
  and the space joined beside a removed marker is never a chip's own first character.
  `finalizeDraft` (`composerDraft.ts`) is that one finalization, shared by send, insert-and-send and the
  agent preview. Recover failed sends and interrupts from that finalized snapshot, not the unexpanded
  draft. Clicking an atom or pressing F2 beside it turns it into
  editable text. Word deletion stops at the chip or deletes just the chip when adjacent. Undo and redo
  restore the matching slot ranges, flags and active index without replaying the edit as typing. Slot state
  travels in an invertible history step, not document attributes: changing root markup replaces the DOM
  during IME composition. Slot navigation alone creates no undo event. Each metadata step joins two
  history revisions, objects its inverse swaps; identity is never text or document. A synced replacement
  or a derived slot edit mints a fresh revision even for identical text, and the first edit after a
  navigation does too. Navigation records the slot state on the current revision, so an undo or redo
  landing there restores the last state seen at that history position: a slot dismissed after an undo
  stays dismissed through redo and undo, while re-picking a template over a dismissed copy restores the
  new session. Revisions live only in that editor's history and state. History belongs to the mounted
  editor, not the session; the runtime retains text and ranges ([[submodule-web-store]]).
  Markdown is presentation only (*Live Markdown formatting*): its decorations never change the text, parse
  a hidden paste, turn links into actions, import HTML or change what is sent. Chips interrupt inline spans.
  Markdown and `@` mentions skip fenced code (*Live code*), and a chip inside a fence never closes it. A
  mention whose `@` lies inside the inline code around the caret (the editor's parse, `markdownCodeAt`, in
  both modes) opens no completion either; one beside the code still does.
  Active template and slash argument decorations take priority so the current target stays legible. For
  multiline browser input, use the event's target range
  or the current DOM selection: the model can still hold the old caret before `selectionchange` arrives.
  For the same reason, reconcile the browser caret before Escape or a shortcut can move focus away —
  except at a live table's gap (*Live tables*), which no DOM caret can express.
  Yield unclaimed Escape to the shell instead of letting ProseMirror consume it. On a single line Home
  explicitly selects the start, which ProseMirror otherwise mistook for an accidental reset after focus.
- **Composer source structure** (`composerSource.ts`, `composerFence.ts`, `composerTable.ts`, plugins in
  `composerStructure.ts`). The document is a lossless
  projection of the draft: top-level blocks joined by one implicit line feed, each a text block (literal
  line breaks, inline atoms), a fenced code block or a recognized GFM table. A list item line, with the
  non-blank lines continuing it (not a fence, heading, rule or quote), is a text block of its own
  (`composerItems.ts`, one linear line scan that reads interruption and indented code as GFM does), so its
  wrapped lines can hang at its text; other lines between tables and fences stay one block. A line
  starting inside a formula (the scanner of *Live Markdown formatting*) never opens one: it continues
  the open item or stays text, so `+ b` in a multi-line `$$…$$` keeps the formula in one block. With no
  parse here, `itemFormulas` guards the formulas with the backtick code spans it matches itself (a run
  closed by the next run of the same length, an escaped opening backtick left out, never across a blank
  line or a line starting an item, quote, heading, rule or setext underline), so `` `echo $$` `` is
  code as the decorations read it; that pass runs only when a draft has both a formula and a backtick.
  At most 1,000 item blocks per draft, and none in a stretch over 64,000 UTF-16 units, which stays one
  literal block.
  The list keys read the run of adjacent text blocks as one text, and `editLines` replaces more than 64
  lines across such a run in one step, as within one block. A code block is one
  `composerCode` textblock holding its opening line, body and closing line literally, blank lines and
  indentation included. `composerFence.ts` is the one fence scanner, shared by the blocks, the table
  scan, the inline decorations and mentions: a top-level fence is 0–3 spaces and three or more backticks
  or tildes (a backtick info string has no backtick), closed by a line of the same character at least as
  long with nothing after it, or else running to the end of the draft. It scans the draft with each chip
  as one placeholder character, so a folded paste neither opens nor closes a fence. A table keeps every source character as text in
  the same editor: a row per line (rows also join by one implicit line feed) holding `cell` textblocks for
  the content GFM reads — an escaped `\|` stays literal — and `syntax` textblocks for indentation, pipes,
  padding, text after the last pipe and the whole delimiter row. Reading concatenates; nothing is
  re-serialized from an AST and no cell is a separate input. One walk maps UTF-16 offsets to positions
  and back for selection, insertion, dictation, templates, decorations and history; at a cell/syntax seam
  the cell wins. Structure follows source: after an edit, an appended transaction re-derives the blocks
  from the unchanged text and replaces only the differing range, restoring the selection by offset, so
  typing `|`, a newline or a delimiter row restructures without changing text and an incomplete table
  stays editable source. The cell holding the caret keeps spaces and tabs typed at its edges as an
  in-progress edit, so a multi-word cell edit never strands the caret in hidden padding, and a cleared
  cell keeps the caret wherever it stood in its padding (an empty cell's canonical anchor, pipe plus one
  space, yields to it); the next edit elsewhere returns them to padding, while existing padding never
  moves into a cell. Never during IME
  composition: its end triggers the pass, merged into the composition's undo step. Never after undo or
  redo either: history restores documents that were already structured, and ProseMirror files a step
  appended to them under the opposite branch without remapping the rest. Recognition scans lines once,
  linearly, for top-level fences and blank-line runs, tracking the line that could own an indented run in
  the same pass. Bounds apply before any test: a run over 4,000 UTF-16 units, or past 32 runs or 16,000
  units of runs per draft, stays editable source with its text untouched. Only a run with a
  delimiter-like row goes through micromark with GFM, the feed's parser, through the editor's run cache
  (`composerGfm.ts`, shared with *Live Markdown formatting*), so typing re-parses only the edited run. No
  full GFM pass per key.
  `@tiptap/pm/tables` stays unused: its cell map and `fixTables` normalization add cells, which
  contradicts literal GFM rows. Edits crossing textblocks (a selection over cells, typing, Enter or
  Shift+Enter, paste, cut, drop or Backspace/Delete at an edge, dictation) apply as one source-range
  replacement — except the live grid edits under *Live tables*; within a textblock native editing stays. The composer owns its keymap: Tiptap's core keymap stays off,
  because its block commands (`exitCode`, `joinBackward`, `clearNodes`) were inert only while the schema
  held one block. Other Markdown stays text in the document; its presentation is decorations.
- **Long text runs** (`composerChunks.ts`, both modes). A textblock over 64,000 positions (a revealed log,
  a long code body) is presented as runs of at least 32,000 positions that each end just after a line
  feed: attribute-free inline decorations, so the runs are adjacent DOM text nodes in the same inline flow
  with no wrapper, style or widget, and carets, arrow stops, word boundaries, selection, IME, copy and keys
  behave as in one text node. The browser re-measures and ProseMirror re-reads only the edited run instead
  of the whole text. Runs are plugin state mapped through edits, a run's start inclusive, so typing never
  moves a seam; an edit's range is read in one pass over its step maps (`Transform.changedRange`), and it
  re-tiles only between the nearest untouched seams, and only when a seam no longer
  follows a line feed or a run (or the untiled tail) grows past 64,000 positions; a block that shrinks back
  loses its runs. During an IME composition runs are only mapped, and the edited range is repaired once a
  transaction without the composition arrives (its structure pass). One line longer than a run stays one
  run. Runs are coarse because Chromium pays ProseMirror's per-cut string interning over the rest of a
  long text node at every decoration boundary; for the same reason Markdown in such a block stays literal
  (*Live Markdown formatting*). Typing near the start of a huge run still re-lays out the
  inline flow after it. *Rejected:* block-level run wrappers (they isolate layout, but any other decoration
  inside a run — Markdown, a slot tint, fence hiding — splits it into several wrappers, each its own block,
  and native Backspace/Delete at a block seam rewrote the parent DOM); a widget or hidden line feed per seam
  (invisible extra arrow stops); several textblocks per run (list keys, formatting and Select All would
  change at seams).
- **Live Markdown** is an editor-level presentation flag (`liveMarkdown` prop; `ChatView` passes Settings ›
  Chat › **Live Markdown**, the client-local `composerLiveMarkdown`, on by default — [[submodule-web-store]])
  held in plugin state and mirrored as the root's `data-live-markdown`. Switching is a
  meta-only transaction: no document step, no new `EditorState`, undo, chips and selection intact. Live,
  cells form a grid aligned by the delimiter row — header cells in `tr-text-button` on the elevated
  background, every cell with 12px/4px padding and tabular figures — while syntax nodes and the delimiter row are not
  rendered, and Backspace/Delete do not cross a cell or table edge. Navigation that lands in hidden
  syntax (Chromium's End, say) snaps to the nearest cell edge; an edit that leaves the caret there (an
  open delimiter row or a row still short of the header's cells) instead shows that one table as source,
  a node decoration kept until the selection leaves the table. An edit that ends the draft right after a
  final table's closing pipe, on a row with at least the header's cells (or the delimiter row), completes
  it: typed or inserted at once, like a paste, it shows the grid with the caret at the gap below, and
  Shift+Enter there starts the next row's line. *Trade-off:* a character typed after such a pipe starts
  a paragraph, so a row wider than its header is typed before its last pipe; no character is lost. A synced replacement (a template, a recall, an extension edit) is never such an edit, so
  a template ending in a table opens as a grid with its slot selected. Either way the caret never rests
  where nothing is drawn. Off, the same nodes flow as
  literal source lines and every character is editable; an edge Backspace/Delete removes the
  neighbouring source character. Presentation is CSS, attributes and decorations only, so switching adds
  no step and never replaces a block's element; live tables add `table`/`row`/`columnheader`/`cell` roles
  as node attributes, live code blocks get their state as node attributes, their fence lines as
  inline decoration spans and their controls in the header element their node view always owns, filled
  only while live (*Live code*), and other Markdown gets its styles, hidden syntax, task boxes and
  formulas as decorations (*Live Markdown formatting*). Switching on never moves a
  selection that touches syntax: every table holding a selection end in its syntax shows as source
  instead (two at once when a range spans tables), for as long as either end stays in it — later
  updates included — so a range made in source stays a literal selection; only a caret at the very end
  of a final table, after its last syntax, becomes the gap below. An external draft reset builds a fresh state with the flag the
  hook is given — never the editor's stale default — so a mount with the preference off keeps its caret
  at the literal end, and the hook reports the caret the state actually holds.
- **Live tables** (`composerTableEdit.ts`, keys in `composerContext.ts`, `ComposerTableBar.tsx`) — live
  Markdown only, never in a table shown as source or off; every edit is a minimal source edit.
  - **Gap below a final table.** A table that ends the draft has a ProseMirror `GapCursor` after it (drawn
    as a blinking caret line, `data-composer-gap`; no gapcursor plugin, so no gaps inside rows): reached
    by Tab past the last cell, Right at the end of the last cell, Down in the last row, a click below the
    table (the last row with cells, so a header-only table reaches it from its header, past the hidden
    delimiter row), and by a paste or its conversion, drop, reset, switch on, undo or programmatic focus at the draft's end that
    would otherwise rest in the table's trailing syntax (a last cell without a closing pipe keeps the
    caret). Reaching it changes no text; Left, Up, Backspace (with any modifier) and Shift+Tab return to
    the last cell; Escape yields to the shell; off mode turns it back into the literal end. One rule
    (`tableGapPrefix`) prefixes text inserted there with `\n\n`, because GFM reads a line right after a
    row as another row: typing, paste, a drop below the table, dictation, chips and the
    `ComposerHandle` inserts (`insertAtCaret`, a `paste` edit such as Artifacts' Mention in chat or an
    extension's) when they land at the gap — or, unfocused, at a draft end that is the gap. Never for
    a full replacement, off mode, a table shown as source or a cell. Shift+Enter there inserts one
    literal `\n` and nothing else; any other literal text, such as a multi-line `insertText` from text
    replacement, dictation or assistive tools, still gets the prefix. An IME composition starting
    there writes the prefix outside history: cancelled, it is
    removed and the gap restored; committed, prefix and text become one undo step. Keydown caret
    reconciliation skips the gap, and focusing the field writes the gap back to the DOM, so a Tab or
    raw `focus()` after a reset or a click elsewhere never lets the browser move the caret to the
    start; a click into the field still places the caret where it lands. The caret line is an editable
    widget whose DOM selection ProseMirror ignores: WebKit refuses a caret after a trailing
    non-editable block, so text inserted there without key events (`insertText`, as from the character
    viewer or text services) fired no event at all and was lost; now its cancelable `beforeinput` takes
    the prefix rule like typing.
  - **Contextual keys** (`runLiveKey`, a context registry that code blocks and lists also use). Priority: IME →
    open menu → template slot Tab/Escape → live context → shell (Shift+Tab out, recall, send). In a cell,
    Tab/Shift+Tab select the next/previous cell's content in row order and past either end move to the
    neighbouring block (a final table's gap; before a first table Shift+Tab falls through); Enter selects
    the cell below and on the last row adds a row; Shift+Enter stays the literal newline; the queue keys
    (`composer.followUp`/`interrupt`) match first. Escape releases Tab — the next Tab or Shift+Tab moves
    focus natively — until the caret leaves its cell, the draft changes or the field refocuses; a second
    Escape yields to the shell. The send button's key shows `composer.followUp` while a live context claims
    Enter (a cell, a code block or a list item holds the caret). A bare `insertParagraph` input with no
    keydown (a virtual keyboard's Enter) takes the same live Enter when one claims it and no menu is open,
    after moving the selection to the event's target range or the DOM selection; never during IME,
    dictation, read-only or at a table's gap. Anywhere else it stays the literal newline it was — it never
    sends — and `insertLineBreak`, multiline `insertText` and Shift+Enter stay literal. WebKit can split one
    multi-line `insertText` into text and bare paragraph inputs (seen on a plain typed line; a list line
    got one input), which the editor cannot tell from a virtual keyboard's; and once the editor has
    handled such a break, WebKit inserts the next text at its own stale position before it (`Hello` +
    `one\ntwo\nthree` became `Helloonetwothree\n\n`). So a plain `insertText` right after a line break
    input the editor handled — no key, composition or pointer press between them — is inserted by the
    editor at the event's target range (`insertionAfterBreakPlugin`); typing, IME and dictation keep their
    native path. The shortcut catalog lists the three table keys.
  - **Grid edits.** A selection that partly covers a live table clears only cell content: syntax, rows
    and the line breaks around the table stay — including the blank line ending it, so text after the
    table never joins it as a row; text replacing it lands where the selection began. The selected
    source outside the table — lines and a fenced block's text alike — goes with the cells, so a cut
    from a cell into a code block no longer copies the code and leaves it in the draft. A table counts as
    covered when the selection reaches its first and last cells and extends past it on at least one
    side; its whole source is removed with the rest (a selection end snaps into a cell, so a first or
    final table could otherwise never be removed). Emptying a cell without a pipe on one side shows
    that table as source, since GFM would otherwise move the row's other values to new columns.
    Dragging a selection that touches a live table removes it by the same rule and drops its exact
    source text. Cut, copy, a drag's own text and drag-move carry a covered table's whole source and
    chips, including the hidden syntax past a selection end that snapped into its edge cell: they use
    the range the deletion removes (`liveGridRange`), so a paste after a cut restores the draft, and a
    drop inside that range (the gap below a covered final table, say) does nothing. Otherwise they
    carry the literal selection (a partly covered table, a cell, select-all, off/source mode). Off or
    in a table shown as source, a drag lands at the exact text offset it was dropped on. Select-all,
    Shift+Enter and off/source mode replace the exact range. A `|` typed into a cell that a pipe closes inserts `\|`; a backslash before it, an
    unterminated row (still being typed) or IME composition keep it literal.
  - **Row and column actions** (`composerTableAction`; the toolbar). New rows are `|` + two spaces per
    header column + `|`, with the current row's indentation, below the delimiter row when the caret is in
    the header; deleting removes the line and its leading break; the header row cannot be deleted or
    preceded. A new column adds two spaces and a pipe per row (beside the delimiter cell, its width as
    dashes), skipping rows too short to reach it, and adds an outer pipe only where none can hold the
    empty cell; deleting keeps one adjacent pipe so a pipe-less row stays a table row, judged by its
    structural pipes, never an escaped `\|` or a chip's. Cells past the header's width, which GFM
    drops, stay editable text, but column and alignment actions are unavailable there. Alignment rewrites
    only the column's delimiter cell, keeping its width while one dash remains; picking the current
    alignment clears it. Each action is one undo step and leaves the caret in the affected cell.
  - **Toolbar** (`composer-table-bar`, the `Toolbar` primitive with a muted "Table" label — hidden on a
    row under 448px, *Docked toolbar* — and icon buttons): part of the docked toolbar area (*Docked toolbar*), shown with it (Aa hides both) while a
    live cell holds the caret — beside the formatting from a 768px (`@3xl`) chat, on a row of its own under
    it below that, where it wraps; it never floats. A menu, a slot session, upload or dictation disables its actions instead of
    hiding it. It follows the field in DOM order, so after Escape, Tab reaches it right after the
    formatting; mousedown is prevented so a click keeps the editor's focus and selection, and every action
    returns focus to the editor, so a control the action disables (Delete row on the last body row) never
    strands keyboard focus. *Superseded:* a bar floating above the box like the slot hint, only while focus
    was in the composer.
    The table itself scrolls horizontally inside the field rather than widening it.
- **Live code** (`composerCode.ts`, `composerCodeTokens.ts`, keys in `composerContext.ts`,
  `ComposerCodeHeader.tsx`). A fence is one code block (*Composer source structure*); nothing inside it is
  Markdown, a mention or a command. Budgets cap presentation, never meaning: only the first 32 code
  blocks of a draft are live (`liveCodeBlocks`) — colors, header, fence hiding and collapse — and later
  ones show as source (slab, every character, no colors or header) with their text untouched; an edit
  that brings one into the first 32 makes it live. The keys and the send key follow the block holding
  the caret (`codeBlockOf`, no scan), so Enter never sends from inside any code block.
  - **Token colors, in both modes.** Each live block's body, with a chip as one placeholder character, goes
    with its tag to the lazy worker through `highlightTokens` ([[submodule-web-lib]]), keyed per block, so
    a newer body replaces a waiting request. Bodies are colored in document order while their total stays
    within 20,000 UTF-16 units (`CODE_TOKEN_MAX_CHARS`); a block that does not fit stays plain, so a draft
    asks for at most 32 blocks and 20,000 colored units, which bounds the ranges too. Colors exist only
    on bodies inside that budget: an edit that pushes an untouched block past the 32nd or out of the
    units clears its colors at once (a late reply for it is dropped), and one that comes back asks again.
    Replies are cached by tag and body for the bodies inside the budget only, so the cache is bounded
    like the colors, and a block that moves, shifts index or is copied regains its colors without a
    request; a block asks only for a body neither cached nor already waiting under its own key. The reply is
    bounded token ranges named by `--code-*` role, never HTML; they become inline `data-code-token`
    decorations that `index.css` maps to the same roles as chat, so a theme swap needs no new highlight.
    Replies are published together, one transaction per microtask, never inside a view update; each
    applies at that moment to every block in the budget with its tag and body, and is dropped if none
    has them. An IME composition holds publication until it ends. A publication changes decorations, so
    ProseMirror writes its selection to the DOM and would overwrite a native caret move or extension whose
    `selectionchange` it has not read yet (ArrowLeft, then `v`, typed `notev`). Every asynchronous
    decoration redraw — this publication, the deferred Markdown parse and the formula refresh once math
    loads — therefore dispatches through one owner (`composerNativeSelection.ts`, a plugin with
    `dispatchWithNativeSelection`): its view records the focused editor's DOM selection after every render
    while both ends lie in the editor and drops it otherwise and on blur, and a redraw carries the DOM
    selection, direction included, when it changed since that record, the state holds a text selection
    and both ends map into text. With a gap cursor or node selection, an unfocused editor, no record yet,
    a DOM selection moved while the editor was blurred, or the browser's placement on focus, ProseMirror's
    selection stands; an IME composition still holds the redraws. WebKit's focus event still sees the
    page's selection outside the field and only then puts the caret at the start, which a record of that
    outside selection let the next render take (`!` typed after the search palette returned focus,
    2026-12). Setting the editor's props on a render (`setPropsWithNativeSelection`) first dispatches
    that DOM selection the same way, except during a composition: an attribute change redraws too, such
    as the placeholder the field's line measurement swaps after a paste, which under load reverted a set
    caret or a Shift+Arrow extension (2026-12). *Rejected:*
    flushing ProseMirror's private DOM observer, or holding a redraw until the selections agree, which
    needs a fallback that may never fire; a record per plugin, which left the Markdown and math redraws
    unguarded (independent review, 2026-12). A body that comes back unchanged
    while still wanted (a same-text paste) regains its colors from the cache. Until the next reply, applied
    ranges move with edits. An empty reply (no, plain or opaque tag, unknown language,
    oversized block, missing worker) clears the block. A draft reset builds a fresh state, so ProseMirror
    replaces the plugin view: the old one releases every key and ignores late replies, the new one asks again.
  - **Presentation.** Every code block is a slab on `container-elevated-bg` in the code font, in both
    modes, whose content scrolls horizontally rather than widening the field. Off, it is source with
    token colors: all fences shown, no header, keys or hiding; a block past the first 32 is the same
    source without colors and keeps the live keys. Live, the header is the block's first row in both
    states. Idle — the reveal range outside the block — its fence lines are hidden, so the header stands
    where the opening line was; once the range touches the block, its fences show muted — the editable
    opening line below the header, the closing line after the body — so no control covers source text or
    the caret however long the info string is.
  - **Reveal range** (`revealRange`, the presentation plugin). Selection-driven presentation — code blocks
    and Markdown syntax — follows the selection except during a primary-button pointer gesture in the
    editor: from mousedown until mouseup, dragend, contextmenu or window blur the range stays put (mapped
    through edits), so nothing under the pointer moves while a click or drag selects. A release that ends
    a drag lands the change at once. A release that ends a click or a multi-click (a collapsed selection,
    or a second or third press) keeps it until ProseMirror's 500 ms multi-click window passes without
    another press, so a double- or triple-click selects the text first clicked rather than text the
    reveal moved there; a key other than a lone modifier (an IME key excepted), window blur or teardown
    lands it at once, so the keyboard never acts on hidden syntax. Mouseup, dragend and contextmenu are
    heard on the window in the capture phase, so releasing outside the editor ends the gesture; blur only
    when the window itself loses focus, because the element blur that a press causes as it moves focus
    into the editor (from the block's header, say) reaches capture listeners first. While an IME
    composition is open, and until the structure pass after it, the range is mapped instead of followed,
    and a landing waits for that pass. The plugin view removes the listeners and the timer on teardown.
    ProseMirror places a mouse click's caret itself on mousedown; when the browser placed it instead (the
    press was not prevented: a tap), the release takes the collapsed DOM caret, since ProseMirror reads it
    only on a later `selectionchange`, so a paste right after a tap lands where the tap put the caret.
    **Focus.** The range exists only while the editor has focus: an actual blur shows every construct
    finished (code blocks idle, Markdown syntax hidden, formulas and boxes drawn) with selection and
    history kept, and focus shows the selection's fragment again. Not a blur: focus moving into the
    editor's own non-editable parts (a code block's header), or a blur during an IME composition. A blur
    caused by a press elsewhere (Send, the transcript) lands after that press's release, so nothing in
    the field resizes under the pointer, and a press that focuses a blurred field keeps it finished until
    the press lands. A click past a line's end needs no fix-up: anchors (*Live Markdown formatting*) give
    the browser a real caret position after hidden closing syntax.
  - **Header** (`ComposerCodeHeader`): a React portal into a non-editable element (`data-code-header`) that
    the block's node view owns beside its editable content, so neither the text, the clipboard nor the
    source map sees it; rendered for live blocks only, so the work is bounded by the 32. In both states and
    at every width it shows the language as the picker trigger with a chevron at the left (the catalog's
    display name, the raw tag, or "Language" untagged), truncated rather than hidden, so a narrow
    single-block draft still picks by touch or keyboard. The right group — a suggestion, Copy and
    Collapse/Expand — shows while the block is revealed, collapsed, hovered or holds focus; below 20rem its
    labels give way to icons, keeping their accessible names, and a long suggestion label truncates. The
    mockup puts the revealed controls after the raw opening line; they keep their own row instead,
    because visible editable source outranks that spacing. Every action applies to that block wherever
    the caret is, and each document change is one undo step. Mousedown on the header changes no
    selection; only a revealed block's header buttons are in the Tab order, so after Escape, Tab reaches
    them past the text. The editor refuses native input while it lacks focus: WebKit otherwise types
    into the draft at the editor's selection while a header button or the open picker has the keys.
    - **Picker**: Plain text (written `text`) and the catalog. It rewrites only the fence's first info
      word, keeping the rest of the info string, and returns focus to the editor when it closes, with the
      editor's selection mapped through the pick: focus entering the header or its picker keeps the
      selection (`keepSelection`), and the next focus that is not a press in the text writes it back to the
      DOM rather than reading the DOM's. *Why:* a redraw while the editor lacks focus (slot tints applied
      again) moves the DOM selection, and the shell's focus recovery can refocus the field before the
      picker does, so a value typed after a pick with a template slot selected landed past the line. An opaque
      first word — one holding a chip, or longer than 64 units — is no language: the block is not
      highlighted and shows no raw label or suggestion, and a pick inserts the new tag before that word
      (with a space), so the chip and the text around it stay.
    - **Suggestion**: for an untagged block, a local guess (`guessCodeLanguage` over the body's first 4,000
      units: JSON that parses, or exactly one of a few unambiguous signatures) is offered as a button and
      changes nothing until pressed; an ambiguous block gets no suggestion, only the picker. A TypeScript
      annotation counts only before `;`, `,`, `)`, `=`, `{`, `|` or `>`, so YAML's `type: string` suggests
      nothing. A signature is read within one line — its spacing is spaces and tabs, never a line feed — so
      words on separate lines (a `package` column) suggest nothing and blank lines cost linear time (a
      leading `\s*` per line once made a 4,000-unit body of blank lines take ~55 ms per guess).
    - **Copy** copies the literal body, chips expanded, without fences.
    - **Collapse** is presentation state mapped through edits, never a text substitution: the block keeps
      its header (and, revealed, its opening line) and shows an "N lines" count. Text, copy, send, history
      and off mode are unaffected; the caret entering the hidden body reopens it, and collapsing moves a
      caret out of the body to the end of the opening line.
  - **Keys** (live mode, in every code block; each one undo step; Escape releases Tab as for tables).
    Enter inserts a newline with the line's leading whitespace, plus one indentation unit after an
    opening bracket on a body line.
    At the end of an opening line with nothing after it in the block — a newly typed, empty opener — it
    inserts the matching closing fence below and leaves the caret on the empty line between; an unclosed
    opener that already has a body (recalled, restored or pasted) only gets the newline, so its body stays
    code, and a body line that only looks like a fence never closes. Shift+Enter stays a literal newline.
    On a body line, Tab inserts one unit at a caret or indents every touched non-blank line; Shift+Tab
    outdents touched lines by up to one unit and claims the key even when nothing moves. On a fence line
    Tab falls through. When more than 64 lines change (`editLines`, shared with the list keys), they
    change in one replacement step that keeps their chips and maps the selection, direction included, as
    per-line steps would; fewer keep a step per line, so applied token colors move with their text. *Rejected:* a
    step per line at any size — every plugin then maps through thousands of steps and each step copies the
    block's text, so Tab over 12,000 selected lines took seconds (review finding, 2026-12). The unit is a tab when body lines start with tabs, else the smallest body
    indentation (2–8 spaces), else the language default (Go a tab, Python four), else two spaces, judged
    from the body's first 4,000 units. The shortcut catalog lists the code keys.
  - **Wrap as code** (`wrapComposerCode` over the pure `fenceCodeDraft`, for selection and explicit paste
    controls) puts a range
    between fence lines of its own, adds line breaks where the range starts or ends mid-line, keeps
    chips, selects the wrapped text and is one undo step. A trailing selected `\n` stays outside the
    block unless it is inside a chip, which stays whole inside. Its backtick fence is one longer than any
    backtick run starting a line in the range, folded paste text included, so the sent text stays one
    block. It refuses a range inside or partly over a fence (no nested fence) or with an end inside a
    chip; a range containing whole fences is wrapped, and one that only touches a closed fence's edge
    (starting where its closing line ends, or ending where its opening line starts) is outside it. An
    unclosed fence runs to the end, so any range from its start on is inside.
- **Live Markdown formatting** (`composerGfm.ts`, `composerMarkdown.ts`, `composerMath.ts`,
  `composerList.ts`, `composerFormat.ts`, `composerInsert.ts`, `ComposerFormatBar.tsx`). Markdown outside
  fences is parsed with positions by the feed's GFM parser and shown as decorations of the literal source.
  - **Parse.** The draft, with each chip as one placeholder character and every fence left out (all of
    them, not only the live 32), splits into blank-line runs — the runs table recognition uses, an
    indented run parsed with the line that owns it. Runs are taken in document order within 16,000
    visible UTF-16 units and at most 200 runs; a run over 4,000 splits at line ends and a line over 4,000
    is not parsed. What a pass parses — each run with its owner's lines and its definitions — counts
    against 16,000 units too, so overlapping indented runs cannot multiply the work, and a run with more
    than 1,000 emphasis delimiters (`*`, `_`, `~`) is not parsed, since micromark matches unpaired ones in
    quadratic time. Everything past a bound stays literal source: a deterministic fallback, not a queue.
    Up to 1,000 constructs are shown. Each editor owns one run cache, keyed by its schema and swept to the
    runs of the last two passes (a new document or a new editor state starts a pass); a generation holds
    256 runs, more than one pass touches (200 Markdown runs plus 32 table runs), so a pass never evicts
    its own runs, and nothing outlives the editor or keeps old prompts in a module. A pass parses at most
    1,000 units of new runs synchronously, so typing re-parses only the edited run; larger misses parse in
    later tasks (the editor window's timers), at most 4,000 units each, each task parsing at least one, so
    the queue empties and the editor goes quiet. Meanwhile a pending run keeps its previous constructs,
    mapped through the edits and presented by the current reveal range and mode like any other — never as
    stale hidden syntax in the caret's fragment or with Live Markdown off — and formatting, mentions and
    `markdownAround` ignore them. A result applies by run text, so a stale one cannot. Definitions are read
    only from the lines of the runs a pass takes — never from fences, folded pastes or code: a footnote
    definition, or a link definition with a destination (and optional title) on its line. A run citing
    such a label elsewhere gets a synthetic `[label]: .` per cited label, each after a blank line (links
    before footnotes), and a reference is shown only when a parsed run really defines its label, so a
    definition the parser rejects (an empty or invalid destination, a line continuing a paragraph) resolves
    nothing. Block structure spanning blank lines (a loose list, a multi-paragraph item) is read per run.
  - **Constructs.** ATX and setext headings, quotes, thematic breaks, bullet, ordered and task items,
    emphasis, strong, strikethrough (`~`/`~~`), inline code, links (inline, reference, `<…>` and literal
    autolinks; images read as links and load nothing), footnote references and definitions, and formulas
    in `\(…\)`, `\[…\]` and `$$…$$` — never a single `$`, never inside code, never after an escaping
    backslash, never holding a chip, never in a link's destination, an autolink or an image. Formulas
    outrank the emphasis or links micromark finds inside them, and the list or task items it reads from
    their lines. `composerMath.ts` is the one formula scanner, shared by the decorations, the item blocks
    and the list keys; it scans linearly, each delimiter, blank-line, chip and guard search resuming
    where the last one ended (guards merged once into sorted disjoint ranges).
    An inline construct holding a chip is not shown. Each construct is a `data-markdown` decoration over
    its whole source; live, each piece of its syntax is also a `data-markdown-mark` decoration naming the
    construct, so a construct renders as several spans.
  - **Presentation.** Off, every character shows as before: one styled decoration per construct, syntax
    included, and no hiding, widgets, table actions or list keys (the docked formatting stays: explicit
    commands insert literal syntax). Live, only the fragment the reveal range is in
    shows its source, syntax muted; everything else keeps its syntax hidden — emphasis, code, link and
    footnote brackets, heading and quote markers (the quote gets a rule), list markers — a thematic break
    draws a rule over its transparent text, a list item a marker, a task a checkbox and a formula its
    rendering. The fragment, by kind (user-settled 2026-12): an inline
    construct (emphasis, strike, code, link, footnote, formula) while the range is strictly inside it or
    overlaps its source, never with a caret on its edge, so a caret right after `**bold**` or `$$…$$`
    leaves it drawn; a heading, quote, rule or definition anywhere on its line; a list or task item while
    the range is in its indentation or marker, from the line start up to its text, so the caret editing
    an item's text keeps its bullet or box. A typography class applies only where no enclosing construct
    set one (bold text in a heading keeps the heading's size).
  - **Syntax boundaries.** A browser puts native input, its target ranges and a click past a line's end
    before `display: none` text, so every caret position outside a drawn construct is made real: a
    non-editable `img` anchor, 1px wide with a −1px margin (zero layout width; Chromium's hit testing
    ignores a zero-width box, WebKit takes only an `img` at a line start), follows each hidden closing
    run — one per run, however many constructs close there — and precedes an inline construct's hidden
    opening at a line start. A formula's widget sits after its hidden source and serves as its anchor;
    list and task widgets sit at the item's text. Keys never act on hidden syntax: ArrowLeft, Backspace
    (any modifier) at a drawn construct's end and ArrowRight, Delete at its start step inside across that
    syntax instead (Shift extends), revealing it, with no text change; Left at an item's text steps to its
    line start, and Backspace (any modifier) there removes its marker and box as one undo step, keeping
    the text on its line (the next Backspace joins the line above). A double-click beside hidden syntax
    selects the visible word next to it, not the syntax.
    Home and a click at a line start put the caret before a leading construct; typing there and after
    one lands outside it. *Rejected:* revealing syntax adjacent to the caret (the old line rule, and the
    closing tail it needed) — it hid finished formulas and moved text as the caret passed; zero-width
    in-flow syntax (composition text would vanish into it).
  - **Lists.** A bullet item's marker shows as `•`, an ordered one's as written (`7)`, `10.`), right-aligned
    in a box `20px` per depth wide (`data-composer-marker`, the glyph a pseudo-element, so no widget text
    reaches the source or copy), its indentation hidden; a task's box sits in the same box. Its block
    (*Composer source structure*) hangs at `20px` per depth (`text-indent: … hanging`), so wrapped lines
    and continuation lines start under the item's text — only an item starting its block after
    indentation alone: a quoted item's block, which holds the lines around it, hangs nothing. Nothing is
    renumbered or normalized, and the caret in the indentation or marker shows them literally (wider
    numbers than the box shift the first line, never the source). *Rejected:* an inline wrapper per line (ProseMirror wraps each text piece
    between decorations separately, so a line cannot own one box), a hanging indent on the whole block
    (it hangs plain paragraph lines too).
  - **Long blocks stay literal.** A text block over 64,000 positions — the size *Long text runs* splits —
    gets no Markdown presentation in either mode: no styles, hidden syntax, boxes or formulas, every
    character as typed. Its constructs are still parsed and placed, so formatting, `markdownAround` and
    inline code keeping a mention literal behave as anywhere else, and other blocks keep their presentation.
    Why: ProseMirror cuts a text node at every decoration boundary and interns the rest of it on each
    redraw, so constructs early in a huge block made every key pay for the whole block (before a
    20,000-line log, 150 bold words cost ~100 / ~110 ms a key in Chromium / WebKit and 500 inline code
    spans ~280 / ~110 ms, against ~18 / ~34 ms without them); editable source outranks decoration there. The cut-off is block
    size alone, so presentation never flips with the number of constructs; below it the cost is bounded by
    1,000 constructs over at most 64,000 positions. *Rejected:* restructuring or re-splitting the document
    for presentation (two models of one source) and a size × construct budget (less predictable).
  - **IME.** While a composition is open, and until the structure pass after it, decorations are mapped,
    never rebuilt, so no DOM under the composition changes; the pass rebuilds them.
  - **Formulas** load KaTeX (`katex`, the only copy in the bundle, already behind mermaid) lazily on the
    first live formula and render MathML only, into a non-editable widget built with DOM calls:
    `trust` off, `maxExpand` 1,000, `maxSize` 20, at most 64 formulas of up to 2,000 units each. A formula
    that fails to parse, one past the limits, and every formula until KaTeX loads or after it fails to
    load stay styled source. Validity is cached per editor. `$$…$$` and `\[…\]` render in display style,
    so a fraction keeps its full size: on lines of its own a centred block at `tr-heading-lg` (MathML resets
    the weight) with vertical padding, mid-sentence an inline box; `\(…\)` stays text style. When KaTeX
    first loads, the redraw keeps a focused caret in view. A click on a rendered formula opens its source
    with the caret before the closing delimiter, after the body's last character.
  - **Task boxes** (`toggleComposerTask`): an item GFM reads as a task gets its box when the `[ ]` comes
    before the item's first inline content on that line — the paragraph's first child, because GFM starts
    that paragraph at the box when the text opens with emphasis, code or a link — so `- [ ] **Build** it`
    is a task like `- [ ] Build it`, nested, quoted and ordered too; a malformed box stays item text. A
    press keeps focus and selection; the click flips the box's one character (`[ ]` ↔ `[x]`, `[X]` →
    `[ ]`) at the position the widget resolves then (it sits at the item's text, its key holding the
    offset back to the box), only if that text is still a box, as one undo step
    that maps the selection and does not scroll. The box is not a tab stop; the keyboard edits the
    revealed source. Its accessible name is the text its line shows after it — hidden syntax and a
    folded paste left out, a file chip as its mention, whitespace collapsed, the first 80 units of at
    most 1,000 scanned, then `…` — part of the widget's key, so an edit, a move or a reveal renames it;
    a line showing none is "Untitled task", translated when the widget is drawn, and a locale switch
    redraws widgets with the node views. *Rejected:* `aria-labelledby` the item text — the
    text is pieces of one text node split by other decorations, with no single element to point at.
  - **List keys** (live, a context in `composerContext.ts`, read from the caret's line, not the parse, so
    no budget changes them): on a bullet, ordered or task item line of a text block, or a line that
    continues one without a blank line between (as GFM reads a lazy line), quote prefixes and
    indentation kept — but, as GFM reads them, an empty marker or a number other than 1 right after a
    paragraph line (a setext underline, continuation text) and a line indented four columns with no item
    above (indented code) are text, so Enter there stays the shell's and never edits the line; a line
    starting inside a formula (found as the item blocks find it, at most 200 lines back) is, as they read
    it, never an item nor the item a later line continues, yet continues the item open above it (so Enter
    right after a formula in an item starts the next item instead of sending), and, with no item open
    above, is text, as are the lines continuing it; emptiness is judged right after the marker, as GFM
    does, so a task box is content and `Title\n- [ ] ` is an item
    whose Enter ends the checklist instead of sending — Enter starts the next item (an ordered number plus one, a task unchecked) and moves
    the text after the caret into it; on an item with no content it clears the line's marker, ending the
    list, so the next Enter sends; with the caret before an item's content it adds a line break before
    the item. Tab indents the touched item lines to the content column of the item above at the same
    depth (else by their own marker's width) and Shift+Tab outdents them to their parent's indentation
    (one step past 64 changed lines, as for code keys),
    claiming the key even when nothing moves; Escape releases Tab. A thematic break, a heading or a
    fence line is never an item. Shift+Enter stays a literal newline; nothing is renumbered.
  - **Formatting** (`formatComposer`, in both modes): bold `**`, italic `*`, strikethrough `~~`, inline code (a
    backtick run longer than any inside, padded when the text starts or ends with one) and link
    (`[text]()` with the caret in the parentheses, or `[](url)` around a URL) toggle on the selection,
    trimmed of edge whitespace: a selection inside or exactly over that construct, or a caret strictly
    inside it, removes the construct's own syntax; otherwise it wraps, and a caret gets an empty pair
    (one insertion, see Template slots). It
    refuses inside code or a formula, partly over one (a selection wholly enclosing an intact code span or
    formula still wraps it), and across a blank line or a cell edge. Select All over a draft that is one
    text block (chips and edge whitespace kept) formats like the same text selected by hand, toolbar
    included; over a table, a fence or a list item's own block it refuses, and on a blank draft it acts as a caret. Each is one
    undo step selecting the content. Code block uses *Wrap as code* with no language (the header suggests one). The keys are composer local commands that act in both
    modes: `composer.bold` `Mod+Shift+B`, `composer.italic` `Mod+I`, `composer.strikethrough`
    `Mod+Shift+X`, `composer.inlineCode` `Mod+E` and `composer.link` `Mod+Shift+K` — `Mod+B` and `Mod+K`
    stay the shell's side panel and search.
  - **Docked toolbar** (`composer-format-bar`, user-settled 2026-12 from `composer-docked.html`): Bold,
    Italic, Strikethrough, Link, Inline code and Code block, then **Insert** (*Insert menu*), on the top
    row of the open box, in both modes,
    pressed when the selection or caret is inside that construct (`composerFormatState`, which always
    answers) and disabled where `formatComposer` would refuse — a caret acts like a selection (an empty
    pair), and Code block needs a non-empty range of text lines (never a cell or code); under Select All
    it asks the wrap itself (`canFenceCode`), so a draft with list items, a table or a fence keeps it
    (final review, 2026-12: list items became their own blocks and Select All lost it). Upload, dictation
    and read-only disable every action; the agent preview replaces the row. A template slot session
    disables Code block (and the Insert menu's lists and table): its fence wrap swaps the draft without a
    recorded range, so a slot inside or across the wrap collapsed past the closing fence (an enclosed unfilled marker was sent literally) or
    absorbed the fences and mirrored them into its group-mate (controller review, 2026-12); the inline
    actions stay, exact insertions like their keys. The table's actions join the
    same area (*Live tables*); nothing appears or moves with the selection, the caret or scrolling.
    Mousedown is prevented, so a click or tap keeps the editor's focus and selection, and every action
    returns focus to the editor, so Code block never strands keyboard focus. The row follows the field in
    DOM order (Tab from the field reaches it first) and wraps when narrow; where a wrapped group would
    start its line with a divider, spacing replaces the dividers (the formatting under a 320px chat, the
    table row under 448px, which also hides its visible "Table" label but keeps the toolbar's name). At its end, outside the
    toolbar, sit **Aa** (`composer-toolbar-toggle`, `aria-pressed`) and **Expand** (*Agent text preview
    and expanded field*), which stay when Aa hides the row: then the field's first row shares the line
    with them and never runs under them. Aa is a client-local preference (`composerToolbar`, persisted by
    shell's `composerToolbarPreference`, on by default); it prevents mousedown, so toggling keeps focus,
    caret and history, and the island shows it too. *Superseded:* a selection toolbar placed at the
    selection on every transaction, scroll and resize (`placeFormatBar`), and its phone edge variant — it
    covered earlier lines and moved under the pointer.
  - **Insert menu** (`composer-insert`, `insertComposer`; user-settled 2026-12 from `composer-insert.html`):
    the toolbar's last group: "+ Insert ⌄" from a 448px chat, below it the 24px "+" alone (`ICON_COMPACT`,
    like Expand), keeping its name; under a 272px shell the group wraps to its own line. The owned
    `DropdownMenu` opens only on a click, Enter, Space or ArrowDown on the trigger, never on a selection,
    below the trigger and flipped or shifted into the window in both orders and the expanded field.
    Escape closes only the menu. Each command is one undo step and writes the same literal source in
    both modes; one that would refuse is a disabled item.
    - **Bulleted list, Numbered list, Checklist** (`applyComposerList`) put `- `, `N. ` or `- [ ] ` after
      the quote prefix and indentation of every non-blank line the selection touches, or of the caret's
      line (a blank one takes the bare marker). A line already of that kind stays; an item of another kind
      changes only its marker (a task loses its box). Numbers count per depth and continue an ordered item
      on the line above. Lines starting inside a formula stay its source, a chip (a folded paste too) is
      one character, so nothing splits it, and the selection maps with its direction. Refused outside one
      run of text lines (a cell, code, across a table or fence, the gap below a table) or with no change.
    - **Table** inserts `|  |  |`, `|---|---|`, `|  |  |` after the line holding the selection's end — or
      after the table or code block holding it, or after the closing line of a formula (`itemFormulas`)
      that line's end falls inside — never over the selection or into an expression, set apart by the
      blank lines of *Explicit paste conversion* (`gapBefore`, `gapAfter`), and puts the caret in the
      first header cell, which off mode shows as source. Refused when the result is not that table (an
      unclosed fence, the table budget).
    - **Formula** wraps the selection in `$$` with the inline formats' target and refusals (*Formatting*),
      keeping the expression selected in its direction, or leaves the caret inside `$$$$`; refused after
      an escaping backslash and when the wrapped text — for a caret, the pair around one placeholder
      character — does not scan as exactly that formula (`itemFormulas`): over a formula or a chip, a
      trailing backslash, an unclosed `$$` or a `$` before it.
    Refusals are computed when the menu opens (`composerInsertState`), never per transaction: the table's
    check rebuilds the draft's structure. A template slot session disables the lists and the table, since
    a structural insertion at the active slot's end would join it as typing and be mirrored into its
    group-mates; the formula maps like Bold's wrap or empty pair (*Template slots*). A completion menu,
    upload, dictation and read-only disable the trigger; IME composition refuses the command. Focus
    entering the menu keeps the editor's selection (`keepSelection`); closing it by a pick, Escape or a
    click outside returns focus to the editor with the command's selection. The menu's portal stays in
    the composer's React tree, so focus moving into it is no composer blur and an empty open box stays
    open.
- **Explicit paste conversion** (`composerPaste.ts`, `composerPaste.worker.ts`, `composerPasteMarkdown.ts`,
  `ComposerPasteBar.tsx`). An ordinary paste is unchanged: literal text, folded by the rule above. Its
  transaction also records an offer in plugin state, judged from the state before the paste and the pasted
  text alone — no draft read, fence scan or copy on the paste path: the pasted range in text offsets,
  whether it folded and, until the probe settles, references to the pasted text and the event's
  `text/html` up to 512,000 units (`PASTE_PROBE_LIMIT`); the system clipboard is never read again.
  - **Code** for a multi-line or folded paste with non-blank text, untagged, so the block's header suggests
    a language only on confirmation. Not offered where wrapping cannot hold: a paste on a fence's opening or
    closing line, or one that leaves a fence open — judged by `fenceCodeDraft`'s own range rule
    (`canFenceCode`) over the pasted text, a folded one's literal text included as the conversion reveals
    it, joined with the rest of its first and last lines (up to four units before it, the line's rest
    after it), so a closing fence that the following text turns into an opening one, or a fence line
    reaching past the paste, offers nothing instead of a button that does nothing. Inside code — a
    fence body (`codeBlockOf`) or a recognized inline code span — a folded paste is revealed in place
    instead (no second fence), a shorter one gets no offer, and Markdown is never offered.
  - **Markdown** when the converter finds structure. HTML comes first: headings, emphasis, strike and inline
    code (also from Docs' inline styles, minus its `font-weight:normal` wrapper), http/https/mailto links,
    nested and task lists, quotes, `<pre>` code, tables with `<br>` in cells, rules. A column span
    becomes that many cells, the first holding the content (a missing, invalid or zero `colspan` is 1). A
    table with a row span (`rowspan` other than 1) or a column span over 64 declines the whole HTML
    conversion: GFM rows have no spans, and starting each row at column one put the next row's cells under
    the wrong headers, as did clamping a wider span to 64 (independent review, 2026-12), so the
    clipboard's tab-separated text, aligned by its source, or the literal paste decides instead. Otherwise rectangular
    tab-separated rows (quoted cells, at least two rows and columns, not tab-indented code) become an
    escaped GFM table. Otherwise a folded paste that already is Markdown — the feed's GFM over its first
    16,000 units finds structure besides literal autolinks and indented code — is offered as itself. Never
    for a paste into a table cell.
  - Parsing builds no DOM, so nothing loads or runs: scripts, styles, frames, embeds and form controls are
    dropped and images keep only their alt text. Hidden markup stays out of the prompt: an element with the
    `hidden` attribute or an inline `display:none` or `visibility:hidden`/`collapse` is dropped with its
    subtree, rows, items, cells and `<pre>` text included. Stylesheets are not evaluated, so text hidden
    only by a class stays, and `aria-hidden` alone hides nothing. Escaping is the serializer's, except an
    intraword `_`, which GFM never reads as emphasis.
  - **Budgets.** A table, HTML or tab-separated, reserves rows × width cells — spans and padding included —
    from one 50,000-cell budget per conversion before any cell is built; a result over 512,000 units or a
    parse failure (deep nesting) also means no offer. Over budget there is no partial or truncated table:
    the paste stays literal.
  - **Off the main thread.** A plugin view gives each pending offer its own worker (`composerPaste.worker.ts`,
    a chunk with `parse5`, `mdast-util-to-markdown` + GFM and the feed's GFM parser) and posts the pasted
    text (its first 512,000 units) with the HTML. Whenever the offer changes — settled, a document edit (a
    same-text one included), undo, ×, a reset (fresh state) or teardown — the view drops it and terminates
    an unfinished worker, so a stale conversion is never finished or applied. Settling drops the text and
    HTML references; no clipboard copy outlives the probe.
  - The offer ends with the next document edit, a draft reset, unmount or ×; selection, structure passes,
    Live Markdown switching and the metadata-only step a slot session appends after a navigation (no text
    changes; `isMetaOnly`) keep it, and it works in both modes. A conversion is one undo step that
    replaces only the pasted range, a folded chip by its full literal text, and leaves the caret at the
    converted text's end (code: the body's end; a table: outside it, below; a Markdown result ending in a
    fenced block, such as a `<pre>`: that block's body end, so typing never turns the closing fence into an
    opening one — an empty block keeps the end); one undo returns the ordinary paste. A result that starts with a block other than a paragraph (heading, list, quote, code, table,
    rule) gets line breaks inside the replacement up to a blank line before it, unless it starts the draft
    or a blank line precedes it. Spaces and tabs before it on its line stay and count as blank, except
    that when they indent it four columns or more, which GFM reads as indented code, one line break moves
    the block to its own line. One that ends with such a block gets them after it, unless the draft ends
    there or a blank line follows. Only spaces and tabs count as blank, as in GFM. Inline results and a
    folded literal reveal get none, and the text around the paste — spaces and chips included — stays
    exact. Pasted files keep precedence: the attachment handler consumes such a paste first. The desktop
    clipboard fallback pastes its text through the same path, without HTML.
  - **A converted table lands outside itself** (`table` in the converter's result, tabular text or HTML):
    it is complete, not a table being typed, so the caret never rests in its last row's hidden syntax,
    where live mode would show it as source and typing would extend that row. When nothing but spaces or
    tabs follows it on its line and that line ends the draft, the caret takes the gap below it (`draftEnd`;
    the literal end with Live Markdown off). Otherwise the replacement always ends with a blank line after
    the table, even where one follows already, and the caret goes after it, onto the rest of the paste's
    own line: typing starts an ordinary paragraph before whatever followed the paste, and the caret never
    moves into text the paste did not bring. Any conversion whose caret ends the draft rests there as a
    paste does, so a folded literal reveal ending in a final table also takes its gap.
  - **Bar** (`composer-paste-bar`: "Paste as" Code · Markdown · ×) shows while focus is in the open,
    editable box (no upload, dictation or preview) with no completion menu or slot session, whether or not
    Aa hides the docked toolbar. It is an in-flow row on
    the box's outer edge, between the attachment chips and the box (below the box in newest-first), so it
    never covers text or a control at any width, and an action arriving late only lengthens or wraps the row.
    *Superseded:* a floating bar below the paste's last line covered the footer's model picker and buttons.
    It follows the box in DOM order, so Tab from the field reaches it past the box's own buttons.
    Mousedown is prevented and every action returns focus to the editor.
- **Agent text preview and expanded field** (`Composer`, `ComposerPreview.tsx`, `composerLayer.ts`) — the
  preview is a footer toggle after History (`aria-pressed`), absent in the island, which collapsing turns
  off; **Expand** (`composer-expand`, labelled from a 448px wide box, icon-only below and in the island)
  sits at the docked toolbar's end with Aa (*Docked toolbar*). It names its state instead of being
  pressed: "Expand field", and in the expanded editor "Collapse field" with the `Esc` keycaps (visible
  when wide, in its tooltip and `aria-keyshortcuts` always). Both stay at every width, streaming too: the
  footer wraps instead (*Adaptive composer geometry*). The island renders Expand as the shared square
  `IconButton` at the island's control size; the open box as the labelled ghost `Button`, narrowed by
  the shared `ICON_COMPACT` like Stop — no call-site geometry. One control per state shares the toggle
  and the testid, so when the box opens or collapses under keyboard focus, shell focus recovery hands
  focus to the replacement.
  - **Text for the agent** shows `finalizeDraft(draft, slots, submissionCommands).text` read-only in the
    editor's grid cell: template values in, unfilled markers out, chips expanded, slash trimming — what
    `onSubmit` receives before ChatView's attachment trailer and pi's own expansion. Attachments are
    listed apart: images with their size, files with their copied path or "path assigned when sent",
    pending decodes. Opening uploads nothing and runs no command (`/model` opens no picker). The editor
    stays mounted but hidden, so document, selection and history stay; Send hides meanwhile.
  - **Keyboard.** Opening focuses the named, read-only scroll region (`tabIndex=-1`: a programmatic target,
    not a tab stop). Unmodified PageUp/PageDown and Home/End, outside IME composition and not already
    handled, scroll it through `scrollReading` and are prevented, so no engine scrolls it twice: a page is
    the viewport below the sticky header less a line, so the last line read stays in view; arrows and
    Space stay native. *Why:* WebKitGTK left the focused region at the top on PageDown, and native paging,
    blind to the sticky header, slid the last line under it. Expanding keeps the preview and returns focus
    to it. Escape there outside IME composition, or the toggle, closes it and
    focuses the editor after that commit (a layout effect calling `view.focus()`), keeping its exact
    selection. Every other focus request into the composer — `Mod+L` and the palette, the transcript's way
    back, answering a question, Stop — also closes the preview first and lands through the editor's pending
    selection, so no path calls `flushSync` or focuses a hidden field. The dictation chord is not one of
    them: the hidden editor is no dictation fallback, so the chord passes through to the preview
    ([[submodule-web-speech]]). The `data-expanded` measurement skips
    while the field is hidden.
  - **Expand field** lays the same fieldset over the whole ThinkRail window (user-settled 2026-12,
    `TASK-composer-visible-markdown`, `composer-docked-shots/*proposal-6-expanded.png`): the fieldset's
    one persistent wrapper `div`, present in both states, turns into the layer — `fixed inset-0 z-40`
    with `data-window-layer`, the fieldset filling it with `data-maximized` — so the side panels,
    terminal, tabs and top bar lie under it while the transcript stays mounted. Unexpanded the wrapper
    carries the newest-first grid placement and stays positioned, so a mic portalled into it keeps its
    origin. Nothing is reparented or remounted: one editor, document, selection and history.
    *Superseded:* growing the chat's rows through `:has([data-maximized=true])`, capped by the chat panel
    (610 × 480 in a 1280 × 800 window with panels open). Its region and, in newest first, `ChatHeader`
    rise to `z-40` while it holds the layer ([[submodule-web-shell-layout]], *Regions*), under every
    portal (`z-50` and up), so menus, popovers, dialogs, tooltips, toasts and hint labels still open over
    it. The fieldset is its own size container, so its container queries and the toolbar's labels follow
    the window, not the chat. The editor area fills everything between the toolbar and the footer, and
    the ProseMirror element stays content-sized (`self-start max-h-full`), so `data-expanded` keeps
    meaning "past one visual line, or streaming". The growth limit is ignored meanwhile and never
    written. Where the page draws the desktop title bar (`data-window-chrome-drag-region="drag"`), the
    layer starts with an empty `window-drag` strip of the top bar's height that ends at the host's right
    inset, mirroring the header: the traffic lights sit on it, and on Windows the shell's HTML caption
    buttons stay over that inset, live, while the strip's drag region never reaches under them (a later
    drag region would win in the WebView2 hit test). The layer itself is `window-no-drag`, so the
    header's drag region underneath never takes a press. Expanded, the footer's background bubbles are
    hidden: the Resources card they open belongs to the covered chat.
  - **A modal layer.** Expanded, the wrapper is `role="dialog"`, `aria-modal="true"`, named like the
    fieldset — the shell's modal-layer convention: global chords, suggestion keys and region keys stand
    down behind it, `Mod+W` dismisses it through Escape, Esc never leaves the field for the covered
    region, and hint mode labels only its controls (*Global chords*, *Esc leaves a text field*,
    [[submodule-web-shell]]). The fieldset keeps its group role (`fieldset` allows no `dialog`), and the
    two wrapper states are one `div` at one position with static attributes, so React keeps the node.
    While it is open, `inertOutside` marks every sibling on the way from the layer up to the app root
    `inert` — the top bar, rails, regions, tabs, terminal and the rest of the chat — so neither focus
    (from Tab, a click or code such as focus recovery or a question's focus claim), the pointer nor
    assistive technology reaches them; collapse removes exactly the marks it set, before focus returns.
    Two things paint over the layer and stay live: the toast viewport (`[data-toast-viewport]`) and the
    window controls (`[data-window-controls]`); body portals (the composer's menus and popovers, hint
    labels, the mic) sit outside the app root and are untouched, and the file input is inside the box.
    Tab and Shift+Tab step through the layer's tab stops in document order (`nextLayerStop`, roving
    toolbars counted once) and wrap at its ends, the same in WebKit, whose own Tab skips buttons; the
    composer's own Tab uses (slots, completion, list, cell and code keys) prevent first and win. Keys
    React bubbles up from the composer's body portals (the model picker, send options, the pull-request
    author picker) are theirs, untouched by the layer: Radix menus keep Tab and popovers loop at their
    edges, so every control in them stays reachable (review finding, 2026-12: the layer wrapped a Tab
    from the picker's search onto the toolbar and closed it). A key whose focus fell to the body
    (Chromium, between an inner menu's close and its deferred focus return) or sits on what the layer
    leaves live in the app (`strayLayerKey`) gets the same Tab and Esc, so an
    immediate second Esc or a Tab is never lost. The keys that reach the covered chat stand down: Mod+↑
    into the transcript, PgUp/PgDn paging it and Shift+Tab to a waiting question. A press on an empty
    part of the layer keeps the editor's focus. Esc closes the innermost layer first — a menu, popover
    or tooltip, the history overlay, the preview, a completion menu, a slot session, a list's Tab
    release, an upload — and only a bare Esc no one prevented, outside IME composition and dictation
    (`closesComposerLayer`), collapses the layer.
  - **Collapse returns what was there.** Expand records the box's open state, the field's selection and
    scroll (`ComposerSnapshot`) and the focused element outside the composer. Collapse (Esc or the
    toggle) of an untouched box (`untouchedSince`: the same document and selection, direction included,
    or one typed back to the same text and chips with the selection at the same source offsets) gives
    all of it back: an empty island collapses again, the selection and scroll are the earlier ones and
    focus returns to that element, else to the field. After an edit, or a selection or caret placed
    without one, the latest text, selection and history stay, the field keeps focus and the selection's
    head is scrolled into view, so typing lands where the user left it (user-settled 2026-12, final
    review: giving back the earlier selection sent the keys typed after a click in the expanded editor
    to the old place). From the island it opens the empty box expanded and focused, and it holds the
    box open (never collapsing) until collapsed. An accepted send collapses it so the reply shows; a
    rejected one keeps it with the draft. Both toggles prevent mousedown, so the field keeps focus,
    selection and history.
  - **Its overlays open inside it.** Expanded, nothing lies on the transcript side of the box, so the
    controls that normally open there — the `@` and `/` menus and the slot hint — open inside it,
    beside the selection's line on whichever side has more room within the fieldset, capped to that room
    and scrolling (`placeOverlay`, rerun on every editor update, scroll and resize); they never cover the
    caret's line. The docked toolbar stays in its row. The pull-request menu opens under the one-line
    `/command argument` draft, bounded by the fieldset. The history overlay, which `ChatView` renders
    through the composer's `history(side)` slot, rests on the footer's top edge instead of the box's
    outer edge. Unexpanded, every placement is unchanged: the slot sits on the fieldset, whose edge is
    that of the `ChatView` row that used to hold the overlay, with focus events stopped so the overlay never counts as composer focus.
    Opening a message from it collapses the layer first (`ComposerHandle.collapse`, which
    `useHistorySearch` calls once the jump is allowed), so the transcript's reveal, flash and row focus
    happen in sight rather than under the layer (review finding, 2026-12).
    *Why:* opening past the box's edge put them behind the top bar and tabs, or below the chat, where
    clicks missed them (independent review, 2026-12).
- **Adaptive composer geometry** (`Composer`) — an idle draft that fits one visual line renders as a
  shared two-tier shell: a full-width, one-visual-line message row above a stable action footer. The
  model · effort pill is the footer's one left-hand trigger; History and Send remain explicit on the right. A wrap, explicit
  newline, or width change that makes the draft exceed one visual line grows the message row without moving
  the footer; fitting one line again shrinks only the message row. This is one persistent editor, never
  conditional twins — the transition cannot lose focus, caret/selection, recall, draft, or a template-slot
  session. Streaming deliberately uses the expanded message row even with an empty draft, because Stop +
  send options join the footer. `ChatView` passes the server-synced
  `ComposerGrowthLimit` prop: `compact` caps the field at 6 visual lines, `roomy` at 10 (the docked toolbar
  sits above it), and the default `half-chat` caps the **editor shell** (toolbar + field + footer) at 50% of
  the mounted chat panel, never the browser viewport;
  overflow then scrolls inside the field. Measure the rendered field, not its serialized text: a folded
  paste occupies a single chip. Attachment chips, completion menus and slot hints keep their separate chrome.
- **Idle island** (`Composer` + `LiveActivity` + `IslandBubbles`, user-settled 2026-12 from browser mockups
  of four variants) — an idle message box shrinks to a centered one-line box so the transcript keeps the room.
  It keeps the full box's frame — the 6px radius, border and fill — and its bubbles share that shape
  (user-settled 2026-12, round 5: the island should read as the old box; *Superseded:* a pill).
  - **Rule** (`isComposerCollapsed`, pure): collapsed = the client-local `composerCollapse` setting is on,
    no outside surface holds it open (`holdOpen`: the history overlay; the footer model picker that
    `/model …` opens imperatively, until it closes, so the picker stays anchored to a visible trigger — review
    finding, 2026-12; Expand), the box is **empty** and it was **not opened**. *Empty* means no text,
    attachments, pending decodes, errors, slot session, upload or dictation, so a draft never collapses,
    focused or not, and keeps its selection and scroll. *Opened* is set by an explicit act — a press on the
    field, the island's frame or a dead zone, the explicit focus request (`refocus(true)`, *Composer focus
    on arrival*), editing input in the focused field, recall, Expand — and cleared by the deferred blur, an
    accepted send and `/model`; a Collapse of an untouched box gives back the value Expand found
    (*Agent text preview and expanded field*). Automatic focus — chat landing, region landing, focus recovery, the return
    after Send, Stop or the history overlay, and Tab — only focuses the field, so an empty box stays an
    island (user-settled 2026-12, `TASK-composer-visible-markdown`). Off, nothing collapses.
    *Superseded:* collapsing an unfocused draft into the island (its formulas showed the next line's edge
    and the user lost the draft's shape), and before that, the focus-only rule and expand-on-content.
  - **One editor.** The island restyles the same shell and keeps the contenteditable rendered as its one-line
    field — visible, focusable, fillable — so region landing, focus recovery (`canFocus` needs a box),
    `data-focus-default`, the dictation fallback, `applyEdit` and every e2e `fill()` keep working; the footer
    model picker, docked toolbar and menus are hidden (Attach and History until the island is focused), not unmounted. Its accessible
    name is a stable localized *Message* label, never the placeholder, which the island clears while it shows
    its status (review finding, 2026-12: the focused island read as an unnamed textbox). Attachment and error chips stay above
    the island, so a refused file or a pending image is never hidden. The hidden sizer goes single-line
    (`nowrap`) with the island's padding so it never overflows the island. *Rejected:* a separate pill
    component or a hidden textarea (conditional twins; breaks `canFocus`). Focus is tracked on the
    fieldset through React focus events; the blur is deferred one task so focus moving into the
    composer's own portaled popovers (model picker, send menu — React bubbles their focus) keeps it full,
    and a window blur never collapses it. Island buttons and the island's frame `preventDefault` on mousedown so
    a button keeps focus where it was (Aa only flips the preference; Expand opens the box expanded) and the
    frame focuses the field itself; a press on the field's
    own text keeps native handling, so it places the caret where clicked (review finding, 2026-12); both open
    the box.
    The `@` menu's items prevent mousedown too: WebKit never focuses a clicked button, so the field's blur
    collapsed the island and dropped a mouse pick before its click landed.
  - **Model bubble** (user-settled 2026-12, round 5): the row's first element, left of the island, is a
    `ModelEffortPicker` in its `bubble` variant (`model-bubble`) — the provider glyph (16px in the 36px
    bubble) with the effort drawn **on the button's frame** (`EffortFrame`, user-settled 2026-12,
    `effort-border` mockup A): a 2px band over the 1px border, clockwise from the top centre, as long as
    the level's rank among the model's reasoning levels (`effortShare`, the bars' scale) in the level's
    tone — so the top level, **max** where the model has it, closes the contour, and off shows the plain
    border. The band is one `pathLength`-normalised SVG rect on the padding box (`rx` = the 6px radius less
    the border); its start offset is the top edge's half-straight over the perimeter, computed from the
    island's `modelSize` in `composerGeometry`, so the 24px header bubble starts at its own centre too.
    *Superseded:* an effort ring inside the button around a 14px glyph — two concentric outlines in 36px.
    The expanded composer's narrow-footer bubble (`PICKER_BUBBLE`, 28px, borderless) keeps the ring
    (user decision: the expanded composer does not change). Hover names `model · effort`; a click opens the same picker
    popover. It stops focus propagation like the island bubbles, so choosing a model never opens the field.
    Expanded, it is gone: the footer has the picker. With no current model it
    is a labelled **Select model** chip (review finding, 2026-12), and under a 320px chat it hides so the
    island keeps Stop and Send.
  - **Content**: field (placeholder) ·
    the `focus.composer` keycaps while unfocused · **Aa** and **Expand** (*Docked toolbar*) · **Attach** and
    **History** while focused (user-settled 2026-12 from a review finding: an automatically focused island
    otherwise hid the file picker from Tab) · Stop while streaming · a square-cornered Send, with
    its **send options** chevron while streaming and focused (its modes stay disabled until there is a
    draft, but they and their keys stay discoverable). While the host awaits an answer, a focused island
    drops the live status so the placeholder can warn that a message replaces the question (review
    findings, 2026-12). *Rejected:* hiding
    the inert Send while working — a clicked Send vanished under focus, focus recovery parked it in the
    field and handed it back to Send when the turn ended. The island and its bubbles share one row capped at
    the reading column (`--chat-transcript-width`, the Line width setting), idle and working alike — a
    360px pill squeezed the live step (user, 2026-12).
    The bubbles share that row only while the island's measured width fits beside them
    (`islandNeedsOwnRow` with `islandWidth`, re-measured on every render and resize): the shell's padding,
    its fixed controls as laid out, the field and status at their minimum widths, plus the wider of the two
    focus states' own controls (`data-island-face`) — keycaps against Attach, History and send options, the
    live status against the question warning's icon + time. The other state's controls stay mounted
    offstage (`ISLAND_OFFSTAGE`: invisible, out of flow, out of Tab order and the accessibility tree), so
    both states measure the same and focus never moves the bubbles (review finding, 2026-12: a fixed 160px
    floor let Aa and Expand push Stop and Send out of a shared island at 377–535px chats; *rejected:*
    per-placement floors, which drift with keycaps, locale and controls, and measuring only the current
    state, which made the bubbles jump rows whenever focus landed). Otherwise the bubbles take a row of
    their own (the same fallback as the expanded footer): above the island at the bottom edge, under it in
    the header, whose first row then grows. Under a 320px chat the `focus.composer` keycaps, Attach and
    History hide (opening the box reaches them) and a focused island moves its live status offstage, its
    field taking the room above the same 8px caret floor (no floor while a question waits, in either
    state), so the field, Aa, Expand, Stop, Send and its options stay inside the island down to a 200px
    chat in both orders, idle, focused and working with four bubbles (review findings, 2026-12: at 320px with four bubbles the island shrank to 14–18px and clipped
    Stop; hiding Aa there contradicted the approved compact controls). Island Stop and Send keep the
    island sizes from `composerGeometry` at every width; the footer's compact widths never reach them.
  - **Live activity** replaces the transcript's old status row (user-settled 2026-12): while working the
    island shows `LiveActivity` — the `RunningIcon` brand mark, phase label, `(elapsed)` — in place of
    the placeholder, and the field shrinks to a caret slot, which gives way to keep at least the status
    icon; while the question warning shows it shrinks to icon + time. Expanded, the same status sits in the footer's middle column and the model pill truncates.
    `useLiveActivity` reads it from the store as a flat `useShallow` snapshot, so `ChatView` re-renders on
    phase/tool/start/step changes, never per delta. A pass-through hover tooltip (`ActivityPreview`) adds
    model · effort — those the run's latest response reports (`liveRunModel`), the current selection only
    before its first response, so switching models mid-response never relabels it — the live run's tool calls (`liveRoundToolCount`, counted from the elapsed time's run
    boundary, so a TODO nudge after a settled round starts at zero) and context %.
  - **Outcome flash**: on a new `settlementTick` the idle island shows the `turnDivider` outcome computed from
    the store's `settledRun` snapshot — the turns as settled, ending at the closer that settle inserted (a
    resource completion appended after it is not the round), immune to a later transcript sync reshaping the
    live turns; receipts are still read live, so a late one fills in the file count. A run with no visible
    opener (a TODO nudge after an idle chat) is timed on the browser clock alone (settle − start), counts only
    its own turns, and matches receipts and artifacts after the last earlier reply's host timestamp (however
    many appended completions sit between), or none when there is no such reply (review findings, 2026-12)
    (*Done in 6s · 1 file changed*, Stopped, Error) for 3 s (`useRoundOutcome`), reusing `roundStatus`
    and the divider's own inputs (`useDividerSources`). The file count is the receipt-backed one and is
    left out until the host's turn receipt arrives (a zero-change run records none): counting
    `write`/`edit` arguments made the flash disagree with the divider about shell-written files.
  - **Bubbles** replace the Resources dock and the queue strip in both modes: subagents · commands ·
    MCP attention · queue, each only while it has something, plus a grey ✓N for resources whose host
    `finishedAt` is under 10 s old (a self-expiring timer; the shared 30 s clock is too coarse). The
    **MCP attention** bubble (plug glyph, `!`, warning tone) shows while a server of this chat needs
    sign-in, failed, awaits approval or has an invalid configuration (`mcpNeedsAction`, the one predicate
    the card's MCP column, its `+N unused` count and the roster's attention-first order share). Every resource bubble opens the **one Resources card**
    (*Chat Resources*) and highlights the column it stands for; clicking the bubble of the highlighted
    column again closes a floating card. ✓N reveals the **Resources tool** (`requestToolView`), where
    finished work lives, and is no card opener (*Superseded (2026-12, user-settled):* opening the card on
    the newest finish's kind with its `+N done` expanded — the card now shows only current work). The
    queue bubble keeps its own popover, `QueueCard` (per-row edit/remove). Below
    the `@md` chat width subagents and commands merge into one "stack N" bubble, which opens the card
    too (subagents first); MCP attention and the queue stay separate. Resource bubbles carry
    `data-resources-opener`, so pressing one while the card floats re-targets it instead of dismissing
    it. `Composer` renders `background(placement)` beside the
    island (`island`) or in the footer (`footer`); in the island placement the bubbles' fieldset stops
    focus propagation, so a card never counts as using the field. In the footer the bubbles sit just
    before the controls (user-settled 2026-12, round 5: they must not get lost when the box expands). When
    the footer runs short the model picker first folds into its bubble trigger (under 120px left for it),
    and only when even that does not fit do the bubbles take a row of their own above the footer
    (`footerFit`, re-measured on resize), so Send, its options and Stop are never pushed out of the box.
    When the controls themselves are wider than the room beside the folded picker (a 320px window while
    streaming, say), they wrap right-aligned and Stop and Send move together to the bottom line at the right.
    `footerFit` reads the controls' unwrapped width, the sum of their items, so wrapping never feeds back
    into the fit.
    `composerGeometry.ts` is the one source of the composer's fixed sizes — the footer line, the compact
    picker and the widths `footerFit` reserves, the island and header-island heights (model bubble, shell,
    collapsed editor, island controls, Stop and Send) and the bubble heights per placement — so the fit
    math and the classes cannot drift. The bubbles keep one element in both rows, so a move never closes the queue card. Resource bubbles show whenever
    resources are visible, the Resources tool open or not, and always open the card (*Superseded (2026-12):*
    revealing the tool instead while it showed, and before that hiding them while the inspector was open;
    *Superseded (2026-12, user-settled):* one per-kind card per bubble and ✓N opening the newest finish's tab). An open queue card holds its last non-empty queue for 500 ms:
    the host removes a queued message by draining and re-queueing the lane, and the transient empty
    `queue_update` would otherwise unmount the bubble under the card. Held rows show with Edit and
    Remove disabled (`data-held`): the request is position-addressed, so a second click on a held row
    could remove the re-queued neighbour. When the hold expires the card closes, so a message queued
    later (another window) never mounts it open. Deferred: a persistent red bubble for failures and a log tail
    in the command card.
  - **Setting off** only disables collapsing: status and bubbles stay in the full box's footer.
  - **Newest first: the island in the header** (user-settled 2026-12, mockup *B+*). In the newest-first
    order the composer sits at the latest edge too: `ChatView` passes it (with `HistoryOverlay`) to
    `ChatHeader` as its `island`. The header is a 2×2 grid — row 1 the island area and the right cluster,
    row 2 the expanded box — and `Composer` (`placement="header"`) only switches its own grid placement
    between them, so collapsing and expanding keep the one element. The header island is 24px tall to fit
    the header's panel-header row (`h-panel-header-row`: 28px at the default density, 26px at the densest
    stop, which still holds it); an expanded box carries its border below. Attachments and errors keep a
    header box open, since that one-line row has no room for chips. Everything that opens from the composer opens downward
    there: the floating Resources card (anchored under the header unless the *Background work card* setting
    keeps it at the bottom, *Chat Resources*), the queue card and the send menu (`side="bottom"`), the `/` `@` and PR menus and the slot hint
    (`top-full`), the activity tooltip, and `HistoryOverlay` (`side="below"`). The rest of the bottom chrome
    is mirrored under the header — the docked Resources card (same exception), chips, repeat hint, notices, widgets, then
    the interaction dock, then the transcript — so the order reads outward from the latest message in both orders; spacing and the
    widgets' border side flip with it. Inside the open box the order stays text-then-footer (user). The
    header root is `z-10` so downward menus paint over the transcript. *Rejected:* a separate header pill
    driving a composer below it (conditional twins), and an absolutely positioned overlay on the header
    (it needs the right cluster's width).
- **Composer voice input** (`Composer`) has no mic of its own: [[submodule-web-speech]]'s page-level layer
  serves it like any field. The composer adds two things.
  - Its editing host carries `data-dictation-fallback`, so ⌘⇧Space reaches it when nothing else owns the
    keyboard, and the layer keeps its mic shown even without focus. The expanded editor's layer carries
    `data-dictation-fallback-layer`, so the chord still reaches the field from the layer's own controls
    (Send, the toolbar), though the layer is a modal.
  - It listens for the field's `thinkrail:dictation` event and holds `canSubmit` while listening, so the
    send pill is inert as well as Enter.
- **Composer click target** (`Composer`) — a primary-button press inside the input shell outside a control
  focuses the editor and keeps its caret, so padding and gaps have no dead zone. Presses on the chip row,
  the completion menus, the gutter, or bubbling through React from portaled popovers do not count, so chip
  text stays selectable.
- **Composer trailing controls** (`Composer`) — the footer's right-hand cluster is **one solid object and
  ghosts**, no borders: History is `IconButton ghost m` (its `label` supplies the tooltip), Stop is
  `Button ghost m` (`■ Stop`, muted text lifting on a hover wash), and the send a single
  `rounded-full` accent pill (`chat-send-pill`, `data-armed`) whose main segment (`chat-send`) carries the
  verb plus an `↩` keycap and whose chevron segment (`send-menu`, streaming only) is a second hit area
  with its own hover — spacing, not a divider, separates them. The earlier cluster was four equal bordered
  32px squares, which gave a utility (history) the same weight as the primary action and read as
  form-era chrome. **Inert send**: with nothing to send the pill rests on `control-bg-selected` +
  `control-disabled-text` rather than the 60% primary pair — a dark accent block pulls the eye to a control
  that cannot act, and the switch to the accent fill is the "ready" signal (the exception is recorded in
  `styles/COLOR.md`). **Compact mode**: below the chat column's `@md` container width (phones, narrow
  splits) labels and keycap hide and the send pill collapses to an icon, so the model pill keeps its room.
  Labels use `ui.action`.
- **Anthropic extra-usage notice** (`ExtraUsageNotice.tsx`, props-driven). It warns that Claude Pro/Max
  auth bills ThinkRail's usage per token as extra usage. Both variants link only claude.ai's usage page.
  There is no "Details" link: no pi doc explains the billing (pi's providers.md has no Claude Pro/Max
  section), and Anthropic's help pages cover usage limits, not the third-party rule. The notice's own
  sentence is the explanation. The `chat` variant sits above
  the composer while the runtime's `notice` is `anthropicExtraUsage`. It is non-blocking, ✕ dismisses it
  for that chat, and **Don't warn again** (`ChatView`: `provider.disableWarning`, then
  `silenceNotice`, toast on failure) turns off pi's own setting. The `signIn` variant is
  informational, for the Connect dialog ([[submodule-web-panels]]). When the host warns, and how often,
  is [[submodule-server-agent]]'s Billing warnings.
- **Queued messages: the queue card** (`QueueCard.tsx`, props-driven: `queue` + `held` + `onEdit`/`onRemove`)
  — the web mirror of pi's interactive-mode pending-messages area. A **streaming send never renders an
  optimistic transcript bubble** (see the store SPEC's echo contract): `ChatView.onSubmit` skips
  `appendUserMessage` for `steer`/`followUp`. An ordinary Send can also wait behind earlier input after
  settlement. Check the live runtime at dispatch (including after file upload); if the prompt might
  queue, use canonical echo and scrolling and restore text and attachments on rejection. Queued texts
  surface as the composer's queue bubble, whose card lists one truncated `Steering:`/`Follow-up:` line per message (`queue-card` /
  `queue-item` testids, `data-kind` + `data-index`; full text + delivery meaning in the row `title`),
  sourced from the runtime's `queue`. **Each row carries its own edit and remove actions**
  (`queue-item-edit` / `queue-item-remove`) — both call `session.removeQueued { kind, index }` (rows
  are position-addressed, matching the wire op); edit additionally restores the removed message's text
  and images to the draft and refocuses. Per-row actions exist because the original all-or-nothing dequeue
  (click strip → `clearQueue` → every message merged into one draft blob) proved undiscoverable and lossy
  in use. **Abort atomically restores the complete queue** (`onAbort` →
  `session.abort { restoreQueue: true }`): the host drains both lanes (including input held during settlement hooks) and signals abort as one operation,
  waits for idle, then returns each queued message's text + image content; the web prepends the texts and
  reattaches every image. Stop therefore cannot let a queued continuation run or silently discard an
  attachment. A **rejected** streaming send likewise restores its text to the draft alongside the
  `appendErrorTurn`. The ordinary `queue_update` projection still carries only displayable text plus a
  conservative `hasImages` aggregate — no image bytes — so a queued image shows no chip in the card; the
  canonical transcript turn later renders its image blocks with hydrated fallback labels. E2e:
  `queue.live.spec.ts` (@agent).
- **Streaming send modes: split send + interrupt** (`Composer`) — steer/queue semantics are pi's loop
  design (steer = injected at the next turn boundary, after the current assistant message + its tool
  calls; queue = runs after the agent settles; only abort halts an in-flight response) and proved
  illegible from key-name hints alone. While streaming the composer therefore self-documents: the
  primary pill reads **Steer ↩** instead of Send, the placeholder states *when* a steer lands ("Steer the
  agent at its next step…") — except while the host awaits a tool response (`awaitingResponse`, from
  `awaitingToolCallIdOf`), when it says a message replaces the question ("Reply in your own words — this
  replaces the question…"), since the host supersedes every awaited call on a composer send — and a **send-options menu** (`send-menu` — the chevron segment of that
  pill; rows `send-mode-steer` / `send-mode-queue` / `send-mode-interrupt`) names each mode with a one-line
  meaning + shortcut. The chevron stays enabled with an empty draft so the shortcuts remain discoverable;
  only the rows disable. Menu rows are **actions** (send the current draft with that mode), never a
  sticky mode switch — a persistent mode would make the next plain Enter silently obey hidden state.
  `Composer` yields every keydown to an active IME before slot, menu, recall, or send handling
  ([[module-web]]'s text-field rule). The guard does not cancel the event, so candidate-confirming
  Enter commits; only a later ordinary Enter invokes send semantics.
  **Composer keys** are the local keys of scope `composer`: `composer.followUp` (`Mod+Enter`) and
  `composer.interrupt` (`Shift+Mod+Enter`) rebind like any chord — non-typing chords, so they match in the
  editor — and the send menu shows their resolved labels; only bare Enter (send, or steer while
  streaming; in a live context it acts there) and Shift+Enter (newline) are locked, and a `Mod+Enter`
  left unbound by a rebind does nothing. The formatting chords (*Live Markdown formatting*) and
  `composer.enterTranscript` are composer local keys too.
  **Interrupt** (`SubmitBehavior: "interrupt"`, `composer.interrupt` while streaming; plain send when
  idle; Shift+Enter alone stays newline) is the "take my message NOW" gesture pi lacks: `ChatView`
  awaits `session.abort` then sends `session.prompt` without an optimistic turn. The abort ack does not
  prove the replacement will bypass the editable queue: settlement can finish between the two RPCs.
  Only Pi's user echo enters the transcript, so removing the replacement leaves no phantom message.
  Interrupt uses queued scrolling even when the replacement runs immediately: a following reader follows
  delivery, but a reader who scrolled up stays put. Arming an immediate jump before an editable send
  lands could instead move that reader on an unrelated turn after removal or a handled command.
  The partial reply stays marked aborted, and messages still queued keep their lanes (they deliver in
  the run the interrupt starts). During settlement hooks the replacement prompt takes priority over
  held sends even if the hook exits between abort and prompt. Rejection restores the draft like other
  streaming sends; a later preflight rejection of an already queued send leaves it available for recovery.
- **History overlay: zoomed preview pane + scope picker** (`HistoryOverlay.tsx`) — `Tab` grows the
  compact single-column overlay into a **two-pane** `zoomed` layout: the existing Prompts/Messages
  sections list stays on the left (~55% width, `data-testid="history-results"` — keyboard nav,
  `scrollIntoView`, counts, and the save-as-template action are all unchanged), and a preview of the
  flat-list **keyboard-selected** item renders on the right (~45%, `data-testid="history-preview"`,
  resolved via the same `resolveHistorySelection` that `Enter`/Cmd/Ctrl+S already use — the preview and
  the keyboard actions can never disagree on "the selected item"). The `compact` stage is untouched: no
  preview pane exists in the DOM at all until `Tab` (not merely hidden), so `history-preview`'s bare
  presence doubles as the zoomed/compact signal. **Preview body:** the hit's full `text` — never the
  row's truncated first line (`PromptRow`) or snippet (`MessageRow`) — is what makes the preview worth
  having: a long prompt's tail, cut off in the list, reads in full here. `whitespace-pre-wrap
  break-words`, scrollable (`overflow-y-auto`), query terms highlighted via `Highlight` reused
  **verbatim** (the same helper the rows use) so highlighting can never drift between a row and its own
  preview. **Preview footer** (muted, small): for a prompt hit, chat title (when set) / a workspace chip
  whenever `workspaceId` is present (unlike `PromptRow`'s chip, never scope-gated — a single detail pane
  has room a dense list row doesn't) / relative time, `·`-joined; for a message hit,
  `sessionTitle · role · relative time`. No selection (an empty result set) renders an empty panel —
  never a crash. **Narrow widths** (below the `md` breakpoint): the preview collapses **below** the
  list instead of beside it (list first in source order, so a column flex stack already places it
  there), each pane independently scrollable within its own height budget. The **scope badge**
  (`data-testid="history-scope"`, unchanged `<scope> ⌃R` label + `data-scope`) is now also a
  `@thinkrail/ui/dropdown-menu` trigger: its content lists all four scopes in cycle order
  (`data-testid="history-scope-option"` + `data-scope`, fuller labels than the badge itself — "This
  chat" / "Workspace" / "Project" / "Everywhere" — with the current one check-marked). Picking one
  calls `useHistorySearch.ts`'s new `setScope(kind)`, which resets the results selection exactly like
  `cycleScope` — the `Ctrl+R` keyboard path (see the chord-ownership bullet below), since both just set
  the same underlying scope
  state. Radix's default on close is to return focus to the trigger; `onCloseAutoFocus` is overridden
  (`preventDefault` + focus the query input) so a mouse pick hands focus back to the query input
  instead — typing resumes immediately, no extra click needed. The menu is a **controlled** Radix menu
  (`scopeMenuOpen`) for one reason: the overlay's window-level `Escape` and outside-press listeners stand
  down while it is open, so Escape or a press dismisses the innermost layer. The menu never
  fights the overlay's own `ArrowUp`/`ArrowDown`/`Enter` handling: that handler is bound to the query
  `<input>` element itself, and Radix's portaled dropdown content is a **sibling** subtree — never a
  descendant of the input — so a keydown while the menu holds focus cannot reach the input's handler by
  construction, not by a case-by-case guard.
- **Chord ownership: `Ctrl+R` and `Escape` are not element-local.** Both used to be single-element key
  handlers — `Ctrl+R` on the composer field, `Escape` on the overlay's query `<input>` — and both were
  wrong for the same reason: they only fired while that one element held focus. Outside it, `Ctrl+R`
  reached the browser and **reloaded the app**, and an overlay whose input had lost focus (a click back
  into the composer, a row's icon button) had *no* keyboard dismissal at all. Now:
  - **`Ctrl+R`** is owned by `shell/useGlobalHotkeys` — a window capture-phase listener that swallows the
    chord app-wide (`preventDefault` + `stopPropagation`, so it has exactly one handler) and routes it via
    `store.requestHistoryOpen(sessionId)` to the one mounted `ChatView` (`selectActiveChatSessionId`).
    `ChatView` translates it: overlay closed → `composerRef.openHistory()` (identical path to the history
    button — menus dismissed, draft-seeded); overlay open → `cycleScope()`. Neither `Composer` nor
    `HistoryOverlay` carries a `Ctrl+R` branch any more. Deliberate exclusions: a keydown from inside a
    terminal (`.xterm`) passes through untouched (reverse-i-search belongs to the PTY), and
    `Ctrl+Shift+R` / `Cmd+R` are left alone so a keyboard reload stays possible.
  - **`Escape`** is owned by `HistoryOverlay`'s own window capture-phase listener, registered only while
    it is open. Capture + `stopPropagation` encodes "the topmost floating panel closes first" (a composer
    slot session survives the dismissal rather than being cleared by the same keystroke). It stands down
    while the scope picker is open — see the controlled `scopeMenuOpen` note above — so Radix's own
    Escape closes just that menu.
  - **The overlay is an fzf-style modal picker** (the shell's `Ctrl+R` / fzf history widget): while open
    it owns input, and it is left only by *accepting* (insert, insert-and-send, jump, save as template)
    or *aborting* (Escape, the history button, a press outside), which leaves the draft as it was. A
    press into the composer aborts too — the picker and the prompt are never edited at once. Every open
    is a fresh picker: `HistoryOverlay` mounts its `HistoryPicker` only while open, so local state such
    as `scopeMenuOpen` cannot carry into the next open. Outside presses are a window capture-phase
    `pointerdown` listener that, like Escape, stands down while the scope picker is open, so the first
    press closes just that menu (Radix's modal menu retargets every press outside it — the overlay's own
    query included — to `<html>`). Presses on the history button, marked with a dedicated
    `data-history-trigger` attribute rather than its test id, are not outside: the button toggles the
    overlay itself.
  - **Entry keys on the selection** (the query input keeps them, so Tab stays compact ↔ zoomed):
    **Delete** (`history.deleteChat`) does exactly what the entry's Trash does (`onDeleteChat`, no confirmation, same deletable
    rule), but only with the caret at the end of the query and nothing selected, where forward-delete has
    nothing to remove — elsewhere it still edits the query. The overlay's keys are the local keys of scope
    `history` (`history.send` `Mod+Enter`, `history.saveTemplate` `Mod+S`, `history.deleteChat`); the
    query field is text entry, so a typing chord matches only when the press cannot edit the query (the
    overlay passes `useLocalKeys`' `textEntry: false` then: caret at the end, nothing selected, no printed
    character, not Backspace). **Shift+F10 / Menu** opens an entry menu
    (`history-entry-menu`: Go to chat when jumpable, Save as template for a prompt, Move chat to trash when
    deletable) anchored to the selected row; it is a layer like the scope picker, so the overlay's Escape and
    outside-press listeners stand down while it is open, and closing it returns focus to the query input.
  - **Dismissal returns focus to the prompt field** (`ChatView.onDismissHistory` → the composer's
    `refocus` handle): opening moved focus into the overlay's query input, and closing unmounts it, so
    without this every post-Escape keystroke would land on `<body>` and be lost. The caret goes back where
    it was (`Composer` tracks it on click/keyup/change), or onto the current slot's marker when a slot
    session is live. An outside press (`onOutsidePress` → `ChatView.onHistoryOutsidePress`) closes at
    once but restores focus only after the browser's own pointer focus handling (a zero-delay timeout),
    and only when focus landed on `<body>`: a press on empty space hands the caret back to the prompt,
    while a press on a control that takes focus (a button, a field, the terminal) keeps it. Aborts are
    the *only* closes that restore focus — insert, jump, and save-as-template each own where focus goes
    next (the composer, another chat, a dialog).
- **History overlay: assistant-only messages + jumpable prompts** (`HistoryOverlay.tsx`,
  `useHistorySearch.ts` — R3) — `MESSAGES` now only ever contains assistant-role hits (the server
  filters; see `packages/server/src/history/SPEC.md`): a user-role hit is always a textual duplicate of
  its own `PromptHit` entry, so the location it used to add moved onto the prompt row instead. Every
  prompt row now renders a go-to-chat icon (`data-testid="history-jump"`, `aria-label="Go to chat"`,
  an `IconTooltip` reading "⇧⏎ go to chat", next to the existing save-as-template icon) **when jumpable** —
  `workspaceId` present and `messageIndex != null` (absent for an unmapped-cwd hit, or a host that
  doesn't populate the prompt's anchor fields). Clicking it, or **`Shift+Enter`** while a prompt row
  is the keyboard selection, routes through the exact same `onOpenMessage` path a message hit's
  `Enter`/click already used — both now go through the shared **`jumpTarget(hit)`** helper
  (`useHistorySearch.ts`, exported pure), which resolves either hit shape to a `ChatLocationRequest` or
  `null`, so the icon's render gate, the `Shift+Enter` handler, and the message-hit gate can never
  disagree on "is this jumpable." An unmapped/legacy prompt row shows no icon and `Shift+Enter` is a
  no-op (overlay stays open) — the same belt-and-suspenders gating the message-hit path already had.
  The icon itself stays hover-revealed (`group-hover`/`isSelected` opacity, like the save-as-template
  icon beside it), but its shortcut glyph (`data-testid="history-jump-shortcut"`, literal `⇧⏎`) is a
  **selected-only**, not hover-only, persistent `<span>` — the same precedent as the scope badge's `⌃R`
  (always next to its label) — since a keyboard-only user, `Shift+Enter`'s own audience, never triggers
  `:hover`. The save-as-template icon's own shortcut (`SAVE_SHORTCUT_LABEL`, `⌘S`/`Ctrl+S`) gets the
  identical selected-only glyph (`data-testid="history-save-shortcut"`) for the same reason, symmetric
  with the jump icon. An untitled hit is labelled by its cwd's last segment through lib's `fileName`
  (a header cwd is pi's native spelling, so `C:\Users\me\repo` reads as `repo`).
- **Template slots** (the shared `prompt` module's parser/state machine + `Composer`'s geometry +
  `ChatView`'s catalog/template-read wiring — the composer's Tab-through placeholder flow, end to end).
  **Parsing** (`prompt`, pure): `parseTemplateSlots(body, argumentHint)` expands pi's own placeholder grammar (`$1..$n`,
  `$@`/`$ARGUMENTS`, `${N:-default}`, `${@:N}`, `${@:N:L}` — pi's grammar, single owner; see
  `packages/server/src/templates/`) into visible text plus `TemplateSlot` ranges;
  `stripUntouchedSlots`/`shiftSlots` round out the session (strip-on-send, re-track-on-edit) — **parse
  only**, this module never evaluates the grammar (a typed-through `/name args` prompt already expands via
  pi's own `PromptOptions.expandPromptTemplates`, with or without this parser). **Observed** (the design's
  "to verify" #3, resolved by `e2e/templates.live.spec.ts`'s typed-through test): pi's own transcript
  records the ALREADY-EXPANDED body for a typed-through send, never the raw `/name args` —
  `AgentSession.prompt()` substitutes args into `expandedText` before persisting the `role: "user"`
  message, so a `session.getMessages` re-fetch (a reload, or reopening from history) shows the expanded
  text. The one nuance: the web client's own immediate bubble is an **optimistic echo**
  (`ChatView.onSubmit` → `appendUserMessage`, store-only, appended *before* the transport call resolves;
  attached images ride along as content blocks so the bubble shows them — `UserTurn` renders image blocks
  as compact "attached file" chips above the text (no inline preview; click opens the image in a dialog,
  the diagram-fullscreen pattern). The chip label is the picked file's name, carried on the echo turn as
  `attachmentNames` (UI-side only — pi's `ImageContent` has no filename), index-aligned with the image
  blocks; a hydrated turn has no names and falls back to mime-type labels; the echo's blocks are inline,
  the host's are `WireImage` references, and both render through `ChatImage`) —
  it shows exactly what was typed (the raw command) until a re-fetch replaces it with pi's real persisted
  record. **The `/` menu merge**
  (`ChatView`): pi's `commands` snapshot (`session.getCommands`, frozen at session-create time) minus its
  `source === "prompt"` entries, plus a fresh `template.list { workspaceId }` fetch mapped to
  `SlashCommandInfo` rows (`source: "prompt"`, `sourceInfo` synthesized to match pi's own prompt-template
  convention exactly: `{ path: filePath, source: "local", scope: scope === "global" ? "user" : "project",
  origin: "top-level" }`) — one merged list. The chat prepends its one **browser-native command**,
  `/compact [instructions]`, as a display-local `builtin` row labelled `Pi/built-in`; contracts' Pi-mirrored
  command source stays unchanged. Native `compact` is reserved over an exact-name extension/template
  collision (skill commands remain namespaced), and the exact Pi parser recognizes only `/compact` or
  `/compact ` plus trimmed instructions — every near-miss remains an ordinary prompt. A compact submit
  bypasses the optimistic user echo and every streaming send mode: completed draft images **or the queue's
  host-authored `hasImages` aggregate** reject it in place with an actionable composer chip (draft + queue
  preserved; pending draft images already hold all submits). Otherwise the command clears, drains
  `session.clearQueue { requireTextOnly: true }` back into the composer in steering-then-follow-up order,
  then calls `session.compact`; the host rechecks the image precondition at the destructive operation, so a
  stale client or cross-client race still cannot drop queued bytes. The host atomically rejects a second
  manual compaction while one is already in flight for that session; Pi owns abort, summarization,
  persistence, and lifecycle. The request snapshots
  existing compaction-turn ids, and a rejected clear/compact asks the store to append a failed compaction row
  only when no new lifecycle turn appeared, so Pi's emitted failure and a pre-lifecycle wire failure share one
  surface without duplicating. That request and failure path is `compaction.ts`'s `compactChat` (the queue
  drain is its `prepare` step), shared with the Context tool's *Compact now*, which offers it only while the
  chat is idle and so has no queue to drain. Existing live/hydrated compaction rendering is unchanged. When a
  `template.list` response comes back **empty**,
  `SlashCommandMenu` renders a `footer` nudge (`data-testid="slash-templates-empty"`) that
  deep-links to Settings → Prompt templates via `ChatView`'s `onManageTemplates` — the discoverability half of
  the starter-templates offer (`panels/SPEC.md`), since a fresh install has an empty global prompts dir
  and the manager is otherwise two clicks deep in a dialog. Gated on "no templates exist", never on "the
  current query matched none", so a query that simply misses doesn't raise it; `footer` is optional, so
  `NewWorkspaceDialog`'s reuse of the same menu is unaffected. **The gate is `ChatView`'s explicit
  `templatesEmpty` prop — a resolved, empty listing — never `commands` having no `source === "prompt"`
  row.** The merged list is equally empty *before* the first fetch resolves and *after* one fails (that
  `.catch` is silent by design — a failed listing must not break the menu), so reading emptiness off it
  would flash "you have no templates" on every chat's first `/` and strand that claim permanently after a
  failed listing — over a row whose click also clears the user's slash draft. The fetch runs on
  **every** slash-menu-open transition (**`onSlashActive`**, a boolean prop mirroring `onMentionQuery`'s
  query signal — it stays `true` while the user types the query, so no per-keystroke refires) and is
  deliberately **uncached**: prompt files change outside the app too (pi CLI, an editor, a git pull),
  which no in-app invalidation counter can see — an earlier `(workspaceId, templatesVersion)` cache here
  served exactly those externally-changed files stale for the rest of the chat, and the server re-reads
  its dirs per call precisely for this freshness (its SPEC calls the readdirs cheap) —
  this is what makes `packages/server/src/agent/SPEC.md`'s "the
  composer's `/` menu path is always fresh via `template.list`" claim true, unlike the typed-through
  `/name args` path's frozen create-time snapshot. **Picking a template** (`ChatView`'s `onPickTemplate`, a
  `Composer` prop): instead of the plain `/name ` insert, fetches `template.get`, splits
  frontmatter client-side (the `prompt` module's shared `stripFrontmatter` — pi's own frontmatter parser is
  server-only, never reaches the browser bundle, but the boundary rule is pinned to match it exactly; see
  the Save-as-template bullet below), runs `parseTemplateSlots(body, argumentHint)`, and hands
  the result to `Composer` via **`ComposerHandle.insertTemplate`** (alongside the existing
  `insertText`) — replaces the whole draft (like `pickSlash`, not `pickMention`: a slash command occupies
  the entire input) and, if the parse produced any slots, starts a **slot session** selecting slot 0; no
  slots → a plain insert, caret at the end, no session. The async response is applied only while the pick
  is still **current** — newest pick wins AND the draft is byte-identical to pick time — so a slow
  response can never clobber a draft the user typed (or a second template they picked) in the meantime;
  while that selected-template read is pending, the shared picker disables Composer submission so a fast
  Enter cannot send the raw slash token. The rule lives in `prompt`'s shared template-pick controller and is unit-tested for delayed and
  out-of-order responses. **The session** (shared `prompt` state, held locally by `Composer`, with no
  store/transport): `Tab`/`Shift+Tab` step to the
  next/previous slot (wrap; `preventDefault`; a no-op while the mention/slash menu is open — checked at
  the top of `onKeyDown`, before the menu's own key handling, so a real
  Tab-to-pick-a-menu-item is unaffected, and symmetrically an `Escape` while the menu is also open lets the
  menu's own dismiss win first). Stepping **out** of a *user-edited* slot (one whose text the
  user actually changed — not an untouched marker, and crucially not an untouched `${N:-default}` either)
  splices its current text into every other slot sharing its `group` whose text differs (group
  mirroring — repeated `$N`/`${...}` occurrences propagate on slot exit, not per keystroke), each splice
  re-tracked via the shared prompt slot state machine. A slot carries two independent
  bits: **`filled`** (a parse-time property — has real content: a `${N:-default}`'s default, or a marker
  typed into — drives strip-on-send + the tint) and **`edited`** (session runtime state — the user
  changed it — the sole mirror-*source* gate). If the user collapses an untouched marker selection to
  its end and types there, the visible marker plus typed suffix becomes filled and is preserved on send:
  this is WYSIWYG, and stripping the grown range would delete the user's text with the marker. They are
  deliberately distinct: `${1:-foo} … ${1:-bar}` is born `filled` but not `edited`, so its two differing
  per-occurrence defaults stay independent until the
  user provides the argument by editing one — matching pi's own expansion, which never rewrites
  "foo … bar" to "foo … foo". `Escape` ends the session
  (`setSlots(null)`), leaving the text as-is. A genuine text edit (an editor text transaction — never a
  programmatic `onChange(text)` call; those end the session outright instead, since none of
  `pickMention`/`pickSlash`/arrow-recall/`insertText`/`applyEdit` participate in slot tracking) takes
  `(editStart, removedLen, insertedLen)` from the range its transactions changed, never from the caret:
  a code block's language picker edits away from the selection the slot keeps, and the caret-anchored
  diff it replaced stretched that slot over everything up to the edit, so send mirrored the fence into
  its sibling (review finding, 2026-12). Edits are kept in UTF-16 source offsets, in order, each in the
  text the previous one left, and a structure pass adds nothing: it keeps the text, and mapping through
  its node-level steps sent a keystroke to the edges of every block it rebuilt, so a table or fence
  typed or pasted into a slot collapsed the later slots and sent their markers (independent review,
  2026-12). Each plain step gives its own range. A rebuilt draft records the range its caller replaced
  (`replaceComposerRange`: typing, deleting or pasting across blocks, line joins, dictation, both halves
  of a drag out of a block), which stays exact where the text at its edges repeats — two markers share
  `⟨`…`⟩`; `editLines` records every line's edit, so an indent stays exact without a map per step, even
  past 64 lines where it is one step. A draft swapped without one is narrowed to the span that differs
  inside its rebuilt window. Separate edits in one transaction — an inline wrap or unwrap, a move, an
  indent — therefore map one by one, and a slot between them keeps its value or marker. An insertion
  exactly at a slot's edge stays outside it, except the transaction's only edit at the active slot's end,
  which is typing and grows the slot; so a wrap's closing delimiter never joins the value. *Superseded:*
  one combined range per transaction collapsed a slot inside a wrap and mirrored its empty value over
  the sibling (`**Rename Widget** and update every  reference.`), and mapping the edits without that
  affinity would have mirrored `Widget**` (independent review, 2026-12). A caret's empty pair is one
  insertion, so at the active slot's end it joins the slot like typing and text typed inside it mirrors
  (`Widget**b**`); as two insertions at one offset both stayed outside and send mirrored `Widget`. Typing
  into an empty active slot (a deleted marker, an empty `${N:-}` default) fills it from its own offset;
  its start used to move past each keystroke, so it stayed empty and send mirrored nothing. One mapping
  serves typing and mirroring: the slot that owns an insertion (the active slot it grows, or the
  group-mate a mirror writes) covers exactly the inserted text, and every other empty slot at that point
  keeps its template order around it, earlier ones before the text and later ones after, so no range
  inverts. The chat opts in through its edit lists and `onEdit`; the workspace textarea keeps the original
  mapping and send order (`prompt/SPEC.md`). *Superseded:* a mirror into an empty group-mate mapped it like an outside insertion, so its
  start moved past the copy while its end stayed (`[23,17]`); the send then spliced the copy in again
  (`Name Widget then WidgetWidgetWidget again.`), and typing over the backwards selection sent `GWidget`
  (independent review, 2026-12).
  It re-tracks every slot via `applyTemplateSlotEdit`, and flags the slot the edit landed in
  `filled: true` **and** `edited: true`; an edit that consumes the **entire** prior value (a
  select-all-and-type/delete) ends the session instead of re-tracking a now-meaningless collapsed range
  set. On send, `submit()` runs the same group-mirroring pass over **every user-edited slot**, not just
  the one most recently Tab-exited (`mirrorAllGroups` — a direct Send never has to go through Tab first for
  its mirroring to take effect), propagating each into its same-group siblings. The active slot goes first,
  as a Tab out of it would, so a value typed over a mirrored copy is the one sent and Send equals Tab then
  Send; among the other edited slots, the earliest in template order wins. Only **then** does it strip whatever markers are
  still untouched (`stripUntouchedSlots`), and always clears the session — sent **or** queued
  (steer/followUp), same rule. Switching tabs needs no
  explicit cleanup: the workbench visibility gate mounts only a group's locally selected body, so leaving a
  chat tab unmounts `Composer` (and its session) while the store's `draft` text itself persists. **Hint chip**:
  while a session is active (and the menu is not, so the two absolutely-positioned overlays never share
  the same anchor rect), a small pill above the editor — `slot {slotIdx+1}/{n} · ⇥ next · esc done`
  (`data-testid="slot-hint"`) — clickable, tap steps to the next slot (same mirroring rule as `Tab`), the
  mobile path with no keyboard needed. **Highlighting**: translate `highlightSegments` from the shared
  `prompt` module into inline decorations on the actual text (active, unfilled, filled). Slot tint wins
  over command/argument tint; no separate mirror layer, scroll synchronization or editor dependency in
  `prompt`. The wrapper keeps the border and focus ring.
- **Native `/name`** — the browser-native command catalog gains
  `/name <title>` beside `/compact`, labelled `Pi/built-in` and reserved over an exact-name extension or
  prompt-template collision to match pi's own command. The parser reserves both bare `/name` and
  `/name <title>`; a valid argument bypasses the user-message echo and agent send, calls `session.rename`,
  then clears the composer. Blank/over-limit input stays in the composer with an actionable validation error;
  transport rejection keeps the durable title unchanged and surfaces as an in-chat error. The command is
  hidden against a host older than the session-rename feature constant. It is the keyboard path to the same
  domain mutation as the shell's tab/history controls—never a separate title source—and automatic generation
  has no ChatView spinner or transcript row.
- **Save-as-template + template management** (`TemplateEditorDialog.tsx`; `HistoryOverlay`'s save action;
  `panels/TemplatesSettings.tsx`) — one shared create/edit surface for prompt-template files, reused by two
  entry points that never talk to each other: the Settings → Prompt templates panel (list + New/Edit/Delete, see
  `panels/SPEC.md`) and the history overlay's save-as-template action below. **Why this lives in `chat/`,
  not `panels/`** (a deliberate boundary exception, alongside `ChatView.tsx`/`useHistorySearch.ts` above):
  `panels/` is allowed to import from `chat/` (already does, for `ModelEffortPicker`/`Markdown`) but
  never the reverse, and `HistoryOverlay` — which needs this same dialog — lives in
  `chat/`, so the one shared implementation has to live where both sides can reach it. `TemplateEditorDialog`
  is therefore promoted to a **third** sanctioned store/transport-touching integration piece (see Boundary
  below), even though it isn't `ChatView` itself.
  - The `prompt` module's **template-text API** is the single shared frontmatter splitter/assembler — `stripFrontmatter`
    (`ChatView.tsx`'s composer-pick path + this dialog's body field), `assembleTemplate` (this dialog's
    save). It does **no YAML value parsing**: the dialog's description/argument-hint fields are populated
    from the server-parsed `template.get` response (`Template` — pi's real YAML parser over the **full
    file**, full scalar-style fidelity, pinned in
    `packages/server/src/templates/templates.test.ts`), never from a browser-side reimplementation (an
    earlier `splitTemplate` here handled only bare/double-quoted scalars, so a pi-native
    `description: 'single-quoted'` loaded into the form with literal quotes and saved back corrupted).
    Its boundary
    rule mirrors pi's own `extractFrontmatter` (`@earendil-works/pi-coding-agent`'s
    `dist/utils/frontmatter.js` + `dist/utils/text.js` of the catalog-pinned pi — the same facts
    `packages/server/src/templates/SPEC.md` relies on server-side; re-verify both on a pi bump): strip
    one leading UTF-8 BOM, normalize newlines, then end the frontmatter block at the FIRST later `\n---`
    line; the body is everything after that fence run through `.trim()` — not a single optional `\n`.
    A prior version had two independently hand-rolled regex splitters (one per file), each consuming only
    one *optional* `\n` after the closing fence instead of trimming — a
    leading blank line leaked into the body on every pick and every edit-reopen, and **compounded** by one
    more `\n` per edit-save cycle (the leaked line got saved back into the body field and re-wrapped the
    next save). `templateText.test.ts` pins the round-trip/stability properties this fix depends on.
  - **Fields**: name (validated client-side with `isValidTemplateName` from `@thinkrail/contracts`, the
    same function the server's template gate calls, so the two cannot drift; it rejects Windows reserved
    device names on every OS), a scope radio (Global / This project; "This project" is
    disabled with no active workspace), description, argument-hint, and a body
    `Textarea` with a static one-line syntax hint (`$1, $ARGUMENTS, ${1:-default} — pi prompt-template
    syntax`; the real grammar is parsed by the `prompt` module / expanded by pi — this line is documentation
    text only, not itself parsed).
  - **Assembly**: `---\ndescription: …\nargument-hint: …\n---\n\n<body>`, omitting either key when its
    field is empty, and **no frontmatter block at all** when both are empty **and the body doesn't start
    with `---`** — a body that does gets an explicit (possibly empty, `---\n---\n\n`) block forced anyway:
    saved bare, pi's own loader (and our splitter) would go hunting for a *later* `\n---` line inside that
    body to treat as a closing fence, silently swallowing real content as YAML the moment the body
    contains one; forcing the wrapper makes our own fence the earliest possible match unconditionally, so
    the body's own `---`-looking lines are never reinterpreted (see `templateText.test.ts`'s
    ambiguous-body case). Each value is emitted `JSON.stringify`-quoted rather than bare — YAML's
    double-quoted scalar escape set is a superset of JSON's, so this is always valid YAML without pulling
    in a `yaml` package just to serialize two short strings (see the seed fixture's own `argument-hint:
    "[file] [scope]"`, quoted for the same reason: an unquoted value isn't always valid YAML).
  - **Editing an existing template locks its name + scope** (both fields disabled): `template.save` is
    create-or-overwrite keyed by `(scope, name)` with no rename/move primitive, so changing either while
    editing would silently orphan the old file on disk instead of renaming it. Creating new (including
    save-as-template) leaves both fully editable. **An edit saves under `template.name` verbatim — never
    trimmed or normalized**: whitespace-bearing names are server-legal *by design* (pi derives a
    template's name from its filename verbatim, so a hand-created `report .md` lists as `report `;
    `packages/server/src/templates/templates.ts`'s gate deliberately accepts every pi-listable name), and
    trimming on save wrote a NEW `report.md` while leaving the file being edited untouched
    (reviewer-flagged; `templates-manage.spec.ts` pins the round-trip). The Save button's emptiness gate
    is new-mode-only for the same reason — a whitespace-only hand-created name is a legal edit identity.
    Only a **new** template's typed name is trimmed before validation/save: deliberate form
    normalization, so an accidental trailing space can't mint a file that renders identically to its
    trimmed twin in every listing (the composer's `/` menu can *use* such hand-created names via click,
    but a typed `/name` token can't carry a space — the UI shouldn't manufacture second-class names).
  - **Edit-open fetches the full template** via `template.get`, pinned to the row's exact `(scope,
    name)` — `template.list` is metadata-only by design (bounded head scans + a size cap, see
    `packages/server/src/templates/SPEC.md`), so the listing row can't provide the body, and — the part
    that bit — can't be trusted for metadata either: a file whose frontmatter closing fence sits past the
    listing's scan window *legitimately* lists with **no** description/argument-hint. The `get` response
    is therefore **authoritative for every field**: body via `stripFrontmatter(content)`, and
    description/argument-hint from its full-file parse, replacing the listing-row values that only *seed*
    the form for instant paint. (Reviewer-flagged data loss otherwise: seeding from the degraded row and
    writing those fields back on Save meant a body-only edit silently deleted the file's real
    description — `templates-manage.spec.ts` pins the round-trip.) Until the fetch resolves, the
    description/argument-hint/body inputs are disabled and Save is gated (`loading`) — an early save
    would overwrite the file with the degraded seed; a failed fetch keeps Save gated for the same reason
    (error shown inline, retry by reopening).
  - **Save** calls `template.save` then the store's `bumpTemplatesVersion()`; a rejected save renders its
    message inline via `data-testid="template-error"` (never a toast — the dialog stays open so the error
    is fixable in place). **Delete has no dialog involvement at all** — `panels/TemplatesSettings.tsx`'s
    row calls `template.delete` + `bumpTemplatesVersion()` directly, behind a `ConfirmDialog` (the row's
    Delete side or the Delete key). A **rejected
    delete** is the one deliberate asymmetry with Save: it surfaces as an error toast, not inline (there's
    no dialog to render inline into), leaving the row in place — the same pattern `panels/SPEC.md`
    documents for `ProjectTree`'s own workspace-remove row.
  - **Save-as-template** (`HistoryOverlay`'s selected-prompt-row action, `data-testid="history-save-template"`,
    keyboard **Cmd/Ctrl+S** (`history.saveTemplate`, whose resolved label the row and tooltip show) while a prompt row is selected — the overlay's `onKeyDown` always
    `preventDefault`s the combo, so the browser's own Save dialog never opens regardless of what's
    selected, but only fires the action when the resolved selection is a prompt hit) opens the dialog with
    the body prefilled from that prompt's text — a "new template" case (no existing name/scope identity),
    same as clicking New. **The composer-overflow entry point was dropped as YAGNI** (the plan's own word)
    — the history path already covers "reuse what I already wrote"; a second entry point for the same
    "type it, then decide to save it" gesture would be redundant surface, not a distinct use case.
  - **Edit-as-file** — project-scoped rows only get an `Open as file` action (`panels/TemplatesSettings.tsx`),
    reusing `openTabs.ts`'s exact `openFileInTab(workspaceId, ".pi/prompts/<name>.md", "keep")` (the same
    action file-tree clicks use) — at the **`keep`** intent deliberately, since an explicit "open in editor"
    must not land in the preview slot a later browse click would silently replace (see `panels/SPEC.md`'s
    Preview tabs bullet) — then `store.closeSettings()`. **Global rows are dialog-only** — a deliberate
    asymmetry, not an oversight: file layout references are worktree-scoped, but a global template lives
    under the host's agent dir, outside any worktree, so there is no
    worktree-relative path to open it at.
- **Plain `↑` recall + history button** — `Composer`'s `recentPrompts` prop (`ChatView`: this chat's own
  user-turn texts via `turnAnchorText`, newest first, deduped **keeping the newest occurrence** — the same
  recency-first ranking rule as the server history index, the atuin/fzf convention) backs a lightweight
  recall session (`recallIdxRef`) gated so it can never eat a draft: `↑` only steps in when the field is
  **empty** or a recall is already active (older → higher index), `↓` steps newer (past the newest
  restores `""`), any diverging edit or a submit exits the session, and the recalled text lands with the
  caret at its end. Mod+↑ is matched first and belongs to the transcript (*Transcript keyboard model*). The session index is a **ref, never state**: nothing renders from it, and stepping
  writes the index *here* while the draft goes through `onChange` to the **parent's** store, so as state
  the two could commit in separate passes. In that window the editor already showed the recalled text
  while still carrying the previous render's handlers and their stale index — a second `↑` re-recalled the
  same entry instead of stepping, and an edit failed to end the session, so the next `↑`/`↓` stepped from
  the live index and **overwrote what the user had just typed** (the loss `replaceDraft` guards against on
  the insert paths, arriving through the keyboard path instead). A ref reads at its last written value, so
  commit ordering cannot enter into it. Handlers take **one snapshot per event** — the ref cannot change
  inside a synchronous handler, and one read stays narrowable where repeated `.current` reads do not. A `History`-icon ghost button (`data-testid="history-open"`, `aria-label="Search history"`,
  tooltip of the same name, always rendered next to send) calls the same `openHistory` the global `Ctrl+R` reaches — the tap path
  on mobile, a discoverability affordance on desktop.
- **Chat TODO plan** — the chat's `pi-todos` list, surfaced in the TODO rail and the Plan page (engine:
  [[module-pi-todos]]; host read/write: [[submodule-server-todos]]):
  `useChatTodos` (the `todo.*` data hook — fetch + live `pi.event` refetch + edits + the add-nudge + the
  **review-snapshot refetch** (the plan's review
  decoration is host-derived, so a change to the workspace's review comments, e.g. deleting a finding that
  clears a step's `changes_requested`, re-reads the plan) + the
  `openMarkdown` snapshot action; tool completion refreshes immediately and `agent_settled` supplies the
  final refresh; overlapping list reads are latest-wins and connection-generation stamped, accepted adds
  fold by item id; `remove` patches the row out optimistically and, when the host rejects it, reloads
  authority and raises an error toast; plus the agent-review ops `startReview` (`todo.startReview`) and
  `reviewAll` (`todo.reviewAll`) — both re-read the plan, since the review decoration is host-derived
  and never patched locally; the manual-verdict ops were removed with the plan page's manual mode —
  `todo.review`/`todo.requestFix` remain on the wire, host-side), `planView` (pure derivations over the DTO: `groupProgress`,
  `planSummary`, `planGlance`/`sessionGlance` (memoized on its inputs' identities, so a store selector can
  return it as a primitive without re-deriving ask states on unrelated updates), `planSections`,
  `shouldNudgeOnAdd`, and the review-trail
  set — `itemRevisions` (the commit history, 1 TODO = N commits), `reviewableItems`/`reviewProgress`
  (host-gated by `TodoItem.review` presence — the reviewable rule has ONE home, server-side; the set
  spans the plan's items **and** `TodoPlan.adoptedCommits`, so the Review stage/Review All cover
  committed-outside-the-plan work, while `planSummary`'s build `done/total` counts planned items only),
  `reviewChangesRequested` + `itemOpenFindings` (the changes_requested warning marking: the flag and
  the count of the reviewer's open comments — matched by the finding's `origin` provenance
  (todoId + optional sessionId) when stamped, falling back to the change-set path join only for
  provenance-less comments, so two steps touching one file don't count each other's findings; the
  Review tab is the truth), and
  `planCompletionSummary` (the agent's plan-level note gated on "everything done", so a re-opened plan
  never leaks a stale all-done note into ungated outputs — it feeds the markdown export; the plan page also
  shows a derived one-line recap, see `panels/SPEC.md`) and its plan-page-only companion `planStaleSummary`
  (the same stored note surfaced, marked stale, once an item re-opens after a completion, so the recap
  persists on the page instead of vanishing until the agent rewrites it) and `planChangeTotals` (the whole-plan distinct-file count
  behind that recap). `itemChangeSet`'s precedence: live `change` paths win (a fallback redo's
  latest delta), else the NEWEST resolvable commit. A group's *status* is
  **not** derived here — the host computes it and ships it on `TodoGroupItem.status`, so the rule has one
  home; a user edit therefore re-reads the plan rather than patching it locally, see `useChatTodos`), `TodoList` (the
  **status-ordered, group-first** rendering (`planSections`) — group = task: the **in-progress** task
  (its whole group) on top with **no section header**, then a **To do** section (the pending groups,
  then the user's pending loose items), then a **"Done" label** at the very bottom under which **each
  finished task is its own foldable row** (collapsed — title + `N done`) plus the done loose items (not
  one collapse over all of Done). Finished *steps* stay inline in their (active/pending)
  group; only whole done tasks move to Done. Each group is a header row (derived status icon + title +
  done/total badge), the `active` group emphasized; the user's loose items carry a per-row `user` badge
  (no separate "Your requests" header — they're placed by status). **The compact list is title-only**
  (status glyph + title + the change-set chip) — a row's `note`, a done item's agent-authored `summary`,
  and its `verification` are **not** shown here, so a long plan reads at a glance without overloading;
  the **full plan page** (`PlanPane`) is where those surface: the `summary` as **Markdown** (a muted
  structured note — lead + bullets) and the `verification` as the shared **`VerificationBadge`**
  (`planKit`; a status glyph — check for a named check, warning for an honest "not verified", the split
  derived by `planView.verificationStatus`, ONE home — beside the verification rendered as **Markdown**,
  so several checks read as bullet points instead of one run-on line; the badge's title labels it
  self-reported — never a host-run gate). The plan page has no in-page review list
  — its header kebab offers **Review All** (host-side queue, `todo.reviewAll`) and a comment chip that
  focuses the right-panel Review tab (see `panels/SPEC.md`). A row whose review is **settled** (`planView.reviewSettled` — approved and
  nothing landed since) upgrades its done check to the **circled Verified glyph**
  (`StatusIcon reviewed`, hover "Verified", `data-reviewed`) — the at-a-glance "this step was
  reviewed" state, rail and plan page alike; a **changes_requested** verdict flips the glyph to the
  warning `CircleAlert` instead (`StatusIcon changesRequested`, hover "Changes requested",
  `data-changes-requested`) — the plan page adds the chip + feedback note (see `panels/SPEC.md`). **A row whose item carries a host
  change set grows a quiet "N files" chip** (`itemChangeSet` in `planView` — the one derivation shared
  with the markdown snapshot below, so the two can never disagree): a **committed** item's chip opens the
  Changes panel at its `commit:{sha}` scope via `useChatTodos.openChanges` (`setDiffScope` + a
  shell `reveal-tool` intent — the panel lists the commit's files itself; N = the DTO's host-derived
  `commit.files`); the **path-list fallback** deep-links a single path's live diff directly (pinning the
  scope back to `branch` first, so it can't inherit a commit scope a previous click left behind) or
  expands an inline path list. A commit artifact whose sha no longer resolves ships **no `files`** → no
  chip, never a broken diff tab (the degrade contract). Plus the add-row + an **"Open the plan page"**
  button (`todo-open-plan`) — `useChatTodos.openPlan` opens (or focuses) the chat's **live plan page**,
  a center `plan` tab rendered by `panels/PlanPane` (see `panels/SPEC.md`); its heading resolves the
  chat's name through the store's `selectChatTitle` (one home, shared with the pane). **Status ordering is UI-only** — the agent's `formatPlan` stays plan-order so its
  "work in order" discipline is unaffected), `planMarkdown` (a pure `plan →
  markdown` compiler, `## <group> — n/m` sections — the plan page's **export** (copy / save-as-.md),
  never an interactive surface: a done item's change set renders as its short sha + `N files · +A −R`
  and status-lettered per-file rows, **plain text, no links** — an export leaves the app, where a link
  scheme would be dead; interactive navigation is the plan page's job. It also emits a
  **`## Committed outside the plan`** section for `TodoPlan.adoptedCommits` (mirroring `## Outside the
  plan` for `unattributed`), so the export covers branch commits no step owns; the `No items yet`
  placeholder is suppressed when either section is present). The compact TODO list is a side-rail
  tool (`panels/PlanRailPane.tsx`, see [[submodule-web-panels]]) and the Plan page is a center tab
  opened via `openPlan`; the chat view itself renders no plan surface. The **auto-summary trigger**
  (a fully-done plan with no agent `summary` fires one best-effort `todo.generateSummary` that folds a
  host-drafted note in — re-armed if the plan re-opens or its summary clears, never overwriting an
  existing note) is the side-effect-only hook `useAutoPlanSummary(workspaceId, sessionId)`, mounted by
  `shell/WorkspaceWorkbench` through one `PlanSummaryAutoDraft` anchor per unique sessionId of any open
  session-backed tab (chat, the live Plan page, the markdown plan `doc` export) via
  `editorSessionId(tab)` — never a resource tab, whose session id only ties it to its chat for pruning, so
  inspecting a resource never triggers model work (review finding, 2026-12) — so it fires regardless of which tab is selected or which plan surface is
  open. Plan writes signal other mounted `useChatTodos` instances for the same chat to refetch.
  Frontend-local workspace view state
  persists the Plan page as a registered `todo-plan` reference (resolver kind + session identity,
  never plan content); another
  client may explicitly reopen the same live page from the host-owned TODO plan without inheriting placement. (An earlier design compiled the plan to a
  static markdown `doc` tab with a custom `thinkrail-diff:` link scheme — replaced: a snapshot lies the
  moment the agent flips a status, and markdown can't carry the Changes-panel affordances; the page is live
  and markdown is demoted to its export.)
  **The glance state** keeps the plan honest as the user's status window: the memoized `sessionGlance(runtime)`
  selector (which runs `planGlance` over the session's streaming flag + ask-state), read by the TODO rail
  and layered over the host `SessionState` via `hostSessionGlance`, **never stored**, so the agent can't make it
  lie — renders the `in_progress` step as working (dot), **waiting for your answer**
  (`MessageCircleQuestion` — the same glyph as the `ask_user_question` card, while a live tool blocks or a
  restart-repaired session awaits), or **paused** (`CirclePause`, any other stop: turn ended, error). A stop with no
  pending question never claims the user owes an answer. The glance's working/waiting lifecycle comes
  from the normalized host `SessionState` — in the TODO rail and, through `sessionGlance`, in the Plan
  and Review panels — so a chat idle on its background commands or subagents reads as working (`isSessionWorking`); the transcript-derived glance is only the older-host
  fallback. The interaction states remain only to identify and render the exact questionnaire/recap. **Unread results clear when seen** (no per-chat read gesture; the workspace menu's mark read/unread and manual
  Settle's acknowledgement of observed workspace results — which leaves pending questions intact — are the
  explicit exceptions owned by [[submodule-web-store]]): `ChatTranscript`
  acknowledges the exact unread completion while the window has focus and is visible, the chat is
  attended (`selectChatAttended`: selected in the last-focused center group of the active workspace, no
  history overlay open or requested for it), no open modal dialog covers the transcript
  (`useModalLayerOpen` from `@thinkrail/ui/dialog`, which marks every modal overlay), the floating
  Resources card does not cover the latest edge (`resourcesCardCoversLatest`: it opens from that edge;
  the docked card takes layout space and the Resources tool sits beside the chat, so neither holds it), and the
  transcript follows the latest edge (`followState`), once that exact result row has
  rendered (`selectReadyCompletionAck`). A result landing while the user follows never stays lit; one that
  lands while they read history, sit in another group, or are away clears when they return to the latest
  edge of that chat; opening a chat that lands at the latest edge clears it immediately. A passively
  visible neighbour pane or an unfocused second client never clears another reader's marker. Transient
  acknowledgement failure retries with a bounded capped-backoff budget; re-entering the seen state rearms
  that exact id.
  `TodoList` stays props-driven — it receives the resolved glance, never reads the transport.
  Its section label + pending/active/done status glyphs live in **`planKit.tsx`** — shared
  presentational atoms the Review panel (`panels/ReviewPanel`) reuses so both "work items in
  sections" surfaces read identically.
  **The add-nudge respects that waiting state.** A user add always stores the item (loose, at the end).
  On protocol v73+, `session.nudge` makes the host-authoritative blocker/execution decision atomically:
  needs-input no-ops, running queues, and idle prompts. Independently shipped clients retain the prior
  glance-based prompt/follow-up plus hydration fallback only for older hosts; the compatibility path skips
  an awaiting question rather than waking the agent past its blocker.

## Repeat hint

A non-blocking strip beside the composer on the transcript side (above it; under it in newest first;
`RepeatHint.tsx`, props only) offering to save a prompt the user
keeps sending — the host decides what repeats ([[submodule-server-history]]); off unless
`AppConfig.repeatHints` is on and the host is at `REPEAT_HINT_PROTOCOL_VERSION`. **Never a gate:** nothing in
it delays or blocks a send, and a first-ever prompt cannot match (the rule needs other sessions).
- **When** (`useRepeatHint`): ½ s after the draft stops changing, a draft that passes the local precheck
  (`mayRepeat`: not a `/command`, six letter-words once slash-bearing tokens such as URLs and paths are
  removed — a cheap filter, the host's rule decides) is sent to `history.repeat`; only the newest answer
  counts; an answer flagged `indexing` (the history index was still building) is retried every second,
  up to 20 times, for the same draft — and for a sent text, until a later send, a location change,
  disabling or unmount makes it obsolete. A match stays after its own text is sent (`lastSent`, same normalized text) and goes on act, ✕,
  or the next send; a draft that stops matching drops a draft-time match, not a sent one. A send also
  checks its own text, so a paste sent before the pause still gets the hint once. The send effect runs
  before the draft effect: the composer clears the draft in the same render as the send, and is keyed
  on the send alone (`useEffectEvent`), so a settings or location change never re-checks an old send.
  Turning `repeatHints` off hides and drops any hint at once, a sent one included.
- **Offer:** "You've sent this in N other sessions since <date>." plus the pick's pitch; the pick's button
  is primary, the other two outcomes follow in the fixed order skill → template → rule, then "Don't suggest
  for this text". ✕ hides that text for this chat (`dismissed`), "Don't suggest" mutes it host-side
  (`never`); `shown` is reported once per chat and text. Reports carry only the action and the opaque
  fingerprint.
- **Saves** (`RepeatHintSlot`): each outcome opens an editor prefilled with the host's drafts and showing
  the exact file (`authoring.targets`): `SkillEditorDialog` (name under pi's rule, All my projects /
  This project, description, instructions; `skill.create`, never overwrites — `SKILL_EXISTS` asks for
  another name), the shared
  `TemplateEditorDialog` (`initial` draft, `targetDirs`, `sessionId`, `onSaved`; an `initial` save sends
  `create`, so the host refuses an existing template with `TEMPLATE_EXISTS` instead of overwriting it —
  the generated name could collide), `RuleEditorDialog`
  (This project / Personal, the rule, the file's last lines and the appended line; `rule.append`). Project
  targets exist only with a workspace. Every save sends the chat's `sessionId`, so the chat reloads its
  resources; on `reloaded` `ChatView` refetches `session.getCommands`.
- **After saving** before the send, the draft becomes the command with the draft's variable parts as its
  arguments (`/skill:<name> <url>`, `/<template> <url>`, `savedCommand`) — only when the command runs
  the saved file: in a chat, the host's `reloaded` (it checks the command's file); in New Workspace (no
  session yet), the fresh `skill.list` / `template.list` of the project names the saved path. And only
  when the draft is still the one the editor opened on and was not sent: a save answering after the user
  moved on never replaces a newer draft. The editor opening snapshots the text the match was computed
  for (`matchText`, not the live draft, so an edit the re-check has not answered yet keeps the draft), the location (with
  New Workspace's selected base ref), the send count and the variables into state, and each save's
  callback keeps its own snapshot, so opening another editor never changes an earlier save's origin; a
  save answering after its dialog was reopened neither closes nor edits the newer opening
  (`useOpenings`). The editors are prefilled from that snapshot's drafts, not the live match, and each
  editor's close clears only its own `editing` value, so a late answer never empties or closes another
  editor. A command
  typed with a space in its name, or named like a native command (`compact`, `name`, `model`), never
  reaches pi, so a hint-made template refuses such names up front and none of them replaces a draft.
  Without a session or a project to check against, nothing replaces the draft; the New workspace
  dialog checks against its scope project (the Chats container in chat mode) at the selected base ref.
  A text that already holds pi argument syntax has no template draft (`templateBody: null`), so the
  strip offers only skill and rule for it. `unavailable` keeps the draft and says another file wins or
  the project is untrusted. After the send, or when the reload was
  deferred, the composer is untouched and the confirmation names the command for next time. A rule never
  changes the draft.

## Chat Resources

[[submodule-web-chat-resources]] owns the presentation — the Resources card, the roster and the resource
detail header — and their shared row grammar; every consumer reads it through the `useChatResources`
integration hook. `ChatView` builds the `⋯` menu's Resources row, the bubbles (*Idle island*) and the
card; the menu row and the card's **Open all** reveal the **Resources tool**
(`requestToolView(workspaceId, "resources")`).

**Resources card** (`ChatResourcesCard.tsx`, user-settled 2026-12 from the `resources-composer-card`
mockup). `useResourcesCard` owns whether the card is open and the highlighted column; the resource
bubbles and the latest divider's "N still running" chip (the kind with live work, subagents first) open
it, while ✓N reveals the Resources tool. The pure `resourcesCardPlacement` decides what it is, and the store's
`selectResourcesCardEdge` which edge of the chat pane it sits at (`card.edge`, the one value `ChatView`
places both slots by): `bottom` in oldest first, and in newest first the client-local **Background work
card** setting (`resourcesCardEdge`, Settings › Chat), `header` by default.
- Both forms are a **band across the whole chat pane** on the chat canvas — no radius, hairlines toward
  the transcript — like the pre-island Resources dock (user-settled 2026-12, round 5; *Superseded:* an
  elevated card as wide as the reading column, which read as a grey box on grey).
- **Floating** while opened and not docked: a popover band bounded by its own chat pane (`collisionBoundary`,
  so its height never spills over a neighbouring chat or panel; its rows scroll — review finding, 2026-12), opening up from the
  bottom edge (above the island in oldest first) or down from under the header (`FloatingResourcesCard`,
  rendered in the bottom wrapper or the header's). It closes when focus leaves — outside press, Esc, ×,
  Open all; Esc and × hand focus back to the opener — and opening focuses the highlighted column's first row.
  It also closes whenever it stops floating (it docks, resources become unavailable, or nothing runs and
  no server needs attention — the card would have no column), so it never reappears on
  its own when that ends.
- **Docked** while **pinned** and the chat has live work or an MCP server needing attention
  (`DockedResourcesCard`): at the bottom edge between the transcript and the message box, or first under
  the header, taking layout space instead of covering messages and capped
  at 40% of the chat height. When everything settles it leaves (bubbles, ✓N and the tool remain).
- **Nothing** while no work runs and no MCP server needs attention, pinned or not: every column would be
  empty (*Card* in [[submodule-web-chat-resources]]). *Superseded (2026-12):* a pinned card opened while idle
  floated.
- **Beside the tool** (user-settled 2026-12, `resources` mockup 3.5): the card and the Resources tool
  live independently — a bubble always opens the card and a pinned card stays docked while the tool shows;
  Open all still reveals the tool. *Superseded:* no card while the tool showed, the bubbles revealing the
  tool instead — the card is the glance next to the chat you type in, the tool the full list, and hiding
  one for the other made a bubble's behaviour depend on a pane elsewhere.
**Edge in newest first** (user-settled 2026-12, `resources-composer-card` mockup A/B): under the header
by default, since the card then opens next to the bubble that called it and mirrors with the rest of the
chrome; *At the bottom* frees the newest messages at the cost of "pressed here, appeared there". At the
bottom the bubbles stay in the header island, and with no message box below the bottom wrapper keeps the
8px gap the box would leave. The setting changes nothing in oldest first, so its row is always shown and
its description names newest first (*Rejected:* hiding it in oldest first — Settings has no dependent-row
pattern).
Pin is one client-local preference for every chat (`resourcesCardPinned`, user-settled), persisted by
`shell`'s `resourcesCardPinPreference` like the island switch, with no Settings row: the card's Pin is
its control. Pinning or unpinning moves focus to the Pin of the card's new placement. A card row's click
waits the shared double-click window (`DOUBLE_CLICK_SETTLE_MS`) before it opens the preview tab and a
double-click opens a kept tab instead: the tab replaces the chat — and the card — in their group, so an
immediate preview would swallow the double-click. That pending preview dies with the card: Esc, ×, Open
all, an outside press (at pointerdown — the popover only dismisses on the click), the card leaving or
unmounting all cancel it, so a dismissed card never opens a tab
later (review finding, 2026-12). `ChatResourcesCard` reads the chat's turns only while
the card is shown, for the per-server tallies (`mcpServerUsage`, one pass over the `mcpServerCalls`
attribution, keyed by server name in a null-prototype map read by own entries only — a server may be called
`constructor`). *Superseded (2026-12, user-settled):* the per-kind bubble cards with an Open Resources
footer and a Stop all confirmed by `ChatView`'s own `StopAllSubagentsDialog` — Stop all now lives only in
the Resources tool, which keeps its dialog.

**Resources tool.** A workbench tool ([[submodule-web-shell-layout]]) whose body, the lazy
`ResourcesRailPane` (`resources-pane`, keyed by chat), shows the roster of the chat the rail tools follow
(`selectRailPlanSessionId`: the chat of the attended center tab when it is a resource tab — read from
workspace attention, since a restored resource tab has no editor-cache entry — else the workspace's chat tab — so opening a
row never switches the pane to another chat). The pane owns the roster's per-kind expansion and its
selection, which follows the workspace's active center tab while that is one of this chat's resource
tabs (the same attention read) and otherwise stays on the last row picked; rows open resource tabs (click/`Enter` preview,
double-click keep), and its own `StopAllSubagentsDialog` returns focus to the roster. It never stops work
and covers nothing: the chat beside it stays usable. *Superseded (2026-12, user-settled):* the Resources
inspector over the transcript region, with its open/selected/expanded state in `ChatView`, the `inert`
transcript, the Escape veto for composer popups and the focus return to the `⋯` trigger — a tool beside
the chat and preview tabs replace it ([[submodule-web-chat-resources]] *Roster*).

Tool/command completion rendering remains in the conversation primitives, joined through tool/custom-message
names rather than imports of the capability packages. The resources view has a third list,
the session's MCP servers (`SessionResources.mcpServers`): `useChatResources` passes it only on an
MCP-capable protocol (older hosts omit the field; either way there is no list) and
extends the shared controls with `mcp.setSessionOverride` (Disable / Enable in this chat, applied at the
next idle reload) and `mcp.reconnect`, keyed `mcp:<name>` beside the stop actions. `ChatView` adds the
connected/starting servers to the Resources row's count without making it breathe, adds the MCP-attention
row (and the `⋯` trigger's dot) while a server needs sign-in, failed or awaits approval, and deep-links that row and
the rows' Sign in / Review / Edit to `openSettings(SettingsSection.Mcp)`. While the Resources pane shows a
chat with servers, and while an MCP resource tab is shown, each runs `watchMcpWorkspace`, restarted on
every connected generation so a reconnect gets a fresh bounded read: the host publishes no edge when a
server finishes connecting, and the `mcp.list` re-read is what makes it refresh status and push
`session.resourcesChanged`.
The divider's "still running" chip and the work bubbles keep counting work only; the MCP attention bubble
and the card's MCP column are the servers' share. No PID is shown — pi exposes
none — and there is no immediate per-server stop.

**MCP server detail.** A server's resource tab shows `McpServerDetail`, an integration component like
the subagent transcript pane, whose main content is this chat's call history with the server
(user-settled 2026-12, `resources-composer-card` mockup frame 7). A **summary** strip
(`mcp-calls-summary`: N calls in this chat · M failed · K of T tools used, `mcpCallsSummary`) leads it;
K counts distinct `mcp__*` tools by their wire name — a completed call's details may name the same tool
differently from the sanitized pi name of one without details — not the three resource tools, and T is the snapshot's tool count while
connected — unknown otherwise, so "of T" drops. Below it sit pi's last status line(s) for that server
with their time, read from the store's held `mcp.status` snapshot of this chat (fresh because the shown
tab watches the workspace), then the calls: newest first (the detail runs the chat's generation-aware
transcript sync, `useTranscriptSync`, itself, so a reconnect refreshes them even with the chat tab closed;
concurrent syncs of one session, generation and revision share a single read (`sharedSynchronizeTranscript`) —
review finding, 2026-12), one row per call on a shared column grid
(Time · Tool · Arguments · Result · Show in chat; under a 36rem tab the row reflows — time and tool on its
first line, arguments and result under the tool, Show in chat on a line of its own — so neither name nor
error shrinks to nothing) — a list of rows, not a `<table>`, because each row's
toggle expands it into the transcript's own `ToolRendererBody`, so the card is identical: like the subagent
transcript pane, the detail provides its own `ChatMediaContext` (host-backed images) and a chat-scoped
`ChatActions` carrying only the MCP actions (Full output, Sign in / Open settings), inert otherwise. Result is ✓,
✗ with the result's first text line (`mcpCallError`; an unexecuted call says Failed), or running.
**Show in chat** (`mcp-call-show-in-chat`) is `requestChatLocation` with the call's `toolCallId`, its
message index from `turnIdByMessageIndex` and the message text as the fallback anchor: the shell's
location reconciliation selects (or opens) the chat tab and the transcript reveals and flashes the call,
leaving a preview tab where it is. A chat that never called the server says so in one muted line; the
footer always says the calls come from this chat's transcript. The pure `mcpServerCalls` reads the chat's turns: an
`mcp__*` call belongs to its result's `details.server` (pi's unsanitized name). Without it — still
running, or thrown with `details: {}` — it belongs to the one snapshot server whose pi tool-name prefix
it carries (`mcp__<name with every non-word character as _>__`; a 64-character hash-shortened name
matches on its kept head). When several do (`a` and `a__b` both own `mcp__a__b__lookup`), the call is
ambiguous and listed under none until its details arrive: an omitted call beats a misattributed one.
Splitting the name at its first `__` lost `my-server`, and picking the longest prefix misattributed
`a`'s tools (review of #1331). The three resource tools belong to their `server`
argument, and a listing across every server belongs to none. It is the chat's own transcript only — not subagents' calls nor other chats' (user-settled,
2026-11). *Rejected:* a host-side per-server call log (a new contract for what the transcript already
records) and putting the status line on `McpServerResourceSummary` (the store already holds it while
the detail can show). pi's `mcp.log` and a state-change timeline are deferred.

The dependency edges are `ChatView`/`ChatResourcesCard`/`IslandBubbles`/`ResourcesRailPane`/`ResourceTab`/`useChatResources` → `resources`,
`store`, `transport`, `BackgroundResult` → `resources` (`ResultRow`, the run label as its `metaLead`),
`tools/subagent` (`runDetails` helpers) and `ModelEffortLabel`, `McpServerDetail`/`mcpServerCalls` →
`tools/mcp` (the pure `mcpResult` readers) and `ToolRendererBody`, `McpServerDetail` → `transport` (`hostUrl`, `mcp.readOutput`) and `store` (the
chat's turns, `mcp.status`, `requestChatLocation`), `mcpServerCalls` → `resources` (the
`McpUsage` type), `ChatResourcesCard` → `store`, `mcpServerCalls` and `resourceTabs`, `ResourceTab` → the transcript pane
and `McpServerDetail`, and `ChatResourcesCard`/`ResourcesRailPane` → `useResourcePreview`, the hover preview's
data: one open target at a time, read through `useCommandLog` (the command's output), its own
`subagent.getTranscript` poll reduced by the pure `subagentGlimpse` to the latest tool call and assistant
text, and `mcpServerCalls` over the chat's turns — nothing is read while no preview is open. The `resources`
child stays props-only and imports no sibling tool implementation; it receives the shared 30 s clock as a `now` prop. Command logs are fetched by the
integration hook and passed into its read-only view; the module never loads xterm.

**Resource tabs.** A resource's detail also opens as a center workbench tab of kind `resource`
(`{ sessionId, resource: command | subagent | mcp, resourceId }`, [[submodule-web-shell-layout]]):
`resourceTabs.ts` builds it (`resourceTab`, `openResourceTab(workspaceId, target, intent)` with content
focus) and `ResourceTab.tsx`'s `ResourceTabBody` renders it — `resources`' `ResourceDetailHeader` over
`CommandLogView` + `useCommandLog` (told whether the run was interrupted and whether the host keeps logs;
the log is read by the tab's command ID, and a command the loaded roster lacks — an older history page
after a reload — is headed by the summary that read returns, with Stop disabled until the roster holds it),
`SubagentTranscriptPane` even for a child the snapshot no longer holds, or `McpServerDetail` with
`watchMcpWorkspace` while shown — or an honest unavailable state. One click opens a **preview** (VS Code semantics: one per group,
replaced by the next, kept by a double-click); **Esc** inside a resource preview that nothing else
handled closes it and selects its chat tab first (`closeResourcePreview`, found by layout identity),
while a kept tab ignores Esc. The shell hydrates the tab's chat when it is not loaded, since the MCP call
history reads its turns: a kept tab whose chat tab was closed installs only the runtime (no chat tab, no
editor-cache entry, the chat stays in history), under the same connection and deletion checks.

The hook hydrates on mount/current welcome, subscribes to `session.resourcesChanged`, and coalesces
invalidations behind one in-flight read. Only the selected tab of a center group is mounted, so a
resource tab or another view must not depend on `ChatView`: every `useChatResources` consumer of one
scope shares **one** `startChatResourceSync` (`createChatResourceSyncs`, ref-counted, keyed by scope and
connection/welcome generation and protocol), started by the first consumer and disposed with the last;
control pending/error state stays per consumer. *Rejected:* a sync per consumer (double reads and
subscriptions). An invalidation during a read requires a fresh pass; a failed
read reschedules itself on the `detailPolling` transient backoff (capped, unbounded attempts) while the
view stays mounted on the same connection, and any success, push, manual Retry or unmount resets it;
without it one refused read (#974: a full replay namespace) left the last snapshot claiming "Working" until a
manual Retry. A permanent failure — `RESOURCE_UNAVAILABLE` (attach failed, worktree gone) or a snapshot for
another chat — stays visible with Retry but schedules nothing, since re-reading it every 5 s would re-attach
the session and spend the host's error-report budget for no recovery. [[submodule-web-store]] owns generation/revision-fenced snapshot installation and
failure handling, and `selectChatResourcesStaleness` names why a snapshot is not authoritative
(`disconnected` socket/old protocol, a retrying `refreshFailed`, a permanent `unavailable`, or an in-flight
`refreshing`).
Metadata remains current while the tool is closed; the header count is numeric only for an
authoritative snapshot and explicitly unknown otherwise. A welcome that proves the host predates the
capability closes the Stop-all confirmations and turns the pane into its needs-a-newer-host notice, while
an unknown protocol during reconnect merely makes them stale. Command output and subagent transcripts
refresh only while their resource tab is shown. The shared `detailPolling` loop handles command output and subagent transcript reads:
single-flight replacement snapshots, stopping on terminal/permanently unavailable results, and capped
transient backoff with visibly retryable failures. Resource controls keep pending/error state scoped
to their action and current connection; acknowledgement and detail-close focus semantics belong to
[[submodule-web-chat-resources]]. Older history is one more such control, `loadOlder(kind)` (keyed
`history:<kind>`, offered only by a host at `RESOURCE_HISTORY_PROTOCOL_VERSION` whose snapshot carries
`history`): it asks `session.resourceHistory` for the page before the oldest finished record the store
holds and hands it to the store, which keeps it only if it still continues that chain. No per-token
subagent progress or tool-result rewriting is needed for the header count.

`backgroundCommandCompletion` is a fold-breaking historical row and a round opener, recognized by the
contracts guard in both live reduction and hydration and carrying the message `timestamp`. Its row
(`BackgroundCommandResult`) renders the terminal summary and bounded output as escaped plain text, never
Markdown or live authority.
Unknown custom messages retain their existing behavior.

## Boundary

- **Public surface:** the registry API (`toolRegistry`, plus `ToolRendererBoundary` for any other render site of a registered renderer), the shared workspace-file target canonicalizer
  (`fileTargets`), and the renderers (incl. the presentational
  `Markdown` — GFM + code highlighting, no store/transport; the rendering is fixed but the **prose skin** is the
  caller's via an optional `className` — chat uses the compact bubble skin (`tr-prose-chat`),
  [[module-resource-renderers]]' document preview the document skin (`tr-prose-doc`) — the shell injects this
  component as the renderers' `ResourceHost.markdown`, so chat never imports the package. A skin names exactly one generated
  `tr-prose-*` system and then carries only spacing/measure/chrome — no size, weight, leading or
  tracking (see `styles/TYPOGRAPHY.md`); a caller may
  also **extend** the render with an optional `urlTransform`, extra `remarkPlugins`, and `components`, e.g.
  the file view's GitHub alert callouts), the view types
  (`types.ts`,
  incl. `ToolResultState` + `ExtUiDialogRequest`), and `ChatView` (a split chunk the shell workbench
  preloads on mount through `components/preloadedLazy` and mounts as the chat resource body;
  it wires `SkillsDialog` + the header Skills trigger, resolving the owning `projectId` from the store and
  reading the reload badge from the store selector `selectSkillsStale(state, workspaceId, sessionId)` —
  per-session and store-derived, so it survives the tab-switch remount; a successful reload calls
  `markSkillsSynced` to clear only this chat).
  **No `index.ts` barrel** — chat pulls the **highlight client**, so per the code-splitting exception imports stay
  **per-file**; the registry is importable from `chat/toolRegistry` **without** pulling it.
- **Allowed deps:** `contracts` (pi message/content-block types, **type-only**); the lifecycle-neutral
  `prompt` module; `keybindings` (the transcript, composer and history key constants its handlers compare); `store` + `transport`
  (**app-integration files only** — a renderer that takes props must never reach for either. Today that
  is `ChatView.tsx`, **`ChatTranscript.tsx`** (the churn-isolated transcript child — the Virtuoso list, scroll
  control, transcript sync, completion-ack, the extension-dialog reply, and the
  `ChatActions`/`InteractionStatesContext`/`PendingExtUiContext` providers),
  `chatPreferences.ts` (the client-local persistence adapter), **`continuations.ts`** (Continue in
  workspace's status reads, follow and routes — the shell mounts its `useContinuations`, `panels` calls
  its `requestContinuation`), plus the hooks and dialogs
  it composes: `useChatTodos.ts`, `useHistorySearch.ts`,
  `useModelCatalog.ts`, **`useChatResources.ts`** (the Resources hydration/control/log-read seam),
  **`IslandBubbles.tsx`** (the message box's background-work bubbles), **`ChatResourcesCard.tsx`** (the
  Resources card's state, placement and its MCP tallies from the chat's turns), **`useLiveActivity.ts`** (the
  island's live status and outcome flash), **`McpServerDetail.tsx`** /
  **`mcpServerCalls.ts`** (an MCP server's detail body and the chat's calls to it),
  **`useSessionStats.ts`** (generation/revision-fenced authoritative telemetry reads),
  **`compaction.ts`** (`compactChat`: the manual-compaction request and failure path `/compact` shares with
  `panels`' Context pane),
  **`useTranscriptSync.ts`** (successful-compaction + connection-generation canonical transcript
  reconciliation), `SkillsDialog.tsx`, **`useProjectTrustSummary.ts`** (the trust-summary read the Skills
  dialog shares with `panels/ProjectTrustNotice` and New Workspace; its pure derivation and copy live in the
  store-free `projectTrust.ts`), **`pullRequestCompletion.ts`** (`usePullRequestCompletion`: the pages,
  sizes, lookups and remembered filter behind a `/<command> <argument>` that takes a pull request — used by
  `ChatView` and `panels`' New Workspace prompt; its pure parsing lives in the store-free
  `pullRequestArguments.ts`), `TemplateEditorDialog.tsx`, **`RepeatHintSlot.tsx`** + **`useRepeatHint.ts`** +
  **`SkillEditorDialog.tsx`** / **`RuleEditorDialog.tsx`** (the repeat hint and its saves — see *Repeat hint*;
  `ChatView` and `panels`' New Workspace prompt mount the slot),
  `SubagentTranscriptPane.tsx`, **`ResourceTab.tsx`** + **`resourceTabs.ts`** (*Resource tabs*),
  **`ResourcesRailPane.tsx`** (the Resources tool's body, *Chat Resources*), **`useModelPreferences.ts`** (pinned / recents / default pair:
  the store read plus the `settings.update` writes every picker mount shares), and **`modelVisibility.ts`**
  (the hidden-models persistence seam `main.tsx` starts once: hydrates `store.hiddenModels` and writes it
  back through the stable client-preference adapter or host-qualified localStorage — the store itself
  touches no storage). `promptImages.tsx` is not an integration file: its one `store` import is the pure
  prompt-image draft model, and uploads reach it only through `Composer.onSubmit`. `useModelCatalog` is the shared
  models-catalog seam `panels/NewWorkspaceDialog` also imports per-file, so the two pickers cannot
  drift; on activation it **drops catalog authority synchronously** (a flag an earlier consumer set says
  nothing about the list this one inherited) and reads `model.list` only when the shared list is **empty** —
  a read per activation would hang a full host `runtime.refresh()` off every chat-tab switch, and the picker's
  Refresh row is the currency path. It reports **`fresh`** — read straight off the store's `modelsFresh`,
  because catalog authority belongs to the **shared list**, not to a consumer: true only for the installed
  result of an awaited forced refresh **the host reported `complete`** (its wait is capped, so an unsettled
  pass still answers — with a list to render, not a verdict), and dropped by the next `model.list` install
  from *any* consumer. `model.list` answers from *before* the
  detached refresh it triggers, so it is never a basis for concluding a model is gone);
  `react-markdown` / `remark-gfm` / code highlighting (via `lib/highlightCode`, also the composer's code
  token ranges through `highlightTokens`; a streaming fence
  shows its last highlight plus the newer text as plain until the worker catches up); `marked` (block lexing for
  `markdownBlocks` only, never for HTML rendering or the composer);
  `@tiptap/core` and `@tiptap/pm` (chat composer only); `katex` (composer formulas only, imported lazily,
  MathML output); `parse5` and `mdast-util-to-markdown` (explicit paste conversion only, in the
  `composerPaste.worker.ts` worker chunk); `mdast-util-from-markdown`,
  `micromark-extension-gfm` and `mdast-util-gfm` (positional GFM for composer source structure and Markdown only, the
  parser family `remark-gfm` already bundles); `@thinkrail/ext-visualize/web`
  (`Markdown` consumes `MermaidView`; `mermaid` stays lazy inside the extension);
  `@thinkrail/extension-api/web`; `react-virtuoso`; `@remixicon/react`; `@thinkrail/ui/*`;
  `components/useNow`; `lib`.
- **Forbidden:** value-importing any `pi` package; a **presentational** renderer importing
  `store`/`transport` (only the app-integration files enumerated above may — keep the renderers reusable).
- **`ChatView`** is the primary app-integration file: wires the transport calls and this session's
  shell-facing store reads (granular per-field selectors off `store.sessions[sessionId]`, plus
  `recentPrompts` and the plan glance derived through shallow-compared selectors) — together with
  **`useHistorySearch.ts`** (the Ctrl+R history-recall overlay's store/transport edge),
  **`useSessionStats.ts`** (the guarded read that keeps telemetry live), and
  **`TemplateEditorDialog.tsx`** (the shared template save form), the other shell integration points. Its
  churn-isolated child **`ChatTranscript`** is the second integration file: it owns the streaming runtime
  subscription (`store.sessions[sessionId]`), provides the `ChatActions` + `InteractionStates` contexts, builds the
  divider's deep links (`onOpenChange` → `requestChangesView`, `onOpenSpec` → `requestSpecView`; each
  receives the single path the user picked) plus its view switch (`onReveal` → the tool-reveal intent), the
  `isSpec` classifier from the store's `specsByWorkspace` snapshot (subscribed as the stored array — a
  stable ref — and memoized into a matcher, never a fresh Set inside the selector), and the guarded
  **`useTranscriptSync.ts`** authoritative read that converges an existing runtime. A
  **rejected** send (`prompt`/`steer`/`followUp`) lands in the chat via the store's `appendErrorTurn` —
  never swallowed and never given the settlement-only Try again affordance; *streaming* faults arrive as pi
  events instead. A send the transport refused as **`FRAME_TOO_LARGE`** never left the page, and one the
  host refused as **`WORKSPACE_REMOVING`** never reached the agent (a settled removal has the checkout
  staged; the error turn says so in the user's language), so their text and images also go back to the
  composer, to be trimmed, or resent once the removal is undone.

## Streaming model

The `store` folds pi events into pi-canonical turns **per session**: the in-flight assistant turn **is**
the latest `assistantMessageEvent.partial` snapshot (replaced each update — not hand-accumulated). A
message's true terminal is **`message_end`**: the reducer adopts the final message (it carries
`stopReason`, how renderers spot dead tool calls) and clears that message's `streaming` flag **there**.
`agent_end` is only an attempt boundary (for a tool-calling message it arrives after its tools ran, but
it can still precede auto-compaction/retry); `agent_settled` alone closes the automatic run, clears the
session loader, and adds one success/error marker through `insertRoundCloser` (`roundCloser.ts`, shared with
hydration): the marker goes before any trailing results that woke nobody (`delivery: "appended"`; for
transcripts without the marker, a stopped command or a user-aborted subagent). Such a result may be appended before or
after settlement depending on delivery timing; one rule on both paths keeps a round's closer and divider
ahead of it, so live and reloaded rows agree. A successful overflow `compaction_end` with
`willRetry: true` removes the superseded errored/truncated attempt, matching Pi's rebuilt context. Tool results are
indexed by `toolCallId` in `toolResults`; tool-response custom messages index into `toolResponses`
(never the turn list — the interactive tool's card is their rendering); `subagent-completion` custom messages
append a `subagentCompletion` turn with the message `timestamp` (the shared contracts guard narrows both,
on the live and read paths). The view re-derives rows each render
(`deriveRows` is pure; `ChatTranscript` memoizes it, then reuses unchanged row objects via `stabilizeRows`
kept in state) — stable row/step ids keep fold state across snapshots.

**One live indicator, always.** pi splits a run into several assistant messages, so the reducer sweeps
the per-message `streaming` flag on new-message start and the final `agent_settled` (at most one turn is
ever flagged). The session remains live across attempt-level `agent_end` events. The loader
is **one status on the composer** (`LiveActivity`, *Idle island*: the shared `RunningIcon` brand badge, decorative here, + a phase
label from the pure `streamStatus` deriver — `working` → `thinking` → `running-tool` → `writing`, plus `compacting` while the transcript's
trailing turn is a running compaction, `retrying` while a retry turn trails (the retry row's own
`chat.retry.*` words), `waiting-subagents` while a foreground `Agent` call has no result yet (a background one
reads as a running tool, and either reads `working` once its result is in), and `awaiting` while a
question waits for the user) — not a per-turn cursor — so it can't
duplicate and it fills the post-send gap. After the label, CLI-style brackets carry the live run's time —
`Running bash… (1m 25s)` — `text-subtle`, `tabular-nums`, `aria-hidden` so the ticking never
re-announces the live region. Token counts stay out of it: usage is what the host reports from pi,
never summed from message content here. The time is the running form of the divider's “Done in 1m 25s” and uses the same
parts: the nearest round opener (`liveRunStartMs` shares `turnDivider`'s opener lookup and its run boundary
with the tooltip's step count, `liveRoundToolCount`; an opener with
no timestamp shows no time rather than an older round's), the same ends — the opener message's
`timestamp`, which the host stamps once pi echoes the prompt (after any pre-prompt compaction; queued,
waking and hydrated openers are host-stamped too), read against the browser's clock, as the
divider reads it against the closer's browser-stamped `endedAt` — and `formatElapsed`, so the last
value runs into the divider's without a jump. Both are therefore off by any host–browser clock
difference (none on the desktop app, where both run on one machine); correcting that would take a
host-clock offset, not a rewritten opener timestamp, which `matchTurnReceipt` compares with host times. A run with no opener of its own — a TODO nudge or a late question answer, whose
trigger never becomes a turn — would otherwise inherit the closed round's prompt, so only an opener
at or after the runtime's `idleTurnCount` (the transcript length when the chat was last idle:
settled, or hydrated/reconciled while not streaming — a hydrated transcript has no success closers
to tell rounds apart) is the run's own; without one the run counts from `runStartedAt` (set on its
first `agent_start`, kept across retries, cleared on `agent_settled`). Only a chat first opened, or reconciled, in the middle of a run has no boundary; it
falls back to a round closer (a `system` turn with `endedAt`, or an `error` with a `failure`)
following the opener, so such a run without a prompt of its own can still read the previous
round's prompt until turn timing moves to host-recorded data.
Thinking, streaming, tool calls and retries all count, and only a new opener (a steer or the next
queued prompt) restarts it, as it starts a new divider round. The time shows from the first rounded
second and ticks exactly when that second changes (not on a free-running interval, which skips or
repeats a second). The counter is per chat because each chat derives its own run, and it
vanishes with the status when the run settles, is cancelled or fails. Outside the streaming window (a manual compact, or the
pre-prompt compaction pi runs inside `prompt()` before `agent_start`) the status is absent by design —
the running `CompactionNotice` row itself carries the spinner, so the beat is never dead air. The trailing Activity fold's live ticker is a *status* line (spinner,
like a running card header), not a second loader. `data-testid="stream-indicator"` + `data-phase` make
the lifecycle assertable.

## Get right

- Renderers are **theme-only via CSS-var token utilities** (no raw hex / inline `style`) — that's what
  lets the primitives wear any token theme, the key to reuse.
- Keep presentational components **props-driven** (not store-bound); only `ChatView`/`ChatTranscript` wire the app. This
  is the seam for extracting a standalone `packages/chat-ui` later.
- Keep this spec at **intent + boundary + invariants**; per-component behavior belongs in the
  components' jsdoc, per-tool detail in [tools/SPEC.md](tools/SPEC.md).
