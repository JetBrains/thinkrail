import { describe, expect, test } from "bun:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type {
	AssistantMessage,
	SessionState,
	SessionStateRecord,
	SessionSummary,
	TranscriptMessage,
} from "@thinkrail/contracts";
import { type AttachState, initialState, startFlow, toggleTick } from "./model";
import {
	chatItems,
	footerLines,
	headerLines,
	interruptedLines,
	NEW_CHAT,
	OTHER,
	projectItems,
	questionItems,
	questionLines,
	transcriptLines,
	workspaceItems,
} from "./render";

const plain = (lines: readonly string[]): string[] => lines.map(stripTerminalSequences);

const idle: SessionState = {
	execution: "idle",
	runId: null,
	needsInput: null,
	completion: null,
	completionUnread: false,
	queuedCount: 0,
	backgroundWork: false,
};

const assistant = (content: AssistantMessage["content"], extra: Partial<AssistantMessage> = {}) =>
	({ role: "assistant", content, stopReason: "stop", ...extra }) as AssistantMessage;

const project = { id: "p", name: "repo", path: "/r", slug: "repo", lastOpened: 1 };
const workspace = {
	id: "w",
	projectId: "p",
	name: "fix-login",
	branch: "fix/login",
	baseBranch: "main",
	worktreePath: "/r",
};
const record = (sessionId: string, state: SessionState, title?: string): SessionStateRecord => ({
	sessionId,
	workspaceId: "w",
	projectId: "p",
	state,
	...(title ? { title } : {}),
});

function summary(sessionId: string, extra: Partial<SessionSummary>): SessionSummary {
	return {
		sessionId,
		workspaceId: "w",
		title: "",
		model: null,
		thinkingLevel: "off",
		isStreaming: false,
		messageCount: 0,
		updatedAt: 0,
		live: true,
		...extra,
	};
}

const listed: AttachState = {
	...initialState("box"),
	connection: "open",
	projects: [project, { ...project, id: "q", name: "other", rank: 9 }],
	workspaces: [workspace],
	chats: [
		summary("s1", { title: "Login bug", updatedAt: 2 }),
		summary("s2", { firstPrompt: "add tests", updatedAt: 1 }),
	],
	states: new Map([
		["s1", record("s1", { ...idle, execution: "running" }, "Login bug")],
		[
			"s2",
			record("s2", {
				...idle,
				needsInput: { interactionId: "i", kind: "tool-response", toolCallId: "c" },
			}),
		],
	]),
};

describe("lists", () => {
	test("projects in rank order, each with its most urgent chat", () => {
		expect(
			projectItems(listed).map((item) => [
				item.value,
				item.label,
				stripTerminalSequences(item.description ?? ""),
			]),
		).toEqual([
			["q", "other", ""],
			["p", "repo", "● needs input"],
		]);
	});

	test("workspaces with their state and branch", () => {
		expect(plain([workspaceItems(listed)[0]?.description ?? ""])).toEqual([
			"● needs input  fix/login",
		]);
	});

	test("chats newest first after New chat, each with its state", () => {
		expect(
			chatItems(listed).map((item) => [
				item.value,
				stripTerminalSequences(item.label),
				stripTerminalSequences(item.description ?? ""),
			]),
		).toEqual([
			[NEW_CHAT, "+ New chat", ""],
			["s1", "Login bug", "● working"],
			["s2", "add tests", "● needs input"],
		]);
	});

	test("host names never carry terminal control sequences", () => {
		const evil = "evil\x1b]0;pwned\x07";
		const hostile: AttachState = {
			...listed,
			host: evil,
			notice: evil,
			projects: [{ ...project, name: evil }],
			workspaces: [{ ...workspace, name: evil, branch: evil }],
			chats: [summary("s3", { title: evil })],
			screen: { kind: "chats", project: { ...project, name: evil }, workspace },
		};
		const drawn = [
			...[projectItems, workspaceItems, chatItems]
				.flatMap((items) => items(hostile))
				.flatMap((item) => [item.label, item.description ?? ""]),
			...headerLines(hostile, 200),
			...footerLines(hostile, 200),
			...transcriptLines(
				{
					messages: [
						{ role: "user", content: evil, timestamp: 1 },
						assistant([
							{ type: "text", text: evil },
							{ type: "toolCall", id: "c", name: evil, arguments: {} },
						]),
						assistant([], { stopReason: "error", errorMessage: evil }),
					],
					streaming: null,
				},
				200,
			),
		].join("\n");
		expect(drawn.match(/evil/g)).toHaveLength(11);
		expect(drawn).not.toContain("\x1b]");
		expect(drawn).not.toContain("\x07");
	});
});

