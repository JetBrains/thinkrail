---
id: module-ext-visualize
type: module-design
status: active
title: Visualize extension
parent: module-thinkrail-extensions
depends-on: [module-extension-sdk, module-pi-visualize]
references: [submodule-web-chat, submodule-server-extensions]
---

## Responsibility

The ThinkRail halves of the `visualize` tool. `./server` composes the portable capability
([[module-pi-visualize]]) with the **strict** mermaid validator the browser renderer agrees with; `./web`
is the props-driven presentation. The tool name joins the two without a wire change.

## Boundary

Two entrypoints and no root barrel. `@thinkrail/ext-visualize/server` default-exports
a `ServerExtension` descriptor with per-session `createVisualizeExtension` and no children or skill
packages. It imports `@thinkrail/extension-sdk/server` types, `@thinkrail/pi-visualize`,
`mermaid`, `linkedom`, and `node:fs`/`node:path`. `@thinkrail/ext-visualize/web` default-exports a `defineWebExtension` descriptor.
It uses `@thinkrail/extension-sdk/web`, `@thinkrail/extension-sdk/i18n` for its `visualize.*` strings,
`@thinkrail/extension-sdk/resources` (`FramedResourcePreview` and `MermaidView`), React and Remix Icon.
Neither half imports the other, app/host internals, or (web) any pi package.

## Strict validation (server)

The validator is the one injected through the pi package's `validateMermaid` seam, which **replaces** the
package's best-effort `lovely-mermaid` probe; the package still owns shape checks, empty-source rejection,
source enumeration and the field-specific diagnostic. The guarantee is **syntax parsing by the exact
`mermaid` version the web renderer uses** (catalog-pinned), not SVG/layout success — the renderer keeps
its defensive fallback.

- `mermaid` needs browser globals while its parser initialises and DOMPurify needs a real `document`
  for flowchart/class/state/gantt/mindmap (verified under Bun), so `linkedom` is required, not optional:
  a lightweight DOM exists only during the lazy `import("mermaid")`, and the previous `window`/`document`
  descriptors are restored in `finally`.
- `mermaid.parse` calls are serialised through a promise tail stored on the mermaid instance (so every
  loaded copy of this module shares it) because mermaid resets shared configuration per parse.
- The packaged hosts leave out mermaid's layout engines and `katex`, which only drawing imports
  ([[module-server]], `externalModules`), so the validator must stay parse-only.
- Invalid syntax surfaces as the package's `isError` tool result asking the model to correct and retry;
  the extension injects no prompt and forces no retry.

The factory is composed per parent session (`sessionExtensions`) so file previews use the host's
`session.workspaceFiles` ([[submodule-server-extensions]]), shared with ask-user-question instead of copied:
a path must be relative, stay inside the session cwd (lexically and after resolving links, with the host
read guard's containment rule, so `..draft.html` is a name and not a parent), name a regular file and stay
out of `.git`, else the tool result asks the model to write it first — the same paths the host's
`fs.readFile` then serves, so the card never reports what the tool accepted as unreadable. `scratchDir` is
`.thinkrail/context/mockups/`, inside the host's gitignored scratch dir, so mockups never become project
changes. **Every diagram and comparison is kept as an artifact**: `server/save.ts` is the injected
`saveVisualization`. It first asks the host to `ensureArtifactsDir` (so a folder that `git clean -fdx`
removed comes back with its self-ignoring `.gitignore`, never as files git would stage), then writes the
result's markdown to `<artifactsDir>visualize/<YYYYMMDD-HHMMSS>-<slug>.md`
(`artifactsDir` is `.thinkrail/context/`; the slug comes from the title, Unicode letters kept, else the
type) with an exclusive create and a `-2`, `-3`, … suffix on collision, so an earlier visualization is never
overwritten. The markdown renderer draws its ```` ```mermaid ```` fences, so the Artifacts tool opens it as
the diagram the chat showed. Without an `artifactsDir` (the Settings catalog's inert session) nothing is
saved. The descriptor also declares `artifactTools: { visualize: { presented: visualizedPaths } }`, so the
host's artifact index marks the shown file, its `before`, and the saved copy as results the agent
presented ([[submodule-server-artifacts]]).

The host composes this descriptor from the server registry ([[submodule-server-extensions]]); a strict
validation call through that composition is pinned in `packages/server` (dev) and in the artifact probes
(CLI binary and desktop), so the vanilla probe can never be what runs in ThinkRail.

## Rendering contract (web)

Diagrams, comparison options and recommended choices preserve the existing chat presentation. A
completed `type: "file"` call renders `FileCard`: the title, the `before → path` links (through
`onOpenFile`), and [[module-resource-renderers]]' `FramedResourcePreview` for the path and `before` — the
same renderers, diff and review comments as diff review. The card frame is a fixed 480px box (Monaco and
bounded diffs need a height) whose toolbar adds **Open in tab** (`host.openFile` keep, or
`host.openComparison` for a before/after) and **Full screen** (a dialog rendering the same preview with
Split/Inline; renderer choice and view state, such as the HTML preview width, are shared with the card).
The frame and its actions live in the SDK because the questionnaire's previews use the same one. A card always shows the file's
**current** content, never a snapshot from the tool call: editing a mockup updates every card that shows it
(review comments follow the file). A mockup deleted under a mounted card leaves it on its last loaded version
under a "Couldn't refresh" notice; a card mounted afterwards shows the load error. That is the price
of anchoring review to real files; the tool guideline asks the agent to keep an earlier proposal as a copy
passed as `before` when it should stay visible. The workspace and chat come from `useResourceScope`, which the chat transcript provides to
its rows, so review sends land in the chat that shows the card; with no host or scope (a subagent transcript)
the card shows only the links. The
registration is primary, expanded by default and `width: "content"`; its title or diagram/comparison/file
summary is available without rendering. A diagram or comparison grows with its bounded diagram viewports; a file preview fills
its fixed frame, has no intrinsic width and so keeps the chat column's width. Invalid or streaming arguments
remain defensive and tool errors preserve readable result text.

`MermaidView` belongs to [[module-resource-renderers]], not this descriptor: chat Markdown must
render fenced diagrams whether or not the extension is present. Diagram and comparison cards use that
same bounded inline and fullscreen viewer. `args` retains focused unit coverage here.
