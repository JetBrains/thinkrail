import { afterEach, beforeEach, expect, test } from "bun:test";
import { WsTransport } from "./transport";

const watch = { idleMs: 60, answerMs: 60, slowestBytesPerMs: 1 };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(done: () => boolean): Promise<void> {
	while (!done()) await wait(5);
}

/** A socket whose network may go silent: its `close()` then ends only when the test says so. */
class Socket {
	static readonly OPEN = 1;
	static all: Socket[] = [];
	static onNext: ((socket: Socket) => void) | null = null;
	readyState = 0;
	bufferedAmount = 0;
	answers = true;
	closing = false;
	sent: Record<string, unknown>[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	onclose: (() => void) | null = null;

	constructor() {
		Socket.all.push(this);
		Socket.onNext?.(this);
	}
	send(frame: string): void {
		const message = JSON.parse(frame);
		this.sent.push(message);
		this.bufferedAmount += frame.length;
		setTimeout(() => {
			this.bufferedAmount -= frame.length;
		});
		if (message.ping && this.answers) queueMicrotask(() => this.receive({ pong: true }));
	}
	receive(message: unknown): void {
		this.onmessage?.({ data: JSON.stringify(message) });
	}
	open(pings = true): void {
		this.readyState = Socket.OPEN;
		this.onopen?.();
		const data = { protocolVersion: 155, projects: [], ...(pings ? { pings } : {}) };
		this.receive({ channel: "server.welcome", data });
	}
	close(): void {
		this.closing = true;
		this.readyState = 2;
	}
	get pinged(): number {
		return this.sent.filter((message) => message.ping).length;
	}
}

const original = globalThis.WebSocket;
let statuses: string[];
let transport: WsTransport;
const latest = () => Socket.all.at(-1) as Socket;

beforeEach(() => {
	Socket.all = [];
	Socket.onNext = null;
	const seen: string[] = [];
	statuses = seen;
	globalThis.WebSocket = Socket as unknown as typeof WebSocket;
	transport = new WsTransport({
		url: "ws://localhost/ws",
		watch,
		onStatus: (status) => seen.push(status),
	});
	transport.connect();
});
afterEach(() => {
	transport.connect = () => {};
	for (const socket of Socket.all) socket.onclose?.();
	globalThis.WebSocket = original;
});

test("a silent connection is replaced although its close never ends, and a message sent meanwhile arrives", async () => {
	const dead = latest();
	dead.open();
	dead.answers = false;
	await wait(30);
	const replacement = new Promise<Socket>((resolve) => {
		Socket.onNext = resolve;
	});
	const reply = transport.request("session.prompt", { sessionId: "s", text: "hi" });
	const next = await replacement;
	expect(statuses.slice(0, 3)).toEqual(["connecting", "connected", "disconnected"]);
	expect(dead.closing).toBe(true);
	next.open();
	const prompts = [dead, next].map((socket) => socket.sent.filter((frame) => frame.method));
	expect(prompts[1]).toEqual(prompts[0]);
	const id = prompts[1]?.[0]?.id;
	dead.receive({ id, ok: false, error: "from the connection that is gone" });
	dead.onclose?.();
	next.receive({ id, ok: true, result: { ok: true } });
	expect(await reply).toEqual({ ok: true });
	expect(statuses.at(-1)).toBe("connected");
	expect(Socket.all).toHaveLength(2);
});

test("an idle connection stays, asking once per silence, and traffic asks for nothing", async () => {
	latest().open();
	await wait(300);
	const { pinged } = latest();
	expect(pinged).toBeGreaterThanOrEqual(2);
	expect(pinged).toBeLessThanOrEqual(5);
	latest().answers = false;
	for (let push = 0; push < 12; push += 1) {
		latest().receive({ channel: "pi.event", data: {} });
		await wait(20);
	}
	expect(latest().pinged).toBeLessThanOrEqual(pinged + 1);
	expect(statuses).toEqual(["connecting", "connected"]);
});

test("a host that offers no pings is never asked, nor given up on", async () => {
	latest().open(false);
	latest().answers = false;
	transport.probe();
	await wait(250);
	expect(latest().pinged).toBe(0);
	expect(statuses).toEqual(["connecting", "connected"]);
});

test("a large message on its way keeps the connection for as long as a slow link needs", async () => {
	latest().open();
	latest().answers = false;
	latest().receive({ incoming: 300 });
	await wait(300);
	expect(statuses).toEqual(["connecting", "connected"]);
	await wait(250);
	expect(statuses.at(-1)).toBe("disconnected");
});

test("the wait for a large message ends when it is here, so a silence after it shows as lost on time", async () => {
	const socket = latest();
	socket.open();
	socket.answers = false;
	socket.receive({ incoming: 2_000 });
	await until(() => socket.pinged === 1);
	socket.receive({ channel: "pi.event", data: {} });
	socket.receive({ pong: true });
	await wait(600);
	expect(socket.pinged).toBe(2);
	expect(statuses).toContain("disconnected");
});

test("a large message announced after the question ends its wait the same way", async () => {
	const socket = latest();
	socket.open();
	socket.answers = false;
	transport.probe();
	socket.receive({ incoming: 2_000 });
	await wait(100);
	socket.receive({ channel: "pi.event", data: {} });
	await wait(600);
	expect(statuses).toContain("disconnected");
});

test("an upload that moves keeps the connection", async () => {
	const socket = latest();
	socket.open();
	socket.answers = false;
	socket.bufferedAmount = 1_000;
	for (let left = 900; left > 0; left -= 100) {
		await wait(35);
		socket.bufferedAmount = left;
	}
	expect(statuses).toEqual(["connecting", "connected"]);
	await wait(200);
	expect(statuses.at(-1)).toBe("disconnected");
});

test("the question itself leaving the page does not count as an upload that moves", async () => {
	latest().open();
	latest().answers = false;
	await wait(10);
	transport.probe();
	await wait(100);
	expect(statuses.at(-1)).toBe("disconnected");
});

test("a page that woke asks at once", async () => {
	latest().open();
	latest().answers = false;
	await wait(10);
	transport.probe();
	transport.probe();
	expect(latest().pinged).toBe(1);
	await wait(90);
	expect(statuses.at(-1)).toBe("disconnected");
});

test("a first message that is announced as large is waited for, but not without end", async () => {
	const socket = latest();
	socket.readyState = Socket.OPEN;
	socket.onopen?.();
	socket.receive({ incoming: 200 });
	await wait(150);
	expect(statuses).toEqual(["connecting", "connected"]);
	await wait(180);
	expect(statuses).toEqual(["connecting", "connected", "disconnected"]);
});

test("a connection that never opens is tried again", async () => {
	const stuck = latest();
	await wait(90);
	expect(statuses).toEqual(["connecting", "disconnected"]);
	expect(stuck.closing).toBe(true);
});

test("a connection that opens and then stays silent is tried again", async () => {
	const stuck = latest();
	stuck.readyState = Socket.OPEN;
	stuck.onopen?.();
	await wait(90);
	expect(statuses).toEqual(["connecting", "connected", "disconnected"]);
	expect(stuck.closing).toBe(true);
});
