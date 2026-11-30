---
id: module-ci-release
type: module-design
status: active
title: CI & release pipeline
parent: architecture
depends-on: [module-cli, module-desktop, module-shared, module-repo-scripts, module-artifact-tests]
---

## Responsibility

Public PR gates, contribution templates, and reusable native build recipes. Release orchestration,
signing/notary credentials,
source authorization, tags, checksums, and signed upstream publication belong to `JetBrains/thinkrail-signing`.
This fork separately owns unsigned manual Windows Desktop and Linux CLI releases described below. This module owns the public action inputs/outputs and artifact/version contract consumed by that private
pipeline.

## Boundary

- **Owns:** public CI workflows, contribution templates, native build recipes, version calculation,
  and the artifact
  interface consumed by the private release controller.
- **Consumes:** CLI and desktop build commands, [[module-artifact-tests]] smoke entrypoints, shared
  version stamping, root conformance/unit/browser commands, git, and native platform tools.
- **Forbidden:** product runtime logic; a public controller for signed upstream releases; public signing credentials;
  publication before required verification (and signing for signed upstream releases); checksums over pre-signing bytes; or a
  release-only application build path that bypasses normal package commands.

## CI

**Tomato skill-only edits.** A successful non-empty diff containing only Markdown paths under
`thinkrail-extensions/tomato-issue-workflow/skills/` sets `skill_docs_only=true`. Those edits skip
application jobs, including lint/unit and the Windows smoke jobs, while classification and the required
`CI passed` aggregate still run. This narrow exception applies to PRs and merge groups; manual dispatch,
failed diffs, empty diffs, source/destination paths of moves outside this tree, and any mixed code,
declaration or test changes use normal coverage. It does not exempt other shipped skills or change
release delivery: already installed binaries receive changed skill content only in a new build.

### Fork development policy: cross-platform verification

`ci.yml`, `build-preview.yml`, and the manual Windows Desktop and Linux CLI release workflows remain active. CI runs
Windows lint/typecheck and native CLI/desktop smoke alongside Linux unit, pi-package and source/browser
checks. Packaging-affecting changes and merge groups also run Linux binary/desktop browser suites.
The restored `changes` classifier preserves the existing app/artifact path filters; manual dispatch runs
all coverage. `CI passed` requires classification, applicable lint, unit and Windows jobs to succeed, and every
classifier-gated job to succeed or be legitimately skipped. No macOS CI runner is scheduled; Linux CLI
release runners are separate from application CI. The three source no-agent browser shards are temporarily
disabled while Ubuntu WebKit system-library downloads fail due to package-mirror DNS errors. Their task
steps and matrix remain intact; restore `needs.changes.outputs.app == 'true'` on `e2e-shard` once dependency
installation recovers. The aggregate accepts that job as skipped, not as browser verification passed.

The synchronized upstream cross-platform CI recipe is retained fully commented in
`ci-upstream.yml.disabled`; Linux build branches in the reusable native build action remain intact
and are invoked by the active Linux artifact jobs.

Website deploy/preview/cleanup workflows are removed: website deployment belongs to the upstream
ThinkRail repository, not this fork. The npm publication recipe remains as a `.yml.disabled` file
and therefore does not run. Restoring npm publication remains a separate decision; the historical cross-platform notes below
retain upstream context where platform assignments differ from this fork's active workflow.
Windows preview artifacts build on main/feature pushes or manual dispatch and remain unsigned;
there is no push-triggered tag, GitHub Release or npm publication.

### Ubuntu dependency sources

Source no-agent and Linux Desktop smoke/E2E shards retain their normal classifier conditions.
Before apt resolves package versions, the shared apt action rewrites Azure Ubuntu URLs and runner
`mirror+file` indirection to Ubuntu's official HTTPS archive/security endpoints, including legacy
`.list`, deb822 `.sources`, and mirror-list files. Suites, signing keys and third-party sources stay
unchanged. `apt-get update --error-on=any` rejects incomplete indexes before planning the cache key.
Run 43054002496 failed before Desktop tests because Azure mirror DNS resolution prevented fetching
`libsoup-3.0`; bypassing that mirror restores coverage without changing runner-wide DNS settings.

