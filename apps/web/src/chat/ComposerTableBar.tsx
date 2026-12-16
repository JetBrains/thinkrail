import {
	RiAlignCenter as AlignCenter,
	RiAlignLeft as AlignLeft,
	RiAlignRight as AlignRight,
	RiInsertColumnLeft as ColumnLeft,
	RiInsertColumnRight as ColumnRight,
	RiDeleteColumn as DeleteColumn,
	RiDeleteRow as DeleteRow,
	RiInsertRowTop as RowAbove,
	RiInsertRowBottom as RowBelow,
} from "@remixicon/react";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { type ButtonIcon, IconButton } from "@thinkrail/ui/button";
import { Toolbar } from "@thinkrail/ui/toolbar";
import { cn } from "@thinkrail/ui/utils";
import {
	type ComposerTableAction,
	type ComposerTableFocus,
	tableActionAvailable,
} from "./composerTableEdit";

interface TableControl {
	action: ComposerTableAction;
	icon: ButtonIcon;
	label: MessageKey;
}

const GROUPS: readonly (readonly TableControl[])[] = [
	[
		{ action: "row-above", icon: RowAbove, label: "chat.composer.table.rowAbove" },
		{ action: "row-below", icon: RowBelow, label: "chat.composer.table.rowBelow" },
		{ action: "delete-row", icon: DeleteRow, label: "chat.composer.table.deleteRow" },
	],
	[
		{ action: "column-left", icon: ColumnLeft, label: "chat.composer.table.columnLeft" },
		{ action: "column-right", icon: ColumnRight, label: "chat.composer.table.columnRight" },
		{ action: "delete-column", icon: DeleteColumn, label: "chat.composer.table.deleteColumn" },
	],
	[
		{ action: "align-left", icon: AlignLeft, label: "chat.composer.table.alignLeft" },
		{ action: "align-center", icon: AlignCenter, label: "chat.composer.table.alignCenter" },
		{ action: "align-right", icon: AlignRight, label: "chat.composer.table.alignRight" },
	],
];

const ALIGNED: Partial<Record<ComposerTableAction, ComposerTableFocus["align"]>> = {
	"align-left": "left",
	"align-center": "center",
	"align-right": "right",
};

export function ComposerTableBar({
	focus,
	onAction,
	className,
}: {
	focus: ComposerTableFocus;
	onAction: (action: ComposerTableAction) => void;
	className?: string;
}) {
	const t = useT();
	return (
		<Toolbar
			data-testid="composer-table-bar"
			aria-label={t("chat.composer.table.label")}
			onMouseDown={(event) => event.preventDefault()}
			className={cn(
				"flex max-w-[calc(100%-24px)] items-center gap-2 overflow-x-auto rounded-md border border-border-default bg-container-elevated-bg p-2 shadow-[var(--shadow-md)]",
				className,
			)}
		>
			{GROUPS.map((group, index) => (
				<span
					key={group[0]?.action}
					className={cn(
						"flex shrink-0 items-center gap-2",
						index > 0 && "border-border-default border-l pl-2",
					)}
				>
					{group.map(({ action, icon, label }) => {
						const aligned = ALIGNED[action];
						return (
							<IconButton
								key={action}
								icon={icon}
								label={t(label)}
								data-testid={`composer-table-${action}`}
								disabled={!tableActionAvailable(focus, action)}
								{...(aligned ? { "aria-pressed": focus.align === aligned } : {})}
								selected={aligned !== undefined && focus.align === aligned}
								onClick={() => onAction(action)}
							/>
						);
					})}
				</span>
			))}
		</Toolbar>
	);
}
