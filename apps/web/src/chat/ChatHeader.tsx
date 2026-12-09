import { RiArrowRightUpLine } from "@remixicon/react";
import type { SessionStats } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import type { ReactNode } from "react";
import { badgedName, CountBadge } from "../components/CountBadge";
import type { ActionBadge } from "../lib";
import { SessionStatsBar } from "./SessionStatsBar";
import { SkillsButton } from "./SkillsButton";

export interface ChatHeaderLink {
	readonly id: string;
	readonly label: string;
	readonly onOpen: () => void;
	readonly badge?: ActionBadge | undefined;
}

const NO_LINKS: readonly ChatHeaderLink[] = [];

function HeaderLink({ link }: { link: ChatHeaderLink }) {
	const t = useT();
	const { badge } = link;
	const name = badgedName(t, link.label, badge);
	return (
		<button
			type="button"
			data-testid="chat-header-link"
			data-action={link.id}
			aria-label={badge ? name : undefined}
			onClick={link.onOpen}
			className="group flex shrink-0 items-center gap-2 whitespace-nowrap rounded-sm text-primary tr-text-metadata focus-visible:focus-ring"
		>
			<span className="flex items-start">
				<span className="underline-offset-2 group-hover:underline">{link.label}</span>
				{badge ? (
					<IconTooltip label={name} wrapTrigger>
						<CountBadge
							badge={badge}
							testId="chat-header-link-badge"
							className="-translate-y-2 pl-2"
						/>
					</IconTooltip>
				) : null}
			</span>
			<RiArrowRightUpLine aria-hidden className="size-14 shrink-0" />
		</button>
	);
}

export function ChatHeader({
	stats,
	statusEntries,
	links = NO_LINKS,
	resources,
	people,
	action,
	onOpenSkills,
	onOpenContext,
	skillsStale,
}: {
	stats: SessionStats | null;
	statusEntries: [string, string][];
	links?: readonly ChatHeaderLink[];
	resources?: ReactNode;
	/** Who else looks at this chat. */
	people?: ReactNode;
	action?: ReactNode;
	onOpenSkills?: () => void;
	onOpenContext?: () => void;
	skillsStale?: boolean;
}) {
	return (
		<div
			data-testid="chat-toolbar"
			className="flex h-panel-header-row shrink-0 items-center gap-12 overflow-clip border-border-muted border-b bg-container-workspace-bg px-12"
		>
			<div className="min-w-0 flex-1" />
			<div className="flex min-w-0 items-center justify-end gap-12 overflow-clip">
				{statusEntries.map(([key, text]) => (
					<span key={key} className="min-w-0 truncate text-text-muted tr-text-metadata">
						{text}
					</span>
				))}
				<SessionStatsBar stats={stats} onOpenContext={onOpenContext} />
				{links.map((link) => (
					<HeaderLink key={link.id} link={link} />
				))}
			</div>
			{resources}
			{people}
			{action}
			{onOpenSkills ? (
				<SkillsButton onOpen={onOpenSkills} testId="open-skills" stale={skillsStale ?? false} />
			) : null}
		</div>
	);
}
