import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { RiArrowRightSLine as ChevronRight } from "@remixicon/react";
import type * as React from "react";
import { menuContentClass, menuItemClass, menuSeparatorClass } from "./menu-styles";
import { cn } from "./utils";

const DropdownMenu = DropdownMenuPrimitive.Root;
const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
const DropdownMenuGroup = DropdownMenuPrimitive.Group;
const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;
const DropdownMenuSub = DropdownMenuPrimitive.Sub;

function DropdownMenuContent({
	className,
	sideOffset = 4,
	...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
	return (
		<DropdownMenuPrimitive.Portal>
			<DropdownMenuPrimitive.Content
				sideOffset={sideOffset}
				className={cn(
					menuContentClass,
					"max-h-[min(60vh,var(--radix-dropdown-menu-content-available-height))] min-w-[min(12rem,var(--radix-dropdown-menu-content-available-width))] max-w-[min(26rem,var(--radix-dropdown-menu-content-available-width))]",
					className,
				)}
				{...props}
			/>
		</DropdownMenuPrimitive.Portal>
	);
}

function DropdownMenuItem({
	className,
	...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item>) {
	return <DropdownMenuPrimitive.Item className={cn(menuItemClass, className)} {...props} />;
}

function DropdownMenuRadioItem({
	className,
	...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
	return <DropdownMenuPrimitive.RadioItem className={cn(menuItemClass, className)} {...props} />;
}

function DropdownMenuSubTrigger({
	className,
	children,
	...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger>) {
	return (
		<DropdownMenuPrimitive.SubTrigger
			className={cn(menuItemClass, "data-[state=open]:bg-control-bg-selected", className)}
			{...props}
		>
			{children}
			<ChevronRight className="ml-auto" />
		</DropdownMenuPrimitive.SubTrigger>
	);
}

function DropdownMenuSubContent({
	className,
	...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
	return (
		<DropdownMenuPrimitive.Portal>
			<DropdownMenuPrimitive.SubContent
				className={cn(
					"z-50 max-h-[min(60vh,var(--radix-dropdown-menu-content-available-height))] min-w-[min(12rem,var(--radix-dropdown-menu-content-available-width))] max-w-[min(26rem,var(--radix-dropdown-menu-content-available-width))] overflow-y-auto overflow-x-hidden rounded-md border border-border-default bg-container-elevated-bg p-4 text-text-default shadow-[var(--shadow-md)]",
					className,
				)}
				{...props}
			/>
		</DropdownMenuPrimitive.Portal>
	);
}

function DropdownMenuLabel({
	className,
	...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label>) {
	return (
		<DropdownMenuPrimitive.Label
			className={cn(
				"flex min-h-menu-row items-center px-8 tr-text-eyebrow text-text-muted",
				className,
			)}
			{...props}
		/>
	);
}

function DropdownMenuSeparator({
	className,
	...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
	return (
		<DropdownMenuPrimitive.Separator className={cn(menuSeparatorClass, className)} {...props} />
	);
}

export {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
};
