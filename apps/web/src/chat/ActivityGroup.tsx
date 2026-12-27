import {
	RiBrainLine as Brain,
	RiCheckLine as Check,
	RiArrowRightSLine as ChevronRight,
	RiStackLine as Layers,
	RiLoader4Line as Loader2,
	RiCloseLine as X,
} from "@remixicon/react";
import type { ToolRenderProps, ToolStatus } from "@thinkrail/extension-api/web";
import { type Translator, useT } from "@thinkrail/locales/react";
import { cn } from "@thinkrail/ui/utils";
import { useContext } from "react";
import { firstNonBlankLine } from "@/lib";
import type { ActivityBreadcrumbKind } from "./activityBreadcrumbs";
import { CONTENT_WIDTH_BREAKOUT } from "./contentWidth";
import { PendingExtUiContext, ToolPromptSlot } from "./ExtUiPrompt";
import { useFold } from "./foldState";
import type { ActivityStep, RoutineToolStep, ThinkingStep } from "./rows";
import { AnsweredBy } from "./sharedChat";
import { ToolRendererBody } from "./ToolRendererBody";
import { TranscriptItem } from "./TranscriptItem";
import { getToolSummary, getToolWidth, type ToolRegistry, useToolRegistry } from "./toolRegistry";

export function ActivityGroup({
	id,
	steps,
	live,
	workspaceRoot,
	onOpenFile,
}: {
	id: string;
	steps: ActivityStep[];
	live: boolean;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
}) {
	const t = useT();
	const registry = useToolRegistry();
	const flatSteps = flattenActivitySteps(steps);
	const single = flatSteps.length === 1 ? steps[0] : undefined;
	if (single)
		return single.kind === "thinking" ? (
			<ThinkingGroup
				id={single.id}
				thought={single}
				tools={single.tools}
				live={live}
				workspaceRoot={workspaceRoot}
				onOpenFile={onOpenFile}
			/>
		) : (
			<RoutineToolRow step={single} workspaceRoot={workspaceRoot} onOpenFile={onOpenFile} />
		);

	const settledSummary = summarizeSteps(t, steps);
	const summary = live ? liveActivityTicker(t, steps, workspaceRoot, registry) : settledSummary;
	const breadcrumb = splitSummary(settledSummary);
	return (
		<GroupDisclosure
			id={id}
			kind="activity"
			testId="activity-group"
			live={live}
			stepCount={flatSteps.length}
			icon={<Layers className="size-12 shrink-0" />}
			breadcrumbLabel={breadcrumb.label}
			breadcrumbMeta={breadcrumb.meta}
			summary={summary}
			awaiting={
				<AwaitingStep
					steps={flatSteps}
					parentId={id}
					workspaceRoot={workspaceRoot}
					onOpenFile={onOpenFile}
				/>
			}
		>
			{steps.map((step) => (
				<TranscriptItem key={step.id} id={step.id} className="rounded-sm">
					{step.kind === "thinking" ? (
						<ThinkingGroup
							id={step.id}
							parentId={id}
							thought={step}
							tools={step.tools}
							live={false}
							workspaceRoot={workspaceRoot}
							onOpenFile={onOpenFile}
						/>
					) : (
						<RoutineToolRow
							step={step}
							parentId={id}
							workspaceRoot={workspaceRoot}
							onOpenFile={onOpenFile}
						/>
					)}
				</TranscriptItem>
			))}
		</GroupDisclosure>
	);
}

export function ThinkingGroup({
	id,
	parentId,
	thought,
	tools,
	live,
	workspaceRoot,
	onOpenFile,
}: {
	id: string;
	parentId?: string;
	thought: ThinkingStep;
	tools: RoutineToolStep[];
	live: boolean;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
}) {
	const t = useT();
	const registry = useToolRegistry();
	const summary =
		tools.length > 0
			? live
				? liveActivityTicker(t, tools, workspaceRoot, registry)
				: summarizeSteps(t, tools)
			: t("chat.activity.chars", { chars: formatChars(thought.text.length) });
	return (
		<GroupDisclosure
			id={id}
			{...(parentId ? { parentId } : {})}
			kind="thinking"
			testId="thinking-group"
			live={live}
			stepCount={tools.length}
			icon={<Brain className="size-12 shrink-0" />}
			label={t("chat.activity.thinking")}
			headline={extractThinkingHeading(thought.text)}
			breadcrumbLabel={t("chat.activity.thinking")}
			breadcrumbMeta={summary}
			summary={summary}
			awaiting={
				<AwaitingStep
					steps={tools}
					parentId={id}
					workspaceRoot={workspaceRoot}
					onOpenFile={onOpenFile}
				/>
			}
		>
			<div
				data-testid="thinking-group-text"
				className="whitespace-pre-wrap break-words px-8 py-4 pl-16"
			>
				{thought.text}
			</div>
			{tools.map((step) => (
				<TranscriptItem key={step.id} id={step.id} className="rounded-sm">
					<RoutineToolRow
						step={step}
						parentId={id}
						workspaceRoot={workspaceRoot}
						onOpenFile={onOpenFile}
					/>
				</TranscriptItem>
			))}
		</GroupDisclosure>
	);
}

