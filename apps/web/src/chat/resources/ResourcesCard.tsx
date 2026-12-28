import {
	type RemixiconComponentType,
	RiAlertLine,
	RiCloseLine,
	RiLayoutRightLine,
	RiLoader4Line,
	RiPlugLine,
	RiPushpinFill,
	RiPushpinLine,
	RiRobot2Line,
	RiTerminalBoxLine,
} from "@remixicon/react";
import type {
	BackgroundCommandSummary,
	McpServerResourceSummary,
	ResourceKind,
	SubagentResourceSummary,
} from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button, IconButton, withIconClass } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";
import type { ReactElement, ReactNode, Ref } from "react";
import { mcpNeedsAction } from "@/lib";
import { buildDelegationTree, descendants, liveDescendants, type TreeNode } from "./delegationTree";
import { McpCardRow, type McpUsage, mcpOpenTarget } from "./mcpRow";
import type { ResourceDetailSubject } from "./ResourceDetailHeader";
import {
	actionKey,
	CARD_LIST,
	isLiveState,
	type ResourceActions,
	type ResourceOpenIntent,
	type ResourceOpenTarget,
	ResourceRow,
	type ResourcesStaleness,
	type RosterResource,
	resourceName,
	resourceOpenTarget,
	resourceState,
	toResources,
} from "./resourceRow";
import { type ResourcePreview, RowPreview } from "./rowPreview";
import { subtreeStopLabel } from "./treeLabels";

function isLiveCommand(summary: BackgroundCommandSummary): boolean {
	return isLiveState(resourceState({ kind: "command", summary }));
}

export type ResourcesCardColumn = ResourceKind | "mcp";
export type ResourcesCardPlacement = "floating" | "docked";

const PinnedIcon = withIconClass(RiPushpinFill, "text-primary");

const LAYOUT = {
	1: {
		grid: "grid-cols-1",
		divider: "",
		stackedOnly: "hidden",
		sideBySideOnly: "flex",
	},
	2: {
		grid: "grid-cols-1 @[560px]:grid-cols-2",
		divider: "border-t @[560px]:border-t-0 @[560px]:border-l",
		stackedOnly: "@[560px]:hidden",
		sideBySideOnly: "hidden @[560px]:flex",
	},
	3: {
		grid: "grid-cols-1 @[900px]:grid-cols-3",
		divider: "border-t @[900px]:border-t-0 @[900px]:border-l",
		stackedOnly: "@[900px]:hidden",
		sideBySideOnly: "hidden @[900px]:flex",
	},
} as const;

export interface ResourcesCardProps {
	placement: ResourcesCardPlacement;
	pinned: boolean;
	highlight: ResourcesCardColumn | null;
	commands: BackgroundCommandSummary[];
	childCommands: BackgroundCommandSummary[];
	subagents: SubagentResourceSummary[];
	mcpServers?: McpServerResourceSummary[] | null;
	mcpUsage?: Readonly<Record<string, McpUsage>> | undefined;
	now: number;
	authoritative: boolean;
	staleness?: ResourcesStaleness | null;
	actions: ResourceActions;
	pinRef?: Ref<HTMLButtonElement> | undefined;
	preview?: ResourcePreview | undefined;
	previewSide?: "top" | "bottom" | undefined;
	onOpen: (target: ResourceOpenTarget, intent: ResourceOpenIntent) => void;
	onOpenAll: () => void;
	onTogglePin: () => void;
	onClose: () => void;
	onOpenMcpSettings: () => void;
	onStopCommand: (commandId: string) => void;
	onStopSubagent: (childSessionId: string) => void;
	onStopBatch?: ((batchId: string) => void) | undefined;
}

interface ColumnModel {
	kind: ResourcesCardColumn;
	icon: RemixiconComponentType;
	title: string;
	count: number;
	toggle?: ReactNode;
	rows: ReactNode[];
}

