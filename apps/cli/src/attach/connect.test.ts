import { afterAll, beforeAll, expect, test } from "bun:test";
import { createServer, type Server, type Socket } from "node:net";
import { createSecureContext, createServer as createTlsServer } from "node:tls";
import { PROTOCOL_VERSION } from "@thinkrail/contracts";
import { version } from "@thinkrail/shared/version";
import { localConnect, refuseOtherRelease } from "./connect";

const LIVENESS = { keepaliveMs: 20, deadMs: 100 };
const sockets: Socket[] = [];
let host: Bun.Server<undefined>;
let line: Server;
let origin: string;
let frozen = false;
let deaf = false;

beforeAll(async () => {
	host = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (req, server) =>
			server.upgrade(req) ? undefined : new Response("no upgrade", { status: 400 }),
		websocket: {
			open: (socket) => void socket.subscribe("ticks"),
			message: (socket, text) => void socket.send(text),
		},
	});
	line = createServer((client) => {
		sockets.push(client);
		client.on("error", () => {});
		if (frozen) return;
		const upstream = Bun.connect({
			hostname: "127.0.0.1",
			port: host.port ?? 0,
			socket: {
				data: (_socket, bytes) => void (frozen || client.write(bytes)),
			},
		});
		client.on("data", async (bytes) => {
			if (!frozen && !deaf) (await upstream).write(bytes);
		});
	});
	await new Promise<void>((resolve) => line.listen(0, "127.0.0.1", resolve));
	origin = `http://127.0.0.1:${(line.address() as { port: number }).port}`;
});
afterAll(() => {
	for (const socket of sockets) socket.destroy();
	line.close();
	host.stop(true);
});

function open() {
	const closes: string[] = [];
	const received: string[] = [];
	const transport = localConnect(origin, "token", { liveness: LIVENESS })("/ws", {
		message: (text) => received.push(text),
		close: (reason) => closes.push(reason),
	});
	return { transport, closes, received };
}

test("a connection that freezes ends, and one that answers pings stays", async () => {
	frozen = false;
	const { transport, closes, received } = open();
	await Bun.sleep(300);
	expect(closes).toEqual([]);
	transport.send("hello");
	await Bun.sleep(20);
	expect(received).toEqual(["hello"]);
	frozen = true;
	await Bun.sleep(200);
	expect(closes[0]).toBe("the host stopped answering");
});

test("a connection that still brings messages but takes none ends", async () => {
	frozen = false;
	const { transport, closes, received } = open();
	const until = async (check: () => boolean): Promise<void> => {
		for (let tries = 0; !check() && tries < 100; tries += 1) await Bun.sleep(20);
	};
	await until(() => {
		transport.send("hello");
		return received.length > 0;
	});
	deaf = true;
	const ticks = setInterval(() => host.publish("ticks", "tick"), 10);
	try {
		await until(() => closes.length > 0);
		expect(received).toContain("tick");
		expect(closes[0]).toBe("the host stopped answering");
	} finally {
		clearInterval(ticks);
		deaf = false;
	}
});

test("a connection that never opens ends too", async () => {
	frozen = true;
	const { closes } = open();
	await Bun.sleep(200);
	expect(closes[0]).toBe("the host stopped answering");
});

test("an https host is reached where it listens, by the name its certificate holds", async () => {
	const asked = Promise.withResolvers<string>();
	const secure = createTlsServer({
		SNICallback: (name, done) => {
			asked.resolve(name);
			done(null, createSecureContext());
		},
	});
	secure.on("tlsClientError", () => {});
	await new Promise<void>((resolve) => secure.listen(0, "127.0.0.1", resolve));
	const { port } = secure.address() as { port: number };
	const transport = localConnect(`https://127.0.0.1:${port}`, "token", {
		serverName: "host.example.com",
	})("/ws", { message: () => {}, close: () => {} });
	expect(await asked.promise).toBe("host.example.com");
	transport.close();
	secure.close();
});

test("two source builds work together, also when the host sends no version", () => {
	const refuse = refuseOtherRelease({ version, protocolVersion: PROTOCOL_VERSION });
	expect(refuse({ protocolVersion: PROTOCOL_VERSION })).toBeNull();
	expect(refuse({ protocolVersion: PROTOCOL_VERSION, appVersion: version })).toBeNull();
});

test("a refusal names what differs and the side to update", () => {
	const refuse = refuseOtherRelease({ version, protocolVersion: PROTOCOL_VERSION });
	expect(refuse({ protocolVersion: PROTOCOL_VERSION, appVersion: "9.9.9" })).toBe(
		`The host runs 9.9.9, this CLI ${version}: update the older one.`,
	);
	const older = PROTOCOL_VERSION - 1;
	expect(refuse({ protocolVersion: older, appVersion: version })).toBe(
		`The host runs ${version} (protocol ${older}), this CLI ${version} (protocol ${PROTOCOL_VERSION}): update the host.`,
	);
	expect(refuse({ protocolVersion: PROTOCOL_VERSION + 1, appVersion: version })).toContain(
		": update this CLI.",
	);
});
