import {
	type RemixiconComponentType,
	RiCheckLine,
	RiCornerDownLeftLine,
	RiRobot2Line,
	RiStackLine,
	RiTerminalBoxLine,
} from "@remixicon/react";
import type { SessionQueueState } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { cn } from "@thinkrail/ui/utils";
import { type ComponentProps, type FocusEvent, type ReactNode, useEffect, useState } from "react";
import { QueueCard, queueSize } from "./QueueCard";
import { ResourcesCard } from "./resources";

export type BubblePlacement = "island" | "header" | "footer";

export const RECENT_FINISH_MS = 10_000;
const QUEUE_SETTLE_MS = 500;

type CardProps = Omit<ComponentProps<typeof ResourcesCard>, "kind">;

export interface IslandBubblesProps {
	placement: BubblePlacement;
	opensDown?: boolean;
	resources: (CardProps & { finishedAt: readonly number[] }) | null;
	queue: SessionQueueState;
	onEditQueued: ComponentProps<typeof QueueCard>["onEdit"];
	onRemoveQueued: ComponentProps<typeof QueueCard>["onRemove"];
	onOpenFinished: () => void;
}

export function recentFinishes(finishedAt: readonly number[], now: number): number[] {
	return finishedAt.filter((at) => now - at >= 0 && now - at < RECENT_FINISH_MS);
}

function useRecentFinished(finishedAt: readonly number[]): number {
	const key = finishedAt.join(",");
	const [recent, setRecent] = useState({ key: "", count: 0 });
	useEffect(() => {
		const times = key ? key.split(",").map(Number) : [];
		let timer: ReturnType<typeof setTimeout> | undefined;
		const update = () => {
			const now = Date.now();
			const live = recentFinishes(times, now);
			setRecent({ key, count: live.length });
			if (live.length > 0)
				timer = setTimeout(update, Math.min(...live.map((at) => at + RECENT_FINISH_MS - now)) + 1);
		};
		update();
		return () => clearTimeout(timer);
	}, [key]);
	return recent.key === key ? recent.count : 0;
}

const NO_FINISHES: readonly number[] = [];

const stopFocus = (event: FocusEvent) => event.stopPropagation();

function cardProps({
	finishedAt: _finishedAt,
	...card
}: NonNullable<IslandBubblesProps["resources"]>): CardProps {
	return card;
}

function useSettledQueue(queue: SessionQueueState, holding: boolean): SessionQueueState {
	const [shown, setShown] = useState(queue);
	const empty = queueSize(queue) === 0;
	useEffect(() => {
		if (!empty || !holding) {
			setShown(queue);
			return;
		}
		const timer = setTimeout(() => setShown(queue), QUEUE_SETTLE_MS);
		return () => clearTimeout(timer);
	}, [queue, empty, holding]);
	return empty && holding ? shown : queue;
}

interface Group {
	id: "subagents" | "commands" | "queue";
	icon: RemixiconComponentType;
	count: number;
	label: string;
	card: ReactNode;
}

const BUBBLE_SIZE: Record<BubblePlacement, string> = {
	island: "h-36 gap-4 px-12",
	header: "h-20 gap-4 px-8",
	footer: "h-24 gap-4 px-8",
};

function Bubble({
	testId,
	icon: Icon,
	count,
	label,
	live,
	placement,
	className,
	card,
	open = false,
	onOpenChange,
	opensDown = false,
	onClick,
}: {
	testId: string;
	icon: RemixiconComponentType;
	count: number;
	label: string;
	live: boolean;
	placement: BubblePlacement;
	className?: string | undefined;
	card?: ReactNode;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	opensDown?: boolean;
	onClick?: () => void;
}) {
	const button = (
		<button
			type="button"
			data-testid={testId}
			data-live={live}
			aria-label={label}
			onClick={onClick}
			className={cn(
				"relative flex shrink-0 items-center rounded-full border bg-control-bg tr-text-metadata transition-colors hover:bg-control-bg-hovered focus-visible:focus-ring data-[state=open]:bg-control-bg-selected",
				live ? "border-primary-muted text-text-default" : "border-border-muted text-text-muted",
				BUBBLE_SIZE[placement],
				className,
			)}
		>
			<Icon className="size-14 shrink-0" aria-hidden />
			<span className="tabular-nums">{count}</span>
			{live ? (
				<span
					aria-hidden
					className="absolute top-2 right-2 size-6 rounded-full bg-primary motion-safe:animate-working"
				/>
			) : null}
		</button>
	);
	if (!card) return button;
	return (
		<Popover open={open} {...(onOpenChange ? { onOpenChange } : {})}>
			<PopoverTrigger asChild>{button}</PopoverTrigger>
			<PopoverContent
				side={opensDown ? "bottom" : "top"}
				align="end"
				className="max-h-[min(420px,var(--radix-popover-content-available-height))] w-[min(420px,calc(100vw-16px))] overflow-y-auto p-4"
			>
				{card}
			</PopoverContent>
		</Popover>
	);
}

