import {
	RiAlertLine,
	RiArrowDownSLine,
	RiArrowRightSLine,
	RiErrorWarningLine,
	RiInformationLine,
	RiLoader4Line,
	RiRobot2Line,
	RiStopFill,
	RiTerminalBoxLine,
} from "@remixicon/react";
import {
	type BackgroundCommandSummary,
	type McpServerResourceSummary,
	RESOURCE_HISTORY_PAGE_LIMIT,
	type ResourceKind,
	type ResourceTally,
	resourceTallyTotal,
	type SessionResourceHistory,
	type SubagentResourceSummary,
	tallyResources,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import { type KeyboardEvent, type ReactElement, type Ref, useEffect, useState } from "react";
import { DOUBLE_CLICK_SETTLE_MS } from "@/lib";
import { McpServerSection, mcpResourceId } from "./mcpRow";
import type { ResourceDetailSubject } from "./ResourceDetailHeader";
import {
	actionKey,
	ListStateIcon,
	type Resource,
	type ResourceActions,
	type ResourceOpenIntent,
	type ResourceOpenTarget,
	ResourceRow,
	type ResourcesStaleness,
	ROSTER_LIST,
	resourceId,
	resourceOpenTarget,
	sortLive,
	sortSettled,
	toResources,
} from "./resourceRow";
import { type ResourcePreview, RowPreview } from "./rowPreview";

export interface ResourcesRosterProps {
	scope?: string;
	working?: boolean;
	listRef?: Ref<HTMLDivElement>;
	commands: BackgroundCommandSummary[];
	subagents: SubagentResourceSummary[];
	finishedCommands: BackgroundCommandSummary[];
	finishedSubagents: SubagentResourceSummary[];
	history: SessionResourceHistory;
	remaining?: Partial<Record<ResourceKind, number>>;
	expanded: Partial<Record<ResourceKind, boolean>>;
	onExpandedChange: (kind: ResourceKind, expanded: boolean) => void;
	onLoadMore?: (kind: ResourceKind) => void;
	retained?: boolean;
	now: number;
	authoritative: boolean;
	loading: boolean;
	staleness: ResourcesStaleness | null;
	error: string | null;
	actions: ResourceActions;
	selectedId: string | null;
	onSelect: (resourceId: string) => void;
	onOpen: (target: ResourceOpenTarget, intent: ResourceOpenIntent) => void;
	onRetry: () => void;
	onStopCommand: (commandId: string) => void;
	onStopSubagent: (childSessionId: string) => void;
	onStopAll: () => void;
	mcpServers?: McpServerResourceSummary[] | null;
	onOpenMcpSettings?: () => void;
	preview?: ResourcePreview | undefined;
}

const FINISHED_ABOVE_FOLD = 5;

function hiddenTally(total: ResourceTally, shown: ResourceTally): ResourceTally {
	return {
		done: Math.max(0, total.done - shown.done),
		failed: Math.max(0, total.failed - shown.failed),
		stopped: Math.max(0, total.stopped - shown.stopped),
		interrupted: Math.max(0, total.interrupted - shown.interrupted),
	};
}

interface Category {
	kind: ResourceKind;
	live: Resource[];
	above: Resource[];
	below: Resource[];
	total: number;
	hidden: number;
	tally: ResourceTally;
	expanded: boolean;
}

function category(
	kind: ResourceKind,
	live: Resource[],
	finished: Resource[],
	historyTally: ResourceTally,
	pinned: ReadonlySet<string | null>,
	expanded: boolean,
): Category {
	const sorted = sortSettled(finished);
	const above = sorted.filter(
		(resource, index) =>
			index < FINISHED_ABOVE_FOLD || (!expanded && pinned.has(resourceId(resource))),
	);
	const shown = new Set(above.map(resourceId));
	const total = Math.max(resourceTallyTotal(historyTally), sorted.length);
	return {
		kind,
		live: sortLive(live),
		above,
		below: sorted.filter((resource) => !shown.has(resourceId(resource))),
		total,
		hidden: total - above.length,
		tally: hiddenTally(historyTally, tallyResources(above)),
		expanded,
	};
}

function useJustLeft<T>(value: T): T | undefined {
	const [held, setHeld] = useState<{ value: T; left?: T }>({ value });
	if (!Object.is(held.value, value)) setHeld({ value, left: held.value });
	useEffect(() => {
		if (held.left === undefined) return;
		const timer = setTimeout(() => setHeld({ value: held.value }), DOUBLE_CLICK_SETTLE_MS);
		return () => clearTimeout(timer);
	}, [held]);
	return held.left;
}

function visibleRows(group: Category): Resource[] {
	return [...group.live, ...group.above, ...(group.expanded ? group.below : [])];
}

function FoldRow({ group, onToggle }: { group: Category; onToggle: () => void }) {
	const t = useT();
	const { done, failed } = group.tally;
	const stopped = group.tally.stopped + group.tally.interrupted;
	const Chevron = group.expanded ? RiArrowDownSLine : RiArrowRightSLine;
	return (
		<button
			type="button"
			data-testid="resources-fold"
			data-kind={group.kind}
			aria-expanded={group.expanded}
			aria-label={t("resources.inspector.foldLabel", {
				count: group.hidden,
				done,
				failed,
				stopped,
			})}
			onClick={onToggle}
			className="col-span-full flex min-h-panel-row items-center gap-8 rounded-sm border border-border-muted px-8 text-left text-text-muted tr-text-metadata hover:bg-control-bg-hovered hover:text-text-default focus-visible:focus-ring"
		>
			<Chevron className="size-14 shrink-0" />
			<span className="min-w-0 truncate">
				{t("resources.inspector.foldMore", { count: group.hidden })}
			</span>
			<span aria-hidden className="ml-auto flex shrink-0 items-center gap-8 tabular-nums">
				{done > 0 ? (
					<span className="inline-flex items-center gap-2">
						<ListStateIcon state="done" />
						{done}
					</span>
				) : null}
				{failed > 0 ? (
					<span className="inline-flex items-center gap-2">
						<ListStateIcon state="failed" />
						{failed}
					</span>
				) : null}
				{stopped > 0 ? (
					<span className="inline-flex items-center gap-2">
						<ListStateIcon state="stopped" />
						{stopped}
					</span>
				) : null}
			</span>
		</button>
	);
}

export function ResourcesRoster({ listRef, ...props }: ResourcesRosterProps) {
	const t = useT();
	const justLeft = useJustLeft(props.selectedId);
	const pinned = new Set([props.selectedId, justLeft ?? null]);
	const groups = [
		category(
			"command",
			toResources(props.commands, []),
			toResources(props.finishedCommands, []),
			props.history.commands,
			pinned,
			!!props.expanded.command,
		),
		category(
			"subagent",
			toResources([], props.subagents),
			toResources([], props.finishedSubagents),
			props.history.subagents,
			pinned,
			!!props.expanded.subagent,
		),
	];
	const live = groups.flatMap((group) => group.live);
	const servers = props.mcpServers ?? [];
	const order = [
		...groups.flatMap(visibleRows).map(resourceId),
		...servers.map((server) => mcpResourceId(server.name)),
	];
	const selectedId = props.selectedId;

	const stopFor = (resource: Resource) =>
		resource.kind === "command"
			? props.onStopCommand(resource.summary.id)
			: props.onStopSubagent(resource.summary.childSessionId);

	const openRow = (id: string, target: ResourceOpenTarget, intent: ResourceOpenIntent) => {
		props.onSelect(id);
		props.onOpen(target, intent);
	};

	const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		const optionOf = (wrapper: Element) => wrapper.querySelector<HTMLElement>('[role="option"]');
		const wrappers = [...event.currentTarget.querySelectorAll("[data-resource-id]")];
		const focused = wrappers.find((wrapper) => optionOf(wrapper) === event.target);
		const from = focused?.getAttribute("data-resource-id") ?? selectedId;
		const index = from === null ? -1 : order.indexOf(from);
		const nextId =
			index === -1 ? order[0] : order[event.key === "ArrowDown" ? index + 1 : index - 1];
		if (!nextId) return;
		event.preventDefault();
		props.onSelect(nextId);
		const next = wrappers.find((wrapper) => wrapper.getAttribute("data-resource-id") === nextId);
		if (next) optionOf(next)?.focus();
	};

	const { preview } = props;
	const previewOn = (subject: ResourceDetailSubject, target: ResourceOpenTarget) =>
		preview
			? (trigger: ReactElement) => (
					<RowPreview
						preview={preview}
						subject={subject}
						target={target}
						side="left"
						now={props.now}
					>
						{trigger}
					</RowPreview>
				)
			: undefined;
	const mcpTarget = (server: McpServerResourceSummary): ResourceOpenTarget => ({
		resource: "mcp",
		resourceId: server.name,
		name: server.name,
	});

	const row = (resource: Resource) => {
		const id = resourceId(resource);
		const target = resourceOpenTarget(resource);
		return (
			<ResourceRow
				key={actionKey(resource)}
				resource={resource}
				now={props.now}
				authoritative={props.authoritative}
				action={props.actions[actionKey(resource)]}
				stopAllPending={!!props.actions.all?.pending}
				role="option"
				selected={id === selectedId}
				onSelect={() => openRow(id, target, "preview")}
				onKeep={() => openRow(id, target, "keep")}
				onStop={() => stopFor(resource)}
				wrapTrigger={previewOn(resource, target)}
			/>
		);
	};

	const kindSection = (group: Category) => {
		if (group.live.length === 0 && group.total === 0) return null;
		const title =
			group.kind === "command"
				? t("resources.inspector.commandsSection")
				: t("resources.inspector.subagentsSection");
		const KindIcon = group.kind === "command" ? RiTerminalBoxLine : RiRobot2Line;
		const meta = [
			group.live.length > 0 ? t("resources.inspector.active", { count: group.live.length }) : null,
			group.total > 0 ? t("resources.inspector.finished", { count: group.total }) : null,
		]
			.filter((part) => part !== null)
			.join(" · ");
		const left = props.remaining?.[group.kind] ?? 0;
		const paging = props.actions[`history:${group.kind}`];
		return (
			<section
				key={group.kind}
				data-testid={group.kind === "command" ? "resources-commands" : "resources-subagents"}
				aria-label={title}
				className="col-span-full grid grid-cols-subgrid border-border-muted not-first:mt-panel-section not-first:border-t not-first:pt-panel-section"
			>
				<div className="col-span-full flex h-panel-row items-center gap-4 px-8 text-text-muted">
					<KindIcon aria-hidden className="size-14 shrink-0" />
					<h3 className="tr-text-eyebrow">{title}</h3>
					<span className="text-text-subtle tr-text-metadata">· {meta}</span>
				</div>
				{group.live.map(row)}
				{group.total > 0 ? (
					<div
						data-testid="resources-finished"
						className="col-span-full flex h-panel-row items-center gap-4 px-8 text-text-subtle tr-text-metadata"
					>
						<span className="text-text-muted">{t("resources.inspector.finishedSection")}</span>
						<span>· {group.total}</span>
					</div>
				) : null}
				{group.above.map(row)}
				{group.hidden > 0 ? (
					<FoldRow
						group={group}
						onToggle={() => props.onExpandedChange(group.kind, !group.expanded)}
					/>
				) : null}
				{group.expanded ? group.below.map(row) : null}
				{group.expanded && group.hidden > 0 ? (
					<div className="col-span-full flex items-center gap-8 px-4">
						{left > 0 && props.onLoadMore ? (
							<Button
								variant="ghost"
								size="s"
								data-testid="resources-show-more"
								data-kind={group.kind}
								disabled={!props.authoritative || !!paging?.pending}
								onClick={() => props.onLoadMore?.(group.kind)}
							>
								{paging?.pending
									? t("resources.inspector.loadingMore")
									: t("resources.inspector.showMore", {
											count: Math.min(RESOURCE_HISTORY_PAGE_LIMIT, left),
											left,
										})}
							</Button>
						) : null}
						<span className="flex-1" />
						<Button
							variant="ghost"
							size="s"
							data-testid="resources-collapse"
							data-kind={group.kind}
							onClick={() => props.onExpandedChange(group.kind, false)}
						>
							{t("resources.inspector.collapse")}
						</Button>
					</div>
				) : null}
				{paging?.error ? (
					<p role="alert" className="col-span-full px-8 text-feedback-error tr-text-metadata">
						{paging.error}
					</p>
				) : null}
			</section>
		);
	};

	const summary = !props.authoritative ? (
		<span
			data-testid="resources-staleness"
			data-staleness={props.staleness ?? "loading"}
			className="inline-flex shrink-0 items-center gap-4 whitespace-nowrap rounded-full border border-border-muted px-8 text-text-muted tr-text-metadata"
		>
			{props.staleness === "refreshFailed" || props.staleness === "unavailable" ? (
				<RiAlertLine className="size-12 text-feedback-warning" aria-hidden />
			) : (
				<RiLoader4Line className="size-12 animate-spin motion-reduce:animate-none" />
			)}
			{props.staleness === "disconnected"
				? t("resources.inspector.reconnecting")
				: props.staleness === "refreshFailed" || props.staleness === "unavailable"
					? t("resources.inspector.outOfDate")
					: t("resources.inspector.updating")}
		</span>
	) : props.working || live.length > 0 ? (
		<span
			data-testid="resources-summary"
			data-working={props.working || undefined}
			className="inline-flex shrink-0 items-center gap-4 whitespace-nowrap rounded-full border border-border-default px-8 text-text-default tr-text-metadata"
		>
			<span aria-hidden className="size-6 rounded-full bg-primary motion-safe:animate-working" />
			{props.working && live.length > 0
				? t("resources.inspector.workingActive", { count: live.length })
				: props.working
					? t("resources.inspector.working")
					: t("resources.inspector.active", { count: live.length })}
		</span>
	) : (
		<span
			data-testid="resources-summary"
			className="shrink-0 whitespace-nowrap rounded-full border border-border-muted px-8 text-text-muted tr-text-metadata"
		>
			{t("resources.inspector.idle")}
		</span>
	);

	const sections = groups.map(kindSection).filter((node) => node !== null);

	return (
		<div
			ref={listRef}
			role="listbox"
			data-testid="resources-roster"
			aria-label={t("resources.inspector.title")}
			tabIndex={-1}
			data-preview-boundary
			onKeyDown={onListKeyDown}
			className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden p-panel-inset focus-visible:focus-ring-inset"
		>
			<div className="flex min-h-panel-row items-center gap-8 px-8">
				{props.scope ? (
					<span
						data-testid="resources-scope"
						title={props.scope}
						className="min-w-0 truncate text-text-muted tr-text-metadata"
					>
						· {props.scope}
					</span>
				) : null}
				{summary}
				<span className="flex-1" />
				{props.subagents.length > 0 ? (
					<IconButton
						variant="ghost"
						size="s"
						icon={RiStopFill}
						data-testid="resources-stop-all"
						wrapTrigger
						label={
							props.actions.all?.pending
								? t("resources.inspector.stoppingAll")
								: t("resources.inspector.stopAll")
						}
						disabled={
							!props.authoritative ||
							!!props.actions.all?.pending ||
							props.subagents.some(
								(child) => props.actions[`subagent:${child.childSessionId}`]?.pending,
							)
						}
						onClick={props.onStopAll}
						className="focus-visible:bg-feedback-error-subtle focus-visible:text-feedback-error enabled:hover:bg-feedback-error-subtle enabled:hover:text-feedback-error enabled:active:bg-feedback-error-subtle enabled:active:text-feedback-error"
					/>
				) : null}
			</div>
			{props.actions.all?.error ? (
				<p role="alert" className="px-8 text-feedback-error tr-text-metadata">
					{props.actions.all.error}
				</p>
			) : null}
			{props.loading ? (
				<p className="px-8 text-text-muted tr-text-metadata">{t("resources.inspector.loading")}</p>
			) : null}
			{props.staleness === "disconnected" ? (
				<p className="mx-8 flex items-center gap-8 rounded-sm border border-feedback-warning-muted bg-container-elevated-bg px-8 py-4 text-text-default tr-text-metadata">
					<RiAlertLine className="size-14 shrink-0 text-feedback-warning" aria-hidden />
					{t("resources.inspector.stale")}
				</p>
			) : null}
			{props.error ? (
				<div
					role="alert"
					className="mx-8 flex flex-col gap-8 rounded-sm border border-feedback-error-muted bg-container-elevated-bg px-8 py-4 text-text-default tr-text-metadata"
				>
					<div className="flex items-start gap-8">
						<RiErrorWarningLine className="mt-2 size-14 shrink-0 text-feedback-error" aria-hidden />
						<span className="flex min-w-0 flex-1 flex-col gap-2 break-words">
							{props.staleness === "refreshFailed" ? (
								<span>{t("resources.inspector.refreshFailed")}</span>
							) : props.staleness === "unavailable" ? (
								<span>{t("resources.inspector.refreshUnavailable")}</span>
							) : null}
							<span>{props.error}</span>
						</span>
					</div>
					<div className="flex justify-end">
						<Button
							variant="outline"
							size="m"
							data-testid="resources-retry"
							onClick={props.onRetry}
						>
							{t("common.retry")}
						</Button>
					</div>
				</div>
			) : null}
			<div className={ROSTER_LIST}>
				{sections.length > 0 ? (
					sections
				) : (
					<p
						data-testid="resources-empty"
						className="col-span-full px-8 py-4 text-text-subtle tr-text-metadata"
					>
						{t("resources.inspector.empty")}
					</p>
				)}
				{props.mcpServers ? (
					<McpServerSection
						servers={props.mcpServers}
						selectedId={selectedId}
						onOpen={(server, intent) =>
							openRow(mcpResourceId(server.name), mcpTarget(server), intent)
						}
						onOpenSettings={() => props.onOpenMcpSettings?.()}
						wrapTrigger={(server) => previewOn({ kind: "mcp", server }, mcpTarget(server))}
					/>
				) : null}
			</div>
			<p className="mt-auto flex items-center gap-8 px-8 pt-8 text-text-subtle tr-text-metadata">
				<RiInformationLine className="size-14 shrink-0" />
				{props.retained
					? t("resources.inspector.retentionWorkspace")
					: t("resources.inspector.retention")}
			</p>
		</div>
	);
}
