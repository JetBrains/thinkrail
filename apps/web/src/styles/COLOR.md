---
id: web-color
type: submodule-design
status: active
title: ThinkRail colour — one JSON source, generated CSS, semantic roles
parent: module-web
depends-on: [submodule-web-themes]
references: [web-typography]
---

# Colour system

Colour arrives in **two layers**, and a component may only ever name the second one.

```
themes/bundled/*.theme.json    the PALETTE — one file per theme, the only place a hex lives
styles/colors.json             the SEMANTIC layer — what each palette entry is FOR (one file)
styles/colors.schema.json      the editor-facing contract for it
scripts/colors.ts              load / validate / render — the only place a derivation is written
scripts/generate-colors.ts     writes the output; `--check` fails when it is stale
styles/generated/colors.css    GENERATED: the roles, the `@theme inline` map, the effect blocks
themes/runtime.ts              writes the active manifest onto the document root
styles/colorUsage.test.ts      the adoption guard
```

**No colour is written twice.** A role's derivation lives in `colors.json` and nowhere else — not in
`tokens.css` (structure only), not in `index.css` (no `--color-*` at all), not in `runtime.ts` (which
now derives variable names rather than tabulating them). Editing the generated file fails
`bun run colors:check`, which runs in pre-commit and in `apps/web`'s build.

**Variable names are derived, not chosen.** A manifest key writes to its kebab-cased name —
`borderStrong` → `--border-strong`, `editorSelection` → `--editor-selection`. `colors.json` and
`runtime.ts` apply the same rule independently, so a role's `from` and the variable it reads cannot
disagree. There is no lookup table to keep in step, and no more names like `--blue` for `info`.

A **palette entry** answers *which colour* (`--warning`, `--elevated`, `--hint`). A **semantic token**
answers *what for* (`feedback-warning`, `container-elevated-bg`, `text-muted`). Components name roles;
the palette is internal.

```tsx
<div className="bg-container-elevated-bg text-text-muted border-border-default" />  // yes
<div className="bg-[var(--elevated)] text-hint border-border2" />                   // no
```

## Why the split

A theme changes *which* colour a role resolves to without touching a single component, and a role can be
re-pointed once instead of at 160 call sites. It also makes the failure mode visible: `bg-elevated` is
not a Tailwind utility any more, and Tailwind **drops an unknown utility silently** — the element renders
unstyled while its class list claims otherwise. `colorUsage.test.ts` exists because that shipped once.

## The tokens

Declared in `colors.json`, published as utilities by the generator. Every one is used; a token with no
call site is deleted, and so is an alias that can never differ from its neighbour (`border-strong` that
equals `border-default` is not a second weight, it is a second name).

