/** A browser's `PushSubscription.toJSON()`, as `push.subscribe` sends it. */
export interface WebPushSubscriptionJson {
	endpoint: string;
	expirationTime?: number | null;
	keys: { p256dh: string; auth: string };
}

/** `push.vapidKey`: the host's VAPID public key, which the browser passes to `pushManager.subscribe`. */
export interface PushVapidKey {
	applicationServerKey: string;
}

export interface PushSubscribeParams {
	subscription: WebPushSubscriptionJson;
}

/** `push.unsubscribe`: the asking browser's own subscription, since several browsers may share one device id. */
export interface PushUnsubscribeParams {
	endpoint: string;
}

export interface PushTestParams {
	endpoint: string;
}

/** `push.openChat`: push this chat's route to every subscribed browser of the caller's person but `endpoint`, the caller's own. */
export interface PushOpenChatParams {
	workspaceId: string;
	sessionId: string;
	endpoint?: string;
}

/** How many devices' push services accepted the push. */
export interface PushSent {
	sent: number;
}

/** What a push carries, encrypted to the device; the service worker shows it and opens `route` on a tap. */
export interface PushPayload {
	title: string;
	body: string;
	route: string;
}

/** The app route of one chat: the host's root with the navigation fragment the web app restores. */
export function chatRoute(projectId: string, workspaceId: string, sessionId: string): string {
	return `/#/v1/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}/chats/${encodeURIComponent(sessionId)}`;
}

const APP_ROUTE = /^\/(?:#\/v1(?:\/[^\s#?]*)?)?$/;

/** Whether a route a link or a push carries is the app's own: its root, optionally with a `#/v1` fragment. */
export function isAppRoute(value: unknown): value is string {
	return typeof value === "string" && value.length <= 2048 && APP_ROUTE.test(value);
}
