---
"@thinkrail/extension-sdk": patch
"@thinkrail/example-extension-palette": patch
---

The SDK and Palette sample now target extension API 1.1. Tool cards receive the host's current translator as `props.t`, and an interactive tool's card receives `props.interactionState`, which says how the call ended even to a reader who may not answer. API 1.1 also adds shell contributions, shared UI and resource rendering, extension queries with opt-in history, artifact publishing and supersession of direct pi dependencies. Hosts still load 1.0 extensions under their original rules.
