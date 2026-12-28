import { RiRobot2Line } from "@remixicon/react";
import type { SubagentResourceSummary } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { type KeyboardEvent, useCallback, useEffect } from "react";
import { useNow } from "@/components/useNow";
import { resourceTabName } from "@/lib";
import { SettingsSection, selectAllows, selectLayoutTabPreview, useAppStore } from "@/store";
import { watchMcpWorkspace } from "@/transport";
import { McpServerDetail } from "./McpServerDetail";
import { RunModelLabel } from "./ModelEffortLabel";
import { CommandLogView, ResourceDetailHeader, type ResourceDetailSubject } from "./resources";
import { closeResourcePreview, type ResourceTabView } from "./resourceTabs";
import { SubagentTranscriptPane } from "./SubagentTranscriptPane";
import { useChatResources, useCommandLog } from "./useChatResources";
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
			const summary = [...groups.commands, ...groups.finishedCommands].find(
				(command) => command.id === tab.resourceId,
			);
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
	}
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
	const preview = useAppStore((state) => selectLayoutTabPreview(state, workspaceId, tab.id));
	const connectionGeneration = useAppStore((state) => state.connectionGeneration);
	const now = useNow();
	const mayReconnect = useAppStore((state) =>
		selectAllows(state, "mcp.reconnect", { workspaceId, sessionId: tab.sessionId }),
	);
	const { groups, projection } = resources;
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
			now={now}
			authoritative={resources.authoritative && rosterSubject !== null}
			actions={resources.actions}
			onStopCommand={resources.stopCommand}
			onStopSubagent={resources.stopSubagent}
			renderSubagentModel={renderSubagentModel}
			onMcpSetEnabled={resources.setMcpEnabled}
			onMcpReconnect={mayReconnect ? resources.reconnectMcp : undefined}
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
		subject?.kind === "command" || awaitingLog ? (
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
				{body}
			</div>
		</section>
	);
}
