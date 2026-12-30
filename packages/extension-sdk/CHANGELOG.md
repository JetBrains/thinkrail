# @thinkrail/extension-sdk

## 1.1.2

### Patch Changes

- [#1856](https://github.com/thinkrail/thinkrail/pull/1856) [`cd9be56`](https://github.com/thinkrail/thinkrail/commit/cd9be56fc31fe50b39382805be312c61faac624c) Thanks [@Mark-Life](https://github.com/Mark-Life)! - The source repository moved to https://github.com/thinkrail/thinkrail. The package's repository and issue
  links now point there.

## 1.1.1

### Patch Changes

- [#1686](https://github.com/JetBrains/thinkrail/pull/1686) [`ed9e998`](https://github.com/JetBrains/thinkrail/commit/ed9e99801d5a99936010a7d51885fdbd9dce6c47) Thanks [@danyaberezun](https://github.com/danyaberezun)! - `theme.css` maps ThinkRail's density layout roles, so a web half can size rows with the same utilities the
  app uses — `h-`/`min-h-menu-row`, `min-h-panel-two-line-row`, `min-h-activity-row`, `min-h-settings-list-row`,
  `py-settings-row-inset`, `gap-panel-section` and `mt-`/`pt-settings-group` — and follow the user's
  Settings → Appearance → Density choice. Every layout-role mapping now falls back to the role's default
  size, so a web half that uses a role still renders at ThinkRail's default density on a host that predates it.
- [#1693](https://github.com/JetBrains/thinkrail/pull/1693) [`5510a2d`](https://github.com/JetBrains/thinkrail/commit/5510a2de7ef6eb0f1b962f12bc3f4ee8cd066343) Thanks [@danyaberezun](https://github.com/danyaberezun)! - `theme.css` follows ThinkRail's one-line topbar: `h-topbar-row` falls back to 33px (a 32px row plus its
  hairline) instead of 40px.
- [#1749](https://github.com/JetBrains/thinkrail/pull/1749) [`5727abb`](https://github.com/JetBrains/thinkrail/commit/5727abb16e128bde099900a6422f40922e56963b) Thanks [@rsolmano](https://github.com/rsolmano)! - The SDK and Palette sample now target extension API 1.1. Tool cards receive the host's current translator as `props.t`. API 1.1 also adds shell contributions, shared UI and resource rendering, extension queries with opt-in history, artifact publishing and supersession of direct pi dependencies. Hosts still load 1.0 extensions under their original rules.

## 1.0.0

### Major Changes

- [#1452](https://github.com/thinkrail/thinkrail/pull/1452) [`a3f0117`](https://github.com/thinkrail/thinkrail/commit/a3f01173a2f415db06cf35abe9ebdbea02633fb8) Thanks [@rsolmano](https://github.com/rsolmano)! - First release of the ThinkRail extension SDK, carrying extension API 1.0. Its major.minor is the API
  version, so an extension keeps it in `devDependencies` as `~1.0.0`. It provides the `ServerExtension`
  contract that a server half's default export `satisfies` through a type-only import (and the
  `defineServerExtension` helper), `defineWebExtension({ name, toolRenderers })`; type declarations for the
  modules ThinkRail shares with a web half (`react`, `react/jsx-runtime`, `react-dom`,
  `@thinkrail/extension-sdk/web`, `/resources`, `/ui/button`, `/ui/theme`, `/ui/utils`) and the manifest of
  the exact names each one exports; and `thinkrail-extension build`, which bundles a web half onto the
  app's React and builds its prefixed stylesheet. Ships with the Palette sample extension,
  `@thinkrail/example-extension-palette`.
