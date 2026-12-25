import {
	RiCheckLine as Check,
	RiFileCopyLine as Copy,
	RiFolderOpenLine as FolderOpen,
	RiAddLine as Plus,
	RiShareForwardLine,
	RiDeleteBin6Line as Trash2,
} from "@remixicon/react";
import type { Workspace } from "@thinkrail/contracts";
import { useT } from "@thinkrail/locales/react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@thinkrail/ui/dropdown-menu";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { RunningIcon } from "../../components/RunningIcon";
import { chatDisplayName, chatLabel, copyText } from "../../lib";
import { ChatDeleteDialog } from "../../panels/ChatDeleteDialog";
import { ContinueChatDialog } from "../../panels/ContinueChatDialog";
import {
	canStartProjectlessChat,
	deleteProjectlessChat,
	startProjectlessChat,
	supportsChatContinuation,
} from "../../panels/chatActions";
import { revealWorkspace } from "../../panels/workspaceActions";
import {
	selectAllows,
	selectChatWorkspaceFirstPrompt,
	selectChatWorkspaces,
	selectChatWorkspaceTitle,
	selectWorkspaceIsRunning,
	useAppStore,
} from "../../store";
import { pillClass, Segment } from "./Segment";

/** The topbar's `Chats › <title>` for a chat without a project: the conversation's title, the sibling chats, and the chat's few actions. */
export function ChatSegment({ workspace }: { workspace: Workspace }) {
	const t = useT();
	const realTitle = useAppStore((s) => selectChatWorkspaceTitle(s, workspace.id));
	const firstPrompt = useAppStore((s) => selectChatWorkspaceFirstPrompt(s, workspace.id));
	const label = chatLabel(t, realTitle, firstPrompt);
	const title = label.text;
	const running = useAppStore((s) => selectWorkspaceIsRunning(s, workspace.id));
	const siblings = useAppStore(
		useShallow((s) =>
			selectChatWorkspaces(s).filter(
				(chat) => chat.id === workspace.id || chat.deletionPending !== true,
			),
		),
	);
	const titles = useAppStore(
		useShallow((s) =>
			siblings.map((chat) =>
				chatDisplayName(
					t,
					selectChatWorkspaceTitle(s, chat.id),
					selectChatWorkspaceFirstPrompt(s, chat.id),
				),
			),
		),
	);
	const startsChats = useAppStore(canStartProjectlessChat);
	const [confirming, setConfirming] = useState<string | null>(null);
	const [continuing, setContinuing] = useState<string | null>(null);
	const pending = workspace.deletionPending === true;
	useEffect(() => {
		if (confirming !== null && confirming !== workspace.id) setConfirming(null);
		if (continuing !== null && continuing !== workspace.id) setContinuing(null);
	}, [confirming, continuing, workspace.id]);
	const mayDelete = useAppStore((s) =>
		selectAllows(s, "chat.delete", { workspaceId: workspace.id }),
	);
	const canContinue = useAppStore((s) => supportsChatContinuation(s.protocolVersion));
	return (
		<Segment separated testid="scope-chat-segment" className="min-w-64 max-w-[460px]">
			<DropdownMenu>
				<DropdownMenuTrigger
					data-testid="scope-workspace"
					aria-label={t("shell.location.chat.label", { name: title })}
					className={pillClass}
				>
					{running ? <RunningIcon className="size-14 text-text-muted" /> : null}
					<span
						data-testid="scope-name"
						data-title-source={label.source}
						title={label.tooltip}
						className="truncate tr-title-section"
					>
						{title}
					</span>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" data-testid="scope-chat-menu">
					<DropdownMenuLabel>{t("panels.chats.title")}</DropdownMenuLabel>
					{siblings.map((chat, index) => (
						<DropdownMenuItem
							key={chat.id}
							data-testid="scope-chat-option"
							data-active={chat.id === workspace.id || undefined}
							onSelect={() => useAppStore.getState().activateWorkspace(chat)}
						>
							<span className="flex w-14 shrink-0 justify-center">
								{chat.id === workspace.id ? <Check className="text-primary" /> : null}
							</span>
							<span className="truncate">{titles[index]}</span>
						</DropdownMenuItem>
					))}
					<DropdownMenuSeparator />
					{startsChats ? (
						<DropdownMenuItem
							data-testid="scope-chat-new"
							onSelect={() => void startProjectlessChat()}
						>
							<Plus />
							{t("panels.chats.newChat")}
						</DropdownMenuItem>
					) : null}
					<DropdownMenuItem onSelect={() => void copyText(workspace.worktreePath)}>
						<Copy />
						{t("shell.location.workspace.copyPath")}
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => revealWorkspace(workspace)}>
						<FolderOpen />
						{t("shell.location.workspace.reveal")}
					</DropdownMenuItem>
					{canContinue && !pending ? (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								data-testid="scope-chat-continue"
								onSelect={() => setContinuing(workspace.id)}
							>
								<RiShareForwardLine />
								{t("panels.chats.continueInWorkspace")}
							</DropdownMenuItem>
						</>
					) : null}
					{mayDelete ? (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								data-testid="scope-chat-delete"
								className="text-feedback-error focus:bg-feedback-error-subtle [&_svg]:text-feedback-error"
								onSelect={() => {
									if (pending) void deleteProjectlessChat(workspace.id);
									else setConfirming(workspace.id);
								}}
							>
								<Trash2 />
								{pending ? t("panels.chats.retryDelete") : t("panels.chats.delete")}
							</DropdownMenuItem>
						</>
					) : null}
				</DropdownMenuContent>
			</DropdownMenu>
			<ChatDeleteDialog
				workspaceId={confirming === workspace.id ? confirming : null}
				name={title}
				onClose={() => setConfirming(null)}
			/>
			<ContinueChatDialog
				chat={workspace}
				title={title}
				open={continuing === workspace.id}
				onOpenChange={(open) => setContinuing(open ? workspace.id : null)}
			/>
		</Segment>
	);
}
