import type { ComponentProps, ReactNode } from "react";

export type OverlaySide = "top" | "right" | "bottom" | "left";

export type OverlayAlign = "start" | "center" | "end";

export interface OverlayRootProps {
	open?: boolean;
	defaultOpen?: boolean;
	onOpenChange?: (open: boolean) => void;
	modal?: boolean;
	children?: ReactNode;
}

export type OverlayTriggerProps = ComponentProps<"button"> & { asChild?: boolean };

/** `preventDefault()` in a handler keeps the layer open, or leaves the focus where it is. */
export type OverlayContentProps = ComponentProps<"div"> & {
	onOpenAutoFocus?: (event: Event) => void;
	onCloseAutoFocus?: (event: Event) => void;
	onEscapeKeyDown?: (event: KeyboardEvent) => void;
	onInteractOutside?: (event: Event) => void;
};

export interface OverlayPlacement {
	side?: OverlaySide;
	sideOffset?: number;
	align?: OverlayAlign;
}
