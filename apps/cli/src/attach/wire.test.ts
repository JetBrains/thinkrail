import { expect, test } from "bun:test";
import { PROTOCOL_VERSION, WS_MAX_FRAME_BYTES } from "@thinkrail/contracts";
import { refuseOtherRelease } from "./connect";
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
	const welcome = (release: { protocolVersion?: number; appVersion?: string } = {}) =>
		last().events.message(
			JSON.stringify({
				channel: "server.welcome",
				data: { protocolVersion: PROTOCOL_VERSION, projects: [], ...release },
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

const release = { version: "1.2.3", protocolVersion: PROTOCOL_VERSION };

test.each([
	["version", { appVersion: "1.2.2" }, "update the older one"],
	["protocol", { appVersion: "1.2.3", protocolVersion: PROTOCOL_VERSION - 1 }, "update the host"],
	["source build", {}, "update the older one"],
])("a host of another %s is sent nothing and ends the client", async (_what, other, advice) => {
	const host = fakeHost();
	const wire = createWireClient(host.connect, { refuse: refuseOtherRelease(release) });
	const statuses: string[] = [];
	wire.onStatus((status) => statuses.push(status.kind));
	const reply = wire.request("project.list", {}).catch((error: Error) => error.message);
	host.welcome(other);
	expect(host.last().sent).toEqual([]);
	expect(await reply).toContain(advice);
	expect(host.last().closed).toBe(true);
	expect(statuses).toEqual(["closed"]);
	expect(wire.status).toMatchObject({ kind: "closed", final: true });
});

test("a message in flight is not replayed to a host that came back as another release", async () => {
	const host = fakeHost();
	const wire = createWireClient(host.connect, {
		refuse: refuseOtherRelease(release),
		reconnect: { initialMs: 1, maxMs: 1 },
	});
	host.welcome({ appVersion: "1.2.3" });
	const reply = wire
		.request("session.steer", { sessionId: "s", text: "go" })
		.catch((error: Error) => error.message);
	expect(host.last().sent).toHaveLength(2);
	host.last().events.close("network");
	await Bun.sleep(10);
	expect(host.connections).toHaveLength(2);
	host.welcome({ appVersion: "1.3.0" });
	expect(host.last().sent).toEqual([]);
	expect(await reply).toContain("The host runs 1.3.0");
	await Bun.sleep(10);
	expect(host.connections).toHaveLength(2);
});

test("a request a listener makes on the welcome goes out once", async () => {
	const host = fakeHost();
	const wire = createWireClient(host.connect, { clientId: "cli" });
	wire.onStatus((status) => {
		if (status.kind === "open") void wire.request("session.stateList", {}).catch(() => {});
	});
	host.welcome();
	expect(host.last().sent).toEqual([
		{ resume: [] },
		{ id: "cli:1", method: "session.stateList", params: {} },
	]);
	wire.close();
});

test("a request over the frame limit, counted in bytes, is refused and never queued", async () => {
	const host = fakeHost();
	const wire = createWireClient(host.connect, { clientId: "cli" });
	const text = "é".repeat(WS_MAX_FRAME_BYTES / 2);
	const error = await wire
		.request("session.prompt", { sessionId: "s", text })
		.catch((caught: unknown) => caught);
	expect(error).toMatchObject({ code: "FRAME_TOO_LARGE" });
	host.welcome();
	expect(host.last().sent).toEqual([{ resume: [] }]);
	wire.close();
});
