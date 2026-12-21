import type { SharedSpecifier } from "../src/shared";

export const SHARED_SOURCES: Record<SharedSpecifier, string> = {
	react: "react",
	"react/jsx-runtime": "react/jsx-runtime",
	"react-dom": "react-dom",
	"@thinkrail/extension-sdk/web": "@thinkrail/extension-api/web",
	"@thinkrail/extension-sdk/resources": "@thinkrail/resource-renderers",
	"@thinkrail/extension-sdk/ui/button": "@thinkrail/ui/button",
	"@thinkrail/extension-sdk/ui/theme": "@thinkrail/ui/theme",
	"@thinkrail/extension-sdk/ui/utils": "@thinkrail/ui/utils",
	"@thinkrail/extension-sdk/i18n": "@thinkrail/locales/react",
	"@thinkrail/extension-sdk/ui/attention-line": "@thinkrail/ui/attention-line",
	"@thinkrail/extension-sdk/ui/dialog": "@thinkrail/ui/dialog",
	"@thinkrail/extension-sdk/ui/diff-stat-badge": "@thinkrail/ui/diff-stat-badge",
	"@thinkrail/extension-sdk/ui/dropdown-menu": "@thinkrail/ui/dropdown-menu",
	"@thinkrail/extension-sdk/ui/focus": "@thinkrail/ui/focus",
	"@thinkrail/extension-sdk/ui/fonts": "@thinkrail/ui/fonts",
	"@thinkrail/extension-sdk/ui/input": "@thinkrail/ui/input",
	"@thinkrail/extension-sdk/ui/keyboard": "@thinkrail/ui/keyboard",
	"@thinkrail/extension-sdk/ui/keycaps": "@thinkrail/ui/keycaps",
	"@thinkrail/extension-sdk/ui/local-keys": "@thinkrail/ui/local-keys",
	"@thinkrail/extension-sdk/ui/popover": "@thinkrail/ui/popover",
	"@thinkrail/extension-sdk/ui/resizable": "@thinkrail/ui/resizable",
	"@thinkrail/extension-sdk/ui/skeleton": "@thinkrail/ui/skeleton",
	"@thinkrail/extension-sdk/ui/textarea": "@thinkrail/ui/textarea",
	"@thinkrail/extension-sdk/ui/toggle-segment": "@thinkrail/ui/toggle-segment",
	"@thinkrail/extension-sdk/ui/toolbar": "@thinkrail/ui/toolbar",
	"@thinkrail/extension-sdk/ui/tooltip": "@thinkrail/ui/tooltip",
};

export const WHOLE_PUBLIC_API_EXCEPT: Partial<Record<SharedSpecifier, readonly string[]>> = {
	react: [],
	"react/jsx-runtime": [],
	"react-dom": ["useFormState"],
};
