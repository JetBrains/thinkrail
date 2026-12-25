import { afterEach, beforeEach, expect, test } from "bun:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { type AttachController, createAttachController } from "./controller";
import { chatItems, footerLines, projectItems } from "./render";
import { askCall, asking, failed, record, scriptedHost } from "./scriptedHost.fixture";
import { CTRL_C, DOWN, ENTER, ESC, ScriptedTerminal, UP } from "./scriptedTerminal.fixture";
import { type AttachTui, startAttachTui } from "./tui";
import { createWireClient } from "./wire";

let host: ReturnType<typeof scriptedHost>;
let terminal: ScriptedTerminal;
let controller: AttachController;
let tui: AttachTui;

const refuse = (index: number, error: string): void => {
	const request = host.sends[index];
	if (!request) throw new Error(`send ${index} never went out`);
	host.reply(request, { ok: false, error });
};
const accept = (index: number): void => {
	const request = host.sends[index];
	if (!request) throw new Error(`send ${index} never went out`);
	host.reply(request, { ok: true, result: { ok: true } });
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
	expect(footer()).toContain("Unknown session: a");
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

test("messages that fail one after another come back in the order they were sent", async () => {
	await openChat("a");
	terminal.type("first");
	terminal.type("second");
	terminal.press(..."third");
	refuse(0, "no");
	refuse(1, "no");
	await Bun.sleep(10);
	terminal.press(ENTER);
	expect(host.sends.at(-1)?.params.text).toBe("first\nsecond\nthird");
});

test("a long paste typed since a failed message is kept whole", async () => {
	await openChat("a");
	terminal.type("one");
	const pasted = "x".repeat(1200);
	terminal.press(`\x1b[200~${pasted}\x1b[201~`);
	refuse(0, "no");
	await Bun.sleep(10);
	terminal.press(ENTER);
	expect(host.sends.at(-1)?.params.text).toBe(`one\n${pasted}`);
});

test("a later question that uses the same call id starts with an empty answer", async () => {
	await askOther();
	terminal.press(..."abandoned", ESC, UP, ENTER);
	accept(0);
	host.push("session.state", record("a", { execution: "running" }));
	host.push("pi.event", {
		sessionId: "a",
		event: { type: "message_end", message: { ...askCall, timestamp: 2 } },
	});
	host.push("session.state", record("a", asking));
	await Bun.sleep(10);
	terminal.press(DOWN, ENTER);
	terminal.type("Teal, please");
	expect(host.sends.at(-1)?.params.response).toMatchObject({
		answers: [{ kind: "custom", answer: "Teal, please" }],
	});
});

test("a question left for the chat list and opened again keeps its own answer", async () => {
	await askOther();
	terminal.press(..."Teal", ESC, ESC);
	await openChat("a");
	terminal.press(ENTER, ..."!", ENTER);
	expect(host.sends.at(-1)?.params.response).toMatchObject({ answers: [{ answer: "Teal!" }] });
});

test("a refused answer reopens the question where it was, with what was answered before", async () => {
	const [call] = askCall.content;
	const [question] = call?.arguments.questions ?? [];
	const questions = [question, { ...question, question: "And why?" }];
	host.transcripts.a = [{ ...askCall, content: [{ ...call, arguments: { questions } }] }];
	host.push("session.state", record("a", asking));
	await openChat("a");
	terminal.press(DOWN, ENTER);
	terminal.type("Teal");
	terminal.press(DOWN, ENTER);
	terminal.type("calm");
	refuse(0, "busy");
	await Bun.sleep(10);
	expect(controller.state.flow).toMatchObject({ index: 1, typing: true, sent: false });
	terminal.press(ENTER);
	expect(host.sends[1]?.params.response).toMatchObject({
		answers: [{ answer: "Teal" }, { answer: "calm" }],
	});
});

test("a question reopened while its answer was on the way keeps what was ticked since", async () => {
	const [call] = askCall.content;
	const [question] = call?.arguments.questions ?? [];
	const questions = [{ ...question, multiSelect: true }];
	host.transcripts.a = [{ ...askCall, content: [{ ...call, arguments: { questions } }] }];
	host.push("session.state", record("a", asking));
	await openChat("a");
	terminal.press(ENTER, DOWN, DOWN, ENTER);
	await openChatFromChat("a");
	terminal.press(UP, UP, ENTER);
	const { flow } = controller.state;
	expect(flow?.ticked).toEqual([0]);
	refuse(0, "busy");
	await Bun.sleep(10);
	expect(controller.state.flow).toBe(flow);
});

test("an option chosen while the chat is read again is not sent", async () => {
	await askOther();
	terminal.press(ESC, UP);
	host.results["session.stateList"] = [record("a", asking)];
	host.hold("session.getMessages");
	host.drop();
	await Bun.sleep(30);
	terminal.press(ENTER);
	expect(host.sends).toEqual([]);
	expect(footer()).toContain("the chat is still loading");
	host.release();
	await Bun.sleep(20);
	terminal.press(ENTER);
	expect(host.sends).toHaveLength(1);
});

test("an accepted answer leaves the warning of a message that failed after it", async () => {
	await askOther();
	terminal.type("Teal");
	terminal.type("a steer");
	refuse(1, "steer refused");
	await Bun.sleep(10);
	accept(0);
	await Bun.sleep(10);
	expect(footer()).toContain("steer refused");
	host.push("session.state", record("a", { execution: "running" }));
	terminal.press(ENTER);
	accept(2);
	await Bun.sleep(10);
	expect(controller.state.sendNotices.size).toBe(0);
});

test("each message sent at the same time keeps its own warning", async () => {
	await openChat("a");
	for (const text of ["one", "two", "three"]) terminal.type(text);
	refuse(0, "one refused");
	refuse(1, "two refused");
	accept(2);
	await Bun.sleep(10);
	expect(footer()).toContain("one refused");
	expect(footer()).toContain("two refused");
	terminal.press(ENTER);
	expect(host.sends.at(-1)?.params.text).toBe("one\ntwo");
	accept(3);
	await Bun.sleep(10);
	expect(controller.state.sendNotices.size).toBe(0);
});

test("an accepted send leaves a read failure that came after it", async () => {
	await openChat("a");
	terminal.type("go on");
	host.hold("session.stateList");
	host.drop();
	await Bun.sleep(30);
	host.failHeld("states unavailable");
	await Bun.sleep(20);
	accept(0);
	await Bun.sleep(10);
	expect(footer()).toContain("states unavailable");
});

test("a deleted chat leaves the list at once, and a list asked for before does not bring it back", async () => {
	host.hold("session.list");
	host.push("session.created", { workspaceId: "w", sessionId: "c" });
	const rows = () => chatItems(controller.state).map((item) => item.value);
	expect(rows()).toContain("a");
	host.push("session.deleted", { workspaceId: "w", sessionId: "a" });
	expect(rows()).not.toContain("a");
	host.releaseFirst();
	await Bun.sleep(10);
	expect(rows()).not.toContain("a");
});

test("a deleted open chat and a removed workspace leave their lists before those are read again", async () => {
	await openChat("a");
	host.hold("session.list");
	host.push("session.deleted", { workspaceId: "w", sessionId: "a" });
	expect(controller.state.chats.map((chat) => chat.sessionId)).toEqual(["b"]);
	host.hold("workspace.list");
	host.push("workspace.removed", { projectId: "p", id: "w" });
	expect(controller.state.screen.kind).toBe("workspaces");
	expect(controller.state.workspaces).toEqual([]);
});

test("Enter twice on New chat makes one chat", async () => {
	host.hold("session.create");
	terminal.press(ENTER, ENTER);
	await Bun.sleep(10);
	expect(host.held).toHaveLength(1);
	host.release();
	await Bun.sleep(20);
	expect(controller.state.screen).toMatchObject({ kind: "chat", sessionId: "c" });
});

test("a huge message that comes back stays one paste in the composer and goes out whole", async () => {
	await openChat("a");
	const pasted = "x".repeat(200_000);
	terminal.press(..."read ", `\x1b[200~${pasted}\x1b[201~`, ..." please", ENTER);
	await drawn();
	const mark = terminal.written.length;
	refuse(0, "no");
	const shown = await drawn(mark);
	expect(shown).toMatch(/\[paste #1 \d+ chars\]/);
	expect(shown).toContain(" please");
	terminal.press(ENTER);
	expect(host.sends.at(-1)?.params.text).toBe(`read ${pasted} please`);
});

test.each([
	["starts", `terminal log: [paste #1 1200 chars]\n${"x".repeat(60_000)}`],
	["ends", `${"x".repeat(60_000)}\n[paste #1 +20 lines] was the log`],
])(
	"a huge message that %s with the editor's own paste text comes back unchanged",
	async (_, log) => {
		await openChat("a");
		terminal.press(`\x1b[200~${log}\x1b[201~`, ENTER);
		await Bun.sleep(10);
		refuse(0, "no");
		await Bun.sleep(10);
		terminal.press(..."!", ENTER);
		expect(host.sends.at(-1)?.params.text).toBe(`${log}!`);
	},
);

test("Enter on an empty composer changes nothing in what comes back", async () => {
	await openChat("a");
	terminal.type("first");
	terminal.press(ENTER);
	await Bun.sleep(10);
	refuse(0, "no");
	await Bun.sleep(10);
	terminal.press(..."!", ENTER);
	expect(host.sends.at(-1)?.params.text).toBe("first!");
});
