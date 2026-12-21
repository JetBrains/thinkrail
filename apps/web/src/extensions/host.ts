import {
	EXTENSION_API_VERSION,
	EXTENSION_HOST_OBJECT,
	SHARED_MODULE_EXPORTS,
	type SharedSpecifier,
} from "@thinkrail/extension-api/installed";
import * as extensionApiWeb from "@thinkrail/extension-api/web";
import * as I18N from "@thinkrail/locales/react";
import * as resourceRenderers from "@thinkrail/resource-renderers";
import * as UiAttentionLine from "@thinkrail/ui/attention-line";
import * as uiButton from "@thinkrail/ui/button";
import * as UiDialog from "@thinkrail/ui/dialog";
import * as UiDiffStatBadge from "@thinkrail/ui/diff-stat-badge";
import * as UiDropdownMenu from "@thinkrail/ui/dropdown-menu";
import * as UiFocus from "@thinkrail/ui/focus";
import * as UiFonts from "@thinkrail/ui/fonts";
import * as UiInput from "@thinkrail/ui/input";
import * as UiKeyboard from "@thinkrail/ui/keyboard";
import * as UiKeycaps from "@thinkrail/ui/keycaps";
import * as UiLocalKeys from "@thinkrail/ui/local-keys";
import * as UiPopover from "@thinkrail/ui/popover";
import * as UiResizable from "@thinkrail/ui/resizable";
import * as UiSkeleton from "@thinkrail/ui/skeleton";
import * as UiTextarea from "@thinkrail/ui/textarea";
import * as uiTheme from "@thinkrail/ui/theme";
import * as UiToggleSegment from "@thinkrail/ui/toggle-segment";
import * as UiToolbar from "@thinkrail/ui/toolbar";
import * as UiTooltip from "@thinkrail/ui/tooltip";
import * as uiUtils from "@thinkrail/ui/utils";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as ReactDOM from "react-dom";

export interface ExtensionHost {
	readonly api: string;
	readonly modules: Readonly<Record<SharedSpecifier, object>>;
}

declare global {
	var __thinkrailExtensionHost: ExtensionHost | undefined;
}

function allowed<M extends object, K extends keyof M & string>(
	module: M,
	names: readonly K[],
): Readonly<Partial<Pick<M, K>>> {
	const picked: Partial<Pick<M, K>> = {};
	for (const name of names) picked[name] = module[name];
	return Object.freeze(picked);
}

export function installExtensionHost(): ExtensionHost {
	const exports = SHARED_MODULE_EXPORTS;
	const modules: Record<SharedSpecifier, object> = {
		react: allowed(React, exports.react),
		"react/jsx-runtime": allowed(jsxRuntime, exports["react/jsx-runtime"]),
		"react-dom": allowed(ReactDOM, exports["react-dom"]),
		"@thinkrail/extension-sdk/web": allowed(
			extensionApiWeb,
			exports["@thinkrail/extension-sdk/web"],
		),
		"@thinkrail/extension-sdk/resources": allowed(
			{ ...resourceRenderers, useOptionalResourceHost: resourceRenderers.useExtensionResourceHost },
			exports["@thinkrail/extension-sdk/resources"],
		),
		"@thinkrail/extension-sdk/i18n": allowed(I18N, exports["@thinkrail/extension-sdk/i18n"]),
		"@thinkrail/extension-sdk/ui/button": allowed(
			uiButton,
			exports["@thinkrail/extension-sdk/ui/button"],
		),
		"@thinkrail/extension-sdk/ui/theme": allowed(
			uiTheme,
			exports["@thinkrail/extension-sdk/ui/theme"],
		),
		"@thinkrail/extension-sdk/ui/utils": allowed(
			uiUtils,
			exports["@thinkrail/extension-sdk/ui/utils"],
		),
		"@thinkrail/extension-sdk/ui/attention-line": allowed(
			UiAttentionLine,
			exports["@thinkrail/extension-sdk/ui/attention-line"],
		),
		"@thinkrail/extension-sdk/ui/dialog": allowed(
			UiDialog,
			exports["@thinkrail/extension-sdk/ui/dialog"],
		),
		"@thinkrail/extension-sdk/ui/diff-stat-badge": allowed(
			UiDiffStatBadge,
			exports["@thinkrail/extension-sdk/ui/diff-stat-badge"],
		),
		"@thinkrail/extension-sdk/ui/dropdown-menu": allowed(
			UiDropdownMenu,
			exports["@thinkrail/extension-sdk/ui/dropdown-menu"],
		),
		"@thinkrail/extension-sdk/ui/focus": allowed(
			UiFocus,
			exports["@thinkrail/extension-sdk/ui/focus"],
		),
		"@thinkrail/extension-sdk/ui/fonts": allowed(
			UiFonts,
			exports["@thinkrail/extension-sdk/ui/fonts"],
		),
		"@thinkrail/extension-sdk/ui/input": allowed(
			UiInput,
			exports["@thinkrail/extension-sdk/ui/input"],
		),
		"@thinkrail/extension-sdk/ui/keyboard": allowed(
			UiKeyboard,
			exports["@thinkrail/extension-sdk/ui/keyboard"],
		),
		"@thinkrail/extension-sdk/ui/keycaps": allowed(
			UiKeycaps,
			exports["@thinkrail/extension-sdk/ui/keycaps"],
		),
		"@thinkrail/extension-sdk/ui/local-keys": allowed(
			UiLocalKeys,
			exports["@thinkrail/extension-sdk/ui/local-keys"],
		),
		"@thinkrail/extension-sdk/ui/popover": allowed(
			UiPopover,
			exports["@thinkrail/extension-sdk/ui/popover"],
		),
		"@thinkrail/extension-sdk/ui/resizable": allowed(
			UiResizable,
			exports["@thinkrail/extension-sdk/ui/resizable"],
		),
		"@thinkrail/extension-sdk/ui/skeleton": allowed(
			UiSkeleton,
			exports["@thinkrail/extension-sdk/ui/skeleton"],
		),
		"@thinkrail/extension-sdk/ui/textarea": allowed(
			UiTextarea,
			exports["@thinkrail/extension-sdk/ui/textarea"],
		),
		"@thinkrail/extension-sdk/ui/toggle-segment": allowed(
			UiToggleSegment,
			exports["@thinkrail/extension-sdk/ui/toggle-segment"],
		),
		"@thinkrail/extension-sdk/ui/toolbar": allowed(
			UiToolbar,
			exports["@thinkrail/extension-sdk/ui/toolbar"],
		),
		"@thinkrail/extension-sdk/ui/tooltip": allowed(
			UiTooltip,
			exports["@thinkrail/extension-sdk/ui/tooltip"],
		),
	};
	const host: ExtensionHost = Object.freeze({
		api: EXTENSION_API_VERSION,
		modules: Object.freeze(modules),
	});
	globalThis[EXTENSION_HOST_OBJECT] = host;
	return host;
}
