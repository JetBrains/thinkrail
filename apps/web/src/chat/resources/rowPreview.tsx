import {
	type RemixiconComponentType,
	RiCheckLine,
	RiCloseLine,
	RiLoader4Line,
	RiPlugLine,
	RiRobot2Line,
	RiTerminalBoxLine,
} from "@remixicon/react";
import type {
	BackgroundCommandOutputResult,
	BackgroundCommandSummary,
	McpServerResourceSummary,
	McpServerState,
	SubagentResourceSummary,
} from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { type Translator, useT } from "@thinkrail/locales/react";
import { yieldEscapeToIme } from "@thinkrail/ui/keyboard";
import { Keycaps } from "@thinkrail/ui/keycaps";
import { SkeletonRows } from "@thinkrail/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@thinkrail/ui/tooltip";
import {
	type FocusEvent,
	type ReactElement,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { mcpStateLabel, mcpToolCountLabel, turnTimeLabel } from "@/lib";
import { McpListIcon, mcpListLook } from "./mcpRow";
import { PortAddresses } from "./ports";
import type { ResourceDetailSubject } from "./ResourceDetailHeader";
import { outputTail } from "./ResultRow";
import {
	elapsedLabel,
	isLiveState,
	ListStateIcon,
	livePorts,
	type ResourceOpenTarget,
	resourceName,
	resourceState,
	stateLabel,
} from "./resourceRow";

export type ResourcePreviewSide = "top" | "bottom" | "left";

export interface ResourcePreviewCall {
	id: string;
	at: number;
	tool: string;
	args: string;
	status: "running" | "done" | "error";
	error: string | null;
}

export type ResourcePreviewDetail =
	| { kind: "command"; result: BackgroundCommandOutputResult | null; error: string | null }
	| {
			kind: "subagent";
			glimpse: { now: string | null; message: string | null } | null;
			error: string | null;
	  }
	| { kind: "mcp"; calls: ResourcePreviewCall[]; total: number; failed: number };

export interface ResourcePreview {
	target: ResourceOpenTarget | null;
	detail: ResourcePreviewDetail | null;
	onOpenChange: (target: ResourceOpenTarget, open: boolean) => void;
	renderSubagentModel?: ((summary: SubagentResourceSummary) => ReactNode) | undefined;
}

const PREVIEW_DELAY_MS = 500;
const PREVIEW_GAP_PX = 6;
const OUTPUT_LINES = 5;
const CALL_ROWS = 3;
const BOUNDARY = "[data-preview-boundary]";

const MCP_ATTENTION: Partial<Record<McpServerState, MessageKey>> = {
	"needs-sign-in": "resources.preview.mcpSignIn",
	failed: "resources.preview.mcpFailed",
	"pending-approval": "resources.preview.mcpPendingApproval",
	"invalid-config": "resources.preview.mcpInvalidConfig",
};

export function samePreviewTarget(a: ResourceOpenTarget | null, b: ResourceOpenTarget): boolean {
	return a?.resource === b.resource && a.resourceId === b.resourceId;
}

function scrollClip(element: Element): DOMRect | null {
	for (let node = element.parentElement; node; node = node.parentElement) {
		if (getComputedStyle(node).overflowY !== "visible") return node.getBoundingClientRect();
	}
	return null;
}

function clearance(trigger: HTMLElement | null, side: ResourcePreviewSide): number {
	const boundary = trigger?.closest(BOUNDARY);
	if (!trigger || !boundary) return PREVIEW_GAP_PX;
	const row = trigger.getBoundingClientRect();
	const box = boundary.getBoundingClientRect();
	const clip = side === "left" ? null : scrollClip(boundary);
	const inset =
		side === "top"
			? row.top - Math.max(box.top, clip?.top ?? box.top)
			: side === "bottom"
				? Math.min(box.bottom, clip?.bottom ?? box.bottom) - row.bottom
				: row.left - box.left;
	return Math.max(0, inset) + PREVIEW_GAP_PX;
}

export function RowPreview({
	preview,
	subject,
	target,
	side,
	onEscape,
	now,
	children,
}: {
	preview: ResourcePreview;
	subject: ResourceDetailSubject;
	target: ResourceOpenTarget;
	side: ResourcePreviewSide;
	onEscape: (() => void) | undefined;
	now: number;
	children: ReactElement;
}) {
	const [open, setOpen] = useState(false);
	const [offset, setOffset] = useState(PREVIEW_GAP_PX);
	const anchor = useRef<HTMLElement | null>(null);
	const quietFocus = useRef(false);
	const report = preview.onOpenChange;
	const { resource, resourceId } = target;
	useEffect(() => {
		if (!open) return;
		report({ resource, resourceId }, true);
		return () => report({ resource, resourceId }, false);
	}, [open, report, resource, resourceId]);
	const onFocus = (event: FocusEvent<HTMLElement>) => {
		quietFocus.current = !event.currentTarget.matches(":focus-visible");
		queueMicrotask(() => {
			quietFocus.current = false;
		});
	};
	const onOpenChange = (next: boolean) => {
		if (next && quietFocus.current) return;
		if (next) setOffset(clearance(anchor.current, side));
		setOpen(next);
	};
	const detail = open && samePreviewTarget(preview.target, target) ? preview.detail : null;
	return (
		<Tooltip
			open={open}
			onOpenChange={onOpenChange}
			delayDuration={PREVIEW_DELAY_MS}
			disableHoverableContent
		>
			<TooltipTrigger
				asChild
				ref={(node: HTMLElement | null) => {
					anchor.current = node;
				}}
				onFocus={onFocus}
			>
				{children}
			</TooltipTrigger>
			<TooltipContent
				side={side}
				align="start"
				sideOffset={offset}
				collisionPadding={8}
				onEscapeKeyDown={yieldEscapeToIme(() => onEscape?.())}
				data-testid="resource-preview"
				data-kind={subject.kind}
				data-pass-through=""
				className="pointer-events-none w-[min(390px,var(--radix-tooltip-content-available-width))] rounded-md p-0 shadow-[var(--shadow-md)]"
			>
				<ResourcePreviewCard
					subject={subject}
					detail={detail}
					now={now}
					renderSubagentModel={preview.renderSubagentModel}
				/>
			</TooltipContent>
		</Tooltip>
	);
}

export function ResourcePreviewCard({
	subject,
	detail,
	now,
	renderSubagentModel,
}: {
	subject: ResourceDetailSubject;
	detail: ResourcePreviewDetail | null;
	now: number;
	renderSubagentModel?: ((summary: SubagentResourceSummary) => ReactNode) | undefined;
}) {
	return (
		<>
			<PreviewHeader subject={subject} now={now} renderSubagentModel={renderSubagentModel} />
			<PreviewBody subject={subject} detail={detail} />
			<PreviewFooter />
		</>
	);
}

function mcpMeta(t: Translator, server: McpServerResourceSummary): string {
	const via = server.transport === "http" ? t("mcp.transport.http") : t("mcp.transport.stdio");
	return server.state === "connected" && server.toolCount !== undefined
		? `${via} · ${mcpToolCountLabel(t, server.toolCount)}`
		: via;
}

function workStatus(
	t: Translator,
	subject: Exclude<ResourceDetailSubject, { kind: "mcp" }>,
	now: number,
): string {
	const exitCode = subject.kind === "command" ? subject.summary.exitCode : null;
	return [
		stateLabel(t, resourceState(subject), subject.kind),
		exitCode !== undefined && exitCode !== null && exitCode !== 0
			? t("resources.row.exit", { code: exitCode })
			: null,
		elapsedLabel(t, subject, now),
	]
		.filter((part) => part !== null)
		.join(" · ");
}

function PreviewHeader({
	subject,
	now,
	renderSubagentModel,
}: {
	subject: ResourceDetailSubject;
	now: number;
	renderSubagentModel: ((summary: SubagentResourceSummary) => ReactNode) | undefined;
}) {
	const t = useT();
	let Icon: RemixiconComponentType;
	let name: string;
	let meta: ReactNode = null;
	let status: ReactNode;
	if (subject.kind === "mcp") {
		const look = mcpListLook(subject.server);
		Icon = RiPlugLine;
		name = subject.server.name;
		meta = mcpMeta(t, subject.server);
		status = (
			<>
				<McpListIcon look={look} />
				<span className={look === "attention" ? "text-feedback-warning" : undefined}>
					{mcpStateLabel(t, subject.server.state)}
				</span>
			</>
		);
	} else {
		Icon = subject.kind === "command" ? RiTerminalBoxLine : RiRobot2Line;
		name = resourceName(t, subject);
		if (subject.kind === "subagent") meta = renderSubagentModel?.(subject.summary) ?? null;
		status = (
			<>
				<ListStateIcon state={resourceState(subject)} />
				<span>{workStatus(t, subject, now)}</span>
			</>
		);
	}
	return (
		<div className="flex min-w-0 items-center gap-8 px-12 pt-8 pb-4">
			<Icon aria-hidden className="size-14 shrink-0 text-text-muted" />
			<span className="min-w-0 shrink truncate tr-title-compact text-text-default">{name}</span>
			<span className="min-w-0 flex-1 truncate text-text-subtle tr-text-metadata">{meta}</span>
			<span className="flex shrink-0 items-center gap-4 whitespace-nowrap text-text-subtle tr-text-metadata">
				{status}
			</span>
		</div>
	);
}

function Section({ label, children }: { label?: string; children: ReactNode }) {
	return (
		<div className="flex flex-col gap-2 border-border-muted border-t px-12 py-8 tr-text-metadata">
			{label ? <span className="text-text-subtle tr-text-caption">{label}</span> : null}
			{children}
		</div>
	);
}

function Note({ children }: { children: ReactNode }) {
	return <p className="text-text-muted">{children}</p>;
}

function Loading() {
	const t = useT();
	return <SkeletonRows rows={3} label={t("common.loading")} />;
}

function PreviewBody({
	subject,
	detail,
}: {
	subject: ResourceDetailSubject;
	detail: ResourcePreviewDetail | null;
}) {
	switch (subject.kind) {
		case "command":
			return (
				<CommandBody
					summary={subject.summary}
					detail={detail?.kind === "command" ? detail : null}
				/>
			);
		case "subagent":
			return (
				<SubagentBody
					summary={subject.summary}
					detail={detail?.kind === "subagent" ? detail : null}
				/>
			);
		case "mcp":
			return <McpBody server={subject.server} detail={detail?.kind === "mcp" ? detail : null} />;
	}
}

function CommandOutput({
	summary,
	detail,
}: {
	summary: BackgroundCommandSummary;
	detail: Extract<ResourcePreviewDetail, { kind: "command" }> | null;
}) {
	const t = useT();
	const result = detail?.result ?? null;
	if (result === null) {
		return detail?.error ? <Note>{t("resources.preview.outputFailed")}</Note> : <Loading />;
	}
	if (!result.available) {
		return (
			<Note>{summary.interrupted ? t("resources.log.notSaved") : t("resources.log.missing")}</Note>
		);
	}
	const tail = outputTail(result.output.text, OUTPUT_LINES);
	if (tail.lines.length === 0) return <Note>{t("resources.log.empty")}</Note>;
	return (
		<pre className="whitespace-pre-wrap break-words text-text-muted tr-code-text-small">
			{tail.more || result.output.truncated ? (
				<span className="block text-text-subtle">…</span>
			) : null}
			{tail.lines.join("\n")}
		</pre>
	);
}

function CommandBody({
	summary,
	detail,
}: {
	summary: BackgroundCommandSummary;
	detail: Extract<ResourcePreviewDetail, { kind: "command" }> | null;
}) {
	const ports = livePorts({ kind: "command", summary });
	return (
		<>
			{ports.length > 0 ? <PortAddresses ports={ports} /> : null}
			<p className="break-all px-12 pb-8 text-text-muted tr-code-text-small">{summary.command}</p>
			<div className="border-border-muted border-t bg-container-content-bg px-12 py-8">
				<CommandOutput summary={summary} detail={detail} />
			</div>
		</>
	);
}

function SubagentProgress({
	live,
	detail,
}: {
	live: boolean;
	detail: Extract<ResourcePreviewDetail, { kind: "subagent" }> | null;
}) {
	const t = useT();
	const glimpse = detail?.glimpse ?? null;
	if (glimpse === null) {
		return (
			<Section>
				{detail?.error ? <Note>{t("resources.preview.transcriptFailed")}</Note> : <Loading />}
			</Section>
		);
	}
	if (!live) {
		return (
			<Section label={t("resources.preview.lastMessage")}>
				{glimpse.message ? (
					<p className="line-clamp-3 text-text-muted">{glimpse.message}</p>
				) : (
					<Note>{t("chat.subagentTranscript.empty")}</Note>
				)}
			</Section>
		);
	}
	if (!glimpse.now && !glimpse.message) {
		return (
			<Section>
				<Note>{t("chat.subagentTranscript.empty")}</Note>
			</Section>
		);
	}
	return (
		<>
			{glimpse.now ? (
				<Section label={t("resources.preview.now")}>
					<p className="truncate text-text-muted tr-code-text-small">{glimpse.now}</p>
				</Section>
			) : null}
			{glimpse.message ? (
				<Section label={t("resources.preview.lastMessage")}>
					<p className="line-clamp-2 text-text-muted">{glimpse.message}</p>
				</Section>
			) : null}
		</>
	);
}

function SubagentBody({
	summary,
	detail,
}: {
	summary: SubagentResourceSummary;
	detail: Extract<ResourcePreviewDetail, { kind: "subagent" }> | null;
}) {
	const t = useT();
	return (
		<>
			<Section label={t("resources.detail.task")}>
				<p className="line-clamp-3 text-text-default">{summary.task}</p>
			</Section>
			<SubagentProgress
				live={isLiveState(resourceState({ kind: "subagent", summary }))}
				detail={detail}
			/>
		</>
	);
}

function CallResult({ call }: { call: ResourcePreviewCall }) {
	const t = useT();
	if (call.status === "running") {
		return (
			<RiLoader4Line
				aria-label={t("resources.state.running")}
				className="size-12 animate-spin motion-reduce:animate-none"
			/>
		);
	}
	if (call.status === "done") {
		return <RiCheckLine aria-label={t("resources.state.done")} className="size-12" />;
	}
	return (
		<span className="flex min-w-0 max-w-120 items-center gap-2">
			<RiCloseLine aria-label={t("resources.state.failed")} className="size-12 shrink-0" />
			{call.error ? <span className="truncate">{call.error}</span> : null}
		</span>
	);
}

function McpBody({
	server,
	detail,
}: {
	server: McpServerResourceSummary;
	detail: Extract<ResourcePreviewDetail, { kind: "mcp" }> | null;
}) {
	const t = useT();
	const attention = MCP_ATTENTION[server.state];
	if (attention) {
		return (
			<Section>
				<p className="line-clamp-3 text-text-muted">{t(attention)}</p>
			</Section>
		);
	}
	if (!detail || detail.total === 0) {
		return (
			<Section>
				<Note>{t("resources.mcp.callsEmpty")}</Note>
			</Section>
		);
	}
	const calls = t("resources.preview.calls", { count: detail.total });
	return (
		<Section
			label={
				detail.failed > 0
					? `${calls} · ${t("resources.card.failed", { count: detail.failed })}`
					: calls
			}
		>
			<ul className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] gap-x-8 gap-y-2 text-text-subtle">
				{detail.calls.slice(0, CALL_ROWS).map((call) => (
					<li
						key={call.id}
						data-status={call.status}
						className="col-span-full grid grid-cols-subgrid items-center"
					>
						<span className="whitespace-nowrap tabular-nums">{turnTimeLabel(t, call.at)}</span>
						<span className="min-w-0 truncate text-text-default tr-code-text-small">
							{call.tool}
						</span>
						<span className="min-w-0 truncate tr-code-text-small">{call.args}</span>
						<CallResult call={call} />
					</li>
				))}
			</ul>
		</Section>
	);
}

function PreviewFooter() {
	const t = useT();
	return (
		<p className="flex items-center gap-12 border-border-muted border-t px-12 py-4 text-text-subtle tr-text-metadata">
			<span className="flex items-center gap-4">
				<Keycaps keys={[t("resources.preview.click")]} />
				{t("resources.preview.clickHint")}
			</span>
			<span className="flex items-center gap-4">
				<Keycaps keys={[t("resources.preview.doubleClick")]} />
				{t("resources.preview.doubleClickHint")}
			</span>
		</p>
	);
}
