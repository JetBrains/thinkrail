---
id: module-thinkrail-workflow
type: module-design
status: active
title: pi-thinkrail-workflow — pi extension shipping the workflow system
parent: architecture
depends-on: [module-spec-graph]
tags: [pi-extension, workflow, skill, workflow-system]
references: [module-workflow-tests, module-pi-ask-user-question, module-ext-ask-user-question]
---

## Responsibility

`pi-thinkrail-workflow` is a pi extension that ships ThinkRail's **workflow system** — skills that
codify how the agent should *run a piece of work*. (Contrast: `pi-spec-graph` defines what the spec
model *is*; `visualize` is a rendering tool.) It contributes exactly two things, wired by the
`package.json` pi manifest (`pi: { extensions: ["./index.ts"], skills: ["./skills"] }`):

- **`index.ts`** — an `ExtensionFactory` registering one always-on `before_agent_start` rule that,
  at the start of a new piece of work, sends project onboarding, PR lifecycle work, reviewing a pull
  request the user is not shipping, and every change to
  what the product does (a feature, a behavior change, or a bug fix) to the root router skill
  (`choosing-a-workflow`); the entry model and its rationale live in [[submodule-workflow-skills]]
  (rule 4). Work already routed resumes its active workflow; work that changes no behavior proceeds
  directly without loading or announcing one.
- **`skills/`** — the workflow skill family: the root router that classifies workflow-eligible
  work, plus the worker and concept skills reached from it. The **authoritative roster is the
  family table in [[submodule-workflow-skills]]**, alongside the system's design — concept model,
  skill roles, meta-rules, per-skill rationale. This spec keeps no roster of its own (a second list
  would drift — the partial enumeration this bullet replaced had already gone stale, omitting the
  concept skills) and names an individual skill only where a package-level decision is about it
  (the root router above; the authoring checklist under Boundary).

The package grows by adding `skills/<name>/` sub-modules (a new tool would go under a `tools/`
sub-module if one is ever needed); nothing about the layout — or the system's shape — changes to add
the next skill (meta-rule 12 in [[submodule-workflow-skills]]).

## Knowledge delivery

The Tomato Issue worker is owned by [[module-ext-tomato-issue-workflow]], not this package's skill
root. The router retains its by-name handoff when that optional built-in skill is available; shared
workflow skills stay here. This keeps Tomato's extension switch authoritative without loading a second
host-owned copy.

Same mechanism as `pi-spec-graph` ([[module-spec-graph]]): each workflow lives in its own skill,
auto-discovered via the `pi.skills` manifest / `additionalSkillPaths`. The `before_agent_start` rule
mirrors `pi-spec-graph`'s `SPEC_RULE` — including its mechanism: the handler mutates
`systemPromptOptions.sections` under the `pi-thinkrail-workflow` tag and returns nothing, so pi patches
that one section instead of forcing a whole prompt ([[module-spec-graph]] owns the rationale). Short and
byte-stable so it rides every run without churning provider prompt-caching, and a pointer, not a
restatement — it applies only at the start of new work, while an already-routed continuation resumes its
active workflow, re-reading that workflow's skill when its text is no longer in context (compaction drops
loaded skill bodies; the host's `skillCarryover` re-attaches them within a budget, so this is the backstop
for a truncated or dropped body). Routing rules live once in the router skill; each workflow's steps live once in its own
skill. The setting-up-a-project family carries no rule of its own — the root router routes onboarding to
the dispatcher (whose `description` also self-triggers), and in-app the Welcome screen's "Set up project"
card seeds the `/skill:setting-up-a-project` command — pi's skill-command syntax that **forces** the
dispatcher to load rather than relying on description-matching (see [[module-web]]).

## Boundary

- **Allowed deps:** `@earendil-works/pi-coding-agent` (**types only** — `ExtensionAPI`/`ExtensionFactory`),
  as a `peerDependency`. No `typebox`: this package registers no custom tool, only a
  `before_agent_start` rule and skill content.
- **Forbidden:** any `@thinkrail/*` package, `apps/web`, `packages/server` internals — reached only by
  tool *name* (`ask_user_question`, `spec_*`), never by import.
