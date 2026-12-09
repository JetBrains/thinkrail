const PRUNE_ABOVE = 4096;

/** A fixed-window counter per key (a remote address): at most `limit` hits per `windowMs`. */
export class RateWindow {
	readonly #limit: number;
	readonly #windowMs: number;
	readonly #now: () => number;
	readonly #windows = new Map<string, { start: number; count: number }>();

	constructor(limit: number, windowMs: number, now: () => number = Date.now) {
		this.#limit = limit;
		this.#windowMs = windowMs;
		this.#now = now;
	}

	#window(key: string): { start: number; count: number } {
		const now = this.#now();
		const current = this.#windows.get(key);
		if (current && now - current.start < this.#windowMs) return current;
		if (this.#windows.size >= PRUNE_ABOVE) {
			for (const [other, window] of this.#windows) {
				if (now - window.start >= this.#windowMs) this.#windows.delete(other);
			}
		}
		const fresh = { start: now, count: 0 };
		this.#windows.set(key, fresh);
		return fresh;
	}

	/** Counts one hit, reporting whether it stayed within the limit. */
	hit(key: string): boolean {
		const window = this.#window(key);
		window.count += 1;
		return window.count <= this.#limit;
	}

	/** Whether the key has used its window up, without counting. */
	exhausted(key: string): boolean {
		return this.#window(key).count >= this.#limit;
	}
}
