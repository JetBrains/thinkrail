---
"@thinkrail/pi-session-insights": minor
---

Add two queries for a project's landing page and a findings badge (payload version 12).
`project.overview { scope }` composes one snapshot of the scope: the five newest sessions and the usage of
the last 30 days (sessions started then, counted by start day) and of all time — tokens, the headline
cost with subagent spend outside pi's total on its own line, the main models' share of calls and a
per-day series — straight from the session summaries, and, once every session has been read, the top
three findings with the severity tally, the three most touched files with the first suggested action,
the most frequent step between two activities, how often a failed call recovers within three steps, and
the default A/B comparison by model. `findings.count { projectId }` answers a project's visible findings
and their tally by severity without ever building a session's facts: from the per-session facts already built,
else from the tally the last complete findings answer remembered (numbers only) in the embedder's data
folder.
