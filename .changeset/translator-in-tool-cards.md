---
"@thinkrail/extension-sdk": patch
"@thinkrail/example-extension-palette": patch
---

The SDK and Palette sample now target extension API 1.2. Tool cards receive the host's current translator as `props.t` from API 1.1. API 1.2 adds shell contributions, shared UI and resource rendering, extension queries with opt-in history, artifact publishing and supersession of direct pi dependencies. Hosts still load 1.0 and 1.1 extensions under their original capability rules.
