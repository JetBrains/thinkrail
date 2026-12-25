---
id: module-ci-release
type: module-design
status: active
title: CI & release pipeline
parent: architecture
depends-on: [module-cli, module-desktop, module-shared, module-repo-scripts, module-artifact-tests]
---

## Responsibility

PR gates, contribution templates, native build recipes and release orchestration. Nightly and stable
share the same build, verification, publication and desktop update contracts. Only trusted main builds
in the `release-signing` environment use the JetMinds identities. PR and merge-queue builds never do.

## Boundary

- **Owns:** public CI/site workflows, contribution templates, native build recipes, version calculation,
  and the artifact
  interface between native builds and publication.
- **Consumes:** CLI and desktop build commands, [[module-artifact-tests]] smoke entrypoints, shared
  version stamping, root conformance/unit/browser commands, git, and native platform tools.
- **Forbidden:** product runtime logic; signing from untrusted refs; public signing credentials;
  publication before required signing and verification; checksums over pre-signing bytes; or a
  release-only application build path that bypasses normal package commands.

## CI

Workflow Bun setup reads the root `package.json` `packageManager` pin through `bun-version-file`.
Desktop's packaged runtime remains Electrobun-owned (see [[module-desktop]]).

PR and merge-queue gates cover dependency/boundary/seam/spec-surface conformance, lint/typecheck, unit and
no-agent browser tests. Linux and Windows run native CLI artifact smoke; Linux also runs browser tests
against the compiled binary. Desktop coverage builds the Linux target, runs native-window and shared
artifact probes under Xvfb with test-only software-rendering flags, and runs desktop-backed browser tests.
Windows also builds the desktop app and runs its native smoke, without browser tests (below).
The Linux binary and desktop suites and the Windows desktop smoke run on every merge group but on a PR
only when its change can affect artifacts (change classifier below). Real-provider tests remain explicitly authorized and separate.

The three browser suites dominate wall time, so each runs as a matrix of Playwright shards on separate
runners ([[module-browser-e2e]] owns the slicing). Shard counts trade runner minutes for wall time and are
tuned against observed per-job durations. The source suite gets three jobs to the artifact suites' four
runners because each of its jobs runs two lanes, and because it alone is the critical path of every app PR
that does not touch artifacts.

**Required gate.** The ruleset requires one check, "CI passed": an aggregate job that succeeds only when the
change classifier, conformance/lint/typecheck and unit tests succeeded and every other job either succeeded
or was skipped by the classifier. CI can then add, rename or skip jobs without a ruleset edit; renaming "CI
passed" itself blocks the merge queue. Every job carries a timeout a few times its healthy duration, so a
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
always run; they are cheap and cover the website too. A second output, `artifacts`, gates the Linux binary
and desktop suites and the Windows desktop smoke; the Linux suites replay the no-agent browser suite against built artifacts and cost over half of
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
restore of the same bytes. Linux jobs, here and in the website workflows,
install dependencies without the Actions cache for the same reason: a cold `bun install --frozen-lockfile` on a hosted runner takes 3–4 s,
while restoring the ~600 MB Bun cache took 12–16 s before an install of 1–3 s, and every PR and merge-group
ref saved its own copy, crowding the 10 GB quota the apt cache depends on. Jobs download only Chromium's headless shell,
the one binary headless tests launch, and start it in the background right after `bun install`; a wait
step joins it, failing with its status, just before the browser tests, so the download overlaps the build
instead of preceding it.

The Lint & Typecheck job and the website workflows (`site.yml`, `site-preview.yml`) set up Node 22 before
installing: the website typecheck and build run Astro 7.4 and its TypeScript content mapper under Node, which
need >= 22.23.4, and the runner image's preinstalled Node is not guaranteed to be that recent.

Jobs that typecheck or build the desktop app first download Electrobun's Hutch toolchain (Hutch, Cottontail,
the Electrobun core and its Bun toolchain, all GitHub release assets) through
`.github/scripts/prepare-electrobun.sh`, which retries `electrobun prepare` a bounded number of times;
`electrobun build` and the typecheck's own `prepare` then find it in `~/.hutch`. Before that step, a dropped
release download (`ReleaseDownloadFailed`, a timed-out Hutch index) failed whole desktop jobs, 6 in two weeks.

