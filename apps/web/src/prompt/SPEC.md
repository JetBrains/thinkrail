---
id: submodule-web-prompt
type: submodule-design
status: active
title: prompt — shared command-aware input behavior
parent: module-web
depends-on: [module-contracts]
tags: [ui, prompts]
---

## Responsibility

The reusable, lifecycle-neutral behavior behind command-aware prompt fields: slash parsing and matching,
keyboard/menu interaction, command-catalog normalization, race-safe prompt-template selection, and Pi-compatible
template-slot editing. Chat and pre-session workspace creation supply their own catalogs, template readers,
geometry, and submit actions; this module makes those inputs behave the same once supplied equivalent data.

## Boundary

- **Owns:** the props-driven slash menu and completion controller; the argument-completion step
  (`ArgumentCompletion.tsx`) — parsing, keys, insertion, the menu frame and the command/argument tint; pure catalog merge and command insertion;
  frontmatter stripping/template assembly; placeholder parsing, editing, mirroring, highlighting, and finalization;
  the template-pick controller that refuses to overwrite a draft changed after selection.
- **Public surface:** `index.ts` is the only import path and re-exports the command-completion, argument-completion,
  template-text, template-pick, template-slot, and caret/selection-restoration (`usePendingSelection`) APIs.
- **Allowed deps:** `contracts` types and its shared tiered matcher (`matchFields` / `parseMatchTerms`), React, `@thinkrail/locales` (UI strings), `@thinkrail/ui/utils` (`cn`), `@thinkrail/ui/button` (`TemplateSlotHint` is a shared `Button`), and `@thinkrail/ui/popover` (the argument menu's anchored positioning).
- **Forbidden:** store or transport access; workspace/session/project lookup; deciding which commands exist in a
  lifecycle; sending a prompt; importing `chat` or `panels`.

## Behavior

A slash token is active only at the beginning of the draft and before its first whitespace. Matches
are ranked with the shared tiered matcher the search palette uses — exact, starts-with, word-start,
contains, then letters in order — on the command's name without its `skill:` prefix (the full name is a
secondary field, so `/skill:rev` still works); ties keep catalog order, and the menu shows the best
eight. Plain containment in catalog order hid a skill whose name starts with the query behind eight
earlier commands that merely contained it — a user with many personal skills could not see
`/skill:reviewing-a-pr` after typing `/re`, because the host lists bundled skills last. Up/Down wrap the
visible matches; Enter/Tab selects; Escape dismisses; IME-owned key events take precedence in the consuming
input. Catalog merge is deterministic and lets the caller's more-specific later source replace a same-named
earlier source.

**Argument completion** takes over once a command is completed: when the whole draft is one line
`/<command> <argument>` and the command declares `argumentCompletion` (from the host's catalog), the
text after the command is the caller's query. The module decides the keys — ↑/↓ wrap the caller's
candidates, Enter picks (Shift+Enter and an empty list let Enter through, so the draft can still be sent
as typed), Tab / Shift+Tab hand focus to the caller's filter row, Escape dismisses until the query
changes — and the caller decides what the candidates are, when an argument is complete (the menu then
closes for whatever follows it, such as a focus note), and renders rows, header and footer through
`ArgumentCompletionFrame` inside `ArgumentCompletionMenu`. The menu is a popover anchored on the
caller's chosen `side` of its prompt — above by default; below for a prompt at the top of its panel,
such as the newest-first chat composer — that never flips and is capped to the space left there (and 60vh), so a
prompt low in the window — the New Workspace dialog near its bottom — shrinks the rows, which alone
scroll, and the header with the filters stays in view; positioned as a plain `bottom-full` box it grew
past the window's top edge and hid them. A pick replaces the argument and adds one space. `slashArgumentTint` splits
the draft into command / argument / plain spans for a prompt's highlight layer. The slash menu and the
argument step never overlap: one needs a token without whitespace, the other a space after it.

Template selection is latest-pick-wins and applies only while the draft is byte-identical to its value at pick
time and the caller's project/workspace context is unchanged. The picker exposes pending state so submit
controls stay disabled while it resolves; the draft remains editable, and an edit or context switch invalidates
the delayed application. A selected template replaces the complete draft. Tab and Shift+Tab cycle placeholders, Escape ends the
slot session, edited repeated groups mirror when leaving a slot, and submission mirrors every edited slot, earliest
first, before it removes untouched markers; a caller passing `onEdit` (the chat) mirrors the active slot first, as
leaving it would.
`applyTemplateSlotEdit` takes a change's edits in order when the caller knows them — each a start, a removed
and an inserted length in the text the previous edit left (chat's editor reads them from its transactions, so
an edit away from the caret never stretches the selected slot, and a wrap's two delimiters never collapse the
slot between them); a caller with only the caret after the edit (the workspace textarea) passes that, and the
two values are diffed around it into one edit. An insertion at the active slot's end grows that slot only when
it is the change's only edit (typing); otherwise an insertion at a slot's edge stays outside it. Explicit edits,
and mirrors given `onEdit`, map around an owner — the active slot typing grows, or the group-mate a mirror writes:
it covers exactly the inserted text, and any other empty slot at that insertion keeps its template order around it
(earlier ones before the text; later ones, or all of them without an owner, after it), so no range inverts, a copy
into an empty slot is exact, and typing fills an empty active slot from its own offset. The workspace textarea's
call shapes (a caret, no `onEdit`, no finalize options) keep the original `shiftSlots` mapping and earliest-first
submission unchanged: text typed into an empty slot lands before it, and an empty slot at an insertion can still
invert (chat-only scope, 2026-12).
The chat observes each mirror and marker removal in order, using coordinates relative to the text
immediately before that edit to carry its own ranges. `prompt` does not know about chips. Chat finalization joins spaces on either side of a removed marker but preserves other
spacing (notably indentation in a pasted log); a caller's `joinable` veto, asked in the same coordinates as `onEdit`,
keeps a space the caller owns, so chat never joins away a folded paste's leading space. The workspace prompt retains its
historical whitespace cleanup.
Presentation helpers expose the same hint and highlight states while leaving each input's layout to its owner.
For the workspace textarea `usePendingSelection` applies a requested caret/selection in a layout effect, in the same commit as the value
change and never a deferred frame: a frame landing between a follow-up select-all and its insert (a paste,
Playwright's `fill`) would collapse the selection, so the insert appends and doubles the draft.
