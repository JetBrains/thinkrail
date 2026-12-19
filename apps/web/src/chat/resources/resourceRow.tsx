import {
	RiCheckboxBlankCircleFill,
	RiCheckboxCircleFill,
	RiCloseCircleFill,
	RiIndeterminateCircleLine,
	RiLoader4Line,
	RiQuestionFill,
	RiRobot2Line,
	RiShutDownLine,
	RiStopFill,
	RiTerminalBoxLine,
	RiTimeLine,
} from "@remixicon/react";
import {
	type BackgroundCommandStatus,
	type BackgroundCommandSummary,
	type CommandPort,
	compareResourceHistory,
	type DelegationRunStatus,
	openSubagentQuestion,
	type ResourceRecord,
	resourceHistoryCursor,
	resourceRecordId,
	type SubagentResourceSummary,
} from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";
import type { KeyboardEvent, ReactElement, ReactNode } from "react";
import { IsolatedRowBadge, isolatedAccessible } from "./isolated";
import { PortChip } from "./ports";

export type ResourceAction = { pending: boolean; error: string | null };
export type ResourceActions = Record<string, ResourceAction>;

export type Resource = ResourceRecord;

export type ResourcesStaleness = "disconnected" | "refreshFailed" | "unavailable" | "refreshing";

export type ResourceState =
	| "working"
	| "needs-you"
	| "queued"
	| "stopping"
	| "done"
	| "failed"
	| "stopped"
	| "interrupted";

export type ResourceTarget =
	| { kind: "command"; id: string }
	| { kind: "subagent"; childSessionId: string };

export function resourceTarget(resource: Resource): ResourceTarget {
	return resource.kind === "command"
		? { kind: "command", id: resource.summary.id }
		: { kind: "subagent", childSessionId: resource.summary.childSessionId };
}

export const resourceId: (resource: Resource) => string = resourceRecordId;

export function actionKey(resource: Resource): string {
	return `${resource.kind}:${resourceId(resource)}`;
}

export function commandState(
	status: BackgroundCommandStatus,
	exitCode: number | null | undefined,
): ResourceState {
	if (status === "running") return "working";
	if (status === "stopping") return "stopping";
	if (status === "stopped") return "stopped";
	if (status === "error") return "failed";
	return exitCode === 0 ? "done" : "failed";
}

export function subagentState(status: DelegationRunStatus): ResourceState {
	switch (status) {
		case "queued":
			return "queued";
		case "running":
			return "working";
		case "completed":
			return "done";
		case "error":
			return "failed";
		case "aborted":
			return "stopped";
	}
}

export function resourceState(resource: Resource): ResourceState {
	if (resource.summary.interrupted) return "interrupted";
	if (resource.kind === "command")
		return commandState(resource.summary.status, resource.summary.exitCode);
	const state = subagentState(resource.summary.status);
	return state === "working" && openSubagentQuestion(resource.summary)?.route === "user"
		? "needs-you"
		: state;
}

export function isLiveState(state: ResourceState): boolean {
	return state === "working" || state === "needs-you" || state === "queued" || state === "stopping";
}

export function livePorts(resource: Resource): readonly CommandPort[] {
	if (resource.kind !== "command" || !isLiveState(resourceState(resource))) return [];
	return resource.summary.ports ?? [];
}

export function startedAt(resource: Resource): number {
	return resource.kind === "command"
		? resource.summary.startedAt
		: Date.parse(resource.summary.createdAt);
}

export function toResources(
	commands: readonly BackgroundCommandSummary[],
	subagents: readonly SubagentResourceSummary[],
): Resource[] {
	return [
		...commands.map((summary): Resource => ({ kind: "command", summary })),
		...subagents.map((summary): Resource => ({ kind: "subagent", summary })),
	];
}

/** Oldest start first, regardless of live state, so a row never jumps when it starts or stops. */
export function sortLive(resources: readonly Resource[]): Resource[] {
	return resources.slice().sort((a, b) => startedAt(a) - startedAt(b));
}

export function sortSettled(resources: readonly Resource[]): Resource[] {
	return resources
		.slice()
		.sort((a, b) => compareResourceHistory(resourceHistoryCursor(a), resourceHistoryCursor(b)));
}

export type ResourceOpenIntent = "preview" | "keep";

