import { describe, expect, test } from "bun:test";
import type {
	AssistantMessage,
	PiEvent,
	SessionState,
	SessionStateRecord,
	SessionSummary,
	TranscriptMessage,
} from "@thinkrail/contracts";
import {
	answerQuestion,
	applyPiEvent,
	attachedVerb,
	chatEntries,
	chatStatus,
	compactDraft,
	EMPTY_TRANSCRIPT,
	flowResult,
	initialState,
	pendingQuestion,
	rollupStatus,
	setTyping,
	startFlow,
	toggleTick,
	withEvent,
	withRecord,
	withReturned,
} from "./model";

const idle: SessionState = {
	execution: "idle",
	runId: null,
	needsInput: null,
	completion: null,
	completionUnread: false,
	queuedCount: 0,
	backgroundWork: false,
};

const asking = (toolCallId = "call-1"): SessionState => ({
	...idle,
	execution: "running",
	needsInput: { interactionId: "i1", kind: "tool-response", toolCallId },
});

function assistant(content: AssistantMessage["content"]): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "fake",
		model: "fake-model",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 1,
	};
}

type Json = Extract<AssistantMessage["content"][number], { type: "toolCall" }>["arguments"][string];

const askCall = (questions: Json, id = "call-1") =>
	assistant([{ type: "toolCall", id, name: "ask_user_question", arguments: { questions } }]);

const QUESTIONS = [
	{
		question: "Which colour?",
		header: "Colour",
		options: [
			{ label: "Red", description: "Warm" },
			{ label: "Blue", description: "Cool" },
		],
	},
	{
		question: "Which sizes?",
		header: "Size",
		multiSelect: true,
		options: [
			{ label: "S", description: "" },
			{ label: "M", description: "" },
			{ label: "L", description: "" },
		],
	},
];

describe("chat status", () => {
	test("needs input beats working, a failed or cut-off run says so, else done", () => {
		expect(chatStatus(undefined)).toBe("done");
		expect(chatStatus(idle)).toBe("done");
		expect(chatStatus({ ...idle, execution: "running" })).toBe("working");
		expect(chatStatus({ ...idle, backgroundWork: true })).toBe("working");
		expect(chatStatus(asking())).toBe("needs input");
		expect(
			chatStatus({
				...idle,
				completion: { completionId: "c", outcome: "failed", failure: "error" },
			}),
		).toBe("failed");
		const ended = (outcome: "succeeded" | "interrupted" | "cancelled") =>
			chatStatus({ ...idle, completion: { completionId: "c", outcome } });
		expect(ended("interrupted")).toBe("interrupted");
		expect(ended("succeeded")).toBe("done");
		expect(ended("cancelled")).toBe("done");
	});

	test("a rollup names the most urgent chat", () => {
		expect(rollupStatus([])).toBeNull();
		expect(rollupStatus(["done", "working", "failed"])).toBe("working");
		expect(rollupStatus(["done", "interrupted"])).toBe("interrupted");
		expect(rollupStatus(["working", "needs input"])).toBe("needs input");
	});

	test("chat entries are newest first, named by title or first prompt, with the host's state", () => {
		const summary = (sessionId: string, updatedAt: number, extra: Partial<SessionSummary> = {}) =>
			({ sessionId, workspaceId: "w", title: "", updatedAt, ...extra }) as SessionSummary;
		const states = new Map<string, SessionStateRecord>([
			[
				"b",
				{
					sessionId: "b",
					workspaceId: "w",
					projectId: "p",
					state: { ...idle, completionUnread: true },
					title: "Renamed",
				},
			],
		]);
		expect(
			chatEntries(
				[summary("a", 1, { firstPrompt: "fix the build" }), summary("b", 2), summary("c", 0)],
				states,
			),
		).toEqual([
			{ sessionId: "b", title: "Renamed", status: "done", unread: true },
			{ sessionId: "a", title: "fix the build", status: "done", unread: false },
			{ sessionId: "c", title: "New chat", status: "done", unread: false },
		]);
	});
});

