import { afterEach, expect, test } from "bun:test";
import {
	type ChannelStream,
	decodeHttpRequestHead,
	encodeHttpResponseHead,
	type HttpHeaders,
} from "@thinkrail/channel";
import { accessCookieNames } from "@thinkrail/contracts";
import { testRelay } from "./testRelay";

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