function GroupDisclosure({
	id,
	parentId,
	kind,
	testId,
	live,
	stepCount,
	icon,
	label,
	headline,
	breadcrumbLabel,
	breadcrumbMeta,
	summary,
	awaiting,
	children,
}: {
	id: string;
	parentId?: string;
	kind: ActivityBreadcrumbKind;
	testId: "activity-group" | "thinking-group";
	live: boolean;
	stepCount: number;
	icon: React.ReactNode;
	label?: string;
	headline?: string | undefined;
	breadcrumbLabel: string;
	breadcrumbMeta: string;
	summary: string;
	awaiting: React.ReactNode;
	children: React.ReactNode;
}) {
	const [expanded, toggle, toggleRef] = useFold(id);
	return (
		<div
			data-testid={testId}
			data-chat-fold-root
			data-activity-node-id={id}
			data-activity-parent-id={parentId}
			data-activity-node-kind={kind}
			data-activity-node-label={breadcrumbLabel}
			data-activity-node-meta={breadcrumbMeta}
			data-expanded={expanded}
			data-live={live}
			data-steps={stepCount}
			className="text-text-muted tr-text-metadata"
		>
			<button
				ref={toggleRef}
				type="button"
				data-testid={`${testId}-toggle`}
				data-activity-node-toggle
				aria-expanded={expanded}
				onClick={toggle}
				className="flex min-h-activity-row w-full cursor-pointer select-none items-center gap-4 rounded-sm px-4 text-left hover:bg-control-bg-hovered focus-visible:focus-ring-inset"
			>
				<ChevronRight
					className={`size-16 shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`}
				/>
				{live ? (
					<Loader2 className="size-12 shrink-0 animate-spin motion-reduce:animate-none" />
				) : (
					icon
				)}
				{label ? (
					<span className={cn("shrink-0 text-text-default", !expanded && headline && "sr-only")}>
						{label}
					</span>
				) : null}
				{!expanded && headline ? (
					<span
						data-testid={`${testId}-headline`}
						className="min-w-0 flex-1 truncate text-text-default"
						title={headline}
					>
						{headline}
					</span>
				) : null}
				<span className="min-w-0 truncate" title={summary}>
					{summary}
				</span>
			</button>
			{expanded ? <div className="flex flex-col gap-px pl-12">{children}</div> : awaiting}
		</div>
	);
}

function AwaitingStep({
	steps,
	parentId,
	workspaceRoot,
	onOpenFile,
}: {
	steps: ActivityStep[];
	parentId: string;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
}) {
	const toolCallId = useContext(PendingExtUiContext)?.request.toolCallId;
	const step = toolCallId
		? steps.find(
				(candidate): candidate is RoutineToolStep =>
					candidate.kind === "tool" && candidate.toolCallId === toolCallId,
			)
		: undefined;
	if (!step) return null;
	return (
		<div data-testid="activity-awaiting-step" className="flex flex-col gap-px pl-12">
			<RoutineToolRow
				step={step}
				parentId={parentId}
				workspaceRoot={workspaceRoot}
				onOpenFile={onOpenFile}
			/>
		</div>
	);
}

function extractThinkingHeading(text: string): string | undefined {
	const firstLine = firstNonBlankLine(text);
	if (!firstLine) return undefined;
	for (const delimiter of ["**", "__"]) {
		if (!firstLine.startsWith(delimiter) || !firstLine.endsWith(delimiter)) continue;
		const marker = delimiter[0];
		if (firstLine[delimiter.length] === marker || firstLine.at(-delimiter.length - 1) === marker)
			return undefined;
		const heading = firstLine.slice(delimiter.length, -delimiter.length);
		return heading && heading === heading.trim() && !heading.includes(delimiter)
			? heading
			: undefined;
	}
	return undefined;
}

function splitSummary(summary: string): { label: string; meta: string } {
	const separator = summary.indexOf(" · ");
	return separator < 0
		? { label: summary, meta: "" }
		: { label: summary.slice(0, separator), meta: summary.slice(separator + 3) };
}

function flattenActivitySteps(steps: ActivityStep[]): ActivityStep[] {
	return steps.flatMap((step) => (step.kind === "thinking" ? [step, ...step.tools] : [step]));
}

