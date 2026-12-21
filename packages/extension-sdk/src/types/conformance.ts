import type { SharedExportName } from "@thinkrail/extension-api/installed";
import type * as AppServer from "@thinkrail/extension-api/server";
import type * as AppWeb from "@thinkrail/extension-api/web";
import type * as AppResources from "@thinkrail/resource-renderers";
import type * as Server from "../server";
import type * as I18N from "./i18n";
import type * as Resources from "./resources";
import type * as UiAttentionLine from "./ui/attention-line";
import type * as UiButton from "./ui/button";
import type * as UiDialog from "./ui/dialog";
import type * as UiDiffStatBadge from "./ui/diff-stat-badge";
import type * as UiDropdownMenu from "./ui/dropdown-menu";
import type * as UiFocus from "./ui/focus";
import type * as UiFonts from "./ui/fonts";
import type * as UiInput from "./ui/input";
import type * as UiKeyboard from "./ui/keyboard";
import type * as UiKeycaps from "./ui/keycaps";
import type * as UiLocalKeys from "./ui/local-keys";
import type * as UiPopover from "./ui/popover";
import type * as UiResizable from "./ui/resizable";
import type * as UiSkeleton from "./ui/skeleton";
import type * as UiTextarea from "./ui/textarea";
import type * as UiTheme from "./ui/theme";
import type * as UiToggleSegment from "./ui/toggle-segment";
import type * as UiToolbar from "./ui/toolbar";
import type * as UiTooltip from "./ui/tooltip";
import type * as UiUtils from "./ui/utils";
import type * as Web from "./web";

type Assignable<From, To> = [From] extends [To] ? true : false;
type Keys<T> = T extends unknown ? keyof T : never;
type SameKeys<A, B> = [Exclude<Keys<A>, Keys<B>> | Exclude<Keys<B>, Keys<A>>] extends [never]
	? true
	: false;
type Conforms<A, B> = [Assignable<A, B>, Assignable<B, A>, SameKeys<A, B>] extends [
	true,
	true,
	true,
]
	? true
	: false;
type Expect<T extends true> = T;
type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type ValueExports<M> = Extract<keyof M, string>;
type Sdk = "@thinkrail/extension-sdk";

export type ConformingServer = [
	Expect<Conforms<Server.ServerExtension, AppServer.ServerExtension>>,
	Expect<Conforms<Server.ExtensionSessionServices, AppServer.ExtensionSessionServices>>,
	Expect<Conforms<Server.ExtensionHostServices, AppServer.ExtensionHostServices>>,
	Expect<Conforms<Server.ExtensionHistory, AppServer.ExtensionHistory>>,
	Expect<Conforms<Server.WorkspaceFiles, AppServer.WorkspaceFiles>>,
	Expect<Conforms<Server.ExtensionBooleanSetting, AppServer.ExtensionBooleanSetting>>,
	Expect<Conforms<Server.InteractiveTool, AppServer.InteractiveTool>>,
	Expect<Conforms<Server.ArtifactTool, AppServer.ArtifactTool>>,
	Expect<Conforms<Server.ToolResponse, AppServer.ToolResponse>>,
];

export type ConformingResources = [
	Expect<Conforms<Resources.ResourcePreviewProps, AppResources.ResourcePreviewProps>>,
	Expect<Conforms<Resources.FramedResourcePreviewProps, AppResources.FramedResourcePreviewProps>>,
	Expect<Conforms<Resources.ResourcePreviewLayout, AppResources.ResourcePreviewLayout>>,
	Expect<Conforms<Resources.ResourceScope, AppResources.ResourceScope>>,
	Expect<
		Conforms<
			Resources.ResourceHost,
			Pick<AppResources.ResourceHost, "openFile" | "openComparison"> & {
				markdown: Resources.ResourceHost["markdown"];
			}
		>
	>,
	Expect<Assignable<AppResources.ResourceHost, Resources.ResourceHost>>,
	Expect<Assignable<typeof AppResources.ResourcePreview, typeof Resources.ResourcePreview>>,
	Expect<
		Assignable<typeof AppResources.FramedResourcePreview, typeof Resources.FramedResourcePreview>
	>,
	Expect<Assignable<typeof AppResources.useResourceScope, typeof Resources.useResourceScope>>,
	Expect<
		Assignable<
			typeof AppResources.useOptionalResourceHost,
			typeof Resources.useOptionalResourceHost
		>
	>,
];

