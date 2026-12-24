import {
	DndContext,
	type DragEndEvent,
	DragOverlay,
	MouseSensor,
	pointerWithin,
	useDraggable,
	useDroppable,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	RiArrowDownLine as ArrowDown,
	RiArrowGoBackLine as ArrowGoBack,
	RiArrowUpLine as ArrowUp,
	RiCheckLine as Check,
	RiArrowDownSLine as ChevronDown,
	RiArrowRightSLine as ChevronRight,
	RiFileCopyLine as Copy,
	RiExternalLinkLine as ExternalLink,
	RiFolderOpenLine as FolderOpen,
	RiGitBranchLine as GitBranch,
	RiHome2Line as House,
	RiMailOpenLine as MailOpen,
	RiMailUnreadLine as MailUnread,
	RiMore2Line as MoreVertical,
	RiPencilLine as Pencil,
	RiAddLine as Plus,
	RiAlertLine,
	RiCheckboxCircleLine,
	RiFolderFill,
	RiFolderLine,
	RiFolderOpenFill,
	RiGitBranchFill,
	RiHome2Fill,
	RiDeleteBin6Line as Trash2,
	RiCloseLine as X,
} from "@remixicon/react";
import type { EditorInfo, Project, Workspace, WorkspaceCreation } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { Button, IconButton } from "@thinkrail/ui/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
	openContextMenuFromKeyboard,
} from "@thinkrail/ui/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { LoadingRegion } from "@thinkrail/ui/skeleton";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { useTreeItem } from "@thinkrail/ui/tree-item";
import { cn } from "@thinkrail/ui/utils";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { AttentionDot } from "@/components/AttentionDot";
import { RunningIcon } from "@/components/RunningIcon";
import { type ChatAction, copyText } from "@/lib";
import { useNow } from "../components/useNow";
import {
	isChatWorkspace,
	isDefaultWorkspace,
	isExternalWorkspace,
	SETTLED_SHELF_MORE,
	SETTLED_SHELF_PAGE,
	type SettledReason,
	selectActiveWorkspace,
	selectActiveWorkspaceProjectId,
	selectAllows,
	selectAutoSettledCounts,
	selectMayAddProjects,
	selectProjectIsRunning,
	selectProjectNeedsAttention,
	selectRepoProjects,
	selectSettledRemovalCandidates,
	selectSupportsOnboarding,
	selectWorkspaceIsRunning,
	selectWorkspaceNeedsAttention,
	selectWorkspacePartition,
	selectWorkspaceReadAction,
	selectWorkspaceSettleBlocked,
	settledReasonLabel,
	settledReasonTitle,
	supportsWorkspaceReadState,
	toast,
	useAppStore,
	type WorkspaceReadAction,
	workspaceName,
} from "../store";
import { errorText, getTransport } from "../transport";
import { AddProjectMenu } from "./AddProjectMenu";
import { ChatsSection } from "./ChatsSection";
import { ConfirmDialog } from "./ConfirmDialog";
import { ExistingWorktreeDialog } from "./ExistingWorktreeDialog";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";
import { RemoveWorkspaceDialog } from "./RemoveWorkspaceDialog";
import { SectionHeader } from "./SectionHeader";
import {
	announceSettledShelf,
	SETTLED_NOTICE_QUIET_MS,
	settledShelfNoticed,
} from "./settledShelfNotice";
import { startProjectSetupChat } from "./setupPrompt";
import {
	focusTreeItemOnMenuClose,
	Tree,
	treeRowControlProps,
	treeRowKey,
	treeToggleProps,
	useTreeKeys,
} from "./treeNavigation";
import { useOpenProject } from "./useOpenProject";
import { WorkspaceCreationRow } from "./WorkspaceCreation";
import {
	canMoveProject,
	canRenameProject,
	canRenameWorkspace,
	canSettleWorkspace,
	loadProjectWorkspaces,
	markWorkspaceRead,
	markWorkspaceUnread,
	moveProject,
	openWorkspaceIn,
	renameProject,
	renameWorkspace,
	revealWorkspace,
	settleWorkspace,
	unsettleWorkspace,
	useEditors,
	useInlineRename,
} from "./workspaceActions";

const HOVER_CONTROL_CLASS =
	"shrink-0 opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100";

type ProjectPlacement = "before" | "after";

interface ProjectDrop {
	projectId: string;
	placement: ProjectPlacement;
}

const QUIET_DRAG_ANNOUNCEMENTS = {
	onDragStart: () => undefined,
	onDragOver: () => undefined,
	onDragEnd: () => undefined,
	onDragCancel: () => undefined,
};

function groupCreationsByProject(
	creations: Record<string, WorkspaceCreation>,
): Record<string, WorkspaceCreation[]> {
	const grouped: Record<string, WorkspaceCreation[]> = {};
	for (const creation of Object.values(creations)) {
		grouped[creation.projectId] = [...(grouped[creation.projectId] ?? []), creation];
	}
	for (const list of Object.values(grouped)) list.sort((a, b) => b.startedAt - a.startedAt);
	return grouped;
}

