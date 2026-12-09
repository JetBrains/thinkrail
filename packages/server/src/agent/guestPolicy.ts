import type { ExtensionFactory, ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import { GUEST_APPROVAL_OPTIONS, type GuestApprovalOption } from "@thinkrail/contracts";
import { isInsideWorkspace } from "./artifactsGuard";
import { selectForToolCall } from "./webUiContext";

/** A person whose message or answer a chat's current work follows, who may not run commands there. */
export interface GuestDriver {
	readonly personId: string;
	readonly name: string;
}

interface ChatGuests {
	readonly drivers: Map<string, string>;
	readonly allowed: Set<string>;
}

const chats = new Map<string, ChatGuests>();
const ownerApproved = new Set<string>();
const OWNER_APPROVED_LIMIT = 256;

let rootOf: (sessionId: string) => string = (sessionId) => sessionId;

/** How a delegated child's session finds the chat it works for; children's calls follow that chat's guests. */
export function setGuestRootResolver(resolver: ((sessionId: string) => string) | null): void {
	rootOf = resolver ?? ((sessionId) => sessionId);
}

function chatOf(sessionId: string): ChatGuests {
	let chat = chats.get(sessionId);
	if (!chat) {
		chat = { drivers: new Map(), allowed: new Set() };
		chats.set(sessionId, chat);
	}
	return chat;
}

/** A guest's message or answer was accepted in the chat: its work follows that guest until the chat is idle. */
export function noteGuestDriver(sessionId: string, guest: GuestDriver): void {
	chatOf(sessionId).drivers.set(guest.personId, guest.name);
}

/** The chat went idle, or someone who may run commands started fresh work in an idle chat. */
export function clearGuestDrivers(sessionId: string): void {
	chats.get(sessionId)?.drivers.clear();
}

export function guestDriversOf(sessionId: string): GuestDriver[] {
	return [...(chats.get(sessionId)?.drivers ?? [])].map(([personId, name]) => ({ personId, name }));
}

/** Forgets a chat's guests and the owner's approvals for them (the chat closed or was deleted). */
export function forgetGuestChat(sessionId: string): void {
	chats.delete(sessionId);
}

/** Whether the owner approved this exact call for a guest, so a later confirmation of the same call is not asked again. */
export function ownerApprovedCall(toolCallId: string): boolean {
	return ownerApproved.has(toolCallId);
}

function rememberApproval(toolCallId: string): void {
	ownerApproved.add(toolCallId);
	if (ownerApproved.size <= OWNER_APPROVED_LIMIT) return;
	const oldest = ownerApproved.values().next().value;
	if (oldest !== undefined) ownerApproved.delete(oldest);
}

const CHAT_TOOLS = new Set([
	"ask_user_question",
	"set_title",
	"suggest_next_steps",
	"Agent",
	"get_subagent_result",
	"skill_search",
	"workspace_status",
	"present_files",
	"visualize",
	"request_review",
	"resolve_comment",
]);
const CHAT_TOOL_PREFIXES = ["todo_", "spec_"];
const FILE_TOOLS = new Set(["read", "grep", "find", "ls", "edit", "write"]);

/**
 * Whether a tool call in a guest-driven turn must wait for the owner. Only what stays inside the chat runs
 * without asking: file tools on paths inside the session's folder, and ThinkRail's chat-local tools; every
 * other tool (shell commands, background commands, MCP, web, host tools, installed extensions) asks.
 */
export function guestCallNeedsOwner(
	toolName: string,
	input: Record<string, unknown>,
	cwd: string,
): boolean {
	if (
		CHAT_TOOLS.has(toolName) ||
		CHAT_TOOL_PREFIXES.some((prefix) => toolName.startsWith(prefix))
	) {
		return false;
	}
	if (toolName === "background_command") return input.action === "start";
	if (!FILE_TOOLS.has(toolName)) return true;
	const path = input.path ?? ".";
	return typeof path !== "string" || !isInsideWorkspace(path, cwd);
}

const blocked = (reason: string): ToolCallEventResult => ({ block: true, reason });

const isApprovalOption = (value: unknown): value is GuestApprovalOption =>
	(GUEST_APPROVAL_OPTIONS as readonly unknown[]).includes(value);

/**
 * The guest tool policy: while a chat's work follows a guest's message, a call that leaves the chat waits
 * for an owner's answer (once, or for these guests in this chat). The question goes to the chat the call
 * works for — a delegated child's parent — and only connections with host admin see or answer it.
 */
export const guestToolPolicy: ExtensionFactory = (pi) => {
	pi.on("tool_call", async (event, ctx) => {
		if (![...chats.values()].some((chat) => chat.drivers.size > 0)) return undefined;
		const root = rootOf(ctx.sessionManager.getSessionId());
		const chat = chats.get(root);
		if (!chat || chat.drivers.size === 0) return undefined;
		if (!guestCallNeedsOwner(event.toolName, event.input, ctx.cwd)) return undefined;
		const waiting = [...chat.drivers].filter(([personId]) => !chat.allowed.has(personId));
		if (waiting.length === 0) return undefined;
		const guests = waiting.map(([, name]) => name);
		const answer = await selectForToolCall(
			root,
			{
				toolCallId: event.toolCallId,
				toolInput: event.input,
				answerAccess: "admin",
				guestApproval: { guests, tool: event.toolName },
			},
			`Allow ${event.toolName} for ${guests.join(", ")}'s request?`,
			[...GUEST_APPROVAL_OPTIONS],
			ctx.signal ? { signal: ctx.signal } : undefined,
		);
		if (isApprovalOption(answer) && answer !== "deny") {
			if (answer === "guest") for (const [personId] of waiting) chat.allowed.add(personId);
			rememberApproval(event.toolCallId);
			return undefined;
		}
		return blocked(
			answer === "deny"
				? "The host's owner did not allow this call for a guest's request."
				: "This call needs the host owner's approval for a guest's request, and it was not given.",
		);
	});
};
