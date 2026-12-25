import type { ChatRequest, ClosedChat } from "../../store";
import { collectCenterGroups, type LayoutCenterTab, type WorkspaceLayoutDocument } from "../layout";

export type MobileTab = "projects" | "inbox";
export type MobileTabPress = MobileTab | "settings";
export type MobileTool = "chats" | "files" | "terminal" | "plan" | "resources";
export type MobileChatTab = Extract<LayoutCenterTab, { kind: "chat" }>;

export interface MobileToolState {
	readonly workspaceId: string;
	readonly tool: MobileTool;
	/** The chat the tool stands over, or null when the workspace showed none. */
	readonly sessionId: string | null;
	/** That chat is only requested: when the request ends, nobody picked the chat that shows instead. */
	readonly overRequest: boolean;
}

export type MobileScreen =
	| { readonly kind: "projects" }
	| { readonly kind: "inbox" }
	| { readonly kind: "creation"; readonly creationId: string }
	| {
			readonly kind: "chat";
			readonly workspaceId: string;
			readonly chat: MobileChatTab | null;
			/** The chat asked for, which owns the screen until it is the selected tab. */
			readonly request: ChatRequest | null;
	  }
	| { readonly kind: "resource"; readonly workspaceId: string; readonly tab: LayoutCenterTab }
	| { readonly kind: "tool"; readonly workspaceId: string; readonly tool: MobileTool };

export interface MobileStackInput {
	readonly tab: MobileTab;
	readonly creationId: string | null;
	readonly workspaceId: string | null;
	readonly chat: MobileChatTab | null;
	readonly request: ChatRequest | null;
	readonly centerTab: LayoutCenterTab | null;
	readonly tool: MobileToolState | null;
}

/** The screens a phone shows, root first: the tab's root, the active workspace's chat, an open tool, then the selected non-chat resource. A requested chat stands in for the workspace's chat and resource. */
export function mobileStack(input: MobileStackInput): readonly MobileScreen[] {
	const root: MobileScreen = input.tab === "inbox" ? { kind: "inbox" } : { kind: "projects" };
	const { workspaceId } = input;
	if (workspaceId === null) {
		return input.creationId === null
			? [root]
			: [root, { kind: "creation", creationId: input.creationId }];
	}
	const { request } = input;
	const chat = request ? null : input.chat;
	const stack: MobileScreen[] = [root, { kind: "chat", workspaceId, chat, request }];
	if (input.tool?.workspaceId === workspaceId) {
		stack.push({ kind: "tool", workspaceId, tool: input.tool.tool });
	}
	if (!request && input.centerTab && input.centerTab.kind !== "chat") {
		stack.push({ kind: "resource", workspaceId, tab: input.centerTab });
	}
	return stack;
}

/** The open tool now that `sessionId` is the chat under it: a request, or another chat taking the place of one still open, closes it. */
export function mobileToolOver(
	tool: MobileToolState | null,
	workspaceId: string,
	sessionId: string | null,
	requested: boolean,
	document: WorkspaceLayoutDocument | undefined,
): MobileToolState | null {
	if (tool?.workspaceId !== workspaceId) return tool;
	const covered = tool.sessionId;
	if (covered === sessionId && tool.overRequest === requested) return tool;
	const stillOpen = placedChats(document).some((chat) => chat.sessionId === covered);
	const picked = requested || (sessionId !== null && stillOpen && !tool.overRequest);
	if (covered !== null && covered !== sessionId && picked) return null;
	return { ...tool, sessionId, overRequest: requested };
}

/** The chat whose live events the top screen draws, or null when it draws none. */
export function mobileShownSession(stack: readonly MobileScreen[]): string | null {
	const top = stack.at(-1);
	const under = stack.find((screen) => screen.kind === "chat")?.chat?.sessionId ?? null;
	switch (top?.kind) {
		case "chat":
			return under;
		case "tool":
			return top.tool === "plan" || top.tool === "resources" ? under : null;
		case "resource":
			if (top.tab.kind === "document") return top.tab.sourceId;
			return top.tab.kind === "resource" ? top.tab.sessionId : null;
		default:
			return null;
	}
}