| family | tokens | notes |
| --- | --- | --- |
| Text | `text-default` · `text-muted` · `text-subtle` · `text-disabled` · `text-on-primary` | `text-subtle` (from the `hint` palette key) is the secondary-metadata tier (branch lines, spec role labels); `text-disabled` (the default `text` colour @ 60% — a disabled element inherits its enabled semantic colour, dimmed at the token level) is reserved for genuinely disabled UI text |
| Container | `container-workspace-bg` · `container-sidebar-bg` · `container-terminal-bg` · `container-header-bg` · `container-content-bg` · `container-elevated-bg` | **The opened-document canvas is `workspace`, not `content`**: the Monaco desktop file editor, Pierre phone file, and markdown/spec preview sit on the same surface as the chat column and tab strip, so a document reads as part of the workspace. `content` is the **recessed diff canvas** — Pierre source diffs, rendered diffs, chat code blocks, and the Center Workbench backdrop behind them. `terminal` is a terminal body + xterm canvas (currently sourced from the same palette key as `sidebar`); `elevated` is every raised surface |
| Control | `control-bg` · `control-bg-hovered` · `control-bg-selected` · `control-primary-bg` · `control-primary-bg-hovered` · `control-primary-text` · `control-border-default` · `control-border-active` · `control-disabled-bg` · `control-disabled-text` · `control-disabled-border` · `control-primary-disabled-bg` · `control-primary-disabled-text` · `control-destructive-bg` · `control-destructive-bg-hovered` · `control-destructive-text` · `control-destructive-disabled-bg` · `control-destructive-disabled-text` · `control-soft-primary-bg-hovered` | The three `control-primary-*` tokens are the primary button/control, and they are **per-theme derivations like every other role** — `control-primary-bg` (from `accentSolid`, the opaque fill a theme may brighten independently of `accent`) fill, `control-primary-bg-hovered` (from `accentHover`) hover fill, `control-primary-text` (from `onAccent`) label. `accentHover` is the accent's **hover step**, its own manifest key so a theme owns that step: a primary button hovers to `control-primary-bg-hovered` (a colour token), never `hover:opacity-*`. `bg-control-primary-bg` equals `bg-primary` only where a theme sets `accentSolid` to its `accent` (Dark, the Minimal pair, High Contrast Dark); Light and High Contrast Light keep a brighter fill. Button focus is the outset `focus-ring` (see *Focus ring*), so a 1px gap separates it from a `primary` fill. **Destructive** mirrors the primary trio with its own manifest keys: `control-destructive-bg` (from `danger`), `control-destructive-bg-hovered` (from `dangerHover`, a colour step, never `hover:opacity-*`) and `control-destructive-text` (from `onDanger`, chosen per theme to clear AA on both fills — `themes/schema.test.ts`), with `control-destructive-disabled-bg|text` as the same two @ `strong`. **Soft-primary** rests on `primary-subtle` with a `primary-soft` border and hovers to `control-soft-primary-bg-hovered` (accent @ `wash`) plus a `primary-muted` border — not to `primary-soft`, where Light's accent label drops below AA; `themes/schema.test.ts` holds the accent label to AA on both tints over every surface a button sits on (the recessed `content` canvas is excluded: plain accent text there is already at the AA edge in Light). `control-bg-hovered` is pointer hover only; `control-bg-selected` is the persistent selected/open/active/highlight fill (currently the same palette source). `control-border-default` is the resting form-control border; `control-border-active` (from `borderStrong`) is the **stronger neutral** border of an *active* control — an open selector (`data-[open=true]`), and a focused text input/textarea. It is the border only: a focused text field also shows the outset `focus-ring`, so both are visible (accent = focus, neutral-strong = active). A shared button's pressed state is **not** a border swap: it looks exactly like its hover (`packages/ui` Button system). Never on inactive/default controls, nor on selected nav rows, tabs, or static surfaces. **Disabled is a first-class control state**, not an opacity utility: **a disabled element inherits the same semantic colour it uses when enabled, resolved at the `strong` (60%) alpha step** — derived at the token level so background, text, icon and border keep explicit ownership and nested content is never dimmed. So the disabled roles are the enabled ones @ 60%: `control-disabled-bg` (from `input`, i.e. `control-bg`), `control-disabled-text` (from `text`, i.e. `text-default`), `control-disabled-border` (from `border`, i.e. `control-border-default`), and the primary pair `control-primary-disabled-bg` (from `accent`) + `control-primary-disabled-text` (from `onAccent`, i.e. `control-primary-text`). There are **no** dedicated `disabled` / `primaryDisabled` / `onPrimaryDisabled` palette keys — a disabled state never carries a colour of its own. Text/icon-only controls take just `control-disabled-text`; non-control disabled text stays on `text-disabled`. Do **not** use `disabled:opacity-*` on a component (it dims nested content and bypasses token ownership; `colorUsage.test.ts` enforces it). **One documented exception**: the composer's send pill is a primary control that is *inert* most of the time (empty draft), and a 60% accent block there pulls the eye to a control that cannot act — so it rests on `control-bg-selected` + `control-disabled-text` and the switch to the full accent fill is the "ready" signal (`chat/SPEC.md`, *Composer trailing controls*). Any other disabled primary control keeps the 60% pair |
| Border | `border-default` · `border-muted` | |
| Primary | `primary` + `primary-subtle` · `-soft` · `-muted`, `on-primary-soft` | |
| Focus | `focus-ring` | the keyboard focus indicator, from `accent` (full in a light appearance, `firm` 80% in a dark one); its own role so it can diverge from `primary`. Use it only through the focus utilities (*Focus ring*) and the active region's line and frame (*Active region*) |
| Feedback | `feedback-{info,success,warning,error}` + the `-subtle` / `-muted` steps in use | a solid border is the solid colour, so there is no `-border` tier |
| Chat bubble | `bubble-user-bg` · `bubble-user-border` | tinted from the manifest's own `bubbleAccent`. The standard and High Contrast palettes ship it **equal to their `accent`** — the user bubble wears the brand colour; the Minimal palettes re-point it to a neutral grey so user content does not compete with action/attention colours. That separate key is the knob (per `themes/SPEC.md`): a theme decides how the bubble reads without touching a component |
| Effects | `overlay` · `sunken` | written per light/dark by the theme engine |
| Strict-consumer editor roles | `editor-selection-bg` · `editor-selection-text` · `editor-selection-highlight-bg` · `editor-find-match-bg` · `widget-shadow` | `publish: false`; Monaco/xterm read them directly and no Tailwind utility is emitted |
| Media | `media-checker-tile` | `publish: false`; the transparency checkerboard tile that `index.css`'s `.media-backdrop` paints behind every image and vector preview, derived from `text` at the `soft` (20%) step so it is light-on-dark in a dark theme and the conventional `#ccc`-on-white in a light one — a dark logo on a transparent PNG must never read as "no image" |
| Categorical | `series-1` … `series-8`, `ramp-1` … `ramp-4` (+ `publish: false` `ramp-5`) | the data-visualization palette; see *Categorical series* |