export interface ResourceOpenTarget {
	resource: "command" | "subagent" | "mcp";
	resourceId: string;
	name?: string | undefined;
}

export function resourceOpenTarget(resource: Resource): ResourceOpenTarget {
	return resource.kind === "command"
		? { resource: "command", resourceId: resource.summary.id, name: resource.summary.name }
		: {
				resource: "subagent",
				resourceId: resource.summary.childSessionId,
				name: resource.summary.roleName,
			};
}

export function resourceName(t: Translator, resource: Resource): string {
	return resource.kind === "command"
		? resource.summary.name
		: (resource.summary.roleName ?? t("resources.subagent.defaultName"));
}

export function resourceActivity(t: Translator, resource: Resource): string {
	if (resource.kind === "command") return resource.summary.command;
	const question =
		subagentState(resource.summary.status) === "working"
			? openSubagentQuestion(resource.summary)
			: undefined;
	if (!question) return resource.summary.task;
	return question.route === "user"
		? t("resources.question.asksYou", { question: question.question })
		: t("resources.question.asksParent", { question: question.question });
}

export function stateLabel(t: Translator, state: ResourceState, kind: Resource["kind"]): string {
	switch (state) {
		case "working":
			return kind === "command" ? t("resources.state.running") : t("resources.state.working");
		case "needs-you":
			return t("resources.state.needsYou");
		case "queued":
			return t("resources.state.queued");
		case "stopping":
			return t("resources.state.stopping");
		case "done":
			return t("resources.state.done");
		case "failed":
			return t("resources.state.failed");
		case "stopped":
			return t("resources.state.stopped");
		case "interrupted":
			return t("resources.state.interrupted");
	}
}

export function formatElapsed(t: Translator, ms: number): string {
	const minutes = Math.max(0, Math.floor(ms / 60_000));
	if (minutes < 1) return t("resources.elapsed.underMinute");
	if (minutes < 60) return t("resources.elapsed.minutes", { minutes });
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	return rest === 0
		? t("resources.elapsed.hours", { hours })
		: t("resources.elapsed.hoursMinutes", { hours, minutes: rest });
}

function runMs(resource: Resource, now: number): number | null {
	const state = resourceState(resource);
	if (state === "queued") return null;
	if (isLiveState(state)) {
		const start = startedAt(resource);
		return Number.isFinite(start) ? now - start : null;
	}
	if (resource.kind === "subagent") return resource.summary.durationMs ?? null;
	const { startedAt: start, finishedAt: end } = resource.summary;
	return end === undefined ? null : end - start;
}

export function elapsedLabel(t: Translator, resource: Resource, now: number): string | null {
	const ms = runMs(resource, now);
	return ms === null ? null : formatElapsed(t, ms);
}

const STATE_TEXT: Record<ResourceState, string> = {
	working: "text-primary",
	"needs-you": "text-feedback-warning",
	queued: "text-text-subtle",
	stopping: "text-text-subtle",
	done: "text-feedback-success",
	failed: "text-feedback-error",
	stopped: "text-text-subtle",
	interrupted: "text-text-subtle",
};

const STATE_DOT: Record<ResourceState, string> = {
	working: "bg-primary",
	"needs-you": "bg-feedback-warning",
	queued: "bg-text-subtle",
	stopping: "bg-text-subtle",
	done: "bg-feedback-success",
	failed: "bg-feedback-error",
	stopped: "bg-text-subtle",
	interrupted: "bg-text-subtle",
};

export const CARD_LIST = "grid grid-cols-[auto_fit-content(45%)_minmax(0,1fr)_auto] gap-x-8";
export const ROSTER_LIST =
	"grid grid-cols-[auto_fit-content(34%)_minmax(0,1fr)_auto_auto_auto] gap-x-8";
export const ROSTER_TREE_LIST =
	"grid grid-cols-[auto_auto_fit-content(34%)_minmax(0,1fr)_auto_auto_auto] gap-x-8";
export const LIST_ROW = "col-span-full grid grid-cols-subgrid";

function StateIcon({ state }: { state: ResourceState }) {
	return <StateGlyph state={state} className={cn("size-12 shrink-0", STATE_TEXT[state])} />;
}

