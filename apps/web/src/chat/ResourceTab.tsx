import { RiRobot2Line, RiScales3Line } from "@remixicon/react";
import type { SubagentResourceSummary } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { type KeyboardEvent, useCallback, useEffect, useMemo } from "react";
import { useNow } from "@/components/useNow";
import { resourceTabName } from "@/lib";
import { SettingsSection, selectChatTitle, selectLayoutTabPreview, useAppStore } from "@/store";
import { watchMcpWorkspace } from "@/transport";
import { IntegrationPane, SubagentBatchPane } from "./batch";
import { McpServerDetail } from "./McpServerDetail";
import { RunModelLabel } from "./ModelEffortLabel";
import {
	CommandLogView,
	IsolatedChanges,
	ResourceDetailHeader,
	type ResourceDetailSubject,
	type ResourceLineage,
	resourceAncestors,
} from "./resources";
import {
	closeResourcePreview,
	openResourceTab,
	type ResourceTabView,
	resultOpenerFor,
	showChatTab,
} from "./resourceTabs";
import { SubagentQuestionStrip } from "./SubagentQuestionStrip";
import { SubagentTranscriptPane } from "./SubagentTranscriptPane";
import { useChatResources, useCommandLog } from "./useChatResources";
import { useIsolatedChanges } from "./useIsolatedChanges";
import { useSubagentBatch } from "./useSubagentBatch";
import "./tools/register";

const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"]';

function renderSubagentModel({ model, thinkingLevel }: SubagentResourceSummary) {
	return <RunModelLabel model={model} thinkingLevel={thinkingLevel} />;
}

function findSubject(
	groups: ReturnType<typeof useChatResources>["groups"],
	tab: ResourceTabView,
): ResourceDetailSubject | null {
	switch (tab.resource) {
		case "command": {
			const summary = [
				...groups.commands,
				...groups.childCommands,
				...groups.finishedCommands,
			].find((command) => command.id === tab.resourceId);
			return summary ? { kind: "command", summary } : null;
		}
		case "subagent": {
			const summary = [...groups.subagents, ...groups.finishedSubagents].find(
				(child) => child.childSessionId === tab.resourceId,
			);
			return summary ? { kind: "subagent", summary } : null;
		}
		case "mcp": {
			const server = groups.mcpServers?.find((candidate) => candidate.name === tab.resourceId);
			return server ? { kind: "mcp", server } : null;
		}
		case "batch":
			return null;
	}
}

function BatchTabBody({ workspaceId, tab }: { workspaceId: string; tab: ResourceTabView }) {
	const t = useT();
	const batch = useSubagentBatch(workspaceId, tab.sessionId, tab.resourceId);
	if (!batch.batch)
		return batch.loadError ? (
			<p role="alert" data-testid="batch-unavailable" className="text-feedback-error tr-text-ui">
				{batch.loadError}
			</p>
		) : (
			<p className="text-text-muted tr-text-metadata">{t("resources.inspector.loading")}</p>
		);
	if (batch.batch.kind === "parallel")
		return (
			<IntegrationPane
				batch={batch.batch}
				pending={batch.pending}
				error={batch.error}
				onApply={batch.applyParts}
				onStop={batch.stop}
				onDiscard={batch.discard}
				onReview={batch.review}
				onOpenTranscript={batch.openTranscript}
			/>
		);
	return (
		<SubagentBatchPane
			batch={batch.batch}
			pending={batch.pending}
			error={batch.error}
			onReveal={batch.reveal}
			onStop={batch.stop}
			onDiscard={batch.discard}
			onApply={batch.apply}
			onRunChecks={batch.runChecks}
			onReviewNotes={batch.reviewNotes}
			onReview={batch.review}
			onCompare={batch.compare}
			onOpenTranscript={batch.openTranscript}
		/>
	);
}

function lineageOf(
	workspaceId: string,
	tab: ResourceTabView,
	subject: ResourceDetailSubject | null,
	groups: ReturnType<typeof useChatResources>["groups"],
	chat: string,
): ResourceLineage | undefined {
	if (!subject || subject.kind === "mcp") return undefined;
	const held = [...groups.subagents, ...groups.finishedSubagents].map((summary) => ({
		kind: "subagent" as const,
		summary,
	}));
	const ancestors = resourceAncestors(subject, held);
	if (ancestors.length === 0) return undefined;
	return {
		chat,
		ancestors,
		onOpenChat: () => showChatTab(workspaceId, tab.sessionId),
		onOpenAncestor: (target) =>
			openResourceTab(workspaceId, { sessionId: tab.sessionId, ...target }, "preview"),
	};
}

function closesPreview(event: KeyboardEvent<HTMLElement>): boolean {
	const target = event.target;
	return (
		event.key === "Escape" &&
		!event.defaultPrevented &&
		!event.altKey &&
		!event.ctrlKey &&
		!event.metaKey &&
		!event.shiftKey &&
		!isImeComposing(event.nativeEvent) &&
		target instanceof HTMLElement &&
		event.currentTarget.contains(target) &&
		!target.isContentEditable &&
		target.closest(EDITABLE_SELECTOR) === null
	);
}

