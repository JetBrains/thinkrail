---
id: module-ext-hint-mode
type: module-design
status: active
title: Hint mode extension
parent: module-thinkrail-extensions
depends-on: [module-extension-sdk]
references: [submodule-web-shell, submodule-web-keybindings, module-browser-e2e]
tags: [extensions, keyboard]
---

## Responsibility

Vimium-style hint mode: one key labels everything clickable in the window, typing a label presses it.
It is the first **web-only** ThinkRail extension — no pi capability, no server half — and the first
consumer of the web SDK's global contribution points ([[module-extension-api]]). On by default; Settings →
Extensions switches it off, and the host then unmounts it, so no key does anything.

## Boundary

`@thinkrail/ext-hint-mode/web` default-exports
`defineWebExtension({ name: "hint-mode", title, description, globalOverlay: HintMode, commands, shortcuts })`
and nothing else. It imports `extension-sdk/web` (types), `@thinkrail/extension-sdk/ui/keyboard` (`isImeComposing`,
`isApplePlatform`), `@thinkrail/extension-sdk/ui/keycaps`, `@thinkrail/extension-sdk/i18n` (`hintMode.*` keys), React and
`react-dom` (`createPortal`). Everything host-shaped arrives through `GlobalOverlayProps`:
`isTextEntry(target)` (the app's text-entry rule: fields, contenteditable, Monaco, xterm), `activeLayer()`
(the topmost open modal dialog or menu, else the document), `platform`, and the command channel
(`onCommand`, `matchCommand`, `claimKeyboard`).

## Keys

- **Start is the host's.** `SHOW_HINTS` is the extension's one command, `hint-mode.show`, defaulting to
  plain `F` (outside text entry — F types in a field; the host's bare Esc leaves a field outside dialogs,
  [[submodule-web-shell]] *Esc leaves a text field*) and `Mod+;` (anywhere, behind a dialog or an open
  menu too). The host matches it by physical `code` (a Cyrillic layout works), never on key repeat or
  during IME composition, swallows the key and delivers the command ([[submodule-web-shell]], *Extension
  overlays*); the user may rebind it like any command, to another plain key too. Off, the host never
  matches it, so neither key does anything.
- **While active the overlay owns the keyboard.** Starting claims it (`claimKeyboard(true)`) and every exit
  releases it, so the host dispatches nothing meanwhile. The overlay's one window **capture** `keydown`
  listener acts only while labels show and swallows every key (`preventDefault` +
  `stopImmediatePropagation`), so neither Radix (document) nor the app's handlers see it. Label letters
  match by `code` and win over the trigger (F is a label letter there, even though it is the trigger); a
  complete label acts; Shift on the last letter only focuses; Backspace removes a letter; Escape exits, and
  so does any other chord `matchCommand` reports as `hint-mode.show` (`Mod+;`, or its rebind). A trusted
  pointerdown or window blur also exits.
- `HINT_KEYS` lists the in-mode keys (Shift, Backspace, Escape): the handler compares against it and
  `shortcuts` displays it as locked rows, so the cheatsheet rows and the matcher cannot drift; the trigger
  is shown from the command's effective chords. An app test asserts the default chords conflict with
  nothing and that plain F is bound nowhere else.

## Labels

`hintLabels(n)` is Vimium's breadth-first generator over the home-row alphabet `asdfjklghqwertyuiop`:
prefix-free, shortest first, assigned in collection order. The typed prefix dims and labels that no longer
match hide. Labels wear the primary button pair (`control-primary-bg` / `-text`, the typed part
`control-primary-disabled-text`): the mockup's yellow has no token with a contrast-tested label colour,
and the primary pair is held to AA in every theme. The overlay is portalled to `<body>` at `z-200`,
`pointer-events-none`, labels `aria-hidden`; a `role="status"` bar names the keys. Positions are CSS
custom properties written from a ref (the pattern `PreviewCommenting` uses), offset 4/6 px above-left of
the target and clamped inside the window, and are re-measured on scroll (capture) and resize. Layout that
moves without scrolling (an entrance animation in flight) is not tracked.

## Targets (`targets.ts`)

Collected once per activation from `activeLayer()`, so an open dialog or menu scopes the labels:

- **Candidates:** `a[href]`, `button`, non-hidden `input`, `select`, `textarea`, `summary`, contenteditable,
  `tabindex >= 0`, interactive roles (button, tab, treeitem, option, menuitem*, switch, checkbox, radio,
  link, combobox) — roving items whatever their tabindex — listbox and slider only with a `tabindex` (a
  choice's listbox that cannot take focus would carry a dead label over its first option) — ARIA feed articles (the chat
  transcript), and `.monaco-editor` / `.xterm` roots. Open shadow roots are searched (Pierre diffs);
  iframes are not entered.
- **Skipped:** an `inert` element or ancestor (shadow hosts included); `checkVisibility` false (display,
  visibility, opacity 0) where the engine has it; a control matching `:disabled`, which includes one
  locked by a disabled `fieldset` (rechecked right before a press, because a save lock can start while
  labels are shown); anything inside a Monaco or xterm root; a box that is empty after clipping by every
  `overflow` ancestor and the viewport; and, inside a `role="tree"`, `aria-hidden` + `tabindex=-1`
  pointer duplicates (chevrons, kebabs — the row's keys and menu reach them). `aria-hidden` alone is not
  a filter: Radix hides the page behind a modal that way, and the layer scope already handles it.
- **Anchors:** a zero-size `data-review-surface` (the review cursor proxy) is labelled at its parent.
- **Hover-only controls are revealed** (user, 2026-11-20). A control the pointer reveals on hover
  (`opacity-0 group-hover:…`, or `hidden group-hover:inline-flex`) carries the opt-in `data-hint-reveal`
  (`="inline-flex"` where it is `display: none` at rest). Starting sets `data-hint-mode` on `<html>` before
  collecting, and every exit removes it — a chosen label's only after its press or focus, since a
  `display: none` control cannot take focus (once focused, its row's `focus-within` keeps it shown). The
  app's stylesheet (`apps/web/src/index.css`) shows those controls while it is set — opacity 1, no
  transition (so `checkVisibility` already sees them), a dashed `primary` outline — so they pass the
  visibility filter and take labels. Marked today: the workbench tab
  ×, a message's Copy, a todo's remove, the history overlay's delete / save-as-template / jump, the review
  panel's draft and resolved-comment actions, the Resources row actions, the model picker's pin and the
  plan's Check it. A tab ×'s label closes that tab and the workbench's close focus lands on the
  neighbouring tab. Tree rows' pointer duplicates (`treeRowControlProps`) stay unmarked and filtered.

## Activation (`press.ts`)

- **Press** = `pointerdown` → focus (unless the pointerdown was cancelled, as a real one would suppress
  the mouse default) → `pointerup` → `click`, with mouse coordinates at the box centre. Radix menus open on
  pointerdown, so a plain `click()` would miss them; dnd-kit's distance-activated sensors ignore a press
  that does not move. Pressed: buttons, links, `summary`, button-like inputs and the interactive roles.
- **Focus only:** text entry, listbox/slider, the review proxy, plain `tabindex` stops and feed articles;
  Monaco/xterm focus their first `textarea`. Shift makes any target focus only.

## Verification

E2E also checks the reveal (a tab ×'s label closes its tab; Shift on a Resources row's Stop label leaves Stop focused). Unit: label generation, in-mode key handling (Cyrillic layout, IME, repeat, letters over the trigger,
exit on a non-letter trigger), letter typing, and
the target filter on a small fake DOM (visibility, inert, clipping, widgets — a listbox or slider without a
`tabindex` gets no label —, shadow roots, tree duplicates, the review proxy, re-measuring). E2E
`hint-mode.spec.ts` ([[module-browser-e2e]]), Settings included: plain `F` from a section tab, a content
row and a search result labels only the dialog's controls, and a typed label presses through; and
`settings-search.spec.ts` checks that `F` in the section list starts hint mode rather than a search.
