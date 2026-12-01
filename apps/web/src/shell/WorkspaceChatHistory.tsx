import {
	RiHistoryLine as History,
	RiLoader4Line as Loader2,
	RiPencilLine as Pencil,
	RiArrowGoBackLine as RotateCcw,
	RiDeleteBin6Line as Trash2,
} from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { IconButton, withIconClass } from "@thinkrail/ui/button";
import { isImeComposing } from "@thinkrail/ui/keyboard";
import { menuItemClass } from "@thinkrail/ui/menu-styles";
import { Popover, PopoverContent, PopoverTrigger } from "@thinkrail/ui/popover";
import { IconTooltip } from "@thinkrail/ui/tooltip";
import { cn } from "@thinkrail/ui/utils";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { badgedName, CountBadge } from "../components/CountBadge";
import { useNow } from "../components/useNow";
import { type ChatAction, chatLabel, relativeTime } from "../lib";
import { openChatInTab } from "../panels/openChat";
import {
	type ClosedChat,
	selectChatFirstPrompt,
	selectChatPersisted,
	selectWorkspaceById,
	toast,
	useAppStore,
} from "../store";
import { errorText, getTransport } from "../transport";
import { useBadgedChatActions } from "./extensionBadges";
import { useChatActions } from "./extensionEntryPoints";

const StartingIcon = withIconClass(Loader2, "animate-spin motion-reduce:animate-none");

export function WorkspaceChatHistory({
	workspaceId,
	targetGroupId,
	onRenameChat,
}: {
	workspaceId: string;
	targetGroupId: string;
	onRenameChat?: (sessionId: string, titleInput: string, currentTitle: string) => void;
}) {
	const t = useT();
	const closed = useAppStore((state) => state.closedChatsByWorkspace[workspaceId] ?? EMPTY_CHATS);
	const chatStarting = useAppStore((state) => (state.chatStartsByWorkspace[workspaceId] ?? 0) > 0);
	const actions = useChatActions();
	const chatActions = useBadgedChatActions(workspaceId, actions);
	const [open, setOpen] = useState(false);
	const headingId = useId();
	if (closed.length === 0) return null;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<IconButton
					variant="ghost"
					size="m"
					icon={chatStarting ? StartingIcon : History}
					label={t("shell.chatHistory.reopen")}
					tooltip={t("shell.chatHistory.view")}
					wrapTrigger
					data-testid="chat-history"
					className="shrink-0 self-center"
				/>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				data-testid="chat-history-popover"
				aria-labelledby={headingId}
				onEscapeKeyDown={(event) => {
					if (
						globalThis.document.activeElement?.getAttribute("data-testid") ===
						"closed-chat-name-input"
					) {
						event.preventDefault();
					}
				}}
				className="max-h-[min(60vh,var(--radix-popover-content-available-height))] min-w-[16rem] overflow-y-auto p-4"
			>
				<div id={headingId} className="px-8 py-4 tr-text-eyebrow text-text-muted">
					{t("shell.chatHistory.recentlyClosed")}
				</div>
				{closed.map((chat) => (
					<ClosedChatRow
						key={chat.sessionId}
						chat={chat}
						workspaceId={workspaceId}
						targetGroupId={targetGroupId}
						chatActions={chatActions}
						onDismiss={() => setOpen(false)}
						{...(onRenameChat ? { onRenameChat } : {})}
					/>
				))}
			</PopoverContent>
		</Popover>
	);
}