export function ProjectTree({
	newWorkspaceShortcut,
	chatActions,
}: {
	newWorkspaceShortcut: readonly string[];
	chatActions?: readonly ChatAction[] | undefined;
}) {
	const t = useT();
	const projects = useAppStore(useShallow(selectRepoProjects));
	const recentProjects = useAppStore((s) => s.recentProjects);
	const selectedProjectId = useAppStore((s) => s.selectedProjectId);
	const workspaces = useAppStore((s) => s.workspaces);
	const workspaceCreations = useAppStore((s) => s.workspaceCreations);
	const activeCreationId = useAppStore((s) => s.activeCreationId);
	const creationsByProject = groupCreationsByProject(workspaceCreations);
	const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
	const projectsCollapsed = useAppStore((s) => s.collapsedPanelSections.projects === true);
	const activeWorkspaceLiveLatch = useAppStore((s) => s.activeWorkspaceLiveLatch);
	const protocolVersion = useAppStore((s) => s.protocolVersion);
	const mayAddProjects = useAppStore(selectMayAddProjects);
	const supportsCreate = useAppStore(selectSupportsOnboarding);
	const supportsSettling = useAppStore((s) => s.workspaceSettlingSupported);
	const supportsSettleAttention = useAppStore((s) => s.workspaceSettleAttentionSupported);
	const sessionStateSnapshotInstalled = useAppStore((s) => s.sessionStateSnapshotInstalled);
	const sessionStateByWorkspace = useAppStore((s) => s.sessionStateByWorkspace);
	const settleIdleDays = useAppStore((s) => s.settleIdleDays);
	const settledRemovalDays = useAppStore((s) => s.settledRemovalDays);
	const settledShelfExpanded = useAppStore((s) => s.settledShelfExpanded);
	const settledShelfShown = useAppStore((s) => s.settledShelfShown);
	const now = useNow();
	const canMove = canMoveProject(protocolVersion);
	const dragSensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }));
	const [draggingProjectId, setDraggingProjectId] = useState<string | null>(null);
	const [moveAnnouncement, setMoveAnnouncement] = useState("");
	const draggingIndex = projects.findIndex((project) => project.id === draggingProjectId);
	const draggingProject = projects[draggingIndex];

	const editors = useEditors();

	const expandedProjectIds = useAppStore((s) => s.expandedProjectIds);
	const [dialogProjectId, setDialogProjectId] = useState<string | null>(null);
	const [existingDialogProjectId, setExistingDialogProjectId] = useState<string | null>(null);
	const addProjectButtonRef = useRef<HTMLButtonElement>(null);
	const projectNameButtonsRef = useRef(new Map<string, HTMLButtonElement>());
	const workspaceDialogReturnFocusIdRef = useRef<string | null>(null);
	const existingDialogReturnFocusIdRef = useRef<string | null>(null);

	const registerProjectNameButton = useCallback(
		(projectId: string, element: HTMLButtonElement | null) => {
			if (element) projectNameButtonsRef.current.set(projectId, element);
			else projectNameButtonsRef.current.delete(projectId);
		},
		[],
	);
	const focusProjectNameOrAdd = useCallback((projectId?: string) => {
		requestAnimationFrame(() => {
			const projectButton = projectId ? projectNameButtonsRef.current.get(projectId) : undefined;
			(projectButton ?? addProjectButtonRef.current)?.focus();
		});
	}, []);

	const activeProjectId = useAppStore(selectActiveWorkspaceProjectId);
	const activeIsChat = useAppStore((s) => {
		const active = selectActiveWorkspace(s);
		return active !== null && isChatWorkspace(active);
	});
	useEffect(() => {
		if (activeProjectId) useAppStore.getState().expandProject(activeProjectId);
	}, [activeProjectId]);
	useEffect(() => {
		if (activeIsChat) useAppStore.getState().expandPanelSection("chats");
	}, [activeIsChat, activeWorkspaceId]);
	useEffect(() => {
		if ((activeProjectId && !activeIsChat) || activeCreationId) {
			useAppStore.getState().expandPanelSection("projects");
		}
	}, [activeProjectId, activeWorkspaceId, activeIsChat, activeCreationId]);

	const partitionState = {
		workspaces,
		workspaceSettlingSupported: supportsSettling,
		workspaceSettleAttentionSupported: supportsSettleAttention,
		sessionStateByWorkspace,
		activeWorkspaceId,
		activeWorkspaceLiveLatch,
		settleIdleDays,
	};
	const activeSettledIndex =
		activeProjectId && activeWorkspaceId
			? selectWorkspacePartition(partitionState, activeProjectId, now).settled.findIndex(
					(row) => row.workspace.id === activeWorkspaceId,
				)
			: -1;
	useEffect(() => {
		if (!activeProjectId || activeSettledIndex < 0) return;
		const store = useAppStore.getState();
		store.toggleSettledShelf(activeProjectId, true);
		store.showMoreSettled(activeProjectId, activeSettledIndex + 1);
	}, [activeProjectId, activeSettledIndex]);

	const autoSettledKey = selectAutoSettledCounts(partitionState, now)
		.map(({ projectId, count }) => `${projectId}:${count}`)
		.join(",");
	useEffect(() => {
		if (autoSettledKey === "" || settledShelfNoticed()) return;
		const timer = setTimeout(announceSettledShelf, SETTLED_NOTICE_QUIET_MS);
		return () => clearTimeout(timer);
	}, [autoSettledKey]);

	const accessPrincipal = useAppStore((s) => s.accessPrincipal);
	const removalCandidates = selectSettledRemovalCandidates(
		{
			...partitionState,
			settledRemovalDays,
			protocolVersion,
			sessionStateSnapshotInstalled,
			accessPrincipal,
		},
		now,
	);

	const connectionGeneration = useAppStore((s) => s.connectionGeneration);
	const [listFailures, setListFailures] = useState<Readonly<Record<string, string>>>({});
	const [failuresGeneration, setFailuresGeneration] = useState(connectionGeneration);
	if (failuresGeneration !== connectionGeneration) {
		setFailuresGeneration(connectionGeneration);
		setListFailures({});
	}
	const clearListFailure = useCallback((projectId: string) => {
		setListFailures((current) => {
			if (!(projectId in current)) return current;
			return Object.fromEntries(Object.entries(current).filter(([id]) => id !== projectId));
		});
	}, []);
	const loadWorkspaces = useCallback(
		(projectId: string): Promise<void> =>
			loadProjectWorkspaces(projectId).then(
				() => clearListFailure(projectId),
				(error: unknown) => {
					const cause = errorText(error, "");
					setListFailures((current) => ({ ...current, [projectId]: cause }));
					throw error;
				},
			),
		[clearListFailure],
	);

	const pendingListLoadsRef = useRef(new Set<string>());
	useEffect(() => {
		for (const project of projects) {
			if (workspaces[project.id]) continue;
			const needsRollupCheck =
				supportsSettling &&
				supportsSettleAttention &&
				(selectProjectNeedsAttention({ sessionStateByWorkspace }, project.id) ||
					selectProjectIsRunning({ sessionStateByWorkspace }, project.id));
			if (!expandedProjectIds[project.id] && !needsRollupCheck) continue;
			if (listFailures[project.id] !== undefined) continue;
			if (pendingListLoadsRef.current.has(project.id)) continue;
			pendingListLoadsRef.current.add(project.id);
			void loadWorkspaces(project.id)
				.catch(() => {})
				.finally(() => pendingListLoadsRef.current.delete(project.id));
		}
	}, [
		projects,
		expandedProjectIds,
		workspaces,
		supportsSettling,
		supportsSettleAttention,
		sessionStateByWorkspace,
		listFailures,
		loadWorkspaces,
	]);

	const selectProject = async (projectId: string) => {
		useAppStore.getState().selectProject(projectId, { reveal: true });
		await loadWorkspaces(projectId);
	};

	const selectWorkspace = (workspace: Workspace) => {
		useAppStore.getState().activateWorkspace(workspace);
	};

	const toggleExpand = (projectId: string) => {
		const store = useAppStore.getState();
		const willExpand = !store.expandedProjectIds[projectId];
		store.toggleProjectExpanded(projectId);
		if (!willExpand) return;
		clearListFailure(projectId);
		void loadWorkspaces(projectId).catch(() => {});
	};

	const { openProject, pickAndOpen, enterHostPath, startNewProject, cloneRepository, dialogs } =
		useOpenProject(async (project, { setup }) => {
			await selectProject(project.id).catch(() => {});
			if (setup) await startProjectSetupChat(project.id);
		});

	const onExistingWorktreeOpened = async (workspace: Workspace) => {
		const rows = await getTransport().request("workspace.list", {
			projectId: workspace.projectId,
		});
		const attached = rows.find((candidate) => candidate.id === workspace.id);
		if (!attached) throw new Error(t("panels.projectTree.attachedWorktreeMissing"));
		const store = useAppStore.getState();
		store.expandProject(workspace.projectId);
		store.setWorkspaces(workspace.projectId, rows);
		store.activateWorkspace(attached);
	};

	const closeProject = (project: Project) => {
		void getTransport()
			.request("project.close", { id: project.id })
			.catch((err) => {
				toast.error(errorText(err, t("panels.projectTree.closeFailed", { name: project.name })));
			});
	};

	const openWorkspaceDialog = (projectId: string, returnFocusToProject: boolean) => {
		workspaceDialogReturnFocusIdRef.current = returnFocusToProject ? projectId : null;
		setDialogProjectId(projectId);
	};

	const openExistingWorktreeDialog = (projectId: string) => {
		existingDialogReturnFocusIdRef.current = projectId;
		setExistingDialogProjectId(projectId);
	};

	const move = async (
		project: Project,
		targetId: string,
		placement: ProjectPlacement,
		restoreFocus: boolean,
	) => {
		if (!(await moveProject(project.id, targetId, placement))) return;
		const order = selectRepoProjects(useAppStore.getState());
		const position = order.findIndex((candidate) => candidate.id === project.id) + 1;
		if (position > 0) {
			setMoveAnnouncement(
				t("panels.projectTree.moved", { name: project.name, position, total: order.length }),
			);
		}
		if (restoreFocus) focusProjectNameOrAdd(project.id);
	};

	const dropProject = ({ active, over }: DragEndEvent) => {
		setDraggingProjectId(null);
		const drop = over?.data.current as ProjectDrop | undefined;
		const current = selectRepoProjects(useAppStore.getState());
		const project = current.find((candidate) => candidate.id === active.id);
		if (!drop || !project || !current.some((candidate) => candidate.id === drop.projectId)) return;
		void move(project, drop.projectId, drop.placement, false);
	};

	return (
		<nav data-testid="project-tree" className="flex flex-col gap-panel-section">
			<ChatsSection chatActions={chatActions} />
			<SectionHeader
				title={t("panels.projectTree.title")}
				collapsed={projectsCollapsed}
				count={projects.length}
				needsAttention={projects.some((project) =>
					selectProjectNeedsAttention(partitionState, project.id),
				)}
				isRunning={projects.some((project) => selectProjectIsRunning(partitionState, project.id))}
				onToggle={() => useAppStore.getState().togglePanelSection("projects")}
				testId="projects-section"
			>
				{mayAddProjects ? (
					<AddProjectMenu
						recentProjects={recentProjects}
						onOpen={() => void pickAndOpen()}
						onEnterHostPath={enterHostPath}
						onClone={cloneRepository}
						onOpenRecent={(p) => void openProject(p)}
						{...(supportsCreate ? { onStartNew: startNewProject } : {})}
					>
						<IconButton
							ref={addProjectButtonRef}
							icon={Plus}
							label={t("panels.projectTree.addProject")}
							variant="ghost"
							size="s"
							data-testid="add-project-menu"
							data-focus-fallback="projects"
						/>
					</AddProjectMenu>
				) : null}
			</SectionHeader>

			{projectsCollapsed ? null : (
				<>
					<p role="status" aria-live="polite" data-testid="project-move-status" className="sr-only">
						{moveAnnouncement}
					</p>
					<DndContext
						sensors={dragSensors}
						collisionDetection={pointerWithin}
						accessibility={{
							announcements: QUIET_DRAG_ANNOUNCEMENTS,
							screenReaderInstructions: { draggable: t("panels.projectTree.reorderInstructions") },
						}}
						onDragStart={({ active }) => setDraggingProjectId(String(active.id))}
						onDragCancel={() => setDraggingProjectId(null)}
						onDragEnd={dropProject}
					>
						<Tree
							label={t("panels.projectTree.title")}
							focusList="projects"
							className="flex flex-col"
							focusDefault={!activeIsChat}
						>
							{projects.map((project, index) => {
								const isExpanded = expandedProjectIds[project.id] === true;
								const list = workspaces[project.id];
								const stateProjection = { sessionStateByWorkspace };
								const creationRows = creationsByProject[project.id]?.map((creation) => (
									<WorkspaceCreationRow
										key={creation.id}
										creation={creation}
										isActive={activeCreationId === creation.id}
										onSelect={() => useAppStore.getState().selectCreation(creation.id)}
									/>
								));
								const previous = projects[index - 1];
								const next = projects[index + 1];
								return (
									<li
										key={project.id}
										role="none"
										data-testid="project-group"
										data-focus-row={project.id}
										data-dragging={draggingProjectId === project.id || undefined}
										className="relative data-[dragging]:opacity-40"
									>
										<ProjectDropZone
											projectId={project.id}
											placement="before"
											enabled={
												draggingIndex >= 0 && index !== draggingIndex && index !== draggingIndex + 1
											}
										/>
										<ProjectDropZone
											projectId={project.id}
											placement="after"
											enabled={
												draggingIndex >= 0 && index !== draggingIndex && index !== draggingIndex - 1
											}
										/>
										<ProjectRow
											project={project}
											isSelected={selectedProjectId === project.id}
											isExpanded={isExpanded}
											needsAttention={
												!isExpanded && selectProjectNeedsAttention(partitionState, project.id)
											}
											isRunning={!isExpanded && selectProjectIsRunning(partitionState, project.id)}
											workspaceCount={(list ?? []).filter((w) => !isDefaultWorkspace(w)).length}
											onToggle={() => toggleExpand(project.id)}
											onSelect={() => void selectProject(project.id)}
											canRename={canRenameProject(protocolVersion)}
											onRename={(name) => renameProject(project, name)}
											onClose={() => closeProject(project)}
											onAddWorkspace={() => openWorkspaceDialog(project.id, false)}
											onAddWorkspaceFromMenu={() => openWorkspaceDialog(project.id, true)}
											onOpenExistingWorktree={() => openExistingWorktreeDialog(project.id)}
											onRegisterNameButton={(element) =>
												registerProjectNameButton(project.id, element)
											}
											onRestoreFocus={() => focusProjectNameOrAdd(project.id)}
											canMove={canMove}
											newWorkspaceShortcut={newWorkspaceShortcut}
											onMoveUp={
												previous ? () => void move(project, previous.id, "before", true) : undefined
											}
											onMoveDown={
												next ? () => void move(project, next.id, "after", true) : undefined
											}
										/>
										{isExpanded && list === undefined && (
											<>
												{listFailures[project.id] === undefined ? (
													<LoadingRegion rows={2} className="py-4 pr-8 pl-16" />
												) : (
													<WorkspaceListFailure
														cause={listFailures[project.id] ?? ""}
														onRetry={() => clearListFailure(project.id)}
													/>
												)}
												{creationRows ? (
													<ul role="none" data-focus-list={`workspaces:${project.id}`}>
														{creationRows}
													</ul>
												) : null}
											</>
										)}
										{isExpanded && list !== undefined && (
											<SettledPartition
												enabled={supportsSettling}
												projectId={project.id}
												partition={selectWorkspacePartition(partitionState, project.id, now)}
												shelfExpanded={settledShelfExpanded[project.id] === true}
												shelfShown={settledShelfShown[project.id] ?? SETTLED_SHELF_PAGE}
												creations={creationRows}
												removableCount={
													removalCandidates.filter((row) => row.workspace.projectId === project.id)
														.length
												}
												renderRow={(ws, settled) =>
													workspaceCreations[ws.id] ? null : (
														<WorkspaceRow
															key={ws.id}
															workspace={ws}
															level={settled ? 3 : 2}
															settled={settled}
															now={now}
															isActive={activeWorkspaceId === ws.id}
															needsAttention={
																settled === null &&
																selectWorkspaceNeedsAttention(stateProjection, ws.id)
															}
															isRunning={
																settled === null && selectWorkspaceIsRunning(stateProjection, ws.id)
															}
															settleBlocked={selectWorkspaceSettleBlocked(partitionState, ws.id)}
															settleAttentionSupported={supportsSettleAttention}
															canRename={canRenameWorkspace(protocolVersion, ws)}
															canSettle={canSettleWorkspace(protocolVersion, ws)}
															readAction={
																supportsWorkspaceReadState(protocolVersion)
																	? selectWorkspaceReadAction(stateProjection, ws.id)
																	: null
															}
															editors={editors}
															onSelect={() => selectWorkspace(ws)}
															onOpenIn={(editor) => openWorkspaceIn(ws, editor)}
															onCopyPath={() => void copyText(ws.worktreePath)}
															onReveal={() => revealWorkspace(ws)}
															onRename={(name) => renameWorkspace(ws, name)}
															onSettle={() => settleWorkspace(ws.id)}
															onKeepActive={() => unsettleWorkspace(ws.id)}
															onMarkRead={() => markWorkspaceRead(ws.id)}
															onMarkUnread={() => markWorkspaceUnread(ws.id)}
														/>
													)
												}
											/>
										)}
									</li>
								);
							})}
						</Tree>
						<DragOverlay dropAnimation={null}>
							{draggingProject ? (
								<div className="flex max-w-224 items-center gap-4 rounded-sm border border-primary bg-container-elevated-bg px-8 py-4 tr-text-ui text-text-default shadow-lg">
									<RiFolderLine className="size-14 shrink-0 text-text-muted" />
									<span className="truncate">{draggingProject.name}</span>
								</div>
							) : null}
						</DragOverlay>
					</DndContext>
				</>
			)}

			{dialogProjectId !== null ? (
				<NewWorkspaceDialog
					open
					projectId={dialogProjectId}
					onOpenChange={(o) => {
						if (o) return;
						setDialogProjectId(null);
						const returnFocusId = workspaceDialogReturnFocusIdRef.current;
						workspaceDialogReturnFocusIdRef.current = null;
						if (returnFocusId) focusProjectNameOrAdd(returnFocusId);
					}}
				/>
			) : null}

			{existingDialogProjectId !== null ? (
				<ExistingWorktreeDialog
					open
					projectId={existingDialogProjectId}
					onOpenChange={(isOpen) => {
						if (isOpen) return;
						setExistingDialogProjectId(null);
						const returnFocusId = existingDialogReturnFocusIdRef.current;
						existingDialogReturnFocusIdRef.current = null;
						if (returnFocusId) focusProjectNameOrAdd(returnFocusId);
					}}
					onOpened={onExistingWorktreeOpened}
				/>
			) : null}

			{dialogs}
		</nav>
	);
}

