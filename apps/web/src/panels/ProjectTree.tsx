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
	RiGitRepositoryFill,
	RiGitRepositoryLine,
	RiHome2Fill,
	RiLinksLine,
	RiStackFill,
	RiStackLine,
	RiDeleteBin6Line as Trash2,
	RiCloseLine as X,
} from "@remixicon/react";
import type { EditorInfo, Project, Workspace, WorkspaceCreation } from "@thinkrail/contracts";
import { GROUP_WORKSPACE_PROTOCOL_VERSION } from "@thinkrail/contracts";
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
import { RunningDot } from "@/components/RunningDot";
import { type ChatAction, copyText } from "@/lib";
import { useNow } from "../components/useNow";
import {
	isChatWorkspace,
	isDefaultWorkspace,
	isExternalWorkspace,
	SETTLED_SHELF_MORE,
	SETTLED_SHELF_PAGE,
	type SettledReason,
	selectActiveProjectGroupId,
	selectActiveWorkspace,
	selectActiveWorkspaceProjectId,
	selectAutoSettledCounts,
	selectForegroundNeedsInput,
	selectProjectIsRunning,
	selectProjectNeedsAttention,
	selectRepoProjects,
	selectSupportsOnboarding,
	selectSupportsProjectGroupHome,
	selectWorkspaceIsRunning,
	selectWorkspaceNeedsAttention,
	selectWorkspacePartition,
	selectWorkspaceReadAction,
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
import { openGroupWorkspace } from "./groupWorkspace";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";
import { ProjectGroupStartDialog } from "./ProjectGroupStartDialog";
import { groupMemberLabel, groupNodeKey, projectRailEntries } from "./projectGroups";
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
import { WorkspaceAttention } from "./WorkspaceAttention";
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
import { workspaceIssueTagText } from "./workspaceIssueTag";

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
	const supportsCreate = useAppStore(selectSupportsOnboarding);
	const supportsSettling = useAppStore((s) => s.workspaceSettlingSupported);
	const foregroundNeedsInput = useAppStore(selectForegroundNeedsInput);
	const sessionStateByWorkspace = useAppStore((s) => s.sessionStateByWorkspace);
	const settleIdleDays = useAppStore((s) => s.settleIdleDays);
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
	const activeIsChat = useAppStore((s) => {
		const active = selectActiveWorkspace(s);
		return active !== null && isChatWorkspace(active);
	});
	const collapsedRailNodes = useAppStore((s) => s.collapsedRailNodes);
	const activeGroupId = useAppStore(selectActiveProjectGroupId);
	const supportsGroupHome = useAppStore(selectSupportsProjectGroupHome);
	const [dialogProjectId, setDialogProjectId] = useState<string | null>(null);
	const [existingDialogProjectId, setExistingDialogProjectId] = useState<string | null>(null);
	const [groupStartId, setGroupStartId] = useState<string | null>(null);
	const addProjectButtonRef = useRef<HTMLButtonElement>(null);
	const projectNameButtonsRef = useRef(new Map<string, HTMLButtonElement>());
	const pendingCloseFocusProjectIdRef = useRef<string | null>(null);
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

	useEffect(() => {
		const closedProjectId = pendingCloseFocusProjectIdRef.current;
		if (!closedProjectId || projects.some((project) => project.id === closedProjectId)) return;
		pendingCloseFocusProjectIdRef.current = null;
		let fallbackProjectId = projects[0]?.id;
		if (selectedProjectId && projects.some((project) => project.id === selectedProjectId)) {
			fallbackProjectId = selectedProjectId;
		}
		focusProjectNameOrAdd(fallbackProjectId);
	}, [focusProjectNameOrAdd, projects, selectedProjectId]);

	const activeProjectId = useAppStore(selectActiveWorkspaceProjectId);
	useEffect(() => {
		if (activeProjectId) useAppStore.getState().expandProject(activeProjectId);
	}, [activeProjectId]);
	useEffect(() => {
		if (activeIsChat) useAppStore.getState().expandPanelSection("chats");
	}, [activeIsChat, activeWorkspaceId]);
	useEffect(() => {
		if ((activeProjectId && !activeIsChat) || activeCreationId)
			useAppStore.getState().expandPanelSection("projects");
	}, [activeProjectId, activeWorkspaceId, activeIsChat, activeCreationId]);

	const partitionState = {
		workspaces,
		workspaceSettlingSupported: supportsSettling,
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
			if (!expandedProjectIds[project.id] || workspaces[project.id]) continue;
			if (listFailures[project.id] !== undefined) continue;
			if (pendingListLoadsRef.current.has(project.id)) continue;
			pendingListLoadsRef.current.add(project.id);
			void loadWorkspaces(project.id)
				.catch(() => {})
				.finally(() => pendingListLoadsRef.current.delete(project.id));
		}
	}, [projects, expandedProjectIds, workspaces, listFailures, loadWorkspaces]);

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

	const {
		openProject,
		pickAndOpen,
		enterHostPath,
		startNewProject,
		cloneRepository,
		importGroup,
		dialogs,
	} = useOpenProject(async (project, { setup }) => {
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
		pendingCloseFocusProjectIdRef.current = project.id;
		void getTransport()
			.request("project.close", { id: project.id })
			.catch((err) => {
				if (pendingCloseFocusProjectIdRef.current === project.id) {
					pendingCloseFocusProjectIdRef.current = null;
				}
				focusProjectNameOrAdd(project.id);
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

	const stateProjection = { sessionStateByWorkspace };
	const anyNeedsAttention = (list: readonly Project[]) =>
		list.some((project) => foregroundNeedsInput?.projectId === project.id);

	const renderProject = (project: Project, inGroup?: { path: string }) => {
		const isExpanded = expandedProjectIds[project.id] === true;
		const list = workspaces[project.id];
		const creationRows = creationsByProject[project.id]?.map((creation) => (
			<WorkspaceCreationRow
				key={creation.id}
				creation={creation}
				isActive={activeCreationId === creation.id}
				onSelect={() => useAppStore.getState().selectCreation(creation.id)}
			/>
		));
		const index = projects.findIndex((candidate) => candidate.id === project.id);
		const previous = projects[index - 1];
		const next = projects[index + 1];
		return (
			<li
				key={project.id}
				role="none"
				data-focus-row={project.id}
				data-testid="project-group"
				data-group-path={inGroup?.path}
				data-dragging={draggingProjectId === project.id || undefined}
				className="relative data-[dragging]:opacity-40"
			>
				<ProjectDropZone
					projectId={project.id}
					placement="before"
					enabled={draggingIndex >= 0 && index !== draggingIndex && index !== draggingIndex + 1}
				/>
				<ProjectDropZone
					projectId={project.id}
					placement="after"
					enabled={draggingIndex >= 0 && index !== draggingIndex && index !== draggingIndex - 1}
				/>
				<ProjectRow
					project={project}
					{...(inGroup
						? {
								inGroup: true,
								label: groupMemberLabel(project),
								truncateStart: inGroup.path !== "",
								title: inGroup.path === "" ? project.path : inGroup.path,
							}
						: {})}
					isSelected={selectedProjectId === project.id}
					isExpanded={isExpanded}
					needsAttention={!isExpanded && selectProjectNeedsAttention(stateProjection, project.id)}
					isRunning={!isExpanded && selectProjectIsRunning(stateProjection, project.id)}
					workspaceCount={(list ?? []).filter((w) => !isDefaultWorkspace(w)).length}
					onToggle={() => toggleExpand(project.id)}
					onSelect={() => void selectProject(project.id)}
					canRename={canRenameProject(protocolVersion)}
					onRename={(name) => renameProject(project, name)}
					onClose={() => closeProject(project)}
					onAddWorkspace={() => openWorkspaceDialog(project.id, false)}
					onAddWorkspaceFromMenu={() => openWorkspaceDialog(project.id, true)}
					onOpenExistingWorktree={() => openExistingWorktreeDialog(project.id)}
					onRegisterNameButton={(element) => registerProjectNameButton(project.id, element)}
					onRestoreFocus={() => focusProjectNameOrAdd(project.id)}
					canMove={canMove}
					newWorkspaceShortcut={newWorkspaceShortcut}
					onMoveUp={previous ? () => void move(project, previous.id, "before", true) : undefined}
					onMoveDown={next ? () => void move(project, next.id, "after", true) : undefined}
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
						renderRow={(ws, settled) =>
							workspaceCreations[ws.id] ? null : (
								<WorkspaceRow
									key={ws.id}
									workspace={ws}
									level={settled ? 3 : 2}
									settled={settled}
									now={now}
									isActive={activeWorkspaceId === ws.id}
									needsAttention={selectWorkspaceNeedsAttention(stateProjection, ws.id)}
									isRunning={selectWorkspaceIsRunning(stateProjection, ws.id)}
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
		<nav data-testid="project-tree" className="flex flex-col gap-4">
			<ChatsSection chatActions={chatActions} />
			<SectionHeader
				title={t("panels.projectTree.title")}
				collapsed={projectsCollapsed}
				count={projects.length}
				needsAttention={projects.some((project) =>
					selectProjectNeedsAttention({ sessionStateByWorkspace }, project.id),
				)}
				isRunning={projects.some((project) =>
					selectProjectIsRunning({ sessionStateByWorkspace }, project.id),
				)}
				onToggle={() => useAppStore.getState().togglePanelSection("projects")}
				testId="projects-section"
			>
				<AddProjectMenu
					recentProjects={recentProjects}
					onOpen={() => void pickAndOpen()}
					onEnterHostPath={enterHostPath}
					onClone={cloneRepository}
					onImportGroup={importGroup}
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
					/>
				</AddProjectMenu>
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
							{projectRailEntries(projects).map((entry) =>
								entry.kind === "project" ? (
									renderProject(entry.project)
								) : (
									<li key={`group:${entry.id}`} data-testid="project-group" data-group={entry.id}>
										<GroupHeader
											name={entry.name}
											root={entry.root}
											collapsed={collapsedRailNodes[groupNodeKey(entry.id)] === true}
											isActive={
												activeGroupId === entry.id ||
												(workspaces[entry.id] ?? []).some((ws) => ws.id === activeWorkspaceId)
											}
											needsAttention={
												collapsedRailNodes[groupNodeKey(entry.id)] === true &&
												anyNeedsAttention(entry.projects)
											}
											onToggle={() => useAppStore.getState().toggleRailNode(groupNodeKey(entry.id))}
											onStart={() => {
												if (
													(useAppStore.getState().protocolVersion ?? 0) >=
													GROUP_WORKSPACE_PROTOCOL_VERSION
												)
													void openGroupWorkspace(entry.id, "chat").catch((error) =>
														toast.error(errorText(error)),
													);
												else setGroupStartId(entry.id);
											}}
											{...(supportsGroupHome
												? {
														onOpen: () => {
															if ((protocolVersion ?? 0) >= GROUP_WORKSPACE_PROTOCOL_VERSION)
																void openGroupWorkspace(entry.id, "default").catch((error) =>
																	toast.error(errorText(error)),
																);
															else useAppStore.getState().selectProjectGroup(entry.id);
														},
														onOverview: () => useAppStore.getState().selectProjectGroup(entry.id),
													}
												: {})}
										/>
										{collapsedRailNodes[groupNodeKey(entry.id)] === true ? null : (
											<ul
												className="flex flex-col pl-16"
												aria-label={t("panels.projectTree.group", { name: entry.name })}
											>
												{(protocolVersion ?? 0) >= GROUP_WORKSPACE_PROTOCOL_VERSION && (
													<GroupDefaultRow
														groupId={entry.id}
														active={(workspaces[entry.id] ?? []).some(
															(ws) => ws.kind === "group" && ws.id === activeWorkspaceId,
														)}
														needsAttention={foregroundNeedsInput?.projectId === entry.id}
														onOpen={() =>
															void openGroupWorkspace(entry.id, "default").catch((error) =>
																toast.error(errorText(error)),
															)
														}
													/>
												)}
												{entry.projects.map((member) =>
													renderProject(member, { path: member.projectGroup?.path ?? "" }),
												)}
											</ul>
										)}
									</li>
								),
							)}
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

			{(() => {
				if (groupStartId === null) return null;
				const group = projectRailEntries(projects).find(
					(entry) => entry.kind === "group" && entry.id === groupStartId,
				);
				if (group?.kind !== "group") return null;
				return (
					<ProjectGroupStartDialog
						key={group.id}
						groupName={group.name}
						members={group.projects}
						onOpenChange={(open) => {
							if (!open) setGroupStartId(null);
						}}
					/>
				);
			})()}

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
	renderRow,
}: {
	enabled: boolean;
	projectId: string;
	partition: ReturnType<typeof selectWorkspacePartition>;
	shelfExpanded: boolean;
	shelfShown: number;
	creations: ReactNode;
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
	if (!enabled) {
		return (
			<ul
				role="none"
				data-focus-list={`workspaces:${projectId}`}
				className="mt-2 flex flex-col gap-2 motion-safe:animate-reveal"
			>
				{liveRows}
			</ul>
		);
	}
	return (
		<div className="mt-2 flex flex-col gap-2 motion-safe:animate-reveal">
			<ul role="none" data-focus-list={`workspaces:${projectId}`} className="flex flex-col gap-2">
				{liveRows}
			</ul>
			<div
				data-testid="settled-shelf"
				data-count={settledCount}
				data-expanded={shelfExpanded}
				className="flex h-panel-row min-w-0 items-center gap-4 rounded-sm pr-4 pl-12 text-text-subtle tr-text-metadata hover:bg-control-bg-hovered"
			>
				<button
					type="button"
					{...shelfItem}
					data-testid="settled-shelf-toggle"
					data-focus-fallback={`settled:${projectId}`}
					onClick={() => useAppStore.getState().toggleSettledShelf(projectId)}
					className="-mx-4 -my-2 flex min-w-0 flex-1 items-center gap-4 rounded-sm px-4 py-2 text-left focus-visible:focus-ring-inset"
				>
					{shelfExpanded ? (
						<ChevronDown className="size-14 shrink-0" />
					) : (
						<ChevronRight className="size-14 shrink-0" />
					)}
					<RiCheckboxCircleLine className="size-14 shrink-0" />
					<span className="truncate">{shelfLabel}</span>
				</button>
			</div>
			{shelfExpanded ? (
				<ul
					role="none"
					className="flex flex-col gap-2"
					data-testid="settled-shelf-rows"
					data-focus-list={`settled:${projectId}`}
				>
					{settledCount === 0 ? (
						<li role="none" className="py-4 pr-4 pl-24 text-text-subtle tr-text-metadata">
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
	inGroup = false,
	label,
	truncateStart = false,
	title,
	canMove,
	onMoveUp,
	onMoveDown,
	newWorkspaceShortcut,
}: {
	inGroup?: boolean;
	label?: string;
	truncateStart?: boolean;
	title?: string;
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
	const Folder = inGroup
		? isSelected
			? RiGitRepositoryFill
			: RiGitRepositoryLine
		: isSelected
			? RiFolderFill
			: RiFolderLine;
	const [menuOpen, setMenuOpen] = useState(false);
	const [confirmOpen, setConfirmOpen] = useState(false);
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
	const folderIcon = (
		<Folder className={`size-14 shrink-0 ${isSelected ? "text-primary" : "text-text-muted"}`} />
	);
	const nameClass = `min-w-0 truncate tr-text-ui ${isSelected ? "text-text-default" : "text-text-muted"}`;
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
				data-testid="project-expand"
				{...treeToggleProps(project.id)}
				aria-label={
					isExpanded
						? t("panels.projectTree.collapseProject")
						: t("panels.projectTree.expandProject")
				}
				onClick={onToggle}
				className="flex size-16 shrink-0 items-center justify-center rounded-sm text-text-muted transition-colors hover:text-text-default focus-visible:text-text-default"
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
					data-testid="project-name"
					aria-describedby={draggable ? dragAttributes["aria-describedby"] : undefined}
					aria-keyshortcuts={
						canMove ? treeKeys.aria("trees.reorderUp", "trees.reorderDown") : undefined
					}
					{...treeItem}
					data-focus-row-primary
					{...(draggable ? dragListeners : {})}
					onKeyDown={(event) => {
						const key = treeRowKey(event.nativeEvent, treeKeys);
						if (key === "menu") {
							setMenuOpen(true);
							return;
						}
						if (key === "rename" && canRename) {
							event.preventDefault();
							startRename();
							return;
						}
						if (key === "delete") {
							event.preventDefault();
							setConfirmOpen(true);
							return;
						}
						if (!canMove || (key !== "reorderUp" && key !== "reorderDown")) return;
						event.preventDefault();
						(key === "reorderUp" ? onMoveUp : onMoveDown)?.();
					}}
					onClick={onSelect}
					title={title}
					className="-mx-4 -my-2 flex min-w-0 flex-1 items-center gap-4 rounded-sm px-4 py-2 text-left focus-visible:focus-ring-inset"
				>
					{folderIcon}
					<span
						className={cn(nameClass, truncateStart && "text-left")}
						{...(truncateStart ? { dir: "rtl" as const } : {})}
					>
						{truncateStart ? (
							<span dir="ltr">{label ?? project.name}</span>
						) : (
							(label ?? project.name)
						)}
					</span>
				</button>
			)}
			{isRunning ? <RunningDot /> : null}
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
				data-testid="add-workspace"
				{...treeRowControlProps}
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

function GroupDefaultRow({
	groupId,
	active,
	needsAttention,
	onOpen,
}: {
	groupId: string;
	active: boolean;
	needsAttention: boolean;
	onOpen: () => void;
}) {
	const t = useT();
	const label = t("store.workspace.defaultName");
	const item = useTreeItem(`group-default:${groupId}`, { level: 2, label, selected: active });
	const Icon = active ? RiHome2Fill : House;
	return (
		<li
			role="none"
			data-testid="group-default-workspace"
			data-group={groupId}
			data-active={active || undefined}
			className={cn(
				"flex min-h-panel-row min-w-0 items-center gap-8 rounded-sm py-2 pr-4 pl-24",
				active ? "bg-control-bg-selected" : "hover:bg-control-bg-hovered",
			)}
		>
			<button
				type="button"
				{...item}
				onClick={onOpen}
				className={cn(
					"flex min-w-0 flex-1 items-center gap-4 text-left tr-text-ui",
					active ? "text-primary" : "text-text-muted",
				)}
			>
				<Icon className="size-14 shrink-0" />
				<span className="truncate">{label}</span>
			</button>
			{needsAttention && <AttentionDot />}
		</li>
	);
}

function GroupHeader({
	onOverview,
	name,
	root,
	collapsed,
	isActive,
	needsAttention,
	onToggle,
	onOpen,
	onStart,
}: {
	name: string;
	root: string;
	collapsed: boolean;
	isActive: boolean;
	needsAttention: boolean;
	onToggle: () => void;
	onOpen?: () => void;
	onOverview?: () => void;
	/** The row's "+": the project start choices scoped to this group. */
	onStart: () => void;
}) {
	const t = useT();
	const Chevron = collapsed ? ChevronRight : ChevronDown;
	const Icon = isActive ? RiStackFill : RiStackLine;
	const label = (
		<>
			<Icon
				className={cn("size-14 shrink-0", isActive ? "text-primary" : "text-text-muted")}
				aria-hidden="true"
			/>
			<span className="truncate tr-text-eyebrow">{name}</span>
		</>
	);
	return (
		<div
			data-testid="project-group-header"
			data-active={isActive || undefined}
			className={cn(
				"flex h-panel-row min-w-0 items-center gap-4 rounded-sm pr-4 pl-4 text-text-muted transition-colors",
				isActive ? "bg-control-bg-selected" : "hover:bg-control-bg-hovered",
			)}
		>
			<button
				type="button"
				data-testid="project-group-toggle"
				aria-expanded={!collapsed}
				aria-label={t(
					collapsed ? "panels.projectTree.expandGroup" : "panels.projectTree.collapseGroup",
					{ name },
				)}
				onClick={onToggle}
				className="flex size-16 shrink-0 items-center justify-center rounded-sm transition-colors hover:text-text-default focus-visible:text-text-default"
			>
				<Chevron className="size-16" />
			</button>
			{onOpen ? (
				<button
					type="button"
					data-testid="project-group-open"
					title={t("panels.projectTree.openGroupHome", { root })}
					onClick={onOpen}
					className={cn(
						"flex min-w-0 flex-1 items-center gap-4 text-left hover:text-text-default",
						isActive && "text-text-default",
					)}
				>
					{label}
				</button>
			) : (
				<span className="flex min-w-0 flex-1 items-center gap-4" title={root}>
					{label}
				</span>
			)}
			{onOverview && (
				<IconButton
					icon={MoreVertical}
					label={t("panels.groupHome.overview")}
					variant="ghost"
					size="s"
					data-testid="project-group-overview"
					onClick={onOverview}
				/>
			)}
			{needsAttention ? <AttentionDot /> : null}
			<IconButton
				icon={Plus}
				label={t("panels.projectTree.startInGroup", { name })}
				variant="ghost"
				size="s"
				className="shrink-0"
				data-testid="project-group-start"
				onClick={onStart}
			/>
		</div>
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
	const treeItem = useTreeItem(workspace.id, {
		level,
		label: workspace.name,
		selected: isActive,
		expanded: undefined,
	});
	const isDefault = isDefaultWorkspace(workspace);
	const isExternal = isExternalWorkspace(workspace);
	const isSettled = settled !== null;
	const settleBlocked = isRunning || needsAttention;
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
	const issue = workspace.issue;
	const issueTagText = issue ? workspaceIssueTagText(issue) : null;
	const issueTag =
		issue && issueTagText ? (
			<span
				data-testid="workspace-issue"
				data-role={issue.role}
				data-linked={issue.hasAssociations || undefined}
				title={t(
					issue.role === "associated"
						? "panels.projectTree.issueTagAssociated"
						: issue.hasAssociations
							? "panels.projectTree.issueTagPrimaryLinked"
							: "panels.projectTree.issueTagPrimary",
					{ number: issue.number },
				)}
				aria-hidden={true}
				className="inline-flex shrink-0 items-center gap-4 rounded-full border border-border-default px-4 text-primary tr-text-caption leading-tight"
			>
				<RiLinksLine aria-hidden="true" className="size-14" />
				{issueTagText}
			</span>
		) : null;
	const displayName = workspaceName(t, workspace);
	const rowRef = useRef<HTMLFieldSetElement>(null);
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
	const restoreMenuFocus = (event: Event) => {
		focusTreeItemOnMenuClose(event, rowRef.current);
		onMenuCloseAutoFocus(event);
	};

	const identityClass = `flex min-w-0 flex-1 gap-4 text-left ${isTwoLine ? "items-start" : "items-center"}`;
	const identityIcon = (
		<Icon
			className={`${isTwoLine ? "mt-2 " : ""}size-14 shrink-0 ${isActive ? "text-primary" : "text-text-muted"}`}
		/>
	);
	const branchLabel = isTwoLine ? (
		<span
			data-testid="workspace-branch"
			className="truncate text-text-subtle tr-text-metadata leading-tight"
		>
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
			onClick={onKeepActive}
			className={HOVER_CONTROL_CLASS}
		/>
	) : canSettle ? (
		<IconButton
			icon={Check}
			label={t("panels.projectTree.settleLabel", { name: displayName })}
			tooltip={
				settleBlocked ? t("panels.projectTree.settleBlocked") : t("panels.projectTree.settle")
			}
			wrapTrigger
			variant="ghost"
			size="s"
			data-testid="workspace-settle"
			disabled={settleBlocked}
			onClick={onSettle}
			className={HOVER_CONTROL_CLASS}
		/>
	) : null;

	return (
		<li>
			<fieldset
				ref={rowRef}
				aria-label={displayName}
				data-testid="workspace-item"
				data-focus-row={workspace.id}
				data-row
				data-active={isActive}
				data-kind={workspace.kind ?? "worktree"}
				data-settled={settled?.kind}
				data-attention={needsAttention || undefined}
				data-running={isRunning || undefined}
				onContextMenu={openMenuFromContext}
				className={cn(
					"group relative flex min-h-panel-row min-w-0 items-center gap-8 rounded-sm border-0 py-2 pr-4 pl-24 transition-colors",
					isActive || menuOpen ? "bg-control-bg-selected" : "hover:bg-control-bg-hovered",
				)}
			>
				{editing ? (
					<div className={identityClass}>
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
								className={`w-full min-w-0 truncate border-0 bg-transparent p-0 tr-text-ui leading-tight focus-visible:focus-ring ${isActive ? "text-primary" : "text-text-muted"}`}
							/>
							{branchLabel}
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
							else if (key === "delete" && !isDefault) setConfirmOpen(true);
							else return;
							event.preventDefault();
						}}
						className={identityClass}
					>
						{identityIcon}
						<span className="flex min-w-0 flex-1 flex-col">
							<span className="flex min-w-0 items-center gap-4">
								<span
									data-testid="workspace-name"
									className={`truncate tr-text-ui leading-tight ${isActive ? "text-primary" : "text-text-muted"}`}
								>
									{displayName}
								</span>
								{issueTag}
							</span>
							{branchLabel}
						</span>
					</button>
				)}
				{reasonChip}
				{isRunning ? <RunningDot /> : null}
				{needsAttention ? <WorkspaceAttention /> : null}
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
								className={HOVER_CONTROL_CLASS}
							/>
						</DropdownMenuTrigger>
						<DropdownMenuContent
							align="end"
							data-testid="workspace-actions"
							{...treeRowControlProps}
							onCloseAutoFocus={restoreMenuFocus}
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
							{readAction !== null || canSettle ? <DropdownMenuSeparator /> : null}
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
							{canSettle ? (
								isSettled ? (
									<DropdownMenuItem
										data-testid="workspace-menu-keep-active"
										onSelect={onKeepActive}
									>
										<ArrowGoBack />
										{t("panels.projectTree.keepActive")}
									</DropdownMenuItem>
								) : (
									<DropdownMenuItem
										data-testid="workspace-menu-settle"
										disabled={settleBlocked}
										onSelect={onSettle}
									>
										<Check />
										{t("panels.projectTree.settle")}
									</DropdownMenuItem>
								)
							) : null}
							{!isDefault && (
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
			</fieldset>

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
