import * as ui from "@thinkrail/ui/dialog";
import type { ComponentProps, ComponentType } from "react";
import type { OverlayContentProps, OverlayRootProps } from "../overlay";

export type DialogSize =
	| "xs"
	| "sm"
	| "md"
	| "lg"
	| "xl"
	| "viewer"
	| "fit"
	| "fullscreen"
	| "settings"
	| "palette";

export const Dialog: ComponentType<OverlayRootProps> = ui.Dialog;
export const DialogContent: ComponentType<
	OverlayContentProps & { size?: DialogSize; hideClose?: boolean }
> = ui.DialogContent;
export const DialogHeader: ComponentType<ComponentProps<"div">> = ui.DialogHeader;
export const DialogFooter: ComponentType<ComponentProps<"div">> = ui.DialogFooter;
export const DialogTitle: ComponentType<ComponentProps<"h2">> = ui.DialogTitle;
export const DialogDescription: ComponentType<ComponentProps<"p">> = ui.DialogDescription;
