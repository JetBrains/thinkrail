---
id: module-resource-renderers
type: module-design
status: active
title: "@thinkrail/resource-renderers — file and diff renderers, registry and review surfaces"
parent: architecture
depends-on: [module-contracts, module-locales, module-ui]
references: [submodule-web-panels, submodule-web-chat]
---

## Responsibility

Everything that turns a workspace resource into a viewable, reviewable surface: the engine-neutral resource
description and renderer registry, the twelve bundled file/diff renderers (code, markdown, binary, LFS,
image, SVG, CSV, JSON, notebook, PDF, HTML, interactive HTML) with their review composers, thread cards and region surfaces,
and the shared Monaco, Pierre and markdown-document machinery they run on. It is presentation: it owns no
content loading, review persistence, tabs or navigation — a host supplies those.

The package exists so one renderer stack serves every surface that shows a file: the web app's file and
diff panes, the file-comparison diff tab, and extension tool cards (visualize's file previews,
[[module-ext-visualize]]), so a renderer fix lands everywhere at once.

## Public surface

One barrel, `@thinkrail/resource-renderers` (`src/index.ts`):

- `MermaidView` for fenced diagrams and tool cards (below); the `mermaid` runtime loads on first render,
  never in the eager entry chunk;
- `ToolFileLink` and `Collapsible` delegate to chat's worktree gate and anchored fold through the host-only
  `ToolPresentationProvider`. Without a provider a path stays inert and output stays fully readable. The
  SDK exposes the components, not the provider or chat state;