function ClosedChatRow({
	chat,
	workspaceId,
	targetGroupId,
	chatActions,
	onDismiss,
	onRenameChat,
}: {
	chat: ClosedChat;
	workspaceId: string;
	targetGroupId: string;
	chatActions: readonly ChatAction[];
	onDismiss: () => void;
	onRenameChat?: (sessionId: string, titleInput: string, currentTitle: string) => void;
}) {
	const t = useT();
	const now = useNow();
	const firstPrompt = useAppStore((state) =>
		selectChatFirstPrompt(state, workspaceId, chat.sessionId),
	);
	const label = chatLabel(t, chat.title, firstPrompt);
	const projectless = useAppStore(
		(state) => selectWorkspaceById(state, workspaceId)?.kind === "chat",
	);
	const persisted = useAppStore((state) => selectChatPersisted(state, workspaceId, chat.sessionId));
	const inputRef = useRef<HTMLInputElement>(null);
	const reopenButtonRef = useRef<HTMLButtonElement>(null);
	const editStartTitleRef = useRef(chat.title);
	const cancelNextBlurRef = useRef(false);
	const restoreRowFocusRef = useRef(false);
	const [editing, setEditing] = useState(false);

	useEffect(() => {
		if (!editing) return;
		const frame = requestAnimationFrame(() => {
			inputRef.current?.focus();
			inputRef.current?.select();
		});
		return () => cancelAnimationFrame(frame);
	}, [editing]);

	const closeNameEditor = () => {
		setEditing(false);
		if (!restoreRowFocusRef.current) return;
		restoreRowFocusRef.current = false;
		requestAnimationFrame(() => reopenButtonRef.current?.focus());
	};

	const commitRename = () => {
		if (cancelNextBlurRef.current) {
			cancelNextBlurRef.current = false;
			closeNameEditor();
			return;
		}
		const titleInput = inputRef.current?.value ?? "";
		closeNameEditor();
		onRenameChat?.(chat.sessionId, titleInput, editStartTitleRef.current);
	};

	const onNameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		event.stopPropagation();
		if (isImeComposing(event.nativeEvent)) return;
		if (event.key === "Enter") {
			event.preventDefault();
			restoreRowFocusRef.current = true;
			inputRef.current?.blur();
			return;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			restoreRowFocusRef.current = true;
			cancelNextBlurRef.current = true;
			inputRef.current?.blur();
		}
	};

	return (
		<div
			data-testid="closed-chat-row"
			data-session-id={chat.sessionId}
			className="flex items-center"
		>
			{editing ? (
				<div className="flex min-w-0 flex-1 items-center px-8 py-4">
					<input
						ref={inputRef}
						data-testid="closed-chat-name-input"
						type="text"
						spellCheck={false}
						aria-label={t("shell.chatHistory.chatName")}
						defaultValue={chat.title}
						onKeyDown={onNameKeyDown}
						onBlur={commitRename}
						className="min-w-0 flex-1 border-0 bg-transparent p-0 tr-text-ui text-text-default focus-visible:focus-ring"
					/>
				</div>
			) : (
				<button
					ref={reopenButtonRef}
					type="button"
					data-testid="closed-chat-item"
					data-session-id={chat.sessionId}
					onClick={() => {
						onDismiss();
						const store = useAppStore.getState();
						const navigation = store.beginCenterNavigation(workspaceId, targetGroupId);
						void openChatInTab(workspaceId, chat.sessionId, navigation);
					}}
					className={cn(menuItemClass, "min-w-0 flex-1")}
				>
					<span
						className="flex-1 truncate text-left"
						data-title-source={label.source}
						title={label.tooltip}
					>
						{label.text}
					</span>
					<span className="shrink-0 tr-text-metadata text-text-muted">
						{relativeTime(t, chat.closedAt, now)}
					</span>
					<RotateCcw className="size-14 shrink-0 text-text-muted" />
				</button>
			)}
			{persisted && !editing
				? chatActions.map((action) => (
						<span key={action.id} className="relative flex shrink-0">
							<IconButton
								variant="ghost"
								size="m"
								icon={action.icon}
								label={badgedName(
									t,
									t("shell.chatHistory.actionNamed", {
										action: action.menuLabel,
										title: label.text,
									}),
									action.badge,
								)}
								tooltip={badgedName(t, action.menuLabel, action.badge)}
								data-testid="closed-chat-action"
								data-action={action.id}
								onClick={() => {
									onDismiss();
									action.run({ workspaceId, sessionId: chat.sessionId });
								}}
							/>
							{action.badge ? (
								<span className="pointer-events-none absolute -top-2 -right-2 flex rounded-full bg-container-elevated-bg">
									<CountBadge badge={action.badge} testId="closed-chat-action-badge" />
								</span>
							) : null}
						</span>
					))
				: null}
			{onRenameChat ? (
				editing ? (
					<span aria-hidden className="w-24 shrink-0" />
				) : (
					<IconButton
						variant="ghost"
						size="m"
						icon={Pencil}
						label={t("shell.chatHistory.renameNamed", { title: label.text })}
						tooltip={t("shell.chatHistory.renameChat")}
						data-testid="closed-chat-rename"
						onClick={() => {
							editStartTitleRef.current = chat.title;
							cancelNextBlurRef.current = false;
							restoreRowFocusRef.current = false;
							setEditing(true);
						}}
						className="shrink-0"
					/>
				)
			) : null}
			{projectless ? null : (
				<IconTooltip label={t("shell.chatHistory.trashChat")}>
					<button
						type="button"
						data-testid="closed-chat-delete"
						aria-label={t("shell.chatHistory.trashNamed", { title: label.text })}
						onClick={() => {
							onDismiss();
							void getTransport()
								.request("session.delete", { workspaceId, sessionId: chat.sessionId })
								.then(() => useAppStore.getState().deleteChat(workspaceId, chat.sessionId))
								.catch((error) => {
									const state = useAppStore.getState();
									if (
										!state.removedWorkspaceIds[workspaceId] &&
										!state.deletedSessionsByWorkspace[workspaceId]?.[chat.sessionId]
									) {
										toast.error(errorText(error), t("shell.chatHistory.deleteFailed"));
									}
								});
						}}
						className={cn(menuItemClass, "shrink-0 px-4 text-text-muted focus:text-feedback-error")}
					>
						<Trash2 className="size-14" />
					</button>
				</IconTooltip>
			)}
		</div>
	);
}

const EMPTY_CHATS: ClosedChat[] = [];
