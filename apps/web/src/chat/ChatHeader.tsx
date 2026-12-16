import { type RemixiconComponentType, RiArrowRightUpLine, RiMoreLine } from "@remixicon/react";
import type { SessionStats } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";
import type { ReactNode } from "react";
import { badgedName, CountBadge } from "../components/CountBadge";
import type { ActionBadge } from "../lib";
import { contextPart, formatCost, usageParts } from "./SessionStatsBar";

export interface ChatHeaderLink {
	readonly id: string;
	readonly label: string;
	readonly onOpen: () => void;
	readonly badge?: ActionBadge | undefined;
}

export interface ChatHeaderItem {
	readonly id: string;
	readonly testId: string;
	readonly label: string;
	readonly ariaLabel?: string | undefined;
	readonly icon: RemixiconComponentType;
	readonly iconClassName?: string | undefined;
	readonly detail?: string | undefined;
	readonly attention?: boolean | undefined;
	readonly data?: Readonly<Record<`data-${string}`, string>> | undefined;
	readonly onSelect: () => void;
}

const NO_LINKS: readonly ChatHeaderLink[] = [];
const NO_ITEMS: readonly ChatHeaderItem[] = [];

export function headerNeedsAttention(
	items: readonly ChatHeaderItem[],
	links: readonly ChatHeaderLink[],
): boolean {
	return items.some((item) => item.attention) || links.some((link) => link.badge);
}

function ContextFigure({
	stats,
	onOpen,
}: {
	stats: SessionStats;
	onOpen?: (() => void) | undefined;
}) {
	const t = useT();
	const usage = stats.contextUsage;
	if (!usage) return null;
	const { bar } = contextPart(usage);
	const percent = usage.percent === null ? "?" : `${Math.round(usage.percent)}%`;
	const body = (
		<>
			<span aria-hidden="true" className="text-primary">
				{bar}
			</span>
			{percent}
		</>
	);
	return onOpen ? (
		<button
			type="button"
			data-testid="session-stats-context"
			title={t("chat.stats.openContext")}
			onClick={onOpen}
			className="flex items-center gap-4 whitespace-nowrap rounded-sm hover:text-text-default focus-visible:focus-ring"
		>
			{body}
		</button>
	) : (
		<span className="flex items-center gap-4 whitespace-nowrap" title={t("chat.stats.contextUsed")}>
			{body}
		</span>
	);
}

function LinkLabel({ link }: { link: ChatHeaderLink }) {
	const t = useT();
	const { badge } = link;
	return (
		<span className="flex min-w-0 flex-1 items-start">
			<span className="truncate">{link.label}</span>
			{badge ? (
				<IconTooltip label={badgedName(t, link.label, badge)} wrapTrigger>
					<CountBadge
						badge={badge}
						testId="chat-header-link-badge"
						className="-translate-y-2 pl-2"
					/>
				</IconTooltip>
			) : null}
		</span>
	);
}

