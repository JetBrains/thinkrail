---
"@thinkrail/pi-session-insights": patch
---

Leave `!!` shell commands out of a call's context composition and of the request diff: pi never sends
their output to the model, and since pi 1.7.0 no longer counts it in its own context estimate.