The server unit suite is most of the unit time, so it has its own job and runs with `bun test --parallel`: one
worker process per CPU, each test file in its own global object. Every other package shares the second job. The two
stay apart because the server's workers use every CPU, and packages running beside them miss Bun's 5 s test timeout.
A server test must not lean on another file's leftovers or on two writes landing in different clock ticks by luck.

Native artifact smokes run only in shard 1: repeating an identical probe per shard adds no coverage and
multiplies exposure to runner-environment faults.

Linux desktop jobs install their GTK/WebKitGTK runtime, and the source E2E job WebKit's libraries, through
`.github/actions/apt-packages` (sets `desktop.txt` and `webkit.txt` beside it), from `.deb` files cached under a
hash of the exact package versions apt plans to install after `apt-get update`. A
mirror update or a different runner image changes that plan and so the key: the previous cache is restored
by prefix, only the changed packages download, and `apt-get autoclean` drops versions the archive no longer
offers, so a slow Ubuntu mirror costs little between image releases and while an image rolls out. A cache
saved on a PR or merge-group ref is private to that ref, so the `CI cache` workflow seeds both sets on every
push to main, on the runner image each consumer pins, the one scope every PR and merge group can restore. The install step is bounded at ten minutes: a
mirror that trickles bytes never trips apt's own timeouts and would otherwise hold the job for hours. The
jobs start Xvfb as their own step and proceed only once an X client connects to the exported `DISPLAY`; a
server that never answers is restarted a bounded number of times, then fails the job. Beyond the suites'
single Playwright retry, only the virtual display is retried: once it is proven, the smoke and browser tests
get no further environment retries.

