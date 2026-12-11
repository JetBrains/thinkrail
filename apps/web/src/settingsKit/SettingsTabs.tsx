import { cn } from "@thinkrail/ui/utils";
import { type ReactNode, useId } from "react";
import { choiceFocus, useSettingsChoice } from "./SettingsChoice";
import { SettingsSections } from "./SettingsPage";
import { SETTINGS_ROW_FOCUS, SETTINGS_ROW_INSET, useSettingsRowRoving } from "./settingsRowCursor";

export interface SettingsTab<T extends string> {
	id: T;
	label: string;
	count?: number | undefined;
	testId?: string;
}

export interface SettingsTabsProps<T extends string> {
	rowId: string;
	label: string;
	tabs: readonly SettingsTab<T>[];
	value: T;
	onSelect: (value: T) => void;
	testId?: string;
	children: ReactNode;
}

function tabClass(selected: boolean): string {
	return cn(
		"-mb-px flex items-center gap-6 border-b-2 px-12 py-8 tr-text-ui transition-colors focus-visible:focus-ring-inset",
		selected
			? "border-primary text-text-default"
			: "border-transparent text-text-muted hover:text-text-default",
	);
}

export function SettingsTabs<T extends string>({
	rowId,
	label,
	tabs,
	value,
	onSelect,
	testId,
	children,
}: SettingsTabsProps<T>) {
	const baseId = useId();
	const { tabIndex, ref } = useSettingsRowRoving(rowId);
	const choice = useSettingsChoice<T, HTMLElement>({
		label,
		options: tabs,
		value,
		onSelect,
		itemRole: "tab",
	});
	const focusId = choiceFocus(tabs, value, null);
	const tabId = (id: T) => `${baseId}-tab-${id}`;
	const panelId = `${baseId}-panel`;
	return (
		<div className="flex flex-col gap-16">
			<div
				ref={ref}
				data-setting-row={rowId}
				tabIndex={tabIndex}
				className={cn("rounded-sm", SETTINGS_ROW_INSET, SETTINGS_ROW_FOCUS)}
			>
				<div
					role="tablist"
					aria-label={label}
					aria-orientation="horizontal"
					data-testid={testId}
					className="flex gap-4 border-border-muted border-b has-[:focus-visible]:focus-ring-editing"
					onKeyDown={choice.onKeyDown}
				>
					{tabs.map((tab) => {
						const selected = tab.id === value;
						return (
							<button
								key={tab.id}
								id={tabId(tab.id)}
								type="button"
								role="tab"
								aria-selected={selected}
								aria-controls={panelId}
								tabIndex={tab.id === focusId ? 0 : -1}
								data-active={selected}
								data-testid={tab.testId}
								className={tabClass(selected)}
								onClick={() => choice.onApply(tab.id)}
							>
								{tab.label}
								{tab.count === undefined ? null : (
									<span className="rounded-full bg-control-bg px-6 text-text-muted tr-text-label-pill">
										{tab.count}
									</span>
								)}
							</button>
						);
					})}
				</div>
			</div>
			<div role="tabpanel" id={panelId} aria-labelledby={tabId(value)}>
				<SettingsSections>{children}</SettingsSections>
			</div>
		</div>
	);
}
