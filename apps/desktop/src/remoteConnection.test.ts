import { expect, test } from "bun:test";
import { PROTOCOL_VERSION, WS_CHANNELS } from "@thinkrail/contracts";
import {
	type ProbeSocket,
	probeRemoteHost,
	type RemoteFetch,
	type RemoteWebSocketFactory,
	waitForRemoteHost,
} from "./remoteConnection";

const origin = "http://box.tailnet.ts.net:24242";
const welcome = JSON.stringify({
	channel: WS_CHANNELS.serverWelcome,
	data: { protocolVersion: PROTOCOL_VERSION },
});

function okFetch(calls?: Array<{ input: string; init: RequestInit | undefined }>): RemoteFetch {
	return async (input, init) => {
		calls?.push({ input, init });
		return new Response("ok", { status: 200 });
	};
}

function fakeSocket(behavior: "welcome" | "wrong" | "error" | "hang" = "welcome"): {
	factory: RemoteWebSocketFactory;
	urls: string[];
	sockets: ProbeSocket[];
} {
	const urls: string[] = [];
	const sockets: ProbeSocket[] = [];
	const factory: RemoteWebSocketFactory = (url) => {
		urls.push(url);
		const socket: ProbeSocket = {
			onmessage: null,
			onerror: null,
			onclose: null,
			close: () => {},
		};
		const originalClose = socket.close.bind(socket);
		let closed = false;
		socket.close = () => {
			if (closed) return;
			closed = true;
			originalClose();
		};
		sockets.push(socket);
		if (behavior === "welcome") {
			queueMicrotask(() => socket.onmessage?.({ data: welcome }));
		} else if (behavior === "wrong") {
			queueMicrotask(() =>
				socket.onmessage?.({ data: JSON.stringify({ channel: "other", data: {} }) }),
			);
		} else if (behavior === "error") {
			queueMicrotask(() => socket.onerror?.(new Error("ws failed")));
		}
		return socket;
	};
	return { factory, urls, sockets };
}

test("probes the HTTP origin and requires a ThinkRail server.welcome frame", async () => {
	const calls: Array<{ input: string; init: RequestInit | undefined }> = [];
	const ws = fakeSocket();
	expect(
		await probeRemoteHost(origin, {
			fetchImpl: okFetch(calls),
			socketImpl: ws.factory,
			timeoutMs: 1_000,
		}),
	).toBe(true);
	expect(calls).toHaveLength(1);
	expect(calls[0]?.input).toBe(`${origin}/`);
	expect(calls[0]?.init?.method).toBe("GET");
	expect(calls[0]?.init?.redirect).toBe("manual");
	expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
	expect(ws.urls).toHaveLength(1);
	const wsUrl = new URL(ws.urls[0] as string);
	expect(wsUrl.protocol).toBe("ws:");
	expect(wsUrl.pathname).toBe("/ws");
	expect(wsUrl.searchParams.get("client")).toBe("desktop-launch-probe");
	expect(wsUrl.searchParams.get("protocol")).toBe(String(PROTOCOL_VERSION));
});

test("rejects a page that is not a ThinkRail host", async () => {
	const ws = fakeSocket("wrong");
	expect(
		await probeRemoteHost(origin, {
			fetchImpl: okFetch(),
			socketImpl: ws.factory,
			timeoutMs: 20,
		}),
	).toBe(false);
	const failing = fakeSocket("error");
	expect(
		await probeRemoteHost(origin, {
			fetchImpl: okFetch(),
			socketImpl: failing.factory,
			timeoutMs: 20,
		}),
	).toBe(false);
	const hanging = fakeSocket("hang");
	expect(
		await probeRemoteHost(origin, {
			fetchImpl: okFetch(),
			socketImpl: hanging.factory,
			timeoutMs: 10,
		}),
	).toBe(false);
});

test("rejects a redirect that leaves the selected origin before opening a socket", async () => {
	const ws = fakeSocket();
	const redirecting: RemoteFetch = async () =>
		new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } });
	expect(
		await probeRemoteHost(origin, {
			fetchImpl: redirecting,
			socketImpl: ws.factory,
			timeoutMs: 1_000,
		}),
	).toBe(false);
	expect(ws.urls).toHaveLength(0);
});

test("follows same-origin redirects and still checks server.welcome", async () => {
	const urls: string[] = [];
	let calls = 0;
	const fetchImpl: RemoteFetch = async (input) => {
		urls.push(input);
		calls += 1;
		return calls === 1
			? new Response(null, { status: 302, headers: { location: "/landing" } })
			: new Response("ok", { status: 200 });
	};
	const ws = fakeSocket();
	expect(
		await probeRemoteHost(origin, {
			fetchImpl,
			socketImpl: ws.factory,
			timeoutMs: 1_000,
		}),
	).toBe(true);
	expect(urls).toEqual([`${origin}/`, `${origin}/landing`]);
});

test("reports network errors, non-2xx responses and timeouts as unreachable", async () => {
	const ws = fakeSocket();
	const rejected: RemoteFetch = async () => {
		throw new Error("ECONNREFUSED");
	};
	expect(await probeRemoteHost(origin, { fetchImpl: rejected, socketImpl: ws.factory })).toBe(
		false,
	);
	const missing: RemoteFetch = async () => new Response("missing", { status: 404 });
	expect(await probeRemoteHost(origin, { fetchImpl: missing, socketImpl: ws.factory })).toBe(false);
	const hanging: RemoteFetch = (_input, init) =>
		new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () =>
				reject(new DOMException("aborted", "AbortError")),
			);
		});
	expect(
		await probeRemoteHost(origin, { fetchImpl: hanging, socketImpl: ws.factory, timeoutMs: 10 }),
	).toBe(false);
});

test("retries after the prompt asks to retry and stops when the user quits", async () => {
	let probes = 0;
	let prompts = 0;
	const reachable = await waitForRemoteHost(origin, {
		probe: async () => {
			probes += 1;
			return probes === 3;
		},
		prompt: async (askedOrigin) => {
			expect(askedOrigin).toBe(origin);
			prompts += 1;
			return true;
		},
	});
	expect(reachable).toBe(true);
	expect(probes).toBe(3);
	expect(prompts).toBe(2);

	let stoppedProbes = 0;
	const cancelled = await waitForRemoteHost(origin, {
		probe: async () => {
			stoppedProbes += 1;
			return false;
		},
		prompt: async () => false,
	});
	expect(cancelled).toBe(false);
	expect(stoppedProbes).toBe(1);
});