A platform's native behavior is proven only on that platform. Windows remains a PR gate because its
executable, environment, path, and trash behavior differs materially from POSIX hosts. Its subprocess unit
gate also exercises native descendant-console behavior, which the Linux unit run cannot prove. Its
keyboard and pi-settings source guards run as a separate step, so platform-specific relative-path
comparisons are exercised on Windows as well as Linux without broadening the Decision 22 path gate.
Its desktop window-chrome unit gate
round-trips the window icon through a real window and stamps an AppUserModelID onto real shortcuts
([[module-desktop]]). These unit gates run without the Electrobun devkit. Its binary smoke also checks
the compiled exe's icon and file properties
([[module-artifact-tests]]). A separate Windows desktop job builds the desktop app and runs the native
desktop smoke, which checks the branded `bun.exe`, `launcher.exe` and uninstaller. Only a Windows build
runs the desktop `postBuild` branding over Hutch's output ([[module-desktop]]). Before this job existed, a
branding defect first failed in the nightly release build. Its path gate (`bun run test:windows-paths`) runs
the suites that pin architecture Decision 22 on the one host where git prints `C:/…`, node prints `C:\…`,
and `\` is not a file-name character: stored directories, chat lifecycle in Default and external workspaces,
POSIX wire paths, git object names, picker roots, and `install.ps1`'s PATH check. It also runs the speech
engine's alias for a non-ASCII model path (a real hard link and the 8.3 lookup), which only
Windows has ([[submodule-server-speech]]). A suite joins the gate only once it passes on Windows. A test whose premise NTFS cannot hold, such as a `:` in a ref name or an
unprivileged symlink, is skipped there and stays covered on Linux. The gate runs with a 30 s per-test budget
instead of Bun's 5 s default: each git spawn costs ~40 ms there (the workspace suite runs about 14× slower
than on Linux, one passing test reached 4.2 s), and a runner stall such as on-access scanning of a fresh
install turns that into timeouts. Tests with an explicit timeout keep it. The runner's `TEMP` is an 8.3 short
name (`C:\Users\RUNNER~1\…`) while git reports the long one, so path fixtures are rooted at
`realpathSync.native`, the spelling git and the OS agree on. The installer file contributes only its
`install.ps1` suite, because its `install.sh` tests rightly reject the `~` such a prefix carries. Native
macOS and Linux ARM64 acceptance belongs to the release matrix. The Windows jobs install Bun and their
dependencies without the Actions cache: restoring it took longer than a fresh install, and with no Windows
job on main every PR and merge group kept its own copy, about half of the repository's cache quota.

## Native build contract

The native matrix checks out the triggering main commit and invokes
`.github/actions/build-binary`. The action accepts `version`, `channel`, and a host-matching `target`,
plus optional `posthog-cli-api-key` / `posthog-cli-project-id` for source-map upload (below).
Its stable public outputs are:

- `artifact-name` / `artifact-path` — native CLI;
- `desktop-artifact-name` / `desktop-artifact-path` — first-install desktop artifact;
- `desktop-app-archive-path` — Electrobun's expanded macOS app archive, empty on non-macOS targets;
- `desktop-update-manifest-path` / `desktop-update-archive-path` — Electrobun's updater metadata and
  full application archive, both non-empty on every desktop target. Hutch 0.31.0 also writes a
  `<channel>-<platform>-checksum.json` beside them; it is deliberately not an output (see *Desktop updater
  qualification and publication*).

The recipe stamps the shared version, builds and smokes the CLI, downloads the Electrobun toolchain through
`prepare-electrobun.sh` (above), invokes the normal Electrobun dev and channel builds, runs expanded-app and
first-install smoke, then collects exact target/channel outputs. Before that step joined the recipe, a
dropped Cottontail download failed the linux-arm64 build of the 0.3.1 stable release.
Update outputs preserve Electrobun's generated basenames and compressed bytes. The manifest is the exact
`<stable|canary>-<macos|win|linux>-<arm64|x64>-update.json`. Its `artifact.file` is the archive basename:
`stable-<platform>-ThinkRail[.app].tar.zst` for stable or
`canary-<platform>-ThinkRail-canary[.app].tar.zst` for nightly, where `<platform>` is the manifest's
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

**Intel runner watch:** `macos-15-intel` builds, signs, staples and tests x64 natively. Recheck
[runner-images#14924](https://github.com/actions/runner-images/issues/14924) if Apple stapling fails
again; it was closed after the problem stopped reproducing. `macos-26-intel` is avoided
because its `iconservicesagent` crash-loop hangs app-launch tests
([#14751](https://github.com/actions/runner-images/issues/14751)); Electrobun keeps its own Intel desktop
validation on `macos-15-intel` for the same reason. Also watch Intel GPU hangs
([#14836](https://github.com/actions/runner-images/issues/14836)) and slow Intel runners
([#13358](https://github.com/actions/runner-images/issues/13358)). GitHub calls `macos-15-intel` its last
hosted x86_64 image, available until about August 2027; before then, choose between a self-hosted Intel
runner and dropping the Intel builds. Re-check these issues whenever a macOS runner image changes.

Linux aliases name framework installers; updater archives keep their bytes untouched. The Windows ZIP contains its setup executable and
adjacent signed payload (see Signing). Linux's tarball
contains the installer and README, repacked by the collector as root-owned top-level members with no
`./` entry: Hutch archives its staging root with the runner's UID/GID, and root extracting that `./`
entry rewrites the target directory's owner, mode and mtime — `/root` owned by UID 1001 breaks SSH key
login (#1002). Removal gate: [[electrobun-compatibility]]. On macOS, the conventional DMG and update archive both contain the expanded signed app.

On Windows, the packaging invocation puts System32 first so a bare `tar` resolves to Windows
bsdtar; Git's GNU tar interprets drive-letter paths as remote `host:path` operands. Hutch 0.31.0 invokes
`%SystemRoot%\System32\tar.exe` by absolute path, so the prefix is now redundant in source; it goes after
a Windows channel packaging run without it ([[electrobun-compatibility]]). The collector resolves
exact framework filenames. Stable installers omit the `stable-` prefix; nightly
uses Electrobun's `canary` prefix/suffix. Full updater archives and metadata keep their framework names until staging; patch generation remains disabled. Linux requires Ubuntu
24.04+/glibc 2.38 and the declared GTK, WebKitGTK, AppIndicator, and librsvg dependencies. CEF and
additional installer formats are outside this contract.

## Release identity and trust

The two entrypoints share `_release.yml` and its per-channel lock. Nightly runs at 06:00 UTC or
manually, skipping unchanged commits except for manual `validate_only` runs. Stable is manual with
patch/minor/major or explicit version. `RELEASES_ENABLED=true` is the repository cutover switch:
leave it unset until the old scheduler is stopped and a validation run passes. Validation performs
all native checks but never uploads downloads, tags commits, creates a release or changes the feed.

The recipe stamps only
`packages/shared/src/version.ts` with `{ version, channel, commit, posthogProjectKey }`; CLI, desktop
configuration, analytics, and `server.welcome.appVersion` consume that same identity. The action's
required `posthog-project-key` input is the only source of the app's analytics key — the repository
carries none — and stamping fails closed when it is empty or the channel is not `nightly|stable`. It
is a public ingestion key, not a service credential. The environment supplies `POSTHOG_PROJECT_KEY`;
the stamp step never echoes it.

The version itself comes from `.github/scripts/next-version.sh`, the one public version policy. It reads
`git tag -l` unless `--tags` supplies the list. The release controller passes the git tags plus the
versions its update feed still advertises, so deleting a release and its tag never frees that number.
Only published releases in the channel count for release notes and Nightly's unchanged-source check:
a tag created before an upload failed reserves the number but does not mean users received the build.
`--tags` is therefore a consumed interface, not a test-only hook.

The protected `release-signing` environment allows only branch `main`, without an approval per
nightly. All code run in a signing job, including dependencies and build hooks, must be trusted:
review changes to them before merge. Each reusable workflow call passes secrets by name; setting
`environment` alone leaves them empty. Only macOS receives the Apple names. Use GitHub OIDC for
Azure, not a client secret. The temporary
Apple Keychain and API key are removed even on failure. The optional PostHog personal API key
(`POSTHOG_CLI_API_KEY`, error-tracking write and organization read) reaches only web build, desktop
build and packaging, never the smokes. No signing secrets are used by ordinary CI.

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

Release policy runs on the repository's pinned Bun without installing dependencies in preparation
or publication. The build action produces the files; the release helper checks the same inventory at
staging and publication, drives `gh` and reads back public downloads independently of authentication.
Native verification is independent of the packager. Only the publisher needs `contents: write`.
It requires all five builds, checks source ancestry against `main` and feed ordering, computes
`SHA256SUMS` over the exact final asset set and creates or verifies the tag before publishing. Both
channels stay in draft until GitHub reports all assets uploaded with the expected sizes and SHA-256
digests. Only incomplete draft uploads can be replaced. Only Linux is unsigned. Unknown or missing
assets fail publication. Only the Windows build receives `id-token: write` for Azure.

**Retrying publication.** Rerun just the failed publisher to reuse the signed bytes and notes.
For manual Stable releases, first check whether another Stable shipped since the original build.
If it did, start a fresh workflow on `main` instead. A GitHub rerun keeps the original commit even
when rerunning all jobs; a higher version alone does not mean the build includes the intervening fix.

## Signing and notarization

Windows signing covers the CLI, the setup stub, and every PE file in the stub's adjacent payload: the
launcher, `bun.exe`, framework DLLs and tools, the bundled `uninstall` helper that installs and applies
updates, and runtime libraries. Unsigned framework binaries drew Defender ML quarantines during installs
and updates. Electrobun signs before compression. Verify a trusted timestamped JetMinds signature
on each PE and require byte identity of the installer's payload and updater archive. The CLI uses
SignTool with the same Azure profile. The signing client is version- and SHA-256-pinned.

Apple Developer ID signing uses a temporary Keychain and App Store Connect team key. Electrobun
signs and notarizes the expanded app and DMG. Check the mounted app and update archive independently:
JetMinds team, hardened runtime per native slice, boolean Bun and microphone entitlements, usage
text, strict signatures, Gatekeeper, tickets and version identity. The standalone CLI requires JIT
and disabled library validation for its embedded PTY library. Submit it as a ZIP, verify notarization
on the actual Mach-O, and retain the standalone download; a raw executable cannot be stapled.

## Desktop updater qualification and publication

Auto-update scope includes every current native desktop target in the matrix above. Canary qualification
precedes stable; each target needs an observed installed-version A to version B upgrade before enablement.
Runtime policy belongs to [[module-desktop]]. Each native job stages the unchanged verified archive
under an immutable version-qualified name and changes only `artifact.file` in its manifest. After the
product release, promote the selected channel to the mutable `desktop-updates` prerelease. Upload
and publicly verify all five archives before replacing any manifest. Reject downgrades, conflicting
same-version metadata or different bytes under an existing archive name. Bounded retries recheck
public bytes without repeating a successful upload. Before retrying an ambiguous write, reconcile the
authenticated digest and recheck ordering against the manifest being replaced. Only empty `starter`
placeholders may be discarded; completed archives remain immutable.

**Feed address.** Desktop builds ship `https://updates.thinkrail.ai`, never a GitHub URL: a shipped
address cannot be changed, while the repository can move. The host is a Cloudflare Single Redirect, set up
like `vibecoding.thinkrail.ai` ([[module-website]]): a proxied originless `192.0.2.1` record, hostname
match, target `concat("https://github.com/JetBrains/thinkrail/releases/download/desktop-updates",
http.request.uri.path)`, query preserved. The status is 302, not 301, so no client pins the storage behind
it. GitHub stays the only storage, and publication writes and verifies there directly. Moving the repository
means editing that rule. Older builds (0.6.0, 0.7.0-nightly.1 and before) carry the GitHub address and
depend on GitHub's transfer redirects. The zone is part of the update path: guard Cloudflare access like
signing access.

