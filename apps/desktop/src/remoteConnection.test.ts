import { expect, test } from "bun:test";
import { probeRemoteHost, type RemoteFetch, waitForRemoteHost } from "./remoteConnection";

const origin = "http://box.tailnet.ts.net:24242";

test("probes the host origin and treats a 2xx response as reachable", async () => {
	const calls: Array<{ input: string; init: RequestInit | undefined }> = [];
	const fetchImpl: RemoteFetch = async (input, init) => {
		calls.push({ input, init });
		return new Response("ok", { status: 200 });
	};
	expect(await probeRemoteHost(origin, { fetchImpl, timeoutMs: 1_000 })).toBe(true);
	expect(calls).toHaveLength(1);
	expect(calls[0]?.input).toBe(`${origin}/`);
	expect(calls[0]?.init?.method).toBe("GET");
	expect(calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
});

test("reports network errors, non-2xx responses and timeouts as unreachable", async () => {
	const rejected: RemoteFetch = async () => {
		throw new Error("ECONNREFUSED");
	};
	expect(await probeRemoteHost(origin, { fetchImpl: rejected })).toBe(false);
	const missing: RemoteFetch = async () => new Response("missing", { status: 404 });
	expect(await probeRemoteHost(origin, { fetchImpl: missing })).toBe(false);
	const hanging: RemoteFetch = (_input, init) =>
		new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () =>
				reject(new DOMException("aborted", "AbortError")),
			);
		});
	expect(await probeRemoteHost(origin, { fetchImpl: hanging, timeoutMs: 10 })).toBe(false);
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
