import { expect, test } from "bun:test";
import type { PiEvent, SessionEventPayload } from "@thinkrail/contracts";
import {
	eventFrame,
	HeldSnapshots,
	LiveSnapshots,
	snapshotKey,
	terminalsMayResume,
} from "./heldSnapshots";
import type { SendOutcome } from "./socketSend";

const partial = { role: "assistant", content: [], timestamp: 0 } as never;
const message = (type: string, extra: object = {}): PiEvent =>
	({
		type: "message_update",
		message: partial,
		assistantMessageEvent: { type, ...extra },
	}) as unknown as PiEvent;
const toolUpdate = (toolCallId: string, text: string): PiEvent => ({
	type: "tool_execution_update",
	toolCallId,
	toolName: "bash",
	args: {},
	partialResult: { content: [{ type: "text", text }] },
});
const event = (sessionId: string, piEvent: PiEvent): SessionEventPayload => ({
	sessionId,
	event: piEvent,
});

function fakeSocket(outcomes: SendOutcome[] = []) {
	const socket = {
		buffered: 0,
		slow: false,
		sent: [] as string[],
		quarantined: () => socket.slow,
		getBufferedAmount: () => socket.buffered,
		send(frame: string): SendOutcome {
			socket.sent.push(frame);
			return outcomes.shift() ?? "delivered";
		},
	};
	return socket;
}

const noTimer = () => () => {};

function manualTimer() {
	let pending: (() => void) | null = null;
	return {
		schedule: (run: () => void) => {
			pending = run;
			return () => {
				pending = null;
			};
		},
		armed: () => pending !== null,
		fire: () => {
			const run = pending;
			pending = null;
			run?.();
		},
	};
}