export default function ResourceTabBody({
	workspaceId,
	tab,
}: {
	workspaceId: string;
	tab: ResourceTabView;
}) {
	const t = useT();
	const resources = useChatResources(workspaceId, tab.sessionId);
	const isolatedChanges = useIsolatedChanges(workspaceId, tab.sessionId);
	const renderSubagentIsolated = (summary: SubagentResourceSummary) => {
		const batch = summary.batch;
		if (batch)
			return (
				<div className="flex items-center gap-8 border-border-muted border-t pt-8 tr-text-metadata">
					<span className="min-w-0 truncate text-text-muted">
						{batch.kind === "parallel"
							? t("resources.batch.partOf", { label: batch.label })
							: t("resources.batch.memberOf", { label: batch.label })}
					</span>
					<span className="flex-1" />
					<Button
						variant="ghost"
						size="m"
						iconLeft={RiScales3Line}
						data-testid="resource-open-batch"
						onClick={() =>
							openResourceTab(
								workspaceId,
								{ sessionId: tab.sessionId, resource: "batch", resourceId: batch.id },
								"preview",
							)
						}
					>
						{batch.kind === "parallel" ? t("chat.parallel.open") : t("chat.batch.open")}
					</Button>
				</div>
			);
		const controls = isolatedChanges.controlsFor(summary);
		return controls ? <IsolatedChanges variant="header" {...controls} /> : null;
	};
	const preview = useAppStore((state) => selectLayoutTabPreview(state, workspaceId, tab.id));
	const chatTitle = useAppStore((state) => selectChatTitle(t, state, workspaceId, tab.sessionId));
	const connectionGeneration = useAppStore((state) => state.connectionGeneration);
	const now = useNow();
	const { groups, projection } = resources;
	const resultOpener = useMemo(
		() => resultOpenerFor(workspaceId, tab.sessionId, resources.visible ? groups : null),
		[workspaceId, tab.sessionId, resources.visible, groups],
	);
	const rosterSubject = findSubject(groups, tab);
	const commandLog = useCommandLog(
		workspaceId,
		tab.sessionId,
		tab.resource === "command" ? tab.resourceId : null,
	);
	const subject: ResourceDetailSubject | null =
		rosterSubject ??
		(commandLog.result?.available ? { kind: "command", summary: commandLog.result.command } : null);
	const awaitingLog =
		tab.resource === "command" && commandLog.result === null && !resources.knownUnsupported;
	const watchesMcp = tab.resource === "mcp" && !!groups.mcpServers;
	useEffect(
		() => (watchesMcp && connectionGeneration > 0 ? watchMcpWorkspace(workspaceId) : undefined),
		[watchesMcp, workspaceId, connectionGeneration],
	);
	const openMcpSettings = useCallback(
		() => useAppStore.getState().openSettings(SettingsSection.Mcp),
		[],
	);
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		if (closesPreview(event) && closeResourcePreview(workspaceId, tab)) event.preventDefault();
	};

	const header = subject ? (
		<ResourceDetailHeader
			subject={subject}
			lineage={lineageOf(workspaceId, tab, subject, groups, chatTitle)}
			now={now}
			authoritative={resources.authoritative && rosterSubject !== null}
			actions={resources.actions}
			onStopCommand={resources.stopCommand}
			onStopSubagent={resources.stopSubagent}
			renderSubagentModel={renderSubagentModel}
			renderSubagentIsolated={renderSubagentIsolated}
			onMcpSetEnabled={resources.setMcpEnabled}
			onMcpReconnect={resources.reconnectMcp}
			onOpenMcpSettings={openMcpSettings}
		/>
	) : tab.resource === "subagent" ? (
		<div className="flex shrink-0 items-center gap-8 border-border-muted border-b p-12">
			<RiRobot2Line className="size-14 shrink-0 text-text-muted" />
			<span className="min-w-0 truncate tr-title-dialog" title={resourceTabName(t, tab)}>
				{resourceTabName(t, tab)}
			</span>
		</div>
	) : null;

	const body =
		tab.resource === "batch" ? (
			<BatchTabBody workspaceId={workspaceId} tab={tab} />
		) : subject?.kind === "command" || awaitingLog ? (
			<CommandLogView
				{...commandLog}
				onRetry={commandLog.retry}
				interrupted={subject?.kind === "command" && subject.summary.interrupted === true}
				retained={resources.retained}
			/>
		) : tab.resource === "subagent" ? (
			<SubagentTranscriptPane
				key={tab.resourceId}
				workspaceId={workspaceId}
				parentSessionId={tab.sessionId}
				childSessionId={tab.resourceId}
				resultOpener={resultOpener}
			/>
		) : subject?.kind === "mcp" ? (
			<McpServerDetail
				workspaceId={workspaceId}
				sessionId={tab.sessionId}
				server={subject.server.name}
				servers={groups.mcpServers?.map((server) => server.name) ?? []}
				toolCount={subject.server.state === "connected" ? subject.server.toolCount : undefined}
			/>
		) : projection?.snapshot || resources.knownUnsupported ? (
			<p data-testid="resource-tab-unavailable" className="text-text-muted tr-text-ui">
				{t("chat.resourceTab.unavailable")}
			</p>
		) : projection?.error ? (
			<div role="alert" className="flex flex-col items-start gap-8 text-feedback-error tr-text-ui">
				{projection.error}
				<Button variant="outline" size="m" onClick={resources.retry}>
					{t("common.retry")}
				</Button>
			</div>
		) : (
			<p className="text-text-muted tr-text-metadata">{t("resources.inspector.loading")}</p>
		);

	return (
		<section
			aria-label={resourceTabName(t, tab)}
			data-testid="resource-tab"
			data-resource={tab.resource}
			data-preview={preview || undefined}
			onKeyDown={onKeyDown}
			className="flex h-full min-h-0 flex-col bg-container-workspace-bg"
		>
			{header}
			<div
				data-focus-default
				tabIndex={-1}
				className="flex min-h-0 flex-1 flex-col gap-8 p-12 focus-visible:focus-ring-inset"
			>
				{subject?.kind === "subagent" && subject.summary.questions ? (
					<SubagentQuestionStrip
						workspaceId={workspaceId}
						sessionId={tab.sessionId}
						questions={subject.summary.questions}
					/>
				) : null}
				{body}
			</div>
		</section>
	);
}
