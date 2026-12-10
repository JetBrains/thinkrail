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
import type { MobileTabPress } from "./screens";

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

/** The bottom tab bar: Projects, Inbox (badged with what waits for the user), Settings. */
export function MobileTabBar({
	active,
	inboxCount,
	onPress,
}: {
	active: MobileTabPress;
	inboxCount: number;
	onPress: (tab: MobileTabPress) => void;
}) {
	const t = useT();
	return (
		<nav
			data-testid="mobile-tab-bar"
			aria-label={t("shell.mobile.tabs")}
			className="flex shrink-0 flex-col border-t border-border-default bg-container-header-bg"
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
								<span
									data-testid="mobile-inbox-count"
									className="absolute top-4 left-[calc(50%+var(--space-8))] inline-flex min-w-16 items-center justify-center rounded-full bg-primary px-2 tr-text-label-pill text-text-on-primary"
								>
									{inboxCount}
								</span>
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