test("only partial-carrying message updates and tool updates are replaceable snapshots", () => {
	for (const type of [
		"start",
		"text_start",
		"text_delta",
		"text_end",
		"thinking_start",
		"thinking_delta",
		"thinking_end",
		"toolcall_start",
		"toolcall_delta",
		"toolcall_end",
	]) {
		expect(snapshotKey(event("s", message(type, { partial })))).toBe(
			JSON.stringify(["s", "message"]),
		);
	}
	expect(snapshotKey(event("s", toolUpdate("t1", "x")))).toBe(JSON.stringify(["s", "tool", "t1"]));
	for (const piEvent of [
		message("done", { message: partial }),
		message("error", { error: partial }),
		{ type: "bash_execution_update", delta: "x" },
		{ type: "message_end", message: partial },
		{ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", result: {}, isError: false },
		{ type: "agent_settled", terminal: null },
		{ type: "queue_update", steering: [], followUp: [] },
	] as PiEvent[]) {
		expect(snapshotKey(event("s", piEvent))).toBeUndefined();
	}
});

test("a watched session gets its first snapshot at once, then only the newest one per interval", () => {
	const socket = fakeSocket();
	const timer = manualTimer();
	const held = new HeldSnapshots(socket, timer.schedule);
	for (const frame of ["a1", "a2", "a3"])
		held.deliver(event("s", message("text_delta", { partial })), () => frame);
	expect(socket.sent).toEqual(["a1"]);
	timer.fire();
	expect(socket.sent).toEqual(["a1", "a3"]);
	timer.fire();
	expect(timer.armed()).toBe(false);
	held.deliver(event("s", message("text_delta", { partial })), () => "a4");
	expect(socket.sent).toEqual(["a1", "a3", "a4"]);
});

test("a session nobody watches costs no serialization until its next boundary", () => {
	const socket = fakeSocket();
	const timer = manualTimer();
	const held = new HeldSnapshots(socket, timer.schedule);
	held.watch(["shown"]);
	const serialized: string[] = [];
	const frame = (text: string) => () => {
		serialized.push(text);
		return text;
	};
	for (const text of ["h1", "h2", "h3"])
		held.deliver(event("hidden", message("text_delta", { partial })), frame(text));
	expect(timer.armed()).toBe(false);
	expect(held.drain()).toBe("idle");
	expect(serialized).toEqual([]);
	held.deliver(event("hidden", { type: "message_end", message: partial }), frame("end"));
	expect(serialized).toEqual(["h3", "end"]);
	expect(socket.sent).toEqual(["h3", "end"]);
});

test("a session that becomes watched gets its held snapshots at once", () => {
	const socket = fakeSocket();
	const held = new HeldSnapshots(socket, noTimer);
	held.watch([]);
	held.deliver(event("s", message("text_delta", { partial })), () => "m");
	held.deliver(event("s", toolUpdate("t1", "a")), () => "t");
	held.deliver(event("other", toolUpdate("t1", "x")), () => "x");
	held.watch(["s"]);
	expect(socket.sent).toEqual(["m", "t"]);
	expect(held.size).toBe(1);
});

test("clearing cancels the pending interval", () => {
	const timer = manualTimer();
	const held = new HeldSnapshots(fakeSocket(), timer.schedule);
	held.deliver(event("s", toolUpdate("t1", "a")), () => "a");
	expect(timer.armed()).toBe(true);
	held.clear();
	expect(timer.armed()).toBe(false);
});

test("a backlog keeps only the newest snapshot per stream and sends it once the buffer is empty", () => {
	const socket = fakeSocket();
	const held = new HeldSnapshots(socket, noTimer);
	socket.buffered = 1;
	for (const frame of ["a1", "a2", "a3"])
		held.deliver(event("s", toolUpdate("t1", frame)), () => frame);
	held.deliver(event("s", toolUpdate("t2", "b1")), () => "b1");
	held.deliver(event("other", toolUpdate("t1", "c1")), () => "c1");
	held.deliver(event("s", message("text_delta", { partial })), () => "m1");
	expect(socket.sent).toEqual([]);
	expect(held.drain()).toBe("waiting");
	socket.buffered = 0;
	expect(held.drain()).toBe("flushed");
	expect(socket.sent).toEqual(["a3", "b1", "c1", "m1"]);
	expect(held.drain()).toBe("idle");
});

test("a re-held stream moves behind the snapshots that arrived after its older one", () => {
	const socket = fakeSocket();
	const held = new HeldSnapshots(socket, noTimer);
	socket.buffered = 1;
	held.deliver(event("s", message("text_delta", { partial })), () => "m1");
	held.deliver(event("s", toolUpdate("t1", "a")), () => "t1");
	held.deliver(event("s", message("text_delta", { partial })), () => "m2");
	socket.buffered = 0;
	held.drain();
	expect(socket.sent).toEqual(["t1", "m2"]);
});

test("an opportunistic flush stops at backpressure and keeps the unsent rest", () => {
	const socket = fakeSocket(["backpressured"]);
	const timer = manualTimer();
	const held = new HeldSnapshots(socket, timer.schedule);
	socket.buffered = 1;
	held.deliver(event("s", toolUpdate("t1", "a")), () => "a");
	held.deliver(event("s", toolUpdate("t2", "b")), () => "b");
	socket.buffered = 0;
	expect(held.drain()).toBe("backpressured");
	expect(socket.sent).toEqual(["a"]);
	expect(held.size).toBe(1);
	expect(held.drain()).toBe("idle");
	timer.fire();
	expect(socket.sent).toEqual(["a", "b"]);
});

test("any later frame of a session first sends that session's held snapshots, through backpressure", () => {
	const socket = fakeSocket(["backpressured", "backpressured"]);
	const held = new HeldSnapshots(socket, noTimer);
	socket.buffered = 1;
	held.deliver(event("s", message("text_delta", { partial })), () => "m1");
	held.deliver(event("s", toolUpdate("t1", "a")), () => "t1");
	held.deliver(event("other", toolUpdate("t1", "x")), () => "x");
	const end: PiEvent = { type: "message_end", message: partial };
	expect(held.deliver(event("s", end), () => "end")).toBe("delivered");
	expect(socket.sent).toEqual(["m1", "t1", "end"]);
	expect(held.barrier("other")).toBe(true);
	expect(socket.sent).toEqual(["m1", "t1", "end", "x"]);
	expect(held.size).toBe(0);
});

test("a replaceable snapshot sent on an empty buffer goes after the session's older held ones", () => {
	const socket = fakeSocket();
	const held = new HeldSnapshots(socket, noTimer);
	socket.buffered = 1;
	held.deliver(event("s", toolUpdate("t1", "a")), () => "a");
	socket.buffered = 0;
	held.deliver(event("s", toolUpdate("t2", "b")), () => "b");
	expect(socket.sent).toEqual(["a", "b"]);
});

test("a dropped send clears the socket's held snapshots and skips the frame behind it", () => {
	const socket = fakeSocket(["dropped"]);
	const held = new HeldSnapshots(socket, noTimer);
	socket.buffered = 1;
	held.deliver(event("s", toolUpdate("t1", "a")), () => "a");
	held.deliver(event("other", toolUpdate("t1", "x")), () => "x");
	expect(held.deliver(event("s", { type: "agent_settled", terminal: null }), () => "settled")).toBe(
		"dropped",
	);
	expect(socket.sent).toEqual(["a"]);
	expect(held.size).toBe(0);
});

test("a deleted session's held snapshots are forgotten", () => {
	const socket = fakeSocket();
	const held = new HeldSnapshots(socket, noTimer);
	socket.buffered = 1;
	held.deliver(event("s", toolUpdate("t1", "a")), () => "a");
	held.deliver(event("other", toolUpdate("t1", "x")), () => "x");
	held.forgetSession("s");
	socket.buffered = 0;
	held.drain();
	expect(socket.sent).toEqual(["x"]);
});

test("a socket quarantined by any send drops its held snapshots and holds no new ones", () => {
	const socket = fakeSocket();
	const held = new HeldSnapshots(socket, noTimer);
	socket.buffered = 1;
	held.deliver(event("s", toolUpdate("t1", "a")), () => "a");
	socket.slow = true;
	expect(held.deliver(event("s", toolUpdate("t1", "b")), () => "b")).toBe("dropped");
	expect(held.size).toBe(0);
	expect(socket.sent).toEqual([]);
});

test("a dropped frame behind an empty barrier clears the other sessions' held snapshots", () => {
	const socket = fakeSocket(["dropped"]);
	const held = new HeldSnapshots(socket, noTimer);
	socket.buffered = 1;
	held.deliver(event("other", toolUpdate("t1", "x")), () => "x");
	expect(held.deliver(event("s", { type: "agent_settled", terminal: null }), () => "settled")).toBe(
		"dropped",
	);
	expect(held.size).toBe(0);
});

test("terminal output resumes on a drain only once no snapshot is left waiting for an empty buffer", () => {
	expect(terminalsMayResume(undefined)).toBe(true);
	expect(terminalsMayResume("idle")).toBe(true);
	expect(terminalsMayResume("flushed")).toBe(true);
	expect(terminalsMayResume("waiting")).toBe(false);
	expect(terminalsMayResume("backpressured")).toBe(false);
	expect(terminalsMayResume("dropped")).toBe(false);
});

test("a snapshot that cannot be serialized is skipped, wherever it would have been sent", () => {
	const socket = fakeSocket();
	const timer = manualTimer();
	const held = new HeldSnapshots(socket, timer.schedule);
	const broken = () => JSON.stringify({ size: 1n });
	held.deliver(event("s", toolUpdate("t1", "a")), broken);
	held.deliver(event("s", toolUpdate("t1", "b")), broken);
	timer.fire();
	held.watch([]);
	held.deliver(event("s", toolUpdate("t1", "c")), broken);
	held.watch(["s"]);
	held.deliver(event("s", { type: "agent_settled", terminal: null }), () => "settled");
	expect(socket.sent).toEqual(["settled"]);
});

test("a drain or a repeated watch inside the interval waits for its end", () => {
	const socket = fakeSocket();
	const timer = manualTimer();
	const held = new HeldSnapshots(socket, timer.schedule);
	held.watch(["s"]);
	held.deliver(event("s", toolUpdate("t1", "a")), () => "a");
	held.deliver(event("s", toolUpdate("t1", "b")), () => "b");
	expect(held.drain()).toBe("idle");
	held.watch(["s"]);
	held.watch(["s", "other"]);
	expect(socket.sent).toEqual(["a"]);
	socket.buffered = 1;
	expect(held.drain()).toBe("waiting");
	socket.buffered = 0;
	timer.fire();
	expect(socket.sent).toEqual(["a", "b"]);
});

test("a replacement socket is seeded with the newest snapshot of every stream still running", () => {
	const live = new LiveSnapshots();
	const seen = (sessionId: string, piEvent: PiEvent, text = "", workspaceId = "w") =>
		live.observe(event(sessionId, piEvent), workspaceId, () => text);
	seen("s", toolUpdate("quiet", "1"), "quiet-1");
	seen("s", toolUpdate("quiet", "2"), "quiet-2");
	seen("s", toolUpdate("ended", "1"), "ended");
	seen("s", {
		type: "tool_execution_end",
		toolCallId: "ended",
		toolName: "bash",
		result: {},
		isError: false,
	});
	seen("s", message("text_delta", { partial }), "answer");
	seen("s", { type: "message_end", message: partial });
	seen("writing", message("text_delta", { partial }), "writing");
	seen("settled", toolUpdate("t", "1"), "settled");
	seen("settled", { type: "agent_settled", terminal: null });
	seen("deleted", toolUpdate("t", "1"), "deleted");
	live.forgetSession("deleted");
	seen("private", toolUpdate("t", "1"), "private", "not-admitted");

	const socket = fakeSocket();
	const held = new HeldSnapshots(socket, noTimer);
	live.seed(held, (workspaceId) => workspaceId === "w");
	held.watch([]);
	expect(socket.sent).toEqual([]);
	held.watch(["s", "writing", "settled", "deleted", "private"]);
	expect(socket.sent).toEqual(["quiet-2", "writing"]);
});

test("a held tool update keeps the result it was published with, though the tool reuses the object", () => {
	const socket = fakeSocket();
	const held = new HeldSnapshots(socket, noTimer);
	held.watch([]);
	const update = toolUpdate("t1", "progress");
	const published = JSON.stringify({ channel: "pi.event", data: event("s", update) });
	const payload = event("s", update);
	held.deliver(payload, eventFrame(payload));
	const reused = (update as { partialResult: { content: object[]; structuredContent?: object } })
		.partialResult;
	reused.content.push({ type: "image", data: "raw-bytes", mimeType: "image/png" });
	reused.structuredContent = { secret: true };
	expect(held.barrier("s")).toBe(true);
	expect(socket.sent).toEqual([published]);
});

test("a tool update that cannot be serialized is skipped and never throws where it is published", () => {
	const socket = fakeSocket();
	const held = new HeldSnapshots(socket, noTimer);
	const payload = event("s", {
		...toolUpdate("t1", "a"),
		partialResult: { size: 1n },
	} as unknown as PiEvent);
	held.deliver(payload, eventFrame(payload));
	expect(socket.sent).toEqual([]);
});
