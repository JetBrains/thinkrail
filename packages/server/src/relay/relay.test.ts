import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type ChannelStream,
	type ChannelTransport,
	decodeHttpRequestHead,
	encodeHttpResponseHead,
	HTTP_STREAM_KIND,
	type HttpHeaders,
	readStreamMessages,
	writeStreamMessage,
	wsTransport,
} from "@thinkrail/channel";
import { accessCookieNames } from "@thinkrail/contracts";
import { findFreePort } from "@thinkrail/shared/freePort";
import { CLIENT_ADMITTED, SIGNED_IN_HEADER } from "./protocol";
import type { RelaySocket } from "./relay";
import { openedLink, testHostKeys, testRelay } from "./testRelay";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

async function relayWith(...options: Parameters<typeof testRelay>) {
	const relay = await testRelay(...options);
	cleanup.push(() => relay.stop());
	return relay;
}

const headerOf = (stream: ChannelStream, name: string): string =>
	decodeHttpRequestHead(stream.header).headers.find(([header]) => header === name)?.[1] ?? "";

function respond(stream: ChannelStream, status: number, headers: HttpHeaders = []): void {
	void stream.write(encodeHttpResponseHead({ status, headers })).catch(() => {});
}

test("an upload the host answered without reading ends with the answer", async () => {
	const relay = await relayWith();
	const freed: Promise<number>[] = [];
	const { browserUrl } = await relay.host((stream) => {
		freed.push(new Promise((resolve) => stream.onReset(resolve)));
		const empty = headerOf(stream, "x-empty") !== "";
		respond(stream, empty ? 204 : 404);
		stream.end();
	});
	const body = new Uint8Array(1024 * 1024);
	const refused = await fetch(browserUrl, { method: "POST", body });
	expect(refused.status).toBe(404);
	await refused.text();
	const empty = await fetch(browserUrl, { method: "POST", body, headers: { "X-Empty": "1" } });
	expect(empty.status).toBe(204);
	expect(await Promise.all(freed)).toEqual([1011, 1011]);
});

test("two hosts share the relay's address, yet neither sees nor sets the other's credentials", async () => {
	const relay = await relayWith();
	const seen: { cookie: string; upgrade: string }[] = [];
	const alpha = await relay.host((stream) => stream.reset(1002));
	const alphaCookies = accessCookieNames(Number(new URL(alpha.browserUrl).port));
	const beta = await relay.host((stream) => {
		seen.push({ cookie: headerOf(stream, "cookie"), upgrade: headerOf(stream, "upgrade") });
		respond(stream, 200, [
			["set-cookie", `${alphaCookies.owner}=forged; Path=/`],
			["set-cookie", "theme=light; Path=/"],
		]);
		stream.end();
	});
	const { port } = new URL(beta.browserUrl);
	const own = `${accessCookieNames(Number(port)).owner}=beta-session`;
	const headers = { Cookie: `${alphaCookies.owner}=alpha-session; ${own}; theme=dark` };

	const page = await fetch(beta.browserUrl, { headers });
	await fetch(`${beta.browserUrl}/ws`, {
		headers: {
			...headers,
			Connection: "Upgrade",
			Upgrade: "websocket",
			"Sec-WebSocket-Version": "13",
			"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
		},
	});
	expect(seen).toEqual([
		{ cookie: `${own}; theme=dark`, upgrade: "" },
		{ cookie: `${own}; theme=dark`, upgrade: "websocket" },
	]);
	expect(page.headers.getSetCookie()).toEqual(["theme=light; Path=/"]);
});

function socket(url: string, headers: Record<string, string> = {}) {
	const ws = new WebSocket(url.replace(/^http/, "ws"), { headers } as never);
	const waiting: ((message: string) => void)[] = [];
	let closed: number | undefined;
	ws.binaryType = "arraybuffer";
	ws.onmessage = ({ data }) =>
		waiting.shift()?.(typeof data === "string" ? data : new TextDecoder().decode(data));
	ws.onclose = ({ code }) => {
		closed = code;
	};
	cleanup.push(() => ws.close());
	return {
		opened: new Promise<boolean>((resolve) => {
			ws.onopen = () => resolve(true);
			ws.onerror = () => resolve(false);
		}),
		closed: () => closed,
		echo: (text: string) =>
			new Promise<string>((resolve) => {
				waiting.push(resolve);
				ws.send(text);
			}),
	};
}