export function ChatHeader({
	stats,
	statusEntries,
	links = NO_LINKS,
	items = NO_ITEMS,
	onOpenContext,
	menuData,
	island,
}: {
	stats: SessionStats | null;
	statusEntries: [string, string][];
	links?: readonly ChatHeaderLink[];
	items?: readonly ChatHeaderItem[];
	onOpenContext?: (() => void) | undefined;
	menuData?: Readonly<Record<`data-${string}`, string>> | undefined;
	island?: ReactNode;
}) {
	const t = useT();
	const usage = stats ? usageParts({ ...stats, cost: 0 }) : [];
	const context = stats?.contextUsage ? contextPart(stats.contextUsage) : null;
	const attention = headerNeedsAttention(items, links);
	return (
		<div
			data-testid="chat-toolbar"
			className="relative z-10 grid shrink-0 grid-cols-[minmax(0,1fr)_auto] grid-rows-[minmax(var(--panel-header-row-height),auto)_auto] overflow-x-clip bg-container-workspace-bg has-[[data-maximized=true]]:min-h-0 has-[[data-maximized=true]]:flex-[1_1_0%] has-[[data-maximized=true]]:grid-rows-[minmax(var(--panel-header-row-height),auto)_minmax(0,1fr)]"
		>
			<div
				aria-hidden
				className="pointer-events-none col-span-2 col-start-1 row-start-1 border-border-muted border-b"
			/>
			{island}
			<div className="col-start-2 row-start-1 flex min-w-0 items-center justify-end gap-8 pr-8 pl-12">
				{stats ? (
					<div
						data-testid="session-stats"
						className="flex items-center gap-4 whitespace-nowrap text-text-muted tr-text-metadata @max-md:hidden"
						title={t("chat.stats.usageLegend")}
					>
						{stats.cost ? <span>{formatCost(stats.cost)}</span> : null}
						{stats.cost && stats.contextUsage ? <span aria-hidden="true">·</span> : null}
						<ContextFigure stats={stats} onOpen={onOpenContext} />
					</div>
				) : null}
				<DropdownMenu>
					<IconTooltip label={t("chat.header.more")} wrapTrigger>
						<DropdownMenuTrigger
							data-testid="chat-header-more"
							data-attention={attention || undefined}
							{...menuData}
							aria-label={t("chat.header.more")}
							className="relative flex size-24 items-center justify-center rounded-sm text-text-muted hover:bg-control-bg-hovered hover:text-text-default focus-visible:focus-ring data-[state=open]:bg-control-bg-selected data-[state=open]:text-text-default"
						>
							<RiMoreLine className="size-16" aria-hidden />
							{attention ? (
								<span
									aria-hidden
									className="absolute top-2 right-2 size-6 rounded-full bg-feedback-warning"
								/>
							) : null}
						</DropdownMenuTrigger>
					</IconTooltip>
					<DropdownMenuContent align="end" data-testid="chat-header-menu" className="w-320">
						{stats && (stats.cost || usage.length > 0) ? (
							<div
								role="none"
								data-testid="chat-header-usage"
								title={t("chat.stats.usageLegend")}
								className="px-8 py-4 text-text-muted tr-text-metadata"
							>
								{[...(stats.cost ? [formatCost(stats.cost)] : []), ...usage].join(" · ")}
							</div>
						) : null}
						{context && onOpenContext ? (
							<DropdownMenuItem data-testid="chat-header-context" onSelect={onOpenContext}>
								<span aria-hidden="true" className="text-primary">
									{context.bar}
								</span>
								<span className="flex-1">{t("chat.header.context")}</span>
								<span className="text-text-muted tabular-nums">{context.text}</span>
							</DropdownMenuItem>
						) : null}
						{items.length > 0 || links.length > 0 ? <DropdownMenuSeparator /> : null}
						{items.map((item) => {
							const Icon = item.icon;
							return (
								<DropdownMenuItem
									key={item.id}
									data-testid={item.testId}
									aria-label={item.ariaLabel}
									onSelect={item.onSelect}
									{...item.data}
								>
									<Icon className={cn("size-14 shrink-0", item.iconClassName)} aria-hidden />
									<span className="min-w-0 flex-1 truncate">{item.label}</span>
									{item.attention ? (
										<span aria-hidden className="size-6 rounded-full bg-feedback-warning" />
									) : null}
									{item.detail ? (
										<span className="text-text-muted tabular-nums">{item.detail}</span>
									) : null}
								</DropdownMenuItem>
							);
						})}
						{links.map((link) => (
							<DropdownMenuItem
								key={link.id}
								data-testid="chat-header-link"
								data-action={link.id}
								aria-label={link.badge ? badgedName(t, link.label, link.badge) : undefined}
								onSelect={link.onOpen}
							>
								<RiArrowRightUpLine className="size-14 shrink-0" aria-hidden />
								<LinkLabel link={link} />
							</DropdownMenuItem>
						))}
						{statusEntries.length > 0 ? <DropdownMenuSeparator /> : null}
						{statusEntries.map(([key, text]) => (
							<div
								key={key}
								role="none"
								data-testid="chat-header-status"
								className="px-8 py-4 text-text-muted tr-text-metadata"
							>
								{text}
							</div>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</div>
	);
}
