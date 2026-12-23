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
import {
	OutcomeTally,
	type RosterSection,
	rosterSectionDefaults,
	type SectionChoice,
	type SectionChoices,
	SectionHeader,
	sectionOpen,
} from "./SectionHeader";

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
	sections: SectionChoices;
	onSectionChange: (section: RosterSection, open: boolean, defaultOpen: boolean) => void;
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
	open: boolean;
	defaultOpen: boolean;
	liveCount: number;
	live: Resource[];
	above: Resource[];
	below: Resource[];
	fold: boolean;
	expanded: boolean;
	total: number;
	hidden: number;
	tally: ResourceTally;
	fullTally: ResourceTally;
}

function category(
	kind: ResourceKind,
	live: Resource[],
	finished: Resource[],
	historyTally: ResourceTally,
	pinned: ReadonlySet<string | null>,
	choice: SectionChoice | undefined,
	defaultOpen: boolean,
	historyExpanded: boolean,
): Category {
	const sortedLive = sortLive(live);
	const sorted = sortSettled(finished);
	const isPinned = (resource: Resource) => pinned.has(resourceId(resource));
	const open = sectionOpen(choice, defaultOpen);
	const fullTally =
		resourceTallyTotal(historyTally) >= sorted.length ? historyTally : tallyResources(sorted);
	const total = resourceTallyTotal(fullTally);
	const fold = open && sortedLive.length > 0 && total > 0;
	const expanded = open && (sortedLive.length === 0 || historyExpanded);
	const above = expanded ? [] : sorted.filter(isPinned);
	const shown = new Set(above.map(resourceId));
	return {
		kind,
		open,
		defaultOpen,
		liveCount: sortedLive.length,
		live: open ? sortedLive : sortedLive.filter(isPinned),
		above,
		below: sorted.filter((resource) => !shown.has(resourceId(resource))),
		fold,
		expanded,
		total,
		hidden: total - above.length,
		tally: hiddenTally(fullTally, tallyResources(above)),
		fullTally,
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
	const more = group.above.length > 0;
	return (
		<button
			type="button"
			tabIndex={0}
			data-testid="resources-fold"
			data-focus-slot={`resources-fold:${group.kind}`}
			data-kind={group.kind}
			aria-expanded={group.expanded}
			aria-label={t(more ? "resources.inspector.foldLabel" : "resources.inspector.foldAllLabel", {
				count: group.hidden,
				done,
				failed,
				stopped,
			})}
			onClick={onToggle}
			className="col-span-full flex min-h-panel-row items-center gap-8 rounded-sm px-8 text-left text-text-muted tr-text-metadata hover:bg-control-bg-hovered hover:text-text-default focus-visible:focus-ring"
		>
			<Chevron className="size-14 shrink-0" />
			<span className="min-w-0 truncate">
				{more
					? t("resources.inspector.foldMore", { count: group.hidden })
					: t("resources.inspector.finished", { count: group.hidden })}
			</span>
			<OutcomeTally tally={group.tally} />
		</button>
	);
}

export function ResourcesRoster({ listRef, ...props }: ResourcesRosterProps) {
	const t = useT();
	const justLeft = useJustLeft(props.selectedId);
	const pinned = new Set([props.selectedId, justLeft ?? null]);
	const servers = props.mcpServers ?? [];
	const defaults = rosterSectionDefaults({
		subagents: props.subagents,
		commands: props.commands,
		mcpServers: servers,
	});
	const groups = [
		category(
			"subagent",
			toResources([], props.subagents),
			toResources([], props.finishedSubagents),
			props.history.subagents,
			pinned,
			props.sections.subagent,
			defaults.subagent,
			!!props.expanded.subagent,
		),
		category(
			"command",
			toResources(props.commands, []),
			toResources(props.finishedCommands, []),
			props.history.commands,
			pinned,
			props.sections.command,
			defaults.command,
			!!props.expanded.command,
		),
	];
	const liveCount = groups.reduce((sum, group) => sum + group.liveCount, 0);
	const mcpDefaultOpen = defaults.mcp;
	const mcpOpen = sectionOpen(props.sections.mcp, mcpDefaultOpen);
	const shownServers = mcpOpen
		? servers
		: servers.filter((server) => pinned.has(mcpResourceId(server.name)));
	const order = [
		...groups.flatMap(visibleRows).map(resourceId),
		...shownServers.map((server) => mcpResourceId(server.name)),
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
						overDismissable={false}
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
		if (group.liveCount === 0 && group.total === 0) return null;
		const title =
			group.kind === "command"
				? t("resources.inspector.commandsSection")
				: t("resources.inspector.subagentsSection");
		const meta = [
			group.liveCount > 0 ? t("resources.inspector.active", { count: group.liveCount }) : null,
			group.total > 0 ? t("resources.inspector.finished", { count: group.total }) : null,
		]
			.filter((part) => part !== null)
			.join(" · ");
		const left = props.remaining?.[group.kind] ?? 0;
		const canLoadMore = left > 0 && !!props.onLoadMore;
		const paging = props.actions[`history:${group.kind}`];
		return (
			<section
				key={group.kind}
				data-testid={group.kind === "command" ? "resources-commands" : "resources-subagents"}
				data-open={group.open}
				data-focus-list={`resources:${group.kind}`}
				aria-label={title}
				className="col-span-full grid grid-cols-subgrid border-border-muted not-first:mt-panel-section not-first:border-t not-first:pt-panel-section"
			>
				<SectionHeader
					section={group.kind}
					icon={group.kind === "command" ? RiTerminalBoxLine : RiRobot2Line}
					title={title}
					meta={meta}
					active={
						group.liveCount > 0 ? t("resources.inspector.active", { count: group.liveCount }) : null
					}
					tally={!group.fold && group.total > 0 ? group.fullTally : null}
					open={group.open}
					onToggle={() => props.onSectionChange(group.kind, !group.open, group.defaultOpen)}
				/>
				{group.live.map(row)}
				{group.above.map(row)}
				{group.fold && group.hidden > 0 ? (
					<FoldRow
						group={group}
						onToggle={() => props.onExpandedChange(group.kind, !group.expanded)}
					/>
				) : null}
				{group.expanded ? group.below.map(row) : null}
				{group.expanded && (group.fold ? group.hidden > 0 : canLoadMore) ? (
					<div className="col-span-full flex items-center gap-8 px-4">
						{canLoadMore ? (
							<Button
								variant="ghost"
								size="s"
								tabIndex={0}
								data-testid="resources-show-more"
								data-focus-slot={`resources-show-more:${group.kind}`}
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
						{group.fold ? (
							<Button
								variant="ghost"
								size="s"
								tabIndex={0}
								data-testid="resources-collapse"
								data-focus-slot={`resources-collapse:${group.kind}`}
								data-kind={group.kind}
								onClick={() => props.onExpandedChange(group.kind, false)}
							>
								{t("resources.inspector.collapse")}
							</Button>
						) : null}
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
			className="inline-flex shrink-0 items-center gap-4 whitespace-nowrap text-text-muted tr-text-metadata"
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
	) : props.working || liveCount > 0 ? (
		<span
			data-testid="resources-summary"
			data-working={props.working || undefined}
			className="inline-flex shrink-0 items-center gap-4 whitespace-nowrap text-text-default tr-text-metadata"
		>
			<span aria-hidden className="size-6 rounded-full bg-primary motion-safe:animate-working" />
			{props.working && liveCount > 0
				? t("resources.inspector.workingActive", { count: liveCount })
				: props.working
					? t("resources.inspector.working")
					: t("resources.inspector.active", { count: liveCount })}
		</span>
	) : (
		<span
			data-testid="resources-summary"
			className="shrink-0 whitespace-nowrap text-text-muted tr-text-metadata"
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
						shown={shownServers}
						open={mcpOpen}
						onToggle={() => props.onSectionChange("mcp", !mcpOpen, mcpDefaultOpen)}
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
