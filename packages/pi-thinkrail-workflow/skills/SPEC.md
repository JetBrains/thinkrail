---
id: submodule-workflow-skills
type: submodule-design
status: active
title: skills/ — the workflow family and its meta-layer
parent: module-thinkrail-workflow
references: [module-spec-graph]
tags: [workflow-system, skill, brainstorming, setting-up-a-project, reviewing-a-pr]
---

## Responsibility

The Tomato Issue worker follows this family's conventions but ships separately in
[[module-ext-tomato-issue-workflow]]. Its roster entry below describes the by-name handoff, not
ownership of its files. When the skill is unavailable, the router must not claim it was loaded.

This directory is the **workflow skill family**: process skills that codify how the agent should *run
a piece of work*. This spec is the family's **meta-layer** — the concept model, the three skill roles,
and the meta-rules that govern every workflow skill here. It is the authoritative *why*; the
`writing-workflow-skills` skill carries the actionable authoring checklist and points back here (its
"(rule N)" citations are the meta-rules below). Packaging, delivery, and the package boundary live in
the parent, [[module-thinkrail-workflow]].

Provenance: designed in the (since retired) workflow-system task-spec, researched against
obra/superpowers, gsd-build/gsd-2, Anthropic's skill-authoring guidance, and JetBrains/thinkrail-v1 —
whose workflows are an *example* of a possible future complex workflow, not a template.

## Concept model

- **Workflow** — a repeatable way of running a piece of work, codified as one or more skills.
- **Workflow skill** — one skill = one *externally reachable* workflow *or one shared concept*;
  short, imperative, workflow-focused.
- **Sibling doc** — a file beside a skill's `SKILL.md` holding an internal workflow node (a branch,
  stage, or shared tail) or reference detail; named at the exact step that hands to it, read on
  demand, never discoverable on its own (rules 1 and 3).
- **Argument completion** — a skill's optional frontmatter key `argument-completion: <kind>` (today
  only `pull-request`), read by the host into its slash catalog so prompts can offer the argument;
  pi ignores the key, and a skill without it behaves as before.
- **Template** — a static, non-Markdown file beside the docs (today `reviewing-a-pr`'s
  `brief-template.html`) that a step copies and fills; named in the doc that uses it, never read as
  instructions. It ships like the docs: development reads the skill root in place, and the compiled
  binary and desktop stage embed every file under a skill root, so no packaging list names it.
- **Concept** — one topic's reusable rules, conventions, or mental model — shared ground the
  process skills stand on, codified as its own skill when more than one skill needs it.
- **Handoff** — the explicit, by-name transition at the end of a workflow skill, or a declared
  terminal state.
- **Gate** — a hard discipline point (e.g. "no implementation before the design is approved"),
  written with anti-rationalization notes, not soft advice.
- **Artifacts** — the **spec tree** (the durable record: decisions, contracts, limitations,
  principles — everything the code can't reveal) and **temp docs** (scaffolding for one piece of
  work: a task-spec and/or workflow-declared working files), governed by rules 8–9. The split is
  *lifecycle*, not file type — the task-spec lives in-graph while alive (spec tooling) yet is a temp
  doc. Temp docs also have a designated *home*: the workspace's gitignored `.thinkrail/context/`
  (host-seeded per worktree, zero git footprint, still scanned by the spec tools), so they are live for
  the agent yet never reach the committed tree — durable content lands in the spec tree in place (rule 8).

## Skill roles & handoff contracts

Every workflow skill takes exactly one of **three roles**; everything richer is a *pattern* built from
them.

| Role | Body contains | Ends by |
|---|---|---|
| **Router** | classification rules + handoffs only | naming what runs next |
| **Worker** | one workflow's steps — in its body and its sibling docs | a handoff — fixed successor, back to its caller, or a terminal state (declared in the doc where the flow ends, rule 6) |
| **Concept** | one topic's reusable rules, conventions, or mental model — no steps, no routing | nothing — no ending section at all; control simply returns to its reader |