export type AllowListedValues = [
	Expect<Equal<ValueExports<typeof Web>, SharedExportName<`${Sdk}/web`>>>,
	Expect<Equal<ValueExports<typeof Resources>, SharedExportName<`${Sdk}/resources`>>>,
	Expect<Equal<ValueExports<typeof UiButton>, SharedExportName<`${Sdk}/ui/button`>>>,
	Expect<Equal<ValueExports<typeof UiTheme>, SharedExportName<`${Sdk}/ui/theme`>>>,
	Expect<Equal<ValueExports<typeof UiUtils>, SharedExportName<`${Sdk}/ui/utils`>>>,
	Expect<Equal<ValueExports<typeof I18N>, SharedExportName<`${Sdk}/i18n`>>>,
	Expect<Equal<ValueExports<typeof UiAttentionLine>, SharedExportName<`${Sdk}/ui/attention-line`>>>,
	Expect<Equal<ValueExports<typeof UiDialog>, SharedExportName<`${Sdk}/ui/dialog`>>>,
	Expect<
		Equal<ValueExports<typeof UiDiffStatBadge>, SharedExportName<`${Sdk}/ui/diff-stat-badge`>>
	>,
	Expect<Equal<ValueExports<typeof UiDropdownMenu>, SharedExportName<`${Sdk}/ui/dropdown-menu`>>>,
	Expect<Equal<ValueExports<typeof UiFocus>, SharedExportName<`${Sdk}/ui/focus`>>>,
	Expect<Equal<ValueExports<typeof UiFonts>, SharedExportName<`${Sdk}/ui/fonts`>>>,
	Expect<Equal<ValueExports<typeof UiInput>, SharedExportName<`${Sdk}/ui/input`>>>,
	Expect<Equal<ValueExports<typeof UiKeyboard>, SharedExportName<`${Sdk}/ui/keyboard`>>>,
	Expect<Equal<ValueExports<typeof UiKeycaps>, SharedExportName<`${Sdk}/ui/keycaps`>>>,
	Expect<Equal<ValueExports<typeof UiLocalKeys>, SharedExportName<`${Sdk}/ui/local-keys`>>>,
	Expect<Equal<ValueExports<typeof UiPopover>, SharedExportName<`${Sdk}/ui/popover`>>>,
	Expect<Equal<ValueExports<typeof UiResizable>, SharedExportName<`${Sdk}/ui/resizable`>>>,
	Expect<Equal<ValueExports<typeof UiSkeleton>, SharedExportName<`${Sdk}/ui/skeleton`>>>,
	Expect<Equal<ValueExports<typeof UiTextarea>, SharedExportName<`${Sdk}/ui/textarea`>>>,
	Expect<Equal<ValueExports<typeof UiToggleSegment>, SharedExportName<`${Sdk}/ui/toggle-segment`>>>,
	Expect<Equal<ValueExports<typeof UiToolbar>, SharedExportName<`${Sdk}/ui/toolbar`>>>,
	Expect<Equal<ValueExports<typeof UiTooltip>, SharedExportName<`${Sdk}/ui/tooltip`>>>,
];

export type ConformingWeb = [
	Expect<Assignable<Web.WebExtension, AppWeb.WebExtension>>,
	Expect<Conforms<Web.ToolRegistrationOptions, AppWeb.ToolRegistrationOptions>>,
	Expect<Conforms<Web.ToolRenderProps, AppWeb.ToolRenderProps>>,
	Expect<Equal<keyof Web.WebExtension, keyof AppWeb.WebExtension>>,
	Expect<
		Assignable<
			typeof AppWeb.defineWebExtension<Web.WebExtension>,
			(e: Web.WebExtension) => Web.WebExtension
		>
	>,
];
