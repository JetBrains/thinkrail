import { RiArrowRightSLine, RiStopFill } from "@remixicon/react";
import type {
	McpServerResourceSummary,
	ResourceRecord,
	SubagentResourceSummary,
} from "@thinkrail/contracts";
import { type Translator, useT } from "@thinkrail/locales/react";
import { Button, InlineButton } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";
import type { ReactNode } from "react";
import { McpDetailHeader } from "./mcpRow";
import { PortOpenLinks } from "./ports";
import {
	actionKey,
	ExitBadge,
	elapsedLabel,
	isLiveState,
	KindGlyph,
	livePorts,
	type Resource,
	type ResourceActions,
	type ResourceOpenTarget,
	resourceActivity,
	resourceName,
	resourceState,
	StateText,
} from "./resourceRow";

export type ResourceDetailSubject =
	| ResourceRecord
	| { kind: "mcp"; server: McpServerResourceSummary };

export interface ResourceLineage {
	chat: string;
	ancestors: readonly ResourceOpenTarget[];
	onOpenChat: () => void;
	onOpenAncestor: (target: ResourceOpenTarget) => void;
}

export interface ResourceDetailHeaderProps {
	subject: ResourceDetailSubject;
	lineage?: ResourceLineage | undefined;
	now: number;
	authoritative: boolean;
	actions: ResourceActions;
	onStopCommand?: ((commandId: string) => void) | undefined;
	onStopSubagent?: ((childSessionId: string) => void) | undefined;
	renderSubagentModel?: ((summary: SubagentResourceSummary) => ReactNode) | undefined;
	/** The parent's Review / Apply / Discard block for an isolated run (`summary.isolated`). */
	renderSubagentIsolated?: ((summary: SubagentResourceSummary) => ReactNode) | undefined;
	onMcpSetEnabled?: ((name: string, enabled: boolean) => void) | undefined;
	onMcpReconnect?: ((name: string) => void) | undefined;
	onOpenMcpSettings?: (() => void) | undefined;
}

function formatAgo(t: Translator, ms: number): string {
	const minutes = Math.floor(ms / 60_000);
	if (minutes < 1) return t("resources.ago.justNow");
	if (minutes < 60) return t("resources.ago.minutes", { minutes });
	return t("resources.ago.hours", { hours: Math.floor(minutes / 60) });
}

function Breadcrumb({ lineage, current }: { lineage: ResourceLineage; current: string }) {
	const t = useT();
	const separator = <RiArrowRightSLine aria-hidden className="size-12 shrink-0 text-text-subtle" />;
	return (
		<nav aria-label={t("resources.tree.breadcrumb")} data-testid="resource-breadcrumb">
			<ol className="flex min-w-0 items-center gap-2 text-text-muted tr-text-metadata">
				<li className="flex min-w-0 shrink items-center">
					<InlineButton
						data-testid="resource-breadcrumb-chat"
						onClick={lineage.onOpenChat}
						className="min-w-0 truncate"
					>
						{lineage.chat}
					</InlineButton>
				</li>
				{lineage.ancestors.map((ancestor) => (
					<li key={ancestor.resourceId} className="flex min-w-0 shrink items-center gap-2">
						{separator}
						<InlineButton
							data-testid="resource-breadcrumb-ancestor"
							data-resource-id={ancestor.resourceId}
							onClick={() => lineage.onOpenAncestor(ancestor)}
							className="min-w-0 truncate"
						>
							{ancestor.name ?? t("resources.subagent.defaultName")}
						</InlineButton>
					</li>
				))}
				<li aria-current="page" className="flex min-w-0 items-center gap-2">
					{separator}
					<span className="min-w-0 truncate">{current}</span>
				</li>
			</ol>
		</nav>
	);
}

