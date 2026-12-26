import { randomUUID } from "node:crypto";
import type { Principal } from "../access";
import type { HeldSnapshots } from "./heldSnapshots";
import type { OutboundSocket } from "./socketSend";

/** What the host knows about one connected client, whatever transport carries it. */
export interface ClientData {
	readonly clientKey: string;
	readonly protocolVersion: number;
	readonly principal: Principal;
	/** Its connection cannot tell on its own that it died: it is offered pings. */
	readonly pings?: boolean;
	slowSince?: number;
	held?: HeldSnapshots;
	/** The chats whose `pi.event` it asked for (`client.subscribe`); absent, every chat. */
	interest?: ReadonlySet<string>;
}

/** A connection outside the client registry (voice input, a whole channel) that a revocation still closes. */
export interface SideConnection {
	readonly principal: Principal;
	close(): void;
}

/** The `?protocol=` a socket or stream advertised; anything else reads as 0. */
export function clientProtocolVersion(value: string | null): number {
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/** A wire client's identity from its `?client=` and `?protocol=`, acting as `principal`. */
export function clientDataOf(query: URLSearchParams, principal: Principal): ClientData {
	return {
		clientKey: query.get("client") ?? `anon-${randomUUID()}`,
		protocolVersion: clientProtocolVersion(query.get("protocol")),
		principal,
	};
}

/** A connected client as publishers, targeted pushes and the reap see it, whatever its transport. */
export interface HostClient extends OutboundSocket {
	readonly data: ClientData;
	subscribe(channel: string): void;
	isSubscribed(channel: string): boolean;
}

/** The one implementation of a client's life, which every transport's adapter drives. */
export interface ClientLifecycle {
	open(client: HostClient): void;
	message(client: HostClient, raw: string): Promise<void>;
	drain(client: HostClient): void;
	close(client: HostClient): void;
}

/** The one live client per client key; a newer connection under the same key replaces the older one. */
export class ClientRegistry {
	readonly #clients = new Map<string, HostClient>();

	/** Registers `client` and returns the connection it displaced, which the caller closes. */
	attach(client: HostClient): HostClient | undefined {
		const replaced = this.#clients.get(client.data.clientKey);
		this.#clients.set(client.data.clientKey, client);
		return replaced === client ? undefined : replaced;
	}

	/** Forgets `client` if it is still the live one for its key, reporting whether it was. */
	detach(client: HostClient): boolean {
		if (this.#clients.get(client.data.clientKey) !== client) return false;
		this.#clients.delete(client.data.clientKey);
		return true;
	}

	get(clientKey: string): HostClient | undefined {
		return this.#clients.get(clientKey);
	}

	has(clientKey: string): boolean {
		return this.#clients.has(clientKey);
	}

	isCurrent(client: HostClient): boolean {
		return this.#clients.get(client.data.clientKey) === client;
	}

	all(): IterableIterator<HostClient> {
		return this.#clients.values();
	}

	clear(): void {
		this.#clients.clear();
	}
}