- **Workspace-internal, no longer tied to a host-only tool.** The skill content reaches capabilities by
  tool *name* only: `spec_*` from the portable `pi-spec-graph`, and `ask_user_question` from the portable
  `@thinkrail/pi-ask-user-question` package ([[module-pi-ask-user-question]]) — composed into ThinkRail by
  [[module-ext-ask-user-question]], installable from npm in vanilla `pi`. When the tool is absent
  (switched off in Settings → Extensions & skills, or never installed), `asking-user-questions` asks the round as a
  plain chat message and ends the turn, so no workflow blocks on it. The package still does not claim to
  run under vanilla `pi` — it is unpublished and staged only by ThinkRail — and it stays its own package
  rather than folding into `packages/server` for the same reason `packages/shared` isn't folded into
  `server`: a `SKILL.md` has no runtime coupling to the WS/session layer — it only needs a path handed to
  `additionalSkillPaths`.
- **The authoring checklist ships with the product — deliberately.** `writing-workflow-skills` is
  dev-facing (it edits this package), yet it stages into every ThinkRail project like the rest of the
  family: excluding one skill would complicate the staging path for little gain, and its trigger is
  narrow. The skill body carries the corresponding workspace guard — when `packages/pi-thinkrail-workflow`
  is not in the workspace (a ThinkRail-managed project, where these skills are a read-only staged
  cache), it says so in one line and stops; the family is extended only at its source, the thinkrail
  repo.

## thinkrail integration

`packages/server/src/agent/extensions.ts` adds this package the same way as `pi-spec-graph`:
`require.resolve("pi-thinkrail-workflow/index.ts")` on `additionalExtensionPaths`, its `skills/` dir on
`additionalSkillPaths`.

## Testing

`index.test.ts` pins the one runtime behavior this package has: the factory registers a
`before_agent_start` handler that puts `WORKFLOW_RULE` into `systemPromptOptions.sections` and returns
nothing — for runs started by a user prompt and by a custom message alike (pi 1.2 emits the event for
both, discriminated by `messageType`) — and pi's own renderer (`buildSystemPromptSections` /
`buildSystemPrompt`) turns those mutated options into a `<pi-thinkrail-workflow>` block ordered after `cwd` and ending the prompt — the tail
position the old free-text append had. pi does not re-export that renderer from its package root or
`core/index.ts` (only its `BuildSystemPromptOptions`/`NormalizedBuildSystemPromptOptions` types are
root-exported), so the test reaches `dist/core/system-prompt.js` by resolved path; a pi that moves it breaks the
import loudly rather than silently weakening the assertion. The options literal is typed
`NormalizedBuildSystemPromptOptions`, so a shape change is a compile error. The rule's *wording* is prose,
not contract, and stays unpinned.

Skill behavior is tested headlessly by the **workflow-test harness** — design, verdict model,
suites, and coverage live in [[module-workflow-tests]] (`bun run test:workflows`; on-demand — needs
pi auth, spends real tokens, never a commit/CI gate). Per-skill observation status lives in the
family table ([[submodule-workflow-skills]]). Slice 3 (worker flows end-to-end) is partially landed:
`importing-a-codebase` runs in the harness's importing suite (adoption + regression scenarios, added
with the doc-adoption work). Remaining follow-up — scenario definitions only, no new machinery:
`starting-a-new-project` / `brainstorming` full runs via the user simulator (design record:
[[module-workflow-tests]]).

The import branch is additionally covered **through the app** by a tagged `@agent` browser e2e
(`e2e/setting-up-a-project.live.spec.ts`): it turns a workspace worktree into a code-only project,
drives the Welcome card's exact `/skill:setting-up-a-project` command, and asserts the flow drafts
`goal-and-requirements.md` (rendered in the Specs rail) — proving the button's `/skill:` seed drives
the flow on the `session.prompt` path, which no headless scenario exercises.

## Non-goals

- A vanilla-pi-portable workflow package — would require replacing `ask_user_question` with a
  lowest-common-denominator question mechanism; not worth it for a thinkrail-only host feature (see
  Boundary).
- Any runtime/engine layer for workflows — see "no runtime machinery" in [[submodule-workflow-skills]].
- Reimplementing old thinkrail's `claude-plugin` **ticket/board engineering workflow** (its
  ticket-orchestrator, ticket-implement, bug-fix, spec-review, etc. skills — used by the thinkrail team
  to build thinkrail itself). That is dev-tooling for a different, ticket-based product with no board or
  ticket system to run against here. Porting an individual *product-facing* skill remains fine — that is
  how `setting-up-a-project` arrived ([[submodule-workflow-skills]]).
