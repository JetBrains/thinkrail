import {
	type RemixiconComponentType,
	RiCheckLine,
	RiCornerDownLeftLine,
	RiPlugLine,
	RiRobot2Line,
	RiStackLine,
	RiTerminalBoxLine,
	RiTimeLine,
} from "@remixicon/react";
import type { ScheduledSend, SessionQueueState } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { cn } from "@thinkrail/ui/utils";
import { type ComponentProps, type FocusEvent, type ReactNode, useEffect, useState } from "react";
import { BUBBLE_SIZE } from "./composerGeometry";
import { QueueCard, queueSize } from "./QueueCard";
import type { ResourcesCardColumn } from "./resources";
import { ScheduledCard, type ScheduledCardProps } from "./ScheduledCard";

export type BubblePlacement = "island" | "header" | "footer";

export const RECENT_FINISH_MS = 10_000;
const QUEUE_SETTLE_MS = 500;

export const RESOURCES_OPENER = "data-resources-opener";

export interface BubbleResources {
	commands: number;
	subagents: number;
	mcpAttention: number;
	finishedAt: readonly number[];
}

export interface IslandBubblesProps {
	placement: BubblePlacement;
	opensDown?: boolean;
	resources: BubbleResources | null;
	openColumn: ResourcesCardColumn | null;
	onOpenCard: (column: ResourcesCardColumn, opener: HTMLElement) => void;
	onOpenFinished: () => void;
	queue: SessionQueueState;
	onEditQueued: ComponentProps<typeof QueueCard>["onEdit"];
	onRemoveQueued: ComponentProps<typeof QueueCard>["onRemove"];
	scheduled?: readonly ScheduledSend[];
	onSendScheduledNow?: ScheduledCardProps["onSendNow"];
	onEditScheduled?: ScheduledCardProps["onEdit"];
	onRemoveScheduled?: ScheduledCardProps["onRemove"];
}

const NO_SCHEDULED: readonly ScheduledSend[] = [];
const noop = () => {};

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

function useQueueCard(queue: SessionQueueState) {
	const [open, setOpen] = useState(false);
	const [shown, setShown] = useState(queue);
	const held = open && queueSize(queue) === 0 && queueSize(shown) > 0;
	useEffect(() => {
		if (!held) {
			setShown(queue);
			return;
		}
		const timer = setTimeout(() => {
			setShown(queue);
			setOpen(false);
		}, QUEUE_SETTLE_MS);
		return () => clearTimeout(timer);
	}, [queue, held]);
	return { open, setOpen, queue: held ? shown : queue, held };
}

type BubbleTone = "live" | "idle" | "warning";

const BUBBLE_TONE: Record<BubbleTone, string> = {
	live: "border-primary-muted text-text-default",
	idle: "border-border-muted text-text-muted",
	warning: "border-feedback-warning-muted text-feedback-warning",
};

function Bubble({
	testId,
	icon: Icon,
	badge,
	label,
	tone,
	placement,
	className,
	expanded,
	onOpen,
	...trigger
}: Omit<ComponentProps<"button">, "children"> & {
	testId: string;
	icon: RemixiconComponentType;
	badge: ReactNode;
	label: string;
	tone: BubbleTone;
	placement: BubblePlacement;
	expanded?: boolean | undefined;
	onOpen?: ((opener: HTMLElement) => void) | undefined;
}) {
	return (
		<button
			type="button"
			data-testid={testId}
			data-live={tone === "live"}
			data-state={expanded ? "open" : undefined}
			aria-label={label}
			aria-expanded={expanded}
			{...(onOpen ? { [RESOURCES_OPENER]: "" } : {})}
			onClick={onOpen ? (event) => onOpen(event.currentTarget) : undefined}
			{...trigger}
			className={cn(
				"relative flex shrink-0 items-center rounded-md border bg-control-bg tr-text-metadata transition-colors hover:bg-control-bg-hovered focus-visible:focus-ring data-[state=open]:bg-control-bg-selected",
				BUBBLE_TONE[tone],
				BUBBLE_SIZE[placement],
				className,
			)}
		>
			<Icon className="size-14 shrink-0" aria-hidden />
			<span className="tabular-nums">{badge}</span>
			{tone === "live" ? (
				<span
					aria-hidden
					className="absolute top-2 right-2 size-6 rounded-full bg-primary motion-safe:animate-working"
				/>
			) : null}
		</button>
	);
}

