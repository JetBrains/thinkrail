import { randomBytes } from "node:crypto";

export const SESSION_TTL_MS = 14 * 24 * 60 * 60_000;
const MAX_SESSIONS_PER_DEVICE = 32;

export interface Session {
	readonly personId: string;
	readonly deviceId: string;
	expiresAt: number;
}

/** Signed-in device sessions by cookie value, in memory: a restart drops them and devices sign in again. */
export class Sessions {
	readonly #now: () => number;
	readonly #byValue = new Map<string, Session>();

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	create(personId: string, deviceId: string): { value: string; expiresAt: number } {
		const mine = [...this.#byValue].filter(([, session]) => session.deviceId === deviceId);
		for (const [value] of mine.slice(0, Math.max(0, mine.length - MAX_SESSIONS_PER_DEVICE + 1))) {
			this.#byValue.delete(value);
		}
		const value = randomBytes(32).toString("base64url");
		const expiresAt = this.#now() + SESSION_TTL_MS;
		this.#byValue.set(value, { personId, deviceId, expiresAt });
		return { value, expiresAt };
	}

	/** The live session for a cookie value, its expiry moved on by use; null when unknown or expired. */
	resolve(value: string): Session | null {
		const session = this.#byValue.get(value);
		if (!session) return null;
		const now = this.#now();
		if (session.expiresAt <= now) {
			this.#byValue.delete(value);
			return null;
		}
		session.expiresAt = now + SESSION_TTL_MS;
		return session;
	}

	drop(value: string): void {
		this.#byValue.delete(value);
	}

	dropWhere(matches: (session: Session) => boolean): void {
		for (const [value, session] of this.#byValue) {
			if (matches(session)) this.#byValue.delete(value);
		}
	}
}
