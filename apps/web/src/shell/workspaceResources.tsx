import type { MessageKey } from "@thinkrail/locales";
import { t, useT } from "@thinkrail/locales/react";
import { Button } from "@thinkrail/ui/button";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { OpenChanges } from "../chat/fileTargets";
import type { SuggestionShortcut } from "../chat/SuggestionChips";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { preloadedLazy } from "../components/preloadedLazy";
import { type ChatAction, type LayoutAttention, layoutResourceIdentity } from "../lib";
import { DiffPane } from "../panels/DiffPane";
import { FilePane } from "../panels/FilePane";
import { fileComparisonTab } from "../panels/openTabs";
import { useRemoteControl } from "../panels/RemoteControlDialog";
import { selectActiveReviewedPath } from "../panels/ReviewPanel";
import { useShareChat } from "../panels/ShareDialog";
import {
	createChangesTab,
	type EditorTab,
	isChatWorkspace,
	isConnectedGeneration,
	isFileComparison,
	type LayoutIntent,
	selectDiffTabTargetRef,
	selectLayoutToolShowing,
	selectWorkspaceById,
	selectWorkspaceTick,
	type TerminalTab,
	toast,
	useAppStore,
} from "../store";
import { errorText, getTransport } from "../transport";
import {
	currentChatDestination,
	hydrateChatResource,
	useChatLocationReconciliation,
	useComposerFocusExpiry,
	useDeletedChatPlacementReconciliation,
	useWorkspaceChatCatalogReconciliation,
} from "./chatReconciliation";
import { useBadgedChatActions } from "./extensionBadges";
import {
	collectAllGroups,
	findPlacedResource,
	type LayoutAuxiliaryRegion,
	type LayoutCenterTab,
	type LayoutTabFocusRequest,
	showingAuxiliaryKey,
	type WorkspaceLayoutDocument,
} from "./layout";
import { toLayoutTab, useLayoutIntentProcessing } from "./layoutIntents";
import {
	applyLayoutAttention,
	commitWorkspaceLayout,
	useWorkspaceLayoutState,
} from "./layoutState";
import { syncLegacySelectionFromAttention, useLegacySelectionAdapter } from "./legacySelection";
import { useTerminalPlacementReconciliation } from "./terminalReconciliation";

export const ChatView = preloadedLazy(() => import("../chat/ChatView"));
export const PlanPane = lazy(() => import("../panels/PlanPane"));
export const ResourcesRailPane = lazy(() => import("../chat/ResourcesRailPane"));
const ChangesReviewPane = lazy(() =>
	import("../panels/ChangesReviewPane").then((module) => ({ default: module.ChangesReviewPane })),
);
const ResourceTabBody = lazy(() => import("../chat/ResourceTab"));

const NO_EDITOR_TABS: EditorTab[] = [];

const RESTORING_LABEL = {
	file: "shell.workbench.restoring.file",
	changes: "shell.workbench.restoring.changes",
	diff: "shell.workbench.restoring.diff",
	editor: "shell.workbench.restoring.editor",
	chat: "shell.workbench.restoring.chat",
	plan: "shell.workbench.restoring.plan",
	resource: "shell.workbench.restoring.resource",
	terminal: "shell.workbench.restoring.terminal",
} satisfies Record<string, MessageKey>;

/** A chat without a project has no repository: git- and spec-backed bodies say so instead of asking the host. */
export function ChatUnavailable() {
	const t = useT();
	return (
		<div
			data-testid="chat-tool-unavailable"
			className="flex h-full items-center justify-center p-16 text-center text-text-subtle tr-text-ui"
		>
			{t("panels.chats.notAvailable")}
		</div>
	);
}

export function MissingResource({ kind }: { kind: keyof typeof RESTORING_LABEL }) {
	const t = useT();
	return (
		<LoadingRegion
			rows={12}
			label={t(RESTORING_LABEL[kind])}
			className="h-full overflow-hidden p-16"
		/>
	);
}

type EditorResourceTab = Extract<LayoutCenterTab, { kind: "file" | "diff" | "changes" }>;
type EditorResource = Extract<EditorTab, { kind: "file" | "diff" | "changes" }>;

function isEditorResource(tab: EditorTab): tab is EditorResource {
	return tab.kind === "file" || tab.kind === "diff" || tab.kind === "changes";
}