function WorkspaceListFailure({ cause, onRetry }: { cause: string; onRetry: () => void }) {
	const t = useT();
	const message = (
		<span
			data-testid="workspace-list-error-message"
			tabIndex={cause ? 0 : undefined}
			className="flex min-w-0 flex-1 items-center gap-4 rounded-xs focus-visible:focus-ring"
		>
			<RiAlertLine className="size-12 shrink-0 text-feedback-error" aria-hidden />
			<span>{t("panels.projectTree.workspacesLoadFailed")}</span>
		</span>
	);
	return (
		<div
			data-testid="workspace-list-error"
			role="status"
			className="flex min-w-0 items-center gap-8 py-4 pr-8 pl-16 tr-text-metadata text-text-muted"
		>
			{cause ? (
				<IconTooltip label={cause} side="bottom" align="start">
					{message}
				</IconTooltip>
			) : (
				message
			)}
			<Button
				variant="ghost"
				size="s"
				data-testid="workspace-list-retry"
				className="shrink-0"
				onClick={onRetry}
			>
				{t("common.retry")}
			</Button>
		</div>
	);
}

function ProjectDropZone({
	projectId,
	placement,
	enabled,
}: {
	projectId: string;
	placement: ProjectPlacement;
	enabled: boolean;
}) {
	const { setNodeRef, isOver } = useDroppable({
		id: `${placement}:${projectId}`,
		data: { projectId, placement } satisfies ProjectDrop,
		disabled: !enabled,
	});
	return (
		<div
			ref={setNodeRef}
			aria-hidden="true"
			data-placement={placement}
			data-drop-active={isOver || undefined}
			className={cn(
				"pointer-events-none absolute inset-x-0 z-10 h-1/2 border-primary",
				placement === "before"
					? "top-0 data-[drop-active]:border-t-2"
					: "bottom-0 data-[drop-active]:border-b-2",
			)}
		/>
	);
}

