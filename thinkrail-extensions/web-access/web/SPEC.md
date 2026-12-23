---
id: submodule-web-chat-tools-web
type: submodule-design
status: active
title: web tool renderers (search / fetch / stored content)
parent: module-ext-web-access
depends-on: [module-extension-sdk]
tags: [chat, web-tools]
references: [module-resource-renderers]
---

## Responsibility

Presentational renderers for three of the tools exposed by **`pi-web-access`** (its `source_check` and
`web_enable` use the default renderer) — composed on the server by
the `web-access` ThinkRail extension ([[module-ext-web-access]]) — joined
to that capability by **tool name**: `WebSearchCard` (`web_search`), `WebFetchCard` (`fetch_content`), and
`WebStoredContentCard` (`get_search_content`). `index.ts` declares all three and their collapsed-header summaries
on the extension's web descriptor.

## Boundary

- **Owns:** `WebSearchCard` (query + provider + synthesized answer/sources), `WebFetchCard` (fetched URL or
  local-video path + extracted content), `WebStoredContentCard` (response id + selected query/URL + recovered
  full content), their shared folded Markdown result body, and registration.
- **Public surface:** `./web` default export, no side-effect registration.
- **Allowed deps:** `@thinkrail/extension-sdk/web` (descriptor, tool contracts and pure helpers), `/i18n`,
  `/resources` (`ToolFileLink`, `Collapsible`, `useOptionalResourceHost` for Markdown), React and Remix Icon.
- **Forbidden:** importing pi packages, `pi-web-access` or app internals.

## Get right

- **Render defensively.** `pi-web-access`'s `details` shape is not a stable public API, so read `result`
  best-effort (provider name via optional chaining) and otherwise render the tool's **text content**
  (`resultText`) — never hard-depend on a `details` field. Args drive headers/summaries: first query for
  search; first URL/local path for fetch; selected query/URL then response id for stored content.
- Successful text content is folded and rendered as Markdown, so synthesized citations and fetched links
  are real safe new-tab links rather than highlighted Markdown source. Error text remains plain. Without a resource host, show the raw text.
- `fetch_content` treats only HTTP(S) as an external anchor. Any other input is a structured local-path
  candidate and uses the host's worktree gate; a foreign absolute path stays inert instead of becoming a
  broken same-origin link.
- Token-utility styling only (no raw hex / inline `style`).
- Tool names `web_search` / `fetch_content` / `get_search_content` must match the extension exactly.
