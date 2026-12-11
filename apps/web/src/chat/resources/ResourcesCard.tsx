import {
	RiArrowRightSLine,
	RiLoader4Line,
	RiRobot2Line,
	RiTerminalBoxLine,
} from "@remixicon/react";
import type { BackgroundCommandSummary, SubagentResourceSummary } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import {
	actionKey,
	type Resource,
	type ResourceActions,
	type ResourceOpenTarget,
	ResourceRow,
	type ResourcesStaleness,
	resourceOpenTarget,
	sortLive,
	toResources,
} from "./resourceRow";

export type ResourcesCardKind = "command" | "subagent" | "all";

export function ResourcesCard({
	kind,
	commands,
	subagents,
	now,
	authoritative,
	staleness = null,
	actions,
	onInspect,
	onOpenResources,
	onStopCommand,
	onStopSubagent,
	onStopAll,
}: {
	kind: ResourcesCardKind;
	commands: BackgroundCommandSummary[];
	subagents: SubagentResourceSummary[];
	now: number;
	authoritative: boolean;
	staleness?: ResourcesStaleness | null;
	actions: ResourceActions;
	onInspect: (target: ResourceOpenTarget) => void;
	onOpenResources: () => void;
	onStopCommand: (commandId: string) => void;
	onStopSubagent: (childSessionId: string) => void;
	onStopAll?: () => void;
}) {
	const t = useT();
	const rows = sortLive(
		toResources(kind === "subagent" ? [] : commands, kind === "command" ? [] : subagents),
	);
	const stop = (resource: Resource) =>
		resource.kind === "command"
			? onStopCommand(resource.summary.id)
			: onStopSubagent(resource.summary.childSessionId);
	const Icon = kind === "command" ? RiTerminalBoxLine : RiRobot2Line;
	const title =
		kind === "command"
			? t("resources.inspector.commandsSection")
			: kind === "subagent"
				? t("resources.inspector.subagentsSection")
				: t("resources.inspector.title");
	const count = authoritative
		? t("resources.dock.active", { count: rows.length })
		: staleness === "disconnected"
			? t("resources.dock.activeReconnecting", { count: rows.length })
			: staleness === "refreshFailed" || staleness === "unavailable"
				? t("resources.dock.activeOutOfDate", { count: rows.length })
				: t("resources.dock.activeUpdating", { count: rows.length });
	const canStopAll = kind !== "command" && subagents.length > 0 && onStopAll !== undefined;
	return (
		<div data-testid="resources-card" data-kind={kind} className="flex min-w-0 flex-col gap-2">
			<div className="flex min-h-28 items-center gap-8 px-8 text-text-muted tr-text-metadata">
				{authoritative ? (
					<Icon className="size-14 shrink-0" />
				) : (
					<RiLoader4Line className="size-14 shrink-0 animate-spin motion-reduce:animate-none" />
				)}
				<span className="text-text-default">{title}</span>
				<span className="min-w-0 truncate">{count}</span>
				<span className="flex-1" />
				{canStopAll ? (
					<Button
						variant="ghost"
						size="s"
						data-testid="resources-card-stop-all"
						disabled={!authoritative || !!actions.all?.pending}
						onClick={onStopAll}
					>
						{t("resources.inspector.stopAll")}
					</Button>
				) : null}
			</div>
			<ul className="flex flex-col gap-2 border-border-default border-y py-4">
				{rows.map((resource) => (
					<ResourceRow
						key={actionKey(resource)}
						resource={resource}
						now={now}
						authoritative={authoritative}
						action={actions[actionKey(resource)]}
						stopAllPending={!!actions.all?.pending}
						onSelect={() => onInspect(resourceOpenTarget(resource))}
						onStop={() => stop(resource)}
					/>
				))}
			</ul>
			<button
				type="button"
				data-testid="resources-card-open"
				onClick={onOpenResources}
				className="flex min-h-28 items-center justify-end gap-4 rounded-sm px-8 text-text-muted tr-text-metadata hover:bg-control-bg-hovered hover:text-text-default focus-visible:focus-ring"
			>
				{t("resources.dock.open")}
				<RiArrowRightSLine className="size-14 shrink-0" />
			</button>
		</div>
	);
}