function SettledPartition({
	enabled,
	projectId,
	partition,
	shelfExpanded,
	shelfShown,
	creations,
	removableCount,
	renderRow,
}: {
	enabled: boolean;
	projectId: string;
	partition: ReturnType<typeof selectWorkspacePartition>;
	shelfExpanded: boolean;
	shelfShown: number;
	creations: ReactNode;
	removableCount: number;
	renderRow: (workspace: Workspace, settled: SettledReason | null) => ReactNode;
}) {
	const t = useT();
	const firstNonDefault = partition.live.findIndex((workspace) => !isDefaultWorkspace(workspace));
	const defaultCount = firstNonDefault === -1 ? partition.live.length : firstNonDefault;
	const liveRows = (
		<>
			{partition.live.slice(0, defaultCount).map((workspace) => renderRow(workspace, null))}
			{creations}
			{partition.live.slice(defaultCount).map((workspace) => renderRow(workspace, null))}
		</>
	);
	const settledCount = partition.settled.length;
	const shown = partition.settled.slice(0, shelfShown);
	const remaining = settledCount - shown.length;
	const shelfLabel = t("panels.projectTree.settledShelf", { total: settledCount });
	const moreLabel = t("panels.projectTree.showMore", {
		count: Math.min(SETTLED_SHELF_MORE, remaining),
	});
	const shelfItem = useTreeItem(`settled:${projectId}`, {
		level: 2,
		label: shelfLabel,
		expanded: shelfExpanded,
		toggles: true,
	});
	const moreItem = useTreeItem(`settled-more:${projectId}`, { level: 3, label: moreLabel });
	const reviewRemoval = () => useAppStore.getState().setSettledRemovalReview({ projectId });
	const reviewOnMenuCloseRef = useRef(false);
	if (!enabled) {
		return (
			<ul
				role="none"
				data-focus-list={`workspaces:${projectId}`}
				className="flex flex-col motion-safe:animate-reveal"
			>
				{liveRows}
			</ul>
		);
	}
	return (
		<div className="flex flex-col motion-safe:animate-reveal">
			<ul role="none" data-focus-list={`workspaces:${projectId}`} className="flex flex-col">
				{liveRows}
			</ul>
			<ContextMenu>
				<ContextMenuTrigger
					asChild
					disabled={removableCount === 0}
					onKeyDown={openContextMenuFromKeyboard}
				>
					<div
						data-testid="settled-shelf"
						data-count={settledCount}
						data-expanded={shelfExpanded}
						className="flex h-panel-row min-w-0 items-center gap-4 rounded-sm pr-4 pl-12 text-text-subtle tr-text-metadata hover:bg-control-bg-hovered data-[state=open]:bg-control-bg-selected"
					>
						<button
							type="button"
							{...shelfItem}
							data-testid="settled-shelf-toggle"
							data-focus-fallback={`settled:${projectId}`}
							onClick={() => useAppStore.getState().toggleSettledShelf(projectId)}
							className="-mx-4 flex min-w-0 flex-1 items-center gap-4 self-stretch rounded-sm px-4 text-left focus-visible:focus-ring-inset"
						>
							{shelfExpanded ? (
								<ChevronDown className="size-14 shrink-0" />
							) : (
								<ChevronRight className="size-14 shrink-0" />
							)}
							<RiCheckboxCircleLine className="size-14 shrink-0" />
							<span className="truncate">{shelfLabel}</span>
						</button>
						{removableCount > 0 ? (
							<button
								type="button"
								{...treeRowControlProps}
								data-testid="settled-shelf-review-removal"
								title={t("panels.settledRemoval.reviewShelfLabel", { count: removableCount })}
								onClick={reviewRemoval}
								className="shrink-0 rounded-sm px-4 text-feedback-warning hover:underline"
							>
								{t("panels.settledRemoval.reviewShelf", { count: removableCount })}
							</button>
						) : null}
					</div>
				</ContextMenuTrigger>
				<ContextMenuContent
					data-testid="settled-shelf-actions"
					onCloseAutoFocus={() => {
						if (!reviewOnMenuCloseRef.current) return;
						reviewOnMenuCloseRef.current = false;
						reviewRemoval();
					}}
				>
					{removableCount > 0 ? (
						<ContextMenuItem
							data-testid="settled-shelf-menu-review-removal"
							onSelect={() => {
								reviewOnMenuCloseRef.current = true;
							}}
						>
							<Trash2 />
							{t("panels.settledRemoval.reviewMenu", { count: removableCount })}
						</ContextMenuItem>
					) : null}
				</ContextMenuContent>
			</ContextMenu>
			{shelfExpanded ? (
				<ul
					role="none"
					className="flex flex-col"
					data-testid="settled-shelf-rows"
					data-focus-list={`settled:${projectId}`}
				>
					{settledCount === 0 ? (
						<li
							role="none"
							className="flex h-panel-row items-center pr-4 pl-24 text-text-subtle tr-text-metadata"
						>
							{t("panels.projectTree.nothingSettled")}
						</li>
					) : (
						shown.map((row) => renderRow(row.workspace, row.reason))
					)}
					{remaining > 0 ? (
						<li role="none">
							<button
								type="button"
								{...moreItem}
								data-testid="settled-shelf-more"
								onClick={() =>
									useAppStore.getState().showMoreSettled(projectId, shelfShown + SETTLED_SHELF_MORE)
								}
								className="flex h-panel-row w-full items-center rounded-sm pl-24 text-left text-text-subtle tr-text-metadata hover:bg-control-bg-hovered hover:text-text-muted focus-visible:focus-ring-inset"
							>
								{moreLabel}
							</button>
						</li>
					) : null}
				</ul>
			) : null}
		</div>
	);
}

