import { afterEach, beforeEach, expect, test } from "bun:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import {
	PROTOCOL_VERSION,
	type SessionState,
	type SessionStateRecord,
	type SessionSummary,
	type WsMethodName,
} from "@thinkrail/contracts";
import { type AttachController, createAttachController } from "./controller";
import { chatItems, footerLines, projectItems } from "./render";
import { CTRL_C, DOWN, ENTER, ESC, ScriptedTerminal, UP } from "./scriptedTerminal.fixture";
import { type AttachTui, startAttachTui } from "./tui";
import { createWireClient, type WireEvents } from "./wire";

const project = { id: "p", name: "repo", path: "/r", slug: "repo", lastOpened: 1 };
const workspace = { id: "w", projectId: "p", name: "main", branch: "main", worktreePath: "/r" };
const summary = (sessionId: string, updatedAt: number): SessionSummary => ({
	sessionId,
	workspaceId: "w",
	title: `Chat ${sessionId}`,
	model: null,
	thinkingLevel: "off",
	isStreaming: false,
	messageCount: 0,
	updatedAt,
	live: true,
});
const askCall = {
	role: "assistant",
	content: [
		{
			type: "toolCall",
			id: "q",
			name: "ask_user_question",
			arguments: {
				questions: [{ question: "Which colour?", header: "", options: [{ label: "Red" }] }],
			},
		},
	],
};
const asking = {
	execution: "running",
	needsInput: { interactionId: "i", kind: "tool-response", toolCallId: "q" },
} as const;
const chats = [summary("a", 2), summary("b", 1)];

const idle: SessionState = {
	execution: "idle",
	runId: null,
	needsInput: null,
	completion: null,
	completionUnread: false,
	queuedCount: 0,
	backgroundWork: false,
};
const record = (sessionId: string, state: Partial<SessionState>): SessionStateRecord => ({
	sessionId,
	workspaceId: "w",
	projectId: "p",
	state: { ...idle, ...state },
});
const failed = { completion: { completionId: "c", outcome: "failed", failure: "error" } } as const;

const SENDS: readonly WsMethodName[] = ["session.prompt", "session.steer", "session.respondToTool"];

interface Request {
	id: string;
	method: WsMethodName;
	params: { sessionId?: string; text?: string; response?: unknown };
}

/** A host that answers reads at once, unless told to hold them, and leaves every send to the test. */
function scriptedHost() {
	let events: WireEvents | undefined;
	let holding: WsMethodName | null = null;
	const held: Request[] = [];
	const sends: Request[] = [];
	const transcripts: Record<string, unknown[]> = {};
	const results: Partial<Record<WsMethodName, unknown>> = {
		"session.stateList": [],
		"workspace.list": [workspace],
		"session.list": chats,
		"session.create": { sessionId: "c" },
	};
	const answer = (request: Request) =>
		reply(request, {
			ok: true,
			result:
				request.method === "session.getMessages"
					? {
							summary: chats.find((c) => c.sessionId === request.params.sessionId),
							messages: transcripts[request.params.sessionId ?? ""] ?? [],
						}
					: results[request.method],
		});
	const reply = (request: Request, body: object) =>
		events?.message(JSON.stringify({ id: request.id, ...body }));
	return {
		sends,
		transcripts,
		reply,
		connect(_path: string, next: WireEvents) {
			events = next;
			queueMicrotask(() =>
				next.message(
					JSON.stringify({
						channel: "server.welcome",
						data: { protocolVersion: PROTOCOL_VERSION, projects: [project] },
					}),
				),
			);
			return {
				send(text: string) {
					const frame = JSON.parse(text) as Request;
					if (!frame.method) return;
					if (SENDS.includes(frame.method)) sends.push(frame);
					else if (frame.method === holding) held.push(frame);
					else queueMicrotask(() => answer(frame));
				},
				close() {},
			};
		},
		push: (channel: string, data: unknown) => events?.message(JSON.stringify({ channel, data })),
		drop: () => events?.close("network"),
		hold: (method: WsMethodName) => {
			holding = method;
		},
		release: () => {
			holding = null;
			for (const request of held.splice(0)) answer(request);
		},
		failHeld: (error: string) => {
			holding = null;
			for (const request of held.splice(0)) reply(request, { ok: false, error });
		},
	};
}