### Suspended cross-platform coverage

Workflow Bun setup reads the root `package.json` `packageManager` pin through `bun-version-file`.
Desktop's packaged runtime remains Electrobun-owned (see [[module-desktop]]).

PR and merge-queue gates cover dependency/boundary/seam/spec-surface conformance, lint/typecheck, unit and
no-agent browser tests on macOS, plus Windows native CLI and desktop smoke. macOS runs the source,
compiled-binary and desktop-backed browser suites, with native artifact smokes on shard 1. The artifact
suites and Windows desktop smoke run on merge groups and packaging-affecting PRs; Windows CLI smoke
runs on every app PR. This fork deliberately runs no Linux application CI jobs. Real-provider tests
remain explicitly authorized and separate.

The three browser suites dominate wall time, so each runs as a matrix of Playwright shards on separate
runners ([[module-browser-e2e]] owns the slicing). Shard counts trade runner minutes for wall time and are
tuned against observed per-job durations. The source suite gets three jobs to the artifact suites' four
runners because each of its jobs runs two lanes, and because it alone is the critical path of every app PR
that does not touch artifacts.

**Required gate.** The ruleset requires one check, "CI passed": an aggregate job that succeeds only when the
change classifier and applicable conformance/lint/typecheck and unit tests succeeded and every other job either succeeded
or was skipped by the classifier. CI can then add, rename or skip jobs without a ruleset edit; conditionally skipped jobs are accepted but
are not evidence that their checks ran. Renaming "CI passed" itself blocks the merge queue. Every job carries a timeout a few times its healthy duration, so a
hung process fails its job, and with it "CI passed", within minutes instead of holding a runner for GitHub's
six-hour default.

**Change classifier.** A `changes` job diffs the PR or merge group against its base, counting a rename as
both its old and new path. When every changed path lies outside the app — the website and its analytics
package, the website workflows, README and PR screenshots, the root README, CONTRIBUTING, CODE_OF_CONDUCT
and LICENSE, and GitHub's issue/PR templates, CODEOWNERS and this spec — the classifier skips the pi-package, browser, binary,
Windows and desktop jobs; any other path, or a failed diff, runs them all. The exclusion list is a path
allow-list, never a file-type rule: Markdown is product input here (skills ship in the artifacts, specs feed
conformance gates). In the merge queue it diffs against the target branch, not the event's `base_sha`: that
is the previous entry's group head, and with HEADGREEN grouping a green head merges every entry ahead, so a
site PR queued behind an app PR must still run the full set. Conformance, lint/typecheck and unit tests
run except for the Tomato skill-only exception above; they also cover the website. A second output, `artifacts`, gates the macOS binary
and desktop suites and the Windows desktop smoke; the macOS suites replay the no-agent browser suite against built artifacts and cost over half of
CI's runner time: on a PR they run only when a path feeds building or packaging — the CLI and desktop apps,
artifact tests, shared's native icon set, its generator, release identity and Windows file identity, the
server's build support and bundled-runtime registration, the artifact Playwright runners, CI workflows,
actions and scripts, patches and the root manifests and lockfile — and in a merge group they always run,
so main never lands an artifact they have not exercised. An artifact-only defect in an unrelated change
therefore surfaces at enqueue time instead of on the PR; it was 1 in 56 failed runs before the split. That
includes the shared no-agent specs and fixtures the artifact suites replay: only the artifact runners and
configs are classifier paths, so a harness change that breaks only the binary or desktop replay is also
caught at enqueue. The Windows unit-and-binary job stays on every app PR: it is mostly native unit gates,
not an artifact replay.

