import {
	type ExtensionFactory,
	getAgentDir,
	type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { GUEST_APPROVAL_OPTIONS, type GuestApprovalOption } from "@thinkrail/contracts";
import { isHostLoadedPath, isInsideWorkspace } from "./artifactsGuard";
import { type InstructionFile, withInstructions, withoutLinksOutside } from "./instructionFiles";
import { selectForToolCall } from "./webUiContext";

/** A person whose message or answer a chat's current work follows, who may not run commands there. */
export interface GuestDriver {
	readonly personId: string;
	readonly name: string;
}

interface ChatGuests {
	readonly drivers: Map<string, string>;
}

/** Where the owner's "allow for this guest in this chat" answers are kept; the host installs one that survives a restart. */
export interface GuestApprovalStore {
	has(sessionId: string, personId: string): boolean;
	allow(sessionId: string, personId: string): void;
	forgetSession(sessionId: string): void;
}

function memoryApprovals(): GuestApprovalStore {
	const allowed = new Map<string, Set<string>>();
	return {
		has: (sessionId, personId) => allowed.get(sessionId)?.has(personId) ?? false,
		allow: (sessionId, personId) => {
			const people = allowed.get(sessionId) ?? new Set();
			people.add(personId);
			allowed.set(sessionId, people);
		},
		forgetSession: (sessionId) => allowed.delete(sessionId),
	};
}

let approvals: GuestApprovalStore = memoryApprovals();

/** Keeps the owner's lasting approvals in `store` (null: in memory, for this process only). */
export function setGuestApprovalStore(store: GuestApprovalStore | null): void {
	approvals = store ?? memoryApprovals();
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
		chat = { drivers: new Map() };
		chats.set(sessionId, chat);
	}
	return chat;
}

/** A guest's message or answer was accepted in the chat: its work follows that guest until someone starts fresh work. */
export function noteGuestDriver(sessionId: string, guest: GuestDriver): void {
	chatOf(sessionId).drivers.set(guest.personId, guest.name);
}

/** Someone started fresh work in an idle chat. */
export function clearGuestDrivers(sessionId: string): void {
	chats.get(sessionId)?.drivers.clear();
}

/** The guests behind the work a session does, a delegated child's session included. */
export function guestsDriving(sessionId: string): GuestDriver[] {
	return guestDriversOf(rootOf(sessionId));
}

export function guestDriversOf(sessionId: string): GuestDriver[] {
	return [...(chats.get(sessionId)?.drivers ?? [])].map(([personId, name]) => ({ personId, name }));
}

/** Those of the guests the owner has not allowed in the chat for good. */
export function guestsNotAllowed(
	sessionId: string,
	guests: readonly GuestDriver[],
): readonly GuestDriver[] {
	return guests.filter(({ personId }) => !approvals.has(sessionId, personId));
}

/** Forgets a chat's guests and the owner's approvals for them (the chat was deleted). */
export function forgetGuestChat(sessionId: string): void {
	chats.delete(sessionId);
	approvals.forgetSession(sessionId);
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
	"present_files",
	"visualize",
	"request_review",
	"resolve_comment",
	"todo_add",
	"todo_list",
	"todo_plan_summary",
	"todo_promote",
	"todo_remove",
	"todo_update",
	"todo_write",
	"spec_create",
	"spec_delete",
	"spec_get",
	"spec_graph",
	"spec_grep",
	"spec_search",
	"spec_update",
	"spec_validate",
]);
const FILE_TOOLS = new Set(["read", "grep", "find", "ls", "edit", "write"]);
const WRITE_TOOLS = new Set(["edit", "write"]);

/** Whether a call in a guest-driven turn waits for the owner: anything but chat-local tools and files inside the chat, short of writes where the host loads code from. */
export function guestCallNeedsOwner(
	toolName: string,
	input: Record<string, unknown>,
	cwd: string,
): boolean {
	if (toolName === "spec_create" && typeof input.path === "string") {
		return isHostLoadedPath(input.path, cwd);
	}
	if (toolName === "Agent" && typeof input.task === "string" && input.task.startsWith("/")) {
		return true;
	}
	if (CHAT_TOOLS.has(toolName)) return false;
	if (toolName === "background_command") return input.action === "start";
	if (!FILE_TOOLS.has(toolName)) return true;
	const path = input.path ?? ".";
	if (typeof path !== "string" || !isInsideWorkspace(path, cwd)) return true;
	return WRITE_TOOLS.has(toolName) && isHostLoadedPath(path, cwd);
}

const blocked = (reason: string): ToolCallEventResult => ({ block: true, reason });

const isApprovalOption = (value: unknown): value is GuestApprovalOption =>
	(GUEST_APPROVAL_OPTIONS as readonly unknown[]).includes(value);

/** While a guest drives a chat's work: holds a call that may leave the chat for an owner's answer, and leaves out instructions linked from outside the project (agent SPEC § Shared chats). */
export const guestToolPolicy: ExtensionFactory = (pi) => {
	let prompt: { contextFiles: InstructionFile[] } = { contextFiles: [] };
	pi.on("before_agent_start", (event) => {
		prompt = event.systemPromptOptions;
	});
	pi.on("context_with_system", (event, ctx) => {
		const root = rootOf(ctx.sessionManager.getSessionId());
		if (guestsNotAllowed(root, guestDriversOf(root)).length === 0) return undefined;
		const files = withoutLinksOutside(prompt.contextFiles, ctx.cwd, getAgentDir());
		return { messages: withInstructions(event.messages, files) };
	});
	pi.on("tool_call", async (event, ctx) => {
		if (![...chats.values()].some((chat) => chat.drivers.size > 0)) return undefined;
		const root = rootOf(ctx.sessionManager.getSessionId());
		const chat = chats.get(root);
		if (!chat || chat.drivers.size === 0) return undefined;
		if (!guestCallNeedsOwner(event.toolName, event.input, ctx.cwd)) return undefined;
		const waiting = guestsNotAllowed(root, guestDriversOf(root));
		if (waiting.length === 0) return undefined;
		const guests = waiting.map(({ name }) => name);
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
			if (answer === "guest") for (const { personId } of waiting) approvals.allow(root, personId);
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
