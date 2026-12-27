---
id: module-ext-claude-mem
type: module-design
status: active
title: Claude-Mem extension
parent: module-thinkrail-extensions
depends-on: [module-extension-sdk]
references: [submodule-server-extensions, submodule-server-agent, submodule-web-extensions]
---

## Responsibility

Opt-in ThinkRail integration for [Claude-Mem](https://github.com/thedotmack/claude-mem) (`Apache-2.0`),
providing:

- A local `:37777` worker HTTP client (`server/client.ts`) and pinned MCP transport presets
  (`npx -y claude-mem@17.18.1 mcp` for local stdio and `https://cmem.ai/api/mcp` with OAuth 2.1 PKCE +
  RFC 7591 dynamic client registration at `https://cmem.ai/oauth/register`).
- Disabled-by-default session tools (`enabled: false`, `allowSave: false`) registered only when opted in
  through `settings`, plus the `claude-mem` progressive-disclosure skill (`skills/claude-mem/SKILL.md`).
- A minimal web half (`web/`) rendering tool output with shared host utilities and locale keys.

## Boundary

`@thinkrail/ext-claude-mem/server` default-exports the `claude-mem` `ServerExtension` descriptor.
`@thinkrail/ext-claude-mem/web` default-exports the matching `defineWebExtension` descriptor. Neither half
imports the other or host internals; `server/` uses only `@thinkrail/extension-sdk/server` types, pi types,
`typebox`, and Node.js standard library modules (`node:http`, `node:https`, `node:net`, `node:crypto`,
`node:path`).

## Invariants

- **Disabled by default:** Both `settings.enabled` and `settings.allowSave` default to `false`. When
  disabled, `sessionExtensions` registers zero tools and the client makes zero network calls.
- **Verified worker routes only:** `GET /api/health` (no auth headers), `GET /api/search?format=json`,
  `POST /api/context/semantic` (`q` only for `>= 20` trimmed chars, verifying returned IDs via batch lookup; `/api/search` fallback for `1–19` chars),
  `GET /api/timeline` (`anchor` XOR `query`, `isError: true` refusal, ignores `User Prompt #<n>` headings and verifies unlabelled Markdown IDs via batch lookup without exposing raw payloads),
  `POST /api/observations/batch` (`countAccess: false`), and `POST /api/memory/save` (`allowSave: false`
  default, passes `cwd` when available, empty post-redaction refusal, 2xx refusal flag checks).
- **Transport & attribution:** Loopback-only URLs by default (`localhost`, `127.0.0.0/8`, `::1`,
  `::ffff:127.0.0.0/104`); `https://` required when `allowRemote` is enabled; `user:pass@` and control
  chars rejected; HTTP 3xx redirects refused; direct `node:http`/`node:https` with `agent: false` (no env
  proxy or `.netrc` inheritance); 1 MiB response cap with `Content-Length` and stream-completeness checks;
  `User-Agent: claude-mem-thinkrail/0.1.0`; zero `Origin`/`Referer`/`Sec-Fetch-*` headers.
- **Pre-save privacy & project isolation:** Linear-time quote-aware `<private>...</private>` scrubber plus
  recursive case-insensitive `Bearer`/API-key/PEM redaction across `text`, `title`, and `metadata` keys and
  values; fail-closed `project` resolution and defensive per-project filtering on all read responses.

## Verification

`server/index.test.ts` exercises the descriptor, disabled-by-default behavior, pinned MCP presets, URL
validation, linear-time `<private>` scrubbing (5,000 malformed `<private ` tokens in `<10ms`), secret
redaction, project isolation, redirects, truncated streams, and all `:37777` routes against a loopback
`node:http` mock server.