export function ListStateIcon({ state, row = false }: { state: ResourceState; row?: boolean }) {
	const box = row ? "size-14" : "size-12";
	return (
		<span aria-hidden className={cn("flex shrink-0 items-center justify-center", box)}>
			{state === "working" ? (
				<span className="size-6 rounded-full bg-primary motion-safe:animate-working" />
			) : (
				<StateGlyph
					state={state}
					className={cn(box, state === "needs-you" ? "text-feedback-warning" : "text-text-subtle")}
				/>
			)}
		</span>
	);
}

function StateGlyph({ state, className }: { state: ResourceState; className: string }) {
	switch (state) {
		case "done":
			return <RiCheckboxCircleFill className={className} />;
		case "failed":
			return <RiCloseCircleFill className={className} />;
		case "stopped":
			return <RiIndeterminateCircleLine className={className} />;
		case "interrupted":
			return <RiShutDownLine className={className} />;
		case "needs-you":
			return <RiQuestionFill className={className} />;
		case "queued":
			return <RiTimeLine className={className} />;
		case "stopping":
			return <RiLoader4Line className={cn(className, "animate-spin motion-reduce:animate-none")} />;
		case "working":
			return (
				<RiCheckboxBlankCircleFill
					className={cn(className, "size-8 motion-safe:animate-working")}
				/>
			);
	}
}

export function StateText({ state, kind }: { state: ResourceState; kind: Resource["kind"] }) {
	const t = useT();
	return (
		<span className={cn("inline-flex items-center gap-4 whitespace-nowrap", STATE_TEXT[state])}>
			<StateIcon state={state} />
			{stateLabel(t, state, kind)}
		</span>
	);
}

export function ExitBadge({ exitCode }: { exitCode: number }) {
	const t = useT();
	return (
		<span
			className={cn(
				"shrink-0 rounded-xs border px-4 tr-code-text-small",
				exitCode === 0
					? "border-feedback-success-muted text-feedback-success"
					: "border-feedback-error-muted text-feedback-error",
			)}
		>
			{t("resources.row.exit", { code: exitCode })}
		</span>
	);
}

export function KindGlyph({
	kind,
	state,
	className,
	dotRingClassName = "ring-container-elevated-bg",
}: {
	kind: Resource["kind"];
	state: ResourceState;
	className?: string;
	dotRingClassName?: string;
}) {
	const Icon = kind === "command" ? RiTerminalBoxLine : RiRobot2Line;
	return (
		<span
			className={cn("relative inline-flex size-16 shrink-0 items-center justify-center", className)}
		>
			<Icon className="size-14 text-text-muted" />
			<span
				aria-hidden
				className={cn(
					"-right-2 -bottom-2 absolute size-6 rounded-full ring-2",
					dotRingClassName,
					STATE_DOT[state],
				)}
			/>
		</span>
	);
}

function RowActionButton({
	label,
	testId,
	disabled,
	danger,
	compact,
	onClick,
	children,
}: {
	label: string;
	testId: string;
	disabled?: boolean;
	danger?: boolean;
	compact?: boolean;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<button
			type="button"
			data-testid={testId}
			aria-label={label}
			title={label}
			disabled={disabled}
			onClick={(event) => {
				event.stopPropagation();
				onClick();
			}}
			className={cn(
				"inline-flex shrink-0 items-center justify-center rounded-sm text-text-muted hover:bg-control-bg hover:text-text-default focus-visible:focus-ring-inset disabled:text-control-disabled-text",
				compact ? "size-20" : "size-24",
				danger && "hover:bg-feedback-error-subtle hover:text-feedback-error",
			)}
		>
			{children}
		</button>
	);
}

export interface TreePosition {
	level: number;
	posinset: number;
	setsize: number;
	expanded?: boolean | undefined;
}

export interface DescendantPill {
	hidden: number;
	worst: ResourceState | null;
}

export interface ResourceRowProps {
	resource: Resource;
	now: number;
	authoritative: boolean;
	action: ResourceAction | undefined;
	stopAllPending?: boolean;
	selected?: boolean;
	role?: "treeitem" | "listitem";
	tree?: TreePosition | undefined;
	twisty?: ReactNode;
	pill?: DescendantPill | undefined;
	stopLabel?: string | undefined;
	onSelect: () => void;
	onKeep?: () => void;
	onStop: () => void;
	wrapTrigger?: ((trigger: ReactElement) => ReactNode) | undefined;
}

