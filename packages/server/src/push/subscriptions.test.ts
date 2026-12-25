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

test("subscriptions are kept with their device, persisted owner-only and reloaded", () => {
	const store = createPushSubscriptionStore(dir);
	const phone = subscription("https://fcm.googleapis.com/fcm/send/phone");
	const tablet = subscription("https://web.push.apple.com/tablet");

	store.upsert("phone", phone);
	store.upsert("tablet", tablet);

	expect(statSync(join(dir, "subscriptions.json")).mode & 0o777).toBe(0o600);
	expect(createPushSubscriptionStore(dir).all()).toEqual([
		{ deviceId: "phone", subscription: phone },
		{ deviceId: "tablet", subscription: tablet },
	]);
});

test("browsers sharing a device id each keep their subscription, and a removal takes only the one it names", () => {
	const store = createPushSubscriptionStore(dir);
	const phone = subscription("https://push.example.net/phone");
	const laptop = subscription("https://push.example.net/laptop");
	store.upsert("tailscale:olya", phone);
	store.upsert("tailscale:olya", laptop);
	expect(createPushSubscriptionStore(dir).all()).toEqual([
		{ deviceId: "tailscale:olya", subscription: phone },
		{ deviceId: "tailscale:olya", subscription: laptop },
	]);

	expect(store.remove("someone-else", phone.endpoint)).toBe(false);
	expect(store.remove("tailscale:olya", phone.endpoint)).toBe(true);
	expect(store.remove("tailscale:olya", phone.endpoint)).toBe(false);
	expect(createPushSubscriptionStore(dir).all()).toEqual([
		{ deviceId: "tailscale:olya", subscription: laptop },
	]);
});

test("a re-paired browser moves its endpoint to the new device", () => {
	const store = createPushSubscriptionStore(dir);
	const phone = subscription("https://push.example.net/phone");
	store.upsert("phone", phone);
	store.upsert("re-paired-phone", phone);
	expect(store.all()).toEqual([{ deviceId: "re-paired-phone", subscription: phone }]);
});

test("a subscription already held is not written again; a new device or new keys are", () => {
	const store = createPushSubscriptionStore(dir);
	const phone = subscription("https://push.example.net/phone");
	store.upsert("phone", phone);
	const renewed = subscription(phone.endpoint);
	rmSync(dir, { recursive: true });
	writeFileSync(dir, "not a folder");

	store.upsert("phone", { ...phone, keys: { ...phone.keys } });
	expect(() => store.upsert("re-paired-phone", phone)).toThrow();
	expect(() => store.upsert("phone", renewed)).toThrow();
	expect(store.all()).toEqual([{ deviceId: "phone", subscription: phone }]);

	rmSync(dir);
	store.upsert("phone", renewed);
	expect(createPushSubscriptionStore(dir).all()).toEqual([
		{ deviceId: "phone", subscription: renewed },
	]);
});

test("a device id keeps at most its 20 newest subscriptions", () => {
	const store = createPushSubscriptionStore(dir);
	const { keys } = subscription("https://push.example.net/any");
	const endpoint = (index: number) => `https://push.example.net/${index}`;
	store.upsert("tablet", { endpoint: "https://push.example.net/tablet", keys });
	for (let index = 0; index < 22; index++)
		store.upsert("phone", { endpoint: endpoint(index), keys });
	expect(store.all().map((held) => held.subscription.endpoint)).toEqual([
		"https://push.example.net/tablet",
		...Array.from({ length: 20 }, (_, index) => endpoint(index + 2)),
	]);
});

test("returned subscriptions are copies", () => {
	const store = createPushSubscriptionStore(dir);
	const phone = subscription("https://push.example.net/phone");
	store.upsert("phone", phone);

	const held = store.all()[0]?.subscription;
	if (held) held.keys.auth = "changed";
	phone.endpoint = "https://elsewhere.example/";

	expect(store.all()[0]?.subscription.keys.auth).not.toBe("changed");
	expect(store.all()[0]?.subscription.endpoint).toBe("https://push.example.net/phone");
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