describe("transcript", () => {
	const user = { role: "user", content: "hi", timestamp: 1 } as TranscriptMessage;

	test("streams the assistant from snapshots and appends each finished message", () => {
		const partial = assistant([{ type: "text", text: "Hel" }]);
		const final = assistant([{ type: "text", text: "Hello" }]);
		const events: PiEvent[] = [
			{ type: "message_start", message: user },
			{ type: "message_end", message: user },
			{ type: "message_start", message: assistant([]) },
			{
				type: "message_update",
				message: partial,
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hel", partial },
			},
		];
		const streaming = events.reduce(applyPiEvent, EMPTY_TRANSCRIPT);
		expect(streaming).toEqual({ messages: [user], streaming: partial });
		const done = applyPiEvent(streaming, { type: "message_end", message: final });
		expect(done).toEqual({ messages: [user, final], streaming: null });
	});

	test("a settled run drops a snapshot whose end never came", () => {
		const partial = assistant([{ type: "text", text: "cut" }]);
		expect(
			applyPiEvent({ messages: [], streaming: partial }, { type: "agent_settled", terminal: null }),
		).toEqual(EMPTY_TRANSCRIPT);
	});
});

describe("questions", () => {
	test("the pending card comes from the call the chat waits on", () => {
		const transcript = { messages: [askCall(QUESTIONS)], streaming: null };
		expect(pendingQuestion(idle, transcript)).toBeNull();
		expect(pendingQuestion(asking("other-call"), transcript)).toBeNull();
		const pending = pendingQuestion(asking(), transcript);
		expect(pending?.toolCallId).toBe("call-1");
		expect(pending?.questions.map((question) => question.multiSelect)).toEqual([false, true]);
	});

	test("another interactive tool or malformed arguments make no card", () => {
		const other = assistant([{ type: "toolCall", id: "call-1", name: "approve", arguments: {} }]);
		expect(pendingQuestion(asking(), { messages: [other], streaming: null })).toBeNull();
		expect(
			pendingQuestion(asking(), { messages: [askCall([{ question: 1 }])], streaming: null }),
		).toBeNull();
	});

	test("answers an option, then ticked options, into the tool's result", () => {
		const pending = pendingQuestion(asking(), { messages: [askCall(QUESTIONS)], streaming: null });
		if (!pending) throw new Error("no card");
		let flow = answerQuestion(startFlow(pending), { kind: "option", index: 1 });
		expect(flowResult(flow)).toBeNull();
		expect(answerQuestion(flow, { kind: "ticked" })).toBe(flow);
		flow = toggleTick(toggleTick(toggleTick(flow, 2), 0), 2);
		flow = answerQuestion(flow, { kind: "ticked" });
		expect(flowResult(flow)).toEqual({
			cancelled: false,
			answers: [
				{ questionIndex: 0, question: "Which colour?", kind: "option", answer: "Blue" },
				{
					questionIndex: 1,
					question: "Which sizes?",
					kind: "multi",
					answer: null,
					selected: ["S"],
				},
			],
		});
	});

	test("an option's answer names the preview it was shown with", () => {
		const option = (label: string, fields: Record<string, Json>) => ({
			label,
			description: "",
			...fields,
		});
		const question = {
			question: "Which layout?",
			header: "Layout",
			options: [
				option("File", { previewFile: "a.html", previewBefore: "old.html", preview: "text" }),
				option("Text", { preview: "+--+" }),
				option("None", { previewFile: 3 }),
			],
		};
		const pending = pendingQuestion(asking(), { messages: [askCall([question])], streaming: null });
		if (!pending) throw new Error("no card");
		const answers = [0, 1, 2].map(
			(index) => answerQuestion(startFlow(pending), { kind: "option", index }).answers[0],
		);
		const base = { questionIndex: 0, question: "Which layout?", kind: "option" as const };
		expect(answers).toEqual([
			{ ...base, answer: "File", previewFile: "a.html", previewBefore: "old.html" },
			{ ...base, answer: "Text", preview: "+--+" },
			{ ...base, answer: "None" },
		]);
	});

	test("Other on a multi-select question keeps the ticked options", () => {
		const pending = pendingQuestion(asking(), {
			messages: [askCall(QUESTIONS.slice(1))],
			streaming: null,
		});
		if (!pending) throw new Error("no card");
		const flow = setTyping(toggleTick(startFlow(pending), 0), true);
		expect(flowResult(answerQuestion(flow, { kind: "other", text: "XL" }))?.answers).toEqual([
			{ questionIndex: 0, question: "Which sizes?", kind: "multi", answer: "XL", selected: ["S"] },
		]);
	});

	test("Other takes typed text; a blank one or a missing option changes nothing", () => {
		const pending = pendingQuestion(asking(), {
			messages: [askCall(QUESTIONS.slice(0, 1))],
			streaming: null,
		});
		if (!pending) throw new Error("no card");
		const flow = setTyping(startFlow(pending), true);
		expect(answerQuestion(flow, { kind: "other", text: "  " })).toBe(flow);
		expect(answerQuestion(flow, { kind: "option", index: 7 })).toBe(flow);
		expect(flowResult(answerQuestion(flow, { kind: "other", text: " Teal " }))?.answers).toEqual([
			{ questionIndex: 0, question: "Which colour?", kind: "custom", answer: "Teal" },
		]);
	});
});