function ProjectRow({
	project,
	isSelected,
	isExpanded,
	needsAttention,
	isRunning,
	workspaceCount,
	onToggle,
	onSelect,
	canRename,
	onRename,
	onClose,
	onAddWorkspace,
	onAddWorkspaceFromMenu,
	onOpenExistingWorktree,
	onRegisterNameButton,
	onRestoreFocus,
	canMove,
	onMoveUp,
	onMoveDown,
	newWorkspaceShortcut,
}: {
	project: Project;
	isSelected: boolean;
	isExpanded: boolean;
	needsAttention: boolean;
	isRunning: boolean;
	workspaceCount: number;
	onToggle: () => void;
	onSelect: () => void;
	canRename: boolean;
	onRename: (name: string) => void;
	onClose: () => void;
	onAddWorkspace: () => void;
	onAddWorkspaceFromMenu: () => void;
	onOpenExistingWorktree: () => void;
	onRegisterNameButton: (element: HTMLButtonElement | null) => void;
	onRestoreFocus: () => void;
	canMove: boolean;
	onMoveUp: (() => void) | undefined;
	onMoveDown: (() => void) | undefined;
	newWorkspaceShortcut: readonly string[];
}) {
	const t = useT();
	const treeKeys = useTreeKeys();
	const draggable = canMove && (onMoveUp !== undefined || onMoveDown !== undefined);
	const {
		attributes: dragAttributes,
		listeners: dragListeners,
		setNodeRef: setDragNode,
	} = useDraggable({ id: project.id, disabled: !draggable });
	const Chevron = isExpanded ? ChevronDown : ChevronRight;
	const Folder = isSelected ? RiFolderFill : RiFolderLine;
	const [menuOpen, setMenuOpen] = useState(false);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const canClose = useAppStore((s) => selectAllows(s, "project.close", { projectId: project.id }));
	const openingDialogRef = useRef(false);
	const closeConfirmedRef = useRef(false);
	const {
		editing,
		nameRef,
		start: startRename,
		inputProps: renameInputProps,
	} = useInlineRename({
		target: project,
		canRename,
		onRename: (_target, name) => onRename(name),
	});
	const treeItem = useTreeItem(project.id, {
		level: 1,
		label: project.name,
		expanded: isExpanded,
		selected: isSelected,
	});
	const folderIcon = isRunning ? (
		<RunningIcon className={`size-14 ${isSelected ? "text-primary" : "text-text-muted"}`} />
	) : (
		<Folder className={`size-14 shrink-0 ${isSelected ? "text-primary" : "text-text-muted"}`} />
	);
	const nameClass = `truncate tr-text-ui ${isSelected ? "text-text-default" : "text-text-muted"}`;
	const openDialogAfterMenu = (openDialog: () => void) => {
		openingDialogRef.current = true;
		setMenuOpen(false);
		requestAnimationFrame(openDialog);
	};
	const row = (
		<div
			data-testid="project-item"
			data-row
			data-menu-open={menuOpen}
			data-attention={needsAttention || undefined}
			data-running={isRunning || undefined}
			className={`group flex h-panel-row items-center gap-4 rounded-sm pr-4 pl-4 transition-colors ${
				menuOpen ? "bg-control-bg-selected" : "hover:bg-control-bg-hovered"
			}`}
		>
			<button
				type="button"
				{...treeToggleProps(project.id)}
				data-testid="project-expand"
				aria-label={
					isExpanded
						? t("panels.projectTree.collapseProject")
						: t("panels.projectTree.expandProject")
				}
				onClick={onToggle}
				className="flex size-16 shrink-0 items-center justify-center rounded-sm text-text-muted transition-colors hover:text-text-default focus-visible:text-text-default focus-visible:focus-ring"
				data-expanded={isExpanded}
			>
				<Chevron className="size-16" />
			</button>
			{editing ? (
				<div className="flex min-w-0 flex-1 items-center gap-4">
					{folderIcon}
					<input
						ref={nameRef}
						data-testid="project-name-input"
						type="text"
						spellCheck={false}
						aria-label={t("panels.projectTree.projectName")}
						defaultValue={project.name}
						{...renameInputProps}
						className={cn(
							"w-full min-w-0 border-0 bg-transparent p-0 focus-visible:focus-ring",
							nameClass,
						)}
					/>
				</div>
			) : (
				<button
					ref={(element) => {
						setDragNode(element);
						onRegisterNameButton(element);
					}}
					type="button"
					{...treeItem}
					data-testid="project-name"
					data-focus-row-primary
					aria-describedby={draggable ? dragAttributes["aria-describedby"] : undefined}
					aria-keyshortcuts={
						canMove ? treeKeys.aria("trees.reorderUp", "trees.reorderDown") : undefined
					}
					{...(draggable ? dragListeners : {})}
					onKeyDown={(event) => {
						const key = treeRowKey(event.nativeEvent, treeKeys);
						if (key === "rename" && canRename) {
							event.preventDefault();
							startRename();
							return;
						}
						if (key === "delete") {
							if (!canClose) return;
							event.preventDefault();
							setConfirmOpen(true);
							return;
						}
						if (!canMove || (key !== "reorderUp" && key !== "reorderDown")) return;
						event.preventDefault();
						(key === "reorderUp" ? onMoveUp : onMoveDown)?.();
					}}
					onClick={onSelect}
					className="-mx-4 flex min-w-0 flex-1 items-center gap-4 self-stretch rounded-sm px-4 text-left focus-visible:focus-ring-inset"
				>
					{folderIcon}
					<span className={nameClass}>{project.name}</span>
				</button>
			)}
			{needsAttention ? <AttentionDot /> : null}
			{!isExpanded && workspaceCount > 0 && (
				<span
					data-testid="project-workspace-count"
					className="shrink-0 tr-text-metadata text-text-muted"
				>
					{workspaceCount}
				</span>
			)}
			<IconButton
				icon={Plus}
				label={t("panels.projectTree.createWorkspace")}
				tooltipShortcut={newWorkspaceShortcut}
				variant="ghost"
				size="s"
				className="shrink-0"
				{...treeRowControlProps}
				data-testid="add-workspace"
				data-focus-fallback={`workspaces:${project.id}`}
				onClick={onAddWorkspace}
			/>
		</div>
	);
	return (
		<>
			<ContextMenu open={menuOpen} onOpenChange={setMenuOpen}>
				<ContextMenuTrigger asChild onKeyDown={openContextMenuFromKeyboard}>
					{row}
				</ContextMenuTrigger>
				<ContextMenuContent
					data-testid="project-actions"
					onCloseAutoFocus={(event) => {
						event.preventDefault();
						if (!openingDialogRef.current) onRestoreFocus();
						openingDialogRef.current = false;
					}}
				>
					<ContextMenuItem
						data-testid="project-menu-create-workspace"
						onSelect={(event) => {
							event.preventDefault();
							openDialogAfterMenu(onAddWorkspaceFromMenu);
						}}
					>
						<Plus />
						{t("panels.projectTree.createWorkspace")}
					</ContextMenuItem>
					<ContextMenuItem
						data-testid="project-menu-open-existing-worktree"
						onSelect={(event) => {
							event.preventDefault();
							openDialogAfterMenu(onOpenExistingWorktree);
						}}
					>
						<FolderOpen />
						{t("panels.projectTree.openExistingWorktree")}
					</ContextMenuItem>
					<ContextMenuSeparator />
					{canMove ? (
						<>
							<ContextMenuItem
								data-testid="project-menu-move-up"
								disabled={!onMoveUp}
								onSelect={() => onMoveUp?.()}
							>
								<ArrowUp />
								{t("panels.projectTree.moveUp")}
							</ContextMenuItem>
							<ContextMenuItem
								data-testid="project-menu-move-down"
								disabled={!onMoveDown}
								onSelect={() => onMoveDown?.()}
							>
								<ArrowDown />
								{t("panels.projectTree.moveDown")}
							</ContextMenuItem>
							<ContextMenuSeparator />
						</>
					) : null}
					{canRename ? (
						<ContextMenuItem
							data-testid="project-menu-rename"
							onSelect={() => {
								openingDialogRef.current = true;
								startRename();
							}}
						>
							<Pencil />
							{t("common.rename")}
						</ContextMenuItem>
					) : null}
					{canClose ? (
						<ContextMenuItem
							data-testid="project-menu-close"
							onSelect={(event) => {
								event.preventDefault();
								openDialogAfterMenu(() => setConfirmOpen(true));
							}}
						>
							<X />
							{t("panels.projectTree.closeProject")}
						</ContextMenuItem>
					) : null}
				</ContextMenuContent>
			</ContextMenu>
			<ConfirmDialog
				open={confirmOpen}
				onOpenChange={setConfirmOpen}
				title={t("panels.projectTree.closeTitle", { name: project.name })}
				description={t("panels.projectTree.closeDescription")}
				confirmLabel={t("panels.projectTree.closeProject")}
				confirmTestId="confirm-close-project"
				onConfirm={() => {
					closeConfirmedRef.current = true;
					onClose();
				}}
				onClosedAutoFocus={() => {
					if (!closeConfirmedRef.current) onRestoreFocus();
					closeConfirmedRef.current = false;
				}}
			/>
		</>
	);
}