function WorkDetailHeader({
	resource,
	lineage,
	now,
	authoritative,
	actions,
	onStop,
	renderSubagentModel,
	renderSubagentIsolated,
}: {
	resource: Resource;
	lineage: ResourceLineage | undefined;
	now: number;
	authoritative: boolean;
	actions: ResourceActions;
	onStop: () => void;
	renderSubagentModel: ResourceDetailHeaderProps["renderSubagentModel"];
	renderSubagentIsolated: ResourceDetailHeaderProps["renderSubagentIsolated"];
}) {
	const t = useT();
	const state = resourceState(resource);
	const live = isLiveState(state);
	const action = actions[actionKey(resource)];
	const started =
		resource.kind === "command"
			? resource.summary.startedAt
			: Date.parse(resource.summary.createdAt);
	const elapsed = elapsedLabel(t, resource, now);
	const exitCode = resource.kind === "command" ? resource.summary.exitCode : undefined;
	const reason =
		resource.kind === "command" ? resource.summary.errorMessage : resource.summary.abortReason;
	const model =
		resource.kind === "subagent" && resource.summary.model
			? renderSubagentModel?.(resource.summary)
			: null;
	return (
		<div className="flex shrink-0 flex-col gap-8 border-border-muted border-b p-12">
			{lineage && lineage.ancestors.length > 0 ? (
				<Breadcrumb lineage={lineage} current={resourceName(t, resource)} />
			) : null}
			<div className="flex min-w-0 items-center gap-8">
				<KindGlyph kind={resource.kind} state={state} />
				<span className="min-w-0 truncate tr-title-dialog" title={resourceName(t, resource)}>
					{resourceName(t, resource)}
				</span>
				<StateText state={state} kind={resource.kind} />
				<span className="flex-1" />
				<PortOpenLinks ports={livePorts(resource)} />
				{live ? (
					<Button
						variant="outline"
						size="m"
						iconLeft={RiStopFill}
						data-testid="resource-detail-stop"
						disabled={
							!authoritative ||
							state === "stopping" ||
							!!action?.pending ||
							(resource.kind === "subagent" && !!actions.all?.pending)
						}
						onClick={onStop}
						tone="danger"
					>
						{action?.pending ? t("resources.action.stopping") : t("resources.action.stop")}
					</Button>
				) : null}
			</div>
			<dl className="flex flex-wrap gap-x-16 gap-y-4 text-text-muted tr-text-metadata">
				{Number.isFinite(started) ? (
					<div className="flex gap-4">
						<dt className="text-text-default">
							{resource.kind === "command"
								? t("resources.detail.started")
								: t("resources.detail.created")}
						</dt>
						<dd>{formatAgo(t, now - started)}</dd>
					</div>
				) : null}
				{elapsed ? (
					<div className="flex gap-4">
						<dt className="text-text-default">
							{live ? t("resources.detail.elapsed") : t("resources.detail.duration")}
						</dt>
						<dd>{elapsed}</dd>
					</div>
				) : null}
				{exitCode !== undefined && exitCode !== null ? (
					<div className="flex items-center gap-4">
						<dt className="text-text-default">{t("resources.detail.exit")}</dt>
						<dd>
							<ExitBadge exitCode={exitCode} />
						</dd>
					</div>
				) : null}
				{model ? (
					<div data-testid="resource-detail-model" className="flex min-w-0 items-center gap-4">
						<dt className="shrink-0 text-text-default">{t("resources.detail.model")}</dt>
						<dd className="flex min-w-0">{model}</dd>
					</div>
				) : null}
				<div className="flex min-w-0 basis-full gap-4">
					<dt className="shrink-0 text-text-default">
						{resource.kind === "command"
							? t("resources.detail.command")
							: t("resources.detail.task")}
					</dt>
					<dd
						className={cn(
							"min-w-0 break-words",
							resource.kind === "command" && "tr-code-text-small",
						)}
					>
						{resourceActivity(t, resource)}
					</dd>
				</div>
				{state === "interrupted" ? (
					<div data-testid="resource-detail-interrupted" className="flex min-w-0 basis-full gap-4">
						<dt className="shrink-0 text-text-default">{t("resources.detail.reason")}</dt>
						<dd className="min-w-0 break-words">{t("resources.detail.interrupted")}</dd>
					</div>
				) : reason ? (
					<div className="flex min-w-0 basis-full gap-4 text-feedback-error">
						<dt className="shrink-0">{t("resources.detail.reason")}</dt>
						<dd className="min-w-0 break-words">{reason}</dd>
					</div>
				) : null}
			</dl>
			{resource.kind === "subagent" && resource.summary.isolated
				? renderSubagentIsolated?.(resource.summary)
				: null}
			{action?.error ? (
				<p role="alert" className="break-words text-feedback-error tr-text-metadata">
					{action.error}
				</p>
			) : null}
		</div>
	);
}

export function ResourceDetailHeader({ subject, ...props }: ResourceDetailHeaderProps) {
	if (subject.kind === "mcp")
		return (
			<McpDetailHeader
				server={subject.server}
				authoritative={props.authoritative}
				actions={props.actions}
				onSetEnabled={(name, enabled) => props.onMcpSetEnabled?.(name, enabled)}
				onReconnect={(name) => props.onMcpReconnect?.(name)}
				onOpenSettings={() => props.onOpenMcpSettings?.()}
			/>
		);
	return (
		<WorkDetailHeader
			resource={subject}
			lineage={props.lineage}
			now={props.now}
			authoritative={props.authoritative}
			actions={props.actions}
			onStop={() =>
				subject.kind === "command"
					? props.onStopCommand?.(subject.summary.id)
					: props.onStopSubagent?.(subject.summary.childSessionId)
			}
			renderSubagentModel={props.renderSubagentModel}
			renderSubagentIsolated={props.renderSubagentIsolated}
		/>
	);
}
