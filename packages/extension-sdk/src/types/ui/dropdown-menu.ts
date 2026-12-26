import * as ui from "@thinkrail/ui/dropdown-menu";
import type { ComponentProps, ComponentType } from "react";
import type {
	OverlayContentProps,
	OverlayPlacement,
	OverlayRootProps,
	OverlayTriggerProps,
} from "../overlay";

export type DropdownMenuItemProps = Omit<ComponentProps<"div">, "onSelect"> & {
	disabled?: boolean;
	/** `preventDefault()` keeps the menu open. */
	onSelect?: (event: Event) => void;
};

export const DropdownMenu: ComponentType<OverlayRootProps> = ui.DropdownMenu;
export const DropdownMenuTrigger: ComponentType<OverlayTriggerProps> = ui.DropdownMenuTrigger;
export const DropdownMenuContent: ComponentType<
	Omit<OverlayContentProps, "onOpenAutoFocus" | "dir"> & OverlayPlacement
> = ui.DropdownMenuContent;
export const DropdownMenuItem: ComponentType<DropdownMenuItemProps> = ui.DropdownMenuItem;
export const DropdownMenuRadioGroup: ComponentType<
	ComponentProps<"div"> & { value?: string; onValueChange?: (value: string) => void }
> = ui.DropdownMenuRadioGroup;
export const DropdownMenuRadioItem: ComponentType<DropdownMenuItemProps & { value: string }> =
	ui.DropdownMenuRadioItem;
export const DropdownMenuLabel: ComponentType<ComponentProps<"div">> = ui.DropdownMenuLabel;
export const DropdownMenuSeparator: ComponentType<ComponentProps<"div">> = ui.DropdownMenuSeparator;
