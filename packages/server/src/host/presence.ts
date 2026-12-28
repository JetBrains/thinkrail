import {
	type Ack,
	PRESENCE_TYPING_MS,
	type PresenceViewer,
	type WsParams,
} from "@thinkrail/contracts";
import type { Principal } from "../access";

/** Who a connection is, as the people looking at a chat see it. */
export interface ViewerIdentity {
	readonly id: string;
	readonly name: string;
	readonly owner: boolean;
}

interface Looking {
	readonly sessionId: string;
	readonly viewer: ViewerIdentity;
	typing: boolean;
	timer?: ReturnType<typeof setTimeout> | undefined;
}

export interface PresenceOptions {
	/** Everyone who looks at the chat now changed. */
	readonly changed: (sessionId: string, viewers: PresenceViewer[]) => void;
	readonly typingMs?: number;
}

/** Who looks at which chat, in host memory: one chat per connection, typing until it stops or times out. */
export interface Presence {
	update(
		clientKey: string,
		viewer: ViewerIdentity,
		sessionId: string | null,
		typing: boolean,
	): void;
	drop(clientKey: string): void;
	viewers(sessionId: string): PresenceViewer[];
	clear(): void;
}

export function createPresence(options: PresenceOptions): Presence {
	const typingMs = options.typingMs ?? PRESENCE_TYPING_MS;
	const looking = new Map<string, Looking>();

	const viewers = (sessionId: string): PresenceViewer[] => {
		const byPerson = new Map<string, PresenceViewer>();
		for (const entry of looking.values()) {
			if (entry.sessionId !== sessionId) continue;
			const key = entry.viewer.owner ? "owner" : entry.viewer.id;
			const seen = byPerson.get(key);
			const { id, name, owner } = entry.viewer.name || !seen ? entry.viewer : seen;
			byPerson.set(key, {
				id,
				name,
				owner,
				typing: entry.typing || (seen?.typing ?? false),
			});
		}
		return [...byPerson.values()];
	};
	const changed = (sessionId: string) => options.changed(sessionId, viewers(sessionId));
	const stopTyping = (entry: Looking) => {
		if (entry.timer !== undefined) clearTimeout(entry.timer);
		entry.timer = undefined;
		entry.typing = false;
	};

	return {
		update(clientKey, viewer, sessionId, typing) {
			const before = looking.get(clientKey);
			const wasTyping = before?.typing ?? false;
			if (before) stopTyping(before);
			if (sessionId === null) {
				looking.delete(clientKey);
				if (before) changed(before.sessionId);
				return;
			}
			const entry: Looking = { sessionId, viewer, typing };
			if (typing) {
				entry.timer = setTimeout(() => {
					if (looking.get(clientKey) !== entry) return;
					stopTyping(entry);
					changed(sessionId);
				}, typingMs);
				entry.timer.unref?.();
			}
			looking.set(clientKey, entry);
			if (before && before.sessionId !== sessionId) changed(before.sessionId);
			if (
				!before ||
				before.sessionId !== sessionId ||
				wasTyping !== typing ||
				before.viewer.name !== viewer.name
			) {
				changed(sessionId);
			}
		},
		drop(clientKey) {
			const before = looking.get(clientKey);
			if (!before) return;
			stopTyping(before);
			looking.delete(clientKey);
			changed(before.sessionId);
		},
		viewers,
		clear() {
			for (const entry of looking.values()) stopTyping(entry);
			looking.clear();
		},
	};
}

/** What the `presence.update` and `client.subscribe` handlers reach in the server: the connection itself. */
export interface ClientViewHost {
	presence(
		clientKey: string,
		principal: Principal,
		sessionId: string | null,
		typing: boolean,
	): void;
	interest(clientKey: string, sessionIds: readonly string[] | null): void;
}

let host: ClientViewHost | null = null;

export function setClientViewHost(next: ClientViewHost | null): void {
	host = next;
}

const OK: Ack = { ok: true };
const MAX_INTEREST = 64;

type Context = { readonly clientKey: string; readonly principal?: Principal };

export const clientViewWire = {
	presence(params: WsParams<"presence.update">, ctx: Context): Ack {
		const raw = (typeof params === "object" && params !== null ? params : {}) as Record<
			string,
			unknown
		>;
		const { sessionId, typing } = raw;
		if (sessionId !== null && typeof sessionId !== "string") throw new Error("Invalid presence.");
		if (typing !== undefined && typeof typing !== "boolean") throw new Error("Invalid presence.");
		if (ctx.principal) host?.presence(ctx.clientKey, ctx.principal, sessionId, typing === true);
		return OK;
	},
	subscribe(params: WsParams<"client.subscribe">, ctx: Context): Ack {
		const raw = (typeof params === "object" && params !== null ? params : {}) as Record<
			string,
			unknown
		>;
		const { sessionIds } = raw;
		if (
			sessionIds !== null &&
			!(
				Array.isArray(sessionIds) &&
				sessionIds.length <= MAX_INTEREST &&
				sessionIds.every((id) => typeof id === "string")
			)
		) {
			throw new Error("Invalid interest.");
		}
		host?.interest(ctx.clientKey, sessionIds);
		return OK;
	},
};
