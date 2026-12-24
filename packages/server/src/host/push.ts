import { createHash } from "node:crypto";
import {
	type Ack,
	chatRoute,
	type PushOpenChatParams,
	type PushPayload,
	type PushSent,
	type PushTestParams,
	type PushUnsubscribeParams,
	type PushVapidKey,
	type SessionCompletion,
	type SessionStateRecord,
	type WsParams,
} from "@thinkrail/contracts";
import { EN, type MessageKey } from "@thinkrail/locales";
import { CodedError } from "@thinkrail/shared/codedError";
import type { Principal } from "../access";
import { logger } from "../log";
import type { PersonDevices } from "../people";
import {
	createPushSubscriptionStore,
	createPushTriggers,
	type DeviceWebPushSubscription,
	isKnownPushService,
	loadVapidKeys,
	type PushSubscriptionStore,
	type PushTrigger,
	parseWebPushSubscription,
	sendWebPush,
	type VapidKeys,
	type WebPushFetch,
	type WebPushUrgency,
} from "../push";

const log = logger("push");

/** How long a trigger waits, so a chat someone is watching (and reads at once) does not buzz their phone. */
export const PUSH_DELAY_MS = 5_000;
const PUSH_TTL_SECONDS = 24 * 60 * 60;
const TITLE_MAX = 100;
const APP_NAME = "ThinkRail";

export interface PushHostOptions {
	readonly fetch: WebPushFetch;
	/** The VAPID `sub` contact a push service may reach the sender at. */
	readonly subject: string;
	readonly people: () => readonly PersonDevices[];
	readonly canRead: (principal: Principal, sessionId: string) => boolean;
	readonly projectOf: (workspaceId: string) => string;
	/** The folder of `vapid.json` and `subscriptions.json`; the data dir's `push/` by default. */
	readonly dir?: string;
	readonly delayMs?: number;
}

/** The host's half of the `push.*` wire and the notifier that turns session state into pushes. */
export interface PushHost {
	vapidKey(): PushVapidKey;
	subscribe(principal: Principal | undefined, params: unknown): Ack;
	unsubscribe(principal: Principal | undefined, params: PushUnsubscribeParams): Ack;
	test(principal: Principal | undefined, params: PushTestParams): Promise<PushSent>;
	openChat(principal: Principal | undefined, params: PushOpenChatParams): Promise<PushSent>;
	observe(record: SessionStateRecord): void;
	forget(sessionId: string): void;
	stop(): void;
}

const DEFAULT_SUBJECT = "https://thinkrail.ai";

/** The VAPID contact: the host's first https public URL, else the product's site. */
export function vapidSubject(publicUrls: readonly string[]): string {
	return publicUrls.find((url) => url.startsWith("https://")) ?? DEFAULT_SUBJECT;
}

const text = (key: MessageKey): string => EN[key] ?? key;

function completionText(completion: SessionCompletion): string {
	switch (completion.outcome) {
		case "succeeded":
			return text("notifications.reason.succeeded");
		case "interrupted":
			return text("notifications.reason.interrupted");
		case "cancelled":
			return text("notifications.reason.cancelled");
		case "failed":
			return text(
				completion.failure === "length"
					? "notifications.reason.contextFull"
					: "notifications.reason.failed",
			);
	}
}

function chatTitle(title: string | null): string {
	if (!title) return APP_NAME;
	const points = [...title.replace(/\s+/g, " ").trim()];
	if (points.length === 0) return APP_NAME;
	return points.length <= TITLE_MAX
		? points.join("")
		: `${points.slice(0, TITLE_MAX - 1).join("")}…`;
}

const topicOf = (sessionId: string): string =>
	createHash("sha256").update(sessionId).digest("base64url").slice(0, 32);

const noDevice = (): CodedError =>
	new CodedError("WEB_PUSH_NO_DEVICE", "Only a paired device can receive push notifications.");

