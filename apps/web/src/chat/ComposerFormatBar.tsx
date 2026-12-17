import {
	RiAddLine as Add,
	RiBold as Bold,
	RiListUnordered as BulletList,
	RiArrowDownSLine as ChevronDown,
	RiBracesLine as CodeBlock,
	RiFormula as Formula,
	RiCodeSSlashLine as InlineCode,
	RiItalic as Italic,
	RiLink as Link,
	RiListOrdered as OrderedList,
	RiStrikethrough as Strikethrough,
	RiTable2 as Table,
	RiListCheck3 as TaskList,
} from "@remixicon/react";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { Button, type ButtonIcon, IconButton, withIconClass } from "@thinkrail/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { Toolbar } from "@thinkrail/ui/toolbar";
import { cn } from "@thinkrail/ui/utils";
import { useState } from "react";
import type { ComposerFormat, ComposerFormatState } from "./composerFormat";
import {
	DOCKED_TOOLBAR,
	ICON_COMPACT,
	TOOLBAR_DIVIDER,
	TOOLBAR_GROUP,
	WIDE_ONLY,
} from "./composerGeometry";
import type { ComposerInsert } from "./composerInsert";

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

const INSERTS: readonly {
	kind: ComposerInsert;
	icon: ButtonIcon;
	label: MessageKey;
	hint?: MessageKey;
}[] = [
	{ kind: "bulletList", icon: BulletList, label: "chat.composer.insert.bulletList" },
	{ kind: "orderedList", icon: OrderedList, label: "chat.composer.insert.orderedList" },
	{ kind: "taskList", icon: TaskList, label: "chat.composer.insert.taskList" },
	{
		kind: "table",
		icon: Table,
		label: "chat.composer.insert.table",
		hint: "chat.composer.insert.tableHint",
	},
	{
		kind: "formula",
		icon: Formula,
		label: "chat.composer.insert.formula",
		hint: "chat.composer.insert.formulaHint",
	},
];

const WIDE_CHEVRON = withIconClass(ChevronDown, WIDE_ONLY);
const DIVIDED = cn(TOOLBAR_GROUP, TOOLBAR_DIVIDER, "@max-xs:border-l-0 @max-xs:pl-0");

export interface ComposerInsertProps {
	disabled: boolean;
	unavailable: () => readonly ComposerInsert[];
	onInsert: (kind: ComposerInsert) => void;
	onMenuFocus: () => void;
	onMenuClose: () => void;
}

function InsertMenu({
	disabled,
	unavailable,
	onInsert,
	onMenuFocus,
	onMenuClose,
}: ComposerInsertProps) {
	const t = useT();
	const [refused, setRefused] = useState<readonly ComposerInsert[]>([]);
	return (
		<DropdownMenu
			onOpenChange={(open) => {
				if (open) setRefused(unavailable());
			}}
		>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="m"
					iconLeft={Add}
					iconRight={WIDE_CHEVRON}
					data-testid="composer-insert"
					aria-label={t("chat.composer.insert.label")}
					tooltip={t("chat.composer.insert.label")}
					disabled={disabled}
					className={ICON_COMPACT}
				>
					<span className={WIDE_ONLY}>{t("chat.composer.insert.label")}</span>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				data-testid="composer-insert-menu"
				onFocus={onMenuFocus}
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					onMenuClose();
				}}
			>
				{INSERTS.map(({ kind, icon: Icon, label, hint }) => (
					<DropdownMenuItem
						key={kind}
						data-testid={`composer-insert-${kind}`}
						disabled={refused.includes(kind)}
						onSelect={() => onInsert(kind)}
					>
						<Icon aria-hidden />
						<span>
							{t(label)}
							{hint ? (
								<>
									{" "}
									<span className="text-text-muted">{t(hint)}</span>
								</>
							) : null}
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function ComposerFormatBar({
	state,
	disabled,
	onFormat,
	caps,
	aria,
	insert,
	className,
}: {
	state: ComposerFormatState;
	disabled: boolean;
	onFormat: (format: ComposerFormat) => void;
	caps: (command: string) => readonly string[];
	aria: (command: string) => string | undefined;
	insert: ComposerInsertProps;
	className?: string;
}) {
	const t = useT();
	return (
		<Toolbar
			data-testid="composer-format-bar"
			aria-label={t("chat.composer.format.label")}
			onMouseDown={(event) => event.preventDefault()}
			className={cn(DOCKED_TOOLBAR, "@max-xs:gap-x-8", className)}
		>
			{GROUPS.map((group, index) => (
				<span key={group[0]?.format} className={index > 0 ? DIVIDED : TOOLBAR_GROUP}>
					{group.map(({ format, icon, label, command }) => {
						const pressed = state.pressed.includes(format);
						return (
							<IconButton
								key={format}
								icon={icon}
								label={t(label)}
								data-testid={`composer-format-${format}`}
								disabled={disabled || state.disabled.includes(format)}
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
			<span className={DIVIDED}>
				<InsertMenu {...insert} disabled={disabled || insert.disabled} />
			</span>
		</Toolbar>
	);
}
