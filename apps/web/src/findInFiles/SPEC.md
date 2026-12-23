---
id: submodule-web-find-in-files
type: submodule-design
status: active
title: findInFiles — the ⌘⇧F Find in Files window
parent: module-web
depends-on: [module-contracts]
references: [submodule-web-shell, submodule-web-store, submodule-web-search, submodule-server-search]
tags: [ui, search]
---

## Responsibility

The "where does it occur" surface beside the palette's "what to open": one window over the workbench that
searches the **contents** of the active workspace's files as you type, lists every matching line grouped by
file with the match marked, previews the selected match's code, and opens the file at that line. It owns the
query, the toggles, the results and the selection as client-local state so a reopen restores them, and the
one controller that talks to the host's `search.text` ([[submodule-server-search]]). It renders nothing
store-bound itself: the shell composes it (`FindInFilesHost`) and injects what a match opens with and how a
preview renders.

## Boundary

- **Public surface (barrel):** `FindInFilesDialog`, `FindInFilesDialogProps`, `FindInFilesHostState`,
  `FindInFilesTarget`, `useFindInFiles`, `openFindInFiles`, `closeFindInFiles`, `effectiveCaseSensitive`,
  `mergeFiles`.
- **Allowed deps:** `contracts` (the Find in Files DTOs and `TEXT_SEARCH_LIMITS`), `transport`
  (`search.text` and the `search.textResults` subscription), `keybindings` (`LOCAL_KEY_DEFAULTS` for
  scope `findInFiles`), `components` (`KeyHint`, `highlightRanges`), `lib` (`hasPlatformModifier`),
  `@thinkrail/ui/*`, `zustand`, React, Remix Icon.
- **Forbidden:** importing `store`, `panels`, `shell`, `search` or `@thinkrail/resource-renderers` — the
  host injects `onOpen` (what `↵` / `⌘↵` do) and `renderPreview` (the source renderer over `fs.readFile`);
  binding the chord (the shell's `useGlobalHotkeys` owns `Mod+Shift+F`); taking double Shift, which stays
  the palette's; owning any search beyond file contents.

## Behavior

- **State (`state.ts`)** is a module-level zustand store, not the app store: `open`, `query`,
  `caseSensitive`, `wholeWord`, `searching`, `failed`, `results` (`seq`, the context key it was asked for,
  the host's `root`, the files, `done`) and `selected` (`path` + `line`). Everything but `open` survives
  a close, so ⌘⇧F again shows the last query, results and selection; `openFindInFiles` / `closeFindInFiles`
  are the only open-state writers (the chord, the palette command, `↵`, Escape and the overlay click).
- **Controller (`runner.ts`)**: a request is `{ query, caseSensitive, wholeWord, context }`; the dialog
  debounces 150 ms and skips a request identical to the last one asked (so a reopen does not re-search,
  while a changed workspace context does re-run the same query there) — unless it was asked on an earlier
  connection and is still searching: the host's batches only ever reach the socket that asked, so a search
  a reconnect interrupted is asked again with a fresh `seq` (the dialog gets the host's welcome generation as
  `connection` from the shell), while one that finished keeps its results. Smart-case is resolved here —
  `effectiveCaseSensitive`: a capital letter (any `\p{Lu}`) in the query makes the search exact, as the
  `Aa` toggle does — so the host only sees an explicit flag. Under `TEXT_SEARCH_LIMITS.minQuery` characters
  the results are cleared without a request; the query is clamped to `maxQuery`. `seq` is a clock-seeded
  monotonic counter per page (a reload never reuses one the host has seen); the one `search.textResults`
  subscription applies a batch only when its `seq` is the latest asked — a superseded or older search can
  never repaint the list. The first batch of a `seq` replaces the results and selects the first match;
  later batches merge by file (`mergeFiles`, keeping file order) and keep the selection while its file is
  still listed; `done` ends `searching`, `done.reason === "failed"` or a rejected request marks `failed`
  and forgets the request key, so the same query can be retried (an edit, or the next ⌘⇧F).
- **Window (`FindInFilesDialog`)**: a Radix dialog at the top of the viewport — the query field with the
  `Aa` / `W` toggles (`⌥C` / `⌥W`, `aria-pressed`), a scope line ("in <workspace>") with the status (counts
  once `done`, searching, failed, offline, older host, or no workspace), a limit banner that distinguishes
  the matching-line cap from an incomplete chat folder scan, and the results as a `listbox` of one group per file (a `fieldset`
  labelled by its header: name, directory, count) with `option` rows (line number, the cut line with
  `highlightRanges`), the selected match's preview below
  (`renderPreview`, keyed by workspace + path so changing the match within a file only re-reveals), and a
  footer of keycaps. `↑` / `↓` move the selection across file groups and scroll it into view; `↵` opens the
  selected match as a preview tab and `⌘↵` (`Ctrl+↵`) as a kept tab — both through `onOpen` with the
  `FindInFilesTarget` (the host's `root` workspace, path, line, column, length) and close the window; a
  click on a row does the same, hover selects. Escape closes. `⌘↵` (`findInFiles.openKept`) and the
  `Alt+C` / `Alt+W` toggles (`findInFiles.matchCase` / `wholeWord`) are rebindable local keys matched
  through `useLocalKeys` ([[submodule-web-keybindings]], *Local keys*); the footer shows their resolved
  caps, and a `⌘↵` left unbound by a rebind opens nothing. `↵`, arrows and Escape are locked; a matched
local key acts before them (the dialog's `onEscapeKeyDown` keeps the window open for one), and they act
only without Alt/Ctrl/⌘ (the arrows without Shift too), so `Alt+↓` bound to Match case toggles it. Every key yields to an active IME (`isImeComposing` — a composing key or the `229`
  sentinel never moves, opens, toggles or closes; the dialog's own Escape already yields through the
  `@thinkrail/ui` `DialogContent` primitive). Keys are handled on the input; the rows are
  `tabIndex=-1` and `mousedown`-prevented so focus never leaves the field, so the field is the listbox's
  `combobox` (`aria-controls`, `aria-activedescendant` naming the selected option's id) and the status is
  a polite live region, as in the palette — a screen reader hears the selected match and the counts.
  An incomplete scan announces the limit even with zero hits; only a complete scan can say “Nothing found.”
  Strings are `en.json` keys; icons are Remix; typography is `tr-code-text` for the query and lines.
- **Host state**: the dialog is told `ready`, `offline` or `unsupported` (a host before `search.text`,
  [[submodule-web-shell]] derives it from `supportsTextSearch`); only `ready` sends requests, the other two
  explain why nothing is searched. With no context (no project selected) the status says so.

## Get right

- A superseded search must never repaint the list: the `seq` gate lives in `applyTextSearchBatch`, not in
  the dialog.
- Clearing (a blank or too-short query) drops the active `seq` too, so the search it replaced cannot set
  `searching`, `failed`, results or a selection once its batches or rejection arrive late. A rejection
  forgets the request key only when `failTextSearch` accepted it, so a stale one never clears a newer key.
- The results belong to the context they were asked for: results from another workspace are hidden (not
  cleared) when the context changes, and the same query re-runs there.
- Opening a match closes the window first, so the file tab receives focus and the reveal is seen.
