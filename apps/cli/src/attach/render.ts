import { type SelectItem, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
	type AssistantMessage,
	compareProjectRank,
	isControlMessage,
	type TranscriptMessage,
} from "@thinkrail/contracts";
import { cleanLine, cleanLines } from "./clean";
import {
	ASK_USER_QUESTION_TOOL,
	type AttachState,
	attachedSessionId,
	attachedState,
	attachedVerb,
	type ChatStatus,
	chatEntries,
	chatStatus,
	chatTitle,
	currentQuestion,
	type QuestionFlow,
	rollupStatus,
	sendNoticesOf,
	type Transcript,
} from "./model";

const sgr = (open: number, close: number) => (text: string) => `\x1b[${open}m${text}\x1b[${close}m`;
export const style = {
	bold: sgr(1, 22),
	dim: sgr(2, 22),
	red: sgr(31, 39),
	green: sgr(32, 39),
	yellow: sgr(33, 39),
	cyan: sgr(36, 39),
};

export const NEW_CHAT = "\0new-chat";
export const OTHER = "\0other";
export const DONE = "\0done";

const STATUS_STYLE: Record<ChatStatus, (text: string) => string> = {
	"needs input": style.yellow,
	working: style.cyan,
	failed: style.red,
	interrupted: style.yellow,
	done: style.dim,
};

export function statusBadge(status: ChatStatus | null, unread = false): string {
	if (!status) return "";
	const label = unread && status === "done" ? "done · unread" : status;
	return STATUS_STYLE[status](`● ${label}`);
}

export function projectItems(state: AttachState): SelectItem[] {
	const records = [...state.states.values()];
	return [...state.projects].sort(compareProjectRank).map((project) => ({
		value: project.id,
		label: cleanLine(project.name),
		description: statusBadge(
			rollupStatus(
				records
					.filter((record) => record.projectId === project.id)
					.map((record) => chatStatus(record.state)),
			),
		),
	}));
}

export function workspaceItems(state: AttachState): SelectItem[] {
	const records = [...state.states.values()];
	return state.workspaces.map((workspace) => {
		const status = rollupStatus(
			records
				.filter((record) => record.workspaceId === workspace.id)
				.map((record) => chatStatus(record.state)),
		);
		const branch = workspace.branch ? style.dim(cleanLine(workspace.branch)) : "";
		return {
			value: workspace.id,
			label: cleanLine(workspace.name),
			description: [statusBadge(status), branch].filter(Boolean).join("  "),
		};
	});
}

export function chatItems(state: AttachState): SelectItem[] {
	return [
		{ value: NEW_CHAT, label: style.dim("+ New chat") },
		...chatEntries(state.chats, state.states).map((chat) => ({
			value: chat.sessionId,
			label: cleanLine(chat.title),
			description: [
				statusBadge(chat.status, chat.unread),
				state.sendNotices.has(chat.sessionId) ? style.red("message failed") : "",
			]
				.filter(Boolean)
				.join("  "),
		})),
	];
}

function wrap(lines: readonly string[], width: number, prefix = ""): string[] {
	const inner = Math.max(1, width - prefix.length);
	return lines.flatMap((line) =>
		line === "" ? [""] : wrapTextWithAnsi(line, inner).map((part) => `${prefix}${part}`),
	);
}

function textOf(content: string | readonly { type: string; text?: string }[]): string {
	if (typeof content === "string") return content;
	return content
		.flatMap((block) =>
			block.type === "text" && typeof block.text === "string"
				? [block.text]
				: block.type === "image"
					? ["[image]"]
					: [],
		)
		.join("\n");
}

function assistantLines(message: AssistantMessage, width: number): string[] {
	const lines: string[] = [];
	for (const block of message.content) {
		if (block.type === "text" && block.text.trim())
			lines.push(...wrap(cleanLines(block.text), width));
		else if (block.type === "toolCall") {
			const label =
				block.name === ASK_USER_QUESTION_TOOL
					? "? asked you a question"
					: `⚙ ${cleanLine(block.name)}`;
			lines.push(truncateToWidth(style.dim(`  ${label}`), width));
		}
	}
	if (message.stopReason === "error" && message.errorMessage) {
		lines.push(...wrap(cleanLines(message.errorMessage), width).map((line) => style.red(line)));
	}
	return lines;
}

function messageLines(message: TranscriptMessage, width: number): string[] {
	switch (message.role) {
		case "user": {
			const text = textOf(message.content);
			if (isControlMessage(text)) return [];
			return wrap(cleanLines(text), width, "› ").map((line) => style.bold(line));
		}
		case "assistant":
			return assistantLines(message, width);
		case "toolResult":
			return message.isError
				? [truncateToWidth(style.red(`  ✗ ${cleanLine(message.toolName)} failed`), width)]
				: [];
		case "custom":
			return message.display
				? wrap(cleanLines(textOf(message.content)), width).map((line) => style.dim(line))
				: [];
		case "compactionSummary":
			return [truncateToWidth(style.dim("— earlier messages were compacted —"), width)];
		default:
			return [];
	}
}

