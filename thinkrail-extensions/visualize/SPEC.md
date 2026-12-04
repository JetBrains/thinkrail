---
id: module-ext-visualize
type: module-design
status: active
title: Visualize extension
parent: module-thinkrail-extensions
depends-on: [module-ui, module-extension-api, module-pi-visualize, module-locales]
references: [submodule-web-chat, submodule-server-extensions]
---

## Responsibility

The ThinkRail halves of the `visualize` tool. `./server` composes the portable capability
([[module-pi-visualize]]) with the **strict** mermaid validator the browser renderer agrees with; `./web`
is the props-driven presentation. The tool name joins the two without a wire change.

## Boundary

Two entrypoints and no root barrel. `@thinkrail/ext-visualize/server` default-exports
`defineServerExtension({ name: "visualize", title, description, sessionExtensions: (session) => [createVisualizeExtension({ validateMermaid, checkFile, scratchDir, saveVisualization })] })`
— no children, no skill packages — and may import `extension-api/server`, `@thinkrail/pi-visualize`,
`mermaid`, `linkedom`, and `node:fs`/`node:path`. `@thinkrail/ext-visualize/web` default-exports a `defineWebExtension` descriptor plus
named `MermaidView` for fenced mermaid in chat markdown, and consumes `extension-api/web`, per-file UI
primitives, `@thinkrail/resource-renderers` (`ResourcePreview` and the host seam), contracts,
`@thinkrail/locales/react` for its strings (`visualize.*` keys), React and
Remix Icon. Neither half imports the other, app/host internals, or (web)
any pi package; the browser loads `mermaid` lazily inside the renderer, never in the eager entry chunk.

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
the app's chat highlighter. `args` and pan/zoom math retain focused unit coverage.