function PillBadge({ pill }: { pill: DescendantPill }) {
	const t = useT();
	return (
		<span
			aria-hidden
			data-testid="resource-descendants"
			data-worst={pill.worst ?? undefined}
			className="inline-flex shrink-0 items-center gap-2 rounded-full border border-border-default px-4 text-text-subtle tr-text-metadata tabular-nums"
		>
			{pill.worst ? <ListStateIcon state={pill.worst} /> : null}
			{t("resources.tree.pill", { count: pill.hidden })}
		</span>
	);
}

function pillLabel(t: Translator, pill: DescendantPill, kind: Resource["kind"]): string {
	return pill.worst
		? t("resources.tree.hiddenWorst", {
				count: pill.hidden,
				state: stateLabel(t, pill.worst, kind),
			})
		: t("resources.tree.hidden", { count: pill.hidden });
}

const ACCESSIBLE_ACTIVITY_LIMIT = 80;

function accessibleName(
	t: Translator,
	name: string,
	activity: string,
	state: string,
	elapsed: string | null,
): string {
	const trimmed =
		activity.length > ACCESSIBLE_ACTIVITY_LIMIT
			? `${activity.slice(0, ACCESSIBLE_ACTIVITY_LIMIT - 1)}…`
			: activity;
	return elapsed
		? t("resources.row.accessibleNameElapsed", { name, activity: trimmed, state, elapsed })
		: t("resources.row.accessibleName", { name, activity: trimmed, state });
}