/** The attached chat as terminal lines: each message, then the reply being streamed. */
export function transcriptLines(transcript: Transcript, width: number): string[] {
	const blocks = transcript.messages
		.map((message) => messageLines(message, width))
		.filter((block) => block.length > 0);
	if (transcript.streaming) {
		const streaming = assistantLines(transcript.streaming, width);
		blocks.push(streaming.length > 0 ? streaming : [style.dim("…")]);
	}
	return blocks.flatMap((block, index) => (index === 0 ? block : ["", ...block]));
}

/** Says under the transcript that its last answer was cut off, else nothing. */
export function interruptedLines(state: AttachState, width: number): string[] {
	if (!state.hydrated || chatStatus(attachedState(state)) !== "interrupted") return [];
	return [
		"",
		...wrap(["The last answer was interrupted: it is not complete."], width).map(style.yellow),
	];
}

export function questionLines(flow: QuestionFlow, width: number): string[] {
	const question = currentQuestion(flow);
	if (flow.sent || !question) return [truncateToWidth(style.dim("Answer sent."), width)];
	const total = flow.pending.questions.length;
	const counter = total > 1 ? ` ${flow.index + 1}/${total}` : "";
	const header = question.header ? ` · ${cleanLine(question.header)}` : "";
	const hint = flow.typing
		? "Type your answer below and press Enter (Esc: back to the options)."
		: question.multiSelect
			? "Enter ticks an option; choose Done when finished."
			: "Choose an option, or Other to type your own answer.";
	return [
		style.yellow(style.bold(truncateToWidth(`? Question${counter}${header}`, width))),
		...wrap(cleanLines(question.question), width),
		style.dim(truncateToWidth(hint, width)),
	];
}

export function questionItems(flow: QuestionFlow): SelectItem[] {
	const question = currentQuestion(flow);
	if (!question || flow.sent) return [];
	return [
		...question.options.map((option, index) => ({
			value: String(index),
			label: `${question.multiSelect ? (flow.ticked.includes(index) ? "[x] " : "[ ] ") : ""}${cleanLine(option.label)}`,
			description: cleanLine(option.description),
		})),
		{ value: OTHER, label: "Other…", description: "type your own answer" },
		...(question.multiSelect ? [{ value: DONE, label: "Done" }] : []),
	];
}

function crumbs(state: AttachState): string[] {
	const { screen } = state;
	const parts = [state.host];
	if (screen.kind !== "projects") parts.push(screen.project.name);
	if (screen.kind === "chats" || screen.kind === "chat") parts.push(screen.workspace.name);
	if (screen.kind === "chat") {
		const record = state.states.get(screen.sessionId);
		const summary = state.chats.find((chat) => chat.sessionId === screen.sessionId);
		parts.push(chatTitle(record, summary));
	}
	return parts.map((part) => cleanLine(part));
}

export function headerLines(state: AttachState, width: number): string[] {
	const connection =
		state.connection === "open"
			? ""
			: state.connection === "connecting"
				? style.yellow(" · connecting…")
				: style.red(" · disconnected");
	const status =
		state.screen.kind === "chat" ? `  ${statusBadge(chatStatus(attachedState(state)))}` : "";
	return [
		truncateToWidth(`${style.bold(crumbs(state).join(" › "))}${status}${connection}`, width),
		...(state.notice && state.screen.kind !== "chat"
			? [truncateToWidth(style.red(cleanLine(state.notice)), width)]
			: []),
	];
}

/** The keys, and in a chat, whose header scrolls away, first what went wrong. */
export function footerLines(state: AttachState, width: number): string[] {
	const hints =
		state.screen.kind === "chat"
			? state.hydrated
				? `Enter: ${state.flow && !state.flow.sent ? "answer" : attachedVerb(state)} · Esc: chats · Ctrl+C: detach`
				: "Reading the chat… · Esc: chats · Ctrl+C: detach"
			: state.screen.kind === "projects"
				? "Enter: open · Ctrl+C: detach"
				: "Enter: open · Esc: back · Ctrl+C: detach";
	const inChat = state.screen.kind === "chat";
	const sessionId = attachedSessionId(state);
	const sendNotices = sessionId ? sendNoticesOf(state, sessionId).map(({ text }) => text) : [];
	const notices = new Set([...sendNotices, ...(state.notice ? [state.notice] : [])]);
	return [
		...(inChat ? [...notices].flatMap((text) => wrap(cleanLines(text), width).map(style.red)) : []),
		...(inChat && state.connection !== "open"
			? [truncateToWidth(style.yellow("Not connected: what you send waits for the host."), width)]
			: []),
		truncateToWidth(style.dim(hints), width),
	];
}