export function IslandBubbles({
	placement,
	opensDown = false,
	resources,
	queue,
	onEditQueued,
	onRemoveQueued,
	onOpenFinished,
}: IslandBubblesProps) {
	const t = useT();
	const [openId, setOpenId] = useState<string | null>(null);
	const shownQueue = useSettledQueue(queue, openId === "queue" || openId === "stack");
	const finished = useRecentFinished(resources?.finishedAt ?? NO_FINISHES);
	const card = resources ? cardProps(resources) : null;
	const groups: Group[] = [];
	if (card && card.subagents.length > 0) {
		groups.push({
			id: "subagents",
			icon: RiRobot2Line,
			count: card.subagents.length,
			label: t("chat.bubbles.subagents", { count: card.subagents.length }),
			card: <ResourcesCard kind="subagent" {...card} />,
		});
	}
	if (card && card.commands.length > 0) {
		groups.push({
			id: "commands",
			icon: RiTerminalBoxLine,
			count: card.commands.length,
			label: t("chat.bubbles.commands", { count: card.commands.length }),
			card: <ResourcesCard kind="command" {...card} />,
		});
	}
	const queued = queueSize(shownQueue);
	if (queued > 0) {
		groups.push({
			id: "queue",
			icon: RiCornerDownLeftLine,
			count: queued,
			label: t("chat.bubbles.queue", { count: queued }),
			card: <QueueCard queue={shownQueue} onEdit={onEditQueued} onRemove={onRemoveQueued} />,
		});
	}
	if (groups.length === 0 && finished === 0) return null;
	const total = groups.reduce((sum, group) => sum + group.count, 0);
	const stacked = groups.length > 1;
	return (
		<fieldset
			data-testid="island-bubbles"
			data-placement={placement}
			aria-label={t("chat.bubbles.label")}
			onFocus={placement === "footer" ? undefined : stopFocus}
			onBlur={placement === "footer" ? undefined : stopFocus}
			className="m-0 flex shrink-0 items-center gap-4 border-0 p-0"
		>
			{groups.map((group) => (
				<Bubble
					key={group.id}
					testId={`island-bubble-${group.id}`}
					icon={group.icon}
					count={group.count}
					label={group.label}
					live={group.id !== "queue"}
					placement={placement}
					opensDown={opensDown}
					className={stacked ? "@max-md:hidden" : undefined}
					card={group.card}
					open={openId === group.id}
					onOpenChange={(open) => setOpenId(open ? group.id : null)}
				/>
			))}
			{stacked ? (
				<Bubble
					testId="island-bubble-stack"
					icon={RiStackLine}
					count={total}
					label={t("chat.bubbles.stack", { count: total })}
					live={groups.some((group) => group.id !== "queue")}
					placement={placement}
					opensDown={opensDown}
					className="@md:hidden"
					open={openId === "stack"}
					onOpenChange={(open) => setOpenId(open ? "stack" : null)}
					card={
						<div className="flex flex-col gap-8">
							{groups.map((group) => (
								<div key={group.id}>{group.card}</div>
							))}
						</div>
					}
				/>
			) : null}
			{finished > 0 ? (
				<Bubble
					testId="island-bubble-finished"
					icon={RiCheckLine}
					count={finished}
					label={t("chat.bubbles.finished", { count: finished })}
					live={false}
					placement={placement}
					opensDown={opensDown}
					onClick={onOpenFinished}
				/>
			) : null}
		</fieldset>
	);
}