export function summarizeSteps(t: Translator, steps: ActivityStep[]): string {
	const flatSteps = flattenActivitySteps(steps);
	const counts = new Map<string, number>();
	for (const step of flatSteps) {
		const name = step.kind === "thinking" ? t("chat.activity.thinkingStep") : step.toolName;
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	const names = [...counts.entries()].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name));
	const MAX_NAMES = 4;
	const shown = names.slice(0, MAX_NAMES).join(", ");
	const more = names.length - MAX_NAMES;
	const count = t("chat.activity.steps", { count: flatSteps.length });
	return `${count} · ${more > 0 ? t("chat.activity.moreNames", { names: shown, count: more }) : shown}`;
}

function liveActivityTicker(
	t: Translator,
	steps: ActivityStep[],
	workspaceRoot: string | undefined,
	registry: ToolRegistry,
): string {
	const flatSteps = flattenActivitySteps(steps);
	const current = flatSteps[flatSteps.length - 1];
	if (!current) return t("chat.activity.working");
	if (current.kind === "thinking") return t("chat.activity.thinkingLive");
	const summary = getToolSummary(
		t,
		current.toolName,
		toolRenderProps(current, workspaceRoot),
		registry,
	);
	return summary ? `${current.toolName} · ${summary}` : `${current.toolName}…`;
}

function toolRenderProps(
	step: RoutineToolStep,
	workspaceRoot: string | undefined,
	onOpenFile?: ((path: string) => void) | undefined,
): ToolRenderProps {
	return {
		toolCallId: step.toolCallId,
		toolName: step.toolName,
		args: step.args,
		result: step.tool?.raw,
		status: step.tool?.status ?? (step.dead ? "error" : "running"),
		workspaceRoot,
		onOpenFile,
		streaming: step.streaming,
	};
}

function RoutineToolRow({
	step,
	parentId,
	workspaceRoot,
	onOpenFile,
}: {
	step: RoutineToolStep;
	parentId?: string;
	workspaceRoot?: string | undefined;
	onOpenFile?: ((path: string) => void) | undefined;
}) {
	const t = useT();
	const [expanded, toggle, toggleRef] = useFold(step.id);
	const status: ToolStatus = step.tool?.status ?? (step.dead ? "error" : "running");
	const renderProps = toolRenderProps(step, workspaceRoot, onOpenFile);
	const registry = useToolRegistry();
	const summary = getToolSummary(t, step.toolName, renderProps, registry);
	return (
		<div
			data-testid="activity-step"
			data-chat-fold-root
			data-activity-node-id={step.id}
			data-activity-parent-id={parentId}
			data-activity-node-kind="tool"
			data-activity-node-label={step.toolName}
			data-activity-node-meta={summary}
			data-step="tool"
			data-tool={step.toolName}
			data-status={status}
			data-expanded={expanded}
			className="text-text-muted tr-text-metadata"
		>
			<StepHeader
				expanded={expanded}
				onToggle={toggle}
				toggleRef={toggleRef}
				icon={
					status === "running" ? (
						<Loader2 className="size-12 shrink-0 animate-spin motion-reduce:animate-none" />
					) : status === "error" ? (
						<X className="size-12 shrink-0 text-feedback-error" />
					) : (
						<Check className="size-12 shrink-0 text-feedback-success" />
					)
				}
				name={step.toolName}
				summary={summary}
			/>
			{expanded ? (
				<div
					className={cn(
						"px-8 pb-4 pl-16",
						status === "error" && "text-feedback-error",
						getToolWidth(step.toolName, registry) === "content" && CONTENT_WIDTH_BREAKOUT,
					)}
				>
					<ToolRendererBody {...renderProps} imageLabel={summary} />
				</div>
			) : null}
			<ToolPromptSlot toolCallId={step.toolCallId} className="my-4 ml-16" />
			<AnsweredBy author={step.tool?.answeredBy} className="mb-4 ml-16" />
		</div>
	);
}

function StepHeader({
	expanded,
	onToggle,
	toggleRef,
	icon,
	name,
	summary,
}: {
	expanded: boolean;
	onToggle: () => void;
	toggleRef: (element: HTMLButtonElement | null) => void;
	icon: React.ReactNode;
	name: string;
	summary: string;
}) {
	return (
		<button
			ref={toggleRef}
			type="button"
			data-testid="activity-step-toggle"
			data-activity-node-toggle
			aria-expanded={expanded}
			onClick={onToggle}
			className="flex min-h-activity-row w-full cursor-pointer select-none items-center gap-4 rounded-sm px-4 text-left hover:bg-control-bg-hovered focus-visible:focus-ring-inset"
		>
			{icon}
			<span className="shrink-0 text-text-default">{name}</span>
			{summary ? (
				<span className="min-w-0 flex-1 truncate" title={summary}>
					{summary}
				</span>
			) : null}
			<ChevronRight
				className={`size-16 shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`}
			/>
		</button>
	);
}

function formatChars(n: number): string {
	return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}