export function ResourceRow({
	resource,
	now,
	authoritative,
	action,
	stopAllPending = false,
	selected = false,
	role = "listitem",
	tree,
	twisty,
	pill,
	stopLabel,
	onSelect,
	onKeep,
	onStop,
	wrapTrigger,
}: ResourceRowProps) {
	const t = useT();
	const state = resourceState(resource);
	const live = isLiveState(state);
	const id = resourceId(resource);
	const name = resourceName(t, resource);
	const activity = resourceActivity(t, resource);
	const elapsed = elapsedLabel(t, resource, now);
	const shownPill = pill && pill.hidden > 0 ? pill : undefined;
	const byYou = resource.kind === "subagent" && resource.summary.startedBy === "user";
	const isolated = resource.kind === "subagent" ? resource.summary.isolated : undefined;
	const baseLabel = accessibleName(
		t,
		byYou ? t("resources.row.byYouName", { name }) : name,
		activity,
		stateLabel(t, state, resource.kind),
		elapsed,
	);
	const rowLabel = isolated ? `${baseLabel}, ${isolatedAccessible(t, isolated, live)}` : baseLabel;
	const label = shownPill ? `${rowLabel}, ${pillLabel(t, shownPill, resource.kind)}` : rowLabel;
	const exitCode = resource.kind === "command" ? resource.summary.exitCode : undefined;
	const option = role === "treeitem";
	const nested = option && twisty !== undefined;
	const ports = option ? livePorts(resource) : [];
	const titled = option && !wrapTrigger;
	const wrap = (trigger: ReactElement) => (wrapTrigger ? wrapTrigger(trigger) : trigger);
	const stopDisabled =
		!authoritative ||
		state === "stopping" ||
		!!action?.pending ||
		(resource.kind === "subagent" && stopAllPending);
	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.target !== event.currentTarget) return;
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			onSelect();
		}
	};
	const cardError = option ? null : action?.error;
	const cells = (
		<>
			<ListStateIcon state={state} row={option} />
			<span
				className={cn(
					"min-w-0 truncate",
					option
						? cn("tr-text-ui", live ? "text-text-default" : "text-text-muted")
						: live
							? "tr-title-compact text-text-default"
							: "text-text-muted tr-text-metadata",
				)}
				title={titled ? name : undefined}
			>
				{name}
			</span>
			<span
				className={cn(
					"flex min-w-0 items-center gap-4 text-text-muted tr-text-metadata",
					cardError && "text-feedback-error",
				)}
			>
				<span
					className={cn("min-w-0 truncate", resource.kind === "command" && "tr-code-text-small")}
					title={titled ? activity : undefined}
				>
					{cardError ?? activity}
				</span>
				{byYou ? (
					<span
						aria-hidden
						data-testid="resource-by-you"
						className="shrink-0 rounded-full border border-border-default px-4 text-text-subtle tr-text-metadata"
					>
						{t("resources.row.byYou")}
					</span>
				) : null}
				{isolated ? <IsolatedRowBadge summary={isolated} live={live} /> : null}
				{shownPill ? <PillBadge pill={shownPill} /> : null}
			</span>
			<span
				className={cn(
					"justify-self-end whitespace-nowrap text-right tr-text-metadata tabular-nums",
					state === "working" ? "text-primary" : "text-text-subtle",
					live && "group-hover:invisible group-focus-within:invisible in-data-hint-mode:invisible",
					live && (option ? "min-w-24" : "min-w-20"),
					option && "col-start-5",
				)}
			>
				{elapsed}
			</span>
			{option && exitCode !== undefined && exitCode !== null && exitCode !== 0 ? (
				<span className="whitespace-nowrap text-text-subtle tr-code-text-small">
					{t("resources.row.exit", { code: exitCode })}
				</span>
			) : null}
		</>
	);
	const actions = live ? (
		<span
			data-hint-reveal="inline-flex"
			className={cn(
				"row-start-1 hidden items-center justify-self-end group-hover:inline-flex group-focus-within:inline-flex",
				nested ? "col-start-6" : option ? "col-start-5" : "col-start-4",
			)}
		>
			<RowActionButton
				label={
					action?.pending
						? t("resources.action.stopping")
						: (stopLabel ?? t("resources.action.stop"))
				}
				testId="resource-stop"
				disabled={stopDisabled}
				danger
				compact
				onClick={onStop}
			>
				<RiStopFill className="size-14" />
			</RowActionButton>
		</span>
	) : null;
	const dataAttributes = {
		"data-testid": resource.kind === "command" ? "resource-command" : "resource-subagent",
		"data-resource-id": id,
		"data-status": resource.summary.status,
		"data-state": state,
	};

	if (option) {
		return (
			<div
				role="none"
				{...dataAttributes}
				data-focus-row={id}
				data-level={tree?.level ?? 1}
				data-selected={selected || undefined}
				className={cn(
					LIST_ROW,
					"group min-h-panel-row min-w-0 items-center rounded-sm px-8 hover:bg-control-bg-hovered",
					selected && "bg-control-bg-selected",
				)}
			>
				{twisty}
				{wrap(
					<div
						role="treeitem"
						data-focus-row-primary
						aria-selected={selected}
						aria-label={label}
						aria-level={tree?.level ?? 1}
						aria-posinset={tree?.posinset}
						aria-setsize={tree?.setsize}
						aria-expanded={tree?.expanded}
						tabIndex={0}
						onClick={onSelect}
						onDoubleClick={onKeep}
						onKeyDown={onKeyDown}
						className={cn(
							nested ? "col-[2/-1] grid grid-cols-subgrid" : LIST_ROW,
							"row-start-1 min-w-0 cursor-default items-center rounded-sm focus-visible:focus-ring",
						)}
					>
						{cells}
						{action?.error ? (
							<span
								role="alert"
								className="col-[2/-1] break-words text-feedback-error tr-text-metadata"
							>
								{action.error}
							</span>
						) : null}
					</div>,
				)}
				{ports.length > 0 ? (
					<PortChip
						ports={ports}
						className={cn(nested ? "col-start-5" : "col-start-4", "row-start-1")}
					/>
				) : null}
				{actions}
			</div>
		);
	}
	return (
		<li
			{...dataAttributes}
			className={cn(
				LIST_ROW,
				"group h-panel-row min-w-0 items-center rounded-sm hover:bg-control-bg-hovered",
			)}
		>
			{wrap(
				<button
					type="button"
					data-testid="resource-inspect"
					aria-label={label}
					title={action?.error ?? undefined}
					onClick={(event) => {
						if (event.detail <= 1) onSelect();
					}}
					onDoubleClick={onKeep}
					className={cn(
						LIST_ROW,
						"row-start-1 h-panel-row min-w-0 items-center rounded-sm px-4 text-left focus-visible:focus-ring-inset",
					)}
				>
					{cells}
				</button>,
			)}
			{actions}
			{action?.error ? (
				<span role="alert" className="sr-only">
					{action.error}
				</span>
			) : null}
		</li>
	);
}
