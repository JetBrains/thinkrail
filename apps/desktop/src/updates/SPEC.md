---
id: submodule-desktop-updates
type: submodule-design
status: active
title: Native desktop updates
parent: module-desktop
tags: [desktop, updates]
---

## Responsibility

Own the native desktop updater as one controller: forward-only eligibility, background checks, explicit
full-package download, bounded check retry/scheduling, state snapshots, the explicit install/restart handoff,
and the durable report of how that handoff ended after the relaunch. The controller is the sole owner of
Electrobun's status callback. It projects the callback into available, transfer, preparation, ready, and
installation phases, plus install steps and the post-relaunch result. Electrobun single-flights each SDK
operation, while the controller keeps only the cross-operation sequencing needed to prevent overlaps.

Qualified Windows x64 stable fork builds use this same controller with automatic download and a fork
eligibility policy. The GitHub advisory remains the fallback while qualification is pending; it is disabled
when native updates own the surface. There is no second transfer or installation state owner.

## Boundary

- **Public surface:** Electrobun update-controller and quit-coordinator construction, plus
  `readPendingInstallVersion` for the startup splash, are exported only through `index.ts`. The pure
  controller, enablement policy, journal store, dependency shapes, and lifecycle implementation stay internal.
- **Allowed deps:** the type-only native update contract from `@thinkrail/contracts`, `electrobun/main` in the
  SDK adapter, shared's `CodedError` classifier, and injected
  clocks/randomness/fetch/lifecycle callbacks in pure policies and the controller.
- **Forbidden:** web or server imports; renderer-selected feed URLs; host wire methods; release publication,
  signing, or authentication; draft persistence; shutdown ownership; a second SDK subscription.

Only packaged supported stable/canary builds whose release metadata supplies a nonempty HTTPS updater base URL
enable the production adapter. Packaged metadata is the sole feed authority; renderer input and a duplicate
application feed constant are forbidden. Development and ordinary artifact seams remain disabled. Tests inject an
updater dependency into the controller rather than altering production feed selection.

Manual actions acknowledge immediately while work continues through state revisions. Automatic checks start
after desktop readiness, repeat on a jittered six-hour cadence, and retry transient check failures within a
bound; they never start or retry a download. A newer unprepared offer becomes `available`, **Download** owns
transfer and preparation, and only a matching newer `updateReady` result becomes `ready`. Transfer reaching
100% is not readiness: Electrobun's decompression/preparation phase remains visible separately. Electrobun
2.0.5 exposes no operation to cancel an in-flight download or discard a prepared package, so while the app
remains running, transfer and preparation continue to completion or error; closing Settings only defers
installation. The UI must not claim cancellation while native work continues. Errors retain the failed phase so retry repeats the intended
operation, while a prepared package survives unrelated check failures. **Install & Restart** applies that package
without re-fetching the feed; Electrobun's native helper owns final payload validation during handoff.

## Windows fork feed

The packaged fork feed is exactly the repository's HTTPS `releases/latest/download` endpoint. Only
Windows x64 stable can enable it, and source/artifact seams remain disabled. Before accepting an SDK
offer, validate the native manifest against that offer's version/hash, app identity, channel, target,
deterministic full-archive filename and full fork commit. A valid fork version carries the commit's
first eight digits. Compare numeric base versions without treating a SHA as semver. A candidate must
have a nondecreasing base and a different commit proven ahead by GitHub's full-commit compare API;
diverged/behind/unknown candidates and check races fail closed. Only that verified version passes the
controller's injected eligibility predicate. The SDK retains its checked manifest for download. Because
2.0.5 does not expose that manifest, the single status callback guards its actual full-archive URL
synchronously before fetch. Patch attempts are vetoed into the SDK's full-bundle path. A cached ready
record is not exposed until a guarded full preparation has completed in this process; rejecting its
cached completion makes the SDK replace it through the same guarded full download. This avoids trusting
a second fetch to prove which archive the SDK retained.

Automatic download starts once per verified offer after check completion; failures require a manual
retry. Transfer and preparation still belong entirely to Electrobun. Installation never starts automatically.
Ordinary stable builds keep the feed empty until published Windows A→B and failure qualification passes.
Build-only qualification mode may package this exact feed for disposable qualification artifacts; it is
never a renderer/runtime override. Runtime SDK downloads do not claim SHA-256 validation or signing.

`bun run --cwd apps/desktop test:updater-sdk` exercises the installed Windows SDK with disposable
metadata/state and mocked network/native quit calls. It verifies callback veto ordering and cached-ready
protection against the real SDK implementation. It does not prove GitHub delivery, decompression,
native helper installation, restart or user-data preservation; published A→B qualification still owns those.

## Install attempt and result

One install attempt spans the whole coordinated handoff, not the first SDK call. The quit coordinator's
first `applyUpdate()` is always vetoed so the host can shut down. It resolves to whether shutdown
started, and that decides whether the attempt continues. Only the process exiting or a terminal error
ends a continuing attempt.

During the attempt, `installStep` follows the SDK statuses: `stopping` from acceptance, `handoff` at
`applying`, and `restarting` at `launching-new-version`. The bounded `log` records structured events, never
wording: the steps, plus how long host shutdown took. The only free text is a `diagnostic` event carrying
an SDK or helper error verbatim. Any `error` status, including the second handoff's helper-start failure, ends
the attempt as an `install` failure. A handoff that never started shutdown fails with the SDK's error,
or else "couldn't start the installer". The final two transitions happen in one synchronous SDK block
before quit, so their pushes are best-effort.

Electrobun's native helper has no UI and writes only a final result, which the SDK reconciles once
after relaunch and immediately marks observed. ThinkRail therefore keeps one validated, bounded
`update-journal.json` in userData with two states:
- **pending.** From/to version, start time and log. Written synchronously at `launching-new-version`,
  the checkpoint after the helper is armed. A write failure stays local, outside the SDK's cleanup
  path.
- **resolved.** The `lastInstall` result. It is rehydrated on every launch until dismissed.

After a relaunch, reconciliation becomes `lastInstall`:
- `complete` → `installed`.
- "failed during <phase>" → `failed`, with the phase and the raw cause. This parses the SDK 2.0.5
  message, with a raw fallback.
- A pending journal contributes the from-version and the log. An upgrade from a build without the
  journal reports a null from-version and an empty log.
- A pending journal with no reconciliation within 5 s resolves as `installed` if the running version
  is its target, otherwise `unreported`.

Accepting a new attempt clears the previous result, and `dismissInstallResult` clears it on request. A
rollback can only be reported when the restored build has this journal; older builds relaunch
silently.
