import { encryptAes128gcm } from "./encrypt";
import { decodeWebPushSubscription, type WebPushSubscription } from "./subscriptions";
import { type VapidKeys, vapidAuthorization } from "./vapid";

const SEND_TIMEOUT_MS = 10_000;
const TOPIC = /^[A-Za-z0-9_-]{1,32}$/;

export type WebPushUrgency = "very-low" | "low" | "normal" | "high";

export type WebPushFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface SendWebPushOptions {
	subscription: WebPushSubscription;
	payload: Uint8Array;
	ttlSeconds: number;
	urgency?: WebPushUrgency;
	topic?: string;
	vapid: { keys: VapidKeys; subject: string };
	fetch: WebPushFetch;
	now?: number;
}

/** `gone` (404/410) means the subscription is dead and the caller deletes it; status 0 is no response. */
export type WebPushResult = { ok: true } | { ok: false; gone: boolean; status: number };

/** Encrypts `payload` to the subscription and posts it to its push service (RFC 8030, 8291, 8292). */
export async function sendWebPush(options: SendWebPushOptions): Promise<WebPushResult> {
	const receiver = decodeWebPushSubscription(options.subscription);
	if (receiver === null) throw new TypeError("not a usable Web Push subscription");
	const { ttlSeconds, urgency, topic, vapid } = options;
	if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 0) {
		throw new RangeError("a Web Push TTL is a whole number of seconds");
	}
	if (topic !== undefined && !TOPIC.test(topic)) {
		throw new RangeError("a Web Push topic is 1-32 base64url characters");
	}
	const { endpoint } = receiver.subscription;
	const headers: Record<string, string> = {
		Authorization: vapidAuthorization(
			vapid.keys,
			endpoint,
			vapid.subject,
			options.now ?? Date.now(),
		),
		"Content-Encoding": "aes128gcm",
		"Content-Type": "application/octet-stream",
		TTL: String(ttlSeconds),
	};
	if (urgency !== undefined) headers.Urgency = urgency;
	if (topic !== undefined) headers.Topic = topic;
	const body = encryptAes128gcm(options.payload, {
		publicKey: receiver.p256dh,
		authSecret: receiver.auth,
	});

	let response: Response;
	try {
		response = await options.fetch(endpoint, {
			method: "POST",
			headers,
			body,
			redirect: "manual",
			signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
		});
	} catch {
		return { ok: false, gone: false, status: 0 };
	}
	try {
		await response.body?.cancel();
	} catch {}
	if (response.ok) return { ok: true };
	return {
		ok: false,
		gone: response.status === 404 || response.status === 410,
		status: response.status,
	};
}
