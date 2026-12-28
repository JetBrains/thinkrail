import {
	type RemixiconComponentType,
	RiFolder2Fill,
	RiFolder2Line,
	RiInboxFill,
	RiInboxLine,
	RiSettings3Fill,
	RiSettings3Line,
} from "@remixicon/react";
import type { MessageKey } from "@thinkrail/locales";
import { useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";
import { badgedName } from "../../components/CountBadge";
import { WaitingCount } from "../../components/WaitingCount";
import type { ActionBadge } from "../../lib";
import type { MobileTabPress } from "./screens";
import { KEYBOARD_UP_HIDDEN } from "./viewport";

const TABS: readonly {
	id: MobileTabPress;
	label: MessageKey;
	line: RemixiconComponentType;
	fill: RemixiconComponentType;
}[] = [
	{ id: "projects", label: "shell.mobile.tab.projects", line: RiFolder2Line, fill: RiFolder2Fill },
	{ id: "inbox", label: "shell.mobile.tab.inbox", line: RiInboxLine, fill: RiInboxFill },
	{
		id: "settings",
		label: "shell.mobile.tab.settings",
		line: RiSettings3Line,
		fill: RiSettings3Fill,
	},
];

const COUNT_PLACE = "absolute top-4 left-[calc(50%+var(--space-8))]";

/** The bottom tab bar: Projects, Inbox (badged with what waits for the user), Settings (with who waits for access). */
export function MobileTabBar({
	active,
	inboxCount,
	settingsBadge,
	onPress,
}: {
	active: MobileTabPress;
	inboxCount: number;
	settingsBadge: ActionBadge | undefined;
	onPress: (tab: MobileTabPress) => void;
}) {
	const t = useT();
	return (
		<nav
			data-testid="mobile-tab-bar"
			aria-label={t("shell.mobile.tabs")}
			className={cn(
				"flex shrink-0 flex-col border-t border-border-default bg-container-header-bg",
				KEYBOARD_UP_HIDDEN,
			)}
		>
			<div className="flex">
				<div aria-hidden className="w-safe-area-left shrink-0" />
				{TABS.map((tab) => {
					const selected = tab.id === active;
					const Icon = selected ? tab.fill : tab.line;
					return (
						<button
							key={tab.id}
							type="button"
							data-testid={`mobile-tab-${tab.id}`}
							aria-label={
								tab.id === "settings" ? badgedName(t, t(tab.label), settingsBadge) : undefined
							}
							aria-current={selected ? "page" : undefined}
							onClick={() => onPress(tab.id)}
							className={cn(
								"relative flex h-48 min-w-0 flex-1 flex-col items-center justify-center gap-2 focus-visible:focus-ring-inset",
								selected ? "text-primary" : "text-text-muted",
							)}
						>
							<Icon aria-hidden className="size-20" />
							<span className="tr-text-caption">{t(tab.label)}</span>
							{tab.id === "inbox" && inboxCount > 0 ? (
								<WaitingCount
									count={inboxCount}
									testId="mobile-inbox-count"
									className={COUNT_PLACE}
								/>
							) : null}
							{tab.id === "settings" && settingsBadge ? (
								<WaitingCount
									count={settingsBadge.count}
									testId="access-requests-badge"
									className={COUNT_PLACE}
								/>
							) : null}
						</button>
					);
				})}
				<div aria-hidden className="w-safe-area-right shrink-0" />
			</div>
			<div aria-hidden className="h-safe-area-bottom" />
		</nav>
	);
}