function findEditorResource(
	tabs: readonly EditorTab[],
	id: string,
	identity: string,
): EditorResource | undefined {
	const exact = tabs.find((candidate) => candidate.id === id);
	if (exact && isEditorResource(exact) && layoutResourceIdentity(exact) === identity) return exact;
	return tabs.find(
		(candidate): candidate is EditorResource =>
			isEditorResource(candidate) && layoutResourceIdentity(candidate) === identity,
	);
}

export function EditorResourceBody({
	workspaceId,
	tab,
}: {
	workspaceId: string;
	tab: EditorResourceTab;
}) {
	const t = useT();
	const identity = layoutResourceIdentity(tab);
	const editor = useAppStore((state) =>
		findEditorResource(state.tabsByWorkspace[workspaceId] ?? NO_EDITOR_TABS, tab.id, identity),
	);
	const chat = useAppStore((state) => {
		const workspace = selectWorkspaceById(state, workspaceId);
		return workspace !== null && isChatWorkspace(workspace);
	});
	if (chat && tab.kind !== "file" && !isFileComparison(tab)) return <ChatUnavailable />;
	if (!editor) {
		return <MissingResource kind={tab.kind} />;
	}
	return (
		<ErrorBoundary
			label={t("shell.workbench.panel.editor")}
			reportId="editor"
			resetKeys={[workspaceId, tab.id]}
		>
			<Suspense fallback={<MissingResource kind="editor" />}>
				{editor.kind === "file" ? (
					<FilePane tab={editor} />
				) : editor.kind === "diff" ? (
					<DiffPane tab={editor} />
				) : (
					<ChangesReviewPane tab={editor} />
				)}
			</Suspense>
		</ErrorBoundary>
	);
}

const CHAT_RETRY_DELAY_MS = 4000;

/** Stands for a chat that is not on this page yet, with a way to ask again when it takes long or failed. */
export function RestoringChat({
	failed = false,
	onRetry,
}: {
	failed?: boolean;
	onRetry: () => void;
}) {
	const t = useT();
	const [stalled, setStalled] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setStalled(true), CHAT_RETRY_DELAY_MS);
		return () => clearTimeout(timer);
	}, []);
	if (!stalled && !failed) return <MissingResource kind="chat" />;
	return (
		<div className="flex h-full flex-col items-center justify-center gap-8 text-text-muted">
			<span className="tr-text-ui">
				{failed ? t("shell.workbench.chatRestoreFailed") : t("shell.workbench.chatRestoreSlow")}
			</span>
			<Button variant="outline" size="m" onClick={onRetry}>
				{t("common.retry")}
			</Button>
		</div>
	);
}

export function ChatResourceBody({
	workspaceId,
	tab,
	onOpenFile,
	landingChord,
	suggestionShortcuts,
	composerKeys,
	chatActions,
	onOpenResources,
	onOpenContext,
	onOpenChanges,
}: {
	workspaceId: string;
	tab: Extract<LayoutCenterTab, { kind: "chat" }>;
	onOpenFile: (path: string, line?: number) => void;
	landingChord: string;
	suggestionShortcuts: readonly SuggestionShortcut[];
	composerKeys: readonly string[];
	chatActions: readonly ChatAction[];
	onOpenResources?: () => void;
	onOpenContext?: () => void;
	onOpenChanges?: OpenChanges;
}) {
	const t = useT();
	const badgedActions = useBadgedChatActions(workspaceId, chatActions);
	const available = useAppStore((state) => state.sessions[tab.sessionId] !== undefined);
	const remoteControl = useRemoteControl(workspaceId, tab.sessionId);
	const share = useShareChat(workspaceId, tab.sessionId);
	const headerActions = [share.item, remoteControl.item].filter((item) => item !== null);
	if (available) {
		return (
			<ErrorBoundary
				label={t("shell.workbench.panel.chat")}
				reportId="chat"
				resetKeys={[workspaceId, tab.id]}
			>
				<Suspense fallback={<MissingResource kind="chat" />}>
					<ChatView
						sessionId={tab.sessionId}
						workspaceId={workspaceId}
						onOpenFile={onOpenFile}
						landingChord={landingChord}
						suggestionShortcuts={suggestionShortcuts}
						composerKeys={composerKeys}
						chatActions={badgedActions}
						headerActions={headerActions}
						onOpenResources={onOpenResources}
						onOpenContext={onOpenContext}
						onOpenChanges={onOpenChanges}
					/>
				</Suspense>
				{share.dialog}
				{remoteControl.dialog}
			</ErrorBoundary>
		);
	}
	const retry = () => {
		void hydrateChatResource(workspaceId, tab.sessionId)
			.then((installed) => {
				if (installed) return;
				const { state, current } = currentChatDestination(workspaceId, tab, undefined);
				if (
					current &&
					!state.removedWorkspaceIds[workspaceId] &&
					!state.deletedSessionsByWorkspace[workspaceId]?.[tab.sessionId]
				) {
					toast.error(
						t("shell.workbench.chatRestoreFailed"),
						t("shell.workbench.chatRestoreFailedTitle"),
					);
				}
			})
			.catch((error) => {
				const { state, current } = currentChatDestination(workspaceId, tab, undefined);
				if (
					current &&
					!state.removedWorkspaceIds[workspaceId] &&
					!state.deletedSessionsByWorkspace[workspaceId]?.[tab.sessionId]
				) {
					toast.error(errorText(error), t("shell.workbench.chatRestoreFailedTitle"));
				}
			});
	};
	return <RestoringChat key={tab.sessionId} onRetry={retry} />;
}

