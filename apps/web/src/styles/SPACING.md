---
id: web-spacing
type: submodule-design
status: active
title: ThinkRail spacing — one JSON source, one canonical numeric scale
parent: module-web
references: [web-color, web-typography]
---

# Spacing system

Spacing is **one canonical numeric vocabulary**. When a design says "use spacing 8", the implementation
writes `p-8` / `gap-8` / `py-8` and it resolves to exactly 8px — one value, one name, no local
re-declaration. This centralizes authored rhythm values; it does not remove literals from the source,
generated CSS, or compiled bundle.

```
styles/spacing.json            the authored SOURCE — the only authored canonical rhythm lengths
styles/spacing.schema.json     the editor-facing contract for it
scripts/spacing.ts             load / validate / render — the only place a spacing derivation is written
scripts/generate-spacing.ts    writes the output; `--check` fails when it is stale
styles/generated/spacing.css   GENERATED: the `--space-<n>` tokens + the `--spacing: 1px` base
styles/spacingUsage.test.ts    the adoption guard
```

## The scale

`spacing.json` declares the steps **`0 · 2 · 4 · 6 · 8 · 12 · 16 · 24 · 32 · 40 · 64`**. The **step name IS
its pixel value** — `"8": "8px"` — so an instruction that names a number maps to exactly one token and
one family of utilities. `0` is the identity step (no spacing).

