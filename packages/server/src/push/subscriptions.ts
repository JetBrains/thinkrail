import { createPublicKey } from "node:crypto";
import { join } from "node:path";
import { isObject, pushDir, readJsonFile, replacePrivateJson, setAside } from "./files";
import { decodeBase64url, P256_POINT_BYTES, p256Jwk } from "./keys";

const SUBSCRIPTIONS_FILE = "subscriptions.json";
const SUBSCRIPTIONS_VERSION = 1;
const AUTH_SECRET_BYTES = 16;

/** A browser's `PushSubscription.toJSON()`, narrowed to what a push needs. */
export interface WebPushSubscription {
	endpoint: string;
	keys: { p256dh: string; auth: string };
}

interface DecodedWebPushSubscription {
	subscription: WebPushSubscription;
	p256dh: Buffer;
	auth: Buffer;
}

export interface DeviceWebPushSubscription {
	deviceId: string;
	subscription: WebPushSubscription;
}

export interface PushSubscriptionStore {
	upsert(deviceId: string, subscription: WebPushSubscription): void;
	remove(deviceId: string, endpoint?: string): boolean;
	forDevice(deviceId: string): WebPushSubscription | null;
	all(): DeviceWebPushSubscription[];
}

function isP256Point(point: Buffer): boolean {
	if (point[0] !== 0x04) return false;
	try {
		createPublicKey({ key: p256Jwk(point), format: "jwk" });
		return true;
	} catch {
		return false;
	}
}

function isHttpsUrl(value: string): boolean {
	return URL.canParse(value) && new URL(value).protocol === "https:";
}

export function decodeWebPushSubscription(value: unknown): DecodedWebPushSubscription | null {
	if (!isObject(value) || !isObject(value.keys)) return null;
	const { endpoint } = value;
	const { p256dh: publicKey, auth: authSecret } = value.keys;
	if (typeof endpoint !== "string" || !isHttpsUrl(endpoint)) return null;
	if (typeof publicKey !== "string" || typeof authSecret !== "string") return null;
	const p256dh = decodeBase64url(publicKey, P256_POINT_BYTES);
	const auth = decodeBase64url(authSecret, AUTH_SECRET_BYTES);
	if (p256dh === null || auth === null || !isP256Point(p256dh)) return null;
	return {
		subscription: { endpoint, keys: { p256dh: publicKey, auth: authSecret } },
		p256dh,
		auth,
	};
}

/** A usable subscription with only its known fields, or `null`. */
export function parseWebPushSubscription(value: unknown): WebPushSubscription | null {
	return decodeWebPushSubscription(value)?.subscription ?? null;
}

function storedSubscriptions(value: unknown): Map<string, WebPushSubscription> | null {
	if (
		!isObject(value) ||
		value.version !== SUBSCRIPTIONS_VERSION ||
		!Array.isArray(value.subscriptions)
	) {
		return null;
	}
	const devices = new Map<string, WebPushSubscription>();
	for (const entry of value.subscriptions) {
		if (!isObject(entry) || typeof entry.deviceId !== "string" || entry.deviceId === "") continue;
		const subscription = parseWebPushSubscription(entry);
		if (subscription !== null) devices.set(entry.deviceId, subscription);
	}
	return devices;
}

function loadSubscriptions(file: string): Map<string, WebPushSubscription> {
	const stored = readJsonFile(file);
	if (!stored.found) return new Map();
	const devices = storedSubscriptions(stored.value);
	if (devices !== null) return devices;
	setAside(file);
	return new Map();
}

function copy(subscription: WebPushSubscription): WebPushSubscription {
	return { endpoint: subscription.endpoint, keys: { ...subscription.keys } };
}

/** The device → subscription map persisted at `<dir>/subscriptions.json` (0600). */
export function createPushSubscriptionStore(dir: string = pushDir()): PushSubscriptionStore {
	const file = join(dir, SUBSCRIPTIONS_FILE);
	let devices = loadSubscriptions(file);

	const save = (next: Map<string, WebPushSubscription>): void => {
		replacePrivateJson(file, {
			version: SUBSCRIPTIONS_VERSION,
			subscriptions: [...next].map(([deviceId, subscription]) => ({ deviceId, ...subscription })),
		});
		devices = next;
	};

	return {
		upsert(deviceId, subscription) {
			const parsed = parseWebPushSubscription(subscription);
			if (deviceId === "" || parsed === null) {
				throw new TypeError("not a usable Web Push subscription");
			}
			const next = new Map(
				[...devices].filter(([id, held]) => id !== deviceId && held.endpoint !== parsed.endpoint),
			);
			next.set(deviceId, parsed);
			save(next);
		},
		remove(deviceId, endpoint) {
			const held = devices.get(deviceId);
			const renewed = endpoint !== undefined && held?.endpoint !== endpoint;
			if (held === undefined || renewed) return false;
			const next = new Map(devices);
			next.delete(deviceId);
			save(next);
			return true;
		},
		forDevice(deviceId) {
			const held = devices.get(deviceId);
			return held === undefined ? null : copy(held);
		},
		all() {
			return [...devices].map(([deviceId, subscription]) => ({
				deviceId,
				subscription: copy(subscription),
			}));
		},
	};
}