export function ResourceTabResourceBody({
	workspaceId,
	tab,
}: {
	workspaceId: string;
	tab: Extract<LayoutCenterTab, { kind: "resource" }>;
}) {
	const t = useT();
	const hydrated = useAppStore((state) => state.sessions[tab.sessionId] !== undefined);
	const connected = useAppStore((state) => state.status === "connected");
	useEffect(() => {
		if (connected && !hydrated)
			void hydrateChatResource(workspaceId, tab.sessionId).catch(() => {});
	}, [connected, hydrated, workspaceId, tab.sessionId]);
	return (
		<ErrorBoundary
			label={t("shell.workbench.panel.resource")}
			reportId="resource_tab"
			resetKeys={[workspaceId, tab.id]}
		>
			<Suspense fallback={<MissingResource kind="resource" />}>
				<ResourceTabBody workspaceId={workspaceId} tab={tab} />
			</Suspense>
		</ErrorBoundary>
	);
}

function useTerminalReservation(workspaceId: string): void {
	const status = useAppStore((state) => state.status);
	const connectionGeneration = useAppStore((state) => state.connectionGeneration);
	const pendingIntent = useAppStore((state) =>
		state.layoutIntents.find(
			(intent): intent is Extract<LayoutIntent, { kind: "place-terminal" }> =>
				intent.kind === "place-terminal" &&
				intent.workspaceId === workspaceId &&
				state.terminalsByWorkspace[workspaceId]?.some(
					(tab) => tab.tabKey === intent.tabKey && tab.reservationPending,
				) === true,
		),
	);

	useEffect(() => {
		if (!pendingIntent || status !== "connected" || connectionGeneration === 0) return;
		let current = true;
		void getTransport()
			.request("terminal.reserve", {
				workspaceId,
				tabKey: pendingIntent.tabKey,
				title: pendingIntent.title,
			})
			.then(() => {
				const state = useAppStore.getState();
				if (
					!current ||
					!isConnectedGeneration(state, connectionGeneration) ||
					state.removedWorkspaceIds[workspaceId]
				) {
					return;
				}
				state.confirmTerminalReservation(workspaceId, pendingIntent.tabKey);
			})
			.catch((error) => {
				const state = useAppStore.getState();
				if (
					!current ||
					!isConnectedGeneration(state, connectionGeneration) ||
					state.removedWorkspaceIds[workspaceId]
				) {
					return;
				}
				const stillPending = state.terminalsByWorkspace[workspaceId]?.some(
					(tab) => tab.tabKey === pendingIntent.tabKey && tab.reservationPending,
				);
				if (!stillPending) return;
				state.rejectTerminalReservation(workspaceId, pendingIntent.tabKey);
				toast.error(errorText(error), t("shell.workbench.terminalCreateFailed"));
			});
		return () => {
			current = false;
		};
	}, [connectionGeneration, pendingIntent, status, workspaceId]);
}

