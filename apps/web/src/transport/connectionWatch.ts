export interface WatchTimings {
	/** Silence after which the host is asked for an answer. */
	readonly idleMs: number;
	/** How long that answer, the opening of the socket, or the first message after it may take. */
	readonly answerMs: number;
	/** The slowest link a large message is still waited for on. */
	readonly slowestBytesPerMs: number;
}

export const WATCH_TIMINGS: WatchTimings = {
	idleMs: 25_000,
	answerMs: 20_000,
	slowestBytesPerMs: 32,
};

interface WatchedConnection {
	ping(): void;
	/** Bytes this page has not handed to the network yet. */
	bufferedAmount(): number;
	dead(): void;
}

/**
 * Tells when one connection is dead although its socket has not closed. Everything that arrives counts as life, and so
 * does an upload that moves; only a host that offered pings is asked for an answer.
 */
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

	/** The socket is open; the host's first message is still to come. */
	opened(): void {
		this.#awaitFirstSign();
	}

	/** The host answers pings. */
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

	/** The next message is this large, and nothing is heard until all of it is here. */
	expect(bytes: number): void {
		this.#extraMs = bytes / this.#timings.slowestBytesPerMs;
		if (!this.#pings) this.#awaitFirstSign();
	}

	/** Asks now instead of after the silence: the page woke, or its network changed. */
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
