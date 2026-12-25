import {
	RiFileCopyLine as Copy,
	RiExternalLinkLine as ExternalLink,
	RiFolderOpenLine as FolderOpen,
	RiMailOpenLine as MailOpen,
	RiMailUnreadLine as MailUnread,
	RiMore2Line as MoreVertical,
	RiAddLine as Plus,
	RiChat3Fill,
	RiChat3Line,
	RiShareForwardLine,
	RiDeleteBin6Line as Trash2,
} from "@remixicon/react";
import type { EditorInfo, Workspace } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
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
import { useTreeItem } from "@thinkrail/ui/tree-item";
import { cn } from "@thinkrail/ui/utils";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { AttentionDot } from "@/components/AttentionDot";
import { RunningIcon } from "@/components/RunningIcon";
import { type ChatAction, chatLabel, copyText } from "@/lib";
import {
	selectAllows,
	selectChatsContainer,
	selectChatWorkspaceFirstPrompt,
	selectChatWorkspaceSession,
	selectChatWorkspaces,
	selectChatWorkspaceTitle,
	selectWorkspaceIsRunning,
	selectWorkspaceNeedsAttention,
	selectWorkspaceReadAction,
	supportsProjectlessChats,
	supportsWorkspaceReadState,
	useAppStore,
	type WorkspaceReadAction,
} from "../store";
import { ChatDeleteDialog } from "./ChatDeleteDialog";
import { ContinueChatDialog } from "./ContinueChatDialog";
import {
	canStartProjectlessChat,
	deleteProjectlessChat,
	startProjectlessChat,
	supportsChatContinuation,
} from "./chatActions";
import { SectionHeader } from "./SectionHeader";
import {
	focusTreeItemOnMenuClose,
	Tree,
	treeRowControlProps,
	treeRowKey,
	useTreeKeys,
} from "./treeNavigation";
import {
	loadProjectWorkspaces,
	markWorkspaceRead,
	markWorkspaceUnread,
	openWorkspaceIn,
	revealWorkspace,
	useEditors,
} from "./workspaceActions";

const HOVER_CONTROL_CLASS =
	"shrink-0 opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100";

const NO_CHAT_ACTIONS: readonly ChatAction[] = [];

export function ChatsSection({
	chatActions = NO_CHAT_ACTIONS,
}: {
	chatActions?: readonly ChatAction[] | undefined;
}) {
	const t = useT();
	const container = useAppStore(selectChatsContainer);
	const supported = useAppStore((s) => supportsProjectlessChats(s.protocolVersion));
	const startsChats = useAppStore(canStartProjectlessChat);
	const chats = useAppStore(useShallow(selectChatWorkspaces));
	const loaded = useAppStore((s) => (container ? s.workspaces[container.id] !== undefined : false));
	const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
	const collapsed = useAppStore((s) => s.collapsedPanelSections.chats === true);
	const protocolVersion = useAppStore((s) => s.protocolVersion);
	const sessionStateByWorkspace = useAppStore((s) => s.sessionStateByWorkspace);
	const editors = useEditors();
	const [starting, setStarting] = useState(false);
	const containerId = container?.id ?? null;

	useEffect(() => {
		if (!containerId || loaded) return;
		void loadProjectWorkspaces(containerId).catch(() => {});
	}, [containerId, loaded]);

	if (!supported) return null;
	const stateProjection = { sessionStateByWorkspace };

	const newChat = () => {
		if (starting) return;
		setStarting(true);
		void startProjectlessChat().finally(() => setStarting(false));
	};

	return (
		<section data-testid="chats-section" className="flex flex-col gap-4">
			<SectionHeader
				title={t("panels.chats.title")}
				collapsed={collapsed}
				count={chats.length}
				needsAttention={chats.some((chat) =>
					selectWorkspaceNeedsAttention(stateProjection, chat.id),
				)}
				isRunning={chats.some((chat) => selectWorkspaceIsRunning(stateProjection, chat.id))}
				onToggle={() => useAppStore.getState().togglePanelSection("chats")}
				testId="chats-section"
			>
				{startsChats ? (
					<IconButton
						icon={Plus}
						label={t("panels.chats.newChat")}
						variant="ghost"
						size="s"
						data-testid="add-chat"
						data-focus-fallback="chats"
						disabled={starting}
						onClick={newChat}
					/>
				) : null}
			</SectionHeader>
			{collapsed ? null : chats.length === 0 ? (
				<p data-testid="chats-empty" className="px-8 pb-4 tr-text-metadata text-text-subtle">
					{t("panels.chats.empty")}
				</p>
			) : (
				<Tree
					label={t("panels.chats.title")}
					focusList="chats"
					className="flex flex-col"
					focusDefault={chats.some((chat) => chat.id === activeWorkspaceId)}
				>
					{chats.map((chat) => (
						<ChatRow
							key={chat.id}
							workspace={chat}
							title={selectChatWorkspaceTitle(stateProjection, chat.id)}
							isActive={activeWorkspaceId === chat.id}
							needsAttention={selectWorkspaceNeedsAttention(stateProjection, chat.id)}
							isRunning={selectWorkspaceIsRunning(stateProjection, chat.id)}
							readAction={
								supportsWorkspaceReadState(protocolVersion)
									? selectWorkspaceReadAction(stateProjection, chat.id)
									: null
							}
							editors={editors}
							chatActions={chatActions}
						/>
					))}
				</Tree>
			)}
		</section>
	);
}

