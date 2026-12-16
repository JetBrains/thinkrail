import {
	RiBold as Bold,
	RiBracesLine as CodeBlock,
	RiCodeSSlashLine as InlineCode,
	RiItalic as Italic,
	RiLink as Link,
	RiStrikethrough as Strikethrough,
} from "@remixicon/react";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { type ButtonIcon, IconButton } from "@thinkrail/ui/button";
import { Toolbar } from "@thinkrail/ui/toolbar";
import { cn } from "@thinkrail/ui/utils";
import type { Ref } from "react";
import type { ComposerFormat, ComposerFormatState } from "./composerFormat";

interface FormatControl {
	format: ComposerFormat;
	icon: ButtonIcon;
	label: MessageKey;
	command?: string;
}

const GROUPS: readonly (readonly FormatControl[])[] = [
	[
		{ format: "strong", icon: Bold, label: "chat.composer.format.bold", command: "composer.bold" },
		{
			format: "em",
			icon: Italic,
			label: "chat.composer.format.italic",
			command: "composer.italic",
		},
		{
			format: "strike",
			icon: Strikethrough,
			label: "chat.composer.format.strikethrough",
			command: "composer.strikethrough",
		},
		{ format: "link", icon: Link, label: "chat.composer.format.link", command: "composer.link" },
	],
	[
		{
			format: "code",
			icon: InlineCode,
			label: "chat.composer.format.code",
			command: "composer.inlineCode",
		},
		{ format: "codeBlock", icon: CodeBlock, label: "chat.composer.format.codeBlock" },
	],
];

export function ComposerFormatBar({
	ref,
	state,
	onFormat,
	caps,
	aria,
	className,
}: {
	ref?: Ref<HTMLDivElement> | undefined;
	state: ComposerFormatState;
	onFormat: (format: ComposerFormat) => void;
	caps: (command: string) => readonly string[];
	aria: (command: string) => string | undefined;
	className?: string;
}) {
	const t = useT();
	return (
		<Toolbar
			ref={ref}
			data-testid="composer-format-bar"
			aria-label={t("chat.composer.format.label")}
			onMouseDown={(event) => event.preventDefault()}
			className={cn(
				"flex max-w-[calc(100%-24px)] items-center gap-2 overflow-x-auto rounded-md border border-border-default bg-container-elevated-bg p-2 shadow-[var(--shadow-md)]",
				className,
			)}
		>
			{GROUPS.map((group, index) => (
				<span
					key={group[0]?.format}
					className={cn(
						"flex shrink-0 items-center gap-2",
						index > 0 && "border-border-default border-l pl-2",
					)}
				>
					{group.map(({ format, icon, label, command }) => {
						const pressed = state.pressed.includes(format);
						return (
							<IconButton
								key={format}
								icon={icon}
								label={t(label)}
								data-testid={`composer-format-${format}`}
								disabled={state.disabled.includes(format)}
								{...(format === "codeBlock" ? {} : { "aria-pressed": pressed })}
								selected={pressed}
								tooltipShortcut={command ? caps(command) : undefined}
								aria-keyshortcuts={command ? aria(command) : undefined}
								onClick={() => onFormat(format)}
							/>
						);
					})}
				</span>
			))}
		</Toolbar>
	);
}
