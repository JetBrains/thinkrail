import type { ChannelStream } from "./channel";
import { readStreamMessages, writeStreamMessage } from "./messages";
import type { ChannelTransport } from "./transport";

/** A transport message is a Noise message or a frame, both within 65535 bytes plus the pattern tag. */
const MAX_TRANSPORT_MESSAGE = 65536;
const NORMAL_CLOSURE = 1000;

/** The close code a `streamTransport` peer sent as its last message, or null for any other text. */
export function streamCloseCode(text: string): number | null {
	if (!/^\d{4}$/.test(text)) return null;
	const code = Number(text);
	return code >= 1000 && code <= 4999 ? code : null;
}

/** A channel stream as another channel's transport: binary messages, then the close code as a text message. */
export function streamTransport(stream: ChannelStream): ChannelTransport {
	const inbox: Uint8Array[] = [];
	let onMessage: ((bytes: Uint8Array) => void) | undefined;
	let onClose: ((code: number) => void) | undefined;
	let closedWith: number | undefined;
	let closing: number | undefined;

	const closed = (code: number): void => {
		if (closedWith !== undefined) return;
		closedWith = code;
		onClose?.(code);
	};
	readStreamMessages(stream, MAX_TRANSPORT_MESSAGE, (message) => {
		if (closedWith !== undefined) return;
		if (typeof message === "string") {
			closed(streamCloseCode(message) ?? NORMAL_CLOSURE);
			stream.end();
			return;
		}
		if (onMessage) onMessage(message);
		else inbox.push(message);
	});
	stream.onEnd(() => {
		closed(closing ?? NORMAL_CLOSURE);
		stream.end();
	});
	stream.onReset((code) => closed(code));

	return {
		send(bytes) {
			if (closing !== undefined || closedWith !== undefined) return;
			writeStreamMessage(stream, bytes).catch(() => {});
		},
		close(code = NORMAL_CLOSURE) {
			if (closing !== undefined || closedWith !== undefined) return;
			closing = code;
			writeStreamMessage(stream, String(code)).catch(() => {});
			stream.end();
			setTimeout(() => closed(code), 0);
		},
		onMessage(cb) {
			onMessage = cb;
			for (const bytes of inbox.splice(0)) cb(bytes);
		},
		onClose(cb) {
			onClose = cb;
			if (closedWith !== undefined) cb(closedWith);
		},
		bufferedAmount: () => stream.bufferedAmount,
	};
}

/** The server side of a WebSocket, as Bun's `ServerWebSocket` has it. */
export interface ServerSocket {
	readonly readyState: number;
	send(bytes: Uint8Array<ArrayBuffer>): number;
	close(code?: number): void;
	terminate(): void;
	getBufferedAmount(): number;
}

/** A server-side WebSocket as a transport; the caller's socket handlers feed `received` and `closed`. */
export class ServerSocketTransport implements ChannelTransport {
	readonly #socket: ServerSocket;
	readonly #inbox: Uint8Array[] = [];
	#onMessage: ((bytes: Uint8Array) => void) | undefined;
	#onClose: ((code: number) => void) | undefined;
	#closedWith: number | undefined;

	constructor(socket: ServerSocket) {
		this.#socket = socket;
	}

	send(bytes: Uint8Array<ArrayBuffer>): void {
		if (this.#socket.send(bytes) === 0 && this.#socket.readyState === WebSocket.OPEN) {
			this.#socket.terminate();
		}
	}

	close(code?: number): void {
		this.#socket.close(code);
	}

	onMessage(cb: (bytes: Uint8Array) => void): void {
		this.#onMessage = cb;
		for (const bytes of this.#inbox.splice(0)) cb(bytes);
	}

	onClose(cb: (code: number) => void): void {
		this.#onClose = cb;
		if (this.#closedWith !== undefined) cb(this.#closedWith);
	}

	bufferedAmount(): number {
		return this.#socket.getBufferedAmount();
	}

	/** A text message is no channel traffic: the socket closes with `protocol`. */
	received(message: string | Uint8Array): void {
		if (typeof message === "string") {
			this.#socket.close(4400);
			return;
		}
		if (this.#onMessage) this.#onMessage(message);
		else this.#inbox.push(message);
	}

	closed(code: number): void {
		if (this.#closedWith !== undefined) return;
		this.#closedWith = code;
		this.#onClose?.(code);
	}
}
