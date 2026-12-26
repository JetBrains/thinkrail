import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { connect } from "node:net";
import { text } from "node:stream/consumers";
import {
	bytesToBase64Url,
	type ChannelRelease,
	encodeChannelAdmission,
	SPEECH_SOCKET_ROUTE,
} from "@thinkrail/contracts";
import { utf8 } from "../bytes";
import type { ChannelStream } from "../channel";
import { testIdentity } from "../fixtures/identity";
import { acceptChannel, connectChannel } from "../handshake";
import { decodeHttpRequestHead, encodeHttpResponseHead, HTTP_STREAM_KIND } from "../http";
import { writeStreamMessage } from "../messages";
import { memoryTransportPair } from "../transport";
import { type EntryPoint, serveEntryPoint } from "./entryPoint";
import { type HostLink, openHostLink } from "./hostLink";

const RELEASE: ChannelRelease = { version: "1.0.0", protocolVersion: 1 };
const cleanup: (() => void)[] = [];
let entry: EntryPoint;
let cookie: string;
let authority: string;
let otherPort: string;
let opened = 0;

function answerAsHost(stream: ChannelStream): void {
	opened += 1;
	if (stream.kind !== HTTP_STREAM_KIND) {
		void writeStreamMessage(stream, "host");
		return;
	}
	void stream.write(encodeHttpResponseHead({ status: 200, headers: [] }));
	void stream.write(utf8("host"));
	if (decodeHttpRequestHead(stream.header).path === "/lost") {
		setTimeout(() => stream.reset(1011), 50);
		return;
	}
	stream.end();
}

beforeAll(async () => {
	const identity = await testIdentity();
	const link = openHostLink({
		route: "https://host.example:4443",
		pins: {
			signingPublicKey: bytesToBase64Url(identity.keys.signingPublicKey),
			channelPublicKey: bytesToBase64Url(identity.keys.staticPublicKey),
		},
		deviceKeys: (await testIdentity()).keys,
		release: RELEASE,
		connect() {
			const [device, host] = memoryTransportPair();
			void acceptChannel({
				transport: host,
				keys: identity.keys,
				admit: async () => ({ ok: true, payload: encodeChannelAdmission({ release: RELEASE }) }),
			}).then((channel) => channel.onStream(answerAsHost));
			return device;
		},
	});
	cleanup.push(() => link.close());
	entry = serveEntryPoint(link);
	cleanup.push(() => entry.stop());
	const landing = await fetch(entry.url, { redirect: "manual" });
	cookie = (landing.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	authority = `127.0.0.1:${entry.port}`;
	otherPort = `http://127.0.0.1:${entry.port === 65535 ? 1 : entry.port + 1}`;
});

afterAll(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});

const ClientWebSocket = WebSocket as unknown as new (
	url: string,
	options: { headers: Record<string, string> },
) => WebSocket;

function socket(path: string, headers: Record<string, string>): Promise<string> {
	const client = new ClientWebSocket(`ws://${authority}${path}`, {
		headers: { Cookie: cookie, ...headers },
	});
	return new Promise<string>((resolve) => {
		client.onmessage = (event) => resolve(String(event.data));
		client.onerror = () => resolve("refused");
		client.onclose = () => resolve("refused");
	}).finally(() => client.close());
}

async function request(method: string, headers: Record<string, string>): Promise<number> {
	const response = await fetch(`${entry.origin}/attachments/a.txt`, {
		method,
		headers: { Cookie: cookie, ...headers },
	});
	await response.arrayBuffer();
	return response.status;
}

const SOCKETS = ["/ws", SPEECH_SOCKET_ROUTE];
const METHODS = ["GET", "HEAD", "PUT", "POST", "DELETE", "OPTIONS"];

describe("a credentialed request the entry point serves", () => {
	const served: [string, () => Record<string, string>][] = [
		["its own page's", () => ({ Origin: entry.origin, "Sec-Fetch-Site": "same-origin" })],
		["one without an Origin", () => ({})],
		["a top-level page load", () => ({ "Sec-Fetch-Site": "none", "Sec-Fetch-Dest": "document" })],
	];
	for (const [name, headers] of served) {
		test(name, async () => {
			for (const path of SOCKETS) expect(await socket(path, headers()), path).toBe("host");
			for (const method of METHODS) expect(await request(method, headers()), method).toBe(200);
		});
	}
});

test("a download the host breaks off fails for the page", async () => {
	const response = await fetch(`${entry.origin}/lost`, { headers: { Cookie: cookie } });
	expect(response.status).toBe(200);
	expect(
		await response.arrayBuffer().then(
			() => "whole",
			() => "cut",
		),
	).toBe("cut");
});

test("a request waits 12 s for the host, past the usual idle timeout of a server", async () => {
	const waiting = serveEntryPoint({
		state: { kind: "connecting", attempt: 0 },
		onState: () => () => {},
		channel: async () => {
			await Bun.sleep(12_000);
			throw new Error("the host is gone");
		},
		close() {},
	});
	cleanup.push(() => waiting.stop());
	const landing = await fetch(waiting.url, { redirect: "manual" });
	const page = await fetch(waiting.origin, {
		headers: { Cookie: landing.headers.get("set-cookie") ?? "" },
	});
	expect(page.status).toBe(502);
}, 20_000);

