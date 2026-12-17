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
import { DOCKED_TOOLBAR, TOOLBAR_DIVIDER, TOOLBAR_GROUP } from "./composerGeometry";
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
	disabled,
	onAction,
	className,
}: {
	focus: ComposerTableFocus;
	disabled: boolean;
	onAction: (action: ComposerTableAction) => void;
	className?: string;
}) {
	const t = useT();
	const label = t("chat.composer.table.label");
	return (
		<Toolbar
			data-testid="composer-table-bar"
			aria-label={label}
			onMouseDown={(event) => event.preventDefault()}
			className={cn(DOCKED_TOOLBAR, "@max-md:gap-x-8", className)}
		>
			<span aria-hidden className="px-4 text-text-muted tr-text-metadata @max-md:hidden">
				{label}
			</span>
			{GROUPS.map((group, index) => (
				<span
					key={group[0]?.action}
					className={cn(
						TOOLBAR_GROUP,
						index > 0 && cn(TOOLBAR_DIVIDER, "@max-md:border-l-0 @max-md:pl-0"),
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
								disabled={disabled || !tableActionAvailable(focus, action)}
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