export type MobileBack =
	| { readonly kind: "close-tool" }
	| { readonly kind: "show-chat"; readonly tabId: string }
	| { readonly kind: "close-tab"; readonly tabId: string }
	| { readonly kind: "leave-workspace"; readonly workspaceId: string }
	| { readonly kind: "leave-creation"; readonly creationId: string };

/** What going back from the top screen does, or `null` on a tab's root. */
export function mobileBack(stack: readonly MobileScreen[]): MobileBack | null {
	const top = stack.at(-1);
	switch (top?.kind) {
		case "tool":
			return { kind: "close-tool" };
		case "resource": {
			const chat = stack.find((screen) => screen.kind === "chat")?.chat;
			if (chat) return { kind: "show-chat", tabId: chat.id };
			return top.tab.kind === "terminal"
				? { kind: "leave-workspace", workspaceId: top.workspaceId }
				: { kind: "close-tab", tabId: top.tab.id };
		}
		case "chat":
			return { kind: "leave-workspace", workspaceId: top.workspaceId };
		case "creation":
			return { kind: "leave-creation", creationId: top.creationId };
		default:
			return null;
	}
}

/** A tab press: Settings opens over everything; Projects or Inbox shows that root and leaves whatever is open above it. */
export function mobileTabPress(
	pressed: MobileTabPress,
	open: Pick<MobileStackInput, "workspaceId" | "creationId">,
): { readonly tab: MobileTab | null; readonly leave: MobileBack | null } {
	if (pressed === "settings") return { tab: null, leave: null };
	const leave: MobileBack | null =
		open.workspaceId !== null
			? { kind: "leave-workspace", workspaceId: open.workspaceId }
			: open.creationId !== null
				? { kind: "leave-creation", creationId: open.creationId }
				: null;
	return { tab: pressed, leave };
}

function placedChats(document: WorkspaceLayoutDocument | undefined): readonly MobileChatTab[] {
	if (!document) return [];
	return collectCenterGroups(document.center)
		.flatMap((group) => group.tabs)
		.filter((tab): tab is MobileChatTab => tab.kind === "chat");
}

export interface MobileWorkspaceChat {
	readonly sessionId: string;
	/** When a chat without a tab was last open, or null while it has one. */
	readonly closedAt: number | null;
}

/** Every chat a workspace holds: the placed ones in tab order, then the closed ones as history lists them. */
export function mobileWorkspaceChats(
	document: WorkspaceLayoutDocument | undefined,
	closed: readonly ClosedChat[],
): readonly MobileWorkspaceChat[] {
	const placed = new Set(placedChats(document).map((tab) => tab.sessionId));
	return [
		...[...placed].map((sessionId) => ({ sessionId, closedAt: null })),
		...closed
			.filter((chat) => !placed.has(chat.sessionId))
			.map(({ sessionId, closedAt }) => ({ sessionId, closedAt })),
	];
}

/** The chat a workspace's chat screen shows: the selected center tab when it is a chat, else the preferred session's placed tab, else the first placed chat. */
export function mobileChatTab(
	document: WorkspaceLayoutDocument | undefined,
	centerTab: LayoutCenterTab | null,
	preferredSessionId: string | null,
): MobileChatTab | null {
	if (centerTab?.kind === "chat") return centerTab;
	const chats = placedChats(document);
	return chats.find((tab) => tab.sessionId === preferredSessionId) ?? chats[0] ?? null;
}

export interface TouchPoint {
	readonly x: number;
	readonly y: number;
}

export const EDGE_SWIPE_START = 24;
export const EDGE_SWIPE_DISTANCE = 64;

/** A swipe that starts at the left edge and travels mostly right goes back, like iOS's edge gesture. */
export function isEdgeSwipeBack(start: TouchPoint, end: TouchPoint): boolean {
	const dx = end.x - start.x;
	const dy = Math.abs(end.y - start.y);
	return start.x <= EDGE_SWIPE_START && dx >= EDGE_SWIPE_DISTANCE && dy * 2 <= dx;
}