The **root router** is the single entry for new workflow-eligible work; one always-on rule names those
classes and points them at it. Work already routed resumes its active workflow instead of re-entering the
router. Branch skills may route further (fractal routing).
A **concept** is not a process building block — routers and workers name it at the exact step that
needs it, and it is never a route: the router classifies *work*, and a concept is not work.

**Patterns** (vocabulary, not roles — no instances yet; for complex work):

- **Composer** — a *stateful router*: agrees a per-task pipeline with the user, records it in the
  task-spec's **Pipeline section** (checkboxes = plan + frontier + history), and walks it, adjusting as
  findings land; the workers it launches hand back to it. Its between-stage checking discipline is its
  own design, not a system rule. The family may hold several composers drawing on a shared pool of
  stages.
- **Stage** — any worker reached from a pipeline: upstream artifacts in, one artifact out, hands back
  to its caller. The same worker can also run standalone (fixed-successor/terminal handoff) —
  stage-ness is how a worker is *used*, not what it *is*.

No runtime machinery — the system is skills-only (no YAML pipelines, DAG tools, or stage sessions):
pipeline state is task-spec content; stage transitions are ordinary handoffs.

```mermaid
flowchart LR
  rule([before_agent_start rule]) --> router[root router]
  router --> ps[setting-up-a-project — dispatcher]
  router --> bs[brainstorming]
  router --> ship[shipping-a-pr]
  router --> rev[reviewing-a-pr]
  completion(["/skill:reviewing-a-pr + PR completion"]) --> rev
  card(["/skill:setting-up-a-project card"]) --> ps
  ps --> pn[starting-a-new-project]
  ps --> pim[importing-a-codebase]
  router -. future .-> comp[composer — stateful router]
  comp -->|launch| st[stage workers]
  st -->|hand back| comp
  bs & pn & pim & ps -. read .-> con[[concept skills]]
  st -. reads .-> con
```

## Meta-rules

**Structure**
1. One *externally reachable* unit per skill — a workflow is one skill if it is reached only as a
   whole (routed to, called by another skill, or self-triggered); one topic per concept skill.
   **Skill boundaries follow external reachability, not workflow shape**: a workflow's internal shape
   — forks, branches, stages, joins, revise loops — lives in sibling docs, with the *choice rules
   staying in the doc (or spine) before the fork*. An internal doc is promoted to its own skill when
   it needs *independent addressability* — an external caller (another skill or a router), a genuine
   self-trigger, or a direct entry point (a UI / `/skill:` command seed): a single consumer can
   justify a skill when something outside the parent must reach it directly. Never promote for shape
   or size alone.
2. Routers route; workers work; concepts inform. A router contains classification rules + handoffs
   only — never a branch's steps; asking a question or inspecting the workspace *to classify* is
   routing, not work. A worker embeds no routing of *work* beyond its own ending — a fork among its
   own sibling docs (rule 1) is internal flow, not routing. A concept skill contains no steps and no handoffs; it may state norms about its topic, but *when*
   they are enforced belongs to the process skill that references it.
3. Skills are concise and workflow-focused: target < ~150 lines per file — the `SKILL.md` spine and
   each sibling doc alike. Sibling docs carry the workflow's internal nodes (rule 1) as well as
   reference detail, named in the exact step that hands to them (progressive disclosure); the spine
   carries the doc map, and each internal-node doc opens with a one-line contract: what is confirmed
   on entry, what it saves, where control goes next. Rules needed by a *second skill* are extracted
   into a concept skill — no premature extraction; within one skill's docs, shared content lives in
   one doc pointed at by the others.

