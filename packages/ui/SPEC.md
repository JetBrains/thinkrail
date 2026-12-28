---
id: module-ui
type: module-design
status: draft
title: Shared host UI primitives
parent: architecture
depends-on: [module-contracts, module-locales]
references: [web-color, web-spacing, web-typography]
---

## Responsibility

The owned shadcn/Radix primitives shared by the app and extension web halves. Presentational only:
feature state, theme selection, and token generation stay with the app.

## Boundary

Primitives expose per-file `@thinkrail/ui/<primitive>` subpaths, not a root component barrel; this keeps
lazy chunks independent and preserves the shadcn convention. `./utils` exposes `cn`; `./keyboard` exposes
`isImeComposing`, `yieldEscapeToIme`, the platform modifier (`isApplePlatform`, `hasPlatformModifier`:
Cmd on Apple, Ctrl elsewhere — shared so the app's shortcuts and an extension's card read one definition)
and the pure chord primitives: `chordPressed(chord, event, platform, { ignoreShift })` (physical `code`
or typed key, exact modifiers, `Mod` = ⌘ on Apple and Ctrl elsewhere, no Alt chord under AltGraph off
Apple — the app's keybinding matcher delegates to it, so the two cannot drift), `chordCaps`, `keyCap`,
`codeLabel` (a code's US label), `ariaKeyShortcuts(chords, platform)` (one platform's modifier names, never
Meta and Control both; the numpad Enter reads `Enter`, so a pair announces once), `isTypingChord`, `ARROW_TWIN_COMMANDS` (`arrows.left/down/up/right`, H/J/K/L
by `code`, in shared scope `ARROW_TWINS_SCOPE`) and `twinArrow(id)` (the arrow a matched twin stands for). `./reading` is the
one definition of reading keys, shared by the chat transcript and the resource renderers' reading
surfaces: `READING_COMMANDS` (`reading.top` G and `reading.bottom` Shift+G by `code`, shared scope
`READING_SCOPE`), `readingCommand(event, keys, local?)` (a line, a page, an end or a step sideways from
the arrows and their twins, Space/Shift+Space, PgUp/PgDn, Home/End and g/G; modified, shifted and composing
presses pass), `READING_LINE` (40 px) and `readingPage` (the viewport less a line), the pure
scroll-before-step geometry — `scrollBeforeStep` (scroll a line, clamped to the item's far edge, until
that edge shows; then 0 and the cursor steps) and `stepRevealDelta` (the least scroll showing a stepped-to
item: all of it when it fits, else its near edge plus a line) over `ReadingSpan`s, `spansOverlap`,
`ownReadingSpan(stop, next)` (a stop's own extent: its box, ended where the next stop begins when that
stop is nested inside it, so a parent never counts its children's height) — and
`readingScrollTarget` / `scrollReading` for a plain scroller. `./local-keys` is the seam an element matches its
rebindable local keys through, whoever renders it (the app, resource renderers, an extension card):
`useLocalKeys(scope, defaults)` returns `{ match(event, { ignoreShift, textEntry }), caps(id), label(id),
aria(...ids) }` (`label` joins the caps the platform's way, `""` when unbound; `aria` lists every chord of
the ids for `aria-keyshortcuts`) over the
effective chords `LocalKeymapProvider` supplies (the app's resolved table), or over `defaults` when no
provider is mounted or it lacks the scope — the `./fonts` pattern of a host-published signal with a
standalone default. `match` returns the first exact match; `ignoreShift` only adds a fallback after it —
a shifted press may match a chord that does not require Shift — so a binding that requires Shift keeps
it and never shadows the exact match of its unshifted twin (`chordPressed`'s `ignoreShift` relaxes Shift
the same one way). `match` ignores an IME composition and a typing chord in text entry (the provider's
`isTextEntry`, else inputs and contenteditable — `textEntry` overrides that verdict for a caller that
knows a press edits nothing, as the history search's `Delete` at the end of its query); `defaults` must be a stable module constant. `./focus` exposes
the one tabbable-control selector (`TABBABLE_SELECTOR`, which includes a `<details>` element's own
`<summary>`, natively tabbable), `focusFirstControl(container)` (the first
control, focused with `preventScroll`), shared by the app's focus recovery and reveal moves and the
resource renderers' reveal of a comment card, the one default-focus rule — `canFocus` (connected,
rendered, not inert or disabled, tabbable or carrying a `tabindex`), `focusTarget` (the element, else its
first such control) and `defaultFocusTarget(container)` (the innermost `FOCUS_DEFAULT_SELECTOR`
marker's target, then an outer one's), which the shell's region landings and a keyboard open's tab
content share, and by which `./toolbar` picks its controls — and `focusAndReveal(element)` — focus with `preventScroll`,
then scroll only the nearest vertically scrolling ancestor just enough (`revealDelta`, the outline
included) to show it, never `scrollIntoView`'s every ancestor — which the ask card, the chat and the
shell's Esc landing use for a waiting question's controls (`scrollsVertically` is its scroller test) —
and its horizontal companion `revealHorizontally(element)` (no focus; the nearest ancestor that
`scrollsHorizontally`, same `revealDelta` along the x axis), which keeps the ask card's selected question tab
in view inside its strip and a toolbar's newly focused control in view (a vertical toolbar uses
`focusAndReveal`); `./theme` exposes
`onThemeSwap`, a DOM MutationObserver subscription to the completed `data-theme` signal, with
explicit cleanup, and `cssColorToHex` (a computed colour — `rgb()`, `rgba()`, `color(srgb …)` or a
named colour — canonicalized to hex, `""` when unparseable), which strict consumers such as Monaco, xterm
and extension canvases take instead of a token's raw `color-mix()`. It knows nothing about the theme
catalog or preferences. `./fonts` is the same seam for
the font settings: `onFontsChange` / `fontsRevision` over the `data-fonts` signal, `resolveFont(className)`
(the computed family, size, weight and ligatures of a generated typography class, for surfaces that take
fonts as JS options), `fontsLoaded` (resolves once the faces for that family, size and weight have
loaded), and `watchFont(className, fields, onChange)` — how such a surface follows the class: the latest
change wins once its faces load, a change to none of the listed fields is skipped, and a new face set (the
`data-font-faces` signal) re-applies an unchanged font. It knows nothing about the settings or the runtime
that publishes them.

Workspace imports may reach `contracts` and `@thinkrail/locales/react` (the shared i18next instance, for
primitive-owned strings such as the dialog's screen-reader Close and the toast's Dismiss label) only. External dependencies are React, Radix, vaul (the drawer), cmdk,
react-resizable-panels, Remix Icon, class-variance-authority, clsx and tailwind-merge. Host internals,
pi, app stores, transport and theme runtime are forbidden. Tokens remain global CSS variables generated
under `apps/web/src/styles`; utilities follow [[web-color]], [[web-spacing]] and [[web-typography]].
The app's Tailwind sources and adoption guards include this package and extension web halves.

## Toolbar navigation

`./toolbar` exposes `Toolbar`, `ToolbarRoving`, `handleToolbarKeyDown`, `syncToolbarTabStop` and the
pure `toolbarStep`.
`Toolbar` is a layout-neutral, labelled `role=toolbar` container with one roving Tab stop. Its controls
are `./focus`'s `TABBABLE_SELECTOR` plus any `[tabindex]`, filtered by `canFocus` and the toolbar's own
rules: not `aria-disabled`, not `aria-hidden` or inert between the control and the toolbar, visible, and
not inside a nested toolbar. Text fields (`input`, `textarea`, `select`, contenteditable — a text-entry
combobox included) are outside the roving order and keep their own Tab stop, so Tab and Shift+Tab never
trap the keyboard in a field that owns the arrows. The first control is the initial stop; focus and a
`pointerdown` (WKWebView never focuses a clicked button) move it, and descendant, disabling and
visibility changes repair it without activating a control or stealing focus. While an ancestor is
`aria-hidden` or inert (a Radix modal's `hideOthers`) or the toolbar is not rendered, nothing is re-synced,
so the remembered control survives the modal; a removed one falls back to the first. Arrows (←/→, or ↑/↓
for a vertical toolbar) wrap and Home/End reach the ends, moving focus with `preventScroll` and revealing
it only in the nearest scroller (`revealHorizontally`, `focusAndReveal` when vertical). A key it takes is
prevented and stopped; it takes none when fewer than two controls are eligible, so the surface around a
one-control toolbar keeps ←/→. It ignores a `defaultPrevented` key (local commands run first), an IME
composition, a modified plain key, text entry, and keys from a nested toolbar or a portalled menu; it
handles neither Escape nor Tab, declares no key scope and never hides a control, so the Esc ladder,
hint mode and the transcript's Tab rules see the page as before. Header keys are locked (arrows and
Home/End), so `Toolbar` matches no letters; `handleToolbarKeyDown(event, { selector, key })` lets a
surface with its own Tab stop borrow the movement — the auxiliary rail passes its rail selector and the
arrow its rebindable twin resolved to (`twinArrow(keys.match(…))`, any modifiers), else the plain key is
used. `ToolbarRoving` (a context, `true` by default) set to `false` renders every `Toolbar` beneath it as
the plain container — no Tab-stop sync, no keys — for embedded chrome whose host owns ←/→ (the
questionnaire's previews); it is set per mount, and a dialog opened from inside may set it back.
`Toolbar` forwards its React 19 DOM ref, callback cleanup included, so a measured header keeps its
measurement owner. Every `role=toolbar` in the web sources is this primitive unless
`apps/web/src/styles/toolbarUsage.test.ts` names it with a reason (the rail, the pull-request filter
chips, session insights' request list). None of these exports owns feature state or layout styling.

## Button system

`button` is the one implementation of an action button: `Button` (text, optional `iconLeft` /
`iconRight`), `IconButton` (icon only — `label` is required and becomes both the `aria-label` and the shared
`IconTooltip`), `InlineButton` (see *Inline actions*), and `buttonVariants` for a non-button element that must look like one (a link) — it
returns the same merged class list the components render, compounds resolved — with
`buttonDataAttributes` giving such an element the same `data-slot` / `data-variant` / `data-size` /
`data-icon-only` / `data-selected` contract the components render (the panel tool rails, the Monaco
comment widget), and `withIconClass(Icon, classes)` for a tinted or animated glyph (a success check, a
working pulse) — created once at module scope, never during render, so the icon keeps its identity. Neither
component accepts a native `title`: an explanation is `tooltip` (on `IconButton` it overrides the label's
tooltip text), rendered through the same `IconTooltip`, so it also shows on a disabled button — the
place a reason for being unavailable matters most. While `disabled`, a button moves its tooltip trigger to
the `wrapTrigger` span automatically, so the tooltip survives the disabled button's `pointer-events:
none`; the value, not the prop's presence, decides, because a Radix trigger such as
`DropdownMenuTrigger asChild` injects `disabled={false}` into every child and a wrapper would take a
text button's `min-w-0` truncation away. The button element remounts inside the span when `disabled`
flips; an explicit `wrapTrigger` keeps the span permanently (and isolates a second Radix trigger), and
`wrapTrigger={false}` opts out. Every
ordinary action in the app, the renderer package and extension web halves renders through it; a raw
`<button>` carrying a button skin is rejected by `apps/web/src/styles/buttonUsage.test.ts` unless that
test's documented specialized list names it.

When disabled (including loading), a string tooltip that differs from the button’s label also becomes
`aria-description` on the native button. An explicit caller description wins. Rich tooltip content
needs a caller-supplied accessible description. Native disabled behavior and hover tooltips remain intact.

- **Variants** (exactly five): `primary` (accent fill — the main action of a surface), `soft-primary`
  (accent tint + accent text; also the former transparent "green ghost" actions outside metadata lines), `outline` (neutral bordered),
  `ghost` (no surface, muted text, neutral hover fill — the default for `IconButton`), `destructive` (danger
  fill; confirms irreversible actions). A call site picks the variant that matches the action's existing
  look; there is no `soft-default` and no colour override at a call site. `tone` (`warning` | `danger`)
  is the one sanctioned label colour: on `ghost` and `outline` it keeps the feedback colour in every state
  (rest, hover, focus-visible, pressed, selected — disabled still wins), because a colour set at the call
  site loses to ghost's own state text in focus and pressed, exactly when the control is used.
- **Sizes** (exactly three public sizes; border-box, same for every variant and state, radius `rounded-sm`, type
  `tr-text-button` — the 14px interface face at weight 470, one step above ordinary UI text): `s` 20px
  high, 4px text padding, 14px icon, 4px icon↔text gap, 20px square icon-only; `m` 24 / 8 / 16 / 4 / 24;
  `l` 32 / 12 / 20 / 6 / 32 (the default for `Button`; `IconButton` defaults to `m`). At `s` the gap equals the side padding: a 12px icon read as
  lighter than the 14px label beside it, so the icon was raised to 14px and the gap to 4px to keep the pair
  legible. Icon weight follows the icon size only — Remix Icon ships Line/Fill, not stroke weights, so
  there is no per-size weight to match and none is simulated with CSS. Icons never shrink; text buttons
  size to content unless the layout asks for `w-full`. `InlineButton` also has an internal fourth size, `xs`, described under *Inline actions*.
- **States** live in the component, not at the call site: hover uses the variant's hover role
  (soft-primary: `control-soft-primary-bg-hovered` plus a `primary-muted` border, so its accent label
  stays AA); pressed (`:active`, pointer down or Space held) looks exactly like hover — the same `active:` classes mirror the `hover:` ones, so a keyboard press without a pointer shows it too — and never moves geometry; focus-visible is the shared `focus-ring` (1px `focus-ring` outline, 1px outside) in every variant, so
  it stays visible over a primary or destructive fill and on every surface (`ghost`, which has no surface
  of its own, also takes its hover fill and default text while focused, so the focused button reads as a
  control and not only as a ring around empty space) — except a `ghost` icon-only button, which takes
  `focus-ring-inset`, because those sit flush in header strips (28px at the default density) and rails whose
  `overflow: hidden` would clip an outer ring; disabled keeps the element in
  place on the `control-disabled-*` / `control-primary-disabled-*` / `control-destructive-disabled-*` roles
  (never opacity, never hidden) through the `button-disabled` variant the app stylesheet defines — a
  `data-disabled` element, or a natively `:disabled` one that is not loading, so a button inside a disabled
  `<fieldset>` takes the skin too; `loading` swaps the icon (with `spinIcon`, it instead rotates the button's own icon in place — the refresh idiom of `apps/web/src/components` *Loading vocabulary* — and under reduced motion shows the static spinner glyph instead, so the state stays visible) (or, with no icon, overlays the label it keeps
  transparent for width and the accessible name) for a spinner at the size's icon size, sets `aria-busy` (a caller's own `aria-busy` survives on a button that is not loading — the busy-but-clickable mic), and natively disables the
  element so the action cannot run twice; `selected` — or an open Radix trigger (`data-state="open"`) — is
  the persistent toggle/open fill (`control-bg-selected`) for `outline` and `ghost`, distinct from pressed;
  `soft-primary` shows selected as its hover look (`primary-muted` border on the hover tint), the one
  accent step that keeps its label AA, so an expanded accent chip still reads as expanded. Toggles keep
  `aria-pressed`; disclosures keep `aria-expanded`.
- **Inline actions**: `InlineButton` is the action that sits *inside* a 12px metadata line — the chat turn
  divider's chips (`N specs`, `N files changed`, `Review turn`, …) and a result row's `Transcript` / `Open
  log`. It is always `ghost` and uses an internal size `xs`: the same 20px height, 4px padding and 4px gap as
  `s`, but the line's own `tr-text-metadata` type and a 12px icon, so the action is set in the line's type
  and colour and shows a fill only on hover, pressed or selected. It takes no `variant`, `size`, `tone`,
  `loading` or `spinIcon`. *Superseded (2026-12, user-settled):* those actions were `soft-primary s` after
  the button migration. Their green tint and border, with the 14px / 470 button type, outshouted the
  12px / 370 line around them and repeated down every result row. A chip that sits among 14px rows or
  controls (the Artifacts *N working files* toggle, Session Insights' *Show in trace* / *Open in chat*) is
  `ghost s`, not inline. `xs` is deliberately not part of `ButtonSize`, because that type belongs to the frozen
  extension API 1.0 (`packages/extension-sdk/api/1.0.api.md`) and adding a member would require API 1.1.
  Expose `xs` in the next API minor that adds something else, if extensions need it. The exported helpers
  `buttonVariants` / `buttonDataAttributes` take the public sizes only too, so a link or plain-DOM control
  cannot ask for a size that has no icon-only geometry.
- **Rows**: a list row that paints its own hover or selected fill uses the same roles as ghost's fills
  (`control-bg-hovered` / `control-bg-selected`), so a ghost action on it would show no feedback. Such a
  row carries `data-row`, and a `ghost` button inside it takes `container-elevated-bg` for hover, pressed,
  focus-visible and selected instead — the raised look row actions had before the system — so a hovered
  row action and an open row menu stay visible against the filled row. Marked rows: project and workspace
  rows, change rows, todo rows, every cmdk `CommandItem`, and a history-overlay row only while it is
  selected — those rows sit on the overlay's elevated surface and fill only when selected, so an unselected
  row keeps ghost's own hover fill.
- **Call sites own placement only**: margins, self/flex/grid placement, `w-full`, positioning, responsive
  visibility and whole-button hover reveal. Height, padding, gap, radius, colours, borders, typography and
  state skins are rejected by the adoption guard. Documented exceptions live in that guard with a reason
  (red-on-hover raw actions that `tone` does not express; extension select options that must wrap long
  labels).
- **Not buttons**: tabs, menu items, switches, toggle segments, radio/segmented options, tree and list rows,
  disclosure headers, chips, inline text links, the composer send pill, native window controls and large
  choice cards keep their own primitives or components.
- The dialog close button and `ToastClose` are `IconButton ghost m`.

## Input fields

`input` is the one definition of a text field's chrome and height. `fieldChrome` is the shared class
string for border, background, radius, type, placeholder (`text-text-muted`), focus (active border plus
the outer `focus-ring`), disabled and `aria-invalid` states. `inputClass(size = "l", className?)` adds a
fixed height and side padding — `m` 24 / 6 (compact fields), `l` 32 / 8 (settings fields, dialog forms,
searches; it lines up with an L `Button` beside it), `hero` 48 / 12 — and `textareaClass(className?)` adds
`px-8 py-6` with no fixed height. There is no 20px field. `Input` renders an `<input>` with
`data-slot="input"` and `data-size`. Call sites pass layout only (width, `min-w-0`, an icon's padding,
`tr-code-text`). Not fields: inline borderless renames, the 48px palette search bars that own their
layout, cmdk's `CommandInput` (borderless, 32px), checkboxes, radios, ranges and the composer editor.
`Textarea` builds on `fieldChrome` with its own padding. `apps/web/src/styles/controlSizeUsage.test.ts`
checks class tokens, local constants included. It rejects field chrome spelled on an `<input>`, `<textarea>`
or `<Input>`, and a fixed height on `<Input>`. Exempt: inline renames (`data-editing`) and non-text inputs.

## Window sizes

- **Dialogs.** `DialogContent` takes `size`. The form presets are `xs` 384, `sm` 448 (the default), `md` 512,
  `lg` 576 and `xl` 640, each within the window gutter. The named frames are:
  - `viewer` (95vw × 90vh, full-screen previews);
  - `fit` (the image's own size, capped at 95vw);
  - `fullscreen` (the shortcuts sheet);
  - `settings` (the same frame capped at 1028);
  - `palette` (the search palette and Find in files, which size and place themselves).

  Call sites never pass a width class; the same test rejects one. Values that were in between moved to the
  nearest preset: 480 → 512, 544 → 576, 600 → 576, 768 → 640.
- **Menus.** Menus and submenus size to their content between 192 and 416, always capped by Radix's available
  height (`--radix-*-content-available-*`). A menu's width is capped by the available width too. A submenu's
  minimum stays 192 and its maximum is the viewport less a gutter: capped by the space beside its parent, it
  squeezed every name to nothing on a phone (Workspace → Settled at 360px). Content-sized was the user's choice over fixed steps:
  a short menu doesn't waste width.
- **Popovers.** `PopoverContent` is capped by the available width and height and scrolls as a whole, so in a
  short space a picker's fixed chrome and at least its first result stay reachable.
  - Preferred widths come from two steps: 320 for a standard picker or form popover, 416 for a rich one (the
    model picker, compare, session search, the branch popover, the Resources card).
  - A dialog-local popover passes its dialog as both `container` and `collisionBoundary`; a portal container
    alone doesn't bound it.
  - A search picker pins its search field: `COMMAND_PICKER` gives the cmdk root a minimum of the search, a
    group heading and one result (the heading once took the only reserved row). Above that minimum the list
    scrolls; below it the whole popover scrolls. The model picker measures its minimum with a two-line
    result.
  - A call site never replaces the cap with a bare `max-w-*`/`max-h-*`, which tailwind-merge would let win;
    it writes `min(preferred, var(--radix-…-available-…))`. The same test enforces this.
  - Completions anchor to their field.
  - List heights inside popovers are 240, 320 (the `CommandList` default) or 420.

## Primitive invariants

The per-file surface is `button`, `switch`, `dialog`, `dropdown-menu`, `context-menu`, `menu-styles`,
`drawer` (the shadcn Drawer over vaul: a bottom sheet with a drag handle that closes with a swipe down; it takes `Dialog`'s toast, Escape and `data-modal-layer` rules, and a caller sets `handleOnly` on `Drawer` so scrolling its body never drags the sheet; vaul moves it above the on-screen keyboard only on Apple platforms, because elsewhere the page itself resizes (`interactive-widget=resizes-content`) and vaul's own height would outlive the keyboard), `popover`, `command` (cmdk combobox body), `input`, `textarea`, `tooltip`, `resizable`, `toast`, `tree-row`,
`tree-item`, `diff-stat-badge`, `folder-chains`, `toggle-segment`
(the slim header toggle, the S height of 20px: active segment on `control-bg-selected` + `text-default`, `data-active` /
`aria-pressed`, and an explicit `tabIndex={0}` because the macOS WKWebView skips a `<button>` without one
on Tab — inside a `Toolbar` the roving stop rewrites it at runtime), `skeleton` (`SkeletonRows` / `LoadingRegion`, the one loading placeholder; its usage rules
live in the web components spec), and `attention-line` (`AttentionLine`, the "Your input is needed · Agent is
waiting" line; `announced` hides the visible line from assistive tech once the always-mounted polite
region carries the announcement, `announcement` replaces its default text, `live={false}` drops the region), and `keycaps` (`Keycaps`, a row of
`<kbd>` caps for already-formatted key labels, a repeated key such as double Shift included; hidden on touch screens, where nobody
presses keys; a caller whose caps are the content, such as the Keyboard settings, shows them there through `className`), alongside `toolbar`, `utils`, `keyboard`, `local-keys`, `theme` and `fonts`.
`menu-styles` is shared by the menu primitives and custom app menu rows. `toggle-segment` and `skeleton`
moved here from the app when the resource renderers became a package, because both the app and
[[module-resource-renderers]] use them; `attention-line` moved for the same reason when the
`ask_user_question` card became an extension web half, because the app's extension prompts use it too.
`tree-row` (`TreeRow`, the file-style tree row: chevron or spacer, folder or file icon — or the caller's
`icon` —, truncated label, trailing slot, `data-path`; a `treeitem` at its `level` in tree `treeId`, with
`aria-expanded` on folders, `aria-current` on the active row, a folder its own toggle and a file opened kept),
`diff-stat-badge` (`DiffStatBadge`, the `+N −M` line counts) and `folder-chains` (`startFolderChain` /
`extendFolderChain` / `resolveFolderChain`, pure: a run of single-directory children shown as one
slash-joined row, plus `folderRevealPaths` / `listingMissesReveal` / `folderRevealMissed`, which tell a
reveal target's row, or a listing that cannot contain it, from a chain) moved here from `apps/web/src/panels` with the session-insights heat tree, their second
consumer; the app's Files, Changes, Plan and Artifacts trees keep using them and `ChangesTree` itself stays
app-local (it reaches the store). `tree-item` is the item half of the app's keyboard tree model
(`useTreeItem(id, { level, label, expanded?, selected?, toggles?, openKept? })`: the `treeitem` role,
`aria-*` and `data-tree-*` attributes, and the roving tab stop and search mark read from
`TreeItemScopeContext`); it moved with `TreeRow`, which renders one. The container — keys, search field,
the cursor and marks it provides — stays the app's `Tree` (`apps/web/src/panels/treeNavigation.tsx`), so
outside one an item is natively tabbable and unmarked, as in an extension's tree.

- Switch exposes native disabled behavior and `role="switch"`/`aria-checked`, not visible On/Off
  text. Every modal dialog's overlay carries `data-modal-layer`, and `useModalLayerOpen()` reports whether one is open: it lets callers tell "covered by a modal" from their own visibility without a dialog registry, independent of how `aria-hidden` treats live regions. Dialog accepts `hideClose` for chromeless surfaces. `DialogContent` centres on whole pixels — `top`, `left` and both translates are `--dialog-center`, `round(50%, 1px)` where that parses and plain `50%` elsewhere — because a scroll pane on a half pixel can blur its text (#1443); a caller's own `top-*` / `translate-y-0` replaces it. `DialogContent` contains what it holds: width and max height keep a window gutter, the body scrolls by default, long text wraps, and `DialogFooter` wraps its actions and then their labels (a footer `Button` grows past its fixed height only then). A caller adding a pinned footer scrolls an inner `min-h-0 flex-1` body; one portalling popovers into the content element sets `overflow-visible` and scrolls an inner body. An inner scroll body is `relative`: otherwise an absolutely positioned descendant (an `sr-only` label) takes the dialog as its containing block and stretches the dialog's own scroll area, giving it a second scrollbar. Flex rows of data still need `min-w-0`. `DialogPanel` renders Radix content in place
  without a portal or overlay for caller-positioned, non-modal dialogs; title/role semantics, Escape
  dismissal remain Radix-owned while surrounding UI stays interactive. Both content variants remember the
  focused opener before open autofocus (or from the first focus entry when a child autofocuses first)
  and return to it on close while it remains connected, including without a `DialogTrigger` or shell
  recovery. Caller autofocus cancellation and an intentional focus
  move outside the closing content take precedence; a removed opener falls through to the host recovery.
  The record belongs to the content node: delayed close cleanup cannot erase a later open, and a
  completed close releases the record.
- **An active IME owns the key** ([[module-web]]'s text-field rule). `isImeComposing` is `isComposing`
  or the legacy `keyCode` 229 sentinel, the same test cmdk applies. The sentinel is needed because
  `compositionend` may come before the final keydown, leaving `isComposing` false while the IME still
  owns that event. `DialogContent`, `DialogPanel` and `PopoverContent` wrap the caller's
  `onEscapeKeyDown` in `yieldEscapeToIme`. A composing Escape is `preventDefault`ed, so Radix's
  document-level Escape listener keeps the layer open, and the caller's handler never sees it. Menus hold
  no text fields and stay unwrapped. `keyboard.test.ts` scans the app, ui, `resource-renderers` and
  extension web sources: a file with both a key handler and a text field must use the guard. The scan is
  file-level, and each allow-list entry carries its reason.
- React 19 refs pass through controls; dialog/popover portals preserve accessible focus and scroll
  behavior. Popover accepts a host Dialog container for scroll-lock compatibility.
- `Command` requires a caller-localized `label`: cmdk's hidden label names the search input, so a
  placeholder alone cannot name it. The suggestion list keeps its independently localized label.
- Icon-only controls use `IconTooltip` with `aria-label`, not native `title`; one root `TooltipProvider`
  sets the delay. Native `title` remains only for non-control truncation fallbacks or surfaces outside
  the provider (the app's review widgets). `wrapTrigger` supplies the interactive flex span for a disabled
  control or another Radix trigger, isolating their `data-state` values; callers do not hand-roll that
  wrapper, and `Button`/`IconButton` apply it themselves while disabled. App, SDK,
  and extension web call-site tests enforce the no-hand-rolled-span convention. `IconTooltip` opens on
  hover and on *keyboard-visible* focus only: focus that does not match `:focus-visible` (a dialog's or
  popover's autofocus after a pointer open, focus returning to a clicked trigger) never opens it, because
  an open tooltip is the topmost dismissable layer and would swallow the Escape meant for the dialog. For
  the same reason an open `IconTooltip` closes itself synchronously on Escape in a window capture
  listener, before Radix's document-level layer handling, so one Escape dismisses the tooltip *and* the
  dialog, popover or menu beneath it. An optional `shortcut` (pre-formatted caps — the tooltip never
  formats a chord, the app passes its own labels) renders as `Keycaps` after the label; `Button` and
  `IconButton` forward it as `tooltipShortcut`. `passThrough` makes a tooltip that never takes the pointer
  (a tooltip over dense row targets, where it would cover the next row's click targets): it closes as the
  pointer leaves the trigger (`disableHoverableContent`) and the content carries `data-pass-through` and
  `pointer-events-none`; the app's `global.css` gives Radix's positioning wrapper around such content
  `pointer-events: none` with one `:has()` rule, since a class on the content cannot reach its parent. Tooltip content stacks at `z-150`, above dialogs and the toast
  viewport (`z-[100]`), so a toast's own close tooltip is never painted under the toast.
- Context and dropdown menus share menu geometry and token classes: content surface, radius/shadow,
  item/icon spacing, separators, semantic action colors, focus rows, and viewport collision behavior.
  Context menus add pointer-position right-click/touch long-press anchoring; features own enabled gestures
  and actions — a trigger opts into the keyboard gesture (Context Menu key or Shift+F10, anchored below the
  trigger) by passing `openContextMenuFromKeyboard` as its `onKeyDown`. `isContextMenuKey` is that
  gesture's one predicate: a row whose menu is a controlled dropdown opens it on the same keys. Each opener
  is explicit because macOS WebKit synthesizes no `contextmenu` event from Shift+F10. Dropdowns are vertically bounded by
  the smaller of 60vh and Radix's available height, scrollable with horizontal overflow hidden so long rows
  truncate rather than scroll.
- The toast viewport sits at the top of a phone-width or phone-height screen (below the safe area; narrower than 640px or shorter than 500px, so a phone turned sideways too), so it never covers the tab bar, the message box or a dialog's buttons; from 640px wide and 500px high up it stays bottom-right.
- Toast exposes `ToastProvider`/`Toast`/`ToastViewport`/`ToastTitle`/`ToastDescription`/`ToastAction`/
  `ToastClose` and `toastVariants` (`error`/`success`/`warning`/`info`). Severity is a uniform semantic
  border (`border-feedback-*-muted`) on a neutral `bg-container-elevated-bg` background. `ToastAction` is
  unstyled: the caller supplies the control through `asChild`. Queue ownership, icons, and notification
  lifetimes stay in the app (`panels/Toaster` composes the primitives).
- `DialogContent` and `DialogPanel` stay open for a press that began in the toast viewport (the viewport
  records its `pointerdown`s; `isToastPress` reads them) and for focus landing in the viewport, so a toast's
  action or close works over a dialog. Radix would do this through its
  dismissable-layer branch, but the dialog and the toast resolve different copies of that module; the
  dialog's copy also defers an outside press to its `click`, by when a closed toast is already detached,
  so the record is per event, not per element. Unifying the copies is not the fix: Radix then makes each
  toast the topmost layer, and the first Escape would close an error toast instead of the dialog.
- Resizable handles paint a 1 px line at their leading edge; the pointer hit area extends only into the
  following panel (fine-pointer margin 1 px), so the preceding panel's trailing-edge scrollbar stays
  usable. There is no grip variant.
- Primitives use only the host's token utilities, never shadcn's default oklch palette.

Code highlighting is deliberately absent: `CodeBlock` and its highlighter depend on the app's theme registration
and remain app-local until a second extension requires that seam.