describe("texts given back to the composer", () => {
	const first = { order: 0, text: "first" };
	const second = { order: 1, text: "second" };

	test("they stand in the order they were sent, before what was typed since", () => {
		for (const [one, other] of [
			[first, second],
			[second, first],
		] as const) {
			const once = withReturned("third", [], one);
			expect(once.draft).toBe(`${one.text}\nthird`);
			expect(withReturned(once.draft, once.returned, other).draft).toBe("first\nsecond\nthird");
		}
		expect(withReturned("", [], first).draft).toBe("first");
		expect(withReturned("first", [first], second).draft).toBe("first\nsecond");
	});

	test("a returned text edited since is kept as typed", () => {
		expect(withReturned("first, better", [first], second)).toEqual({
			draft: "second\nfirst, better",
			returned: [second],
		});
	});
});

describe("a long draft", () => {
	const rejoined = (draft: string): string | undefined => {
		const parts = compactDraft(draft);
		return parts?.start.concat(parts.pasted, parts.end);
	};

	test("keeps its ends as text and its middle as one paste", () => {
		expect(compactDraft("x".repeat(50_000))).toBeNull();
		const draft = `see this: ${"x".repeat(60_000)} thanks`;
		const parts = compactDraft(draft);
		expect(parts?.start).toStartWith("see this: ");
		expect(parts?.end).toEndWith(" thanks");
		expect(rejoined(draft)).toBe(draft);
	});

	test("is never cut inside a character, or where an editor would add a space to a path", () => {
		const emoji = `x${"😀".repeat(30_000)}`;
		expect(compactDraft(`${emoji}x`)?.pasted).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
		const path = `${"x".repeat(500)}/${"y".repeat(60_000)}`;
		expect(compactDraft(path)?.pasted[0]).toBe("y");
		expect([emoji, path].map(rejoined)).toEqual([emoji, path]);
	});
});

describe("attach state", () => {
	const project = { id: "p", name: "repo", path: "/r", slug: "repo", lastOpened: 1 };
	const workspace = {
		id: "w",
		projectId: "p",
		name: "main",
		branch: "main",
		baseBranch: "main",
		worktreePath: "/r",
	};
	const attached = {
		...initialState("box"),
		screen: { kind: "chat" as const, project, workspace, sessionId: "s" },
		hydrated: true,
	};
	const record = (state: SessionState): SessionStateRecord => ({
		sessionId: "s",
		workspaceId: "w",
		projectId: "p",
		state,
	});

	test("a question card opens and closes with the chat's state", () => {
		const withCall = withEvent(attached, "s", { type: "message_end", message: askCall(QUESTIONS) });
		const waiting = withRecord(withCall, record(asking()));
		expect(waiting.flow?.pending.toolCallId).toBe("call-1");
		expect(withRecord(waiting, record(asking())).flow).toBe(waiting.flow);
		expect(withRecord(waiting, record(idle)).flow).toBeNull();
	});

	test("events of other chats, or before the transcript is read, are not folded in", () => {
		const event: PiEvent = { type: "message_end", message: askCall(QUESTIONS) };
		expect(withEvent(attached, "other", event)).toBe(attached);
		const reading = { ...attached, hydrated: false };
		expect(withEvent(reading, "s", event)).toBe(reading);
	});

	test("the composer steers a working chat and prompts any other", () => {
		expect(attachedVerb(withRecord(attached, record(idle)))).toBe("prompt");
		expect(attachedVerb(withRecord(attached, record({ ...idle, execution: "running" })))).toBe(
			"steer",
		);
	});
});
