---
dependency: bun
packages: ["bun", "@types/bun", "bun-types"]
registry: bun-compatibility.md
current: root package.json → packageManager
latest: gh release view -R oven-sh/bun --json tagName
---

# Playbook: upgrading Bun

Covers the Bun binary and `@types/bun`, which move together. Bun is the package manager, test runner,
bundler, CLI compiler and the runtime inside the CLI binary and the desktop app, so one pin changes all of
them. `bun-pty` is a separate package and not part of this.

## Where Bun is pinned

- **Root `package.json`**: `packageManager`, and `@types/bun` in `workspaces.catalog`. CI reads
  `packageManager` through `bun-version-file`; no workflow names a version.
- **`apps/desktop/electrobun.config.ts`**: `build.bun.version`, the runtime packaged in the desktop app.
  `buildConfig.test.ts` asserts it equals the root pin.
- **Text that names it**: `README.md`, `README.zh-CN.md`, `CONTRIBUTING.md`, `architecture.md`,
  `apps/desktop/SPEC.md`, and the manifest example in
  `apps/website/content/docs/build-an-extension/index.md`. Find the rest with
  `git grep -n '<old version>' -- ':!bun.lock' ':!packages/spec-graph/core/bench'`; the bench corpus is a
  frozen copy and stays.
- **Must stay**: the Electrobun pin. Its default Bun may differ from ours; desktop smoke is the gate then.

## Scope

- The GitHub release body only links the blog. Read `https://bun.com/blog/bun-vX.Y.Z` for every release in
  the range, the *breaking changes* and *smaller changes* sections in full.
- Search regressions reported since: `gh api -X GET search/issues -f q='repo:oven-sh/bun is:issue
  created:>=<release date> <version>'`.
- Grep the repo for each breaking change before the bump and write down the call sites. Recurring ones:
  `Bun.serve` / `Bun.build` / `bun build` defaults, `bun test` semantics, `fs.watch`, WebSocket close and
  `drain`, spawn, error codes and message texts, source-map layout, `process.version`.

## Bump

1. **Do not upgrade the user's own Bun.** Download the release for this machine into its own folder under
   `.thinkrail/context/_work/`, check it against the release's `SHASUMS256.txt`, and put it first on `PATH`.
   Scripts spawn `bun` by name, so `PATH` has to change; calling the binary by its path is not enough. Keep
   the old binary beside it for comparisons.
2. Change every pin above, then `bun install`. Expect only `@types/bun` and `bun-types` in the lockfile. A
   lockfile format change or a moved transitive package needs an explanation in the PR.
3. Confirm `bun install --frozen-lockfile` is a no-op and every `patchedDependencies` entry is still applied:
   `git apply --check --reverse` each patch against its installed package.

## Re-check

- Run each registry probe under both binaries. Linux entries run in `docker run oven/bun:<version>`; the
  image comes in both versions, so a macOS machine can check them.
- Windows entries cannot be probed from macOS or Linux. Read the source at the release tag and name the CI
  job that covers each one.
- `electrobun-compatibility.md` and `pi-compatibility.md` hold entries that also rest on Bun behavior (`git
  grep -n Bun -- '*-compatibility.md'`). Re-check those too.

## Recurring hazards

- **Baseline first.** Take the unit-test result, the CLI binary size and its time to `/health` on the old
  version before the bump. Without them a slow test or a larger binary cannot be judged.
- **Test and typecheck before adapting.** Run both on the new Bun with only the pins changed, with
  `TURBO_FORCE=true`: Turbo can otherwise replay the old version's pass. What fails then is Bun's change.
- **Fixtures that hold a process open.** Since 1.5.0 a top-level `await` that nothing can settle exits with
  code 13. A child that must stay alive needs a timer or a server.
- **Async assertions.** Since 1.5.0 an unawaited `.rejects` / `.resolves` checks nothing and passes. A green
  run does not show it; search the syntax tree, because the chains span lines.
- **Size.** The CLI binary and the desktop app each contain a whole Bun. Compare both.
- **Bytecode and source maps.** `bun build --compile --bytecode` has crashed in past releases, and error
  reports depend on remapped frames. Only a booted artifact shows it.
- **CI images.** Runners, `oven-sh/setup-bun` and Hutch must be able to download the new version for every
  shipped target.

## Verification ladder

1. `bun run test`, compared with the baseline.
2. Fast gates: `bun run check:deps`, `check:boundaries`, `check:seams`, `check:spec-surface`,
   `check:compiler`, `bun run lint`, `bun run typecheck`.
3. All of `packages/server/src/watch` in the Linux image (it needs `git` installed), several times: the
   per-directory watchers run only there, and one test file alone misses the overlapping-workspace cases.
4. `bun run build:binary`, then `bun run smoke:binary`. Measure size and time to `/health`.
5. `bun run desktop:build`, then `bun run smoke:desktop`.
6. `bun run check:extension-packages` and `bun run check:pi-packages`.
7. `bun run e2e` once at the end, then the focused live specs `e2e/agent.live.spec.ts`,
   `e2e/queue.live.spec.ts` and `e2e/compaction.live.spec.ts` through `bun run e2e:full <files>`.
8. **Other platforms**: list Windows and Linux desktop checks under **Not verified** with the CI job that
   covers them.

## Release-notes material

- Download and installed size of the CLI binary and the desktop app, before → after.
- Startup and idle CPU or memory changes that were measured here, not quoted from Bun's post.
- Fixes and security updates users benefit from, trusted-root changes included.
- The Bun version contributors now need.
