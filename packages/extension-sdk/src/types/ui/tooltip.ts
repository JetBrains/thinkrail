import * as ui from "@thinkrail/ui/tooltip";
import type { ComponentType, ReactNode } from "react";
import type { OverlayAlign, OverlaySide } from "../overlay";

export const IconTooltip: ComponentType<{
	label: ReactNode;
	shortcut?: readonly string[] | undefined;
	side?: OverlaySide | undefined;
	align?: OverlayAlign | undefined;
	/** Wrap a trigger that cannot take a ref or pointer events, such as a disabled button. */
	wrapTrigger?: boolean;
	/** Never takes the pointer: a click lands on what the tooltip covers. */
	passThrough?: boolean;
	children: ReactNode;
}> = ui.IconTooltip;