## Categorical series

Charts need hues that tell categories apart, which no semantic role was for. The categorical roles are
**derived from palette entries every theme already has** (option A of the session-insights decision map),
so no manifest changes and older user themes keep working; a role's `from` may name a manifest's syntax
or ANSI entry as `syntax.<key>` / `ansi.<key>` (`scripts/colors.ts` maps them to the runtime's
`--code-*` / `--ansi-*` variables). When themes need to differ on a series, it gets its own manifest key
(step 5 below).

| role | from | reads as | session insights uses it for |
| --- | --- | --- | --- |
| `series-1` | `info` | blue | search and discovery tools |
| `series-2` | `syntax.type` | orange (teal in High Contrast Dark) | writing tools |
| `series-3` | `syntax.annotation` | violet (pale yellow in High Contrast Dark) | model calls; JSON booleans |
| `series-4` | `warning` | amber | shell runs |
| `series-5` | `ansi.cyan` | cyan | reading tools; JSON strings |
| `series-6` | `ansi.magenta` | magenta | subagents |
| `series-7` | `syntax.tag` | green (blue in High Contrast Dark) | planning tools (`todo_*`, `spec_*`) |
| `series-8` | `ansi.brightBlack` | neutral grey | everything unclassified |
| `ramp-1` … `ramp-5` | `ansi.blue` at `soft` · `muted` · `strong` · `firm` · full | one hue, low → high | the trace overview's activity density; the transition matrix's cells (1–4); the context chart's cache split (1, 2, 4) |

- A series means nothing on its own: the legend next to the chart names it. `series-1` and `series-4`
  share hues with `feedback-info` / `feedback-warning`, so a chart never encodes success or failure with a
  series; failures use `feedback-error`.
- Call sites: `thinkrail-extensions/session-insights/web` — `trace/TraceTree.tsx` (`text-series-n` icons,
  `bg-series-n` legend swatches), `details/JsonViewer.tsx` (JSON value types), the turn cards' badge icons
  (subagents `text-series-6`, plan steps `text-series-7`, skills `text-series-5`; their words stay muted
  text — Insights colours marks, never words or counts, [[module-ext-session-insights]] § Decisions), subagent roles (`trace/roles.ts`
  hashes a role onto a series for its text, icon and lane), the SVG share bars of the errors section and
  the subagent tab (`fill-series-n` beside `fill-feedback-success` / `fill-feedback-error`), and the
  canvases of the trace, the turn strips, the timeline and the subagent waves
  (`trace/palette.ts` reads `--series-n` and `--ramp-n`). The timeline's who-blocks band reuses series by
  actor (you `primary`, model `series-3`, tool `series-4`, subagent `series-6`, background `series-2`);
  its legend names them. Plan bands use `series-7` (planning), skills `series-5` (workflow) or `series-1`.
  The context chart maps a request's categories onto series (`context/look.ts`: tools `series-8`, system
  `series-1`, skills `series-5`, summaries `series-7`, your messages `primary`, replies `series-3`, tool
  results `series-6`, thinking `series-2`; its waffle and legend as `bg-*`; the host's Context tool,
  `apps/web/src/panels/contextPaneModel.ts`, mirrors it and adds project context `series-2`, free space
  `control-bg` and the auto-compact reserve `feedback-warning-muted`) and its cache split — the
  strip, its own *Cache* legend group and the request diff's share bars (`fill-ramp-n`) — onto the
  sequential ramp (read `ramp-4`, written `ramp-2`, uncached `ramp-1`): a share, not a verdict, so
  `feedback-error` marks only misses; the cache-read level is a dashed `text-default` line and each model's
  context window a dashed `text-muted` one (dotted when it is the largest observed); the cost chart draws calls in `series-3` with the context as a `feedback-warning` line; the
  files matrix marks edits `series-2`, writes `series-4`, reads `series-5` and failed edits
  `feedback-error`. The statistics' usage chart stacks models by rank onto `series-3`, `-1`, `-5`, `-2`,
  `-7`, `-4` (projects onto `-1` … `-7`), the rest `series-8`, pi's subagent mirror `series-6` and other
  usage `text-subtle`, with spend outside pi's total as a dashed `series-6` outline and change markers in
  `feedback-warning`; the hotspot list's read · edit · write bar reuses the files matrix's
  roles (reads `series-5`, edits `series-2`, writes `series-4`); a finding's Wilson bar is
  `feedback-error` with the rule's threshold in `feedback-warning`.