**Discovery & entry**
4. At the start of a new piece of work, one always-on entry rule names the workflow-eligible classes —
   project onboarding, PR lifecycle work and reviewing a pull request take precedence regardless of
   whether they edit code; every
   other change to what the product does — a feature, a behavior change, or a bug fix, however small —
   enters too. Only non-PR questions, explanations, and checks, and edits that change no behavior (typos,
   documentation or configuration only, mechanical refactors) proceed directly. The rule points only
   the eligible classes at the root router. Work already routed resumes its active workflow; all other
   work proceeds directly without loading or announcing one.
   Skills are otherwise reached by routing/handoff, or — when the trigger is unmistakable — by a narrow
   self-trigger `description`: alongside a route (as `setting-up-a-project` does) or, for skills outside
   the router's work classification (meta/authoring skills), self-trigger alone (as
   `writing-workflow-skills` does). Concept skills are reached by name from the skill step that needs
   them and may add a narrow self-trigger; they never take a routing line (see the roles table — a
   concept is not work).
5. `description` = triggering conditions only ("Use when …"), never a summary of the workflow's steps
   — a step-summary tempts the agent to follow the description and skip the body.

**Chaining**
6. Explicit endings: every process skill ends by naming its successor skill or its terminal state —
   an internally forking worker (rule 1) ends by naming the sibling doc that continues the flow, and
   each internal doc ends the same way (next doc, return point, or the terminal state, declared in
   the doc where the flow actually ends); a concept skill has nothing to run next and writes no
   ending section — control simply returns to its reader. Cross-reference skills by name; never inline another skill's steps, never
   force-load another skill's files.
7. Say each thing once: a rule or step lives in exactly one skill; others point at it. A rule needed
   by more than one skill is extracted into a concept skill and pointed at, never copied.

**Artifacts**
8. The spec tree is the only durable record; how and when durable content reaches it is the
   workflow's call — written straight into the tree as decisions land (no temp doc at all), promoted
   incrementally from a task-spec as decisions settle, or promoted when the work lands. What never
   varies: durable content is in the tree before its temp doc is retired, and there is no
   parallel durable plan/state format.
9. Temp docs are optional and belong to their workflow. When used, the task-spec is the default
   spine — design, plan, pipeline state, and review notes live as its sections; extra working files
   (resume state, scratch plans) are declared by naming their shape. **All temp docs live in the
   workspace's gitignored `.thinkrail/context/`** (host-seeded per worktree — see the server's
   workspaces module — so they never reach the committed tree). **A workflow never deletes a temp
   doc:** it stays as one of the user's artifacts (ThinkRail's Artifacts tool), and only the user
   removes it. The owning workflow retires it instead — a task-spec gets `status: done`, which takes it
   out of spec search; a reusable working file is overwritten the next time. A temp doc never becomes
   the record.

**Scaling**
10. Scale by route and composition, not by prose: work that needs no workflow decision bypasses the
    router; the router sends eligible simple work down short paths; optional phases carry explicit
    "when to use / when to skip" criteria; complex work composes a per-task pipeline of stage workers.
    Depth lives in the route taken.
11. Gates where discipline matters, matching the form to the failure: prohibitions + red-flags for
    discipline violations; positive recipes for output shape.

**Maintenance**
12. Adding a workflow = add `skills/<name>/` + one routing line in the router that owns it — the root
    router by default, or the nearest sub-router when the skill is a branch under an already-routed
    workflow (fractal routing) — (self-trigger-only skills and concept skills per rule 4 skip the
    router line — a designed exception, never a size call) + one row in the family table below,
    including its **Routed from** entry. Nothing else changes shape.
13. The spec leads: system-shaping changes update this SPEC.md first; the authoring skill carries only
    the actionable checklist and points here for rationale.
14. Verify by use — **suspended: a known limitation, not currently a done-gate**. The intended rule:
    a new or changed skill isn't done until a real request has been observed flowing through it —
    for a concept, observed being loaded through a reference (or its self-trigger) and applied.
    **Cheap observation tooling now exists**: the headless workflow-test harness
    ([[module-workflow-tests]]) drives a real agent through a skill per `defineScenario` and records
    each run. What still keeps the gate suspended: runs land only in a **gitignored local log**
    (`e2e/.workflow-runs.jsonl` — a deliberate decision, not an accident), so there is no durable,
    shared record to bind a done-gate to. Until then: unverified skills still ship as `active`,
    their verification debt is recorded honestly in the family table (`unverified by use`), and
    observed runs — manual or harness — are still noted when they happen.

