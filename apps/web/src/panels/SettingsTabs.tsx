import { RiArrowRightSLine } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { useLocalKeys } from "@thinkrail/ui/local-keys";
import { cn } from "@thinkrail/ui/utils";
import { Fragment, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { LOCAL_KEY_DEFAULTS } from "@/keybindings";
import { navAction, navIndex } from "@/settingsKit";
import { SettingsSection } from "@/store";
import { badgedName } from "../components/CountBadge";
import { WaitingCount } from "../components/WaitingCount";
import type { ActionBadge } from "../lib";
import type { SettingsNavGroup } from "./settingsNav";

export const SETTINGS_PANEL_ID = "settings-panel";

export const settingsTabId = (section: SettingsSection) => `settings-tab-${section}`;

export function settingsTabOrder(groups: readonly SettingsNavGroup[]): SettingsSection[] {
	return [
		...groups.flatMap((group) => group.sections.map((section) => section.id)),
		SettingsSection.Feedback,
	];
}

export interface SettingsTabsProps {
	readonly groups: readonly SettingsNavGroup[];
	readonly selected: SettingsSection;
	readonly searching: boolean;
	/** Who waits for access, on the People & devices tab. */
	readonly peopleBadge?: ActionBadge | undefined;
	/** The phone sheet's index: one tall row per section, in groups, instead of the dialog's rail. */
	readonly list?: boolean;
	readonly onSelect: (section: SettingsSection) => void;
	readonly onEnter: () => void;
	readonly onSearch: () => void;
	readonly ref?: Ref<HTMLDivElement>;
}

const TAB =
	"flex min-h-menu-row shrink-0 items-center gap-4 rounded-sm px-8 text-left tr-text-ui transition-colors focus-visible:focus-ring-inset md:w-full";
const LIST_TAB = "min-h-44 w-full gap-12 px-12";

export function SettingsTabs({
	groups,
	selected,
	searching,
	peopleBadge,
	list = false,
	onSelect,
	onEnter,
	onSearch,
	ref,
}: SettingsTabsProps) {
	const t = useT();
	const keys = useLocalKeys("settings.nav", LOCAL_KEY_DEFAULTS["settings.nav"]);
	const order = settingsTabOrder(groups);

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.defaultPrevented) return;
		if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "tab")
			return;
		const action = navAction(event.nativeEvent, keys.match(event.nativeEvent));
		if (action === null) return;
		event.preventDefault();
		if (action.kind === "search") return onSearch();
		const { id } = event.target;
		const from = list ? order.find((section) => settingsTabId(section) === id) : selected;
		if (from === undefined) return;
		if (action.kind === "enter") return list ? onSelect(from) : onEnter();
		const index = navIndex(action, order.indexOf(from), order.length);
		const next = index === null ? undefined : order[index];
		if (next === undefined) return;
		if (!list) onSelect(next);
		event.currentTarget.querySelector<HTMLElement>(`#${settingsTabId(next)}`)?.focus();
	};

	const tab = (
		id: SettingsSection,
		content: ReactNode,
		{ feedback = false, name }: { feedback?: boolean; name?: string | undefined } = {},
	) => {
		const active = id === selected;
		return (
			<button
				key={id}
				type="button"
				role="tab"
				id={settingsTabId(id)}
				aria-label={name}
				aria-selected={active}
				aria-controls={list ? undefined : SETTINGS_PANEL_ID}
				tabIndex={active ? 0 : -1}
				data-testid={`settings-nav-${id}`}
				data-active={active}
				onClick={() => onSelect(id)}
				className={cn(
					TAB,
					list && LIST_TAB,
					feedback && "text-primary",
					active && !searching && !list && "bg-primary-subtle text-primary",
					active && searching && !list && "bg-control-bg text-primary",
					!active && !feedback && "text-text-muted hover:text-text-default",
					!active && "hover:bg-control-bg-hovered",
					list && !feedback && "text-text-default",
				)}
			>
				{content}
			</button>
		);
	};

	return (
		<div
			ref={ref}
			role="tablist"
			aria-orientation="vertical"
			aria-label={t("settings.dialog.sectionsLabel")}
			data-key-scope="settings.nav"
			onKeyDown={onKeyDown}
			className={cn(
				"flex min-h-0 gap-4 overflow-x-auto px-8 pb-8 md:flex-1 md:flex-col md:gap-2 md:overflow-x-visible md:overflow-y-auto md:pb-12",
				list && "flex-1 flex-col gap-2 overflow-x-visible overflow-y-auto pb-12",
			)}
		>
			{groups.map((group) => (
				<Fragment key={group.label}>
					<div
						role="presentation"
						className={cn(
							"shrink-0 px-8 pt-12 pb-4 tr-text-label-pill text-text-subtle uppercase",
							list ? "px-12" : "hidden md:block",
						)}
					>
						{t(group.label)}
					</div>
					{group.sections.map(({ id, label, icon: Icon }) => {
						const badge = id === SettingsSection.People ? peopleBadge : undefined;
						return tab(
							id,
							<>
								<Icon aria-hidden className="size-14 shrink-0" />
								<span className="min-w-0 wrap-anywhere">{t(label)}</span>
								{badge ? (
									<WaitingCount
										count={badge.count}
										testId="settings-people-badge"
										className="ml-auto"
									/>
								) : null}
								{list ? (
									<RiArrowRightSLine
										aria-hidden
										className={cn("size-16 shrink-0 text-text-subtle", !badge && "ml-auto")}
									/>
								) : null}
							</>,
							{ name: badge && badgedName(t, t(label), badge) },
						);
					})}
				</Fragment>
			))}
			<div
				role="presentation"
				className={cn(
					"shrink-0 border-border-default border-t md:mt-auto md:mb-4",
					list ? "mt-8" : "hidden md:block",
				)}
			/>
			{tab(
				SettingsSection.Feedback,
				<span className="min-w-0 wrap-anywhere">{t("settings.dialog.feedbackCta")}</span>,
				{ feedback: true },
			)}
		</div>
	);
}
