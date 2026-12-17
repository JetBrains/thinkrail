import { RiArrowLeftSLine } from "@remixicon/react";
import { cn } from "@thinkrail/ui/utils";
import { Children, isValidElement, type ReactNode, useLayoutEffect, useRef } from "react";
import type { SettingsGroupAction } from "./SettingsGroup";
import { SETTING_ATTR } from "./settingsMarkup";
import { SETTINGS_ROW_FOCUS, SETTINGS_ROW_INSET, useSettingsRowRoving } from "./settingsRowCursor";
import { focusSettingRow } from "./settingsWalk";

export interface SettingsBack {
	label: string;
	onBack: () => void;
	/** The row focus returns to once the parent view renders: the row this view was opened from. */
	returnTo?: string | undefined;
}

export interface SettingsPageProps {
	title: string;
	description?: ReactNode;
	action?: SettingsGroupAction | undefined;
	back?: SettingsBack | undefined;
	testId?: string;
	children: ReactNode;
}

const BACK_ROW = "settings-back";

const contentOf = (element: HTMLElement) =>
	element.closest<HTMLElement>(`[${SETTING_ATTR.content}]`);

function SettingsBackRow({ label, onBack, returnTo }: SettingsBack) {
	const { tabIndex, ref } = useSettingsRowRoving(BACK_ROW);
	const own = useRef<HTMLButtonElement | null>(null);
	useLayoutEffect(() => {
		const element = own.current;
		const root = element ? contentOf(element) : null;
		if (element && root && !root.contains(element.ownerDocument.activeElement)) element.focus();
	}, []);
	return (
		<button
			ref={(element) => {
				own.current = element;
				return ref(element);
			}}
			type="button"
			tabIndex={tabIndex}
			data-setting-row={BACK_ROW}
			data-setting-back=""
			data-testid={BACK_ROW}
			className={cn(
				"flex items-center gap-4 self-start rounded-sm py-4 text-left text-text-muted tr-text-ui transition-colors hover:text-text-default",
				SETTINGS_ROW_INSET,
				SETTINGS_ROW_FOCUS,
			)}
			onClick={(event) => {
				const root = contentOf(event.currentTarget);
				onBack();
				if (root) requestAnimationFrame(() => focusSettingRow(root, returnTo ?? null));
			}}
		>
			<RiArrowLeftSLine aria-hidden className="size-16 shrink-0" />
			{label}
		</button>
	);
}

/** Groups separated by a rule, as a page's body and a tab panel lay them out. */
export function SettingsSections({ children }: { children: ReactNode }) {
	return (
		<div className="flex flex-col">
			{Children.toArray(children).map((child, index) => (
				<div
					key={isValidElement(child) && child.key !== null ? child.key : index}
					className="flex flex-col empty:hidden [:not(:empty)~&]:mt-settings-group [:not(:empty)~&]:border-border-muted [:not(:empty)~&]:border-t [:not(:empty)~&]:pt-settings-group"
				>
					{child}
				</div>
			))}
		</div>
	);
}

export function SettingsPage({
	title,
	description,
	action,
	back,
	testId,
	children,
}: SettingsPageProps) {
	return (
		<div data-testid={testId} className="flex flex-col gap-24">
			<div className="flex flex-col gap-8">
				{back ? <SettingsBackRow {...back} /> : null}
				<header className="flex items-start gap-12 pr-[2rem]">
					<div className="flex min-w-0 flex-1 flex-col gap-4">
						<h2 className="break-words tr-heading-sm text-text-default">{title}</h2>
						{description ? <p className="tr-text-metadata text-text-muted">{description}</p> : null}
					</div>
					{action ? (
						<div data-setting-row={action.rowId} className="flex shrink-0 items-center gap-8">
							{action.control}
						</div>
					) : null}
				</header>
			</div>
			<SettingsSections>{children}</SettingsSections>
		</div>
	);
}
