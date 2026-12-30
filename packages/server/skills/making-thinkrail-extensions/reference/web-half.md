# The web half

`web/index.tsx` default-exports a `defineWebExtension` descriptor. `thinkrail-extension build` bundles it
into one ESM file (`dist/web.js`) and its styles into `dist/web.css`; the app loads both when the
extension is installed. A card is drawn for a tool call whose tool name is a key of `toolRenderers` —
the tool may come from this extension's server half, another extension, a pi package or an MCP server
(MCP tools are named `mcp__<server>__<tool>`).

```tsx
export default defineWebExtension({
	name: "thinkrail-ext-<slug>",          // the package name
	toolRenderers: {
		my_tool: {
			renderer: MyCard,               // (props: ToolRenderProps) => ReactNode
			options: {
				summary: (props) => "one line for the collapsed row",
				prominence: "primary",      // "primary" = a card; "routine" = a row in the activity group
				defaultExpanded: true,
				chrome: "card",             // or "bare": no frame around the card
				interactive: false,         // true for an interactive tool
			},
		},
	},
});
```

`ToolRenderProps`: `toolCallId`, `toolName`, `args` (the call's arguments), `result` (`undefined` while
running, else `{ content, details }` — read your own `details`), `status` (`"running" | "done" |
"error"`), `streaming`, `workspaceRoot?`, `onOpenFile?(path)`, `interaction?` (interactive tools).
Always handle the running and error states. A card that throws falls back to the default row.

From API 1.1, every renderer also gets `t` on `ToolRenderProps`. It is the same translator passed to
`summary(props, t)`. The prop is optional in the type for compatibility. Call `props.t?.(key)` during
render so language changes and user overrides update the card. Only use it for existing ThinkRail
messages: host keys can change, and extensions cannot register their own translation catalogs.
Supply your own text for extension-specific labels. In API 1.0, only `summary` receives the
translator, as its second argument.

## Shell UI (manifest API 1.1)

Only `name` is required. For older manifests the host requires `toolRenderers` and ignores extra web fields.
Use existing host message keys for `title`, `description` and shell labels, not literal text. A bad
contribution can prevent the whole web half loading.

- Prefix `commands` and `shortcuts` IDs and command scopes with the package name and a dot. Use
  unique IDs. Commands declare default `chords`; shortcuts document `keys` your UI handles.
  Subscribe to global commands with `globalOverlay`'s `onCommand` and unsubscribe on unmount.
- `panels` maps local IDs to `{ title, icon, scopes, load }`. Use `project` or `session` scopes,
  `load: () => import("./Panel")` for a default `PanelProps` component, and `rail` or `chatAction`
  for entry points. `rail.command` must be one of your unscoped commands.
- From the panel, `host.query("rows.list", params, signal)` calls your server half (server-half.md).
  Aborting that signal only cancels the local wait. Use `host.renderToolCall` for recorded calls.

## What a web half may import

Shared at runtime, never bundled. Check your SDK's `shared-modules.json` for exact names:

- `react`, `react/jsx-runtime`, `react-dom` — the stable React 19 API (hooks, `memo`, `forwardRef`,
  `lazy`, `Suspense`, `createContext`, …; `createPortal`, `flushSync` from `react-dom`). No
  `unstable_*` names, no `react-dom/client` or `react-dom/server`;
