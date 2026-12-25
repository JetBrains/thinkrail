import { describe, expect, test } from "bun:test";
import { bytesToBase64Url, type WebPushSubscriptionJson } from "@thinkrail/contracts";
import { type WebPushEnvironment, type WebPushPort, webPushDevice } from "./webPush";

const HOST_KEY = new Uint8Array(65).fill(4);
const OLD_KEY = new Uint8Array(65).fill(7);

function fakeSubscription(key: Uint8Array, endpoint = "https://fcm.googleapis.com/fcm/send/a") {
	const subscription = {
		endpoint,
		unsubscribed: false,
		options: { applicationServerKey: key.buffer },
		toJSON: () => ({ endpoint, keys: { p256dh: "pub", auth: "sec" } }),
		unsubscribe: async () => {
			subscription.unsubscribed = true;
			return true;
		},
	};
	return subscription;
}

function setup(
	options: { permission?: NotificationPermission; held?: Uint8Array; refusals?: number } = {},
) {
	let permission: NotificationPermission = options.permission ?? "default";
	let held = options.held ? fakeSubscription(options.held) : null;
	let refusals = options.refusals ?? 0;
	const calls: string[] = [];
	const sent: WebPushSubscriptionJson[] = [];
	const subscribedWith: Uint8Array[] = [];
	const port: WebPushPort = {
		vapidKey: async () => {
			calls.push("vapidKey");
			return { applicationServerKey: bytesToBase64Url(HOST_KEY) };
		},
		subscribe: async (subscription) => {
			if (refusals-- > 0) throw new Error("refused");
			sent.push(subscription);
		},
		unsubscribe: async (endpoint) => {
			calls.push(`unsubscribe ${endpoint}`);
		},
		test: async (endpoint) => {
			calls.push(`test ${endpoint}`);
			return { sent: 1 };
		},
	};
	const env: WebPushEnvironment = {
		permission: () => permission,
		requestPermission: async () => {
			calls.push("requestPermission");
			permission = "granted";
			return permission;
		},
		ready: async () => ({
			pushManager: {
				getSubscription: async () =>
					(held && !held.unsubscribed ? held : null) as unknown as PushSubscription | null,
				subscribe: async (init) => {
					subscribedWith.push(new Uint8Array(init?.applicationServerKey as ArrayBuffer));
					held = fakeSubscription(HOST_KEY, "https://fcm.googleapis.com/fcm/send/new");
					return held as unknown as PushSubscription;
				},
			},
		}),
	};
	return { device: webPushDevice(port, env), calls, sent, subscribedWith, held: () => held };
}

describe("webPushDevice", () => {
	test("is on only while the browser holds a subscription made with the host's current key", async () => {
		expect(await setup().device.state()).toBe("off");
		expect(await setup({ held: HOST_KEY }).device.state()).toBe("on");
		expect(await setup({ held: OLD_KEY }).device.state()).toBe("off");
		expect(await setup({ permission: "denied", held: HOST_KEY }).device.state()).toBe("denied");
	});

	test("subscribing asks permission first, subscribes with the host key and tells the host", async () => {
		const { device, calls, sent, subscribedWith } = setup();
		expect(await device.subscribe()).toBe("on");
		expect(calls[0]).toBe("requestPermission");
		expect(subscribedWith).toEqual([HOST_KEY]);
		expect(sent).toEqual([
			{ endpoint: "https://fcm.googleapis.com/fcm/send/new", keys: { p256dh: "pub", auth: "sec" } },
		]);
	});

	test("is on only once the host took the subscription, which reading the state hands over again", async () => {
		const { device, sent } = setup({ permission: "granted", refusals: 2 });
		await expect(device.subscribe()).rejects.toThrow("refused");
		await expect(device.state()).rejects.toThrow("refused");
		expect(sent).toEqual([]);
		expect(await device.state()).toBe("on");
		expect(sent.map(({ endpoint }) => endpoint)).toEqual([
			"https://fcm.googleapis.com/fcm/send/new",
		]);
	});

	test("a subscription made with an older key is replaced", async () => {
		const { device, held, subscribedWith, calls } = setup({
			permission: "granted",
			held: OLD_KEY,
		});
		const old = held();
		expect(await device.subscribe()).toBe("on");
		expect(old?.unsubscribed).toBe(true);
		expect(calls).toContain("unsubscribe https://fcm.googleapis.com/fcm/send/a");
		expect(subscribedWith).toEqual([HOST_KEY]);
	});

	test("a refused permission subscribes nothing", async () => {
		const { device, sent } = setup({ permission: "denied" });
		expect(await device.subscribe()).toBe("denied");
		expect(sent).toEqual([]);
	});

	test("a test names this browser's own subscription, and sends nothing without one", async () => {
		const { device, calls } = setup({ permission: "granted", held: HOST_KEY });
		expect(await device.test()).toEqual({ sent: 1 });
		expect(calls).toContain("test https://fcm.googleapis.com/fcm/send/a");
		expect(await setup().device.test()).toEqual({ sent: 0 });
	});

	test("unsubscribing tells the host and drops the browser's subscription", async () => {
		const { device, calls, held } = setup({ permission: "granted", held: HOST_KEY });
		const subscription = held();
		expect(await device.unsubscribe()).toBe("off");
		expect(calls).toContain("unsubscribe https://fcm.googleapis.com/fcm/send/a");
		expect(subscription?.unsubscribed).toBe(true);
	});
});