export interface WorkspaceResources {
	readonly commit: (
		next: WorkspaceLayoutDocument,
		nextAttention?: LayoutAttention,
		panelsToRestore?: readonly LayoutAuxiliaryRegion[],
	) => void;
	readonly changeAttention: (next: LayoutAttention) => void;
	readonly terminals: readonly TerminalTab[];
}

/** Converges one workspace's host resources with this surface's local placement; every projection of the workspace mounts it once. */
export function useWorkspaceResources(
	workspaceId: string,
	requestFocus: (request: LayoutTabFocusRequest) => void,
): WorkspaceResources {
	const status = useAppStore((state) => state.status);
	const connectionGeneration = useAppStore((state) => state.connectionGeneration);
	const document = useAppStore((state) => state.layoutDocumentsByWorkspace[workspaceId]);
	const editorTabs = useAppStore((state) => state.tabsByWorkspace[workspaceId] ?? NO_EDITOR_TABS);
	const activeReviewedPath = useAppStore((state) => selectActiveReviewedPath(state, workspaceId));
	const readActiveReviewedPath = useCallback(
		() => selectActiveReviewedPath(useAppStore.getState(), workspaceId),
		[workspaceId],
	);
	const readAuxiliary = useCallback(() => {
		const state = useAppStore.getState();
		const layout = state.layoutDocumentsByWorkspace[workspaceId];
		const layoutAttention = state.layoutAttentionByWorkspace[workspaceId];
		return layout && layoutAttention
			? {
					reviewShowing: selectLayoutToolShowing(state, workspaceId, "review"),
					showingKey: showingAuxiliaryKey(layout, layoutAttention),
				}
			: { reviewShowing: false, showingKey: "" };
	}, [workspaceId]);

	useWorkspaceLayoutState(workspaceId);

	useEffect(() => {
		if (!document) return;
		const state = useAppStore.getState();
		if (state.layoutDocumentsByWorkspace[workspaceId] !== document) return;
		const placed = new Set(
			collectAllGroups(document)
				.flatMap((group) => group.tabs)
				.map(layoutResourceIdentity),
		);
		const opening = new Set(
			state.layoutIntents.flatMap((intent) => {
				if (intent.workspaceId !== workspaceId || intent.kind !== "open") return [];
				const resource = toLayoutTab(intent.tab);
				return resource ? [layoutResourceIdentity(resource)] : [];
			}),
		);
		for (const tab of editorTabs) {
			const resource = toLayoutTab(tab);
			const identity = resource ? layoutResourceIdentity(resource) : null;
			if (identity && (placed.has(identity) || opening.has(identity))) continue;
			const latest = useAppStore.getState();
			if (latest.layoutDocumentsByWorkspace[workspaceId] !== document) return;
			const current = (latest.tabsByWorkspace[workspaceId] ?? []).find(
				(candidate) => candidate.id === tab.id,
			);
			const currentResource = current ? toLayoutTab(current) : null;
			if (
				!current ||
				!identity ||
				!currentResource ||
				layoutResourceIdentity(currentResource) !== identity
			) {
				continue;
			}
			if (current.kind === "chat") {
				latest.closeChatToHistory(current.sessionId, false, workspaceId, false);
			} else {
				latest.closeTab(current.id, false, false, workspaceId);
			}
		}
	}, [document, editorTabs, workspaceId]);

	const changeAttention = useCallback(
		(next: LayoutAttention) => {
			const state = useAppStore.getState();
			if (state.removedWorkspaceIds[workspaceId]) return;
			applyLayoutAttention(workspaceId, next);
			syncLegacySelectionFromAttention(workspaceId);
		},
		[workspaceId],
	);

	const commit = useCallback(
		(
			next: WorkspaceLayoutDocument,
			nextAttention?: LayoutAttention,
			panelsToRestore?: readonly LayoutAuxiliaryRegion[],
		) => {
			void commitWorkspaceLayout(workspaceId, next, {
				...(document ? { baseDocument: document } : {}),
				...(nextAttention ? { attention: nextAttention } : {}),
				...(panelsToRestore ? { panelsToRestore } : {}),
			}).catch(() => {});
		},
		[document, workspaceId],
	);

	useLegacySelectionAdapter(workspaceId, activeReviewedPath, readActiveReviewedPath, readAuxiliary);
	useDeletedChatPlacementReconciliation(workspaceId);
	useTerminalReservation(workspaceId);
	useLayoutIntentProcessing(workspaceId, commit, changeAttention, requestFocus);
	useWorkspaceChatCatalogReconciliation(workspaceId, commit);
	const { terminals } = useTerminalPlacementReconciliation(workspaceId, commit);
	useChatLocationReconciliation(workspaceId, changeAttention);
	useComposerFocusExpiry(workspaceId);

	useEffect(() => {
		if (!document || status !== "connected") return;
		if (useAppStore.getState().layoutDocumentsByWorkspace[workspaceId] !== document) return;
		let current = true;
		const cache = useAppStore.getState().tabsByWorkspace[workspaceId] ?? [];
		const cachedResources = new Set(
			cache.flatMap((item) => {
				const resource = toLayoutTab(item);
				return resource &&
					(resource.kind === "file" || resource.kind === "diff" || resource.kind === "changes")
					? [layoutResourceIdentity(resource)]
					: [];
			}),
		);
		for (const tab of collectAllGroups(document).flatMap((group) => group.tabs)) {
			if (tab.kind !== "file" && tab.kind !== "diff" && tab.kind !== "changes") continue;
			const identity = layoutResourceIdentity(tab);
			if (cachedResources.has(identity)) continue;
			if (tab.kind === "changes") {
				useAppStore
					.getState()
					.openTab(createChangesTab(workspaceId, tab.id, tab.name, tab.scope), "keep", false, {
						activate: false,
					});
				continue;
			}
			if (isFileComparison(tab)) {
				useAppStore
					.getState()
					.openTab(
						{ ...fileComparisonTab(workspaceId, tab.before, tab.path), id: tab.id },
						"keep",
						false,
						{ activate: false },
					);
				continue;
			}
			const cacheArrived = () =>
				(useAppStore.getState().tabsByWorkspace[workspaceId] ?? []).some((item) => {
					const resource = toLayoutTab(item);
					return resource !== null && layoutResourceIdentity(resource) === identity;
				});
			const currentPlacement = () => {
				const latest = useAppStore.getState().layoutDocumentsByWorkspace[workspaceId];
				return latest ? findPlacedResource(latest, tab) : null;
			};
			const loadedTick = selectWorkspaceTick(useAppStore.getState(), workspaceId);
			if (tab.kind === "file") {
				void getTransport()
					.request("fs.readFile", { workspaceId, path: tab.path })
					.then(({ content, meta }) => {
						const latest = useAppStore.getState();
						if (!current || !isConnectedGeneration(latest, connectionGeneration)) return;
						const placed = currentPlacement();
						if (placed?.kind !== "file" || cacheArrived()) return;
						useAppStore.getState().openTab(
							{
								kind: "file",
								id: placed.id,
								workspaceId,
								path: placed.path,
								name: placed.name,
								content,
								meta,
								loadedTick,
							},
							"keep",
							false,
							{ activate: false },
						);
					})
					.catch(() => {});
			} else {
				const loadedTarget = selectDiffTabTargetRef(useAppStore.getState(), {
					workspaceId,
					scope: tab.scope,
				});
				void getTransport()
					.request("git.diffFile", { workspaceId, path: tab.path, scope: tab.scope })
					.then(({ original, modified, meta, originalOid }) => {
						const latest = useAppStore.getState();
						if (!current || !isConnectedGeneration(latest, connectionGeneration)) return;
						const placed = currentPlacement();
						if (placed?.kind !== "diff" || isFileComparison(placed) || cacheArrived()) return;
						useAppStore.getState().openTab(
							{
								kind: "diff",
								id: placed.id,
								workspaceId,
								path: placed.path,
								scope: placed.scope,
								name: placed.name,
								original,
								modified,
								meta,
								originalOid,
								loadedTick,
								loadedTarget,
							},
							"keep",
							false,
							{ activate: false },
						);
					})
					.catch(() => {});
			}
		}
		return () => {
			current = false;
		};
	}, [connectionGeneration, document, status, workspaceId]);

	return { commit, changeAttention, terminals };
}