Browser jobs retry the Playwright browser download a bounded number of times, a network fault that otherwise
ejects an entry from the merge queue; inside a job Playwright retries a failed test once on CI (source and
artifact configs alike), a test that passes on that retry is reported flaky and does not fail the job, and
no job is re-run automatically. They install Chromium without `--with-deps`: the runner image already
carries its shared libraries, and the extra apt packages (CJK/Thai/X fonts) feed no assertion while their
Ubuntu-mirror download was the slowest step of the job, often for minutes. A missing library fails
Chromium's launch loudly. The one exception is the source no-agent E2E job, which also runs the
questionnaire specs under WebKit. The image lacks WebKit's libraries, so that job installs the `webkit` set of
`.github/actions/apt-packages` (below): Playwright's Ubuntu 26.04 WebKit package list without its four
GStreamer plugin packages (`gstreamer1.0-libav`, `-plugins-bad`, `-plugins-base`, `-plugins-good`) and without
its font and X-server group. The plugins load only to play media, which no spec does, yet on a bare Ubuntu 26.04
they alone add 163 of the list's 375 packages (94 of 221 MB: libavcodec, onnxruntime, tensorflow-lite, codecs,
a soundfont). Before the
cache, every shard fetched that set from the Azure Ubuntu mirror, which now and then trickles one file: apt
pipelines a host's downloads over one connection and a trickle never trips its idle timeout, so the queue
stalled until the 420 s wait failed, in 27 of 478 shard runs (6–10 November 2026). Because the list names
Ubuntu 26.04 packages, the job pins `ubuntu-26.04`, and `install-playwright.sh wait webkit` launches headless
WebKit once, so a missing library fails that step by name instead of every WebKit test. The browsers
themselves are not cached: the Playwright CDN download takes seconds, no slower than an Actions-cache
restore of the same bytes. Linux jobs
install dependencies without the Actions cache for the same reason: a cold `bun install --frozen-lockfile` on a hosted runner takes 3–4 s,
while restoring the ~600 MB Bun cache took 12–16 s before an install of 1–3 s, and every PR and merge-group
ref saved its own copy, crowding the 10 GB quota the apt cache depends on. Jobs download only Chromium's headless shell,
the one binary headless tests launch, and start it in the background right after `bun install`; a wait
step joins it, failing with its status, just before the browser tests, so the download overlaps the build
instead of preceding it.

The Lint & Typecheck job sets up Node 22 before
installing: the website typecheck and build run Astro 7.4 and its TypeScript content mapper under Node, which
need >= 22.23.4, and the runner image's preinstalled Node is not guaranteed to be that recent.

Jobs that typecheck or build the desktop app first download Electrobun's Hutch toolchain (Hutch, Cottontail,
the Electrobun core and its Bun toolchain, all GitHub release assets) through
`.github/scripts/prepare-electrobun.sh`, which retries `electrobun prepare` a bounded number of times;
`electrobun build` and the typecheck's own `prepare` then find it in `~/.hutch`. Before that step, a dropped
release download (`ReleaseDownloadFailed`, a timed-out Hutch index) failed whole desktop jobs, 6 in two weeks.

Native artifact smokes run only in shard 1: repeating an identical probe per shard adds no coverage and
multiplies exposure to runner-environment faults.

Linux desktop jobs install GTK/WebKitGTK through the shared `.github/actions/apt-packages` desktop set;
source E2E uses its WebKit set. Package installation is bounded by the consumer steps. The Linux-only
`CI cache` workflow remains removed: caches are populated by consumer jobs, with no seeding workflow.
Xvfb startup retries only the display before native tests, not failed app assertions.
Job ids and the required `CI passed` aggregate remain stable.

