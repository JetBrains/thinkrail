import { randomBytes, randomUUID } from "node:crypto";

export const SESSION_TTL_MS = 14 * 24 * 60 * 60_000;
const MAX_SESSIONS_PER_DEVICE = 32;
export const MAX_OWNER_SESSIONS = 64;

const sessionValue = (): string => randomBytes(32).toString("base64url");

export interface Session {
	/** Names the session where its cookie's value must not go. */
	readonly id: string;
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
		const value = sessionValue();
		const expiresAt = this.#now() + SESSION_TTL_MS;
		this.#byValue.set(value, { id: randomUUID(), personId, deviceId, expiresAt });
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

	has(id: string): boolean {
		return [...this.#byValue.values()].some((session) => session.id === id);
	}

	drop(value: string): void {
		this.#byValue.delete(value);
	}

	/** Ends every session of the device this one belongs to, answering their ids: a browser that signed in again holds several. */
	dropDevice(value: string): string[] {
		const deviceId = this.#byValue.get(value)?.deviceId;
		const ended = [...this.#byValue].filter(([, session]) => session.deviceId === deviceId);
		for (const [mine] of ended) this.#byValue.delete(mine);
		return ended.map(([, session]) => session.id);
	}

	dropWhere(matches: (session: Session) => boolean): void {
		for (const [value, session] of this.#byValue) {
			if (matches(session)) this.#byValue.delete(value);
		}
	}
}

/** What `?owner=` exchanges the owner token for: in memory, so a leaked cookie dies with the process. */
export class OwnerSessions {
	/** Ids by cookie value. */
	readonly #live = new Map<string, string>();

	create(): string {
		while (this.#live.size >= MAX_OWNER_SESSIONS) {
			const oldest = this.#live.keys().next().value;
			if (oldest === undefined) break;
			this.#live.delete(oldest);
		}
		const value = sessionValue();
		this.#live.set(value, randomUUID());
		return value;
	}

	idOf(value: string | null | undefined): string | undefined {
		return value ? this.#live.get(value) : undefined;
	}

	has(id: string): boolean {
		return [...this.#live.values()].some((live) => live === id);
	}

	/** Ends the session, answering its id when it was there. */
	drop(value: string): string | undefined {
		const id = this.#live.get(value);
		this.#live.delete(value);
		return id;
	}

	clear(): void {
		this.#live.clear();
	}
}
