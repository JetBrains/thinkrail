import { createHash } from "node:crypto";

const MAX_KNOWN_PER_HOST = 4096;

/** The browser sessions each host answered as signed in, as digests; only a host's answer adds or removes one, and only its own. */
export class KnownSessions {
	readonly #known = new Map<string, Set<string>>();

	has(hostId: string, credentials: string): boolean {
		return this.#known.get(hostId)?.has(digest(credentials)) ?? false;
	}

	answered(hostId: string, credentials: string, signedIn: boolean): void {
		if (credentials === "") return;
		const known = this.#known.get(hostId) ?? new Set();
		const key = digest(credentials);
		known.delete(key);
		if (signedIn) {
			known.add(key);
			const [oldest] = known;
			if (oldest !== undefined && known.size > MAX_KNOWN_PER_HOST) known.delete(oldest);
		}
		if (known.size > 0) this.#known.set(hostId, known);
		else this.#known.delete(hostId);
	}
}

const digest = (credentials: string): string =>
	createHash("sha256").update(credentials).digest("base64");
