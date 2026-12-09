import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { createPublicKey, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { p256Jwk } from "./keys";
import { type SendWebPushOptions, sendWebPush, type WebPushFetch } from "./send";
import { createTestReceiver } from "./testReceiver";
import { loadVapidKeys, type VapidKeys } from "./vapid";

interface ReceivedPush {
	method: string;
	path: string;
	headers: Headers;
	body: Buffer;
}

const PUSH_ORIGIN = "https://push.example.net";
const SUBJECT = "mailto:owner@example.com";
const NOW = Date.UTC(2026, 4, 6, 7, 8, 9);

let service: ReturnType<typeof Bun.serve>;
let received: ReceivedPush[] = [];
let replyStatus = 201;
let root: string;
let keys: VapidKeys;

beforeAll(() => {
	service = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			received.push({
				method: request.method,
				path: new URL(request.url).pathname,
				headers: request.headers,
				body: Buffer.from(await request.arrayBuffer()),
			});
			return new Response(replyStatus === 201 ? null : "refused", { status: replyStatus });
		},
	});
});

afterAll(async () => {
	await service.stop(true);
});

beforeEach(() => {
	received = [];
	replyStatus = 201;
	root = mkdtempSync(join(tmpdir(), "thinkrail-push-send-"));
	keys = loadVapidKeys(join(root, "push"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

const toFakeService: WebPushFetch = (url, init) =>
	fetch(url.replace(PUSH_ORIGIN, service.url.origin), init);

function push(overrides: Partial<SendWebPushOptions> & Pick<SendWebPushOptions, "subscription">) {
	return sendWebPush({
		payload: new TextEncoder().encode('{"kind":"needs-input"}'),
		ttlSeconds: 60,
		vapid: { keys, subject: SUBJECT },
		fetch: toFakeService,
		now: NOW,
		...overrides,
	});
}

test("a push carries the encrypted payload, the delivery headers and a VAPID authorization", async () => {
	const receiver = createTestReceiver(`${PUSH_ORIGIN}/wpush/v2/device-1`);
	const payload = new TextEncoder().encode('{"kind":"finished","chat":"c1"}');

	const result = await push({
		subscription: receiver.subscription,
		payload,
		ttlSeconds: 3600,
		urgency: "high",
		topic: "chat-c1",
	});

	expect(result).toEqual({ ok: true });
	expect(received).toHaveLength(1);
	const [request] = received;
	if (request === undefined) throw new Error("no push reached the fake service");
	expect(request.method).toBe("POST");
	expect(request.path).toBe("/wpush/v2/device-1");
	expect(request.headers.get("content-encoding")).toBe("aes128gcm");
	expect(request.headers.get("content-type")).toBe("application/octet-stream");
	expect(request.headers.get("ttl")).toBe("3600");
	expect(request.headers.get("urgency")).toBe("high");
	expect(request.headers.get("topic")).toBe("chat-c1");
	expect(request.body.length).toBe(86 + payload.length + 17);
	expect(receiver.decrypt(request.body)).toEqual(Buffer.from(payload));

	const authorization = /^vapid t=([^,\s]+), k=(\S+)$/.exec(
		request.headers.get("authorization") ?? "",
	);
	expect(authorization?.[2]).toBe(keys.applicationServerKey);
	const [header, claims, signature] = (authorization?.[1] ?? "").split(".");
	expect(JSON.parse(Buffer.from(claims ?? "", "base64url").toString())).toEqual({
		aud: PUSH_ORIGIN,
		exp: Math.floor(NOW / 1000) + 12 * 60 * 60,
		sub: SUBJECT,
	});
	const publicKey = createPublicKey({
		key: p256Jwk(Buffer.from(keys.applicationServerKey, "base64url")),
		format: "jwk",
	});
	expect(
		verify(
			"sha256",
			Buffer.from(`${header}.${claims}`),
			{ key: publicKey, dsaEncoding: "ieee-p1363" },
			Buffer.from(signature ?? "", "base64url"),
		),
	).toBe(true);
});

test("urgency and topic are sent only when given", async () => {
	const receiver = createTestReceiver(`${PUSH_ORIGIN}/sub`);

	expect(await push({ subscription: receiver.subscription, ttlSeconds: 0 })).toEqual({ ok: true });

	expect(received[0]?.headers.get("ttl")).toBe("0");
	expect(received[0]?.headers.has("urgency")).toBe(false);
	expect(received[0]?.headers.has("topic")).toBe(false);
});

test("404 and 410 mean the subscription is gone; other refusals keep it", async () => {
	const { subscription } = createTestReceiver(`${PUSH_ORIGIN}/sub`);

	replyStatus = 410;
	expect(await push({ subscription })).toEqual({ ok: false, gone: true, status: 410 });
	replyStatus = 404;
	expect(await push({ subscription })).toEqual({ ok: false, gone: true, status: 404 });
	replyStatus = 429;
	expect(await push({ subscription })).toEqual({ ok: false, gone: false, status: 429 });
	replyStatus = 413;
	expect(await push({ subscription })).toEqual({ ok: false, gone: false, status: 413 });
});

test("an unreachable push service is a failure without a status", async () => {
	const { subscription } = createTestReceiver(`${PUSH_ORIGIN}/sub`);
	const unreachable: WebPushFetch = () => Promise.reject(new TypeError("fetch failed"));

	expect(await push({ subscription, fetch: unreachable })).toEqual({
		ok: false,
		gone: false,
		status: 0,
	});
});

test("only https endpoints and valid delivery options are sent anywhere", async () => {
	const { subscription } = createTestReceiver(`${PUSH_ORIGIN}/sub`);

	await expect(
		push({ subscription: { ...subscription, endpoint: `${service.url.origin}/sub` } }),
	).rejects.toThrow(TypeError);
	await expect(push({ subscription, ttlSeconds: -1 })).rejects.toThrow(RangeError);
	await expect(push({ subscription, ttlSeconds: 1.5 })).rejects.toThrow(RangeError);
	await expect(push({ subscription, topic: "has spaces" })).rejects.toThrow(RangeError);
	await expect(push({ subscription, topic: "x".repeat(33) })).rejects.toThrow(RangeError);
	await expect(push({ subscription, payload: new Uint8Array(3994) })).rejects.toThrow(RangeError);
	expect(received).toEqual([]);
});