/** An entry point whose link waits until `restore`; `opened` lists the streams its host then got. */
async function offlineEntry() {
	const [identity, device] = await Promise.all([testIdentity(), testIdentity()]);
	const { signingPublicKey, staticPublicKey } = identity.keys;
	const [a, b] = memoryTransportPair();
	const [channel, host] = await Promise.all([
		connectChannel({
			transport: a,
			keys: device.keys,
			expect: { signingPublicKey, staticPublicKey },
		}),
		acceptChannel({ transport: b, keys: identity.keys, admit: async () => ({ ok: true }) }),
	]);
	const opened: string[] = [];
	host.onStream((stream) => {
		opened.push(`${stream.kind} ${decodeHttpRequestHead(stream.header).path}`);
		answerAsHost(stream);
	});
	const back = Promise.withResolvers<typeof channel>();
	let waiting = 0;
	const link: HostLink = {
		state: { kind: "connecting", attempt: 0 },
		onState: () => () => {},
		channel: (signal) => {
			waiting += 1;
			signal?.addEventListener("abort", () => {
				waiting -= 1;
			});
			return back.promise;
		},
		close() {},
	};
	const offline = serveEntryPoint(link);
	cleanup.push(() => offline.stop());
	const landing = await fetch(offline.url, { redirect: "manual" });
	const headers = { Cookie: (landing.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
	return {
		origin: offline.origin,
		headers,
		opened,
		page: () => new ClientWebSocket(`${offline.origin.replace("http", "ws")}/ws`, { headers }),
		async waits(count: number) {
			while (waiting !== count) await Bun.sleep(5);
		},
		restore: () => back.resolve(channel),
		stopped: () => back.reject(new Error("stopped")),
	};
}

test("a page's socket opens only once the link is back, so nothing it sends waits here", async () => {
	const entry = await offlineEntry();
	const page = entry.page();
	const first = new Promise((resolve) => {
		page.onmessage = (event) => resolve(event.data);
	});
	await entry.waits(1);
	await Bun.sleep(100);
	expect(page.readyState).toBe(WebSocket.CONNECTING);
	entry.restore();
	expect(await first).toBe("host");
	page.close();
});

test("a socket the page gives up on no longer waits for the link", async () => {
	const entry = await offlineEntry();
	const page = entry.page();
	await entry.waits(1);
	page.close();
	await entry.waits(0);
	entry.restore();
	expect(entry.opened).toEqual([]);
});

test("a page's socket is refused once the link stopped", async () => {
	const entry = await offlineEntry();
	const page = entry.page();
	const closed = new Promise((resolve) => {
		page.onclose = () => resolve("closed");
	});
	await entry.waits(1);
	entry.stopped();
	expect(await closed).toBe("closed");
	expect(entry.opened).toEqual([]);
});

test("what a page gives up while the link is down never reaches the host", async () => {
	const entry = await offlineEntry();
	const giveUp = new AbortController();
	const upload = fetch(`${entry.origin}/attachments/a.txt`, {
		method: "PUT",
		headers: entry.headers,
		body: "secret",
		signal: giveUp.signal,
	}).then(
		() => "answered",
		() => "aborted",
	);
	const page = entry.page();
	await entry.waits(2);
	giveUp.abort();
	page.close();
	expect(await upload).toBe("aborted");
	await Bun.sleep(100);
	entry.restore();
	const after = await fetch(`${entry.origin}/after`, { headers: entry.headers });
	expect(await after.text()).toBe("host");
	expect(entry.opened).toEqual(["http /after"]);
});

test("the landing redirect stays on this origin, whatever the path looks like", async () => {
	const client = connect(entry.port, "127.0.0.1");
	const { search } = new URL(entry.url);
	client.write(
		`GET //elsewhere.example/x${search} HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\n\r\n`,
	);
	const answer = await text(client);
	expect(answer).toStartWith("HTTP/1.1 302");
	expect(answer).toMatch(/^location: \/elsewhere\.example\/x\r$/im);
});

describe("a credentialed request that never reaches the host", () => {
	const refused: [string, () => Record<string, string>][] = [
		["from another loopback port", () => ({ Origin: otherPort })],
		["from an opaque origin", () => ({ Origin: "null" })],
		["from a website", () => ({ Origin: "https://evil.example" })],
		["from localhost", () => ({ Origin: `http://localhost:${entry.port}` })],
		["from https on its port", () => ({ Origin: `https://${authority}` })],
		[
			"to a rebound name",
			() => ({
				Host: `evil.example:${entry.port}`,
				Origin: `http://evil.example:${entry.port}`,
			}),
		],
		["to a rebound name without an Origin", () => ({ Host: `evil.example:${entry.port}` })],
		["to another port's Host", () => ({ Host: new URL(otherPort).host })],
		["embedded by another loopback port", () => ({ "Sec-Fetch-Site": "same-site" })],
		[
			"framed through another site's redirect",
			() => ({ "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Dest": "iframe" }),
		],
		[
			"loaded as a script through another site's redirect",
			() => ({ "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Dest": "script" }),
		],
	];
	for (const [name, headers] of refused) {
		test(name, async () => {
			const before = opened;
			for (const path of SOCKETS) expect(await socket(path, headers()), path).toBe("refused");
			for (const method of METHODS) expect(await request(method, headers()), method).toBe(403);
			expect(opened).toBe(before);
		});
	}

	test("with the credential in the URL", async () => {
		const response = await fetch(entry.url, {
			headers: { Origin: otherPort },
			redirect: "manual",
		});
		expect(response.status).toBe(403);
		expect(response.headers.get("set-cookie")).toBeNull();
	});
});
