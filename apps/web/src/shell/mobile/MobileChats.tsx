import { RiChat3Fill, RiChat3Line, RiChatNewLine } from "@remixicon/react";
import { useT } from "@thinkrail/locales/react";
import { IconButton } from "@thinkrail/ui/button";
import { cn } from "@thinkrail/ui/utils";
import type { ComponentType } from "react";
import { AttentionDot } from "../../components/AttentionDot";
import { RunningIcon } from "../../components/RunningIcon";
import { useNow } from "../../components/useNow";
import { chatDisplayName, relativeTime } from "../../lib";
import { openChatInTab, startChatInTab } from "../../panels/openChat";
import { attentionLabel } from "../../search";
import {
	type ClosedChat,
	getSessionAttention,
	type SessionAttention,
	selectAllows,
	selectChatFirstPrompt,
	selectKnownChatTitle,
	useAppStore,
} from "../../store";
import { MobileEmpty } from "./MobileScreen";
import { type MobileWorkspaceChat, mobileWorkspaceChats } from "./screens";

const NO_CHATS: readonly ClosedChat[] = [];

/** One chat in a phone list: its name, where or when, and what it waits for. */
export function MobileChatRow({
	testId,
	icon: Icon,
	title,
	subtitle,
	attention,
	current = false,
	onOpen,
}: {
	testId: string;
	icon: ComponentType<{ className?: string | undefined }>;
	title: string;
	subtitle?: string | undefined;
	attention?: SessionAttention | undefined;
	current?: boolean;
	onOpen: (() => void) | undefined;
}) {
	const t = useT();
	return (
		<li className="border-b border-border-muted">
			<button
				type="button"
				data-testid={testId}
				data-attention={attention}
				aria-current={current || undefined}
				onClick={onOpen}
				className="flex w-full items-center gap-12 px-16 py-12 text-left hover:bg-control-bg-hovered focus-visible:focus-ring-inset active:bg-control-bg-hovered"
			>
				<span aria-hidden className="flex shrink-0">
					<Icon className={cn("size-16", current ? "text-primary" : "text-text-muted")} />
				</span>
				<span className="flex min-w-0 flex-1 flex-col gap-2">
					<span
						className={cn(
							"truncate tr-title-section",
							current ? "text-primary" : "text-text-default",
						)}
					>
						{title}
					</span>
					{subtitle ? (
						<span className="truncate tr-text-metadata text-text-subtle">{subtitle}</span>
					) : null}
					{attention ? (
						<span className="truncate tr-text-metadata text-text-muted">
							{attentionLabel(t, attention)}
						</span>
					) : null}
				</span>
				{attention && attention !== "running" ? <AttentionDot /> : null}
			</button>
		</li>
	);
}

function WorkspaceChatRow({
	workspaceId,
	chat,
	current,
	onPick,
}: {
	workspaceId: string;
	chat: MobileWorkspaceChat;
	current: boolean;
	onPick: () => void;
}) {
	const t = useT();
	const now = useNow();
	const { sessionId, closedAt } = chat;
	const title = useAppStore((state) =>
		chatDisplayName(
			t,
			selectKnownChatTitle(state, workspaceId, sessionId),
			selectChatFirstPrompt(state, workspaceId, sessionId),
		),
	);
	const attention = useAppStore((state) => {
		const record = state.sessionStateByWorkspace[workspaceId]?.[sessionId];
		return record ? getSessionAttention(record.state) : null;
	});
	return (
		<MobileChatRow
			testId="mobile-chat-item"
			icon={attention === "running" ? RunningIcon : current ? RiChat3Fill : RiChat3Line}
			title={title}
			subtitle={closedAt === null ? undefined : relativeTime(t, closedAt, now)}
			attention={attention ?? undefined}
			current={current}
			onOpen={() => {
				void openChatInTab(workspaceId, sessionId);
				onPick();
			}}
		/>
	);
}

/** Every chat of the workspace: the open ones in tab order, then the rest, newest first. */
export function MobileChats({
	workspaceId,
	currentSessionId,
	onClose,
}: {
	workspaceId: string;
	currentSessionId: string | null;
	onClose: () => void;
}) {
	const t = useT();
	const document = useAppStore((state) => state.layoutDocumentsByWorkspace[workspaceId]);
	const closed = useAppStore((state) => state.closedChatsByWorkspace[workspaceId] ?? NO_CHATS);
	const chats = mobileWorkspaceChats(document, closed);
	if (chats.length === 0) return <MobileEmpty text={t("shell.mobile.noChat")} />;
	return (
		<ul data-testid="mobile-chats" className="h-full overflow-y-auto">
			{chats.map((chat) => (
				<WorkspaceChatRow
					key={chat.sessionId}
					workspaceId={workspaceId}
					chat={chat}
					current={chat.sessionId === currentSessionId}
					onPick={onClose}
				/>
			))}
		</ul>
	);
}

export function MobileNewChat({
	workspaceId,
	onStart,
}: {
	workspaceId: string;
	onStart?: (() => void) | undefined;
}) {
	const t = useT();
	const starting = useAppStore((state) => (state.chatStartsByWorkspace[workspaceId] ?? 0) > 0);
	const allowed = useAppStore((state) => selectAllows(state, "session.create", { workspaceId }));
	if (!allowed) return null;
	return (
		<IconButton
			size="l"
			icon={RiChatNewLine}
			label={t("shell.workbench.ready.newChat")}
			disabled={starting}
			data-testid="mobile-new-chat"
			onClick={() => {
				void startChatInTab(workspaceId);
				onStart?.();
			}}
		/>
	);
}
