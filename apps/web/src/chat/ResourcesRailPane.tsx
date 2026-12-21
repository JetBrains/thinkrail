import type { ResourceKind } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNow } from "@/components/useNow";
import {
	isActiveBackgroundCommand,
	SettingsSection,
	selectAttentionCenterTab,
	selectChatTitle,
	selectSessionState,
	selectWorkspaceById,
	toast,
	useAppStore,
} from "@/store";
import { errorText, getTransport, watchMcpWorkspace } from "@/transport";
import { useMcpServerUsage } from "./mcpServerCalls";
import { openWorkspace } from "./openWorkspace";
import {
	mcpResourceId,
	type NodeChoices,
	pruneNodeChoices,
	pruneSectionChoices,
	type ResourceOpenIntent,
	type ResourceOpenTarget,
	ResourcesRoster,
	rosterNodeDefaults,
	rosterSectionDefaults,
	type SectionChoices,
} from "./resources";
import { openResourceTab } from "./resourceTabs";
import { StopAllSubagentsDialog } from "./StopAllSubagentsDialog";
import { useChatResources } from "./useChatResources";
import { useResourcePreview } from "./useResourcePreview";

export default function ResourcesRailPane({
	workspaceId,
	sessionId,
}: {
	workspaceId: string;
	sessionId: string;
}) {
	const t = useT();
	const resources = useChatResources(workspaceId, sessionId);
	const connectionGeneration = useAppStore((state) => state.connectionGeneration);
	const title = useAppStore((state) => selectChatTitle(t, state, workspaceId, sessionId));
	const working = useAppStore(
		(state) => selectSessionState(state, workspaceId, sessionId)?.execution === "running",
	);
	const activeId = useAppStore((state) => {
		const tab = selectAttentionCenterTab(state, workspaceId);
		if (tab?.kind !== "resource" || tab.sessionId !== sessionId) return null;
		return tab.resource === "mcp" ? mcpResourceId(tab.resourceId) : tab.resourceId;
	});
	const [selection, setSelection] = useState({ id: activeId, follows: activeId });
	if (selection.follows !== activeId)
		setSelection({ id: activeId ?? selection.id, follows: activeId });
	const [expanded, setExpanded] = useState<Partial<Record<ResourceKind, boolean>>>({});
	const [sections, setSections] = useState<SectionChoices>({});
	const liveSections = pruneSectionChoices(sections, rosterSectionDefaults(resources.groups));
	if (liveSections !== sections) setSections(liveSections);
	const [nodes, setNodes] = useState<NodeChoices>({});
	const liveNodes = pruneNodeChoices(nodes, rosterNodeDefaults(resources.groups));
	if (liveNodes !== nodes) setNodes(liveNodes);
	const [stopAllOpen, setStopAllOpen] = useState(false);
	const listRef = useRef<HTMLDivElement>(null);
	const now = useNow();
	const preview = useResourcePreview(workspaceId, sessionId, resources.groups.mcpServers);
	const mcpUsage = useMcpServerUsage(sessionId, resources.groups.mcpServers);
	const watchesMcp = !!resources.groups.mcpServers?.length;
	useEffect(
		() => (watchesMcp && connectionGeneration > 0 ? watchMcpWorkspace(workspaceId) : undefined),
		[watchesMcp, workspaceId, connectionGeneration],
	);
	useEffect(() => {
		if (resources.knownUnsupported) setStopAllOpen(false);
	}, [resources.knownUnsupported]);
	const onOpen = useCallback(
		(target: ResourceOpenTarget, intent: ResourceOpenIntent) =>
			openResourceTab(workspaceId, { sessionId, ...target }, intent),
		[workspaceId, sessionId],
	);
	const openPeer = useCallback(
		(peerSessionId: string) => {
			const projectId = selectWorkspaceById(useAppStore.getState(), workspaceId)?.projectId;
			if (projectId) void openWorkspace({ workspaceId, projectId, sessionId: peerSessionId });
		},
		[workspaceId],
	);
	const stopPeer = useCallback(
		(peerSessionId: string) =>
			void getTransport()
				.request("session.abort", { sessionId: peerSessionId })
				.catch((err: unknown) => toast.error(errorText(err), t("resources.peers.stopFailed"))),
		[t],
	);

	if (!resources.visible) {
		return (
			<div
				data-testid="resources-pane"
				data-state={resources.knownUnsupported ? "unsupported" : "loading"}
				className="flex h-full items-center justify-center p-16 text-center text-text-subtle tr-text-ui"
			>
				{resources.knownUnsupported
					? t("resources.pane.needsNewerHost")
					: t("resources.inspector.loading")}
			</div>
		);
	}

	const { groups } = resources;
	return (
		<div data-testid="resources-pane" className="flex h-full min-h-0 flex-col">
			<ResourcesRoster
				scope={title}
				working={working}
				listRef={listRef}
				{...groups}
				now={now}
				authoritative={resources.authoritative}
				loading={resources.loading}
				staleness={resources.staleness}
				error={resources.projection?.error ?? null}
				actions={resources.actions}
				expanded={expanded}
				onExpandedChange={(kind, open) =>
					setExpanded((previous) => ({ ...previous, [kind]: open }))
				}
				sections={liveSections}
				onSectionChange={(section, open, defaultOpen) =>
					setSections((previous) => ({ ...previous, [section]: { open, defaultOpen } }))
				}
				nodes={liveNodes}
				onNodeChange={(id, open, defaultOpen) =>
					setNodes((previous) => ({ ...previous, [id]: { open, defaultOpen } }))
				}
				{...(resources.loadOlder ? { onLoadMore: resources.loadOlder } : {})}
				retained={resources.retained}
				selectedId={selection.id}
				onSelect={(id) => setSelection((previous) => ({ ...previous, id }))}
				onOpen={onOpen}
				onRetry={resources.retry}
				onStopCommand={resources.stopCommand}
				onStopSubagent={resources.stopSubagent}
				onStopBatch={resources.stopBatch}
				onStopAll={() => setStopAllOpen(true)}
				mcpUsage={mcpUsage}
				onOpenMcpSettings={() => useAppStore.getState().openSettings(SettingsSection.Mcp)}
				onSetMcpEnabled={resources.setMcpEnabled}
				onReconnectMcp={resources.reconnectMcp}
				preview={preview}
				peers={resources.projection?.snapshot?.peers}
				onOpenPeer={openPeer}
				onStopPeer={stopPeer}
			/>
			<StopAllSubagentsDialog
				open={stopAllOpen}
				onOpenChange={setStopAllOpen}
				count={groups.subagents.length}
				nested={groups.subagents.some((child) => child.spawnedBy !== undefined)}
				commands={groups.childCommands.filter(isActiveBackgroundCommand).length}
				disabled={
					!resources.authoritative ||
					groups.subagents.length === 0 ||
					!!resources.actions.all?.pending
				}
				onConfirm={resources.stopAll}
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					listRef.current?.focus();
				}}
			/>
		</div>
	);
}
