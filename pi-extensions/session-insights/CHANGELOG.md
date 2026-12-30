# @thinkrail/pi-session-insights

## 0.3.1

### Patch Changes

- [#1856](https://github.com/thinkrail/thinkrail/pull/1856) [`cd9be56`](https://github.com/thinkrail/thinkrail/commit/cd9be56fc31fe50b39382805be312c61faac624c) Thanks [@Mark-Life](https://github.com/Mark-Life)! - The source repository moved to https://github.com/thinkrail/thinkrail. The package's repository and issue
  links now point there.

## 0.3.0

### Minor Changes

- [#1557](https://github.com/JetBrains/thinkrail/pull/1557) [`5d59956`](https://github.com/JetBrains/thinkrail/commit/5d59956810eaffeb1a677e78835811193978a714) Thanks [@danyaberezun](https://github.com/danyaberezun)! - Add two queries for a project's landing page and a findings badge (payload version 12).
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

### Patch Changes

- [#1742](https://github.com/JetBrains/thinkrail/pull/1742) [`5a8cedb`](https://github.com/JetBrains/thinkrail/commit/5a8cedb47ec26d665df43c509a8d2812b6c5711f) Thanks [@rsolmano](https://github.com/rsolmano)! - Keep leading `@` and literal spaces in file paths as pi 1.11 does, so files such as
  `@types/global.d.ts` and `会議　メモ.md` no longer merge with differently named files in Insights.
- [#1689](https://github.com/JetBrains/thinkrail/pull/1689) [`def738f`](https://github.com/JetBrains/thinkrail/commit/def738fa799412f2ae0befa4d22ce7095e002805) Thanks [@rsolmano](https://github.com/rsolmano)! - Leave `!!` shell commands out of a call's context composition and of the request diff: pi never sends
  their output to the model, and since pi 1.7.0 no longer counts it in its own context estimate.
- [#1566](https://github.com/JetBrains/thinkrail/pull/1566) [`dedf3df`](https://github.com/JetBrains/thinkrail/commit/dedf3df3921a24016d1e2a11dc77a632cdddce93) Thanks [@Serendipity-Zzz](https://github.com/Serendipity-Zzz)! - Include the final complete transcript entry in trace search when the file ends without a newline.
- [#1563](https://github.com/JetBrains/thinkrail/pull/1563) [`354e4a5`](https://github.com/JetBrains/thinkrail/commit/354e4a52cc5609f31d3ff1fc9751cf3f36492b7b) Thanks [@rsolmano](https://github.com/rsolmano)! - Indexing, digests and exports now yield to the event loop with a zero-delay timer instead of
  `setImmediate`. On Bun 1.4.3 and later, work resumed from an immediate could stall until an unrelated
  timer fired ([oven-sh/bun#46558](https://github.com/oven-sh/bun/issues/46558)), so an export or a scan
  could hang for seconds.
- [#1582](https://github.com/JetBrains/thinkrail/pull/1582) [`bcfa7ce`](https://github.com/JetBrains/thinkrail/commit/bcfa7ce4e3599acbeb6e1cfbbb4c33cc2038af6f) Thanks [@Serendipity-Zzz](https://github.com/Serendipity-Zzz)! - Stop per-session trace searches when the host aborts, including searches backed by a cached trace.

## 0.2.0

### Minor Changes

- [#1464](https://github.com/thinkrail/thinkrail/pull/1464) [`3353327`](https://github.com/thinkrail/thinkrail/commit/3353327f4681fd570c74abf7fc4b25ffd96af512) Thanks [@danyaberezun](https://github.com/danyaberezun)! - An Overview for library consumers: `buildOverviewCards`, `composeOverview` and `parseOverviewParams`
  compose one session's cards (what happened, plan, cost, errors, context, files, subagents, turns,
  findings) from one trace snapshot, served as the new `session.overview` query (payload version 11).
  A session now ends at its last work, so a model or thinking-level change appended when a chat is
  reopened no longer stretches its wall time; shell commands that write into a file count as edits in
  activity and sequences; and export paths in `/insights` reports are masked like the rest of the text.

### Patch Changes

- [#1468](https://github.com/thinkrail/thinkrail/pull/1468) [`77eec12`](https://github.com/thinkrail/thinkrail/commit/77eec12d27cd3e414537ffd3a584cf4a07b403bf) Thanks [@rsolmano](https://github.com/rsolmano)! - Add a pi.dev gallery preview: a short clip of `/insights` reporting findings, usage and cost for a
  folder's sessions.

## 0.1.0

### Minor Changes

- [#1417](https://github.com/thinkrail/thinkrail/pull/1417) [`aa49bfc`](https://github.com/thinkrail/thinkrail/commit/aa49bfc34df740604274c7ae478838979054cf3a) Thanks [@danyaberezun](https://github.com/danyaberezun)! - Add `@thinkrail/pi-session-insights` to npm: an `/insights` command for vanilla pi that reads your local
  pi sessions — no model, no network — and reports rule-based findings (commands that keep failing with a
  confidence interval, skills listed but never loaded, rework, loops, oversized output, context-limit hits,
  cost outliers, subagent spend pi's total misses), a usage and cost summary with pi's recorded totals, and
  the latest sessions. `--all` covers every folder, `--session <id>` summarizes one session (turns, errors
  and their recovery, context peak, why it cost what it did), and `--html` / `--trace` write a
  self-contained HTML page or a Chrome trace under the agent dir. Figures carry their origin (`≈` estimate,
  `≥` lower bound, `?` not recorded or not measured). The package is also the analysis library behind
  ThinkRail's Session insights (`.`, `./core`, and `./extension` with `createSessionInsightsExtension`).