function CardTools({
	placement,
	pinned,
	authoritative,
	staleness,
	pinRef,
	spacer,
	onOpenAll,
	onTogglePin,
	onClose,
}: Pick<
	ResourcesCardProps,
	| "placement"
	| "pinned"
	| "authoritative"
	| "staleness"
	| "pinRef"
	| "onOpenAll"
	| "onTogglePin"
	| "onClose"
> & { spacer?: boolean }) {
	const t = useT();
	const testId = (id: string) => (spacer ? undefined : id);
	const outOfDate = staleness === "refreshFailed" || staleness === "unavailable";
	return (
		<span
			aria-hidden={spacer || undefined}
			inert={spacer || undefined}
			className={cn(
				"flex h-panel-row shrink-0 items-center gap-2",
				spacer ? "invisible" : "absolute top-0 right-0 pr-2",
			)}
		>
			{authoritative ? null : (
				<span
					data-testid={testId("resources-card-staleness")}
					data-staleness={staleness ?? "loading"}
					className="inline-flex items-center gap-4 px-4 text-text-muted tr-text-metadata"
				>
					{outOfDate ? (
						<RiAlertLine className="size-12 text-feedback-warning" aria-hidden />
					) : (
						<RiLoader4Line
							className="size-12 animate-spin motion-reduce:animate-none"
							aria-hidden
						/>
					)}
					{staleness === "disconnected"
						? t("resources.inspector.reconnecting")
						: outOfDate
							? t("resources.inspector.outOfDate")
							: t("resources.inspector.updating")}
				</span>
			)}
			<Button
				variant="ghost"
				size="s"
				iconLeft={RiLayoutRightLine}
				data-testid={testId("resources-card-open-all")}
				onClick={onOpenAll}
			>
				{t("resources.card.openAll")}
			</Button>
			<IconButton
				variant="ghost"
				size="s"
				icon={pinned ? PinnedIcon : RiPushpinLine}
				label={pinned ? t("resources.card.unpin") : t("resources.card.pin")}
				aria-pressed={pinned}
				{...(spacer || !pinRef ? {} : { ref: pinRef })}
				data-testid={testId("resources-card-pin")}
				onClick={onTogglePin}
			/>
			{placement === "docked" ? null : (
				<IconButton
					variant="ghost"
					size="s"
					icon={RiCloseLine}
					label={t("common.close")}
					data-testid={testId("resources-card-close")}
					onClick={onClose}
				/>
			)}
		</span>
	);
}

