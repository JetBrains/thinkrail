import type * as React from "react";
import { Drawer as DrawerPrimitive } from "vaul";
import { keepOpenOnToast } from "./dialog";
import { isApplePlatform, yieldEscapeToIme } from "./keyboard";
import { cn } from "./utils";

/**
 * vaul fits the sheet above the on-screen keyboard only on iOS, where the page keeps its height. Elsewhere the page
 * shrinks and grows with the keyboard, and vaul would keep the shrunken height.
 */
function Drawer(props: React.ComponentProps<typeof DrawerPrimitive.Root>) {
	return <DrawerPrimitive.Root repositionInputs={isApplePlatform()} {...props} />;
}
const DrawerTrigger = DrawerPrimitive.Trigger;
const DrawerClose = DrawerPrimitive.Close;
const DrawerTitle = DrawerPrimitive.Title;
const DrawerDescription = DrawerPrimitive.Description;

function DrawerOverlay({
	className,
	...props
}: React.ComponentProps<typeof DrawerPrimitive.Overlay>) {
	return (
		<DrawerPrimitive.Overlay
			data-testid="drawer-overlay"
			data-modal-layer=""
			className={cn("fixed inset-0 z-50 bg-overlay", className)}
			{...props}
		/>
	);
}

function DrawerContent({
	className,
	children,
	onEscapeKeyDown,
	onInteractOutside,
	...props
}: React.ComponentProps<typeof DrawerPrimitive.Content>) {
	return (
		<DrawerPrimitive.Portal>
			<DrawerOverlay />
			<DrawerPrimitive.Content
				data-slot="drawer-content"
				className={cn(
					"fixed inset-x-0 bottom-0 z-50 flex max-h-[96dvh] flex-col rounded-t-lg border border-border-default border-b-0 bg-container-elevated-bg text-text-default shadow-[var(--shadow-lg)] outline-none",
					className,
				)}
				onEscapeKeyDown={yieldEscapeToIme(onEscapeKeyDown)}
				onInteractOutside={keepOpenOnToast(onInteractOutside)}
				{...props}
			>
				<DrawerPrimitive.Handle
					data-testid="drawer-handle"
					className="mx-auto my-8 h-4 w-40 shrink-0 rounded-full bg-border-default"
				/>
				{children}
			</DrawerPrimitive.Content>
		</DrawerPrimitive.Portal>
	);
}

export { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle, DrawerTrigger };
