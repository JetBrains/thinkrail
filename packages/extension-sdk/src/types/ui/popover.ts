import * as ui from "@thinkrail/ui/popover";
import type { ComponentProps, ComponentType } from "react";
import type {
	OverlayContentProps,
	OverlayPlacement,
	OverlayRootProps,
	OverlayTriggerProps,
} from "../overlay";

export const Popover: ComponentType<OverlayRootProps> = ui.Popover;
export const PopoverTrigger: ComponentType<OverlayTriggerProps> = ui.PopoverTrigger;
export const PopoverAnchor: ComponentType<ComponentProps<"div"> & { asChild?: boolean }> =
	ui.PopoverAnchor;
export const PopoverContent: ComponentType<
	OverlayContentProps & OverlayPlacement & { container?: HTMLElement | null | undefined }
> = ui.PopoverContent;