export function ResourcesCard(props: ResourcesCardProps) {
	const t = useT();
	const stop = (resource: RosterResource) => {
		if (resource.kind === "batch") props.onStopBatch?.(resource.summary.id);
		else if (resource.kind === "command") props.onStopCommand(resource.summary.id);
		else props.onStopSubagent(resource.summary.childSessionId);
	};
	const { preview } = props;
	const previewOn = (subject: ResourceDetailSubject, target: ResourceOpenTarget) =>
		preview
			? (trigger: ReactElement) => (
					<RowPreview
						preview={preview}
						subject={subject}
						target={target}
						side={props.previewSide ?? "top"}
						onEscape={props.placement === "floating" ? props.onClose : undefined}
						now={props.now}
					>
						{trigger}
					</RowPreview>
				)
			: undefined;
	const row = (node: TreeNode) => {
		const { resource } = node;
		const target = resourceOpenTarget(resource, t);
		const hidden = descendants(node).length;
		return (
			<ResourceRow
				key={actionKey(resource)}
				resource={resource}
				now={props.now}
				authoritative={props.authoritative}
				action={props.actions[actionKey(resource)]}
				stopAllPending={!!props.actions.all?.pending}
				pill={{ hidden, worst: null }}
				stopLabel={subtreeStopLabel(t, resourceName(t, resource), liveDescendants(node))}
				onSelect={() => props.onOpen(target, "preview")}
				onKeep={() => props.onOpen(target, "keep")}
				onStop={() => stop(resource)}
				wrapTrigger={resource.kind === "batch" ? undefined : previewOn(resource, target)}
			/>
		);
	};
	const workColumn = (kind: ResourceKind): ColumnModel | null => {
		const command = kind === "command";
		const live = command ? props.commands : props.subagents;
		if (live.length === 0) return null;
		const roots = buildDelegationTree(
			command
				? toResources(props.commands, [])
				: toResources(props.childCommands.filter(isLiveCommand), props.subagents),
		);
		return {
			kind,
			icon: command ? RiTerminalBoxLine : RiRobot2Line,
			title: command
				? t("resources.inspector.commandsSection")
				: t("resources.inspector.subagentsSection"),
			count: live.length,
			rows: roots.map(row),
		};
	};
	const columns = [workColumn("subagent"), workColumn("command")].filter(
		(column): column is ColumnModel => column !== null,
	);
	const usage = props.mcpUsage;
	const usageOf = (name: string) => (usage && Object.hasOwn(usage, name) ? usage[name] : undefined);
	const shown = (props.mcpServers ?? []).filter((server) => mcpNeedsAction(server.state));
	if (props.mcpServers && shown.length > 0) {
		const unused = props.mcpServers.filter(
			(server) => (usageOf(server.name)?.calls ?? 0) === 0 && !mcpNeedsAction(server.state),
		).length;
		columns.push({
			kind: "mcp",
			icon: RiPlugLine,
			title: t("resources.mcp.title"),
			count: shown.length,
			toggle:
				unused > 0 ? (
					<button
						type="button"
						data-testid="resources-card-unused"
						title={t("resources.card.unusedHint", { count: unused })}
						onClick={props.onOpenMcpSettings}
						className="min-w-0 truncate rounded-xs px-2 text-text-subtle tr-text-metadata hover:text-text-default focus-visible:focus-ring"
					>
						{t("resources.card.unused", { count: unused })}
					</button>
				) : null,
			rows: shown.map((server) => {
				const target = mcpOpenTarget(server);
				return (
					<McpCardRow
						key={server.name}
						server={server}
						usage={usageOf(server.name)}
						now={props.now}
						onOpen={(intent) => props.onOpen(target, intent)}
						wrapTrigger={previewOn({ kind: "mcp", server }, target)}
					/>
				);
			}),
		});
	}
	if (columns.length === 0) return null;
	const layout = LAYOUT[columns.length === 3 ? 3 : columns.length === 2 ? 2 : 1];
	const spacer = <CardTools {...props} spacer />;
	return (
		<section
			data-testid="resources-card"
			data-pinned={props.pinned}
			data-placement={props.placement}
			aria-label={t("resources.inspector.title")}
			data-preview-boundary
			className="@container relative min-w-0"
		>
			<div className={cn("grid", layout.grid)}>
				{columns.map((column, index) => {
					const highlighted = props.highlight === column.kind;
					return (
						<div
							key={column.kind}
							data-testid="resources-card-column"
							data-kind={column.kind}
							data-highlighted={highlighted}
							className={cn(
								"relative min-w-0 border-border-default pb-4",
								index > 0 && layout.divider,
								highlighted &&
									columns.length > 1 &&
									"before:absolute before:inset-x-0 before:top-0 before:h-2 before:bg-border-default",
							)}
						>
							<div className="flex h-panel-row min-w-0 items-center gap-4 px-8">
								<column.icon aria-hidden className="size-12 shrink-0 text-text-muted" />
								<h3
									className={cn(
										"min-w-0 truncate tr-text-emphasis",
										highlighted ? "text-text-default" : "text-text-subtle",
									)}
								>
									{column.title}
								</h3>
								<span className="shrink-0 text-text-muted tr-text-metadata tabular-nums">
									{column.count}
								</span>
								{column.toggle}
								<span className="min-w-0 flex-1" />
								{index === 0 ? (
									<span className={cn("shrink-0", layout.stackedOnly)}>{spacer}</span>
								) : null}
								{index === columns.length - 1 ? (
									<span className={cn("shrink-0", layout.sideBySideOnly)}>{spacer}</span>
								) : null}
							</div>
							<ul className={cn(CARD_LIST, "px-4")}>{column.rows}</ul>
						</div>
					);
				})}
			</div>
			<CardTools {...props} />
		</section>
	);
}
