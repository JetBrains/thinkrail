---
"@thinkrail/pi-session-insights": patch
---

Keep leading `@` and literal spaces in file paths as pi 1.11 does, so files such as
`@types/global.d.ts` and `会議　メモ.md` no longer merge with differently named files in Insights.