test("a stranger who uses up the public pages' limits neither cuts nor keeps out signed-in people", async () => {
	const relay = await relayWith({
		limits: {
			anonymousStreams: 4,
			streamsPerAddress: 3,
			anonymousBytesPerMinute: 200_000,
			bytesPerMinutePerAddress: 100_000,
		},
	});
	const held: ChannelStream[] = [];
	const { browserUrl, clientUrl } = await relay.host((stream) => {
		const echo = () => readStreamMessages(stream, 1 << 20, (m) => writeStreamMessage(stream, m));
		if (stream.kind !== HTTP_STREAM_KIND) {
			void writeStreamMessage(stream, CLIENT_ADMITTED);
			echo();
			return;
		}
		const signedIn: HttpHeaders = headerOf(stream, "cookie").includes("=live")
			? [[SIGNED_IN_HEADER, "1"]]
			: [];
		if (headerOf(stream, "upgrade") !== "") {
			respond(stream, 101, signedIn);
			echo();
			return;
		}
		stream.onData(() => {});
		const { path } = decodeHttpRequestHead(stream.header);
		respond(stream, 200, signedIn);
		if (path === "/slow") {
			void stream.write("first bytes").catch(() => {});
			held.push(stream);
			return;
		}
		if (path === "/big") void stream.write(new Uint8Array(150_000)).catch(() => {});
		stream.end();
	});
	const name = accessCookieNames(Number(new URL(browserUrl).port)).owner;
	const owner = { Cookie: `${name}=live` };

	const page = await fetch(browserUrl, { headers: owner });
	expect(page.headers.has(SIGNED_IN_HEADER)).toBe(false);
	const tab = socket(`${browserUrl}/ws`, owner);
	expect(await tab.opened).toBe(true);
	const app = socket(clientUrl);
	expect(await app.opened).toBe(true);
	expect(await app.echo("one")).toBe("one");

	const slow = await Promise.all([1, 2, 3].map(() => fetch(`${browserUrl}/slow`)));
	expect(slow.map(({ status }) => status)).toEqual([200, 200, 200]);
	const claims = { Cookie: `${name}=guess`, [SIGNED_IN_HEADER]: "1" };
	expect((await fetch(browserUrl, { headers: claims })).status).toBe(503);
	expect((await fetch(browserUrl, { headers: owner })).status).toBe(200);
	for (const stream of held) stream.end();
	await Promise.all(slow.map((answer) => answer.arrayBuffer()));

	const cut = await (await fetch(`${browserUrl}/big`)).arrayBuffer().then(
		() => "read",
		() => "cut",
	);
	expect(cut).toBe("cut");
	expect((await fetch(browserUrl)).status).toBe(503);
	expect((await fetch(`${browserUrl}/big`, { headers: owner })).status).toBe(200);
	expect(await tab.echo("still here")).toBe("still here");
	expect(await app.echo("still here")).toBe("still here");
	expect([tab.closed(), app.closed()]).toEqual([undefined, undefined]);
});

/** `body` as a runtime sends it that keeps the connection open when a response body errors. */
function silentOnError(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const { done, value } = await reader.read().catch(() => new Promise<never>(() => {}));
			if (done) controller.close();
			else controller.enqueue(value);
		},
	});
}

test("a download cut at the limit or by a lost host ends for the client, even when its error is not sent", async () => {
	const relay = await relayWith({
		limits: { bytesPerMinutePerAddress: 100_000 },
		listen(port, handlers) {
			const server: Bun.Server<RelaySocket> = Bun.serve<RelaySocket, never>({
				port,
				hostname: "127.0.0.1",
				idleTimeout: 0,
				websocket: handlers.websocket,
				async fetch(req, srv) {
					const response = await handlers.fetch(req, srv);
					return response?.body ? new Response(silentOnError(response.body), response) : response;
				},
			});
			return { port: server.port ?? port, stop: (force) => void server.stop(force) };
		},
	});
	const { browserUrl } = await relay.host((stream) => {
		const path = decodeHttpRequestHead(stream.header).path;
		respond(stream, 200);
		void stream.write(new Uint8Array(path === "/big" ? 150_000 : 10)).catch(() => {});
		if (path === "/lost") setTimeout(() => stream.reset(1011), 50);
	});
	const outcome = async (path: string): Promise<string> => {
		const response = await fetch(`${browserUrl}${path}`);
		return Promise.race([
			response.arrayBuffer().then(
				() => "whole",
				() => "cut",
			),
			Bun.sleep(8_000).then(() => "hangs"),
		]);
	};
	expect(await Promise.all([outcome("/lost"), outcome("/big")])).toEqual(["cut", "cut"]);
}, 15_000);

