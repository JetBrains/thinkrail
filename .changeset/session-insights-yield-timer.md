---
"@thinkrail/pi-session-insights": patch
---

Indexing, digests and exports now yield to the event loop with a zero-delay timer instead of
`setImmediate`. On Bun 1.4.3 and later, work resumed from an immediate could stall until an unrelated
timer fired ([oven-sh/bun#46558](https://github.com/oven-sh/bun/issues/46558)), so an export or a scan
could hang for seconds.