let host: ReturnType<typeof scriptedHost>;
let terminal: ScriptedTerminal;
let controller: AttachController;
let tui: AttachTui;

const refuse = (index: number, error: string): void => {
	const request = host.sends[index];
	if (!request) throw new Error(`send ${index} never went out`);
	host.reply(request, { ok: false, error });
};
const footer = (): string =>
	footerLines(controller.state, 200).map(stripTerminalSequences).join("\n");

const drawn = async (mark = 0): Promise<string> => {
	await Bun.sleep(60);
	return terminal.text(mark);
};

beforeEach(async () => {
	host = scriptedHost();
	terminal = new ScriptedTerminal();
	const wire = createWireClient(host.connect, {
		reconnect: { initialMs: 1, maxMs: 1 },
		timeoutMs: 400,
	});
	controller = createAttachController(wire, "box");
	tui = startAttachTui(controller, terminal);
	for (const screen of ["projects", "workspaces"]) {
		await Bun.sleep(20);
		expect(controller.state.screen.kind).toBe(screen as "projects");
		terminal.press(ENTER);
	}
	await Bun.sleep(20);
});
afterEach(async () => {
	terminal.press(CTRL_C);
	await tui.done;
});

const openChat = async (sessionId: string): Promise<void> => {
	void controller.openChat(sessionId);
	await Bun.sleep(20);
};

const openChatFromChat = async (sessionId: string): Promise<void> => {
	controller.back();
	await openChat(sessionId);
};

test("text typed in one chat stays there and never goes to another", async () => {
	await openChat("a");
	terminal.press(..."for chat a");
	terminal.press(ESC);
	await openChat("b");
	terminal.press(ENTER);
	terminal.type("for chat b");
	await drawn();
	expect(host.sends.map(({ params }) => params)).toEqual([{ sessionId: "b", text: "for chat b" }]);

	terminal.press(ESC);
	await openChat("a");
	terminal.press(ENTER);
	await drawn();
	expect(host.sends.at(-1)?.params).toEqual({ sessionId: "a", text: "for chat a" });
});

test("text sent while the chat loads stays in the composer until the chat is there", async () => {
	await openChat("a");
	host.hold("session.getMessages");
	host.drop();
	await Bun.sleep(30);
	terminal.type("important text");
	expect(await drawn()).toContain("Not sent: the chat is still loading.");
	expect(host.sends).toEqual([]);
	host.release();
	await Bun.sleep(20);
	expect(controller.state.sendNotices.size).toBe(0);
	terminal.press(ENTER);
	await drawn();
	expect(host.sends.map(({ params }) => params.text)).toEqual(["important text"]);
});

test("a refused send returns its text, before what was typed since, and says why through a reconnect", async () => {
	await openChat("a");
	terminal.type("first try");
	terminal.press(..."next");
	const [request] = host.sends;
	if (!request) throw new Error("nothing was sent");
	const mark = terminal.written.length;
	host.reply(request, { ok: false, error: "Unknown session: a" });
	expect(await drawn(mark)).toContain("Unknown session: a");
	host.drop();
	await Bun.sleep(40);
	expect(controller.state.connection).toBe("open");
	expect(controller.state.sendNotices.get("a")).toBe("Unknown session: a");
	terminal.press(ENTER);
	await drawn();
	expect(host.sends.at(-1)?.params.text).toBe("first try\nnext");
	const again = host.sends.at(-1);
	if (again) host.reply(again, { ok: true, result: { ok: true } });
	await Bun.sleep(10);
	expect(controller.state.sendNotices.size).toBe(0);
});

test("a message without an answer comes back with the warning that it may still run", async () => {
	await openChat("a");
	terminal.type("deploy");
	const mark = terminal.written.length;
	await Bun.sleep(420);
	const shown = await drawn(mark);
	expect(shown).toContain("Your message may still run: check the chat before you send it again.");
	expect(shown).toContain("deploy");
});