- The statistics' action sequences colour activities by family: searches and web `series-1`, reads
  `series-5`, edits `series-2`, every shell run (tests, builds, linters, git, other) `series-4`, plans
  and specs `series-7`, subagents `series-6`, questions to you `primary`, skills `series-3`, MCP and the
  rest `series-8` (`stats/activityLook.ts`: swatches `bg-*`, process-map frames `border-*`, edges
  `stroke-*`). The transition matrix's cells use the ramp's first four steps by share (with the context
  chart's cache swatches and share bars, the DOM's only ramp users, so `ramp-1…4` are published;
  `ramp-5` stays canvas-only), its after-error dot
  `feedback-error`. "What follows an error" draws recovery in `feedback-success`, failures in
  `feedback-error` (another failure on `feedback-error-muted`), the other states on their family's series
  and outcomes `feedback-success` / `feedback-info` / `feedback-warning` / `text-subtle` (recovered, later,
  never, ended) — outcomes, so the feedback roles are the meaning. Slice and session comparisons mark side A
  `series-1` and side B `series-6`; verdicts are plain text (distinguishable ones `text-default`, the rest
  `text-subtle`), never a feedback-coloured pill.

## Focus ring

Keyboard focus has one look: a 1px `focus-ring` outline from the `index.css` utilities. A base rule
gives every `:focus-visible` element the outset ring, so no element falls back to the browser's ring;
`outline-none` opts out, so it is allowed only beside another indicator: a `focus-ring*` utility, a
`focus:` / `data-[selected=true]:` / `data-[highlighted]:` background (menu and list rows), or an entry
with its reason in the test's exception list (a frame that draws the ring for its field, a `tabIndex=-1`
programmatic target, a list's only text field). Apply the utilities explicitly as
`focus-visible:focus-ring` or `focus-visible:focus-ring-inset`; a container that shows focus for a child
uses `has-[:focus-visible]:focus-ring`, and also `focus-visible:focus-ring` if it can take focus itself.
When the container holds other focusable controls with their own ring, scope it to the field
(`has-[textarea:focus-visible]:focus-ring`) so one focus never shows two rings.

- **Outset** (`focus-ring`, 1px gap) is the default.
- **Inset** (`focus-ring-inset`) is only for a borderless element that sits flush in an
  `overflow: hidden` or scrolling container, or in a flush strip where an outset ring clips: tabs, tree,
  list and menu rows, ghost icon-only buttons in header strips. Never on an element with its own border:
  the inset ring covers it.
- **Deep inset** (`focus-ring-inset-deep`, 4px in) is for a tab that draws an active underline or edge
  border: the ring clears both, so focus reads apart from the selected underline.
- **Resize handles** show focus on the divider itself: the 1px line becomes a 3px `focus-ring` line. A ring
  around the handle would frame its invisible 9px hit area, which reaches into the next panel. The handle
  hides its outline with `outline-hidden`, not `outline-none`: forced colors paint the divider's background
  as Canvas, and `outline-hidden` keeps a system-colour outline there.