- `@thinkrail/extension-sdk/web` — `defineWebExtension`, the types (`ToolRenderProps`, `ToolRenderer`,
  `ToolRegistrationOptions`, …) and the helpers `strArg(args, key)` (a string, `""` when missing),
  `numArg(args, key)` (a number or `null`) and `resultText(result)` (the result's text);
- `@thinkrail/extension-sdk/ui/button` (`Button`, `IconButton`, `withIconClass`),
  `@thinkrail/extension-sdk/ui/utils` (`cn`), `@thinkrail/extension-sdk/ui/theme` (`onThemeSwap`);
- `@thinkrail/extension-sdk/resources` — `ResourcePreview`, `FramedResourcePreview`,
  `useResourceScope`, `useOptionalResourceHost`; API 1.1 adds `HtmlViewportSwitch`, `outputFileIcon`,
  `outputFileLabel`, `MermaidView`, `Collapsible` and `ToolFileLink`. Use the host's Mermaid renderer;
- in API 1.1, `@thinkrail/extension-sdk/i18n` (`useT()`, `localeOf(t)`, types `Translator` and
  `MessageKey`) and more UI modules, including `…/ui/dialog`, `…/ui/textarea` and `…/ui/keyboard`.

Anything else (an icon set such as `@remixicon/react`, a chart library) is bundled into `dist/web.js`:
`npm install --omit=peer <pkg>` it first. Keep it small.

## Styles

- Write every Tailwind utility with the prefix passed to `--prefix`: `wordcount:flex`,
  `wordcount:gap-8`, `wordcount:text-text-muted`. Unprefixed utilities are not generated (and an
  unprefixed sheet would reorder the app's own utilities). The prefix also works with variants:
  `wordcount:hover:bg-control-bg-hovered`.
- The app's typography classes are used **without** a prefix: `tr-text-ui`, `tr-text-metadata`,
  `tr-text-caption`, `tr-text-emphasis`, `tr-heading-sm`, `tr-heading-md`, `tr-code-text`,
  `tr-code-text-small`.
- Use the app's colour tokens so light and dark themes work: text `text-text-default`, `text-text-muted`,
  `text-text-subtle`; surfaces `bg-sunken`, `bg-container-elevated-bg`, `bg-control-bg`; borders
  `border-border-default`, `border-border-muted`; status `text-feedback-error`, `bg-feedback-info-subtle`,
  `bg-feedback-success-subtle`, `bg-feedback-warning-subtle`; accent `bg-primary`, `text-primary`.
  Never raw hex colours or inline `style` colours.
- Spacing utilities are pixels (`p-8` = 8px); prefer 2, 4, 8, 12, 16, 24, 32. Radii: `rounded-sm`,
  `rounded-md`, `rounded-lg`.
- Your own CSS goes in a file passed with `--css <file>`, never imported from JavaScript.

## Rules the build enforces

- No React Compiler, no `react-dom/client` (the app owns the React root), no other `react` /
  `react-dom` subpath.
- No CSS imported from JavaScript.
- No `@thinkrail/ui`, `@thinkrail/extension-api` or other private ThinkRail packages; no
  `@thinkrail/extension-sdk/server` in the web half.

## Build errors

The build prints `thinkrail-extension: <problem> (imported by <file>)` and exits 1 (2 with the usage
printed for a mistyped command or option):

| Message starts with | Fix |
|---|---|
| `react-dom/client is owned by ThinkRail` | render through the card; no own root |
| `<file>.css: a web half cannot import CSS` | remove the import; pass `--css <file>` |
| `react/compiler-runtime is not shared` | build without the React Compiler |
| `@thinkrail/ui/… is private` | import the `@thinkrail/extension-sdk/ui/…` it names |
| `… belongs to the server half` | move that code to `server/` |
| `package.json has an invalid "thinkrail" manifest` | fix the listed manifest rule (SKILL.md § 4) |
| `"api" is "X", but this @thinkrail/extension-sdk builds extension API Y` | set `api` to Y (or install the SDK for X) |
| `--prefix is required` / `--prefix "…" is invalid` | pass `--prefix` with lowercase a–z only |
| `<pkg> cannot be resolved: install <name> in the extension, or remove the import.` | `npm install --omit=peer <name>` (or remove the import) and rebuild |
| `<module> is a Node built-in, which a web half cannot use` | move that code to `server/` or use a browser alternative |
| `the bundle still imports …` | install the named package or remove the import, and rebuild |
| `"web" (…) would overwrite …` / `… overlap, one inside the other` / `… outside the package` (exit 2) | point `web` / `styles` at files of their own under the package, such as `./dist/web.js` and `./dist/web.css`; nothing was written |

A built `dist/web.js` imports nothing: the build fails on any import it would leave in the bundle,
since the app could not resolve it.
