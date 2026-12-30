# @thinkrail/extension-sdk

Build extensions for [ThinkRail](https://thinkrail.ai/), the agentic IDE built on pi. An extension
can have a server half, a web half, or both. Extension API **1.1** exposes the same descriptors
ThinkRail uses for its built-in extensions. Built-in names and contributions take precedence.

- `@thinkrail/extension-sdk/server` — `ServerExtension` for tools, skills, boolean settings and
  queries. Validate artifacts with `session.workspaceFiles.checkArtifacts` before returning their
  paths from an artifact tool's `published` callback.
- `@thinkrail/extension-sdk/web` — `defineWebExtension`, chat cards (`toolRenderers`), panels,
  commands, shortcuts and a global overlay. Only `name` is required. Switching off an extension
  removes its live contributions but keeps cards in past chats.
- `@thinkrail/extension-sdk/resources` — file and diff previews, `HtmlViewportSwitch`,
  `outputFileIcon`, `outputFileLabel`, host-rendered `MermaidView` and chat helpers.
- `@thinkrail/extension-sdk/ui/*` — shared controls such as `Button`, `Dialog` and `Textarea`
  from `…/ui/button`, `…/ui/dialog` and `…/ui/textarea`. The app supplies these modules and React 19.
- `@thinkrail/extension-sdk/i18n` — `useT()`, `localeOf(t)` and the types `Translator` and `MessageKey`.
  Use existing host messages for web descriptor labels. Call `props.t?.(key)` in a card or use
  `summary(props, t)` to follow language changes and overrides. Host keys can change; extensions
  cannot register translation catalogs.
- `thinkrail-extension build` — bundles the web half to one ESM file and builds its stylesheet
  against the app's theme.

See the [reference](https://thinkrail.ai/docs/extension-reference/) for descriptor fields and shared exports.

## The package

```json
{
	"name": "thinkrail-ext-weather",
	"keywords": ["thinkrail-extension"],
	"type": "module",
	"thinkrail": {
		"api": "1.1",
		"server": "./server/index.ts",
		"web": "./dist/web.js",
		"styles": "./dist/web.css",
		"title": "Weather"
	},
	"scripts": { "build": "thinkrail-extension build --prefix weather" },
	"peerDependencies": { "@earendil-works/pi-coding-agent": "*", "typebox": "*" },
	"devDependencies": { "@thinkrail/extension-sdk": "~1.1.0", "@types/react": "^19.3.0", "typescript": "^5.9.0" }
}
```

- Keep the SDK in `devDependencies`, using `~1.1.0`, never a caret range. The SDK's `major.minor`
  is the API it builds, and a later minor needs a host that supports it. A 1.1 host still loads
  1.0 packages: it ignores extra web fields and rejects new server hooks for those manifests.
  Update the SDK and manifest together and rebuild to use 1.1 features.
- `server` is TypeScript source, loaded by ThinkRail as pi loads extensions. Keep pi and typebox as
  peer dependencies: ThinkRail provides them.
- `web` and `styles` are what `thinkrail-extension build` writes. The web entry is `web/index.tsx`
  (or `--entry <file>`); its default export is a `defineWebExtension` descriptor.

Use a type-only SDK import for the server descriptor:

```ts
import type { ServerExtension } from "@thinkrail/extension-sdk/server";

export default {
	name: "thinkrail-ext-weather",
	extensions: [],
} satisfies ServerExtension;
```

The SDK and its bundler/CSS toolchain are needed only while developing and building the extension.
The existing `defineServerExtension` helper remains available; value-importing it requires the SDK
in runtime dependencies.

## Panel queries

A panel calls `host.query(method, params, signal)` on its own server half. Return a method table
from `queries(services)`; do I/O inside the methods. The panel signal cancels only the local wait.
Stop background work on `services.signal` when disabled, replaced or removed. Store extension data
in `services.dataDir`. Only a server descriptor declaring `history: true` receives the optional
read-only `services.history` for local sessions. Installation is consent to run code, not a sandbox.

`supersedesPackages` can suppress the session extensions of a vanilla pi package you depend on
directly in `dependencies`, only while your extension is enabled. It cannot replace a built-in.

## Building

```sh
npx thinkrail-extension build --prefix weather
```

- `--prefix` (recommended with `styles`): lowercase letters unique to the extension. Write every utility
  with it — `weather:p-8 weather:bg-feedback-info-subtle` — so the stylesheet never reorders the app's
  own utilities. The app's typography classes (`tr-text-ui`, …) are used as they are.
- Instead of `--prefix`, `--host-utilities` builds unprefixed native classes. ThinkRail adds the
  ones it lacks to its own stylesheet, in Tailwind's order. These rules are global. Use this for existing native sources, not new packages. It excludes `--css`.
  A self-contained vendor sheet imported as `*.css?inline` is available as text.
- `--css <file>` appends your own stylesheet; `--no-minify` keeps the output readable.
- The bundle fails to load outside ThinkRail or in a ThinkRail with a different API major, with an
  error saying so. `react-dom/client` and `react/compiler-runtime` are rejected: the app owns the React
  root, and the React Compiler is not supported in API 1.1.
- The bundle imports nothing: an import of a package that is not installed, or of a Node built-in the
  bundle uses, fails the build.
- Only the names in `@thinkrail/extension-sdk/shared-modules.json` exist. A named import of any other
  name (`import { unstable_batchedUpdates } from "react-dom"`) fails the build with the names that module
  does export; so does a namespace read such as `React.someName` in your own code (in a dependency it is a
  warning). A default import (`import React from "react"`) and a computed read (`React[name]`) are not
  checked: an unlisted name read through them is `undefined` at runtime.
- Bring your own components for anything outside the shared set. Do not import private
  `@thinkrail/*` packages.
- Exit codes: 0 on success (and for `--help`), 1 when the build fails, 2 on a usage error (an unknown
  command, option or argument, a missing option value, or a `web` / `styles` path that is also an
  input — the entry, `--css`, the `server` file or `package.json`). A failed build leaves the previous
  `dist/` files as they were.

Runs under Node ≥ 22.19 and Bun.