The scale is an **intentionally defined primitive set, not an inventory of current usage**: a step may
exist ahead of any consumer. `32`/`40`/`64` are reserved primitives with no rhythm call sites — they are
canonical, not orphans, and are not removed for lack of use. Conversely, adding a step is a deliberate design decision, not a mechanical one. `6` was added for
one decided consumer — the icon↔text gap of the L button (`packages/ui` Button system: S 4 · M 4 · L 6,
below the button's side padding except at S, where it equals it). The earlier audit's four unrelated 6px uses stay resolved into
existing roles; a new 6px rhythm needs its own decision, not this step's existence.

`spacing.json` is the authored source; no other authored source restates a canonical rhythm length. The
generated output necessarily materializes those values as `--space-<n>` custom properties. They are read
directly by the few hand-written CSS surfaces that cannot use a utility (the Monaco review widgets in
`index.css`) and by strict numeric third-party options (Monaco's file-viewer top inset); component call sites
use the `p-<n>` / `m-<n>` / `gap-<n>` utilities. Editing
the generated file fails `bun run spacing:check`, which runs in pre-commit and in `apps/web`'s build.

## Number = px (and why sizing shares it)

The utilities resolve through **`--spacing: 1px`** set in the generated `@theme inline` block. Tailwind
v4 computes a bare-number spacing utility as `calc(var(--spacing) * n)`, so a 1px base makes `p-4` = 4px,
`gap-12` = 12px, uniformly. This **replaces** Tailwind's built-in `0.25rem` base, so no length can fall
back to Tailwind's own numeric scale — the requirement that made the t-shirt names (`p-xs`, `gap-sm`)
worth retiring.

Tailwind v4 drives **spacing (`p`/`m`/`gap`) and sizing (`w`/`h`/`size`/inset/translate) from the same
`--spacing` base** — they cannot be separated by theme. So the 1px base makes sizing "number = px" too:
`w-16` = 16px, `size-14` = 14px, `h-32` = 32px. This is intentional and was migrated 1:1 (every old
`w-4`/`size-3.5`/`h-8` became `w-16`/`size-14`/`h-32`), preserving the UI exactly. **But which px a box
is is a layout constraint, not rhythm** — sizing is deliberately *not* policed by the spacing gate, and
sizing values are free-form px, not the canonical step set.

Tailwind's **named container presets stay a separate scale**: `max-w-lg` (and the rest of the
`w`/`min-w`/`max-w`/`basis` t-shirt names) resolves through `--container-*` (32rem), independent
of `--spacing`. They are **not** spacing aliases and must never be migrated to numeric utilities — a
mechanical `lg`→`16` rewrite would collapse a 32rem column to 16px. `spacingUsage.test.ts` pins this
(the gate never polices a width/sizing prefix, and the container presets we depend on stay named).

Spacing stays independent of typography, colour and radius: a change to the type scale or a theme never
moves layout. `tokens.css` (structure) holds no spacing scale; `spacing.json` is its only authored source.

## Layout roles

A value several surfaces must change **together** is a named layout role, not a repeated literal, so a
density change moves every consumer at once and cannot be half-applied (a missed literal once left the
Specs rows at 28px after every sibling row moved to 24px). A role is declared in `tokens.css` `:root` and
mapped into Tailwind by `index.css`'s `@theme inline` — the same shape as `--panel-header-row-height` →
`h-panel-header-row`:

| Role | Value | Utilities | Keeps equal |
|---|---|---|---|
| `--panel-header-row-height` | `28px` | `h-` / `w-panel-header-row` | the height of every header strip (tab strips, pane headers, chat toolbar, bottom tool rail, the file/diff/review and preview toolbars, the PDF and image renderers' toolbars) and the width of its full-height square actions |
| `--panel-header-control-height` | `calc(var(--panel-header-row-height) - var(--space-4))` | `h-panel-header-control` | every control floating inside a header strip, so it keeps clearing the strip’s 1px border whenever the header height changes |
| `--panel-row-height` | `22px` | `h-` / `min-h-` / `size-panel-row` | every one-line list row in a pane (file, change, spec, project, workspace, chat, Review file, TODO, Context, plan file, Artifacts output, Resources, JSON tree, session insights), pane section headings and sub-headings, and loading skeleton rows |
| `--panel-two-line-row-height` | `37px` | `min-h-panel-two-line-row` | a pane row whose label carries a second metadata line (a workspace's branch, a chat's subtitle, an Artifacts list row's folder): the 14px + 12px stack with a one-line row's air |
| `--menu-row-height` | `26px` | `h-` / `min-h-menu-row` | every menu and picker item (`menuItemClass`, `CommandItem`), the Settings nav, `SettingsChoice` list options and one-line command-palette rows |
| `--settings-list-row-height` | `calc(var(--menu-row-height) + 14px)` | `min-h-settings-list-row` | the floor of a Settings list row with a description (`SETTINGS_LIST_ROW`, `SETTINGS_LIST_STACK_ROW`, the model tree, provider rows), so they follow the menu rows |
| `--activity-row-height` | `20px` | `min-h-activity-row` | Activity/Thinking group headers and steps in the transcript; the ToolCard header is this + `--space-4` |
| `--settings-row-inset` | `var(--space-12)` | `py-settings-row-inset` | the vertical padding of every Settings row (`SettingsRow`, `SettingsDisclosure`, provider rows and the page-local row wrappers) |
| `--panel-section-gap` | `var(--space-4)` | `gap-panel-section` | the gap between a tool pane's sections (Projects, Artifacts) |
| `--settings-group-gap` | `var(--space-24)` | `mt-` / `pt-settings-group` | the space on each side of the rule between Settings groups |
| `--panel-inset` | `var(--space-8)` | `p-panel-inset` | the content inset of every tool pane (Projects, Specs, Files, Review) |
| `--tree-indent` | `var(--space-8)` | `pl-tree-indent` | per-depth indentation of the Files, Changes and Specs trees |
| `--chat-gutter` | `var(--space-8)` | `px-` / `p-chat-gutter` | chat row gutters, the stream-status and activity-breadcrumb strips, the composer inset, and the gutter terms of the transcript-width and unbounded user-bubble calcs |

- A **rhythm role aliases a canonical step** (`var(--space-<n>)`), never a raw length, so `spacing.json`
  stays the only source of rhythm lengths and `tokens.css` still holds no scale of its own. A sizing role
  (`--panel-row-height`) is geometry and stays free-form px, like all sizing.
- Mint a role only for a value with several consumers that must stay equal; a one-off length stays a
  numeric utility. Roles are not t-shirt aliases and never replace the scale.
- A role name is kebab-case with **two or more words** (`panel-inset`). `cn` (`@thinkrail/ui/utils`)
  teaches tailwind-merge that shape as a spacing/sizing value, so a role overrides a step of the same
  utility (`size-28` + `size-panel-row` → `size-panel-row`) instead of both classes surviving and the
  stylesheet order silently picking one; the gate fails on a single-word role name.
- A row on a min-height role carries **no vertical padding** of its own: `py-4` around an 18.2px line
  floors the row at 26.2px, which no denser stop can undercut. Multi-line content inside such a row
  pads itself (a choice option with a description adds `py-2`).

### Row families

Every list row belongs to one family; a new list picks the family rather than a height.

- **Pane row:** one line, 14px label (`tr-text-ui`), 12px secondary (`tr-text-metadata`), 14px icon, on
  `--panel-row-height`. Resources moved up from 12px labels, which read as captions.
- **Two-line pane row:** a label plus one metadata line, on `--panel-two-line-row-height`, with the stack
  centred and the icon aligned with the first line. No `leading-tight`: names are 18.2px everywhere. The user
  kept second lines because a branch almost never fits beside a name.
- **Menu/picker row:** `min-h-menu-row`. Covers menus, `CommandItem` and the hand-rolled pickers (slash,
  mention, PR completion, history). Their section labels sit on the same height. A picker row with a second
  line (the model picker's models, *Default* and *All models*) is a two-line row. Its old `py-4` made
  it 41.2px, and the fractional height left a revealed row 0.99 in view.
- **Settings description row:** `SETTINGS_LIST_ROW` (primary `SETTINGS_LIST_ROW_PRIMARY`) or, for cards
  that stack lines, `SETTINGS_LIST_STACK_ROW`.
- **Settings one-line row:** `SETTINGS_LIST_LINE_ROW` on the menu row (Keyboard entries and areas, a
  template without a description). Its ordinary content fits the densest 22px stop: S actions, 16px
  keycaps.
- **Headings by level:** a pane section heading is eyebrow plus `· count` metadata on the pane row
  (Projects, Chats, Outputs, Artifacts sections). Resources is the deliberate exception: its kinds are
  sentence-case `emphasis` titles with their kind icon (user-settled 2026-12), since they head one-line
  rows of the same 12–14px weight and an uppercase eyebrow outshouted them.
- **Not density families, by decision:**
  - the search palette's featured (48) and subtitle (40) rows: featured surfaces;
  - the Composer and island placement (`chat/composerGeometry.ts`): bottom footer, island and editor
    28/36/28, header island 24. The lists inside the island are lists: the Resources card's rows and headings
    and the queue card's heading sit on the pane row like the Resources pane. The card keeps its compact
    12px type.

## Density

The user's **Density** setting (Settings → Appearance, a client-local preference; see
[[submodule-web-panels]] and [[submodule-web-store]]) picks one of five stops. Stop 0 is the plain
`tokens.css :root`, so without a choice the UI is exactly the table above. `shell/densityPreference` sets
`data-density="-2" | "-1" | "1" | "2"` on `<html>`, and one `:root[data-density=…]` block per stop redeclares
the density roles; derived roles (`--panel-header-control-height`, `--settings-list-row-height`) follow on
their own. Nothing else reads the setting to size itself.

| Role | −2 | −1 | 0 | +1 | +2 |
|---|---|---|---|---|---|
| `--panel-row-height` | 20 | 21 | 22 | 24 | 26 |
| `--panel-two-line-row-height` | 35 | 36 | 37 | 39 | 41 |
| `--panel-header-row-height` | 26 | 27 | 28 | 30 | 32 |
| `--menu-row-height` | 22 | 24 | 26 | 28 | 30 |
| `--activity-row-height` | 16 | 18 | 20 | 22 | 24 |
| `--settings-row-inset` | 6 | 8 | 12 | 16 | 24 |
| `--panel-section-gap` | 2 | 2 | 4 | 6 | 8 |
| `--settings-group-gap` | 12 | 16 | 24 | 32 | 40 |

- **Stepped, not continuous.** Each stop is a designed table, so all five are testable states and every
  rhythm role stays on a canonical step; a `calc()` slider would produce off-scale rhythm (10px, 14px) and
  roles that jump at different points. Sizing roles move 2px a stop.
- **The dense end is floored by fixed controls, not by type.** The Button system forbids call-site size
  overrides, so rows keep fitting their buttons: a pane row never drops below the 20px S icon button it
  hosts (20/21 instead of 18/20), and a header strip never below a 24px M button plus its border
  (26/27 instead of 24/26). Lowering those floors means a Button-system size that follows the roles, not
  smaller stops. A **text** button in a header strip is size S: its focus ring sits 2px outside it, and an
  M text button leaves 1.5px at Default and 0.5px at the densest stop, so a pane that clips at the strip's
  top edge cut the ring's top stroke (`Send review` in file/diff tabs and preview toolbars, the Artifacts
  view picker, a Changes section's *Viewed*, changes review's *Mark viewed*, the image toolbar's *100%*). Ghost icon buttons draw their
  ring inside and stay M.
- **Scope.** Every list row family above and every header strip follows density. Two-line pane rows have
  their own role, a sizing role at whole px rather than a calc-derived inset, which the rhythm gate would
  reject. Text size, chat prose, user bubbles and the gaps between messages, the top bar, the featured rows
  and the island family do not. Dialog option rows don't either: a `SettingsChoice` placed in a dialog opts
  out with `density={false}`. The transcript's row estimates read
  `--activity-row-height` ([[submodule-web-chat]]) because activity chrome is the only transcript geometry
  that moves.

## The gate

`styles/densityTokens.test.ts` pins the density blocks: one per non-default stop, each redeclaring exactly the
density roles (all of them declared at stop 0 and mapped by `index.css`), rhythm values on a canonical step
and sizing values in whole px at every stop, and no role shrinking as the stop grows.

`styles/spacingUsage.test.ts` enforces the vocabulary at `p`/`m`/`gap` call sites (and on the rhythm
properties of handwritten CSS), reading the allowed steps from `spacing.json` so the two cannot drift.
The shared source scanner covers app source, `packages/ui`, and every `thinkrail-extensions/*/web` tree:

- a spacing utility names a **canonical step** — `p-8`, `gap-4` — or a **declared rhythm role** —
  `p-panel-inset`: an `index.css` `--spacing-<role>: var(--<role>)` whose `tokens.css` value is
  `var(--space-<step>)`; the retired t-shirt aliases (`p-xs`), unknown alphabetic suffixes
  (`p-bananas`), a sizing role used as rhythm (`p-panel-row`) and any off-scale number (`p-10`, `py-1`,
  `gap-0.5`) are rejected; only prefix-appropriate Tailwind keywords such as `ml-auto`, `gap-px`, and
  `space-x-reverse` remain valid;
- a length is **never a raw pixel value** at the call site (`py-[3px]`), and a step is **never re-spelled
  through an arbitrary value** (`p-[8px]`, `p-[var(--space-8)]`) — the numeric utility is the one way;
- keyword suffixes that are not rhythm stay fine (`ml-auto`, `gap-px` hairline);
- the **bracket escape hatch is closed** to the documented measured/geometry expressions that are not
  rhythm steps: `pr-[2rem]` (a close-button reserve), `pl-[1.6em]` (an em-relative list indent), and the
  icon-aligned `pl-[calc(0.875rem+var(--space-8))]` / `pl-[calc(1.125rem+var(--space-8))]` indents. Any
  other arbitrary spacing utility fails the guard; adding one is a design decision recorded here, not a
  silent escape from the scale;
- the scale is a defined primitive set, so a step is **not** required to have a consumer — the gate has no
  orphan/reachability check that could reject a reserved primitive (`32`/`40`/`64`);
- handwritten CSS declarations throughout those source roots are covered, including multiline declarations and
  CSS string literals in TypeScript: `gap` / `padding` / `margin` (and longhands) must use a declared
  `--space-*` token (or `0` / `auto`), never a raw length or an unrelated/unknown custom property. Sizing,
  coordinates and box-shadow/border offsets are geometry, not rhythm, and are not scanned; a documented
  non-rhythm optical offset may stay raw via the guard's `CSS_RHYTHM_EXEMPT` allowlist (the
  `.review-region` rail pair — `padding-left: 10px` cancelled by `margin-left: -10px`, zero layout shift).

Like the colour and typography guards, this one exists because the drift is **invisible**: unlike an
unknown colour utility (which Tailwind drops, rendering nothing), an off-scale length always renders, so
it looks correct in review and passes every other gate.

## Adding or changing a step

Edit `spacing.json`, run `bun run spacing:generate`, commit the regenerated `styles/generated/spacing.css`.
That is the whole change — the utilities (`p-<n>`, `gap-<n>`, …) and the raw `--space-<n>` tokens both
follow from the source. A step name is a canonical non-negative integer with no leading zeroes and must
equal its pixel value (`validate()` enforces `"<n>": "<n>px"`). A new step needs no consumer to be
valid — a reserved primitive can be added ahead of use. Removing a step that call sites still spend,
however, breaks those utilities (they become off-scale).