- **Text fields** (input, textarea, composer shell, inline rename) keep the `control-border-active` border
  swap and add the outset ring.
- **Settings rows** (and their tree items) show focus as a whole row: `focus-ring-row` fills the row with
  `primary-subtle` and draws a 2px `focus-ring` bar on its left edge, an inset shadow, with a transparent
  outline that forced colours paint. It is a focus utility like the rings, applied as
  `focus-visible:focus-ring-row` and kept with `has-[:focus-visible]:focus-ring-row` while focus is inside
  the row, so a focused Reset or option keeps its own ring on top of the row fill
  ([settingsKit/SPEC.md](../settingsKit/SPEC.md), *The model*). A control being edited inside the row adds
  `focus-ring-editing`, a 1px `focus-ring` outline 3px out around the whole control: a deliberate second
  frame — the ring says which option, the frame says the arrows now change this value.
- **Selected and focused** stay apart: where selection draws an accent border or ring, focus uses the
  outset ring, so the gap shows which row has focus. Where the focusable child fills the selected row and
  an outset ring would spill into the next row (Specs tree rows), the row drops its selection ring while a
  child has focus (`has-[:focus-visible]:ring-0`); removing a ring is not a focus style.

No component writes its own `ring-*` or `outline-*` focus style; `styles/focusUsage.test.ts` enforces this,
and `themes/schema.test.ts` holds `focus-ring` to APCA Lc 45 on every resting surface and `hover`.
A full-accent ring is too loud on dark surfaces, so dark appearances take accent at the `firm` (80%)
step through the role's `darkAlpha`; that still clears Lc 45 there, while light accents need full strength.

There is no `text-strong` and no `text-link` utility: they duplicate other tokens, and `--text-link`
exists as a variable for `global.css`'s bare-anchor fallback alone. That fallback lives in the CSS base
layer so an explicit semantic text utility on a link-shaped control always wins the cascade.

## Active region

