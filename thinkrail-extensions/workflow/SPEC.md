---
id: module-ext-workflow
type: module-design
status: active
title: Workflow extension
parent: module-thinkrail-extensions
depends-on: [module-extension-api, module-thinkrail-workflow]
references: [submodule-server-extensions, submodule-server-agent]
---

## Responsibility

The ThinkRail wrapping of the bundled **`pi-thinkrail-workflow`** package: the workflow-router rule and
the workflow skill family ([[module-thinkrail-workflow]]). Being a registry extension is what lets
Settings → Extensions switch it off as a unit, for users who bring their own review or process skills.
Off removes the router rule and every skill the package ships; no per-project setting exists. The host
reloads an open chat when the switch flips, even if none of the skills had loaded, because the router is a
`before_agent_start` hook ([[submodule-server-agent]]). The web app offers no entry point that seeds a
workflow skill while it is off: Set up project (project creation, Welcome, `startProjectSetupChat`) and
Review a pull request (palette) are hidden or inert.

## Boundary

One entrypoint, `@thinkrail/ext-workflow/server`, default-exporting
`defineServerExtension({ name: "workflow", title, description, extensions: [workflow], skillPackages: ["pi-thinkrail-workflow"] })`.
It may import `extension-api/server`, `pi-thinkrail-workflow` and pi types; never host internals (the boundary script allows `pi-thinkrail-workflow` because this `package.json` lists it). Its Settings description is the server `description`, untranslated until #1423. It has
no web half and no child extensions: subagents do not receive the router rule.
