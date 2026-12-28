---
id: submodule-web-chat-tools
type: submodule-design
status: active
title: tools — built-in tool renderers
parent: submodule-web-chat
depends-on: [module-contracts]
tags: [chat]
---

## Responsibility

The **app-local presentation halves of bundled tools**, joined to server-side capabilities by tool name
(the extension model lives in the parent spec). `register.ts` wires these renderers via
`registerToolRenderer` (and, for `mcp__*` alone, `registerToolRendererPrefix`) — renderer +
collapsed-header summary + chrome/prominence — as a side-effect import of both lazy entry points that render
tool cards, `ChatView` and `ResourceTab` (a kept MCP or subagent tab can mount before the chat chunk loads). Extracted extension
renderers are registered by the host's `extensions/registry.ts`. Unregistered tools fall back to
`DefaultToolRenderer` and are treated as **routine** (they fold into activity groups).

## What's here

- **Core pi tools** — `BashCard` (terminal block), `ReadCard`/`WriteCard` (project-relative path +
  highlighted textual file), `EditCard` (path + removed/added line diff). All **routine**. A settled `read`
  (success or error) and a successful `write`/`edit` use the shared structured file-link primitive when the
  path belongs to the active worktree, opening the shell's preview slot; a running/failed mutation or foreign
  path stays text. `EditCard` uses the parent chat's shared edit path for both display and navigation,
  including the confirmed spelling from a successful edit's details when available. Image content
  returned by `read` is previewed by the parent chat module's common result-content layer, the same path as
  every other image-producing tool; `ReadCard` does not special-case image payloads.