The focus ring says which control has the keyboard; the active region says which pane does. A region is
a `[data-region]` root (the top bar, the Project Home projects pane, each workbench group) and the shell
marks the one holding focus `data-region-active` ([shell/layout/SPEC.md](../shell/layout/SPEC.md),
*Arrangement and accessibility*). It wears a 2px **accent line** along its top edge (its tab strip or
pane header) for as long as it is active; nothing else about it changes, and no other region is touched.
A region root that holds focus itself (Esc leaving a field, F6 into an empty group) draws no focus ring:
the line already says the pane has the keyboard and nothing inside is selected.
When the keyboard brings focus into a region, or a first `F6` points out the current one, the shell sets
`data-region-flash` there, which draws a 1px **frame** inside its edges: held ≈1 s, then a 0.5 s fade,
with no fade under `prefers-reduced-motion` (when it flashes is the shell's, *Global chords*). Both are
`focus-ring`, not a role of their own: they are the keyboard-focus signal at pane scale, so they share
its colour and its contrast floor. Both are pointer-transparent pseudo-elements in `index.css`, drawn as
borders so forced colours keep them; each root is positioned and `isolation: isolate`, so they paint over
the region's own content but never over another region, a portal, a toast or a resize handle. A region
holding a window layer (the expanded composer) draws neither: the layer covers the workbench, so its
own focus ring is the signal ([shell/layout/SPEC.md](../shell/layout/SPEC.md), *Regions*).

No region is dimmed. A veil that muted every region but the active one (`region-inactive-scrim`, 40% /
60% of the workspace canvas) shipped first and was removed at the user's request (2026-11-14): the fade
was too strong. Mark the active region; do not dim the others.

A Settings search jump flashes the row it lands on (`data-setting-flash`,
[settingsKit/SPEC.md](../settingsKit/SPEC.md)) with a `primary-soft` **background**, held about 0.8 s
and faded over the rest of 1.6 s into whatever the row shows underneath, static under
`prefers-reduced-motion`. It is one step above the focused row's `primary-subtle` fill, so it reads on the
row the jump focused; a `primary-subtle` flash vanished into that fill. It is a highlight, not a focus
signal: the row already shows `focus-ring-row`, so the flash never draws a ring.

## Transparency: one form only

**A tint is a token, mixed `in srgb`, on the alpha scale.**

```
subtle 10%   ·   wash 12%   ·   soft 20%   ·   muted 40%   ·   strong 60%   ·   firm 80%
```

`wash` (12%) is the feedback-surface fill step (`feedback-*-subtle`), kept one notch above `subtle`
(10%) so `primary-subtle` and `bubble-user-bg` stay at 10% while feedback backgrounds read at 12%.

Tailwind's `/40` opacity modifier is **not used on colour utilities**. It mixes `in oklab`, so the same
nominal percentage rendered differently depending on whether it came from a class or a token — and the
numbers drifted (10, 12, 15, 16, 25, 30, 35 and 50 were all live at once). A new tint is a new token on
the scale, never a new number in a class name.

## Non-CSS consumers

Monaco, Pierre, xterm and mermaid cannot wear a class for their painted internals. Monaco, xterm,
and mermaid read tokens through `getComputedStyle` and rebuild after the `[data-theme]` swap; Monaco now
has only `EDITOR_THEME` and paints desktop files on `container-workspace-bg`. Pierre's open Shadow DOM
inherits one `.pierre-code-surface` custom-property bridge: `THINKRAIL_PIERRE_THEME` maps Pierre's token
kinds to the existing `--code-*` syntax roles, while `--diffs-bg*`, number foregrounds, and
addition/deletion bases map to the workspace/content canvas, muted text, and feedback success/error roles.
Those values remain live variable references, so Pierre needs neither a per-theme registration nor a
re-highlight after a swap. The composer's editable code blocks take token ranges rather than Pierre's markup: each range is
a `data-code-token` attribute naming its `--code-*` role, which `index.css` maps to that variable. Chat and Pierre diffs keep the live CSS-variable form of that table, while Monaco resolves the same variables
to hex for its strict theme API. All consumers therefore name the same semantic tokens everything else does, with one name per value.
The roles these consumers *share* with components (`--container-*-bg`, `--text-muted`) stay published and
mapped in `@theme inline`; the ones **only** they read (`--editor-selection-*`,
`--editor-find-match-bg`, `--widget-shadow`, and the stylesheet-only `--media-checker-tile`) are
`publish: false` and unmapped — a utility nothing can use is dead weight. Values that strict JS consumers
need reach them canonicalised to hex via `cssColorToHex` (`@thinkrail/ui/theme`, re-exported by `lib`),
because the built CSS is minified and Monaco/xterm accept hex only. Canvas consumers (the session-insights
trace) resolve a role through a probe element's computed `color` — an absolute colour even for a
`color-mix()` role — and canonicalise that, so canvas never parses `color-mix()` itself; they re-read on
the `[data-theme]` swap (`onThemeSwap`).

**What they do NOT cover, deliberately.** Each of these libraries paints far more than we hand it, and
the remainder comes from its own built-in palette:

| consumer | we set | the rest comes from |
| --- | --- | --- |
| Monaco | desktop file canvas/foreground/gutter; active + inactive line numbers; cursor + both selection colours; current-line fill/border; indent guides; bracket match + six bracket-pair colours; word/selection/find highlights; sticky-scroll canvas/shadow; fold/whitespace paint; editor + hover widgets; menu, quick-input and input surfaces/states; focus border; widget/scrollbar shadows + slider states; every Pierre token rule | `vs` / `vs-dark` / `hc-black` / `hc-light` via `inherit: true` — suggest/peek/debug, minimap and other unlisted specialist surfaces |
| Pierre | file/diff canvas and gutter, foreground/line numbers/selection, syntax variables, success additions, error deletions, separator/annotation surfaces, code family/size | Pierre core layout/effects for properties not bridged; no `@pierre/theme` preset is applied |
| xterm | background, foreground, cursor, both selection colours, all 16 ANSI | xterm defaults for `cursorAccent` and `selectionInactiveBackground` |
| mermaid | the `themeVariables` map in `thinkrail-extensions/visualize/web/mermaid.ts` | mermaid's `base` theme for anything absent from that map |
| session-insights trace canvas | every colour it paints, from the roles in `trace/palette.ts` | nothing — it draws no colour of its own |

This is a bounded, accepted gap, not an oversight. Monaco alone exposes ~200 colour keys; enumerating
them would be a large and brittle surface, and the base is chosen from the manifest's appearance and
contrast metadata, so it is never wildly wrong. If a theme ever looks off in one of these widgets, the
fix is to add that specific key — not to adopt the whole surface.

## Adding or changing a colour

Every case is a JSON edit followed by `bun run colors:generate`.

1. **A theme should look different** → edit `themes/bundled/<theme>.theme.json`. Nothing else changes,
   and no regeneration is needed: manifests are read at runtime.
2. **A role should point somewhere else** → change its `from` in `colors.json` (a palette key, or a
   `syntax.` / `ansi.` entry).
3. **A new role** → add it to `roles` with `from`, an optional `alpha` step, and `publish`
   (`true` → a Tailwind utility; `false` → read directly by Monaco/xterm/mermaid/`global.css`).
4. **A new tint** → an `alpha` step from `scale`, never a `/N` at the call site. If the step itself is
   new, add it to `scale` — that is a design decision, and it is made once.
5. **A role two themes must be able to differ on** → it needs its own manifest key. Add it to
   `THEME_COLOR_KEYS` and `theme.schema.json`, and to every bundled manifest, then point a role at it. The
   generator refuses to run while a role names a key that does not exist, or a key no role reads.

Never: a raw hex or `rgb()` in a component, an inline `style` object, a `bg-[var(--palette-entry)]`
escape hatch, or a second name for a value that already has one.

## What is pinned by tests

`styles/colorUsage.test.ts` scans app source, `packages/ui`, and every
`thinkrail-extensions/*/web` tree through the shared build-time source scanner. It fails when:

- a colour utility names a token that `@theme inline` does not publish (the silent-drop bug);
- a component contains a raw hex, `rgb()` or `hsl()`;
- a component reaches a palette entry through `bg-[var(--…)]`;
- a `/N` opacity modifier appears on a colour utility;
- a declared token has no call site, or a published utility has no token;
- the committed generated files do not match what `colors.json` renders.

`themes/schema.test.ts` additionally pins the **contrast floors**, and those deserve stating here
because two of the lines are our judgement rather than the standard's:

- on every RESTING surface (`background`, `content`, `sidebar`, `header`, `elevated`, `input`) text
  meets WCAG AA in full — 4.5 for body and the `text-muted` tier;
- the deliberately quiet `text-subtle` / `hint` tier remains visible at **3.0** on every resting surface;
- on the transient HOVER surface the floor is **3.0**, not 4.5;
- the `hover` fill — the palette source of `control-bg-hovered` / `control-bg-selected` — stays
  **distinguishable from every resting surface**: ≥ **1.15** against all six. No canvas is exempt:
  interactive fills reach each of them (the content canvas hosts PlanPane's rows and the workbench
  backdrop's controls; `input` is the resting fill hovered controls swap away from).

WCAG has no "transient state" allowance, so the hover tier is a line we drew deliberately. These themes
lift the row background toward the text colour on hover, and holding that to 4.5 would have forced a
theme's signature accent toward a washed-out tint just to survive the hovered row. 3.0 keeps hovered
text comfortably visible while leaving the themes recognisable.
Revisit it if strict AA across every state ever becomes a requirement.

The distinguishability floor is equally ours: WCAG has no adjacent-fill metric at all. It exists
because High Contrast Light shipped `hover` at 1.05:1 against its own sidebar — selected
project/workspace rows were indistinguishable from the panel — while every legibility check stayed
green; review of that fix then found Light shipping `hover == content` outright, so PlanPane's
hovered rows vanished the same way. 1.15 is the line that separates a visible fill from an invisible
one; every bundled theme clears it on all six surfaces (the weakest live pair is Light's
hover-on-content at 1.165).

`themes/runtime.test.ts` pins application; `themes/editor.test.ts` pins the syntax-variable map. See [`themes/SPEC.md`](../themes/SPEC.md) for the manifest itself and
[TYPOGRAPHY.md](./TYPOGRAPHY.md) for the parallel type system.

## Scope: the app and its UI SDK/extensions

`apps/website` — the public landing page — has its own stylesheet with its own hardcoded colours and
fonts, and shares nothing with this system. That is deliberate: it is a static marketing page on GitHub
Pages with no theme switching, no runtime, and no reason to carry a token layer. Do not "fix" it by
importing from here; if it ever needs to match the app, the move is to extract a small shared token
package, not to reach across apps.
