import {
	RiArrowGoBackLine as ArrowGoBack,
	RiCheckLine as Check,
	RiFileCopyLine as Copy,
	RiExternalLinkLine as ExternalLink,
	RiFolderOpenLine as FolderOpen,
	RiGitBranchLine as GitBranch,
	RiHome2Line as House,
	RiMailOpenLine as MailOpen,
	RiMailUnreadLine as MailUnread,
	RiPencilLine as Pencil,
	RiAddLine as Plus,
	RiCheckboxCircleLine,
	RiDeleteBin6Line as Trash2,
} from "@remixicon/react";
import type { Project, Workspace } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { useEffect, useId, useMemo, useState } from "react";
import { RunningIcon } from "../../components/RunningIcon";
import { copyText } from "../../lib";
import { RemoveWorkspaceDialog } from "../../panels/RemoveWorkspaceDialog";
import {
	canRenameWorkspace,
	canSettleWorkspace,
	loadProjectWorkspaces,
	markWorkspaceRead,
	markWorkspaceUnread,
	openWorkspaceIn,
	renameWorkspace,
	revealWorkspace,
	settleWorkspace,
	unsettleWorkspace,
	useEditors,
	useInlineRename,
} from "../../panels/workspaceActions";
import {
	isDefaultWorkspace,
	isExternalWorkspace,
	selectAllows,
	selectWorkspaceIsRunning,
	selectWorkspacePartition,
	selectWorkspaceReadAction,
	selectWorkspaceSettleBlocked,
	selectWorkspaceSettledReason,
	settledReasonLabel,
	supportsWorkspaceReadState,
	useAppStore,
	workspaceName,
} from "../../store";
import { pillClass, Segment } from "./Segment";

export function useActiveWorkspaceSettled(workspace: Workspace | null, now: number): boolean {
	return useAppStore((s) =>
		workspace
			? selectWorkspaceSettledReason(
					{
						workspaceSettlingSupported: s.workspaceSettlingSupported,
						workspaceSettleAttentionSupported: s.workspaceSettleAttentionSupported,
						sessionStateByWorkspace: s.sessionStateByWorkspace,
						activeWorkspaceId: s.activeWorkspaceId,
						activeWorkspaceLiveLatch: s.activeWorkspaceLiveLatch,
						settleIdleDays: s.settleIdleDays,
					},
					workspace,
					now,
				) !== null
			: false,
	);
}

