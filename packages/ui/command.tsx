import { RiSearchLine as Search } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { Command as CommandPrimitive } from "cmdk";
import type * as React from "react";
import { cn } from "./utils";

export const COMMAND_PICKER =
	"min-h-[calc(var(--space-32)+1px+var(--space-8)+2*var(--menu-row-height))] flex-1 [&_[cmdk-list]]:min-h-0 [&_[cmdk-list]]:flex-1";

function Command({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive> & { label: string }) {
	return (
		<CommandPrimitive
			className={cn(
				"flex w-full flex-col overflow-hidden bg-container-elevated-bg text-text-default",
				className,
			)}
			{...props}
		/>
	);
}

function CommandInput({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Input>) {
	return (
		<div className="flex items-center gap-4 border-border-muted border-b px-8">
			<Search className="size-14 shrink-0 text-text-muted" />
			<CommandPrimitive.Input
				className={cn(
					"h-32 flex-1 bg-transparent tr-text-ui text-text-default outline-none placeholder:text-text-muted",
					className,
				)}
				{...props}
			/>
		</div>
	);
}

function CommandList({
	className,
	label,
	...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
	const t = useT();
	return (
		<CommandPrimitive.List
			className={cn("max-h-[320px] overflow-y-auto overflow-x-hidden p-4", className)}
			label={label ?? t("common.suggestions")}
			{...props}
		/>
	);
}

function CommandEmpty(props: React.ComponentProps<typeof CommandPrimitive.Empty>) {
	return (
		<CommandPrimitive.Empty className="py-12 text-center text-text-muted tr-text-ui" {...props} />
	);
}

function CommandGroup({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
	return (
		<CommandPrimitive.Group
			className={cn(
				"[&_[cmdk-group-heading]]:flex [&_[cmdk-group-heading]]:min-h-menu-row [&_[cmdk-group-heading]]:items-center [&_[cmdk-group-heading]]:px-8 [&_[cmdk-group-heading]]:text-text-muted",
				className,
			)}
			{...props}
		/>
	);
}

function CommandItem({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Item>) {
	return (
		<CommandPrimitive.Item
			data-row
			className={cn(
				"flex min-h-menu-row cursor-pointer items-center gap-4 rounded-sm px-8 tr-text-ui text-text-default outline-none data-[selected=true]:bg-control-bg-selected",
				className,
			)}
			{...props}
		/>
	);
}

function CommandSeparator({
	className,
	...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
	return (
		<CommandPrimitive.Separator className={cn("my-4 h-px bg-border-muted", className)} {...props} />
	);
}

export {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
};