const ignored = (stream: ChannelStream): void => stream.reset(1002);

function holdPort(port: number): () => void {
	const server = Bun.serve({
		port,
		hostname: "127.0.0.1",
		reusePort: false,
		fetch: () => new Response("another program"),
	});
	let held = true;
	const free = () => {
		if (held) void server.stop(true);
		held = false;
	};
	cleanup.push(free);
	return free;
}

test("a request the browser gives up, or whose upload crosses the limit, frees its place", async () => {
	let clock = Date.now();
	const relay = await relayWith({
		now: () => clock,
		limits: { streamsPerAddress: 1, bytesPerMinutePerAddress: 100_000 },
	});
	const arrived = Promise.withResolvers<void>();
	const reset = Promise.withResolvers<number>();
	const { browserUrl } = await relay.host((stream) => {
		stream.onData(() => {});
		const { method, path } = decodeHttpRequestHead(stream.header);
		if (method === "PUT") return;
		if (path === "/slow") {
			stream.onReset(reset.resolve);
			arrived.resolve();
			return;
		}
		respond(stream, 200);
		stream.end();
	});
	const status = async (path: string, init?: RequestInit): Promise<number> => {
		const response = await fetch(`${browserUrl}${path}`, init);
		await response.arrayBuffer();
		return response.status;
	};

	const abort = new AbortController();
	const given = status("/slow", { signal: abort.signal }).catch(() => "aborted");
	await arrived.promise;
	abort.abort();
	expect(await given).toBe("aborted");
	expect(await reset.promise).toBe(1011);
	expect(await status("/")).toBe(200);

	const upload = { method: "PUT", body: new Uint8Array(200_000) };
	expect(await Promise.race([status("/", upload), Bun.sleep(3_000)])).toBe(503);
	clock += 60_000;
	expect(await status("/")).toBe(200);
});

test("an upload cut at the limit while the answer is on its way ends the answer too", async () => {
	const relay = await relayWith({ limits: { bytesPerMinutePerAddress: 100_000 } });
	const { browserUrl } = await relay.host((stream) => {
		stream.onData(() => {});
		respond(stream, 200);
	});
	const chunks = [new Uint8Array(1_000), new Uint8Array(200_000)];
	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			const chunk = chunks.shift();
			if (chunk?.length === 200_000) await Bun.sleep(100);
			if (chunk) controller.enqueue(chunk);
			else controller.close();
		},
	});
	const download = async (): Promise<void> => {
		await (await fetch(browserUrl, { method: "PUT", body })).arrayBuffer();
	};
	const outcome = download().then(
		() => "whole",
		() => "cut",
	);
	expect(await Promise.race([outcome, Bun.sleep(3_000).then(() => "hangs")])).toBe("cut");
});

test("a socket the host ends is ended back, so neither side keeps its stream", async () => {
	const relay = await relayWith();
	const ended = Promise.withResolvers<string>();
	const { browserUrl } = await relay.host((stream) => {
		stream.onEnd(() => ended.resolve("ended"));
		readStreamMessages(stream, 1 << 20, () => stream.end());
		respond(stream, 101);
	});
	const tab = socket(`${browserUrl}/ws`);
	expect(await tab.opened).toBe(true);
	void tab.echo("replaced");
	expect(await Promise.race([ended.promise, Bun.sleep(2_000).then(() => "left open")])).toBe(
		"ended",
	);
});

test("a malformed message from the host closes the browser's socket and frees its place", async () => {
	const relay = await relayWith({ limits: { streamsPerAddress: 1 } });
	const { browserUrl } = await relay.host((stream) => {
		respond(stream, 101);
		void stream.write(new Uint8Array([0, 0, 0, 1, 9, 0])).catch(() => {});
	});
	for (let visit = 0; visit < 2; visit += 1) {
		const tab = socket(`${browserUrl}/ws`);
		expect(await tab.opened).toBe(true);
		for (let tries = 0; tab.closed() === undefined && tries < 100; tries += 1) await Bun.sleep(10);
		expect(tab.closed()).toBeDefined();
	}
});