describe("transcript", () => {
	test("user prompts, assistant text and tool calls, wrapped to the width", () => {
		const messages = [
			{ role: "user", content: "please fix the login bug", timestamp: 1 },
			assistant([
				{ type: "thinking", thinking: "hidden" },
				{ type: "text", text: "Looking at the login handler now, then I will run the tests." },
				{ type: "toolCall", id: "t", name: "bash", arguments: {} },
			]),
			{ role: "toolResult", toolCallId: "t", toolName: "bash", content: [], isError: true },
		] as TranscriptMessage[];
		const lines = plain(transcriptLines({ messages, streaming: null }, 30));
		expect(lines).toEqual([
			"› please fix the login bug",
			"",
			"Looking at the login handler",
			"now, then I will run the",
			"tests.",
			"  ⚙ bash",
			"",
			"  ✗ bash failed",
		]);
		for (const line of transcriptLines({ messages, streaming: null }, 30)) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(30);
		}
	});

	test("the compaction marker fits a narrow terminal", () => {
		const messages = [
			{ role: "compactionSummary", summary: "s", tokensBefore: 1, timestamp: 1 },
		] as TranscriptMessage[];
		const lines = transcriptLines({ messages, streaming: null }, 10);
		expect(lines).toHaveLength(1);
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(10);
	});

	test("the streamed reply follows, and control messages stay hidden", () => {
		const lines = plain(
			transcriptLines(
				{
					messages: [
						{ role: "user", content: "[thinkrail:todo-nudge] keep going", timestamp: 1 },
					] as TranscriptMessage[],
					streaming: assistant([]),
				},
				40,
			),
		);
		expect(lines).toEqual(["…"]);
	});

	test("a question call reads as one", () => {
		expect(
			plain(
				transcriptLines(
					{
						messages: [
							assistant([{ type: "toolCall", id: "q", name: "ask_user_question", arguments: {} }]),
						],
						streaming: null,
					},
					40,
				),
			),
		).toEqual(["  ? asked you a question"]);
	});
});

describe("question card", () => {
	const pending = {
		toolCallId: "c",
		occurrence: "1",
		questions: [
			{
				question: "Which sizes?",
				header: "Size",
				multiSelect: true,
				options: [
					{ label: "S", description: "small" },
					{ label: "M", description: "medium" },
				],
			},
			{
				question: "Ship it?",
				header: "",
				multiSelect: false,
				options: [{ label: "Yes", description: "" }],
			},
		],
	};

	test("names the question and how to answer it", () => {
		const flow = startFlow(pending);
		expect(plain(questionLines(flow, 60))).toEqual([
			"? Question 1/2 · Size",
			"Which sizes?",
			"Enter ticks an option; choose Done when finished.",
		]);
		expect(questionItems(toggleTick(flow, 1)).map((item) => [item.value, item.label])).toEqual([
			["0", "[ ] S"],
			["1", "[x] M"],
			[OTHER, "Other…"],
			["\0done", "Done"],
		]);
		expect(plain(questionLines({ ...flow, sent: true }, 60))).toEqual(["Answer sent."]);
		for (const line of questionLines({ ...flow, sent: true }, 10)) {
			expect(visibleWidth(line)).toBeLessThanOrEqual(10);
		}
	});
});

describe("chrome", () => {
	test("the header follows the screen and the connection", () => {
		const chat: AttachState = {
			...listed,
			connection: "closed",
			screen: { kind: "chat", project, workspace, sessionId: "s1" },
			notice: "the host refused the request",
		};
		expect(plain(headerLines(chat, 80))).toEqual([
			"box › repo › fix-login › Login bug  ● working · disconnected",
		]);
		expect(plain(footerLines(chat, 80)).slice(0, 2)).toEqual([
			"the host refused the request",
			"Not connected: what you send waits for the host.",
		]);
		const workspaces: AttachState = { ...chat, screen: { kind: "workspaces", project } };
		expect(plain(headerLines(workspaces, 80))[1]).toBe("the host refused the request");
		expect(footerLines(workspaces, 80)).toHaveLength(1);
	});

	test("a chat whose last run was cut off says so above the composer", () => {
		const state: SessionState = {
			...idle,
			completion: { completionId: "c", outcome: "interrupted" },
		};
		const chat: AttachState = {
			...listed,
			states: new Map([["s1", record("s1", state)]]),
			screen: { kind: "chat", project, workspace, sessionId: "s1" },
			hydrated: true,
		};
		expect(plain(headerLines(chat, 80))[0]).toContain("● interrupted");
		expect(plain(interruptedLines(chat, 80))).toEqual([
			"",
			"The last answer was interrupted: it is not complete.",
		]);
		expect(interruptedLines({ ...chat, hydrated: false }, 80)).toEqual([]);
		expect(interruptedLines({ ...chat, states: listed.states }, 80)).toEqual([]);
	});

	test("the footer says what Enter does", () => {
		const chat: AttachState = {
			...listed,
			screen: { kind: "chat", project, workspace, sessionId: "s1" },
		};
		expect(plain(footerLines(chat, 80))).toEqual([
			"Reading the chat… · Esc: chats · Ctrl+C: detach",
		]);
		expect(plain(footerLines({ ...chat, hydrated: true }, 80))).toEqual([
			"Enter: steer · Esc: chats · Ctrl+C: detach",
		]);
		expect(plain(footerLines(listed, 80))).toEqual(["Enter: open · Ctrl+C: detach"]);
	});
});
