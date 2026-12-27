---
name: claude-mem
description: Progressive-disclosure persistent memory workflow for Claude-Mem (:37777 worker and pinned MCP transports). Use when the user has enabled the Claude-Mem extension or configured the Claude-Mem MCP server and wants to recall prior decisions, architecture notes, or workspace observations.
---

# Claude-Mem

Use 3-step progressive disclosure for cross-session memory recall with strict per-project isolation.

## Built-in Extension Workflow

When the built-in `claude-mem` ThinkRail extension is enabled in Settings, call the native tools (automatically scoped to the active workspace):

1. **Search (`claude_mem_search`):** Start with compact search (`GET /api/search?format=json`, or `POST /api/context/semantic` when `semantic: true` and query >= 20 chars; 1–19 char queries fall back to `/api/search`).
2. **Timeline (`claude_mem_timeline`):** Fetch chronological context around a promising `anchor` ID or `query` (never both).
3. **Observations (`claude_mem_observations`):** Retrieve full observation records by ID with `countAccess: false`.
4. **Save (`claude_mem_save`):** Available only when `allowSave` is explicitly opted in.

## Pinned MCP Server Workflow

When connecting via MCP (either local stdio or hosted Streamable-HTTP), discover the configured server's tools (`search`, `timeline`, `get_observations`, and optional `save_memory`) through pi's MCP namespace and pass an explicit `project` argument on every local read:

- **Local stdio (zero API key for local SQLite/FTS5 reads):**
  - Command: `npx -y claude-mem@17.18.1 mcp`
  - Prerequisites: Node `^20.19.0 || >=22.12.0` + Bun `>=1.2.16`, one-time `npx claude-mem install`
- **Hosted Streamable-HTTP:**
  - URL: `https://cmem.ai/api/mcp`
  - Auth: OAuth 2.1 PKCE + RFC 7591 dynamic client registration at `https://cmem.ai/oauth/register`

## Privacy & Isolation

- Wrap sensitive content in `<private>...</private>` tags; secrets (`Bearer`, API keys, PEM keys) and `<private>` blocks are stripped before saving.
- Never mix observations across projects; every request is scoped to the active or explicitly supplied `project` identifier.
