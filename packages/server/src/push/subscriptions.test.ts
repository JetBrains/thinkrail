import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPushSubscriptionStore, parseWebPushSubscription } from "./subscriptions";
import { createTestReceiver } from "./testReceiver";

let root: string;
let dir: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "thinkrail-push-subscriptions-"));
	dir = join(root, "push");
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

const subscription = (endpoint: string) => createTestReceiver(endpoint).subscription;

test("subscriptions are kept per device, persisted owner-only and reloaded", () => {
	const store = createPushSubscriptionStore(dir);
	const phone = subscription("https://fcm.googleapis.com/fcm/send/phone");
	const tablet = subscription("https://web.push.apple.com/tablet");

	store.upsert("phone", phone);
	store.upsert("tablet", tablet);

	expect(store.forDevice("phone")).toEqual(phone);
	expect(store.forDevice("laptop")).toBeNull();
	expect(statSync(join(dir, "subscriptions.json")).mode & 0o777).toBe(0o600);
	expect(createPushSubscriptionStore(dir).all()).toEqual([
		{ deviceId: "phone", subscription: phone },
		{ deviceId: "tablet", subscription: tablet },
	]);
});

test("an upsert replaces the device's subscription and takes its endpoint from any other device", () => {
	const store = createPushSubscriptionStore(dir);
	const first = subscription("https://push.example.net/a");
	const renewed = subscription("https://push.example.net/b");

	store.upsert("phone", first);
	store.upsert("phone", renewed);
	store.upsert("re-paired-phone", renewed);

	expect(store.all()).toEqual([{ deviceId: "re-paired-phone", subscription: renewed }]);
});

test("a removal names the endpoint it saw, so a renewed subscription survives a stale gone", () => {
	const store = createPushSubscriptionStore(dir);
	const stale = subscription("https://push.example.net/stale");
	const renewed = subscription("https://push.example.net/renewed");
	store.upsert("phone", stale);
	store.upsert("phone", renewed);

	expect(store.remove("phone", stale.endpoint)).toBe(false);
	expect(store.forDevice("phone")).toEqual(renewed);
	expect(store.remove("phone", renewed.endpoint)).toBe(true);
	expect(store.remove("phone")).toBe(false);
	store.upsert("tablet", stale);
	expect(store.remove("tablet")).toBe(true);
	expect(createPushSubscriptionStore(dir).all()).toEqual([]);
});

test("returned subscriptions are copies", () => {
	const store = createPushSubscriptionStore(dir);
	const phone = subscription("https://push.example.net/phone");
	store.upsert("phone", phone);

	const held = store.forDevice("phone");
	if (held) held.keys.auth = "changed";
	phone.endpoint = "https://elsewhere.example/";

	expect(store.forDevice("phone")?.keys.auth).not.toBe("changed");
	expect(store.forDevice("phone")?.endpoint).toBe("https://push.example.net/phone");
});

test("only an https endpoint with a P-256 point and a 16-octet auth secret is usable", () => {
	const good = subscription("https://push.example.net/sub");
	const point = Buffer.from(good.keys.p256dh, "base64url");
	const offCurve = Buffer.concat([point.subarray(0, 64), Buffer.of((point[64] ?? 0) ^ 1)]);
	const withKeys = (keys: Record<string, unknown>) => ({
		...good,
		keys: { ...good.keys, ...keys },
	});

	expect(parseWebPushSubscription({ ...good, expirationTime: null })).toEqual(good);
	expect(parseWebPushSubscription({ ...good, endpoint: "http://push.example.net/sub" })).toBeNull();
	expect(parseWebPushSubscription({ ...good, endpoint: "not a url" })).toBeNull();
	expect(parseWebPushSubscription(withKeys({ p256dh: offCurve.toString("base64url") }))).toBeNull();
	expect(
		parseWebPushSubscription(withKeys({ p256dh: point.subarray(0, 33).toString("base64url") })),
	).toBeNull();
	expect(
		parseWebPushSubscription(withKeys({ auth: Buffer.alloc(15).toString("base64url") })),
	).toBeNull();
	expect(parseWebPushSubscription(withKeys({ auth: "not base64url!" }))).toBeNull();
	expect(parseWebPushSubscription({ endpoint: good.endpoint })).toBeNull();
	expect(parseWebPushSubscription(null)).toBeNull();

	const store = createPushSubscriptionStore(dir);
	expect(() => store.upsert("phone", { ...good, endpoint: "http://push.example.net/sub" })).toThrow(
		TypeError,
	);
	expect(() => store.upsert("", good)).toThrow(TypeError);
	expect(store.all()).toEqual([]);
});

test("a file that is not a subscription list is set aside; unusable entries are dropped", () => {
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "subscriptions.json");
	const phone = subscription("https://push.example.net/phone");
	writeFileSync(
		file,
		JSON.stringify({
			version: 1,
			subscriptions: [
				{ deviceId: "phone", ...phone },
				{ deviceId: "", ...phone },
				{ deviceId: "insecure", ...phone, endpoint: "http://push.example.net/x" },
			],
		}),
	);
	expect(createPushSubscriptionStore(dir).all()).toEqual([
		{ deviceId: "phone", subscription: phone },
	]);

	writeFileSync(file, "{ not json");
	expect(createPushSubscriptionStore(dir).all()).toEqual([]);
	expect(
		readdirSync(dir).filter((name) => name.startsWith("subscriptions.json.corrupt-")),
	).toHaveLength(1);

	writeFileSync(file, JSON.stringify({ version: 2, subscriptions: [] }));
	const store = createPushSubscriptionStore(dir);
	store.upsert("phone", phone);
	expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
		version: 1,
		subscriptions: [{ deviceId: "phone", ...phone }],
	});
});