A platform's native behavior is proven only on that platform. Windows remains a PR gate because its
executable, environment, path, and trash behavior differs materially from POSIX hosts. Its subprocess unit
gate also exercises native descendant-console behavior, which the macOS unit run cannot prove. Its
keyboard and pi-settings source guards run as a separate step, so platform-specific relative-path
comparisons are exercised on Windows as well as Linux without broadening the Decision 22 path gate.
Its desktop window-chrome unit gate binds the `user32.dll` frame symbols the frameless title bar relies on,
round-trips the window icon through a real window, and stamps an AppUserModelID onto real shortcuts
([[module-desktop]]). These unit gates run without the Electrobun devkit. Its binary smoke also checks
the compiled exe's icon and file properties
([[module-artifact-tests]]). A separate Windows desktop job builds the desktop app and runs the native
desktop smoke, which checks the branded `bun.exe`, `launcher.exe` and uninstaller. Only a Windows build
runs the desktop `postBuild` branding over Hutch's output ([[module-desktop]]). Before this job existed, a
branding defect first failed in the nightly release build. That job also packages the stable installer with
System32's native tar and runs first-install smoke on the disposable Windows runner, covering ZIP extraction
and the real installer-to-app handoff before merge. Its path gate (`bun run test:windows-paths`) runs
the suites that pin architecture Decision 22 on the one host where git prints `C:/…`, node prints `C:\…`,
and `\` is not a file-name character: stored directories, chat lifecycle in Default and external workspaces,
POSIX wire paths, git object names, picker roots, and `install.ps1`'s PATH check. A suite joins the gate only
once it passes on Windows. A test whose premise NTFS cannot hold, such as a `:` in a ref name or an
unprivileged symlink, is skipped there and stays covered on macOS. The gate runs with a 30 s per-test budget
instead of Bun's 5 s default: each git spawn costs ~40 ms there (the workspace suite runs about 14× slower
than on Linux, one passing test reached 4.2 s), and a runner stall such as on-access scanning of a fresh
install turns that into timeouts. Tests with an explicit timeout keep it. The runner's `TEMP` is an 8.3 short
name (`C:\Users\RUNNER~1\…`) while git reports the long one, so path fixtures are rooted at
`realpathSync.native`, the spelling git and the OS agree on. The installer file contributes only its
`install.ps1` suite, because its `install.sh` tests rightly reject the `~` such a prefix carries. Native
Linux acceptance is not part of this fork's application CI; separate release policy owns it. The Windows jobs install Bun and their
dependencies without the Actions cache: restoring it took longer than a fresh install, and with no Windows
job on main every PR and merge group kept its own copy, about half of the repository's cache quota.

## Preview artifacts

`build-preview.yml` runs manually or on pushes to this fork's feature branch. It uploads unsigned
Windows CLI and desktop preview bundles, retained for 14 days. It never publishes npm packages,
tags, GitHub Releases or signed installers; protected release/signing gates remain separate.

## Fork Windows releases

`release-windows-desktop.yml` (Actions name: **Release (Windows desktop + Linux CLI)**) is manually
triggered and builds unsigned Windows x64 Desktop in parallel with unsigned Linux CLI x64 and arm64
from one resolved identity. The upstream version is resolved once from `JetBrains/thinkrail`'s latest
published non-prerelease Release and must be a `vX.Y.Z` or `X.Y.Z` tag. It labels the current fork
checkout, not upstream source: the release version is `X.Y.Z.<first 8 hex of fork SHA>`. Full fork SHA
and upstream Release provenance accompany the assets and SHA-256 checksums. Shared version stamping
stays in the disposable build checkout; the fork build carries no upstream analytics project key.
Its native update feed stays disabled until Windows qualification passes.

Expanded-app and first-install smoke, plus Linux CLI `--version`/`--help`/binary smoke, are required
before a separate contents-write job publishes one **Latest** Release targeting the full fork SHA. The
Release title is `oh-my-thinkrail <version> (Windows x64 + Linux x64/arm64)` and the assets are the
Windows installer ZIP, native update manifest/full archive, `thinkrail-linux-x64`, `thinkrail-linux-arm64`, a combined `SHA256SUMS`, and
`build-info.json` that keeps the Windows `artifact`/`sha256` fields and lists every file under
`artifacts`. If either side fails, nothing is published. Existing tags or releases are rejected rather
than replaced; runs serialize without cancelling an active release. No signing credentials are part
of this path. Downloads and release notes explicitly identify the unsigned
independent fork, the Windows SmartScreen risk, and that `thinkrail update` would reinstall upstream.

A published Release is also the fork build's upgrade signal: [[submodule-desktop-fork-update]] reads this
repository's `releases/latest`, so a Release must stay non-draft and non-prerelease with its `vX.Y.Z.<sha8>`
tag, and its page is where a user installs the next version by hand.

## Fork Linux CLI releases

`release-linux-cli.yml` is manually triggered (`arch`: `both` by default, `x64` or `arm64`; `dry_run`
builds and smokes without publishing) and builds only the unsigned single-file Linux CLI. A prepare job
resolves the same `X.Y.Z.<fork sha8>` identity as the Windows release once, refuses an existing tag, and
hands it to native `ubuntu-24.04` / `ubuntu-24.04-arm` builds; each re-verifies it against its checkout,
stamps shared version (stable channel, no analytics key), builds the web UI and `thinkrail-linux-<arch>`,
then requires `--version` to report that version, `--help`, and the [[module-artifact-tests]] binary
smoke. A separate contents-write job re-checks every checksum, writes `SHA256SUMS` and `build-info.json`,
and creates a Release at the full fork SHA.

Pushes to `main` that change more than docs (`**/*.md`, `docs/**`, changesets, issue/readme/PR assets)
also trigger it, but every job is skipped unless the repository variable `LINUX_CLI_AUTO_RELEASE` is
`true`, so auto-release is off by default and manual dispatch is unaffected. A push run builds both arches
and publishes; where a manual run refuses an existing `cli-v…` tag, an automatic run skips it cleanly.
Runs share one non-cancelling concurrency group, so at most one waits behind the active release.

The tag is `cli-vX.Y.Z.<sha8>` and the Release is created with `--latest=false`. The Windows advisory
reads only `releases/latest` and accepts only `vX.Y.Z.<sha8>`, so a CLI-only release can neither be
offered to Windows users nor displace the combined Release as latest; the separate prefix also lets both
releases exist for one fork commit. The combined Windows workflow additionally attaches the same Linux
CLI binaries to the `vX.Y.Z.<sha8>` Latest Release; that does not use the `cli-v…` tag. Asset names and
`SHA256SUMS` lines match the upstream installer contract, but `install.sh` and `thinkrail update` still
resolve `JetBrains/thinkrail` stable `vX.Y.Z` tags, so fork CLI installs are manual and
`thinkrail update` would replace them with upstream. A fork-aware installer and self-update are deferred.

## Native build contract

The private native matrix checks out an explicit public source commit and invokes
`.github/actions/build-binary`. The action accepts `version`, `channel`, and a host-matching `target`,
plus optional `posthog-cli-api-key` / `posthog-cli-project-id` for source-map upload (below).
Its stable public outputs are:

- `artifact-name` / `artifact-path` — native CLI;
- `desktop-artifact-name` / `desktop-artifact-path` — first-install desktop artifact;
- `desktop-app-archive-path` — Electrobun's expanded macOS app archive, empty on non-macOS targets;
- `desktop-update-manifest-path` / `desktop-update-archive-path` — Electrobun's updater metadata and
  full application archive, both non-empty on every desktop target.

The recipe stamps the shared version, builds and smokes the CLI, downloads the Electrobun toolchain through
`prepare-electrobun.sh` (above), invokes the normal Electrobun dev and channel builds, runs expanded-app and
first-install smoke, then collects exact target/channel outputs. Before that step joined the recipe, a
dropped Cottontail download failed the linux-arm64 build of the 0.3.1 stable release.
Update outputs preserve Electrobun's generated basenames and compressed bytes. The manifest is the exact
`<stable|canary>-<macos|win|linux>-<arm64|x64>-update.json`. Its `artifact.file` is the archive basename:
`stable-<platform>-oh-my-thinkrail[.app].tar.zst` for stable or
`canary-<platform>-oh-my-thinkrail-canary[.app].tar.zst` for nightly, where `<platform>` is the manifest's
OS-architecture pair and `.app` occurs only on macOS. Collection resolves both names for the requested
channel and target rather than accepting the first glob match. The paths point directly
into Electrobun's output tree; updater payloads do not change the installer-only dist aliases. On macOS the
update archive may be the same expanded-app archive exposed through `desktop-app-archive-path`; the recipe
does not duplicate or repackage it. [[module-artifact-tests]] owns isolated packaging-invocation and
collector contract tests; this module owns the action and delivery contract.

Supported desktop assets:

| Target | Native runner | Published asset |
| --- | --- | --- |
| `bun-darwin-arm64` | `macos-15` | `thinkrail-desktop-darwin-arm64.dmg` |
| `bun-darwin-x64` | `macos-15-intel` | `thinkrail-desktop-darwin-x64.dmg` |
| `bun-windows-x64` | `windows-2022` | `thinkrail-desktop-windows-x64.zip` |
| `bun-linux-x64` | `ubuntu-24.04` | `thinkrail-desktop-linux-x64.tar.gz` |
| `bun-linux-arm64` | `ubuntu-24.04-arm` | `thinkrail-desktop-linux-arm64.tar.gz` |

The private pipeline owns these runner baselines. **Intel runner watch:** `macos-15-intel` runs only the
x64 build and the finalized-DMG install smoke. Stapling, DMG creation and signature checks for both
architectures stay on arm64 `macos-15`, because `xcrun stapler` fails on the Intel image
([runner-images#14924](https://github.com/actions/runner-images/issues/14924)). `macos-26-intel` is avoided
because its `iconservicesagent` crash-loop hangs app-launch tests
([#14751](https://github.com/actions/runner-images/issues/14751)); Electrobun keeps its own Intel desktop
validation on `macos-15-intel` for the same reason. Also watch Intel GPU hangs
([#14836](https://github.com/actions/runner-images/issues/14836)) and slow Intel runners
([#13358](https://github.com/actions/runner-images/issues/13358)). GitHub calls `macos-15-intel` its last
hosted x86_64 image, available until about August 2027; before then, choose between a self-hosted Intel
runner and dropping the Intel builds. Re-check these issues whenever a macOS runner image changes.

Linux aliases name framework installers; updater archives keep their bytes untouched. The Windows ZIP contains its setup executable and
adjacent payload; the private pipeline signs both and repacks the payload (see Signing). Linux's tarball
contains the installer and README, repacked by the collector as root-owned top-level members with no
`./` entry: Hutch archives its staging root with the runner's UID/GID, and root extracting that `./`
entry rewrites the target directory's owner, mode and mtime — `/root` owned by UID 1001 breaks SSH key
login (#1002). Removal gate: [[electrobun-compatibility]]. For macOS, the private SRE flow replaces the unsigned framework DMG
with a conventional DMG containing the signed expanded app, under the same published alias. The app
archive is a private signing intermediate, never a public release asset.

On Windows, the packaging invocation puts System32 first so Hutch's bare `tar` resolves to Windows
bsdtar; Git's GNU tar interprets drive-letter paths as remote `host:path` operands. The collector resolves
exact framework filenames. Stable installers omit the `stable-` prefix; nightly
uses Electrobun's `canary` prefix/suffix. Full updater archives and metadata are handed to the private
pipeline under their raw framework names; patch generation remains disabled. Linux requires Ubuntu
24.04+/glibc 2.38 and the declared GTK, WebKitGTK, AppIndicator, and librsvg dependencies. CEF and
additional installer formats are outside this contract.

## Release identity and trust

The release controller supplies an explicit public `source_sha`. The public recipe stamps only
`packages/shared/src/version.ts` with `{ version, channel, commit, posthogProjectKey }`; CLI, desktop
configuration, analytics, and `server.welcome.appVersion` consume that same identity. The action's
required `posthog-project-key` input is the only source of the app's analytics key — the repository
carries none — and stamping fails closed when it is empty or the channel is not `nightly|stable`. It
is a public ingestion key, not a service credential, so hosted native jobs may receive it; the private
workflow passes it from its secret store and the stamp step never echoes it. The private workflow's own commit
is never product identity.

The version itself comes from `.github/scripts/next-version.sh`, the one public version policy. It reads
`git tag -l` unless `--tags` supplies the list. The release controller passes the git tags plus the
versions its update feed still advertises, so deleting a release and its tag never frees that number.
`--tags` is therefore a consumed interface, not a test-only hook.

Signing credentials and access to `codesign.labs.jb.gg` stay in the protected private pipeline. Hosted
native jobs receive no service credentials except one owner-approved exception: a PostHog personal API
key (error-tracking write, organization read) for source-map upload. PostHog's `posthog-cli` must stamp
chunk ids into the JS before packaging and needs that key to do so, and the maps must never ship, so the
upload cannot move to a later protected job. The key reaches only the web build, `desktop:build` and desktop
packaging steps (never smokes; the identity-stamping step sees only whether it is set) and is absent from PR CI, whose builds are unchanged. Protected internal
jobs otherwise perform service calls but do not build product source or assemble archives.

**Source maps.** When `posthog-cli-api-key` is set, those steps receive
`THINKRAIL_SOURCEMAPS_RELEASE=<version>` and the CLI credentials (EU host). The web build emits hidden
maps and runs `posthog-cli sourcemap process --release-mode symbol-set --delete-after` (release
`thinkrail@<version>`); desktop's `preBuild` injects the runtime bundle's chunk id itself and uploads it
([[module-desktop]]). `@posthog/cli` is pinned once in the root catalog, and its npm wrapper downloads the
native binary on first use without any integrity check, so every invocation goes through the root
`posthog-cli` script (`apps/web/posthogCli.ts`): it refuses a wrapper version other than the pinned one and
a binary whose SHA-256 is not one of the seven pinned per platform — taken from archives whose digests
matched PostHog's GitHub release — before the binary sees the key or rewrites shipped JS. Bumping
`@posthog/cli` means re-pinning. Builds fail rather than package any
web `.map`, and turbo hashes the release variable so a cache hit restores the injected, map-free output.
The CLI binary embeds its own map instead ([[module-cli]]).

CodeSign and checksum actions are private and versioned with
the release workflow.

The pipeline fails closed: it builds every target, signs and verifies the required artifacts, computes
checksums over final bytes, authorizes the source commit against public main, creates an idempotent tag,
and only then publishes. Intermediate artifacts never enter the public release. An explicit unsigned
allowlist admits only the Linux artifacts; any new platform or unexpected file blocks publication until
its signing policy is decided.

## Signing and notarization

Windows signing covers the CLI, the setup stub, and every PE file in the stub's adjacent payload: the
launcher, `bun.exe`, framework DLLs and tools, the bundled `uninstall` helper that installs and applies
updates, and runtime libraries. Unsigned framework binaries drew Defender ML quarantines during installs
and updates. The private pipeline extracts the payload, signs its PE files, repacks it without touching
other members, and publishes those same bytes as the Windows update archive. The payload's framework
`hash` is identity metadata, not a content digest, so repacking keeps it valid. Publication requires the
finalized ZIP to pass the first-install smoke on a hosted Windows runner.
The macOS CLI keeps its independent Developer ID signing path for both `thinkrail-darwin-arm64` and
`thinkrail-darwin-x64`.

Desktop macOS signing consumes Electrobun's expanded `.app.tar.zst`, because Hutch writes final version
metadata after `postBuild` and compresses the inner app before `postWrap`. Hosted macOS prepares native
transfers; protected internal jobs sign every Mach-O file, seal the completed app ZIP, and notarize it in
a distinct operation. Hosted macOS staples the app ticket and creates the DMG. Protected jobs separately
sign, notarize, and staple that DMG.

Publication requires native macOS verification of the app and container: JetBrains signing identity,
hardened runtime, Bun entitlements, strict signature checks, Gatekeeper assessment, notarization tickets,
and first-install smoke. Signing and notarization are distinct service operations and retain explicit
content types. Entitlement extraction requests XML before plist parsing.

## Desktop updater qualification and publication

The independent Windows fork collector also publishes `stable-win-x64-update.json` and its full native
archive. The archive's basename includes its native hash; the manifest retains the SDK identity and
adds the full fork commit used for runtime ancestry checks. Collection and publication both inspect
the compressed archive's internal version metadata, required runtime files and safe member paths,
then verify identity and SHA-256 records with the installer and CLI assets. Any missing/mismatched
payload blocks Latest publication. These are unsigned assets; publication checksums do not imply
runtime SHA-256 checking. Stable feed enablement remains pending a published Windows A→B qualification;
`THINKRAIL_WINDOWS_UPDATE_QUALIFICATION=1` is build-only and reserved for disposable qualification builds.
Before changing the default feed, record installed A/published B versions and archive SHA-256 values,
automatic download and preparation, deferral, active-work cancellation/confirmation, restart and data
preservation. Also qualify interrupted/corrupt transfers, invalid manifests, locked files, long-lived
children, helper failure and durable result recovery. Local unit/SDK probes cannot satisfy this gate.

Auto-update scope includes every current native desktop target in the matrix above. Canary qualification
precedes stable; each target needs an observed installed-version A to version B upgrade before enablement.
The public build handoff now includes the raw Electrobun manifest and full archive; the private runtime feed
and publication automation are not yet live. Runtime policy belongs to [[module-desktop]].

The private pipeline consumes those raw names, finalizes the macOS application and the Windows payload
through the existing signing flow, and creates their update archives from those final bytes. It assigns
each finalized archive an immutable, version-qualified protocol-compatible basename and changes only
`artifact.file` in the corresponding framework manifest before publication. Other manifest identity fields
remain framework-generated. Payloads are uploaded and made publicly retrievable before their channel
manifests. This updater handoff adds no new signing, notarization, verification, or publication gate; the
existing platform requirements remain in force.

Native update acceptance is **manual-first**. It uses finalized release bytes in disposable installations,
records both versions and per-target results, and covers check-stops-at-available, explicit download, distinct
transfer/preparation, deferral by closing Settings, **Install & Restart**, channel isolation, interrupted
transfer/retry, post-update version/host health, and restoration of local state. Running agents and terminal
commands are not expected to survive host restart. Windows qualification uses a disposable VM/runner because
installation integrates beyond HOME. Relevant checks repeat when
Electrobun, packaging, signing or restart handling changes. This limits investment in a broad new updater
suite for an infrequently changing integration; it does not remove existing signing, artifact-smoke, fast
or complete no-agent browser gates. New automated coverage stays narrow around application-owned lifecycle
regressions and the existing public artifact-output contract tests; no dedicated updater CI matrix is required.

## CLI installation and other automation

Root `install.sh` and `install.ps1` remain CLI-only consumers: validate channel/version identity, resolve the
requested release, validate its tag against the selected channel's exact grammar before constructing any
artifact URL, download the native CLI plus `SHA256SUMS`, verify it, and stage replacement in the
destination directory before an atomic rename. Prefix checks are representation-based rather than ASCII-only:
Unicode and benign `@`/`+` components remain valid, while each platform rejects characters that would corrupt
metadata or startup-shell syntax. Git Bash writes native-readable Windows metadata; malformed shell PATH blocks
are preserved rather than rewritten. On macOS, `install.sh` selects arm64 when the shell runs under Rosetta
(`sysctl.proc_translated` is 1) even though `uname -m` reports `x86_64`, so Apple Silicon always gets the
native CLI and a translated x64 install moves to arm64 on its next self-update. CLI self-update binds
metadata to the running executable and invokes these installers rather than duplicating download/checksum
logic. Controlled script tests own these regressions; finalized Windows PowerShell/Git-Bash and custom-volume behavior remains release qualification.
The `install.ps1` suite starts PowerShell once in a warm-up hook with its own budget before its timed tests:
the first `powershell.exe` launch on a fresh hosted runner has taken up to 31 s (2–14 s in passing runs),
a one-time environment cost that no single test's budget should absorb.

CODEOWNERS and the main-branch rules protect the public recipes; local builds and public PR jobs
never publish user-facing release artifacts.