function ChatRow({
	workspace,
	title,
	isActive,
	needsAttention,
	isRunning,
	readAction,
	editors,
	chatActions,
}: {
	workspace: Workspace;
	title: string | null;
	isActive: boolean;
	needsAttention: boolean;
	isRunning: boolean;
	readAction: WorkspaceReadAction | null;
	editors: EditorInfo[];
	chatActions: readonly ChatAction[];
}) {
	const t = useT();
	const treeKeys = useTreeKeys();
	const firstPrompt = useAppStore((s) => selectChatWorkspaceFirstPrompt(s, workspace.id));
	const sessionId = useAppStore((s) => selectChatWorkspaceSession(s, workspace.id));
	const label = chatLabel(t, title, firstPrompt);
	const [menuOpen, setMenuOpen] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const [continueOpen, setContinueOpen] = useState(false);
	const pending = workspace.deletionPending === true;
	const Icon = isActive ? RiChat3Fill : RiChat3Line;
	const mayDelete = useAppStore((s) =>
		selectAllows(s, "chat.delete", { workspaceId: workspace.id }),
	);
	const canContinue = useAppStore((s) => supportsChatContinuation(s.protocolVersion));
	const continuedProject = useAppStore((s) => {
		const link = workspace.continuedTo?.at(-1);
		return link
			? (s.projects.find((project) => project.id === link.projectId)?.name ?? null)
			: null;
	});
	const twoLine = pending || Boolean(continuedProject);
	const openMenuFromContext = (event: MouseEvent) => {
		event.preventDefault();
		setMenuOpen(true);
	};
	const rowRef = useRef<HTMLDivElement>(null);
	const treeItem = useTreeItem(workspace.id, { level: 1, label: label.text, selected: isActive });
	return (
		<li role="none">
			<div
				ref={rowRef}
				role="none"
				data-testid="chat-item"
				data-row
				data-focus-row={workspace.id}
				data-active={isActive}
				data-attention={needsAttention || undefined}
				data-running={isRunning || undefined}
				data-deletion-pending={pending || undefined}
				onContextMenu={openMenuFromContext}
				className={cn(
					"group relative flex min-w-0 items-center gap-8 rounded-sm pr-4 pl-8 transition-colors",
					twoLine ? "min-h-panel-two-line-row" : "min-h-panel-row",
					isActive || menuOpen ? "bg-control-bg-selected" : "hover:bg-control-bg-hovered",
				)}
			>
				<button
					type="button"
					{...treeItem}
					data-focus-row-primary
					aria-disabled={pending || undefined}
					onClick={() => {
						if (!pending) useAppStore.getState().activateWorkspace(workspace);
					}}
					onKeyDown={(event) => {
						const key = treeRowKey(event.nativeEvent, treeKeys);
						if (key === "menu") setMenuOpen(true);
						else if (key === "delete" && !mayDelete) return;
						else if (key === "delete" && pending) void deleteProjectlessChat(workspace.id);
						else if (key === "delete") setConfirming(true);
						else return;
						event.preventDefault();
					}}
					className="flex min-w-0 flex-1 items-center self-stretch text-left focus-visible:focus-ring-inset"
				>
					<span
						className={cn("flex min-w-0 flex-1 gap-4", twoLine ? "items-start" : "items-center")}
					>
						{isRunning ? (
							<RunningIcon
								className={cn(
									"size-14",
									twoLine && "mt-2",
									isActive ? "text-primary" : "text-text-muted",
								)}
							/>
						) : (
							<Icon
								className={cn(
									"size-14 shrink-0",
									twoLine && "mt-2",
									isActive ? "text-primary" : "text-text-muted",
								)}
							/>
						)}
						<span className="flex min-w-0 flex-1 flex-col">
							<span
								data-testid="chat-title"
								data-title-source={label.source}
								title={label.tooltip}
								className={cn("truncate tr-text-ui", isActive ? "text-primary" : "text-text-muted")}
							>
								{label.text}
							</span>
							{pending ? (
								<span className="truncate text-feedback-warning tr-text-metadata">
									{t("panels.chats.deletionPending")}
								</span>
							) : continuedProject ? (
								<span
									data-testid="chat-continued"
									className="truncate text-text-subtle tr-text-metadata"
								>
									{t("panels.chats.continuedTo", { project: continuedProject })}
								</span>
							) : null}
						</span>
					</span>
				</button>
				{needsAttention ? <AttentionDot /> : null}
				{pending && !mayDelete ? null : (
					<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
						<DropdownMenuTrigger asChild>
							<IconButton
								icon={MoreVertical}
								label={t("panels.chats.chatActions", { name: label.text })}
								variant="ghost"
								size="s"
								data-testid="chat-menu"
								{...treeRowControlProps}
								className={HOVER_CONTROL_CLASS}
							/>
						</DropdownMenuTrigger>
						<DropdownMenuContent
							align="end"
							data-testid="chat-actions"
							onCloseAutoFocus={(event) => focusTreeItemOnMenuClose(event, rowRef.current)}
						>
							{pending ? null : (
								<>
									{editors.length > 0 && (
										<DropdownMenuSub>
											<DropdownMenuSubTrigger>
												<ExternalLink />
												{t("panels.projectTree.openIn")}
											</DropdownMenuSubTrigger>
											<DropdownMenuSubContent>
												{editors.map((editor) => (
													<DropdownMenuItem
														key={editor.id}
														onSelect={() => openWorkspaceIn(workspace, editor)}
													>
														{editor.label}
													</DropdownMenuItem>
												))}
											</DropdownMenuSubContent>
										</DropdownMenuSub>
									)}
									<DropdownMenuItem onSelect={() => void copyText(workspace.worktreePath)}>
										<Copy />
										{t("panels.projectTree.copyPath")}
									</DropdownMenuItem>
									<DropdownMenuItem onSelect={() => revealWorkspace(workspace)}>
										<FolderOpen />
										{t("panels.projectTree.reveal")}
									</DropdownMenuItem>
									{sessionId
										? chatActions.map(({ id, menuLabel, icon: Icon, run }) => (
												<DropdownMenuItem
													key={id}
													data-testid="chat-row-action"
													data-action={id}
													onSelect={() => run({ workspaceId: workspace.id, sessionId })}
												>
													<Icon />
													{menuLabel}
												</DropdownMenuItem>
											))
										: null}
									{readAction === "markRead" ? (
										<DropdownMenuItem onSelect={() => markWorkspaceRead(workspace.id)}>
											<MailOpen />
											{t("panels.projectTree.markRead")}
										</DropdownMenuItem>
									) : readAction === "markUnread" ? (
										<DropdownMenuItem onSelect={() => markWorkspaceUnread(workspace.id)}>
											<MailUnread />
											{t("panels.projectTree.markUnread")}
										</DropdownMenuItem>
									) : null}
									{canContinue ? (
										<>
											<DropdownMenuSeparator />
											<DropdownMenuItem
												data-testid="chat-continue"
												onSelect={() => setContinueOpen(true)}
											>
												<RiShareForwardLine />
												{t("panels.chats.continueInWorkspace")}
											</DropdownMenuItem>
										</>
									) : null}
									{mayDelete ? <DropdownMenuSeparator /> : null}
								</>
							)}
							{mayDelete ? (
								<DropdownMenuItem
									data-testid="chat-delete"
									className="text-feedback-error focus:bg-feedback-error-subtle [&_svg]:text-feedback-error"
									onSelect={(event) => {
										event.preventDefault();
										if (pending) void deleteProjectlessChat(workspace.id);
										else setConfirming(true);
									}}
								>
									<Trash2 />
									{pending ? t("panels.chats.retryDelete") : t("panels.chats.delete")}
								</DropdownMenuItem>
							) : null}
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
			<ChatDeleteDialog
				workspaceId={confirming ? workspace.id : null}
				name={label.text}
				onClose={() => setConfirming(false)}
			/>
			<ContinueChatDialog
				chat={workspace}
				title={label.text}
				open={continueOpen}
				onOpenChange={setContinueOpen}
			/>
		</li>
	);
}
