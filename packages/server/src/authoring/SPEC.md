---
id: submodule-server-authoring
type: submodule-design
status: active
title: authoring — skills and AGENTS.md rules the user saves
parent: module-server
depends-on: [module-contracts]
references: [submodule-server-templates, submodule-server-history]
tags: [skills, repeat-hint]
---

## Responsibility

Writes the two agent-facing files the repeat hint offers besides a prompt template (which stays with
`templates`): a new **skill** (`<root>/<name>/SKILL.md`) and a **rule** appended to the context file pi
loads (`AGENTS.md` / `CLAUDE.md`). It also answers where those files would go (for the editors'
"will be written to" line and append preview) and the bodies of skills that already exist (the
detector's covered check). Consumed by the `authoring.targets` / `skill.create` / `rule.append` /
`history.repeat` handlers; it owns no WS surface and resolves no workspace — the caller passes `cwd`.

## pi facts (`@earendil-works/pi-coding-agent`, the catalog-pinned version)

Verified in `dist/core/package-manager.js`, `dist/core/skills.js` and `dist/core/resource-loader.js`;
re-verify on a pi bump.
- **Skill roots pi loads without settings:** `<cwd>/.pi/skills` and `.agents/skills` in the cwd and its
  ancestors up to the git root (both only when the project is trusted), `<agentDir>/skills`, and
  `~/.agents/skills`. A directory holding `SKILL.md` is a skill; same-name skills resolve first-wins.
- **Frontmatter:** `description` is required (non-empty) or the skill is not loaded; `name` falls back to
  the directory name; a name over 64 chars or outside `^[a-z0-9-]+$` (or with leading/trailing/double
  hyphens) only warns. `/skill:<name> <args>` expands to the body with the args appended after it.
- **Context files:** from `<agentDir>` and from the cwd up to `/`, the first existing of
  `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, `CLAUDE.MD` per directory. A new or
  changed skill or context file reaches a live session only through its resource reload.
- These rules are private to pi, so the host copies them; [[pi-compatibility]] registers the copies, and
  `piParity.test.ts` pins them against the installed dist (`loadProjectContextFiles`,
  `DefaultPackageManager.resolve()`, `substituteArgs`).

## Design

- **Targets** (`skillRoots(cwd?)`, `ruleTargets(cwd?)`; the handler adds `templates`' dirs): personal skills go to `~/.agents/skills` (every agent that
  reads the shared `.agents` layout sees them, not only pi), project skills to
  `<cwd>/.agents/skills`. The rule file is the context file pi would load from `<agentDir>`
  (personal) or `<cwd>` (project) — exactly pi's per-directory choice, the first existing of
  `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, `CLAUDE.MD`, else a new `AGENTS.md`.
  An existing override is therefore the target: pi loads only that one file per directory, so a
  rule written to the `AGENTS.md` beside it would report success and never load. Each rule target
  carries its path (the editor shows the file name), whether it exists and its last lines, so the
  editor previews the exact append.
- **`createSkill`:** the name passes contracts' `isValidSkillName` (pi's rule, enforced instead of
  merely warned, so the file always loads silently), the content's frontmatter must parse with that
  `name` and a non-empty `description`, content is capped at `MAX_AUTHORED_BYTES` (256 KiB), and an
  existing `<root>/<name>` is **never overwritten** (the coded `SKILL_EXISTS`, so the editor can ask for
  another name in the user's language).
- **`appendRule`:** appends `- <rule>` as its own paragraph (one blank line before it unless the file
  already ends with one), creating the file when absent. The rule is one line: newlines collapse.
- **No-follow gate:** like `templates`, every repo-controlled path component (`<cwd>/.agents`,
  `<cwd>/.agents/skills`, the project rule file) is `lstat`ed and a symlink is refused loudly, so a
  checked-out repo cannot turn a save into a write outside the worktree. Personal paths are exempt
  (user-owned, routinely symlinked by dotfile managers). The rule target is chosen the way pi
  chooses it, following symlinks; a symlinked project file is then refused, never skipped —
  skipping it would create an `AGENTS.md` that pi loads *instead of* the linked file.
- **Covered bodies** (`coveredSkillBodies(cwd?)`): `SKILL.md` bodies one level under the four pi-native
  roots (no plugin or other-agent roots), behind a `(path, mtime, size)` cache, so the check stays a
  `readdir` + `stat` per call once warm.

## Boundary

- **Public surface (barrel):** `skillRoots`, `ruleTargets`, `createSkill`, `appendRule`,
  `coveredSkillBodies`, `MAX_AUTHORED_BYTES` (+ their input/root types). Every function takes optional
  `{ home, agentDir }` roots (defaults pi's own `process.env.HOME || homedir()` / `getAgentDir()`, read per call) so tests never touch
  the real home.
- **Allowed deps:** `@earendil-works/pi-coding-agent` (`getAgentDir`, `parseFrontmatter`, `CONFIG_DIR_NAME`
  — root exports only), `@thinkrail/contracts`, `@thinkrail/shared/codedError`, `node:fs`, `node:os`, `node:path`.
- **Forbidden:** importing `agent` / `workspaces` / `projects` / `templates` (the handler composes them),
  reloading sessions (the handler's `requestSessionReload`), writing outside the targets above,
  overwriting an existing skill.