**Naming**
15. Names are verb-first, active voice, kebab-case (adopted from obra/superpowers' writing-skills
    guidance): gerunds for process skills (`choosing-a-workflow`, `setting-up-a-project`); a concept
    skill is named for its topic (`asking-user-questions`). Name the work the skill runs or the
    insight it carries — never the artifact it produces or the role that runs it. Directory name =
    frontmatter `name`.

## Workflow family

| Skill | Role — purpose | Routed from | Status |
|---|---|---|---|
| `brainstorming` | worker — feature, behavior change, or bug fix → interviewed design (product, then technical) → amended specs → implementation; sibling docs `fixing-a-bug.md` (bug branch) and `amending-specs.md` (shared tail) | `choosing-a-workflow` (root) | active; the default-entry route-in — a small specified change, and a bug report reaching the bug branch with no source edit — observed green by the routing suite (2026-10), as was the mid-flow round-trip; the two-phase interview and self-driven amendment are unverified by use |
| `setting-up-a-project` | router (sub) — dispatcher: detect the workspace's state (specs present / empty / code-only) and route | `choosing-a-workflow` (root) + self-trigger + the app's `/skill:setting-up-a-project` seed | active; empty → starting and code → importing were observed green; the revised specced → review/extend offer is unverified by use |
| `starting-a-new-project` | worker — inception interview (empty repo → goal-and-requirements) | `setting-up-a-project` + narrow self-trigger | active; route-in observed by the routing suite; the interview itself and its living-doc template (2026-09) unverified by use (rule 14 suspended — a slice-3 candidate via the user simulator) |
| `importing-a-codebase` | worker — existing codebase → first spec graph (derive + adopt existing docs + minimal interview) | `setting-up-a-project` + narrow self-trigger | active; covered by a tagged `@agent` e2e; route-in also observed by the routing suite; the doc-adoption offer observed green by the harness's importing suite (2026-07: adoption + no-candidates regression scenarios; the pre-change skill run red against the same scenario as the before/after control); the rationale ("why") and known-limitation questions are unverified by use (the importing suite stayed green after they landed, 2026-10, but does not assert them) |
| `asking-user-questions` | concept — multi-round interviews (design tree / frontier), question quality, options, inference confirmation, degradation | — (reached by name, rule 4) | active; the multi-round interview model unverified by use; the earlier single-round norm was observed (2026-07 manual: loaded through brainstorming's reference, a round composed + resolved) |
| `writing-specs` | concept — the spec quality bar (short / honest / on-rails) for every spec-producing flow | — (reached by name, rule 4) | active; observed by use (2026-07 manual: self-triggered for a spec revision and applied) |
| `choosing-a-workflow` | router (root) — classification + routing for workflow-eligible work | — (conditional pointer from the always-on rule, rule 4) | active; ordinary classifications observed green by the routing suite (2026-10); explicit Tomato Issue-session routing unverified by use |
| `writing-workflow-skills` | worker — authoring checklist for adding workflows | — (self-trigger only, rule 4) | active |
| `reviewing-a-pr` | worker — review a PR the user is not shipping: intake (the PR's code moved into a fresh workspace, or a hand-off to a separate one), measure, map, hunt, challenge, assess, a one-page brief with decision cards, then a GitHub review posted only on confirmation — stages as sibling docs plus the brief's `brief-template.html` | `choosing-a-workflow` (root) + narrow self-trigger + `/skill:reviewing-a-pr <url>` typed with the prompts' pull-request completion (`argument-completion: pull-request`) | active; unverified by use (the stages were piloted by hand on PR #1431 before the skill existed; the routing scenario is written, not yet observed) |
| `shipping-a-pr` | worker — PR lifecycle (create with gates / body or screenshot maintenance / up-to-date sync / checks / review comments — phases as sibling docs) | `choosing-a-workflow` (root) + narrow self-trigger | active; snapshot-by-default completion and verification reuse unverified by use (rule 14 suspended) |
| `tomato-issue-workflow` | worker — explicitly launched Tomato Issue implementation session with design first, explicit phase handoffs and iterative redesign; supports legacy design-only sessions; delegates design to `brainstorming`, uses existing implementation planning and verification, records sanitized Issue handoff | `choosing-a-workflow` (root) for explicit Issue sessions + narrow self-trigger | active; direct Issue operations and best-effort, non-blocking summary handoff locally tested; combined-session iteration and installed-session/provider behavior unverified by use |

The family is open and grows from real use; candidates (research/spike, refactor, a composing
skill in the composer pattern with its stage workers, and **extending an existing spec graph** — the
dispatcher's accepted review/extend offer, today a declared no-workflow path) each get their own
task-spec when they earn their place. The concept role has two instances: `asking-user-questions`,
extracted per rules 3/7 when brainstorming and the setup trio carried drifting copies of the tool
norms, and `writing-specs`, extracted the same way when the setup trio carried three drifting copies
of the spec quality bar.
`asking-user-questions` interviews in **multi-round frontiers**, adapted from mattpocock/skills'
`grilling`: the old norm ("a new round only when answers raise a genuinely new question") plus the
tool prompt's "every question in one call" read as one-and-done, so agents under-asked. Adopted:
the design tree / frontier, an uncapped round, facts looked up rather than asked, a question-quality
bar. Rejected by user decision: a separate opt-in "grill me" skill (depth lives in the shared norm,
so every workflow gets it) and grilling's "confirm shared understanding" gate (an empty frontier
proceeds; each workflow's own gates still apply).
Its inference confirmation is a **single "Looks right" option**: the tool's own Other row carries a
correction and its per-question **discuss first** mark carries disagreement. The earlier authored
rejection row ("Off base — ask me directly") is gone: it was an *answer* that looked like an escape, and
the local sessions held 30 agent-authored look-alikes ("Не то — спроси иначе") that hid the real Other
row. A discuss-first answer is therefore never settled on a guess — the agent explains, then asks again.
Meta-rule 4's entry model is in effect: at the start of new work the parent module's
`before_agent_start` rule points workflow-eligible work at `choosing-a-workflow`, which routes to today's
family; already-routed work resumes, and direct work bypasses the router. `writing-workflow-skills` (self-trigger only) and the concept skills (reached by name) sit outside
the routing table.

## Current limitations & gaps

The family's known debt, stated per its own honesty bar and tracked here until each item earns its
fix:

- **Rule 14 (verify-by-use) is suspended** — not currently a done-gate. The rule above carries the
  full rationale (observation is now cheap; the missing half is a durable run record); the family
  table carries the current per-skill `unverified by use` debt. Slice 3 — worker flows via the user
  simulator ([[module-thinkrail-workflow]] § Testing) — would burn down the worker-flow debt; changed
  routing behavior remains unverified until a matching scenario is observed.
- **Extending an existing spec graph has no worker.** Partial graph → complete graph (a missing
  `architecture.md`, un-specced modules, stale nodes) falls between the two setup workers:
  `importing-a-codebase` refuses specced repos, `brainstorming` designs new work rather than
  documenting existing reality, and the dispatcher — a router — must not do the work itself. The
  dispatcher carries only the operational instruction (its "Graph extension" section): align to the
  user's request on judgment without a routing announcement, holding the `writing-specs` bar — the
  rationale lives here, not in the skill — until the `extending-a-spec-graph` candidate earns its
  place.
- **`writing-specs` overlaps the spec-graph skill** ([[module-spec-graph]]): both carry lean/honest
  spec guidance today. The declared split — this family owns the quality bar, spec-graph owns graph
  mechanics (frontmatter, links, tools) — is convention only, enforced by nothing. As `writing-specs`
  grows into the home for the family's spec and spec-graph rules, the spec-graph skill's guidance
  should slim to mechanics — or the drift the extraction fixed returns one package up.
- **Most of the family's candidates are unbuilt** (the candidates list above) — deliberate, since
  each earns its place through real use. Until then, every behavior change enters `brainstorming`
  and work with no behavior change proceeds directly; a future composer may own multi-stage
  pipelines.
- **The design is approved as a whole, not section by section.** Confirming each section as it is
  drafted would make the user a co-author of the design, but it needs an in-app review surface for
  proposed spec sections that the UI does not have yet. Until it does, the product-phase checkpoint
  and the single design review stand in for it.

## Per-skill design notes

Each workflow's steps live once, in its own `SKILL.md` — the authoritative wording. Each skill body
also carries its own degradation behavior (a session without the `ask_user_question` tool, a headless host
with no UI for it, skipped or declined answers, a workspace with no pre-existing spec graph); nothing is
configured here. What
follows is only the rationale the skill bodies don't state:

- **`tomato-issue-workflow`** ([[submodule-tomato-issue-workflow]]) is a narrowly addressed
  Issue-session worker, not a replacement default for behavior changes or incidental Issue links.
  Its approved name is a local exception to rule 15. It composes existing work practices without
  adding a role, runtime, or implementation approval gate; the host remains the authority for
  Issue associations and side effects. Explicit invocation can reach it even for design-only work
  outside the always-on entry rule; that rule and ordinary routes are unchanged.
- **`brainstorming`** applies the discipline this repo holds itself to ("the spec leads the code")
  to every change in what the product does: request → interviewed design in a spec-graph `task-spec`
  → amended durable specs → implementation. It is the default for a feature, a behavior change, or a
  bug fix, however small; only work that changes no behavior bypasses it. The default exists because
  users valued being questioned before anything was built — the interview was demanding, but it is
  what made the resulting specs understood and trusted. A gate the agent judged for itself ("is this
  already specified?") let most work skip both the interview and the spec update, and the graph
  drifted away from the code over time. Depth scales with the change and never drops to zero: a
  small change gets one short round and a few lines of task-spec.
  The interview runs in two phases — **product first** (why, for whom, what the user will see, how
  we know it is done), then **technical** (approaches, constraints, verification) — with one
  checkpoint between them that confirms the product understanding before any technical choice is
  made. Explicit answers in the request are not re-asked, and an explicit design or acceptance
  criteria still count as approval. An alternative the agent considered and rejected — especially where
  the code lives (server or browser, contract or display) — is shown with its trade-off, never decided
  silently: a viability gate the agent judged for itself let it pick an approach the user never saw.
  There is deliberately no separate plan artifact; the spec is the plan.
  Open user decisions are interviewed in rounds through `asking-user-questions` until none is left
  assumed.
  **Bugs** take the `fixing-a-bug.md` branch: a bug is a gap between recorded intent and behavior, so
  the branch first classifies what the specs say — silent, wrong, right with only the code wrong, or
  the "bug" is really a new feature (back to the main flow) — and settles the intended behavior in
  the task-spec before the code. Like every change, the durable spec is amended after the build, so it
  records what was built; the task-spec is what leads the fix.
  **Spec amendment** (`amending-specs.md`, the shared tail of both paths) is the agent's own job, not
  a user approval round — by user decision: it works top-down (goal → architecture → modules), then
  checks the result against what was actually built, and reports it in a line or two; the Changes
  review is where the user sees the diff. It loads `writing-specs` first.
- **the setting-up-a-project trio** arrived with the Welcome-screen work (as `project-setup` /
  `project-new` / `project-import`; renamed under rule 15) and was adapted to this system in place.
  `setting-up-a-project` is a **sub-router** (dispatcher): it inspects the workspace to classify
  (specs present / empty / code-only) — routing, not work, per rule 2 — and is reached from the root
  router, by self-trigger, and by the app's "Set up project" card's `/skill:setting-up-a-project`
  seed: the direct entry point that justifies its skill-hood under rule 1's addressability test
  (`starting-a-new-project` / `importing-a-codebase` are likewise single-consumer skills justified by
  direct reachability when the situation is unmistakable). `starting-a-new-project` distills old
  thinkrail's `new-project` port —
  working-model inference, personal-vs-PRD routing, MVP-first elicitation, alternatives research,
  incremental save; board/progress-tracker mechanics dropped (no equivalent here). `importing-a-codebase`
  (net-new) reverse-engineers a first spec graph from code + agent files, interviewing only for the
  intent the code can't reveal. That intent always includes the *why* behind each non-obvious
  decision and the known limitations: without them a spec records what the code does but not what a
  later change must preserve, so the interview asks them (inferred answers offered for correction)
  instead of leaving rationale to chance. Its doc-adoption offer (2026-07) exists because well-documented
  un-specced repos were losing their own docs at import: durable declarative docs (never plans or
  process files) are offered in the interview round and adopted **in place** — frontmatter only, so
  say-it-once holds, the user's words stay theirs, and the diff is reviewable in Changes — rather
  than distilled into parallel nodes that would drift; adopted prose is corrected only where it is
  unclear or has drifted from the code, and every correction is flagged to the user. Adaptation touches were deliberately minimal: descriptions trimmed to
  triggers (rule 5), inlined question norms replaced by pointers to `asking-user-questions` (rule 7),
  endings made explicit (rule 6), the drifting copies of the spec bar later extracted into
  `writing-specs` (rules 3/7) — the flows themselves are untouched.
  `starting-a-new-project`'s saved shape was later revised (2026-09): the V1-features and MVP-scope
  (`In v1` / `Out of v1`) sections gave way to Capabilities + Non-goals, and finalizing flips
  `draft → active` instead of `done`. A version-split goal doc goes stale the moment work ships:
  ThinkRail's own V1/V2 goal doc accumulated "ships in V1 as …" carve-outs, and agents read its "not in
  V1" list as a prohibition against work being built. MVP discipline survives as elicitation (smallest
  useful first build); what is cut goes back to the user rather than into a later-list.
- **`asking-user-questions`** carries the family's `ask_user_question` norms once: rounds, option
  design, the inference-confirmation pattern, and the degradations: a skipped round, a headless host, and
  a session without the tool (the extension switched off, or never installed), where the round goes out
  as a plain chat message and the turn ends to wait. Callers keep the *when* — and say where assumptions
  get recorded.
- **`shipping-a-pr`** was mined from the operator's real PR sessions (2026-06→08: 125 scanned, 36
  with PR work): the recurring asks — verify-then-PR, self-review first, rebase on fresh main,
  screenshots for UI changes, "make PR up-to-date", "look at the checks", "do not fix review
  comments blindly" — became its gates and phase docs. One skill rather than five (rule 1): every
  lifecycle ask enters through the same trigger; the phases are internal forks as sibling docs. At
  creation time the repository's PR template owns body sections, order, and checklist; the generic
  Summary/Changes/Testing shape is only the no-template fallback. Completion mode follows the user's
  requested outcome rather than whether the phase pushes the PR head. Ordinary creation, syncing,
  head updates, metadata maintenance, and one-time status requests take one fresh checks + merge-state
  snapshot and stop; only an explicit remote-completion ask enters wait mode. Local verification is
  evidence-aware: exact checks already run against the final change are reused, while missing or
  invalidated gates run after later edits, relevant dependency or base changes, and conflict
  resolution. Evidence must cover the final tree before every code-affecting push, so verification or
  self-review fixes loop through reassessment. CI is the final full verification layer when configured. Wait-mode merge readiness
  remains explicit: `CLEAN` succeeds; `HAS_HOOKS` succeeds with a pre-receive hooks caveat; `UNKNOWN`
  is polled; `BEHIND`/`DIRTY` sync; and `BLOCKED`/`UNSTABLE` remain non-affirmative with
  `reviewDecision` reported. Draft state is read separately and never called merge-ready. An empty
  check rollup is indeterminate; a no-CI repo is reported only after that absence is independently
  confirmed. This avoids repeating valid development-time
  checks or turning routine PR delivery into an unrequested CI watch while preserving the merge-ready
  bar where the ask promises it. The review-only assets-ref screenshot default was an explicit user
  decision (task-spec `task-shipping-a-pr-skill`). Its review hardening
  (PR #284) converged on one shared discipline instead of per-finding patches — **observed, never
  assumed**: every finding across three review rounds was the same defect (acting on, or declaring,
  state not observed at the moment of the action), so the rule lives once in the spine — verify at
  the point of action, fetch remote state fresh and completely, poll indeterminate answers — and
  each phase doc instantiates it at its own action points (pre-push re-assertions after
  tree-mutating steps, title/body re-fetched and the requested mutation reapplied to the fresh value,
  `UNKNOWN` merge state polled, throwaway cleanup owned by the phase that made the throwaway).
- **`reviewing-a-pr`** came from a hand-run pilot review of PR #1431 (2026-11): a brief of about
  1,400 words was read in 10–15 minutes and produced seven decisions, and every stage corrected the one
  before it (about a third of the first problem list was dropped or downgraded), hence "a finding is a
  candidate until it is challenged" and the `browser`/`run`/`test`/`read` evidence labels. Reproduction
  in a real product and scripted measurement were the most decisive per minute; read-everything passes
  the most expensive — so reading is delegated by change group and every number comes from a rerunnable
  command. One skill, not eight: the stages are reached only as a whole (rule 1), and every stage runs
  for every PR — depth is not a choice, the number of agents per stage follows the number of change
  groups. Its own entry point is the command itself: its frontmatter declares
  `argument-completion: pull-request` (a ThinkRail key pi ignores; the host surfaces it on the slash
  catalog), so the Cmd+N prompt and the chat composer offer pull requests as its argument — a
  colleague's review of the first build preferred this to a dedicated dialog mode. Cmd+N creates the
  workspace from the PR's **base**; the skill's intake moves the fresh branch to the PR's head itself,
  because workspace creation uses one ref as both checkout point and base. Intake moves only a
  checkout git shows to be freshly created for the review — clean, level with the PR's base, not the
  base branch, no upstream, a reflog holding only its creation and renames, and not the
  repository's main checkout; Cmd+N's workspaces are exactly that (created `--no-track` from the
  base). Renames are allowed because naming a workspace for its PR (`set_title`) runs `git branch -m`,
  which writes a reflog line before intake reaches the check; any commit, reset or checkout of the
  branch adds a different line. Anything else —
  including a project opened from a linked worktree, which git cannot tell apart by path — hands off
  to a separate review workspace through `start_workspace`, so a review typed in any chat lands in
  the same shape. The handed-off prompt carries a "do not hand off again" line and a chat started
  that way only reports a failed check, so a worktree that is dirty from birth (line-ending
  normalisation, a checkout hook) cannot start an endless chain of workspaces. It is a separate
  route from `shipping-a-pr` — which keeps "Not for reviewing a PR you are not shipping" — because
  reviewing judges someone else's change and posts only what the user confirms, while shipping acts on
  the user's own branch.
- **`writing-specs`** carries the family's spec quality bar once — short / honest / on-rails — and is
  the accruing home for the family's rules about specs and the spec graph as they grow. Graph
  *mechanics* (frontmatter, link kinds, the `spec_*` tools) stay with the spec-graph skill
  ([[module-spec-graph]]); this concept is the bar the workflows hold on top of them. Extracted per
  rules 3/7 when the setup trio carried three drifting copies of the bar (and the dispatcher — a
  router — carried norms it shouldn't, per rule 2). The goal-doc shape (a living product record with no
  versions or roadmap) lives here, not in either setup worker, because both draft the graph root.