export function IslandBubbles({
	placement,
	opensDown = false,
	resources,
	openColumn,
	onOpenCard,
	onOpenFinished,
	queue,
	onEditQueued,
	onRemoveQueued,
	scheduled = NO_SCHEDULED,
	onSendScheduledNow = noop,
	onEditScheduled = noop,
	onRemoveScheduled = noop,
}: IslandBubblesProps) {
	const t = useT();
	const queueCard = useQueueCard(queue);
	const [scheduledOpen, setScheduledOpen] = useState(false);
	const finished = useRecentFinished(resources?.finishedAt ?? NO_FINISHES);
	const subagents = resources?.subagents ?? 0;
	const commands = resources?.commands ?? 0;
	const mcpAttention = resources?.mcpAttention ?? 0;
	const queued = queueSize(queueCard.queue);
	const scheduledCount = scheduled.length;
	// The card unmounts with its last row, and the next schedule must not open it again.
	if (scheduledCount === 0 && scheduledOpen) setScheduledOpen(false);
	const scheduledAttention = scheduled.some((send) => send.failure !== undefined);
	if (subagents + commands + mcpAttention + queued + scheduledCount === 0 && finished === 0)
		return null;
	const stacked = subagents > 0 && commands > 0;
	const work = subagents + commands;
	return (
		<fieldset
			data-testid="island-bubbles"
			data-placement={placement}
			aria-label={t("chat.bubbles.label")}
			onFocus={placement === "footer" ? undefined : stopFocus}
			onBlur={placement === "footer" ? undefined : stopFocus}
			className="m-0 flex max-w-full shrink-0 flex-wrap items-center justify-end gap-4 border-0 p-0"
		>
			{subagents > 0 ? (
				<Bubble
					testId="island-bubble-subagents"
					icon={RiRobot2Line}
					badge={subagents}
					label={t("chat.bubbles.subagents", { count: subagents })}
					tone="live"
					placement={placement}
					className={stacked ? "@max-md:hidden" : undefined}
					expanded={openColumn === "subagent"}
					onOpen={(opener) => onOpenCard("subagent", opener)}
				/>
			) : null}
			{commands > 0 ? (
				<Bubble
					testId="island-bubble-commands"
					icon={RiTerminalBoxLine}
					badge={commands}
					label={t("chat.bubbles.commands", { count: commands })}
					tone="live"
					placement={placement}
					className={stacked ? "@max-md:hidden" : undefined}
					expanded={openColumn === "command"}
					onOpen={(opener) => onOpenCard("command", opener)}
				/>
			) : null}
			{stacked ? (
				<Bubble
					testId="island-bubble-stack"
					icon={RiStackLine}
					badge={work}
					label={t("chat.bubbles.stack", { count: work })}
					tone="live"
					placement={placement}
					className="@md:hidden"
					expanded={openColumn === "subagent" || openColumn === "command"}
					onOpen={(opener) => onOpenCard("subagent", opener)}
				/>
			) : null}
			{mcpAttention > 0 ? (
				<Bubble
					testId="island-bubble-mcp"
					icon={RiPlugLine}
					badge="!"
					label={t("chat.bubbles.mcp", { count: mcpAttention })}
					tone="warning"
					placement={placement}
					expanded={openColumn === "mcp"}
					onOpen={(opener) => onOpenCard("mcp", opener)}
				/>
			) : null}
			{queued > 0 ? (
				<Popover open={queueCard.open} onOpenChange={queueCard.setOpen}>
					<PopoverTrigger asChild>
						<Bubble
							testId="island-bubble-queue"
							icon={RiCornerDownLeftLine}
							badge={queued}
							label={t("chat.bubbles.queue", { count: queued })}
							tone="idle"
							placement={placement}
						/>
					</PopoverTrigger>
					<PopoverContent
						side={opensDown ? "bottom" : "top"}
						align="end"
						className="max-h-[min(420px,var(--radix-popover-content-available-height))] w-416 overflow-y-auto p-4"
					>
						<QueueCard
							queue={queueCard.queue}
							held={queueCard.held}
							onEdit={onEditQueued}
							onRemove={onRemoveQueued}
						/>
					</PopoverContent>
				</Popover>
			) : null}
			{scheduledCount > 0 ? (
				<Popover open={scheduledOpen} onOpenChange={setScheduledOpen}>
					<PopoverTrigger asChild>
						<Bubble
							testId="island-bubble-scheduled"
							icon={RiTimeLine}
							badge={scheduledAttention ? "!" : scheduledCount}
							label={
								scheduledAttention
									? t("chat.bubbles.scheduledAttention", { count: scheduledCount })
									: t("chat.bubbles.scheduled", { count: scheduledCount })
							}
							tone={scheduledAttention ? "warning" : "idle"}
							placement={placement}
						/>
					</PopoverTrigger>
					<PopoverContent
						side={opensDown ? "bottom" : "top"}
						align="end"
						className="max-h-[min(420px,var(--radix-popover-content-available-height))] w-[min(420px,calc(100vw-16px))] overflow-y-auto p-4"
					>
						<ScheduledCard
							scheduled={scheduled}
							onSendNow={onSendScheduledNow}
							onEdit={(id) => {
								setScheduledOpen(false);
								onEditScheduled(id);
							}}
							onRemove={onRemoveScheduled}
						/>
					</PopoverContent>
				</Popover>
			) : null}
			{finished > 0 ? (
				<Bubble
					testId="island-bubble-finished"
					icon={RiCheckLine}
					badge={finished}
					label={t("chat.bubbles.recentlyFinished", { count: finished })}
					tone="idle"
					placement={placement}
					onClick={onOpenFinished}
				/>
			) : null}
		</fieldset>
	);
}
