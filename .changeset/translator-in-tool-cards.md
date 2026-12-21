---
"@thinkrail/extension-sdk": patch
"@thinkrail/example-extension-palette": patch
---

The SDK now targets extension API 1.1. Tool cards receive the host's current translator as `props.t`, matching their summaries. Existing 1.0 extensions still load on 1.1 hosts. The palette sample builds against the new API.