function WorkspaceRow({
	workspace,
	level,
	settled,
	now,
	isActive,
	needsAttention,
	isRunning,
	settleBlocked,
	settleAttentionSupported,
	canRename,
	canSettle,
	readAction,
	editors,
	onSelect,
	onOpenIn,
	onCopyPath,
	onReveal,
	onRename,
	onSettle,
	onKeepActive,
	onMarkRead,
	onMarkUnread,
}: {
	workspace: Workspace;
	level: number;
	settled: SettledReason | null;
	now: number;
	isActive: boolean;
	needsAttention: boolean;
	isRunning: boolean;
	settleBlocked: boolean;
	settleAttentionSupported: boolean;
	canRename: boolean;
	canSettle: boolean;
	readAction: WorkspaceReadAction | null;
	editors: EditorInfo[];
	onSelect: () => void;
	onOpenIn: (editor: EditorInfo) => void;
	onCopyPath: () => void;
	onReveal: () => void;
	onRename: (name: string) => void;
	onSettle: () => void;
	onKeepActive: () => void;
	onMarkRead: () => void;
	onMarkUnread: () => void;
}) {
	const t = useT();
	const treeKeys = useTreeKeys();
	const isDefault = isDefaultWorkspace(workspace);
	const mayRemove = useAppStore((s) =>
		selectAllows(s, "workspace.remove", { workspaceId: workspace.id }),
	);
	const canRemove = !isDefault && mayRemove;
	const isExternal = isExternalWorkspace(workspace);
	const isSettled = settled !== null;
	const Icon = isActive
		? isDefault
			? RiHome2Fill
			: isExternal
				? RiFolderOpenFill
				: RiGitBranchFill
		: isDefault
			? House
			: isExternal
				? FolderOpen
				: GitBranch;
	const isTwoLine = !isSettled && workspace.branch !== workspace.name;
	const displayName = workspaceName(t, workspace);
	const [menuOpen, setMenuOpen] = useState(false);
	const openMenuFromContext = (event: MouseEvent) => {
		event.preventDefault();
		setMenuOpen(true);
	};
	const [confirmOpen, setConfirmOpen] = useState(false);
	const {
		editing,
		nameRef,
		start: startRename,
		inputProps: renameInputProps,
		onMenuCloseAutoFocus,
	} = useInlineRename({
		target: workspace,
		canRename,
		onRename: (_target, name) => onRename(name),
	});
	const rowRef = useRef<HTMLDivElement>(null);
	const treeItem = useTreeItem(workspace.id, { level, label: displayName, selected: isActive });

	const identityClass =
		"-mx-4 flex min-w-0 flex-1 items-center self-stretch rounded-sm px-4 text-left focus-visible:focus-ring-inset";
	const identityBody = cn("flex min-w-0 flex-1 gap-4", isTwoLine ? "items-start" : "items-center");
	const identityIcon = isRunning ? (
		<RunningIcon
			className={cn("size-14", isTwoLine && "mt-2", isActive ? "text-primary" : "text-text-muted")}
		/>
	) : (
		<Icon
			className={`${isTwoLine ? "mt-2 " : ""}size-14 shrink-0 ${isActive ? "text-primary" : "text-text-muted"}`}
		/>
	);
	const branchLabel = isTwoLine ? (
		<span data-testid="workspace-branch" className="truncate text-text-subtle tr-text-metadata">
			{workspace.branch}
		</span>
	) : null;

	const reasonChip = settled ? (
		<span
			data-testid="workspace-settled-reason"
			data-reason={settled.kind}
			title={settledReasonTitle(t, settled, now)}
			className={cn(
				"shrink-0 rounded-full border px-4 tr-text-caption",
				settled.kind === "review" && settled.state === "merged"
					? "border-feedback-info-muted text-feedback-info"
					: settled.kind === "override"
						? "border-feedback-warning-muted text-feedback-warning"
						: "border-border-default text-text-subtle",
			)}
		>
			{settledReasonLabel(t, settled, now)}
		</span>
	) : null;
	const hoverAction = isSettled ? (
		<IconButton
			icon={ArrowGoBack}
			label={t("panels.projectTree.keepActiveLabel", { name: displayName })}
			tooltip={t("panels.projectTree.keepActive")}
			variant="ghost"
			size="s"
			data-testid="workspace-keep-active"
			{...treeRowControlProps}
			onClick={onKeepActive}
			className={HOVER_CONTROL_CLASS}
		/>
	) : canSettle ? (
		<IconButton
			icon={Check}
			label={t("panels.projectTree.settleLabel", { name: displayName })}
			tooltip={
				settleBlocked
					? t(
							settleAttentionSupported
								? "panels.projectTree.settleBlocked"
								: "panels.projectTree.settleBlockedLegacy",
						)
					: t("panels.projectTree.settle")
			}
			wrapTrigger
			variant="ghost"
			size="s"
			data-testid="workspace-settle"
			{...treeRowControlProps}
			disabled={settleBlocked}
			onClick={onSettle}
			className={HOVER_CONTROL_CLASS}
		/>
	) : null;

	return (
		<li role="none">
			<div
				ref={rowRef}
				role="none"
				data-testid="workspace-item"
				data-row
				data-focus-row={workspace.id}
				data-active={isActive}
				data-kind={workspace.kind ?? "worktree"}
				data-settled={settled?.kind}
				data-attention={needsAttention || undefined}
				data-running={isRunning || undefined}
				onContextMenu={openMenuFromContext}
				className={cn(
					"group relative flex min-w-0 items-center gap-8 rounded-sm pr-4 pl-24 transition-colors",
					isTwoLine ? "min-h-panel-two-line-row" : "min-h-panel-row",
					isActive || menuOpen ? "bg-control-bg-selected" : "hover:bg-control-bg-hovered",
				)}
			>
				{editing ? (
					<div className={identityClass}>
						<span className={identityBody}>
							{identityIcon}
							<span className="flex min-w-0 flex-1 flex-col">
								<input
									ref={nameRef}
									data-testid="workspace-name"
									data-editing
									type="text"
									spellCheck={false}
									aria-label={t("panels.projectTree.workspaceName")}
									defaultValue={workspace.name}
									{...renameInputProps}
									className={`w-full min-w-0 truncate border-0 bg-transparent p-0 tr-text-ui focus-visible:focus-ring ${isActive ? "text-primary" : "text-text-muted"}`}
								/>
								{branchLabel}
							</span>
						</span>
					</div>
				) : (
					<button
						type="button"
						{...treeItem}
						data-focus-row-primary
						onClick={onSelect}
						onKeyDown={(event) => {
							const key = treeRowKey(event.nativeEvent, treeKeys);
							if (key === "menu") setMenuOpen(true);
							else if (key === "rename" && canRename) startRename();
							else if (key === "delete" && canRemove) setConfirmOpen(true);
							else return;
							event.preventDefault();
						}}
						className={identityClass}
					>
						<span className={identityBody}>
							{identityIcon}
							<span className="flex min-w-0 flex-1 flex-col">
								<span
									data-testid="workspace-name"
									className={`truncate tr-text-ui ${isActive ? "text-primary" : "text-text-muted"}`}
								>
									{displayName}
								</span>
								{branchLabel}
							</span>
						</span>
					</button>
				)}
				{reasonChip}
				{needsAttention ? <AttentionDot /> : null}
				<span
					className={cn(
						"flex shrink-0 items-center gap-4",
						isSettled &&
							"[@media(hover:hover)]:absolute [@media(hover:hover)]:top-1/2 [@media(hover:hover)]:right-4 [@media(hover:hover)]:-translate-y-1/2 [@media(hover:hover)]:rounded-sm [@media(hover:hover)]:pl-4 [@media(hover:hover)]:group-hover:bg-control-bg-hovered",
						isSettled &&
							(isActive || menuOpen) &&
							"[@media(hover:hover)]:group-hover:bg-control-bg-selected",
						isSettled && menuOpen && "[@media(hover:hover)]:bg-control-bg-selected",
					)}
				>
					{hoverAction}
					<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
						<DropdownMenuTrigger asChild>
							<IconButton
								icon={MoreVertical}
								label={t("panels.projectTree.workspaceActions", { name: displayName })}
								variant="ghost"
								size="s"
								data-testid="workspace-menu"
								{...treeRowControlProps}
								className={HOVER_CONTROL_CLASS}
							/>
						</DropdownMenuTrigger>
						<DropdownMenuContent
							align="end"
							data-testid="workspace-actions"
							onCloseAutoFocus={(event) => {
								onMenuCloseAutoFocus(event);
								if (!event.defaultPrevented) focusTreeItemOnMenuClose(event, rowRef.current);
							}}
						>
							{editors.length > 0 && (
								<DropdownMenuSub>
									<DropdownMenuSubTrigger data-testid="workspace-open-in">
										<ExternalLink />
										{t("panels.projectTree.openIn")}
									</DropdownMenuSubTrigger>
									<DropdownMenuSubContent>
										{editors.map((editor) => (
											<DropdownMenuItem
												key={editor.id}
												data-testid="workspace-open-in-editor"
												onSelect={() => onOpenIn(editor)}
											>
												{editor.label}
											</DropdownMenuItem>
										))}
									</DropdownMenuSubContent>
								</DropdownMenuSub>
							)}
							{canRename ? (
								<DropdownMenuItem data-testid="workspace-rename" onSelect={startRename}>
									<Pencil />
									{t("common.rename")}
								</DropdownMenuItem>
							) : null}
							<DropdownMenuItem data-testid="workspace-copy-path" onSelect={onCopyPath}>
								<Copy />
								{t("panels.projectTree.copyPath")}
							</DropdownMenuItem>
							<DropdownMenuItem data-testid="workspace-reveal" onSelect={onReveal}>
								<FolderOpen />
								{t("panels.projectTree.reveal")}
							</DropdownMenuItem>
							{readAction !== null || isSettled || canSettle ? <DropdownMenuSeparator /> : null}
							{readAction === "markRead" ? (
								<DropdownMenuItem data-testid="workspace-mark-read" onSelect={onMarkRead}>
									<MailOpen />
									{t("panels.projectTree.markRead")}
								</DropdownMenuItem>
							) : readAction === "markUnread" ? (
								<DropdownMenuItem data-testid="workspace-mark-unread" onSelect={onMarkUnread}>
									<MailUnread />
									{t("panels.projectTree.markUnread")}
								</DropdownMenuItem>
							) : null}
							{isSettled ? (
								<DropdownMenuItem data-testid="workspace-menu-keep-active" onSelect={onKeepActive}>
									<ArrowGoBack />
									{t("panels.projectTree.keepActive")}
								</DropdownMenuItem>
							) : canSettle ? (
								<DropdownMenuItem
									data-testid="workspace-menu-settle"
									disabled={settleBlocked}
									onSelect={onSettle}
								>
									<Check />
									{t("panels.projectTree.settle")}
								</DropdownMenuItem>
							) : null}
							{canRemove && (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuItem
										data-testid="workspace-remove"
										className="text-feedback-error focus:bg-feedback-error-subtle [&_svg]:text-feedback-error"
										onSelect={(event) => {
											event.preventDefault();
											setConfirmOpen(true);
										}}
									>
										<Trash2 />
										{isExternal
											? t("panels.projectTree.removeExternal")
											: t("panels.projectTree.removeWorkspace")}
									</DropdownMenuItem>
								</>
							)}
						</DropdownMenuContent>
					</DropdownMenu>
				</span>
			</div>

			{!isDefault && (
				<RemoveWorkspaceDialog
					workspace={workspace}
					open={confirmOpen}
					onOpenChange={setConfirmOpen}
				/>
			)}
		</li>
	);
}
