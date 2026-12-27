import { utf8 } from "./bytes";

/** One ordered, message-preserving byte pipe (a WebSocket's binary messages). */
export interface ChannelTransport {
	send(bytes: Uint8Array<ArrayBuffer>): void;
	close(code?: number): void;
	onMessage(cb: (bytes: Uint8Array) => void): void;
	onClose(cb: (code: number) => void): void;
	bufferedAmount?(): number;
}

function webSocketCloseCode(code: number | undefined): number {
	if (code === undefined) return 1000;
	return code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
}

/** Adapts a browser/Bun client WebSocket; sends made while it is still connecting are queued. */
export function wsTransport(socket: WebSocket): ChannelTransport {
	socket.binaryType = "arraybuffer";
	const pending: Uint8Array<ArrayBuffer>[] = [];
	socket.addEventListener("open", () => {
		for (const bytes of pending.splice(0)) socket.send(bytes);
	});
	return {
		send(bytes) {
			if (socket.readyState === WebSocket.CONNECTING) pending.push(bytes);
			else if (socket.readyState === WebSocket.OPEN) socket.send(bytes);
		},
		close(code) {
			socket.close(webSocketCloseCode(code));
		},
		onMessage(cb) {
			socket.addEventListener("message", (event) => {
				const data: unknown = event.data;
				if (data instanceof ArrayBuffer) cb(new Uint8Array(data));
				else if (typeof data === "string") cb(utf8(data));
			});
		},
		onClose(cb) {
			socket.addEventListener("close", (event) => cb(event.code));
		},
		bufferedAmount() {
			return socket.bufferedAmount;
		},
	};
}

export interface MemoryTransportOptions {
	/** Delivery delay per message, in milliseconds. */
	latencyMs?: number;
	/** Throttles each direction to this many bytes per scheduler tick. */
	bytesPerTick?: number;
	/** Sees every message before delivery; returns the bytes to deliver, or `null` to drop it. */
	tamper?: (bytes: Uint8Array, from: "a" | "b") => Uint8Array | null;
}

const nextTick: (fn: () => void) => void =
	typeof setImmediate === "function" ? (fn) => setImmediate(fn) : (fn) => setTimeout(fn, 0);

class Pipe {
	readonly #options: MemoryTransportOptions;
	readonly #from: "a" | "b";
	readonly #queue: { bytes: Uint8Array | null; left: number }[] = [];
	#buffered = 0;
	#scheduled = false;
	#closeCode: number | undefined;
	deliver: (bytes: Uint8Array) => void = () => {};
	closed: (code: number) => void = () => {};

	constructor(options: MemoryTransportOptions, from: "a" | "b") {
		this.#options = options;
		this.#from = from;
	}

	get buffered(): number {
		return this.#buffered;
	}

	get open(): boolean {
		return this.#closeCode === undefined;
	}

	send(bytes: Uint8Array): void {
		if (!this.open) return;
		this.#queue.push({ bytes: bytes.slice(), left: bytes.length });
		this.#buffered += bytes.length;
		this.#schedule();
	}

	close(code: number): void {
		if (!this.open) return;
		this.#closeCode = code;
		this.#queue.push({ bytes: null, left: 0 });
		this.#schedule();
	}

	#schedule(): void {
		if (this.#scheduled) return;
		this.#scheduled = true;
		nextTick(() => this.#tick());
	}

	#tick(): void {
		this.#scheduled = false;
		let budget = this.#options.bytesPerTick ?? Number.POSITIVE_INFINITY;
		while (this.#queue.length > 0) {
			const head = this.#queue[0];
			if (head === undefined) break;
			const sent = Math.min(head.left, budget);
			head.left -= sent;
			budget -= sent;
			this.#buffered -= sent;
			if (head.left > 0) break;
			this.#queue.shift();
			this.#arrive(head.bytes);
		}
		if (this.#queue.length > 0) this.#schedule();
	}

	#arrive(bytes: Uint8Array | null): void {
		const land = () => {
			if (bytes === null) {
				this.closed(this.#closeCode ?? 1000);
				return;
			}
			const delivered = this.#options.tamper ? this.#options.tamper(bytes, this.#from) : bytes;
			if (delivered !== null) this.deliver(delivered);
		};
		const latency = this.#options.latencyMs ?? 0;
		if (latency > 0) setTimeout(land, latency);
		else land();
	}
}

/** Two linked in-memory transports, for tests. */
export function memoryTransportPair(
	options: MemoryTransportOptions = {},
): [ChannelTransport, ChannelTransport] {
	const fromA = new Pipe(options, "a");
	const fromB = new Pipe(options, "b");
	const end = (outbound: Pipe, inbound: Pipe): ChannelTransport => {
		const messageListeners: ((bytes: Uint8Array) => void)[] = [];
		const closeListeners: ((code: number) => void)[] = [];
		let closed = false;
		const finish = (code: number) => {
			if (closed) return;
			closed = true;
			for (const cb of closeListeners) cb(code);
		};
		inbound.deliver = (bytes) => {
			if (closed) return;
			for (const cb of messageListeners) cb(bytes);
		};
		inbound.closed = (code) => {
			outbound.close(code);
			finish(code);
		};
		return {
			send: (bytes) => outbound.send(bytes),
			close: (code = 1000) => {
				if (!outbound.open) return;
				outbound.close(code);
				nextTick(() => finish(code));
			},
			onMessage: (cb) => {
				messageListeners.push(cb);
			},
			onClose: (cb) => {
				closeListeners.push(cb);
			},
			bufferedAmount: () => outbound.buffered,
		};
	};
	return [end(fromA, fromB), end(fromB, fromA)];
}