**Checksum sidecar.** Since Electrobun 2.0.7 the build also emits
`<channel>-<platform>-checksum.json` with the build `hash` and the SHA-256 and size of the *uncompressed*
update tar, and a client built on 2.0.7 or later requests it whenever a check finds a newer build. Unlike
`hash`, that is a content digest, so the raw file is wrong for any archive the pipeline rebuilds from signed
bytes (macOS, Windows): published as-is, preparing that archive fails with a size or hash mismatch. The contract is
therefore: publish no checksum sidecar, or publish one recomputed over the finalized tar whose `hash`
equals the channel manifest's. A missing sidecar is supported: the client gets a `404` for the fixed name
and for the older hash-named one, then downloads without the digest check, which is what installed clients
did before. Any other non-2xx status for those two URLs fails the check, so the feed host must answer `404`
for absent files. A published sidecar and its manifest are one pair under two fixed names. The client
reads the manifest, then the sidecar, and re-reads both once when their `hash` values differ; a mismatch
that outlasts that retry fails the check (`UpdateChecksumBuildMismatch`). So replace the two together,
sidecar first and the manifest immediately after, and never leave a sidecar from another build beside a
manifest: when the pair cannot be replaced together, omit the sidecar.

Native update acceptance is **manual-first**. It uses finalized release bytes in disposable installations,
records both versions and per-target results, and covers check-stops-at-available, explicit download, one
indeterminate download that ends in ready (Electrobun 2.0.8 reports neither a percentage nor a separate
preparation phase), deferral by closing Settings, **Install & Restart**, channel isolation, interrupted
transfer/retry, post-update version/host health, and restoration of local state. Running agents and terminal
commands are not expected to survive host restart. Windows qualification uses a disposable VM/runner because
installation integrates beyond HOME. Relevant checks repeat when
Electrobun, packaging, signing or restart handling changes. This limits investment in a broad new updater
suite for an infrequently changing integration; it does not remove existing signing, artifact-smoke, fast
or complete no-agent browser gates. New automated coverage stays narrow around application-owned lifecycle
regressions and the existing public artifact-output contract tests; no dedicated updater CI matrix is required.

## CLI installation and other automation

**Installer address.** The published commands and the CLI binary use `https://install.thinkrail.ai`, with the
same Cloudflare mechanism, 302 status and access care as the desktop feed address above. Three rules match the
hostname and path: `/` and `/install.sh` go to `install.sh` on `main`, `/install.ps1` to its counterpart, and
`/releases` or `/releases/…` to the same path under `https://api.github.com/repos/JetBrains/thinkrail`, query
preserved. The installers themselves name the repository and download from GitHub directly: they are fetched
from `main` on every run, so nothing in them outlives a move. A move therefore edits the three rules and the
installers' default repository. CLIs released earlier carry GitHub URLs and depend on its redirects.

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

Website deployment contains no signing credentials. CODEOWNERS and the main-branch rules protect the
public recipes; local builds and public PR jobs never publish user-facing release artifacts.