test("text counts against the limit by its bytes, both ways", async () => {
	const text = "\u4e2d".repeat(4);
	for (const from of ["host", "browser"]) {
		const relay = await relayWith({ limits: { bytesPerMinutePerAddress: 8 } });
		const { browserUrl } = await relay.host((stream) => {
			readStreamMessages(stream, 1 << 20, () => {});
			respond(stream, 101);
			if (from === "host") void writeStreamMessage(stream, text).catch(() => {});
		});
		const tab = socket(`${browserUrl}/ws`);
		await tab.opened;
		if (from === "browser") void tab.echo(text);
		for (let tries = 0; tab.closed() === undefined && tries < 100; tries += 1) await Bun.sleep(10);
		expect(tab.closed()).toBe(1013);
	}
});

test("a host is given only a port the relay serves: the next one when another program holds the first", async () => {
	const first = await findFreePort(31_000 + Math.floor(Math.random() * 1_000), "127.0.0.1");
	holdPort(first);
	const relay = await relayWith({ hostPorts: { first, last: first + 3 } });
	const { browserUrl } = await relay.host((stream) => {
		respond(stream, 200);
		stream.end();
	});
	expect(Number(new URL(browserUrl).port)).toBeGreaterThan(first);
	expect(await (await fetch(browserUrl)).text()).toBe("");
});

test("a paired host whose port another program took links again only once the port is free", async () => {
	const dir = mkdtempSync(join(tmpdir(), "trpi-relay-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
	const first = await findFreePort(32_000 + Math.floor(Math.random() * 1_000), "127.0.0.1");
	const options = { dir, hostPorts: { first, last: first + 3 } };
	const keys = await testHostKeys();
	const before = await testRelay(options);
	const paired = await before.open(ignored, {
		keys: async () => keys,
		token: before.relay.mintPairingToken().token,
	});
	const { browserUrl } = await openedLink(paired);
	before.stop();

	const free = holdPort(Number(new URL(browserUrl).port));
	const after = await relayWith(options);
	const link = await after.open(ignored, {
		keys: async () => keys,
		backoff: { initialMs: 20, maxMs: 40 },
	});
	const seen: string[] = [];
	link.onState((state) => seen.push(state.kind));
	for (let tries = 0; seen.length < 6 && tries < 200; tries += 1) await Bun.sleep(10);
	expect(new Set(seen)).toEqual(new Set(["connecting", "waiting"]));
	free();
	expect((await openedLink(link)).browserUrl).toBe(browserUrl);
});

test("a waiting process never pushes out a link that opened while it was asking", async () => {
	const relay = await relayWith();
	const keys = await testHostKeys();
	const own = { keys: async () => keys, standbyMs: 50 };
	const lastMessage = Promise.withResolvers<() => void>();
	let sent = 0;
	let dials = 0;
	const held = (url: string): ChannelTransport => {
		const inner = wsTransport(new WebSocket(url));
		dials += 1;
		if (dials !== 2) return inner;
		return {
			...inner,
			send(bytes) {
				sent += 1;
				if (sent === 3) lastMessage.resolve(() => inner.send(bytes));
				else inner.send(bytes);
			},
		};
	};
	const waiting = await relay.open(ignored, {
		...own,
		connect: held,
		token: relay.relay.mintPairingToken().token,
	});
	await openedLink(waiting);
	const passing = await relay.open(ignored, own);
	await openedLink(passing);
	passing.close();
	const release = await lastMessage.promise;
	const active = await relay.open(ignored, own);
	await openedLink(active);
	release();
	await Bun.sleep(300);
	expect([active.state.kind, waiting.state.kind]).toEqual(["open", "replaced"]);
});

test("a host the relay cannot forget on disk stays paired and linked, and is told so", async () => {
	const relay = await relayWith();
	const link = await relay.open(ignored, { token: relay.relay.mintPairingToken().token });
	await openedLink(link);
	const file = join(relay.dir, "hosts.json");
	rmSync(file);
	mkdirSync(file);
	expect(await link.unpair(2_000)).toBe(false);
	expect(link.state.kind).toBe("open");
	expect(relay.relay.hosts()).toEqual([expect.objectContaining({ online: true })]);
	rmSync(file, { recursive: true });
	expect(await link.unpair(2_000)).toBe(true);
	expect(relay.relay.hosts()).toEqual([]);
});
