import {
	base64UrlToBytes,
	bytesToBase64Url,
	type PushSent,
	type PushVapidKey,
	type WebPushSubscriptionJson,
} from "@thinkrail/contracts";

/** The host's side of this device's push subscription (`push.vapidKey`, `push.subscribe`, `push.unsubscribe`, `push.test`). */
export interface WebPushPort {
	vapidKey(): Promise<PushVapidKey>;
	subscribe(subscription: WebPushSubscriptionJson): Promise<void>;
	unsubscribe(endpoint: string): Promise<void>;
	test(endpoint: string): Promise<PushSent>;
}

export type WebPushState = "on" | "off" | "denied";

interface PushRegistration {
	readonly pushManager: Pick<PushManager, "getSubscription" | "subscribe">;
}

/** The browser pieces Web Push needs; tests pass fakes. */
export interface WebPushEnvironment {
	readonly ready: () => Promise<PushRegistration>;
	readonly permission: () => NotificationPermission;
	readonly requestPermission: () => Promise<NotificationPermission>;
}

/** This device's subscription to its host's pushes. */
export interface WebPushDevice {
	/** `on` only once the host holds the browser's subscription, which this hands over again. */
	state(): Promise<WebPushState>;
	subscribe(): Promise<WebPushState>;
	unsubscribe(): Promise<WebPushState>;
	test(): Promise<PushSent>;
}

/** The browser's push pieces, or null where it cannot receive a push: no secure context, worker or `PushManager`. */
export function browserWebPush(): WebPushEnvironment | null {
	if (typeof window === "undefined" || !window.isSecureContext) return null;
	const workers = navigator.serviceWorker;
	if (!workers || !("PushManager" in window) || !("Notification" in window)) return null;
	return {
		ready: () => workers.ready,
		permission: () => Notification.permission,
		requestPermission: () => Notification.requestPermission(),
	};
}

/** The endpoint this browser receives pushes at, or null while push is off or unsupported here. */
export async function ownPushEndpoint(): Promise<string | null> {
	if (!browserWebPush()) return null;
	const registration = await navigator.serviceWorker.getRegistration();
	return (await registration?.pushManager.getSubscription())?.endpoint ?? null;
}

function sameKey(key: ArrayBuffer | null | undefined, applicationServerKey: string): boolean {
	return key != null && bytesToBase64Url(new Uint8Array(key)) === applicationServerKey;
}

function subscriptionJson(subscription: PushSubscription): WebPushSubscriptionJson {
	const json = subscription.toJSON();
	const { endpoint, keys } = json;
	if (!endpoint || !keys?.p256dh || !keys.auth)
		throw new Error("The browser returned an unusable push subscription.");
	return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

export function webPushDevice(port: WebPushPort, env: WebPushEnvironment): WebPushDevice {
	let key: Promise<string> | null = null;
	const hostKey = (): Promise<string> => {
		key ??= port.vapidKey().then(({ applicationServerKey }) => applicationServerKey);
		key.catch(() => {
			key = null;
		});
		return key;
	};
	const current = async () => (await env.ready()).pushManager.getSubscription();

	return {
		async state() {
			if (env.permission() === "denied") return "denied";
			const [subscription, applicationServerKey] = await Promise.all([current(), hostKey()]);
			if (
				!subscription ||
				!sameKey(subscription.options.applicationServerKey, applicationServerKey)
			) {
				return "off";
			}
			await port.subscribe(subscriptionJson(subscription));
			return "on";
		},
		async subscribe() {
			const before = env.permission();
			if (before === "denied") return "denied";
			const permission = before === "granted" ? before : await env.requestPermission();
			if (permission !== "granted") return permission === "denied" ? "denied" : "off";
			const applicationServerKey = await hostKey();
			const { pushManager } = await env.ready();
			let subscription = await pushManager.getSubscription();
			if (
				subscription &&
				!sameKey(subscription.options.applicationServerKey, applicationServerKey)
			) {
				await port.unsubscribe(subscription.endpoint);
				await subscription.unsubscribe();
				subscription = null;
			}
			const serverKey = base64UrlToBytes(applicationServerKey);
			if (!serverKey) throw new Error("The host sent an unusable push key.");
			subscription ??= await pushManager.subscribe({
				userVisibleOnly: true,
				applicationServerKey: serverKey,
			});
			await port.subscribe(subscriptionJson(subscription));
			return "on";
		},
		async unsubscribe() {
			const subscription = await current();
			if (subscription) {
				await port.unsubscribe(subscription.endpoint);
				await subscription.unsubscribe();
			}
			return "off";
		},
		async test() {
			const subscription = await current();
			return subscription ? port.test(subscription.endpoint) : { sent: 0 };
		},
	};
}