test("going back from a chat just made stays back when a late reply arrives", async () => {
	host.hold("session.list");
	void controller.newChat();
	await Bun.sleep(20);
	expect(controller.state.screen).toMatchObject({ kind: "chat", sessionId: "c" });
	controller.back();
	controller.back();
	expect(controller.state.screen.kind).toBe("workspaces");
	host.release();
	await Bun.sleep(20);
	expect(controller.state.screen.kind).toBe("workspaces");
});

test("a deleted chat takes its state with it, and a person in it goes back to the list", async () => {
	host.push("session.state", record("a", failed));
	expect(stripTerminalSequences(projectItems(controller.state)[0]?.description ?? "")).toBe(
		"● failed",
	);
	await openChat("a");
	host.push("session.deleted", { workspaceId: "w", sessionId: "b" });
	expect(controller.state.screen.kind).toBe("chat");
	host.push("session.deleted", { workspaceId: "w", sessionId: "a" });
	expect(controller.state.screen.kind).toBe("chats");
	expect(projectItems(controller.state)[0]?.description).toBe("");
	expect(await drawn()).toContain("This chat was deleted.");
});

test("a removed workspace does the same from inside it", async () => {
	await openChat("a");
	host.push("session.state", record("a", failed));
	host.push("workspace.removed", { projectId: "p", id: "other" });
	expect(controller.state.screen.kind).toBe("chat");
	host.push("workspace.removed", { projectId: "p", id: "w" });
	expect(controller.state.screen.kind).toBe("workspaces");
	expect(controller.state.states.size).toBe(0);
	expect(await drawn()).toContain("This workspace was removed.");
});

test("an accepted send clears the warning of a read that failed in its chat", async () => {
	await openChat("a");
	host.hold("session.stateList");
	host.drop();
	await Bun.sleep(30);
	host.failHeld("states unavailable");
	await Bun.sleep(20);
	expect(footer()).toContain("states unavailable");
	terminal.type("go on");
	const sent = host.sends.at(-1);
	if (sent) host.reply(sent, { ok: true, result: { ok: true } });
	await Bun.sleep(10);
	expect(footer()).not.toContain("states unavailable");
});

test("a failed send warns in its own chat and on its row, never in another chat", async () => {
	await openChat("a");
	terminal.type("to a");
	await openChatFromChat("b");
	terminal.type("to b");
	refuse(1, "b was refused");
	refuse(0, "a was refused");
	await Bun.sleep(10);
	expect(footer()).toContain("b was refused");
	expect(footer()).not.toContain("a was refused");
	terminal.type("again to b");
	const again = host.sends.at(-1);
	if (again) host.reply(again, { ok: true, result: { ok: true } });
	await Bun.sleep(10);
	expect(footer()).not.toContain("refused");
	terminal.press(ESC);
	const rows = chatItems(controller.state).map((item) => item.description?.includes("failed"));
	expect(rows).toEqual([undefined, true, false]);
	await openChat("a");
	expect(footer()).toContain("a was refused");
});

const askOther = async (): Promise<void> => {
	host.transcripts.a = [askCall];
	host.push("session.state", record("a", asking));
	await openChat("a");
	terminal.press(DOWN, ENTER);
	expect(controller.state.flow?.typing).toBe(true);
};

test("an own answer still being typed when the question closes is never sent as a message", async () => {
	await askOther();
	terminal.press(..."half answer");
	host.push("session.state", record("a", { execution: "running" }));
	expect(controller.state.flow).toBeNull();
	terminal.press(ENTER);
	terminal.type("a steer");
	await drawn();
	expect(host.sends.map(({ method, params }) => [method, params.text])).toEqual([
		["session.steer", "a steer"],
	]);
});

test("an own answer left with Esc stays with its question and out of the composer", async () => {
	await askOther();
	terminal.press(..."Teal", ESC);
	expect(controller.state.flow?.typing).toBe(false);
	terminal.press(ENTER, ..."!");
	expect(await drawn()).toContain("Teal!");
	terminal.press(ESC, UP, ENTER);
	expect(host.sends.at(-1)?.params.response).toMatchObject({
		answers: [{ kind: "option", answer: "Red" }],
	});
	host.push("session.state", record("a", { execution: "running" }));
	terminal.press(ENTER);
	await drawn();
	expect(host.sends).toHaveLength(1);
});
