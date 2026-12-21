import type { ButtonSize } from "@thinkrail/ui/button";

export const FOOTER_LINE = "h-28";

export const PICKER_MIN_WIDTH = 120;
export const PICKER_BUBBLE_WIDTH = 28;
export const PICKER_BUBBLE = "size-28 p-2";

export const ISLAND_OFFSTAGE = "invisible absolute top-0 left-0 max-w-full";
export const ISLAND_OFFSTAGE_XS =
	"@max-xs:invisible @max-xs:absolute @max-xs:top-0 @max-xs:left-0 @max-xs:max-w-full";

export const DOCKED_TOOLBAR = "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-4";
export const TOOLBAR_GROUP = "flex shrink-0 items-center gap-2";
export const TOOLBAR_DIVIDER = "border-border-default border-l pl-2";

export interface IslandGeometry {
	readonly model: string;
	readonly modelSize: number;
	readonly shell: string;
	readonly editor: string;
	readonly editorInset: string;
	readonly control: ButtonSize;
	readonly stop: string;
	readonly sendPill: string;
	readonly send: string;
}

export const ISLAND = {
	bottom: {
		model: "size-36 p-4",
		modelSize: 36,
		shell: "h-36 py-2 pl-12",
		editor: "h-28",
		editorInset: "py-4",
		control: "m",
		stop: "w-28 rounded-sm px-0",
		sendPill: "",
		send: "w-28",
	},
	header: {
		model: "size-24 p-2",
		modelSize: 24,
		shell: "h-24 py-0 pl-8",
		editor: "h-20",
		editorInset: "py-0",
		control: "s",
		stop: "h-20 w-20 rounded-sm px-0",
		sendPill: "h-20",
		send: "w-20",
	},
} as const satisfies Record<string, IslandGeometry>;

export const WIDE_ONLY = "@max-md:hidden";
export const SEND_COMPACT = "@max-md:w-28 @max-md:justify-center @max-md:px-0";
export const ICON_COMPACT = "@max-md:w-24 @max-md:px-0";

export const BUBBLE_SIZE = {
	island: "h-36 gap-4 px-12",
	header: "h-20 gap-4 px-8",
	footer: "h-24 gap-4 px-8",
} as const;
