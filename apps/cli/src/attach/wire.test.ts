import { expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@thinkrail/contracts";
import { createWireClient, type WireEvents, WireRequestError } from "./wire";

interface FakeConnection {
	readonly path: string;
	readonly sent: unknown[];
	readonly events: WireEvents;
	closed: boolean;
}

function fakeHost() {
	const connections: FakeConnection[] = [];
	const connect = (path: string, events: WireEvents) => {
		const connection: FakeConnection = { path, sent: [], events, closed: false };
		connections.push(connection);
		return {
			send: (text: string) => connection.sent.push(JSON.parse(text)),
			close: () => {
				connection.closed = true;
			},
		};
	};
	const last = (): FakeConnection => {
		const connection = connections.at(-1);
		if (!connection) throw new Error("no connection");
		return connection;
	};
	const welcome = () =>
		last().events.message(
			JSON.stringify({
				channel: "server.welcome",
				data: { protocolVersion: PROTOCOL_VERSION, projects: [] },
			}),
		);
	return { connect, connections, last, welcome };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("requests wait for the welcome, replies are acked, pushes reach listeners", async () => {
	const host = fakeHost();
	const wire = createWireClient(host.connect, { clientId: "cli" });
	expect(host.last().path).toBe(`/ws?client=cli&protocol=${PROTOCOL_VERSION}`);
	const pushes: unknown[] = [];
	wire.onPush((channel, data) => pushes.push([channel, data]));
	const reply = wire.request("project.list", {});
	expect(host.last().sent).toEqual([]);
	host.welcome();
	expect(host.last().sent).toEqual([
		{ resume: ["cli:1"] },
		{ id: "cli:1", method: "project.list", params: {} },
	]);
	host.last().events.message(JSON.stringify({ id: "cli:1", ok: true, result: [] }));
	expect(await reply).toEqual([]);
	await settle();
	expect(host.last().sent.at(-1)).toEqual({ ack: ["cli:1"] });
	host.last().events.message(JSON.stringify({ channel: "session.state", data: { x: 1 } }));
	expect(pushes.at(-1)).toEqual(["session.state", { x: 1 }]);
	wire.close();
});

test("a host error carries its code", async () => {
	const host = fakeHost();
	const wire = createWireClient(host.connect, { clientId: "cli" });
	host.welcome();
	const reply = wire.request("session.prompt", { sessionId: "s", text: "hi" });
	host
		.last()
		.events.message(
			JSON.stringify({ id: "cli:1", ok: false, error: "denied", errorCode: "ACCESS_DENIED" }),
		);
	const error = await reply.catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(WireRequestError);
	expect((error as WireRequestError).code).toBe("ACCESS_DENIED");
	wire.close();
});

test("a request in flight when the connection drops is replayed under its id after the next welcome", async () => {
	const host = fakeHost();
	const statuses: string[] = [];
	const wire = createWireClient(host.connect, {
		clientId: "cli",
		reconnect: { initialMs: 1, maxMs: 1 },
	});
	wire.onStatus((status) => statuses.push(status.kind));
	host.welcome();
	const reply = wire.request("session.steer", { sessionId: "s", text: "go" });
	host.last().events.close("network");
	await Bun.sleep(10);
	expect(host.connections).toHaveLength(2);
	host.welcome();
	expect(host.last().sent).toEqual([
		{ resume: ["cli:1"] },
		{ id: "cli:1", method: "session.steer", params: { sessionId: "s", text: "go" } },
	]);
	host.last().events.message(JSON.stringify({ id: "cli:1", ok: true, result: { ok: true } }));
	expect(await reply).toEqual({ ok: true });
	expect(statuses).toEqual(["open", "closed", "connecting", "open"]);
	wire.close();
	expect(host.last().closed).toBe(true);
});

test("a final close fails what is pending and stops reconnecting", async () => {
	const host = fakeHost();
	const wire = createWireClient(host.connect, { reconnect: { initialMs: 1, maxMs: 1 } });
	const reply = wire.request("project.list", {});
	host.last().events.close("The host refused this device", true);
	await expect(reply).rejects.toThrow("The host refused this device");
	await Bun.sleep(10);
	expect(host.connections).toHaveLength(1);
	await expect(wire.request("project.list", {})).rejects.toThrow("closed");
});

test("a request without an answer tells whether the host may still carry it out", async () => {
	const host = fakeHost();
	const wire = createWireClient(host.connect, { reconnect: { initialMs: 1, maxMs: 1 } });
	const failure = (request: Promise<unknown>) => request.catch((error: unknown) => error);
	const prompt = () => failure(wire.request("session.prompt", { sessionId: "s", text: "x" }, 20));
	expect(await prompt()).toMatchObject({ name: "WireTimeoutError", reached: false });
	host.welcome();
	const sent = prompt();
	host.last().events.close("frozen");
	expect(await sent).toMatchObject({ name: "WireTimeoutError", reached: true });
	wire.close();
});
