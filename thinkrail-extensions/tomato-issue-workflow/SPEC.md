---
id: module-ext-tomato-issue-workflow
type: module-design
status: active
title: Tomato Issue workflow extension
parent: module-thinkrail-extensions
references: [submodule-tomato-issue-workflow, submodule-server-issues, module-thinkrail-workflow, module-ci-release]
tags: [extensions, skills, issues]
---

## Responsibility

Own the built-in Tomato Issue workflow skill and its lifecycle reference documents. This is a
skills-only extension: `server/index.ts` exports the descriptor, with no tool factories or web half.
Its `skillPackages` points to this package's `pi.skills` root. The existing registry catalog displays
it in Settings → Extensions & skills; the existing owner-scoped loader and build staging supply its
skills in development, CLI and desktop. Disabling it removes its skills at the next safe reload,
without removing the general workflow family or the host's Issue tools.

The host's existing Issue startup invokes `/skill:tomato-issue-workflow`; no additional dispatcher or
agent runtime is introduced. Skill text reaches host capabilities by advertised tool name only.
[[submodule-tomato-issue-workflow]] owns workflow semantics; [[submodule-server-issues]] owns provider
state and session authority. Shared design, verification and PR skills remain in the general workflow
package and are referenced by name rather than copied here.

## Boundary and delivery

The public code surface is the default server descriptor, exposed through `./server`; `./package.json`
exposes the `pi.skills` declaration. The server half depends only on `@thinkrail/extension-api/server`.
No host internals, browser imports, provider clients, filesystem watchers or settings stores.

Markdown changes confined to this package's `skills/` tree skip application CI jobs under
[[module-ci-release]]. Declaration, code, test, host-tool or mixed changes use the normal gates.
Skill content is read from the checkout in development and staged into packaged releases; editing
source Markdown does not update an already distributed binary or create a remote update channel.
