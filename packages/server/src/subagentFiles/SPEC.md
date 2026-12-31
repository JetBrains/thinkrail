---
id: submodule-server-subagentfiles
type: submodule-design
status: active
title: subagentFiles — the agent editor's files
parent: module-server
depends-on: [module-contracts, module-pi-subagents]
tags: [subagents, public-surface-checked]
---

## Responsibility

Reads and writes agent definition files for the Settings › Agents editor: the personal folder
(`<agentDir>/agents`) and a checkout's `.pi/agents` (new project agents) and `.agents/agents` — the folders
[[module-pi-subagents]]' `agentDefinitionDirs` names, so the editor and discovery never disagree on where
definitions live. Parsing, formatting, precedence, the templates and the Claude Code translation are
pi-subagents' (one parser: `inspectAgentDefinition`; one writer: `authorAgentDefinition`); this module
adds the file rules. It owns no WS surface: `host/subagentEditor.ts` resolves a workspace to its checkout and
trust, maps results to the wire and moves the `disabledSubagents` entry of a renamed agent.

## Public surface (barrel)

`agentDirs`, `AgentDirs`, `agentVersion`, `listAgents`, `readAgentFile`, `AgentFileRead`, `saveAgentFile`,
`AgentSave`, `AgentSaved`, `deleteAgentFile`, `personalAgentPath`, `readClaudeAgentFiles`, `ClaudeAgentFile`,
`builtinAgentDraft`, `readAgentText`, `authorAgentDraft`, `agentStarters`,
`agentGenerationContext`, `AgentDefinition`, `AgentListing`.

## Rules

- **Only files directly in the agent folders.** A caller's path must be a `.md` file (not a dotfile)
  whose parent is one of the folders; anything else is `AGENT_PATH_UNSAFE`.
- **Project paths never follow a link.** Every part of `.pi/agents` or `.agents/agents` below the checkout
  and the file itself are checked with `lstat`; a link anywhere makes the listing skip it and a read or write
  refuse with `AGENT_PATH_UNSAFE`, so a checked-out repository cannot turn an edit into a write elsewhere
  (the rule `templates` applies to `.pi/prompts`). The personal folder is the user's own and follows links
  (dotfile managers link it). Discovery itself still follows project links, so a linked project agent loads
  without being listed here — the same accepted asymmetry as templates.
- **256 KiB cap** (`MAX_AGENT_FILE_BYTES`, pi-subagents'). A larger file lists with a `too-large` problem
  and is never read; discovery skips it too. A draft whose text would exceed it is refused (`AGENT_INVALID`).
- **Versions.** A file's version is the SHA-256 of its text. `saveAgentFile` and `deleteAgentFile` with an
  `expectedVersion` refuse a file that changed or disappeared since it was read (`AGENT_CHANGED_ON_DISK`).
- **Create is exclusive.** A new agent is written to `<name>.md` with `wx`; an existing file — including one
  differing only in case on a case-insensitive file system — is `AGENT_EXISTS`. A new or renamed agent's name
  must match `^[a-z0-9][a-z0-9-]{0,63}$` (`AGENT_INVALID`) and must not be a built-in's name, nor, for a
  project agent, a personal agent's (`AGENT_EXISTS`): a file can never shadow a built-in (decision 6), and a
  project agent under a personal name would never load. A personal agent may take a project agent's name;
  the project one then lists as shadowed.
- **Writes round-trip.** A save formats the draft over the current text (unknown keys and their order
  kept), reads it back and refuses with `AGENT_INVALID` when any value would be ignored, lowered or read
  differently, before anything touches disk.
- **Rename moves the file.** When the draft's name differs from the file's, the text is written to
  `<new name>.md` exclusively and the old file removed; `renamedFrom` tells the host which
  `disabledSubagents` entry to move.
- **Claude Code files** for the import: the project's `.claude/agents` (no links) and `<claudeDir>/agents`,
  each `.md` under the cap; `agentStarters` translates them with `translateClaudeAgent` next to the templates.
- No cache: every call reads the folders, like `templates`.

## Boundary

- `AgentDefinition` and `AgentListing` are pi-subagents' types, re-exported so the host maps listings
  without importing pi-subagents.
- **Allowed deps:** `pi-subagents` (barrel), `@earendil-works/pi-coding-agent` (`getAgentDir`),
  `@thinkrail/contracts` (types), `@thinkrail/shared/codedError`, `node:*`.
- **Forbidden:** `host`, `workspaces`, `projects`, `settings`, `agent` — the caller passes the checkout
  and applies settings; reading or writing anything outside the folders above.

## Verification

`subagentFiles.test.ts`: the folders, exclusive create and the refused names, the round-trip and size
refusals, the version check, unknown keys kept and the rename, delete's version check, links never
followed on project paths, the listing's oversized, invalid and shadowed files, and the starters.
