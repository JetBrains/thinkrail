export interface WatchTimings {
	readonly idleMs: number;
	readonly answerMs: number;
	readonly slowestBytesPerMs: number;
}

export const WATCH_TIMINGS: WatchTimings = {
	idleMs: 25_000,
	answerMs: 20_000,
	slowestBytesPerMs: 32,
};

interface WatchedConnection {
	ping(): void;
	bufferedAmount(): number;
	dead(): void;
}

export class ConnectionWatch {
	readonly #connection: WatchedConnection;
	readonly #timings: WatchTimings;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#pings = false;
	#heardAt = 0;
	#askedAt: number | null = null;
	#unsentBytes = 0;
	#extraMs = 0;

	constructor(connection: WatchedConnection, timings: WatchTimings) {
		this.#connection = connection;
		this.#timings = timings;
		this.#awaitFirstSign();
	}

	opened(): void {
		this.#awaitFirstSign();
	}

	begin(): void {
		this.#pings = true;
		this.#checkIn(this.#timings.idleMs);
	}

	heard(): void {
		this.#heardAt = performance.now();
		this.#askedAt = null;
		const waitedLonger = this.#extraMs > 0;
		this.#extraMs = 0;
		if (!this.#pings) clearTimeout(this.#timer);
		else if (waitedLonger) this.#checkIn(this.#timings.idleMs);
	}

	expect(bytes: number): void {
		this.#extraMs = bytes / this.#timings.slowestBytesPerMs;
		if (!this.#pings) this.#awaitFirstSign();
	}

	probe(): void {
		if (this.#pings && this.#askedAt === null) this.#ask();
	}

	stop(): void {
		this.#pings = false;
		clearTimeout(this.#timer);
	}

	#awaitFirstSign(): void {
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => this.#connection.dead(), this.#timings.answerMs + this.#extraMs);
	}

	#ask(): void {
		this.#unsentBytes = this.#connection.bufferedAmount();
		this.#connection.ping();
		this.#askedAt = performance.now();
		this.#checkIn(this.#timings.answerMs + this.#extraMs);
	}

	#check(): void {
		const now = performance.now();
		if (this.#askedAt === null) {
			const quietMs = now - this.#heardAt;
			if (quietMs >= this.#timings.idleMs) this.#ask();
			else this.#checkIn(this.#timings.idleMs - quietMs);
			return;
		}
		const unsentBytes = this.#connection.bufferedAmount();
		if (unsentBytes < this.#unsentBytes) {
			this.#unsentBytes = unsentBytes;
			this.#askedAt = now;
		}
		const leftMs = this.#askedAt + this.#timings.answerMs + this.#extraMs - now;
		if (leftMs > 0) this.#checkIn(leftMs);
		else this.#connection.dead();
	}

	#checkIn(ms: number): void {
		clearTimeout(this.#timer);
		this.#timer = setTimeout(() => this.#check(), Math.ceil(ms));
	}
}