- **`ResolveCommentCard`** — the compact receipt for the host-owned `resolve_comment` review tool
  (capability: the server's `agent` module + `reviews` seam; see [[submodule-server-reviews]]): a ✓ +
  the resolved comment id/note, or, for a review-loop finding's `outcome`, a muted ✕ "dismissed" or a warning
  ? "escalated to you". **Routine** — the review sidebar is where resolution state lives; the
  card is just the in-transcript trace.
- **`RequestReviewCard`** — the verdict card for the host-owned `request_review` tool (capability: the
  server's `agent`/`host` request-review seam, which spawns a read-only review subagent). Reads the
  structured `PlanReviewResult` from the tool result's `details` (defensively, via
  `isPlanReviewResult`), shows an approve/request-changes indicator + the reviewer's one-paragraph
  summary, and renders findings as the shared fold-out `ReviewPackageComments` (comment→item mapping
  and the row primitive both live in `reviewPackage.ts` + `ReviewPackageComments.tsx`, reused by the
  `reviewFix`/review-package renderers). Registered `primary` + `defaultExpanded`; `data-verdict` +
  `data-testid="request-review-card"` are the test hooks. When the call settles without a parseable
  verdict it renders the tool's own text as a plain error receipt (`data-testid="request-review-error"`)
  and falls back to `tools.requestReview.noVerdict` only when the result carries no text: `request_review`
  refuses a plan step with no change set, and that refusal is the only thing the reader can act on — a
  bare "no verdict" line hides it.
- **Ask user question** is owned by [[module-ext-ask-user-question]], outside this module. Its card
  registers bare, `interactive` and `dock` through the public web entrypoint (the chat renders an awaited
  call in its interaction dock — see the parent spec); the plan page renders it through the registry.
- **`StartWorkspaceCard`** — the card for the host-owned `start_workspace` tool (capability: the server
  `agent` workspace tools + the `host` workspace-tools seam). It reads the started ids from `details`
  defensively and shows the prompt (folded when long), the branch/base/model meta, and the workspace's
  **live** name through `ChatActions.WorkspaceName`: the child renames its workspace from `workspace-N` on
  its first turn. **Open workspace** goes through `ChatActions.openWorkspace`. Registered `primary` +
  `defaultExpanded`. `workspace_status` keeps the default renderer — its text report is the product.
- **`OpenProjectCard`** — the card for the host-owned `open_project` tool (capability: the server `agent`
  project tool + the `host` project-tools seam). It reads `details` defensively: while running, the
  `approval` / `cloning` stage and its destination; when done, the project name, its path and whether it
  was cloned, opened or already open. The Clone · Deny question itself is the shell's `ToolPromptSlot`, not
  card code. When the host marked the call `notice` (the first agent clone on this host) it adds a
  **Change default folder** link through the optional `ChatActions.openWorkspacesSettings` (Settings ›
  Workspaces, supplied by `ChatTranscript`); without it the sentence stays as text. Registered `primary` +
  `defaultExpanded`.
- **Visualize** is owned by [[module-ext-visualize]], outside this module. Its primary/default-expanded
  registration reaches chat through the public web entrypoint.
- **Spec-graph tools** — one defensive `SpecToolCard` registered for all seven `spec_*` names. Each keeps
  the capability's readable text, folds long output, replaces redundant args JSON with a meaningful
  activity summary, and turns only exact standalone worktree-path tokens obtained from known successful
  result `details` shapes into preview actions; a shorter known path never links a suffix inside another
  path. `spec_delete` never links its successful deleted path. Routine.
- **Web access** owns its routine search/fetch/stored-content renderers in the extension
  ([[submodule-web-chat-tools-web]]), not in the app-local registration list.
- **`mcp/`** — pi's built-in MCP tools: the `mcp__*` card (server / tool, key/value args, ordered text,
  collapsed JSON tree of the host's structured-content summary, Full output, sign-in action), the
  resource listing/read cards and `tool_search`; own child spec ([mcp/SPEC.md](mcp/SPEC.md)). Routine.
- **The five `todo_*` tools** deliberately keep routine fallback receipts: their connected product surface
  is the chat plan, not a second renderer system in this module.
- **`subagent/`** — delegation renderers for `pi-subagents`: `AgentCard` (the `Agent` tool — **primary**;
  also registered for `get_subagent_result`, routine), `BreakdownCard` (`delegate_parallel` — bare, primary,
  interactive) and the pure `runDetails` readers/formatters (the
  parent chat's background result row reuses them); own child spec ([subagent/SPEC.md](subagent/SPEC.md)).
- **Shared pieces** — `CodeBlock` (Pierre highlighting), `Collapsible` ("Show all N lines" fold for long output;
  callers supply a stable tool-call-derived id so state and geometry anchoring survive virtualization),
  `ToolFileLink` + exact-reference linked text backed by the parent chat module's shared
  `workspaceFileTarget` + `lib`'s `projectRelativePath`. Pure `toolHelpers` (arg readers, `resultText`,
  `languageFromPath`) and canonical `toolResultContent` parsing live in `@thinkrail/extension-api/web`,
  so extension text extraction and chat's common image layer cannot disagree about valid content.

## Boundary

- **Public surface:** the side-effect `register` import + shared `CodeBlock`/`Collapsible` for sibling
  renderers, and pure readers the parent reuses outside a card: `subagent/runDetails` (result rows) and
  `mcp/mcpResult` (the Resources MCP server detail). No barrel (chat pulls the highlighter — per-file
  imports, as in the parent).
- **Allowed deps:** parent chat primitives (`toolRegistry`, `Markdown`, `ChatActions`, `interactionState`,
  `fileTargets`, `foldState`, `HighlightedHtml`);
  `contracts` (types and pure guards); `@thinkrail/ui/*` (including
  `attention-line`, the "Your input is needed" line shared with extension prompts);
  `@thinkrail/extension-api/web`; `lib`; `@remixicon/react`.
- **Forbidden:** value-importing any `pi` package; `store`/`transport` (renderers stay presentational —
  extraction-ready into a future `packages/chat-ui`).

## Get right

- **Render defensively:** a tool's `details` result shape is not a stable API — read best-effort and
  fall back to its text content (`resultText`). Missing structured references remove links, never prose.
- File actions come only from explicit args/details and only through `ToolRenderProps.onOpenFile` (open) or
  the chat's resource scope and host (render a `ResourcePreview`, open in tab); never infer them from arbitrary result
  text or import app integration into a renderer.
- Tool names must match the capability exactly — the name is the join key. The one sanctioned exception
  is the `mcp__` prefix: pi names MCP tools `mcp__<server>__<tool>`, so the registry resolves an exact
  name first and the longest registered prefix second, through **one** resolver shared by renderer,
  summary, chrome and prominence. Prefix renderers never load code from a server; they render pi's result
  ([mcp/SPEC.md](mcp/SPEC.md)). The three resource tools and `tool_search` register exactly.
- Token-utility styling only (no raw hex / inline `style`).