export function WorkspaceSegment({
	project,
	workspace,
	activeSettled,
	now,
	newWorkspaceShortcut,
	onNewWorkspace,
}: {
	project: Project;
	workspace: Workspace | null;
	activeSettled: boolean;
	now: number;
	newWorkspaceShortcut: string;
	onNewWorkspace: () => void;
}) {
	const t = useT();
	const settledId = useId();
	const [menuOpen, setMenuOpen] = useState(false);
	const siblings = useAppStore((s) => s.workspaces[project.id]);
	const sessionStateByWorkspace = useAppStore((s) => (menuOpen ? s.sessionStateByWorkspace : null));
	const protocolVersion = useAppStore((s) => s.protocolVersion);
	const workspaceSettlingSupported = useAppStore((s) => s.workspaceSettlingSupported);
	const workspaceSettleAttentionSupported = useAppStore((s) => s.workspaceSettleAttentionSupported);
	const activeWorkspaceLiveLatch = useAppStore((s) => s.activeWorkspaceLiveLatch);
	const settleIdleDays = useAppStore((s) => s.settleIdleDays);
	const activeBlocked = useAppStore(
		(s) => workspace !== null && selectWorkspaceSettleBlocked(s, workspace.id),
	);
	const canSettle = workspace !== null && canSettleWorkspace(protocolVersion, workspace);
	const readAction = useAppStore((s) =>
		workspace !== null && supportsWorkspaceReadState(protocolVersion)
			? selectWorkspaceReadAction(s, workspace.id)
			: null,
	);
	const mayRemove = useAppStore(
		(s) => workspace !== null && selectAllows(s, "workspace.remove", { workspaceId: workspace.id }),
	);
	const editors = useEditors();
	const [removing, setRemoving] = useState<Workspace | null>(null);
	const workspaceId = workspace?.id ?? null;
	useEffect(() => {
		setRemoving((current) => (current && current.id !== workspaceId ? null : current));
	}, [workspaceId]);

	useEffect(() => {
		if (!menuOpen || siblings !== undefined) return;
		void loadProjectWorkspaces(project.id).catch(() => {});
	}, [menuOpen, project.id, siblings]);

	const canRename = workspace !== null && canRenameWorkspace(protocolVersion, workspace);
	const isDefault = workspace !== null && isDefaultWorkspace(workspace);
	const isExternal = workspace !== null && isExternalWorkspace(workspace);
	const name = workspace ? workspaceName(t, workspace) : t("shell.location.project.home");
	const {
		editing,
		nameRef,
		start: startRename,
		inputProps: renameInputProps,
		onMenuCloseAutoFocus,
	} = useInlineRename({ target: workspace, canRename, onRename: renameWorkspace });

	const partition = useMemo(() => {
		if (!menuOpen || siblings === undefined) return null;
		const projection = {
			workspaces: { [project.id]: siblings },
			workspaceSettlingSupported,
			workspaceSettleAttentionSupported,
			sessionStateByWorkspace: sessionStateByWorkspace ?? {},
			activeWorkspaceId: workspace?.id ?? null,
			activeWorkspaceLiveLatch,
			settleIdleDays,
		};
		const split = selectWorkspacePartition(projection, project.id, now, "recent");
		return {
			now,
			live: split.live.filter((candidate) => candidate.id !== workspace?.id),
			settled: split.settled.filter((row) => row.workspace.id !== workspace?.id),
		};
	}, [
		menuOpen,
		siblings,
		sessionStateByWorkspace,
		project.id,
		workspace?.id,
		activeWorkspaceLiveLatch,
		settleIdleDays,
		workspaceSettlingSupported,
		workspaceSettleAttentionSupported,
		now,
	]);

	return (
		<Segment separated testid="scope-workspace-segment" className="min-w-64 max-w-[460px]">
			{editing && workspace ? (
				<input
					ref={nameRef}
					data-testid="scope-name"
					data-focus-slot="scope-workspace"
					data-editing
					type="text"
					spellCheck={false}
					aria-label={t("shell.location.workspace.nameInput")}
					defaultValue={workspace.name}
					{...renameInputProps}
					className="window-no-drag h-24 w-full min-w-0 truncate rounded-sm border-0 bg-control-bg px-8 text-text-default tr-title-section ring-1 ring-control-border-active focus-visible:focus-ring"
				/>
			) : (
				<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
					<DropdownMenuTrigger
						data-testid="scope-workspace"
						data-focus-slot="scope-workspace"
						aria-label={t("shell.location.workspace.label", { name })}
						aria-describedby={activeSettled ? settledId : undefined}
						className={pillClass}
					>
						{workspace && isDefaultWorkspace(workspace) ? (
							<House aria-hidden="true" className="hidden size-14 shrink-0 sm:block" />
						) : null}
						<span data-testid="scope-name" className="truncate tr-title-section">
							{name}
						</span>
						{activeSettled ? (
							<span
								id={settledId}
								data-testid="scope-workspace-settled"
								className="min-w-0 shrink-[8] truncate rounded-full bg-feedback-warning-subtle px-4 text-feedback-warning tr-text-metadata"
							>
								{t("shell.location.workspace.settledSuffix")}
							</span>
						) : null}
					</DropdownMenuTrigger>
					<DropdownMenuContent
						align="start"
						data-testid="scope-workspace-menu"
						onCloseAutoFocus={onMenuCloseAutoFocus}
					>
						{workspace ? (
							<>
								<DropdownMenuLabel className="truncate">
									{workspaceName(t, workspace)}
								</DropdownMenuLabel>
								{editors.length > 0 ? (
									<DropdownMenuSub>
										<DropdownMenuSubTrigger data-testid="scope-workspace-open-in">
											<ExternalLink />
											{t("shell.location.workspace.openIn")}
										</DropdownMenuSubTrigger>
										<DropdownMenuSubContent>
											{editors.map((editor) => (
												<DropdownMenuItem
													key={editor.id}
													data-testid="scope-workspace-open-in-editor"
													onSelect={() => openWorkspaceIn(workspace, editor)}
												>
													{editor.label}
												</DropdownMenuItem>
											))}
										</DropdownMenuSubContent>
									</DropdownMenuSub>
								) : null}
								{canRename ? (
									<DropdownMenuItem data-testid="scope-workspace-rename" onSelect={startRename}>
										<Pencil />
										{t("common.rename")}
									</DropdownMenuItem>
								) : null}
								<DropdownMenuItem
									data-testid="scope-workspace-copy-path"
									onSelect={() => void copyText(workspace.worktreePath)}
								>
									<Copy />
									{t("shell.location.workspace.copyPath")}
								</DropdownMenuItem>
								<DropdownMenuItem
									data-testid="scope-workspace-reveal"
									onSelect={() => revealWorkspace(workspace)}
								>
									<FolderOpen />
									{t("shell.location.workspace.reveal")}
								</DropdownMenuItem>
								{readAction === "markRead" ? (
									<DropdownMenuItem
										data-testid="scope-workspace-mark-read"
										onSelect={() => markWorkspaceRead(workspace.id)}
									>
										<MailOpen />
										{t("shell.location.workspace.markRead")}
									</DropdownMenuItem>
								) : readAction === "markUnread" ? (
									<DropdownMenuItem
										data-testid="scope-workspace-mark-unread"
										onSelect={() => markWorkspaceUnread(workspace.id)}
									>
										<MailUnread />
										{t("shell.location.workspace.markUnread")}
									</DropdownMenuItem>
								) : null}
								{canSettle ? (
									activeSettled ? (
										<DropdownMenuItem
											data-testid="scope-workspace-keep-active"
											onSelect={() => unsettleWorkspace(workspace.id)}
										>
											<ArrowGoBack />
											{t("shell.location.workspace.keepActive")}
										</DropdownMenuItem>
									) : (
										<DropdownMenuItem
											data-testid="scope-workspace-settle"
											disabled={activeBlocked}
											onSelect={() => settleWorkspace(workspace.id)}
										>
											<Check />
											{t("shell.location.workspace.settle")}
										</DropdownMenuItem>
									)
								) : null}
								{isDefault || !mayRemove ? null : (
									<DropdownMenuItem
										data-testid="scope-workspace-remove"
										className="text-feedback-error focus:bg-feedback-error-subtle [&_svg]:text-feedback-error"
										onSelect={() => setRemoving(workspace)}
									>
										<Trash2 />
										{isExternal
											? t("shell.location.workspace.removeExternal")
											: t("shell.location.workspace.remove")}
									</DropdownMenuItem>
								)}
								<DropdownMenuSeparator />
							</>
						) : null}
						<DropdownMenuLabel>{t("shell.location.workspace.switchTo")}</DropdownMenuLabel>
						{partition === null ? (
							<DropdownMenuItem disabled>{t("common.loading")}</DropdownMenuItem>
						) : partition.live.length === 0 && partition.settled.length === 0 ? (
							<DropdownMenuItem disabled>{t("shell.location.workspace.noOthers")}</DropdownMenuItem>
						) : (
							partition.live.map((candidate) => {
								const running =
									sessionStateByWorkspace !== null &&
									selectWorkspaceIsRunning({ sessionStateByWorkspace }, candidate.id);
								const Icon = isDefaultWorkspace(candidate)
									? House
									: isExternalWorkspace(candidate)
										? FolderOpen
										: GitBranch;
								return (
									<DropdownMenuItem
										key={candidate.id}
										data-testid="scope-workspace-option"
										onSelect={() => useAppStore.getState().activateWorkspace(candidate)}
									>
										{running ? <RunningIcon className="size-14 text-primary" /> : <Icon />}
										<span className="truncate">{workspaceName(t, candidate)}</span>
										{candidate.branch !== candidate.name ? (
											<span className="ml-auto truncate pl-8 text-text-subtle tr-code-text-small">
												{candidate.branch}
											</span>
										) : null}
									</DropdownMenuItem>
								);
							})
						)}
						{partition !== null && partition.settled.length > 0 ? (
							<DropdownMenuSub>
								<DropdownMenuSubTrigger data-testid="scope-workspace-settled-group">
									<RiCheckboxCircleLine />
									{t("shell.location.workspace.settledGroup", { count: partition.settled.length })}
								</DropdownMenuSubTrigger>
								<DropdownMenuSubContent>
									{partition.settled.map(({ workspace: candidate, reason }) => (
										<DropdownMenuItem
											key={candidate.id}
											data-testid="scope-workspace-settled-option"
											onSelect={() => useAppStore.getState().activateWorkspace(candidate)}
										>
											{isExternalWorkspace(candidate) ? <FolderOpen /> : <GitBranch />}
											<span className="truncate">{workspaceName(t, candidate)}</span>
											<span className="ml-auto shrink-0 pl-8 text-text-subtle tr-text-caption">
												{settledReasonLabel(t, reason, partition.now)}
											</span>
										</DropdownMenuItem>
									))}
								</DropdownMenuSubContent>
							</DropdownMenuSub>
						) : null}
						<DropdownMenuSeparator />
						<DropdownMenuItem data-testid="scope-workspace-new" onSelect={onNewWorkspace}>
							<Plus />
							{t("shell.location.workspace.new")}
							<span className="ml-auto pl-8 text-text-subtle tr-text-metadata">
								{newWorkspaceShortcut}
							</span>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			{removing ? (
				<RemoveWorkspaceDialog
					workspace={removing}
					open
					onOpenChange={(open) => {
						if (!open) setRemoving(null);
					}}
				/>
			) : null}
		</Segment>
	);
}
