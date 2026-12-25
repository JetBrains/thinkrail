import { randomBytes } from "node:crypto";
import { type PeopleState, principalFor } from "../people";

/** How long a handoff token stays usable once minted. */
export const HANDOFF_TTL_MS = 60_000;
const MAX_HANDOFFS = 1024;
const MAX_ALIASES = 4096;

const secretValue = (): string => randomBytes(32).toString("base64url");

interface Handoff {
	/** The gateway session the token was minted for. */
	readonly session: string;
	readonly port: number;
	readonly expiresAt: number;
	/** The Share invite a guest without a grant opens there. */
	readonly inviteId?: string;
}

interface Alias {
	readonly session: string;
	readonly port: number;
	readonly inviteId?: string;
}

/** Who a port's cookie signs in, and the invite they came to that host with. */
export interface HostVisitor {
	readonly personId: string;
	/** Names the gateway session behind the cookie, which signing out on the gateway ends. */
	readonly signInId?: string;
	/** The device the gateway session behind the cookie belongs to. */
	readonly deviceId?: string;
	readonly inviteId?: string;
}

/** Sessions of person host origins: one-time handoff tokens, and port-bound aliases of a gateway session. */
export class HostSessions {
	readonly #people: () => PeopleState;
	readonly #now: () => number;
	readonly #handoffs = new Map<string, Handoff>();
	readonly #aliases = new Map<string, Alias>();

	constructor(people: () => PeopleState, now: () => number = Date.now) {
		this.#people = people;
		this.#now = now;
	}

	/** A token that signs the browser holding the gateway `session` in at `port`'s origin, once and briefly. */
	mint(
		session: string,
		port: number,
		inviteId?: string,
	): { readonly token: string; readonly expiresAt: number } {
		const now = this.#now();
		for (const [token, handoff] of this.#handoffs) {
			if (handoff.expiresAt <= now) this.#handoffs.delete(token);
		}
		while (this.#handoffs.size >= MAX_HANDOFFS) {
			const oldest = this.#handoffs.keys().next().value;
			if (oldest === undefined) break;
			this.#handoffs.delete(oldest);
		}
		const token = secretValue();
		const expiresAt = now + HANDOFF_TTL_MS;
		this.#handoffs.set(token, { session, port, expiresAt, ...(inviteId ? { inviteId } : {}) });
		return { token, expiresAt };
	}

	/** Uses the token up, whatever the outcome; the alias for `port`'s cookie, the one this session already has there if any, or null for an unknown, expired or other port's token. */
	redeem(token: string, port: number): string | null {
		const handoff = this.#handoffs.get(token);
		this.#handoffs.delete(token);
		if (!handoff || handoff.port !== port || handoff.expiresAt <= this.#now()) return null;
		const { personId } = principalFor(this.#people(), { session: handoff.session });
		if (personId === undefined) return null;
		const held = [...this.#aliases].find(
			([, alias]) => alias.session === handoff.session && alias.port === port,
		);
		if (held) {
			const [value, alias] = held;
			if (handoff.inviteId) this.#aliases.set(value, { ...alias, inviteId: handoff.inviteId });
			return value;
		}
		while (this.#aliases.size >= MAX_ALIASES) {
			const oldest = this.#aliases.keys().next().value;
			if (oldest === undefined) break;
			this.#aliases.delete(oldest);
		}
		const value = secretValue();
		const { inviteId } = handoff;
		this.#aliases.set(value, { session: handoff.session, port, ...(inviteId ? { inviteId } : {}) });
		return value;
	}

	/** Who `port`'s cookie signs in, through the gateway session it aliases; null for another port's alias or an ended session. */
	aliasAt(value: string | null, port: number): HostVisitor | null {
		const alias = value ? this.#aliases.get(value) : undefined;
		if (!value || !alias || alias.port !== port) return null;
		const { personId, deviceId, signInId } = principalFor(this.#people(), {
			session: alias.session,
		});
		if (personId === undefined) {
			this.#aliases.delete(value);
			return null;
		}
		return {
			personId,
			...(deviceId ? { deviceId } : {}),
			...(signInId ? { signInId } : {}),
			...(alias.inviteId ? { inviteId: alias.inviteId } : {}),
		};
	}
}