- the registry contract — types, `registerResourceRenderer`, `resolveRenderers`, `describeResource`,
  `anchorLabel`, `isPlaceable`, `threadLabel`, `outdatedReason`, `rendererImplementationKey`, and the content
  rules every surface shares: `resourceContent(text, meta, url)` (no metadata yet is provisional text, a
  missing hash is an absent side, a binary side without a byte URL is absent), `diffResourceMeta(original,
  modified)` (a diff is described by its modified side unless that side is absent, and is text only when
  both present sides are) and `PENDING_TEXT_META` — plus `registerBundledResourceRenderers(options?)`
  (idempotent; the first call's options win). `BundledRendererOptions.interactiveHtml` lists the path globs
  whose HTML gets the Interactive candidate (below); the host passes them because only it knows where its
  agents write mockups.
  `diffRendererCapabilities` returns, from a path alone (before content loads), the capabilities of the
  diff renderer it would resolve to — inferring the text/binary split from the path's MIME so known image
  and PDF paths resolve to their layout-less renderers; MIME inference itself stays module-internal. A pane
  uses it to hide scope-wide layout, whitespace and line-wrap controls no file can use;
- the host seam — `ResourceHostProvider`, `ResourcePreferencesProvider`, `ResourceEnvironmentProvider`,
  `ResourceScopeProvider`, `useOptionalResourceHost`, `useResourceScope`, `useExtensionResourceHost`
  (the SDK's optional host view limited to `markdown`, `openFile` and `openComparison`) and the `ResourceHost`,
  `ResourcePreferences`, `ResourceScope`, `ResourceFileReviewProps`, `ResourceReviewSendProps`,
  `ResourceOpenInBrowserProps`,
  `ResourceMarkdown`, `ResourceCodeHost`, `ResourceCodeLanguage`, `ResourceMarkdownProps`,
  `MarkdownRehypePlugins` types;
- `canonicalWorkspacePath` — the package's copy of the app's workspace-relative path identity (`lib`'s
  `projectRelativePath`: POSIX separators, no `.` or empty segments, inner `..` resolved;
  `apps/web/src/panels/pathIdentity.test.ts` keeps the two equal); `describeResource` and `ResourcePreview`
  use it, so a `./`-prefixed tool path reads, refreshes and anchors review comments under the same path the
  host's fs events, the review store and an opened tab use;
- **`ResourcePreview`** — a self-loading file view, or with `before` (another file) a before/after diff of two
  workspace files, with the registry's toggle, the unplaced strip, review commenting and Send review, and
  caller slots (`leading`, `actions`, controlled `rendererId` / `layout`, an opaque `viewState` it tags
  with the renderer implementation that wrote it, so a renderer switch never restores another renderer's
  state and a caller needs no reset, and a `reveal` it forwards to the view renderer). Its `compact` flag (carried to the lazy views as
  `ResourceEnvironment.compact`, and reset by an explicit `compact={false}`) drops the renderer toggles,
  Send review, the HTML notice with its viewport presets and the Markdown outline — the chrome a small
  embedded frame cannot afford; the views themselves are unchanged, and a compact preview given neither
  `leading` nor `actions` draws no toolbar at all rather than an empty row. Header controls use
  `@thinkrail/ui/toolbar` for one Tab stop and arrow/Home/End navigation, including injected actions;
  text fields and portalled menus retain their native key handling. A host that owns ←/→ around a
  compact preview (the questionnaire's previews and compare panes) wraps it in `ToolbarRoving` `false`
  ([[module-ui]]), which keeps that toolbar plain, every control its own Tab stop; a context rather than
  a prop, so the SDK's mirrored preview props stay as they are. `reviewable={false}` skips the
  host's review surfaces — no commenting, no unplaced strip — for a surface whose purpose is looking, not
  reviewing (the questionnaire's compare overlay). `htmlViewport` (carried the same way as
  `ResourceEnvironment.htmlViewport`) fixes the preview width of every HTML view and diff beneath it and
  hides their own presets, for a caller that shows one width control for several frames — it renders
  **`HtmlViewportSwitch`** (typed by `HtmlViewport`), the same segments the notice uses. `frameFocus`
  (`FrameFocus`, carried the same way as `ResourceEnvironment.frameFocus`; also a `FramedResourcePreview`
  prop, never applied to its full-screen dialog) set to `"manual"` takes every HTML frame beneath it out of
  the Tab order (`tabIndex=-1`): a sandboxed frame keeps Tab and every key once entered, so a host that
  embeds one among its own controls (the questionnaire) enters it explicitly;
  `sideLabels` (`DiffSideLabels`, also `ResourceDiffProps.sideLabels`) names a diff's two sides where "Old" /
  "New" would mislead, as when two alternatives are compared: the visual diffs (HTML, image, SVG) use them
  for the 2-up headings and captions, the rest ignore them;
- **`FramedResourcePreview`** — `ResourcePreview` in a caller-sized frame with **Open in tab** (the file, or
  the comparison for a diff) and **Full screen** (a dialog with the full chrome, sharing renderer and view
  state; an `onFullscreen` handler replaces that dialog with the caller's own), with actions keyboard-reachable
  through the shared toolbar — the dialog restores `ToolbarRoving`, so its full chrome roves whatever the
  frame's host set; nothing without a host and a workspace scope. It is the one
  framed preview of visualize's file card and the questionnaire's previews ([[module-ext-visualize]],
  [[module-ext-ask-user-question]]) — lifted from visualize when the second consumer arrived;
- **`outputFileLabel(path)`** (`OutputFileLabel`: `{ name, type }`) and **`outputFileIcon(path)`** — how a
  published file reads in a list: a known type (MD, HTML, PDF, SVG, the common images, CSV, JSON) drops
  its extension, reads `_` as a space and names its type; anything else keeps its whole name and has no
  type (the caller shows "File", `resources.outputFile.type`). Here because both the Artifacts Outputs
  rows and the outputs extension's chat cards ([[module-ext-outputs]]) draw it;
- **`ResourceReveal`** and **`SOURCE_RENDERER_ID`** (`thinkrail/code`) — the open-at-a-line contract: a
  text view that receives `ResourceViewProps.reveal` (`{ line, column?, length?, tick }`) scrolls that line
  into view and marks it (the Pierre file view through its virtualizer's `revealLine`, retried over a few
  frames until the line is laid out, then `selectedLines`; the desktop Monaco view through
  `revealLineNow`, an immediate scroll on a fresh mount and later alike — a smooth scroll to a far line is
  cut short by the next layout — selecting `column`..`column + length`) and then reports the applied `tick`
  through `ResourceViewProps.onRevealHandled`, so a caller that keeps the reveal (a tab) can drop it and a
  remount restores the saved view state rather than the old hit; a caller repeats a reveal of the same line
  by bumping `tick`, and names the source renderer by id so a Markdown or HTML file opens at a line rather
  than as its rendered document. The rendered Markdown view honours `reveal` too, without a mark:
  it scrolls the block whose source-line stamp (`data-md-line-start`, frontmatter offset applied — both
  of its branches stamp) is the last one at or before `line` to the top — the first block when `line`
  precedes them all (a preamble hit on the blank line after the frontmatter), opening any closed
  `<details>` around it first — waiting for the document to
  render if it has not yet, and reports the tick through `onRevealHandled` like the code views, so a spec
  opens at a heading and a remount keeps the reading position; the other rich renderers ignore `reveal`,
  so a reveal through them is a plain open;
- the pieces every surface composes a renderer from, so a file tab, a diff tab, a Changes section and
  `ResourcePreview` run one sequence:
  - `useRendererSelection(resource, intent, rendererId)` — candidates for the environment's phone class, the
    selected renderer, its implementation key (renderer id + phone class) and the placed-thread state;
  - **`usePreloadResourceView()`** — a stable `(resource) => void` that resolves the view renderer for the
    environment's phone class, loads its implementation and runs the module's optional `warm`; it needs both
    providers;
  - the lazy `RendererView` mount (its `focusHome` makes the view its tab's focus home, *Reading keys*)
    and **`GuardedRendererDiff`**, the one diff mount: the expensive-diff notice
    (`diff-too-large` / **Show diff anyway**, per mount, with a caller action slot) until opted in, then the
    lazy diff renderer, virtualized above `VIRTUALIZED_DIFF_LINES` of the caller's `lineCount`
    (`surfaceLineCount`);
  - **`RendererToggles`** — the renderer candidate segments, plus Split/Inline when the caller passes a diff
    `layout`, the renderer supports layout and the viewport is not phone-class (one rule, so a phone never
    shows a layout the diff refuses and a single-file view never shows diff layout);
  - **`DiffWrapToggle`** — the shared, labelled **Wrap lines** pressed-state button for source-diff
    toolbars; it reads and updates the client reading preference through `ResourcePreferencesProvider`;
  - `UnplacedReviewStrip`, `ReviewThreadCard`, `ReviewDraftContext`/`ReviewDraftPersistence`,
    `createAskAgentRequest`, and `focusReviewCard` (a card's keyboard landing, for the app's own reveals);
- **`FRAME_INPUT_EVENT`** and **`FrameInputDetail`** — the event an interactive HTML frame dispatches for
  its document's trusted wheel and scroll-key input (*Input provenance for the embedding page*);
- **`REVIEW_SURFACE_COMMANDS`** and **`REVIEW_SURFACE_SCOPE`** (`review.surface`) — the review surfaces'
  rebindable local keys (*Keyboard review surfaces*), which the app adds to its resolved local key sets;
- `useScrollViewState` — the one scroll view-state hook (restores a saved offset once the content is tall
  enough, gives way to user input, reports the offset on detach, and adopts a newer saved offset — one a
  sibling instance of the same slot reported on its detach, as the Changes review's Stacked handoff does —
  while its own scroller is still where it was restored to) and `viewStateScrollTop`, its validating
  reader of a reported/saved offset; renderers use them, and so does the web app's Files panel
  (`RememberedScrollArea`), so app and renderers keep one restore rule.

Renderer implementations are never exported; they stay behind each registration's dynamic
`loadView`/`loadDiff`, and the large-diff estimate, the notice and the lazy diff mount stay behind
`GuardedRendererDiff`. The barrel's eager weight is registration metadata plus those pane-side pieces, which
the app's review panes and the chat's visualize card load eagerly anyway (the visualize card added about
20 KiB to the web entry graph, measured with a production build).

## Host seam

A host wraps renderers in `ResourceHostProvider` with one static `ResourceHost` value:

- `markdown` — the component that renders markdown (`ResourceMarkdownProps`); the document preview, rendered
  diff and notebook cells pass their plugins and components through it.
- `code` — the code-highlighting host (the `languages` catalog, `languageId` canonicalization, `editorTheme`
  with Monaco rules and colors from CSS variables, and `pierreTheme`). Monaco is page-global: the first preload `warm` or
  `MonacoEditor` initializes it from its host's `code` once (`ensureMonaco`, synchronous after the Monaco
  chunk loads), and every later editor reuses that setup. `ensureMonaco` owns the one page-lifetime theme
  watch, so a swap between a preload and the first editor still re-themes, and N open editors cost one
  refresh per swap. The Pierre tokenizer loads on the first model of a registered language, never on a preload.
- `bytesUrl(workspaceId, path, oid?)` — the host byte route for images, PDFs and relative markdown assets.
- `openFile(workspaceId, path, { keep? })` and `openComparison(workspaceId, before, path)` — navigation for
  relative document links (preview) and explicit Open-in-tab actions (keep).
- `readFile(workspaceId, path)` and `subscribeFileChanges(workspaceId, onChange)` — `ResourcePreview`'s
  content and live refresh (`null` paths mean "anything may have changed": a truncated batch or a new
  connection, whose missed pushes are never replayed). A read may come back without `meta` from a host that
  predates resource metadata; the preview shows it as provisional text, exactly as the file and diff panes do.
- `FileReview` (a render-prop component: `{ workspaceId, path, kind, sessionId?, children(review) }`, where
  `review` is `undefined` when the host keeps no review for that file — no threads, no commenting, and the
  preview renders without both) and
  `ReviewSend` — the host's review surface and Send review control; the optional session routes sends. The
  seam is a component, not a hook on the host object: passing hooks around as values breaks React's rules and
  made the React Compiler bail out of the preview; a before/after nests two `FileReview`s.
- `OpenInBrowser?` (`ResourceOpenInBrowserProps`: `{ workspaceId, path }`) — the host's "Open in browser"
  control, a component for the same reason as `ReviewSend`; `ResourcePreview`'s toolbar renders it for a
  single file (never a before/after) just before the caller's `actions`, so every framed preview, compare
  pane and palette preview gets it. The host decides which files qualify and whether its own host can serve
  them (ThinkRail: HTML/XHTML, from `BROWSER_VIEW_PROTOCOL_VERSION`), and how to open them.
- `FileActions?` (the same `{ workspaceId, path }` props) — the binary viewer's host actions, rendered before
  its **Download a copy** link. ThinkRail renders **Open externally** (`fs.openExternally`, the host's default
  application, in place) and the platform-named OS reveal (`fs.reveal`), each hidden from a host that predates
  it. Both act on the host's desktop, which a remote browser does not see, so the download stays.
Build the value once (the app does at module scope). Its functions are memo inputs: `documentComponents`
defines its link and image components per call, so a new `bytesUrl`/`openFile` identity would remount every
link and image in open previews and notebook cells. The reader's line-width preference
(`fileLineWidth` / `fileLineWidthBounded`) arrives separately through `ResourcePreferencesProvider`;
`MonacoEditor` reads those fields. The Markdown preview reads the outline's `markdownOutlineVisible`
(`null` until the reader chooses) / `setMarkdownOutlineVisible` and `markdownOutlineSide` from the same
value; the host persists them. Source diffs and `DiffWrapToggle` read `diffWrapLines` /
`setDiffWrapLines` from that value: false by default, remembered by the host client, independent of ordinary
file line-width settings. Toggling it keeps the reader's place: a non-virtualized source diff remembers its
first visible line (by Pierre's `data-line-index`, searched in every code column and kept with its column, so
an insertion in Split anchors on its own row rather than the next left-side context) while its scroll owner
scrolls — the diff itself when it scrolls, else the nearest scrolling ancestor such as the stacked review's
list, where only the section crossing the list's top edge anchors — and scrolls that line back to the same
offset once the new layout has settled. It waits until the diff's height has held for two frames (a
virtualized list measures the grown item asynchronously, and a scroll written before that is clamped to the
stale height) and corrects for up to 30 frames until the line holds still, stopping at the first wheel,
touch, pointer or key on the owner; a virtualized diff relies on Pierre's own scroll fix. A preference object identity change re-renders the consumers. The phone class arrives the same way
through `ResourceEnvironmentProvider` (the registry's `ResourceEnvironment`, `{ mobile }`); only
`ResourcePreview` reads it — panes resolve with their own viewport reading — so a viewport flip re-renders
only the previews that must re-resolve their renderer. A subtree that belongs to one workspace and chat
sets `ResourceScopeProvider` (`{ workspaceId, sessionId? }`, read with `useResourceScope`; the web chat wraps
its transcript list): `ResourcePreview` falls back to its workspace when no `workspaceId` prop is given and
routes review sends to its session. The scope is its own context rather than a host field because a host
spread per chat made every preview's reads and subscriptions restart whenever the chat's actions changed.
`ResourcePreview` depends only on the host's stable `readFile` / `subscribeFileChanges` / `bytesUrl`; its
reads are **single-flight** per file: change events during a read fold into one follow-up read sent after
it settles, like the web panels' live reads, because a stalled host otherwise collected one `fs.readFile`
per event until the transport's replay cap refused every request. It applies reads in the order it issued
them (a newer change event never discards the read in flight, so a burst of events cannot starve the first
load), keeps the loaded file when a re-read returns the same hash —
as the same state object, like a re-read that fails the same way, so React bails out instead of scheduling
a render that would interrupt an unfinished mount below it, such as a large diff's — and keeps the last
good content when a re-read fails, like a file tab, but marked stale: the failure is named above it
(`resource-preview-stale`: `Couldn't refresh <path>: <reason>`), so a moved or deleted file never silently
passes for current. The rendered markdown diff renders both
sides with `renderToStaticMarkup`, outside the React tree, so it reads the markdown component and links in its
own render and passes them to `MarkdownDocument` explicitly — a context read inside a static render would throw
(found by the Changes/rendered-diff e2e during extraction).

`ResourceRenderer.loadView(environment)` receives the same `ResourceEnvironment` (`{ mobile }`) used for
resolution, so the code renderer picks Pierre `File` on phone-class viewports and Monaco otherwise without
reading a viewport global. The loaded module (`ResourceViewModule`, exported from the root) may export
`warm(host)`; a preload calls it after every request, one task after the module resolves, so
the chunk's evaluation and the warm are separate long tasks. It must be cheap and idempotent. Monaco's
`warm` runs `ensureMonaco`; the highlighter loads when the first model opens. `usePreloadResourceView` preloads only a
renderer whose `capabilities.preload` is set, which only the code view sets: a host warming every row it
hovers would otherwise load the PDF, notebook or CSV chunk of the row's top candidate.
Once the chunk has loaded, a Monaco mount is
synchronous: no library loader or boot promise stands between the view's commit and the editor.

**One loaded implementation per key, chosen once.** `rendererMount` keeps one component map and the
in-flight load per implementation key (renderer id + phone class), shared by preloads and mounts.
`RendererView` derives that key itself from its `renderer` and `mobile` props, so a mount and a preload
cannot disagree on it. React
`lazy` suspends on its first render even when its promise already resolved, and a shown fallback holds for
at least 300 ms. So a finished load stores the module's component under its key, unless a mount already
stored a `lazy` there, and the first `RendererView` without a stored component stores a `lazy` that reuses
the in-flight load. That choice is stored once and never switched: a lazy and a direct component are
different types, and swapping them would remount a live editor. A lazy made while a load was in flight is
resolved for every later mount, so it does not suspend again. A failed preload, in the load or in `warm`,
logs a warning instead of rejecting. A failed load is forgotten so the next load retries it. A `lazy` that a
mount stored while the load was in flight stays stored and failed, so every re-render of that mount throws
to the pane's error boundary instead of making a fresh `lazy`. React retries a failed render, and an engine
that refetches failed module imports (Chromium 156+) would otherwise loop on the chunk request. The next
load, such as a hover or idle preload, replaces the failed `lazy` with the loaded component.

**Review-draft scratch is read per slot.** A pane that keeps transient authoring across remounts provides
`ReviewDraftContext` with a `ReviewDraftPersistence` (`rendererId`, `read(key)`, `subscribe`, `update(key,
change)`) that stays stable for the section's lifetime; without it every slot is local state.
`useReviewDraftState` reads one slot through `useSyncExternalStore`, so a write re-renders only that slot's
readers, not the renderer surface around them. A composer's text has its own slot next to its selection: the surface
subscribes to the selection, and only `ReviewComposer` subscribes to the text, so a keystroke re-renders the
composer alone instead of the surface and every annotation slot Pierre re-renders with it
(`e2e/perf/changesComposerIsolation.perf.ts` pins this). Text writes land only while the selection that owns
them is current; a new selection, a close or a stamp refresh retires the text; reopening the same selection
keeps it.

## Shared diagrams

`MermaidView` keeps the diagram's natural size — `useMaxWidth: false` for every diagram kind in
mermaid's default config, scaled down to the available width by CSS — so a content-width parent can size to
it; with mermaid's default (`width="100%"`) a diagram has no intrinsic width and never grows. Its inline
viewport caps that natural height at `min(60vh, 480px)`: small drawings keep their natural height. The
shared `PanZoomView` transforms only the outer SVG for inline zoom, leaving its unzoomed layout height
alone, so zoom never grows the viewport or shifts the prose below it. Only a clipped (or already zoomed)
drawing gets a compact toolbar below it, owning zoom/reset and the fullscreen action without covering
diagram labels; a drawing that fits keeps the single corner fullscreen button and stays selectable, with no
grab cursor. Hidden content below the viewport fades out at its bottom edge until the pan reaches the end,
so a clipped drawing never reads as finished. Mouse drag pans the clipped viewport within the rendered
SVG's bounds, clamping the current pan after zoom or a viewport/drawing resize so zooming out cannot leave
a blank canvas. CSS owns the viewport height; measurement only bounds pan and decides the toolbar and
fade. SVG links and their descendants keep native activation in both inline and fullscreen views;
pressing them never starts a pan or captures the pointer. Ordinary wheel and touch scrolling continue
on the surrounding page, and inline the diagram claims neither modifier-wheel zoom nor WebKit pinch:
those stay with the page (desktop page zoom, iOS pinch) and belong to the diagram only in fullscreen.
The fullscreen canvas retains its own scrollable pan/zoom state and available width. All callers
(Markdown fences, diagram and comparison cards) use this same inline behavior, without an app-level
setting. It derives
mermaid's strict-mode theme from the host's CSS variables and re-renders after a
completed `data-theme` swap, or after a font settings change that moves the code family (resolved from
`.tr-code-block` through `@thinkrail/ui/fonts`' `watchFont`, re-rendered once that face has loaded) or a
change to the custom face set, which can change a family's metrics without its name; weight-only changes do
not re-render, and only the latest render applies. Every render, the first included, waits for the code face
to load, so a cold custom font never leaves labels sized for the fallback. It pins `look: "classic"` and `layout: "dagre"`: mermaid 12's defaults add node glow
shadows and orthogonal edges, which clash with the app's flat surfaces, and re-lay out existing diagrams. It supports a caller-supplied loading fallback, a fullscreen Dialog, and
pan/zoom controls. The fullscreen canvas owns modifier-wheel zoom and WebKit gesture pinch from its
local gesture-start baseline so desktop page zoom does not claim the gesture. Renderer failure shows
the error and a plain source block matching the app CodeBlock's unhighlighted branch; it never imports
the app's chat highlighter. Pan/zoom gestures and math retain focused unit coverage.

## Decisions

- **Markdown is injected, not imported.** The app's `chat/Markdown` draws diagrams through this package's
  `MermaidView`. Other renderers receive Markdown through the host so neither chat nor a particular extension
  is a dependency. Tests render through a test-only react-markdown + GFM helper.
- **Host values are plain and static.** The extraction first resolved markdown and code through lazy loaders
  read with `use`, to keep chat's markdown and the language catalog out of the entry graph. Both were already in
  it — chat imports its markdown statically, and that pulls `lib/codeLanguages` — so the
  loaders deferred nothing (rolldown reported the markdown import as ineffective) while costing a suspended
  render on first mount and a loader-identity contract a host could break. Plain values removed both, and the
  web eager graph shrank by about 1.5 kB. Preferences got their own context for the same reason the values are
  static: a host value that changes re-renders every renderer that reads it.
- **Small helpers moved with their only consumer or became primitives.** `stripFrontmatter`, `threadLabel`
  and `outdatedReason` live here; `ToggleSegment` and the one loading placeholder (`SkeletonRows` /
  `LoadingRegion`) became `@thinkrail/ui/toggle-segment` and `@thinkrail/ui/skeleton` because the app uses
  them too. `describeResource` and `ResourcePreview` canonicalize paths through the package's own
  `canonicalWorkspacePath`, because the package cannot import the app's `lib`.
- **Monaco runs its vendored DOMPurify.** `monaco-editor` sanitizes hovers and rendered markdown with its own
  copy under `esm/vs/base/browser/dompurify`, so only a Monaco upgrade changes the sanitizer that runs; the
  `dompurify` it declares is never imported. The vendored copy predates several DOMPurify advisories. The
  exposure is accepted: this read-only reader has no language services, hover providers or decoration
  hover messages, so hover markdown is Monaco's own, and it calls DOMPurify with hooks and
  `RETURN_DOM_FRAGMENT`, never `IN_PLACE` or `SAFE_FOR_TEMPLATES`.
  Monaco 0.57 vendors 3.4.15. The root `overrides.dompurify` pin only keeps the declared copy on Mermaid's
  patched version (Mermaid does import it); it is not a Monaco fix. Re-check the vendored banner on every
  Monaco upgrade.

## Boundary

- **Allowed deps:** `@thinkrail/contracts` (types), `@thinkrail/locales` (the `MessageKey` type and
  `./react` for its UI strings — `useT`, `<T>`, `localeOf`), `@thinkrail/ui` primitives (`./local-keys` for the review surfaces' rebindable keys), React, and the renderer
  engines (`mermaid`, `monaco-editor`, `@pierre/diffs`, `@pierre/highlights`, `pdfjs-dist`,
  `react-markdown`, `rehype-raw`, `rehype-sanitize`, `diff`, `jsondiffpatch`, `react-virtuoso`,
  `node-htmldiff`).
- **Forbidden:** the web app (store, transport, panels, chat, shell, lib, themes), extensions, the server, and
  pi packages. `scripts/check-module-boundaries.ts` enforces it.
- UI text follows [[architecture]] Decision 23: renderer chrome renders through `useT()`'s translator
  (`viewer.*` keys and existing `visualize.*` diagram strings) and `check:i18n` scans `packages/resource-renderers/src` like the app. A renderer's
  `labelKey` is a catalog key, never translated text: registration happens once at module load, so the
  view-toggle, candidate pickers and unplaced strip translate it at render with their own translator.
- Styling follows the app's token rules: the Tailwind `@source`, the colour/spacing/typography guards and the
  React Compiler census all scan `packages/resource-renderers/src`.

## Registry and review-surface contract

Own the engine-neutral resource description, renderer registry, and review-surface contract used by file
and diff panes. Selection is metadata-driven: matching renderers are filtered by intent and phone support,
ranked, and followed by the required text or byte fallback. MIME matching uses the same extension-derived
fallback as resource description when host MIME metadata is absent. The resulting ordered list is both
dispatch policy and the pane's view-toggle grammar. Renderer capabilities also state whether the selected
surface supports copying its modified source, split/unified layout, ignore-whitespace recomputation, and
optional `lineWrap` for source-diff wrapping; the
pane exposes only those applicable controls. `preload` marks a view worth loading before its first mount
(only the code view sets it). `boundedDiff: "always"` marks a diff renderer that manages its
own viewport (virtualized table, paged PDF, sandboxed HTML frame) and therefore needs a bounded height;
`"large"` marks one that lays out naturally but virtualizes once bounded, so a host bounds it when the diff
is large; a host passes `virtualize` only for a diff large enough to need it. Every other diff lays out at its natural height, which is what lets the continuous Changes review stack sections
in one scroll. `HunkActions.triage` is optional: a surface that tracks kept hunks supplies the kept keys,
a setter, and a sink for the renderer's hunk content keys; a renderer without it shows no Keep control.

Renderers speak the web shell's focus-recovery markup ([[module-web]], *Get right*) without importing it: a
Pierre diff's scroller is the `hunks:<path>` list and each hunk toolbar a row keyed by its content key
(`data-block-id` carries `changeBlockId`), with Revert as its primary, so a reverted hunk hands focus to the
next one. A saved draft's textarea grows to its content and re-grows when its available width changes
(a narrower line width re-wraps the draft), ignoring height-only resizes. A review focus always scrolls
the revealed thread card (or notebook cell) into view; it moves
keyboard focus to the card's first control only when `SurfaceReview.focus.moveFocus` asks — **Show in file**
and the review's keyboard jumps do, a guide's Prev / Next button does not, so its next Enter advances the
guide instead of sending the draft. Every renderer goes through `support/revealFocus.ts`'s
`revealReviewCard`, whose `focusReviewCard` lands on the card's `data-focus-row-primary` — a draft's text,
caret at its end — or on a sent card itself (`tabIndex=-1`), never on Send: the next Enter after
**Show in file** used to send the draft. A container that holds no card falls back to
`@thinkrail/ui/focus`'s `focusFirstControl`. Monaco, whose cards mount in view zones after the line
reveal, polls a bounded number of frames for the card. Each card is a `data-focus-row` (its comment id);
in a Pierre diff its list is the scroller's `hunks:<path>`, so recovery stays inside the file.

`ResourceContent` keeps text, retrievable bytes, and an absent diff side distinct. In particular, absence
is never represented by a byte payload without a URL. `SurfaceReview` carries authoritative anchors; a
renderer only projects selectors into geometry. `isPlaceable` answers whether at least one positioned
selector has a geometry the renderer advertises for the requested view or diff intent, while `anchorLabel`
is the shared compact reference. `ResourceDiffProps.originalResource` describes the original side when it is
a different file (a file comparison); renderers that resolve relative assets or links from the document
path — the rendered markdown diff — use it for the original side, and the visual diffs title that side with
it; absent, both sides share `resource`. A diff renderer may report the thread ids it actually placed through
`ResourceViewProps.onPlacedThreadIds` or `ResourceDiffProps.onPlacedThreadIds`; the pane treats
capability-matching ids omitted from that set as unplaced too, covering renderer-local geometry such as a
removed JSON pointer, deleted table cell, or collapsed context. A virtualized paged renderer reports against
known page-count geometry rather than transient canvas residency, so releasing an off-screen page does not
make its thread unplaced. A renderer with no anchor capability for its intent may ignore its review prop; the
pane keeps those threads in its unplaced strip instead.

`HunkActions` is the mutation boundary between a diff engine and its pane. A renderer reports only the
engine-neutral original/modified `LineSpan` pair it computed: `revert` applies that one block,
`revertFile` applies the file target, and `askAgent` returns the `AnchorDraft` plus initial composer text
that the renderer places on the modified side. `agentWorking` is presentation-only and never disables the
CAS-protected actions. The pane owns wire calls, scope and expectation hashes, undo receipts, stale-view
refresh, and error UI. An immutable scope omits `hunkActions`; renderers must then omit every mutation
control rather than emulate one.

Registration owns no content or tab state. Panes own transport URLs, review integration, selected renderer,
and opaque per-tab view state. `anchorLabel` prefers a structural locator over its mandatory text fallback:
`table-cell` is `R<row>C<column>`, `json-pointer` is the pointer itself, and unknown schemes retain
`<scheme> <ref>`; `ipynb-cell` is `cell <n>` for legacy `index:<zero-based>` refs and `cell <id>` for
stable ids, with an optional renderer-supplied id-to-ordinal map producing the local `cell <ordinal>` label.
Paged regions are `p<page> region`; unpaged regions, lines, and files keep their existing forms. Registration
carries only dispatch, geometry, viewport, and concrete diff-control capabilities; it has no unenforced
provenance or execution-policy metadata. Sandboxing belongs to each renderer implementation.

**Wide rewrites wait behind a notice.** Source diffs run on the main thread, and that cost tracks the number
of changed lines, not the file size: a 10 MB all-added file diffs in ~0.1 s while ~10k changed lines take over
20 s. Before mounting a diff renderer, `GuardedRendererDiff` estimates the changed lines (`largeDiff`: the
linear multiset difference of the two sides' lines). Above `LARGE_DIFF_CHANGED_LINES` (2000, about a second of
diffing), or when an order-sensitive check cannot finish within 50 ms / 2000 edits, it shows `diff-too-large`
with **Show diff anyway** (per mount) and the caller's actions. A one-sided diff (added or deleted file) is
never guarded: it costs no diffing. The bounded check closes the multiset estimate's blind spot for reordered
lines. The notice says "This diff is too expensive to show automatically" without a line count; the guard
answers only whether automatic rendering should wait. Every diff surface mounts through it, so the app's diff
tabs and Changes sections, comparison tabs and chat cards cannot disagree.
The first diff of a page mounts through a Suspense retry (the lazy renderer), which React renders
interruptibly and never expires: any unrelated update during it (a watcher nudge, a file re-read) discards the
unfinished mount with its `useMemo` results, and recomputing per restart kept a Show-anyway diff on a skeleton
for as long as the workspace kept changing. `PierreDiff` therefore takes its parse and change blocks from a
content-keyed module cache (`diffCache`) that a restarted render reuses, and computes change blocks only for a
surface with hunk actions, so a read-only preview diffs once. Each of its two tables (parses, change blocks;
they hold the same texts) is bounded by the text its entries retain — 4 Mi characters across both sides,
about twenty full rewrites at the notice threshold (2000 changed lines of ~100 characters) — and by 64
entries, more than one render of a Changes viewport mounts, so releasing every section at once cannot cycle
it; the newest entry always stays however large, so an opted-in giant diff survives its own restarts. The
trade-off: being module-level, it keeps up to that text (or the one larger newest diff) plus Pierre's parse
of it alive after its surfaces unmount, and surfaces that together exceed the budget within one render
recompute on every restart.


## Bundled renderers

Bundled candidates are registered once by `registerBundledResourceRenderers()`: `thinkrail/code` renders
every source diff with Pierre `FileDiff` and supports copy, layout, whitespace, and line-wrap controls;
`thinkrail/markdown` supplies `RenderedDiff`, and `thinkrail/binary` reports both sides' byte sizes. Rich
renderers omit those controls, except CSV, JSON, and notebook diffs support modified-source copy.
`thinkrail/lfs` claims the host's `application/vnd.git-lfs` text (a file that *is* a Git LFS pointer,
whatever its extension) above the code renderer and shows a card — "Stored in Git LFS", size, object id,
`git lfs pull` hint — in the view and one card per side in the diff, because three lines of pointer
protocol in a Monaco editor explain nothing about why a `.png` has no image; Source stays one toggle
away, and the renderer places no anchors, so a pointer's threads live in the unplaced strip.
`RenderedDiff` keeps its worker-isolated htmldiff merge,
loading/error states, and token styling (a text change keeps the previous merge on screen until the next one
arrives, so a live refresh neither flashes the loading placeholder nor remounts the document; finished
merges live in a module-level LRU (`renderedDiffMerges`) keyed by a hash and the lengths of both rendered
sides and bounded like `diffCache` — 16 entries and 4 Mi retained characters — so a remount of an unchanged
diff renders synchronously without the placeholder or a replayed reveal fade, and a cache hit becomes the
mounted document that the next text change keeps on screen), but advertises no diff anchors: both sides' threads stay in the
pane's unplaced strip, **Show in Source** selects the code renderer, and diff authoring is available only
in Source. It is selected by registry match rather than a path branch in the pane. Scopes whose modified
side is historical receive no review surface or mutation actions.
When a review surface is available but the selected renderer has no anchors for the current intent,
the unplaced strip explains how to start a comment and offers a renderer with anchor support, even
before the first thread exists. The action uses the same renderer selection as **Show in Source**;
supported previews and historical scopes do not show this fallback.


**The rendered diff focuses on its changes the way Pierre does.** The merged document is parsed once
and a prose-root block is *changed* when it is or contains `ins`, `del`, or a `[data-diff-node]`
element, **or** when its exact rendered HTML differs from the before unit it aligns with
(`changedUnits`). Alignment is positional: the before and merged unit sequences (blocks, then each
list's items) are matched one-to-one by an LCS over their attribute-stripped HTML (`shapeKey`), so an
identical twin elsewhere in the document cannot vouch for a block, swapping `open` between two
otherwise identical `<details>` flags both, and a unit with no aligned counterpart stays visible. The
second clause exists because htmldiff keys ordinary tags by tag name alone and emits the *after*
tokens for equal runs: a ticked task checkbox, `<details>` → `<details open>`, a list's `start`, or
an image's `alt` never earn a mark, so without it they would collapse as "unchanged" and the empty
notice would claim an identical preview. Such a block is kept visible in its after state (unmarked,
since the merge has nothing to highlight). Runs of unchanged
blocks collapse with git hunk semantics (`renderedDiffFocus.focusSegments`):
`FOCUS_CONTEXT_BLOCKS` (2) blocks stay visible on each side of a change, a leading or trailing run keeps
context only on the side that touches one, and a run of a single block is never hidden, because an
expander that replaces one paragraph saves nothing and costs a click. The same rule applies one level
down to the items of a changed `ul`/`ol` when at least one item changed — a markdown spec routinely
carries a thirty-bullet list with one edited bullet — while a list whose only difference is its own
attributes, and tables, quotes, and nested lists, render whole; ordered items keep their number
(`start` and an explicit `value` are read with HTML's integer-parsing rules, so the invalid values
React leaves in the DOM — `start=""`, `value=""` — fall back to `1` / the running count exactly as
the browser does; a `value` wins, the rest count on) so hiding items never renumbers the rest.
Each hidden run is one `rendered-diff-collapsed` button naming the count and, for block runs, the last
heading it hides (the section the visible content below it belongs to — the analogue of Pierre's
line-info separators).
Clicking expands the run in place, one-way; expansion is component-local and positional, so a live
refresh keeps an expansion whose run still starts at the same position and resets the rest. Nothing
offers the whole merged document at once: Source and the file preview already do. A merge in which no
block changed — front matter is stripped before rendering, and whitespace or HTML comments don't
render — shows the `rendered-diff-empty` notice pointing at Source and collapses the document to a
single expander rather than presenting an unmarked full document as a diff. Visible blocks are
re-created from the parsed elements (tag, attributes, `innerHTML`), never wrapped, so the DOM the
prose styles target is unchanged; the boolean attributes the sanitizer lets through (`details[open]`, a
standalone checkbox's `checked`/`disabled`) are mapped to `true` because React drops an empty-string
boolean.

`thinkrail/image` renders host-backed byte URLs with fit, natural-size, button/wheel zoom, intrinsic
dimensions, and byte size, always on the `.media-backdrop` transparency checkerboard (the view's image
and both diff frames; the difference blend keeps a flat canvas so the checker cannot leak into the
subtraction), because on a solid dark canvas a dark logo on a transparent PNG is indistinguishable from
an image that failed to load. A drag over the rendered intrinsic box produces one normalized `region`
selector; placed threads project that selector back to outlined rectangles and numbered markers, with
cards below the image. The same selector has a keyboard path (*Keyboard review surfaces*). Its diff defaults to 2-up and also offers swipe, onion-skin, and difference-blend
modes. Two-up anchors directly to the side drawn on; overlaid modes expose the active old/new anchor space
explicitly, so base and worktree coordinates are never translated. An absent side is a labelled empty
frame. Image zoom, rendered intrinsic aspect bounds, region rectangles, swipe clipping/divider position,
and onion opacity are measured geometry and therefore the bounded exception to the no-inline-style rule:
those values alone are inline,
while every colour, border, spacing, and control skin remains a token utility.

`thinkrail/svg` contains the vector in its pane in both dimensions (≤ 960 px wide), measured in a layout
effect so a drag's first geometry is already final. It is the higher-ranked SVG candidate while Source remains available through
`thinkrail/code`. Its `sandbox=""` iframe receives a minimal `srcdoc` document whose only image is a
percent-encoded `data:image/svg+xml` URL; SVG source never enters the document's HTML stream. The frame
has no script or same-origin capability and a CSP of `default-src 'none'; img-src data:; style-src
'unsafe-inline'`, so SVG scripts and external references remain inert. The document receives only
resolved workspace/content background and foreground semantic token values and is rebuilt via
`onThemeSwap` from `@thinkrail/ui/theme`. A drag over the frame authors the same normalized `region`
selector a raster image does, measured against the intrinsic size parsed from the root's
`width`/`height`/`viewBox` (the frame is sized to that aspect, so the contained rectangle is the frame).
It never degrades to a whole-file draft: an earlier revision did (`selectors: []`, label `file`, pending
a source-span mapping), and a dragged rectangle that reached the agent as "the whole file" read as lost
coordinates. SVG element source spans are still not mapped, so the anchor is geometry, not a line range;
the fractions are of the SVG's root viewport, and the send package tells the agent to invert the
viewport-to-viewBox transform (viewBox origin plus `preserveAspectRatio`) to find the elements under
them. Its diff uses the same four visual modes and two anchor spaces as raster images; each side's
overlays project through its own object-contain rectangle, and only measured aspect bounds plus
swipe/divider/opacity overlay geometry use inline values.

`thinkrail/csv` parses CSV/TSV locally with an RFC-4180 state machine, including escaped quotes, CRLF, and
quoted fields spanning source lines. The delimiter is **inferred from the shape of the first twenty
non-empty records** (`sniffDelimiter`, BOM ignored): a candidate among `,` `;` `\t` `|` qualifies only
if it splits every sampled record into the same number of fields, at least two; comma wins whenever it
qualifies, otherwise the single widest qualifier, otherwise comma — so a header value that happens to
contain semicolons never reclassifies a comma file, while a locale export of `id;name;score` is a table
and not one column; `.tsv` is always tab. A diff samples the modified side first and falls back to the
original, so both sides parse with one delimiter. The view keeps the header fixed and virtualizes data rows with
`react-virtuoso`. A selected cell or shift-extended rectangle emits the selected rows' raw-file
`lineRange` plus `structural { scheme: "table-cell", ref: "<row>:<column>" }`, with header row zero.
The selected source range is accumulated without a function argument per row, so a selection spanning
hundreds of thousands of virtualized rows stays reviewable within the browser's argument limit; a
missing cell, or a coordinate whose row no longer intersects the host-reanchored line range, is omitted
from actual placement rather than guessed. The unified diff aligns complete raw-row keys with
`diffArrays`, pairs equal-length remove/add runs as changed rows, and highlights only differing cells;
unmatched rows use success/error subtle surfaces. Diff selections use modified source lines except removed
rows, which remain in the base anchor space.

`thinkrail/json` matches `*.json` and `*.jsonc` only. Its scanner is **JSONC-tolerant by design** —
`tsconfig.json`, `.vscode/*.json` and most editor settings files carry comments and trailing commas,
and a tree that refused them would send exactly those files to Source — but it is honest about it:
the document records the `dialect` it needed, and a `.json` file that only parsed as JSONC shows a
`json-dialect` notice above the tree (a `.jsonc` file does not, because there it is the point); a
file that is not even JSONC renders an explicit `json-invalid` notice pointing to Source instead of a
blank pane, in both the view and the diff. The scanner builds the parsed value and an RFC-6901
pointer-to-source-line index in one pass; duplicate object keys resolve to the last occurrence,
matching JSON value semantics. Selecting a non-root node emits
its mandatory `lineRange` plus `structural { scheme: "json-pointer", ref }`; a pointer absent after an edit,
or one now naming a node outside the host-reanchored line range, is reported unplaced. The collapsible
unified diff comes from a `jsondiffpatch` instance with move detection
and stable object hashes, tinting added/removed/changed/moved nodes and showing primitive replacements as
old → new. A branch whose subtree holds changes carries a dot, and every changed or change-holding row
shows a hover tooltip naming its own change and listing the leaf changes beneath it (accessor-style
relative path, kind, value or old → new — a replacement drops the redundant "Changed" word; capped at
eight, then "…and N more"). Classification walks base and rendered paths together, so a removal keeps
its true base pointer (what the Removed section and base threads resolve against) and attaches to its
rendered parent even inside reordered or shifted array items. Paths render accessor-style from typed
segments — `[n]` only for array indexes, `.key` only for identifier-safe keys, `["…"]` otherwise — so
distinct pointers never share a label. The derivation attaches each change once to its holder and folds
holders into parents deepest-first, so every ancestor keeps only a total and its first eight changes —
linear in touched nodes, never changes × depth. Removed nodes and comments stay on `review.base` with
base scanner lines; all other selections use the modified document and `review.worktree`. Invalid
source renders no tree, leaving Source as the alternate candidate.

`thinkrail/notebook` accepts nbformat-4 JSON and reuses the tolerant positional JSON scanner to bind every
rendered cell to its raw cell-object line range. Nbformat 4.5 ids are the `ipynb-cell` structural ref;
older notebooks use `index:<zero-based>`. Markdown cells use the shared Markdown parser without raw HTML.
Its notebook component map (`notebookMarkdownComponents(resource)`, built per notebook because image
resolution is relative to the notebook's own path, as in Jupyter) permits base64 PNG/JPEG/GIF/WebP/AVIF
images in the app document, routes SVG data images through the empty-sandbox `NotebookFrame`, loads
**relative** images from the host `/files` route through the same injected byte-URL composer the
markdown preview uses (a traversal above the worktree is inert text, never a request), and renders
links plus every remote image URL as inert text — a notebook's `![plot](figures/x.png)` is repository
content, a third-party URL is not. Notebook language metadata must resolve through the shared language catalog; missing
metadata defaults to Python and unknown values render as plain text. ANSI is removed from stream and error
output. MIME bundles choose image (PNG, JPEG, GIF, SVG), HTML, JSON, then plain text. SVG output stays a
data image inside the inert frame document.
HTML output uses the same sanitized empty-capability document as the HTML renderer. Cell review emits both
the raw line range and structural ref, keeps cards below the resolved cell, reports only actual placements,
and hash-stamps an open composer. Diffs align ids first and exact normalized source second. Remaining runs
are aligned in order by bounded line-token similarity; no character-level all-pairs diff is used. Changed
source uses one provider-backed unified Pierre cell diff, image output reuses visual comparison modes, text
output uses Pierre, and HTML/JSON output stays side-by-side. Original cell selectors remain in `review.base`;
neither side is translated.

`thinkrail/pdf` matches byte PDFs and lazy-loads both pdf.js and its Vite-emitted worker. Placement is not
reported until page-count metadata is known. A page-region thread is placeable exactly when its one-based
page exists, independent of whether that page currently owns a canvas. A focused page is forced into the
render window and focus is consumed only after its region card mounts. The render window is the visible
pages plus two pages on each side. Work leaving it is cancelled; canvases and bitmaps are released, and
diff object URLs are revoked. Composer identity uses document identity plus page, never zoom. The toolbar's
current page is the first visible page (the navigation target until any page reports visibility), so it
follows scrolling as well as navigation; that page and the zoom are written to tab view state when the
view unmounts, like the other scroll-restoring renderers. PDF diffs use one synchronized page sequence: each page pair
starts in 2-up and can switch among the shared swipe, onion, and difference modes, with an absent side
represented by an explicit empty page frame. Only the toolbar's current page carries the region surface's
Tab stop (the others are `tabIndex=-1`), so Tab reaches the page in view rather than one two pages above it.

`thinkrail/html` parses source into a document before previewing it in an empty-capability `sandbox=""`
iframe. The sanitizer removes active, navigational, embedding, and form elements; strips event handlers and
non-`data:` resource URLs; and turns anchors into inert text-bearing elements. Styles remain. Notebook HTML
output uses this same sanitizer. The injected CSP is exactly `default-src 'none'; img-src data: blob:;
style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src
'none'; child-src 'none'`. The diff is the shared visual frame with all four modes (2-up, swipe, onion,
difference), and its two documents **scroll together** in every mode: a per-diff `ScrollLink` mirrors the
absolute scroll offset of whichever document the user scrolls onto the other, ignores the echo of its own
write (read back after the write, so a shorter document's clamped offset never drags the longer one back;
the write is an explicitly `instant` `scrollTo`, since a mockup's `scroll-behavior: smooth` would otherwise
turn it into an animation whose intermediate offsets read as user scrolls and leave the pair apart),
and re-applies the last offset to a frame that reloads, so a mode switch keeps the position. WebKit
delivers no events into a document whose sandbox lacks `allow-scripts` — not even to a listener the host
attached — so the link cannot rely on `scroll`: it also polls both offsets every 100 ms while attached and,
once one moves, follows it frame by frame until 20 frames pass unchanged. A delivered `scroll` event
(Chromium, Firefox) only triggers the same check at once. Reading and writing the offsets from the host
works in every engine. Only these
paired static frames carry `sandbox="allow-same-origin"`, which lets the host attach the scroll listener and read
the offset; they still have no `allow-scripts`, so nothing in the document runs (the sanitizer strips
scripts and handlers too, and the CSP has no script source) — the dangerous pair is `allow-scripts` with
`allow-same-origin`, never granted. A single HTML view keeps `sandbox=""`. The link talks to each frame
through a `ScrollEndpoint`: a static frame's window directly, an interactive frame (below) through messages. The layered modes drop the
"comment on old/new" side picker when neither side carries a review surface: it only chooses whose regions
a drag authors. The diff advertises no anchor geometry, so HTML threads remain in the pane-owned unplaced
strip and Source is the only authoring candidate. Known limitation: the comparison still mounts through
`GuardedRendererDiff`, so two large *unrelated* documents (two alternatives rather than two revisions) can
wait behind the expensive-diff notice although the rendered comparison computes no text diff. View and diff share a **preview width** switch in the notice bar — Desktop 1280 /
Tablet 768 / Phone 390 / Fill, default Desktop, persisted as `{ viewport }` view state and adopted whenever the
caller's view state changes (`useHtmlViewport`, so a chat card follows a width chosen in its full screen): the frame renders at
the design width and is CSS-scaled down to its box (never up), keeping its own vertical scroll, so a narrow
pane, a 2-up half or a chat card shows the true layout shrunk rather than an accidental mobile reflow; Fill
is the old reflow. The frame's box fills its host; a full-size view keeps a 360 px floor, but a compact
one (a chat card, a questionnaire pane, the compare overlay's cells) takes exactly the height it is given,
because the floor inside a shorter fixed frame clipped the document's end out of reach. Scaling is pure geometry on the wrapper — nothing measures the document's size; the wrapper's box is measured in a layout effect (the package's
one `useElementSize`, shared with the SVG view and the region surfaces), so the first paint is already fitted
instead of reflowing the document at the pane width for a frame. The sanitizer also strips form controls, so a static
preview shows buttons and inputs only as styled elements (interactive mockups keep them); spot (region)
comments on HTML are not offered yet.

`thinkrail/html-interactive` ("Interactive") is the candidate for HTML matching the host's
`interactiveHtml` globs — ThinkRail passes its agents' mockup directory (`WORKSPACE_MOCKUP_DIR`,
`.thinkrail/context/mockups/`) in a browser and **nothing inside the desktop window** (below) — ranked above
`thinkrail/html`, so a mockup opens interactive while tabs keep **Preview** (static) and **Source** as
toggles. Any other HTML never runs script. The point is clickable prototypes (tabs, toggles, form controls)
for comparing alternatives. Because the host has no auth ([[architecture]] Decision 7), a script that could
reach it over WebSocket would control the agent, so the property that matters is **no network**:
- **The document** keeps scripts, handlers, forms and controls, drops `<base>`, every `<link>` and `<meta
  http-equiv>`, makes every non-`#` link target inert, and gets, first in `<head>`, a CSP meta
  (`interactiveDocumentPolicy`): `default-src 'none'`, `script-src` listing only the SHA-256 of each inline
  script and event handler (plus `'unsafe-hashes'`) — **never `'unsafe-inline'`** — and `style-src
  'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action
  'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'` — no fetch, XHR,
  WebSocket, external script, style, image or frame — then `x-dns-prefetch-control: off`, then the frame
  bridge. Before hashing, every script that runs as JavaScript (no `src`; no type, `module`, or a JavaScript
  MIME essence) and every `on*` attribute gets the WebRTC-neutering prefix (`WEBRTC_NEUTER`); other script
  types keep their text. A script or handler that code inserts at runtime has no hash and does not run — the
  agent guidance says to attach behaviour with `addEventListener`. Hashes are computed synchronously by the
  package's own `sha256` (`crypto.subtle` is async and exists only in secure contexts, and plain-HTTP remote
  clients are supported); the frame token comes from `crypto.getRandomValues` for the same reason, never
  `randomUUID`.
- **WebRTC is neutered, because no policy covers it.** `connect-src` does not govern ICE, CSP `webrtc
  'block'` is enforced by no engine, and a sandbox has no flag for it: a scripted frame sent STUN to any
  server (an IP leak and an exfiltration channel; it cannot speak to the host's wire). The bridge, the
  document's first script, redefines `RTCPeerConnection` and its prefixed aliases as non-configurable
  `undefined` before any mockup script runs, and every allowed script and handler starts with the same
  neutering. No pristine copy is reachable: every frame the mockup creates gets its own opaque origin
  (`SecurityError` in all three engines), and popups and workers are closed. A document the mockup replaces
  itself with (`data:`, `blob:`) inherits the hash-only policy, so its own inline scripts and handlers do not
  run — in Chromium, WebKit and Firefox not even a byte-identical copy of an allowed script does — and were an
  engine to run such a copy, its prefix would neuter WebRTC first. Post-mortem: with `'unsafe-inline'`, a
  replacement document's script got a fresh `RTCPeerConnection` and sent STUN before the frame was stopped.
- **The frame** is `sandbox="allow-scripts"` and nothing else: an opaque origin with no access to the app,
  no popups, no top navigation, no form submission. It is never also `allow-same-origin`, paired or not. Its
  `csp` attribute carries `HTML_INTERACTIVE_FRAME_CSP` — the same no-network policy with `'unsafe-inline'`
  in place of the per-document hashes, enforced together with the document's own — so Chromium and WebView2
  (CSP Embedded Enforcement) refuse any foreign document the frame is navigated to.
- **Never inside the desktop window.** Electrobun's internal RPC runs JavaScript in a view the caller
  names, so a mockup script that reached a message bridge would escape to the trusted page. Through
  Electrobun 2.0.5 the bridges (`webkit.messageHandlers.bunBridge` / `internalBridge`) answered every frame,
  opaque or not. In Electrobun 2.0.8's source the bridges answer only the top document on every renderer:
  macOS checks the sending frame, WebKitGTK requires a token it hands to the top document alone, and on
  WebView2 they are host objects registered with `AddHostObjectToScript`, which WebView2 documents as
  applying to the top-level document and not to frames (`chrome.webview` itself exists in a subframe, but
  Electrobun registers no per-frame host object and no web-message handler behind it). That is source
  evidence: no scripted subframe probe has run against a packaged Windows build. The internal RPC is
  unchanged and still does not check that the caller owns the view it names, so frame scoping is the only
  barrier. So the app still registers no interactive globs when its page has a native message bridge
  (`hasNativeMessageBridge`); desktop mockups stay static until both halves of the gate in
  [[electrobun-compatibility]] hold on every renderer.
- **Leaving is stopped.** The bridge removes its own `<script>` on start and carries a random per-document
  token (`buildInteractiveHtmlDocument` returns it), so the mockup can neither read nor forge it. It posts
  `loaded` on its document's `load` and `left` on `pagehide`; the frame accepts them only from its own window
  with that token. A frame whose first `load` brings no `loaded` within a second (the document replaced
  itself while still loading — `pagehide` never fires before a page shows), a second `load`, or a `left`
  unmounts the frame and shows a notice with **Reload** — no automatic reload loop.
- **Residual risk, accepted and recorded.** In a WebKit or Firefox browser tab, a script can navigate its
  frame to an outside page: the request is sent and that page runs until it is stopped — with the reach of
  any page the user visits (Decision 7), no more (Chromium sends the request but refuses the document).
  WebKit also opens a bare TCP connection for a `preconnect` hint a script adds (no request); resource hints
  can leak a hostname through DNS.
- **Input provenance for the embedding page.** The bridge posts `input` with a signed `deltaY` for every
  trusted wheel and scroll key (arrows, Page, Home/End, Space outside editable controls). The frame accepts
  it only from its own window with the document's token, as above, and re-dispatches it on the `<iframe>`
  as the bubbling `FRAME_INPUT_EVENT` (`thinkrail:frame-input`, `FrameInputDetail`, exported). A page cannot
  see input that lands in a frame, so the chat uses this to attribute a scroll the browser chains out of the
  frame to the reader ([[submodule-web-chat]]). Synthetic events from mockup scripts are not trusted and
  are never reported.
- **Scroll sync without same-origin.** The bridge posts its offset on scroll and applies a posted `scrollTo`
  instantly, answering with the applied (possibly clamped) offset; the link's message endpoint accepts
  messages only from that frame's window and only finite numbers, writes optimistically so a pending answer
  never reads as a user scroll, and takes the answer as the echo. A comparison decides per side: a side runs
  script only if its own path matches.
- The notice says scripts run sandboxed without network (`viewer.html.interactiveNotice`).

Pierre parses the two complete text sides (`absent` → `null`) with the current ignore-whitespace value,
uses the host's `pierreTheme` (registered as `thinkrail`, CSS variables only, highlighted by `@pierre/highlights`), word-level inline changes, collapsed unchanged regions with
line-info hunk separators, and split/unified layout; phone-class viewports force unified and hide the
Split/Inline segments, so no control promises a layout the viewport refuses. The collapse threshold
(`COLLAPSED_CONTEXT_THRESHOLD`, 3 lines) is git's own default hunk context (`-U3`), so what Pierre
keeps visible around a change is what a reviewer already expects from `git diff`, and the same number
feeds `renderedDiffLineNumbers`, which decides whether a thread's end line is on screen or parked in the
unplaced strip — one constant, so the two can never disagree. The focus reveal (`usePierreFocus`)
installs a subtree `MutationObserver` plus a `ResizeObserver` only while a focus request is pending
and disconnects both the moment the card is revealed; it is not a standing listener, so Pierre
re-rendering on every annotation change costs nothing once focus has settled. A diff whose
two sides are identical (a file that left the change set after an out-of-band commit) shows an explicit
`diff-empty` notice above Pierre's surface instead of a blank pane. The lazy Pierre file/diff modules
mount `PierreProvider` only when their surface renders; it hands Pierre's `WorkerPoolContext` the module
singleton (`getOrCreateWorkerPoolSingleton`, four module workers from `@pierre/diffs/worker/worker.js`)
and **never terminates it**: the pool is created the first time any code surface renders and then lives
for the page. Pierre's own provider tears the pool down the moment its last instance unmounts, and the
virtualised review list reaches that moment on every jump or fast scroll into files that have not
loaded yet; each rebuild spawned the workers again, re-fetched the WASM, theme and grammars, dropped
every highlighted AST, and painted nothing until initialised — the stacked view's "loading forever".
Four idle workers are the price of never paying that again; the list mounts a handful of sections at a
time, so four keep up. The pool's highlight cache is keyed by the diff's `cacheKey`, which Pierre derives
only when both sides carry one; `PierreDiff` keys a one-sided (added or deleted) diff itself from its
present side's hash, so a remount — a Stacked/One-file switch, or a section scrolling back in — paints
highlighted on its first frame instead of plain text followed by a colour pop. The phone code-file implementation is Pierre `File` with the same theme and
review grammar; desktop files alone load Monaco.

**Source-diff line wrapping is a client reading preference.** With `diffWrapLines` on, `PierreDiff`
passes Pierre's native `overflow: "wrap"` option; otherwise it keeps `"scroll"`. Both split and unified
layouts, including virtualized diffs and before/after previews, follow the same preference. Changing it
updates the existing renderer in place, without reparsing the diff, replacing the scroll owner, or changing
review anchors and source line numbers. Ordinary file views and rich-format diffs keep their own layouts.
Non-compact before/after preview toolbars show **Wrap lines** only when their renderer advertises `lineWrap`;
a single-file preview never shows it.

**Without WebAssembly the Pierre surfaces show plain text.** `@pierre/highlights` is WebAssembly only,
and Pierre paints nothing — not even its own plain-text pass — until a main-thread highlighter loads; it
has no highlighter-free mode, and Shiki stays out of the build. `PierreProvider` therefore reports
`usePierrePlain()`: true from the first frame when `canUseWASM()` fails (the pool is then never built),
or once `preloadHighlighter` for the `thinkrail` theme rejects, which latches for the page. `PierreDiff`,
`PierreFile` and the notebook source diff then swap Pierre for `PlainCode`: uncolored runs from
`plainRuns.ts` — the whole file, or each hunk's `@@` header, context and `-`/`+` lines — inside the
same scroller. Review annotations, line selection, the line cursor and hunk toolbars need Pierre's rows
and are absent in this mode. Each run of one kind is one text node rather than an element per line, so a 100k-line file
stays a handful of nodes without a virtualizer, which the mirrored `PierreScroller` would have to feed.
A wrapped source diff still uses one text node per run: it places each source line's `-`/`+` marker in that
text before applying pre-wrapping and arbitrary-token breaking, so continuation rows cannot drift against a
separate marker column. Unwrapped diffs and ordinary files retain their existing separate markers and text.

**Pierre surfaces are virtualized.** Unvirtualized Pierre puts every line in the DOM (≈400k nodes for a
100k-line file), which WebKit — the desktop shell's engine — cannot style or lay out, hanging the app.
`pierreVirtualizer.ts` owns one `PierreVirtualizer` (a core `Virtualizer` subclass) per surface,
provided through `VirtualizerContext` so `FileDiff`/`File` build their virtualized instances, and set up
from the same ref callback as `useScrollViewState` so scroll restoration keeps working. The scroller's
first child is the content container and must give the Pierre element a non-zero height from the first
frame (`flex-1` in a `min-h-full` column): Pierre's scroll anchor treats a zero-height file as lying
above the viewport and jumps to its end once the height lands. The scroller opts out of browser scroll
anchoring (`overflow-anchor: none`, as Pierre's own `CodeView` does) because Pierre corrects scroll
itself. Annotation children stay in the light DOM but lay out only inside the render window, so the
focus reveal first asks the virtualizer to center the thread's end line (`revealLine`, through the
connected instance's `getLinePosition`) and then centers the card once it renders. `revealLine` reports
success only when the line lands in the viewport: before the worker's first answer lays the rows out, the
scroll is clamped short, and the reveal retries when the content grows instead of latching a miss. A
freshly opened diff composer gets the same treatment — Ask agent anchors it at the hunk's end line, which for a tall
hunk lies outside the window — and `ReviewComposer` defers its initial focus until its textarea has a
box, since focusing an unrendered element is a silent no-op. Restored composers keep the restored
scroll position instead.
A virtualizer windows only against a real scroller: a stacked Changes section at natural height is as
tall as its content, so its virtualizer "sees" every line and renders them all (≈72k rows for a
100k-line added file, freezing the app once it lands). The code renderer therefore declares
`boundedDiff: "large"`, and a stacked section above `VIRTUALIZED_DIFF_LINES` (1000, by the larger
text side's line count, including unchanged context) gets the same bounded `60vh` viewport as
`"always"` renderers and owns its scroller. Counting source lines keeps expansions virtualized even
when a large file has only a small edit, and covers untracked files without git's missing counts.
The same threshold gates virtualization in every host: `GuardedRendererDiff` passes `virtualize` only
above it, and below it `PierreDiff` withholds its virtualizer so the plain `FileDiff` renders every
row, as before virtualization. Virtualizing small diffs bought nothing and cost two failures. A
virtualized instance's hydrate measures its offset (forcing layout) while its container is still
empty; in the stacked list, whose end sits at maximum scroll so the last header can reach the top,
that collapsed layout clamps `scrollTop`, and Virtuoso's size correction compounds the jump until the
reviewed section leaves the render window. And `@pierre/diffs`'s virtualized in-place column
re-render can drop annotation rows that the instance still records, leaving a just-opened composer
slotted nowhere until something forces a `rerender()`. Large diffs still carry that annotation risk.

**Virtualized scrolling is tuned for chunk cost.** Pierre lays each code column out as a subgrid with
one item per row, so every render-window shift relays out the whole rendered grid, and the cost of a
shift tracks the rows inserted, not the rows kept. Split layout pays it twice whenever the new rows
carry an annotation (hunk toolbars, threads): Pierre's `ResizeManager` pairs each annotation row across
both columns with a forced `getBoundingClientRect` and then syncs the pair's
`--diffs-annotation-min-height`, forcing a second layout. With Pierre's 50-line chunks that was a
~90 ms long task per shift under the Chromium profiler and ~80–95 ms hitches in WebKit.
`usePierreVirtualizer` therefore passes `hunkLineCount: 5` and a 400 px overscroll (Pierre defaults: 50
lines, 1000 px), measured with wheel flings over a 6k-line, 150-hunk diff: inline and added-file
scrolling drop from 12–34 to 2–3 dropped frames in WebKit, and the worst split hitch roughly halves
(~45 ms). Split scrolling over dense hunk toolbars still drops frames in WebKit; without the toolbars
it is smooth, and `overflow: "wrap"` (which skips the pairing because both sides share grid rows) helps
moderate scrolling but not flings. The virtualizer's `lineHeight` metric is the real row height:
`.pierre-code-surface` sets `--diffs-line-height` from `--tr-code-row-height` (the dense code size ×
`default`, a whole pixel — 14 px by default, matching Monaco's rounding), and `codeLineHeight()` reads the
same token. A font settings change can move that row height, so `usePierreVirtualizer` re-reads it on
`onFontsChange` and `PierreVirtualizer.setMetrics` hands the new metric to every connected Pierre instance
(its public `setMetrics` resets the cached row heights) — Pierre's React components read `metrics` only
when they create an instance, and remounting the surface instead would drop an open line composer and its
unsaved text. Against
Pierre's 20 px default estimate the scroll height of a 20k-line file started ~40% too tall and shrank
while scrolling as rows were measured. Rejected after measurement: mirroring an invisible spacer onto
the opposite split column (it cut paint area but not dropped frames in either engine) and a larger
overscroll (about twice the dropped split frames at 5-line chunks, and no fewer blank frames in fast
flings).

**`PierreScroller` keeps the compositor from showing unpainted rows.** WebKit (the desktop shell)
scrolls overflow off the main thread: a scrollbar drag in a 20k-line file jumps ~2,600 px per step,
and each step showed one fully blank frame before the main thread painted the new window. No
overscroll covers that, and painting Pierre's spacer elements like rows did not help: the blank was
unrasterized space, not the spacers. The scroller therefore keeps native scrolling (scrollbar, wheel,
keys, momentum, autoscroll) but holds a sizer measured to the content height, a `sticky` viewport
clipped to the scroller's height, and the content translated by `-scrollTop` on the main thread.
Off-thread scrolling moves only the sizer, so the pinned viewport keeps showing the last painted rows
until the main thread moves the content in the same frame it renders the window — a fast drag lags,
never blanks. Pierre corrects the scroll position inside its rAF pass and `useScrollViewState`
restores it from a ResizeObserver, both after that frame's scroll event, so the scroller's own
`scrollTo` and `scrollTop` re-sync the transform synchronously; otherwise Pierre would measure rows
against a stale offset. The scroller hands Pierre's virtualizer the content element to watch for size
changes. Left to itself the virtualizer watches the scroller's first child, which is the cursor proxy
once a diff takes review, so it kept the scroll height of a first render that came before the
highlighter loaded and clamped every later scroll to the top: a large diff scrolled at once stayed
blank below its first window. Natural-height stacked sections run the same structure without scrolling:
the viewport's height is read back from the scroller after the sizer is set, so it never feeds the
content's own height.

- **Rendered markdown navigates.** In the preview, links + images resolve against the file's own path
  (via `markdownLinks`, passed as the `a`/`img` renderers): a **relative link** opens the target file in
  the **preview** tab through the shared **`openFileInTab`** (the same flow `FileTree` uses) — following a
  link is browsing, so the slot is reused rather than promoting the source doc the way VS Code does; an
  accepted file target is a button styled as document-link text, never an anchor with a raw relative
  `href`, because that URL is not a ThinkRail route and native navigation would escape to the Main page;
  URL pathnames are decoded once and both path-separator forms are normalized before resolution, while
  malformed encoding and traversal above the worktree root produce an inert control instead of opening the
  wrong file; the slot is the slot, whatever
  the open came from — an **in-doc `#` link**
  scrolls the preview to the heading's block and inline start (headings carry slug ids from the in-repo
  `remarkHeadingIds` transform, so a wide unbounded column panned right returns the heading text into
  view instead of stopping offscreen left), the source-line reveal (`revealSourceLine`, the spec-search
  jump) scrolls its block's inline start the same way, an
  **external** link opens a new tab, a link whose `href` the sanitizer emptied (`javascript:`, `file:`)
  is plain text rather than an anchor that would reload the app, and a **relative image** rewrites to the host **`/files/…`** route
  (through `resourcePane.resourceBytesUrl`, injected into `documentComponents` so the markdown layer never
  reaches for the transport itself). A cross-file link's `#fragment` is not yet followed (opens the
  file only).
- **The Markdown preview has a heading outline.** It is read from the rendered document, not a second
  parse: the stamped `h1`–`h6` elements (`stampedHeadings`, through a MutationObserver on the preview
  scroller, so a file change, a spliced review card or an opened `<details>` refreshes it) — so the outline
  lists exactly the headings GFM, alerts and raw HTML produce, CJK or duplicate titles included, and names
  each by its source-line stamp, the anchor the line reveal and review comments already use; it never
  coordinates slug ids across review segments. Entries nest under the nearest shallower heading (a skipped
  level still nests) as nested lists. Selecting one opens any closed `<details>` around the heading,
  scrolls only the preview scroller to it — vertically and to its inline start, so the heading text shows
  in a wide, unbounded column — smoothly unless the reader prefers reduced motion, and moves
  focus to the heading (`tabIndex=-1` if it has none, `preventScroll`). The current
  section — the last laid-out heading at or
  above the scroller top, else the first — is `aria-current="location"`; scroll events are coalesced to
  one binary search per animation frame, so a long document reads O(log n) heading rects per frame, and
  headings inside closed `<details>` are skipped from the search rather than measured; the preview's
  content is also observed (a ResizeObserver on its article), so a width change that reflows headings
  re-measures the active section without a scroll event. The active entry
  stays visible by adjusting only the outline list's own scroll, never an ancestor's (an enclosing
  transcript must not jump). The outline shows with two or more headings; a toggle (`aria-pressed`, drawn
  in the outline header and, closed, over the preview — one `data-focus-slot`, so focus stays on it) hides it, and `markdownOutlineVisible` keeps that choice; before any choice it starts open only when
  the preview frame is at least `MARKDOWN_OUTLINE_NARROW_WIDTH` (720px) wide. `markdownOutlineSide`
  places it left or right, in DOM order matching the visual order. A `compact` frame drops it with the
  rest of the chrome. Rendered diffs and source view have no outline.
- **Document markdown renders sanitized raw HTML; chat markdown does not.** READMEs place logos and
  banners with `<p align="center"><img src width>`, float images with `<img align="right">`, fold
  sections in `<details>`, and ship theme-aware logos as `<picture><source media srcset>`; shown as
  literal tags, those documents lose exactly their most visible content. `markdownHtml.documentRehypePlugins`
  runs `rehype-raw` and then `rehype-sanitize` on GitHub's `defaultSchema` with three deltas: the alert
  element the in-repo remark transform emits (`mdalert` + `variant`) is allowed and `<source>` keeps
  `srcset`/`media`/`type`/`sizes`. GitHub's **`user-content-` clobber prefix stays on** every `id`/`name`
  (a document must not be able to mint `window.MonacoEnvironment` or shadow a global by naming an
  element after it), so in-document `#slug` links resolve through `scrollToAnchor`, which tries the
  prefixed id first and the bare slug second. Everything active or stylistic — `script`, `iframe`,
  `style`, event handlers, inline `style`, `javascript:` URLs — is dropped, and `data:` images with it
  (the schema's `src` protocols are http/https/relative). Raw `<img>`/`<source>` go through the same
  relative-URL rewrite as markdown images, so a README logo loads from the worktree; `srcset` is parsed
  with the HTML candidate grammar (`srcsetCandidates`: commas inside URLs, descriptor parentheses) and,
  because neither the sanitizer nor react-markdown protocol-checks `srcset`, every candidate is
  re-admitted only as a worktree URL or an `http(s)`/protocol-relative one — `javascript:`/`data:`
  candidates are dropped, as is a bare `src` of those kinds; `width`/`height` survive, and
  `align="left|right"` maps to a float utility rather than a presentational attribute. The source-line
  stamps for commenting are added **after** sanitizing, so the sanitizer can never strip them. The chat
  `Markdown` primitive is untouched: model output is not a document the user authored.
- **Desktop file source wraps at the synchronized file column.** `MonacoEditor` uses the reader preference
  `fileLineWidth` as `wordWrapColumn` (40–240, default 120). The independent `fileLineWidthBounded` default maps to Monaco
  `wordWrap: "bounded"`, wrapping sooner at the mounted file pane; off maps to `"wordWrapColumn"`, preserving
  the selected column with horizontal scrolling in a narrower pane. Broadcast changes update a mounted
  desktop file editor. Pierre diffs and phone files own horizontal overflow and do not consume this Monaco
  preference. The rendered Markdown preview consumes the same measure for its one document column:
  the article is at most `fileLineWidth` ch wide (`--markdown-measure`, written on the article element)
  and `fileLineWidthBounded` keeps that column inside the pane (wide tables then use the pane instead of a
  fixed prose cap), while off holds the column at `fileLineWidth` ch with wide blocks scrolling inside
  their own boxes.
  Rendered Markdown diffs keep their separate ~78ch reading measure — a diff is not a document to set
  a reading width for.
  The React Compiler memoizes `MonacoEditor`'s options on width, bounded, path and the resolved editor
  font, and the editor calls `updateOptions` only when that object changes. The font is the generated
  `.tr-code-editor` style resolved through `@thinkrail/ui/fonts` (family, dense code size, weight,
  ligatures — a computed read, because the token is an unresolved `calc()`), cached per `data-fonts`
  revision and re-read on `onFontsChange`; a change then waits for that face and calls
  `remeasureFonts()`. Spacing tokens stay static generated CSS (themes set only colours).
- **The desktop Monaco surface is a reader, not a language workstation.** Its file-only options keep the
  configured wrapping, generated code typography, minimap/overview-ruler removal and 6px shadowless scrollbar,
  and add read-only messaging, the path as its accessible label, an 8px top inset, three-character line-number
  gutter, full active-line paint, smooth scrolling, active bracket-pair + indentation guides, single-file
  occurrence highlighting, and ambiguous-Unicode suppression. Opaque `viewState` is restored only after its
  editor-state shape is validated and is saved on unmount, so tab switches round-trip scroll and folding.
  A review focus that arrives with the mount jumps to its line (`revealLineNow`, an immediate scroll): a
  smooth scroll started before the editor's first layout can stop short, and the handled focus is not
  retried, so the card stayed off screen. A focus on a mounted editor still scrolls smoothly.
  Monaco is imported from `editor.api` with only the reading contributions (find, folding, bracket matching,
  context menu/copy, links, hover, word highlighting, sticky scroll, go-to-line/command palette, read-only
  messaging and Unicode highlighting); keeping word highlighting preserves F7. Each contribution loads through
  its typed `monaco-editor/features/<name>/register.js` entry, because Monaco's `exports` map closes the deep
  `esm/vs/...` paths. The editor core loads `coreCommands` itself. `codicon-modifiers.css` is not exported, so
  codicon spin animations (only hover loading icons here) stay static. The TS/JS/JSON/CSS/HTML
  language-service contributions and their workers are absent, so this viewer emits no language-service
  diagnostics by construction. Each editor mount owns its model: the model id is a per-mount `useId` scope
  ahead of the path, so the same file on screen twice (a chat card and its full screen, a card and the
  file's tab) never shares a model that one unmount disposes under the other.
- **`MonacoEditor` mounts Monaco itself.** Its container carries `data-focus-default`, the web shell's
  keyboard landing marker, so a region focus chord lands in the editor's input. A layout effect creates
  the editor and its model in the commit that mounts the view, with no loading state, then restores the view state and attaches review commenting
  (review attaches only at mount). Its layout cleanup saves the view state before it disposes the editor
  and the model, in that order. A path change on a live editor swaps the model in place, and the language
  follows the path, because `RendererView` is keyed by implementation, not path. New text calls `setValue`
  only when it differs from the text last applied: the editor is read-only, so the last applied text is
  the model's text and reading it back (`getValue()`) would only cost a full copy. The model and options
  effects skip their first run, because the mount just created the editor with exactly those inputs. The
  editor lives in a layout effect, so a re-suspend inside the view's Suspense boundary disposes it (and any
  open review composer); nothing re-suspends there today, because each `RendererView` has its own boundary
  and its loaded component is cached.
  A review focus in the mount commit reveals its line with `ScrollType.Immediate`: a smooth reveal issued
  before the editor's first frame never lands (found by the far-off worktree comment e2e). A later focus on
  a live editor scrolls smoothly.
- **Code surfaces re-theme from generic tokens, resiliently.** `monacoSetup` owns the sole `EDITOR_THEME`:
  `createFileEditor` applies it and the theme refresh defines it. The host's `code.editorTheme` resolves the
  Pierre color table chat uses, plus the complete editor/widget/menu/input colour map, to hex; Monaco defines
  its theme from that. Token scopes are Pierre's token names. A swap redefines Monaco and
  selects `EDITOR_THEME`, with no new tokenizing. `support/editorLanguages.ts` merges the curated catalog with
  the `@pierre/diffs` extension table and a short override list (`.m` Objective-C, `.pl` Perl, file types the
  table lacks), and catalog files keep their language. `diffsFileTypes` hands every editor choice the table
  disagrees with to `replaceCustomExtensions` when the diffs worker pool starts (only ids the diffs table knows),
  so a file gets the same language in the editor and in diffs; the pool ships the map to its workers. A
  descriptor's explicit `language` (`describeResource`) bypasses that map, so it must agree too: `.mdx` is
  `mdx`, while the Markdown MIME and preview renderer still match it.
  Monaco matches file names without case, so the table keys `BUCK`, `BUILD`, `PACKAGE` and `WORKSPACE` stay out: otherwise a file named `build` opens as Python. A real Bazel or Buck file is plain in the editor and Python in diffs.
  Missing Monaco language ids are registered with their file associations, then each id gets a
  `registerTokensProviderFactory` entry. A table language Pierre has no lexer for stays plain. The normal/high-contrast base comes from manifest
  appearance/contrast metadata—never a known id—and remains inherited for specialist colours outside the
  explicit map. Reads pass through `lib.cssColorToHex`; an absent or unparseable token is
  omitted so the selected base palette wins rather than crashing the panel. Pierre diffs emit `--code-*`
  variable references; inherited `--diffs-*` properties map canvases to the workspace/content roles and
  addition/deletion paint to feedback roles, so a theme swap needs no re-highlight. `TerminalInstance`
  similarly rebuilds from the complete 16-slot ANSI variable set. Monaco and xterm consume the nullable
  editor selection-foreground override when provided.
- **Monaco tokenizes through one Pierre `LiveTokenizer` per model.** `pierreTokens.ts` is Monaco-free apart from
  types. `@pierre/highlights` compiles its WASM on import, so the factory's `create()` imports it when Monaco
  first meets a model of a registered language, never during a preload. On a 5,000-line TS file the first open's
  largest long task is 72 ms in Chromium, about the same as tokenizing with a grammar engine, and all lines are
  ready in 212 ms (Chromium) and 337 ms (WebKit). Each tokenizer holds its own WASM instance: about 0.5 MB for
  1,000 lines. Only the visible file of each editor group has a model (split groups show up to four), and a
  disposed model frees its tokenizer.
  Pierre cannot save or restore lexer state, so a tokenizer owns a whole document and tokenizes it at once.
  The Monaco line state only names that document, the line number and its revision (the model's version id).
  Every `tokenize` first resets each document whose model version moved, rather than waiting for
  `onDidChangeContent`: Monaco recolors the visible lines inside the change, before public listeners run, and a
  stale document there would leave them plain for good. The reset is not incremental: the models here change
  only through `setValue`, and the new revision makes Monaco retokenize every line. Monaco's `tokenize`
  receives no model, so a state starts with no document and picks one by line text. Two files can share
  lines: when a document no longer holds the current line, the state moves to another document of that
  language that holds it, preferring one with the same earlier lines, whose tokens so far are the same. When
  none has them — the borrowed document changed or closed mid-pass — any holder takes over, so the file
  recovers its own document by the next line instead of staying plain. Fences and inline HTML color inside Pierre's own lexers, with no per-language
  loading. Monaco asks a factory for a provider only once, so a failed load answers plain text and marks the
  language missing, and the next model of that language installs the provider with `setTokensProvider` if a
  retried load succeeds. `create()` never throws, and nothing suspends on the highlighter: a Suspense fallback
  is held for at least 300 ms. Without `WebAssembly` (WebKit Lockdown Mode) the import fails and files stay
  plain. Lines of 20,000 characters or more stay plain. A model over 20 MB or 300,000 lines builds no tokenizer:
  Monaco never colors one (limits read through `getValueLength` and `getLineCount`). `.v` opens as Verilog: Coq
  shares the extension and has no way in by file name. `.m` opens as Objective-C, not the table's Wolfram.
- **The code view preloads before the first open.** Loading the Monaco chunk and initializing Monaco only
  after the tab mounted, behind a fallback held for at least 300 ms, made the
  first open about 420 ms at 1x CPU (840 ms at 4x) against 65 ms for a warm one. With the app's idle
  preload and row-hover warm (`usePreloadResourceView`), the first open is about 120 ms at 1x (430 ms at
  4x). The package
  only offers the mechanism; the host decides when to call it. Cost: every desktop session loads the
  Monaco chunk (about 3.9 MB decoded) and a 70 ms evaluation task at
  4x CPU after boot. A click while the preload is still loading suspends as before. A preload that fails
  while the network is down costs the rest of the session: Chromium caches the failed module fetch, so
  every later import of that chunk rejects without a request, and a statically split chunk has no URL to
  cache-bust. The first open then shows the error boundary's **Reload page**, which recovers; on main the
  same outage fails only if it lasts until the first open. The host therefore holds the preload until the
  page is online. `e2e/error-boundary.spec.ts` pins the Chromium behaviour: if a browser update re-fetches a
  failed module, that test turns red and this cost is gone.
- **Monaco mounts without `@monaco-editor/react`.** The wrapper awaited `loader.init()` (a promise even
  with a bundled Monaco) and took two more React commits before `editor.create`. The owned mount creates
  the editor in the view's own commit. Click to visible text, median of 5 interleaved rounds (Chromium,
  Mac Studio): a file open 65 to 34 ms and a tab switch 49 to 30 ms at 1x CPU, 145 to 77 ms and 88 to
  70 ms at 4x. Click to highlighted is no later. Cost: create and first render now run in one task, so the
  longest task after the click grows at 4x CPU (cold open 120 to 145 ms, warm large open 0 to 55 ms). The
  `MonacoEditor` chunk shrinks by 12.1 kB (3.10 MB to 3.09 MB; 3.5 kB gzip).

## Keyboard review surfaces

Every comment a pointer can author also has a keyboard path. Each surface is one Tab stop marked `data-review-surface`, which the
app's cheatsheet maps to its Changes review section. Key interpretation is one module,
`support/cursorKeys.ts` (`cursorCommand(event, keys)`: arrows and the arrow twins, Shift extends, Home/End,
Enter or `review.surface.comment` comments, Esc; Alt, other Mod chords, another local command's chord
and an IME composition pass through, and the diff cursor walks its own Tab targets on a plain Tab only; `composerSubmit(event, keys)`; `swipeDividerValue(value, event, keys)` takes the same matcher).
It declares `REVIEW_SURFACE_COMMANDS` in scope `review.surface` — `review.surface.comment`
(`Shift+Mod+M`), `review.surface.saveDraft` (`Mod+Enter`, the composer and a draft card's edit) and
`review.surface.sendNow` (`Shift+Mod+Enter`), each Enter chord paired with the numpad Enter — and every surface matches them plus `@thinkrail/ui`'s
shared arrow twins (H/J/K/L by physical `code`; an exact match wins, and only a shifted press of an
unshifted twin falls back through `ignoreShift` and extends — a twin bound with Shift moves without
extending, and on the swipe divider it steps rather than pages) through
`useReviewSurfaceKeys()`, i.e. `useLocalKeys` over the keymap the app provides. The package never
imports the app: the app adds the set to its resolver ([[submodule-web-keybindings]], *Local keys*), so
a rebind in Settings → Keyboard reaches the surfaces, and with no provider they match these defaults.
Enter, the arrows, Shift+arrows, Home/End, PgUp/PgDn, Tab and Esc stay locked. Monaco's
`Shift+Mod+M` caret-line action is Monaco's own keybinding and stays fixed.

- **Cursor proxy** (`support/CursorProxy.tsx`), shared by the diff line cursor and the Markdown block
  cursor. Their stops cannot be honest ARIA children — Pierre's lines live in a shadow root, and a
  preview's blocks are real headings, paragraphs and links — so the content container keeps no role and
  no tabindex (links, cards and hunk controls keep their own semantics and Tab order) and a visually
  hidden `role="listbox"` as its first child is the Tab stop (`data-review-surface`, `review-cursor`). It
  owns exactly one `role="option"`, `aria-selected`, whose `aria-posinset` / `aria-setsize` place the
  cursor among the surface's stops and whose name says what the cursor is on (side, line and line text;
  source lines and block text) with a range's extent appended. The name is an `aria-label`, not text:
  text there would turn up in find-in-page, in a copied selection and in text locators. The option's id
  changes with every move, so `aria-activedescendant` changes and a screen reader announces it — no live
  region. It is not multiselectable: a range is one stop described in the name. The proxy takes the
  cursor keys and the focus / blur that light the cursor; it is sticky, zero-height and clipped, so Tab
  never scrolls the content to it, it never shifts layout and its own outline never shows. The container
  draws the ring (`focus-ring-inset` while its proxy has `:focus-visible`). A surface with no stop (an
  empty diff or document) has no proxy. Marking the content itself `role="listbox"` satisfied the a11y
  lint (a tabbable key handler needs an interactive role) but was untrue: a listbox must own options and
  must not own headings or links.
- **Pierre diff line cursor** (`renderers/code/diffCursor.ts`, pure, and `useDiffCursor`). The proxy
  holds a logical `{ cursor: { line, side }, anchor }`; its stops are the rows of the cursor's side. Rows
  come from the parsed diff, not the DOM, so the cursor walks lines a virtualized diff has not rendered:
  the same initially-collapsed layout `renderedDiffLineNumbers` places threads on (git-style context,
  unchanged runs within `COLLAPSED_CONTEXT_THRESHOLD` shown). Context the reader expands with the mouse is
  not on its path. Split: ↑/↓ skip rows without the cursor's side,
  ←/→ switch side where the row has the other. Unified: every row is a stop on its own side (context is
  the new side) and ←/→ do nothing. It starts on the first changed line; a cursor whose line is no longer a stop first keeps its
  row (an old-side context line in the inline layout is that row's new-side stop), and only a line that left
  the diff snaps to the nearest line of its side. Enter / Shift+Mod+M sends the range to the mouse selection's
  own `openSelection` → `selectionComposer`, so anchors are identical and a cross-side range is blocked as
  before; Esc clears a range (and a blocked notice), then leaves to the enclosing `data-focus-row`'s
  primary — the section's collapse toggle, or the file header itself in the single-file layout, never a
  generic first control (there that is Revert file) — or the control before the diff. Tab goes to the nearest card or
  composer at or below the cursor row (revealing it first in a virtualized diff); with none, the browser's
  own order continues into the hunk toolbars, so Keep / Revert / Ask agent stay reachable. A mouse
  selection, the gutter button and Ask agent move the cursor to their line. Only keys the cursor owns are
  `preventDefault`ed, which is how the review tab's plain `J` stays outside the cursor while `V`, `N`, `P`
  and Alt+↑/↓ pass through.
  **Drawing.** The cursor and its range are Pierre's controlled `selectedLines` (its selection skin),
  shown only while the proxy holds focus that `:focus-visible` (a click into code does not light a
  line; the first cursor key does). The value is applied one animation frame after the state change:
  Pierre's `setSelection` moves the gutter utility's `<slot>`, and a slot must never move synchronously from
  an input handler (the WebKit crash guard). In split view the host carries `review-cursor-<side>` and the
  static `unsafeCSS` cancels the selection paint on the other column — Pierre otherwise paints both columns
  of a selected row, and h/l would change nothing visible. A line moves into view with the
  virtualizer's `revealLine(line, side, "nearest")` when virtualized — which keeps the rendered row's own
  height in view (Pierre's line position includes the annotation row beneath it, so a tall card would push the
  line out) and never scrolls past the row's start — else by adjusting the nearest
  scrolling ancestor directly, under the same rule: a row or card taller than the pane is aligned by its start,
  not its end (a row inside the mirrored scroller's transform would
  confuse `scrollIntoView`). The gutter `+` is `tabIndex=-1`: Enter does its job.
- **Focus return.** `ReviewComposer` takes Shift+Mod+Enter as Send now (Mod+Enter Save draft, Esc cancel,
  unchanged) and, when it closes with focus still inside it or lost, calls `onReturnFocus` — the diff
  and the preview focus their cursor proxy (the diff on the line it was opened from), a region surface
  its frame button, Monaco its editor; the preview's cursor block and the frame button are scrolled into view
  (nearest) as focus returns, so a draft edited far below its anchor never leaves the cursor off screen. A draft card's Mod+Enter (save), Esc (discard), Send and Delete do
  the same at the card's own line; a surface without a cursor gets the closest control before the card that is not inside
  another card. A Send that opens its chat keeps the chat's focus: the composer returns focus only when
  nothing else took it.
- **Markdown preview block cursor** (`support/blockCursor.ts`). The proxy is the Tab stop and links
  follow it in Tab order. Blocks are the stamped `p`, `li`, headings, `pre`,
  `blockquote` and `tr`, leaf-most unless a nested block starts on a later line (a parent bullet stays a
  stop). ↑/↓ step blocks, Shift extends over whole blocks, Home/End, Enter / Shift+Mod+M opens the composer
  on the blocks' source lines (the same `lineRange` a stamped text selection resolves to), Esc clears the
  range. The cursor and range are attributes the surface re-applies after each render (deriving the
  proxy's option from the same blocks), drawn with
  `focus-ring` and `bg-primary-subtle` (a table row also takes the background: Chromium draws no outline on a
  `tr`); keyboard focus without a cursor starts on the first visible block.
- **Regions** (image, SVG, PDF page, visual-diff sides). A transparent `<button>` over the media (pointer
  events pass to the drag overlay) is the Tab stop: Enter draws a centred frame (30%), arrows / hjkl move it
  2% within the media, Shift+arrows resize it from its corner (→/← width, ↓/↑ height, 4% minimum), Enter /
  Shift+Mod+M opens the composer and Esc removes the frame (`frameCommand`, pure). The frame lives in the
  same normalized space a drag produces, through the same stamped selection, so `regionDraft` /
  `pdfRegionDraft` anchor it identically.
- **Swipe divider** is `role="slider"` (0–100, `aria-valuenow`): ←/→ and the h/l twins move 2%, Shift 10%,
  PageUp/PageDown 10%, Home/End to the edges (`swipeDividerValue`, pure).
- **Monaco** Shift+Mod+M with an empty selection comments the caret line (`commentLines`): a second,
  keybinding-only action holds `!editorHasSelection`, so the context menu still offers commenting only on
  a selection.

## Reading keys

A file a reader opens in a tab reads from the keyboard (user, 2026-11-20). `RendererView`'s `focusHome`
(only the app's file tab sets it) puts `ResourceEnvironment.focusHome` under the view; there, and only
there, the views' scrollers become reading surfaces — embedded previews (chat cards, the palette, the
questionnaire) keep their Tab order and never compete for a region's landing.

- **One handler** (`support/readingSurface.ts`): `useReadingSurface({ label, sideways, toEdge })` returns
  `role="document"`, its `aria-label`, `tabIndex=0`, `data-focus-default`, `data-key-scope="reader"` and a
  key handler that acts only on the surface itself (an inner control keeps its keys) through
  `@thinkrail/ui/reading` ([[module-ui]]): `readingCommand` (↑/↓ and the j/k twins a line of
  `READING_LINE` 40 px, Space/PgDn and Shift+Space/PgUp a page of `readingPage` — the viewport less a
  line — g/Home and Shift+G/End the ends, ←/→ and h/l sideways where `sideways`) applied by
  `scrollReading`. Letters are the shared, rebindable twins (`arrows.*`, `reading.top`/`reading.bottom`)
  matched through `useReaderKeys()` in scope `reader`, which the app resolves (it includes `arrows` and
  `reading`, [[submodule-web-keybindings]]). The ring is `focus-visible:focus-ring-inset`. Used by JSON,
  notebook, PDF (the pages scroller), CSV (on `TableVirtuoso`'s own scroller, which forwards the props, with
  `sideways`) and the Markdown preview without review. A virtualized view passes `toEdge` for g/G: one
  jump to `scrollHeight` uses the size estimate and stops short of rows taller than it, so CSV calls
  `scrollToIndex` on its first row (start) or last row, which Virtuoso retries as it measures rows. The
  last row aligns to the end plus a line, which the scroller clamps to its true bottom (Virtuoso's sum of
  sub-pixel row heights lands a pixel or two above it).
- **Markdown with review** keeps its block cursor proxy as the Tab stop (`CursorProxy`'s `focusDefault`
  under a focus home) inside a `reader`-scoped scroller. Plain ↑/↓/j/k scroll before they step, as in the
  chat transcript: a block taller than the rest of the view scrolls a line at a time until its far edge
  shows (`scrollBeforeStep`), then the cursor moves to the next block, revealed minimally
  (`stepRevealDelta`); a cursor block wholly off screen re-anchors to the first or last visible one. Page
  keys scroll and keep the cursor while its block shows, else move it to the first visible block; g/G and
  Home/End scroll to the ends with the cursor on the first or last block. Shift extends, Enter and
  Shift+Mod+M comment and Esc clears a range exactly as before (*Keyboard review surfaces*).
  A block's extent for all of this — the scroll, "shows", the reveal of a stepped-to or extended-to
  block and the first visible block a fresh focus takes — is its own: `blockSpan`, i.e.
  `ownReadingSpan` ([[module-ui]]), ends a parent at its first nested stop. A parent bullet's box holds
  its whole sub-list, so measuring the box read the sub-list twice: j scrolled through it on the parent,
  then stepped back up to its first child. Key precedence (`readingCursorKey` in
  `support/cursorKeys.ts`): Enter, `review.surface.comment` and Esc keep the review actions first; an
  exact `reader` match reads next; a shifted twin extends only when no reader key matches exactly. So
  `reading.bottom` rebound to Shift+J goes to the end instead of extending (the rebind has no conflict,
  because Shift-extension is a fallback, not a binding). The transcript and the other reading surfaces
  have no Shift fallback, so an exact match already wins there.
- **Read-only Monaco** (`MonacoEditor`, `readCode`): while the editor is read-only and its text has
  focus (`hasTextFocus`, so the find widget and a focused hover keep every key), ↑/↓ and j/k scroll the
  view one code line and move the caret with it (the caret moves first, then the scroll is set: Monaco's
  cursor reveal would undo an earlier scroll). A caret off the completely visible rows (a wheel scrolled
  away from it) first re-anchors to the start of the first of them going down, the last going up
  (`support/codeReading.ts` `readingAnchor`, then `cursorMove` to the row's start), so the step and
  Shift+Mod+M stay on the text in view. The check compares line and column against
  `getVisibleRanges()`, so a caret on the scrolled-away rows of a long wrapped line is off too; a range
  ending at a wrap column ends before it (that column starts the next, hidden row). Space/Shift+Space
  scroll the view a `readingPage` from where it is (clamped to the file's ends), not from the caret:
  Monaco's `cursorPageDown`/`Up` move the caret a page and only reveal it, so a wheel-scrolled view jumped
  back to it. As in the Markdown preview, the caret stays while it shows, else moves to the start of the
  first completely visible row (`readingAnchor` going down); the scroll is set again after that, since the
  caret's reveal keeps sticky-scroll context lines above it. g/G and Home/End go to the file's ends
  (`cursorTop`/`Bottom`), h/l move the caret like ←/→; PgUp/PgDn and ←/→ stay Monaco's. The press is
  consumed before Monaco types it, so no "Cannot edit" message. The container carries `data-key-scope="reader"` and, while the read-only text
  has focus, `data-text-entry="false"`: the app's text-entry rule then lets plain keys through (hint
  mode's `F`), and its Esc ladder takes Esc back to the Files tree ([[submodule-web-shell]]). An editable
  editor keeps typing every letter.
- **HTML, images, SVG and LFS/binary cards** have no reading surface and no `data-focus-default`, so
  a keyboard open lands on the tab button and F6 on the region's usual target. An HTML frame must never be
  a landing: once focused it owns every key, and F6, Esc, Mod+Shift+E and the global chords die inside it
  (the desktop has no native F6 either). Nor can a focusable wrapper read it: the single view's
  `sandbox=""` frame has an opaque origin and no scroll bridge, so the host cannot scroll it.
  The frame keeps its natural Tab stop (or `frameFocus`'s) and scrolls natively once entered.