export function createPushHost(options: PushHostOptions): PushHost {
	const delayMs = options.delayMs ?? PUSH_DELAY_MS;
	const triggers = createPushTriggers();
	const timers = new Set<ReturnType<typeof setTimeout>>();
	let store: PushSubscriptionStore | null = null;
	let keys: VapidKeys | null = null;
	const subscriptions = (): PushSubscriptionStore => {
		store ??= createPushSubscriptionStore(options.dir);
		return store;
	};
	const vapid = (): VapidKeys => {
		keys ??= loadVapidKeys(options.dir);
		return keys;
	};

	const devicesOf = (admits: (person: PersonDevices) => boolean): Set<string> => {
		const known = new Set<string>();
		const chosen = new Set<string>();
		for (const person of options.people()) {
			const admitted = admits(person);
			for (const id of person.deviceIds) {
				known.add(id);
				if (admitted) chosen.add(id);
			}
		}
		for (const { deviceId, subscription } of subscriptions().all()) {
			if (!known.has(deviceId)) subscriptions().remove(deviceId, subscription.endpoint);
		}
		return chosen;
	};

	const deliver = async (
		wanted: (held: DeviceWebPushSubscription) => boolean,
		payload: PushPayload,
		send: { urgency: WebPushUrgency; topic?: string },
	): Promise<PushSent> => {
		const targets = subscriptions().all().filter(wanted);
		if (targets.length === 0) return { sent: 0 };
		const body = new TextEncoder().encode(JSON.stringify(payload));
		const results = await Promise.all(
			targets.map(async ({ deviceId, subscription }) => {
				if (!isKnownPushService(subscription.endpoint)) {
					subscriptions().remove(deviceId, subscription.endpoint);
					return false;
				}
				const result = await sendWebPush({
					subscription,
					payload: body,
					ttlSeconds: PUSH_TTL_SECONDS,
					urgency: send.urgency,
					...(send.topic ? { topic: send.topic } : {}),
					vapid: { keys: vapid(), subject: options.subject },
					fetch: options.fetch,
				});
				if (result.ok) return true;
				if (result.gone) subscriptions().remove(deviceId, subscription.endpoint);
				else log.debug(`a push service refused a push (status ${result.status})`);
				return false;
			}),
		);
		return { sent: results.filter(Boolean).length };
	};

	const notify = async (trigger: PushTrigger, ownersOnly: boolean): Promise<void> => {
		const readers = devicesOf(
			(person) =>
				person.owner || (!ownersOnly && options.canRead(person.principal, trigger.sessionId)),
		);
		await deliver(
			({ deviceId }) => readers.has(deviceId),
			{
				title: chatTitle(triggers.titleOf(trigger.sessionId)),
				body:
					trigger.kind === "needs-input"
						? text("notifications.reason.needsInput")
						: completionText(trigger.completion),
				route: chatRoute(trigger.projectId, trigger.workspaceId, trigger.sessionId),
			},
			{
				urgency: trigger.kind === "needs-input" ? "high" : "normal",
				topic: topicOf(trigger.sessionId),
			},
		);
	};

	const ownDevices = (principal: Principal): Set<string> =>
		devicesOf((person) =>
			principal.personId === undefined
				? principal.kind === "owner" && person.owner
				: person.principal.personId === principal.personId,
		);

	return {
		vapidKey: () => ({ applicationServerKey: vapid().applicationServerKey }),
		subscribe(principal, params) {
			const deviceId = principal?.deviceId;
			if (!deviceId) throw noDevice();
			const raw = typeof params === "object" && params !== null ? params : {};
			const subscription = parseWebPushSubscription(
				"subscription" in raw ? raw.subscription : undefined,
			);
			if (!subscription) {
				throw new CodedError("WEB_PUSH_INVALID", "Not a usable Web Push subscription.");
			}
			if (!isKnownPushService(subscription.endpoint)) {
				throw new CodedError(
					"WEB_PUSH_ENDPOINT_REFUSED",
					"This host sends push notifications only through the browser vendors' push services.",
				);
			}
			subscriptions().upsert(deviceId, subscription);
			return { ok: true };
		},
		unsubscribe(principal, { endpoint }) {
			if (principal?.deviceId) subscriptions().remove(principal.deviceId, endpoint);
			return { ok: true };
		},
		async test(principal, { endpoint }) {
			const deviceId = principal?.deviceId;
			if (!deviceId) throw noDevice();
			const asking = (held: DeviceWebPushSubscription) =>
				held.deviceId === deviceId && held.subscription.endpoint === endpoint;
			if (!subscriptions().all().some(asking)) {
				throw new CodedError(
					"WEB_PUSH_NOT_SUBSCRIBED",
					"This device has not turned on push notifications.",
				);
			}
			return deliver(
				asking,
				{ title: APP_NAME, body: text("push.test.body"), route: "/" },
				{ urgency: "normal" },
			);
		},
		async openChat(principal, params) {
			if (!principal) throw noDevice();
			const projectId = options.projectOf(params.workspaceId);
			const devices = ownDevices(principal);
			return deliver(
				({ deviceId, subscription }) =>
					devices.has(deviceId) && subscription.endpoint !== params.endpoint,
				{
					title: chatTitle(triggers.titleOf(params.sessionId)),
					body: text("push.openChat.body"),
					route: chatRoute(projectId, params.workspaceId, params.sessionId),
				},
				{ urgency: "high", topic: topicOf(params.sessionId) },
			);
		},
		observe(record) {
			const trigger = triggers.observe(record);
			if (!trigger) return;
			const input = record.state.needsInput;
			const ownersOnly =
				trigger.kind === "needs-input" &&
				input?.kind === "dialog" &&
				input.request.answerAccess === "admin";
			const timer = setTimeout(() => {
				timers.delete(timer);
				if (!triggers.stillDue(trigger)) return;
				void notify(trigger, ownersOnly).catch((error: unknown) =>
					log.warn("push notification failed", error),
				);
			}, delayMs);
			timers.add(timer);
		},
		forget: (sessionId) => triggers.forget(sessionId),
		stop() {
			for (const timer of timers) clearTimeout(timer);
			timers.clear();
		},
	};
}

let current: PushHost | null = null;

export function setPushHost(next: PushHost | null): void {
	current?.stop();
	current = next;
}

function running(): PushHost {
	if (!current) throw new Error("Web Push is not running.");
	return current;
}

type Context = { readonly principal?: Principal };

export const pushWire = {
	vapidKey: (): PushVapidKey => running().vapidKey(),
	subscribe: (params: WsParams<"push.subscribe">, ctx: Context): Ack =>
		running().subscribe(ctx.principal, params),
	unsubscribe: (params: WsParams<"push.unsubscribe">, ctx: Context): Ack =>
		running().unsubscribe(ctx.principal, params),
	test: (params: WsParams<"push.test">, ctx: Context): Promise<PushSent> =>
		running().test(ctx.principal, params),
	openChat: (params: WsParams<"push.openChat">, ctx: Context): Promise<PushSent> =>
		running().openChat(ctx.principal, params),
};
