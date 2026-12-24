import { randomBytes } from "node:crypto";
import { ACCESS_KEY_BYTES, type AccessChallenge } from "@thinkrail/contracts";

export const CHALLENGE_TTL_MS = 2 * 60_000;
export const MAX_LIVE_CHALLENGES = 1024;

/** Single-use random challenges a device signs; the oldest is dropped once too many are live. */
export class Challenges {
	readonly #live = new Map<string, number>();
	readonly #now: () => number;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	issue(): AccessChallenge {
		const now = this.#now();
		for (const [challenge, expiresAt] of this.#live) {
			if (expiresAt <= now) this.#live.delete(challenge);
		}
		while (this.#live.size >= MAX_LIVE_CHALLENGES) {
			const oldest = this.#live.keys().next().value;
			if (oldest === undefined) break;
			this.#live.delete(oldest);
		}
		const challenge = randomBytes(ACCESS_KEY_BYTES).toString("base64url");
		const expiresAt = now + CHALLENGE_TTL_MS;
		this.#live.set(challenge, expiresAt);
		return { challenge, expiresAt };
	}

	/** Uses the challenge up: true once for a live one, false for an unknown, used or expired one. */
	consume(challenge: string): boolean {
		const expiresAt = this.#live.get(challenge);
		if (expiresAt === undefined) return false;
		this.#live.delete(challenge);
		return expiresAt > this.#now();
	}
}
