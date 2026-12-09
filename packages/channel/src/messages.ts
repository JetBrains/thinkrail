import { ByteWriter, utf8 } from "./bytes";
import type { ChannelStream } from "./channel";
import { ChannelError } from "./errors";

/** One WebSocket-style message carried on a stream: text or binary. */
export type StreamMessage = string | Uint8Array;

const TEXT = 1;
const BINARY = 2;
const HEADER_BYTES = 5;
const MESSAGE_TOO_BIG = 1009;
const MALFORMED_MESSAGE = 1002;

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

function header(length: number, kind: number): Uint8Array {
	return new ByteWriter().u32(length).u8(kind).finish();
}

/** A message as stream bytes: `u32` body length, `u8` kind (1 text, 2 binary), the body. */
export function encodeStreamMessage(message: StreamMessage): Uint8Array {
	const text = typeof message === "string";
	const body = text ? utf8(message) : message;
	return new ByteWriter()
		.u32(body.length)
		.u8(text ? TEXT : BINARY)
		.bytes(body)
		.finish();
}

/** Splits a stream's bytes back into messages, whatever the chunking. */
export class StreamMessageReader {
	readonly #maxBytes: number;
	readonly #chunks: Uint8Array[] = [];
	#buffered = 0;
	#pending: { length: number; kind: number } | undefined;

	/** A message whose body is over `maxBytes` is a `protocol` failure before any of it is buffered. */
	constructor(maxBytes: number) {
		this.#maxBytes = maxBytes;
	}

	push(chunk: Uint8Array): StreamMessage[] {
		if (chunk.length > 0) {
			this.#chunks.push(chunk);
			this.#buffered += chunk.length;
		}
		const messages: StreamMessage[] = [];
		for (;;) {
			if (this.#pending === undefined) {
				if (this.#buffered < HEADER_BYTES) return messages;
				const head = this.#take(HEADER_BYTES);
				const view = new DataView(head.buffer, head.byteOffset, HEADER_BYTES);
				const length = view.getUint32(0);
				const kind = view.getUint8(4);
				if (kind !== TEXT && kind !== BINARY) {
					throw new ChannelError("protocol", "unknown stream message kind");
				}
				if (length > this.#maxBytes) throw new RangeError("stream message is too big");
				this.#pending = { length, kind };
			}
			const { length, kind } = this.#pending;
			if (this.#buffered < length) return messages;
			this.#pending = undefined;
			const body = this.#take(length);
			if (kind === BINARY) {
				messages.push(body);
				continue;
			}
			try {
				messages.push(strictUtf8.decode(body));
			} catch {
				throw new ChannelError("protocol", "a text stream message is not UTF-8");
			}
		}
	}

	#take(length: number): Uint8Array {
		const first = this.#chunks[0];
		if (first !== undefined && first.length >= length) {
			const out = first.slice(0, length);
			if (first.length === length) this.#chunks.shift();
			else this.#chunks[0] = first.subarray(length);
			this.#buffered -= length;
			return out;
		}
		const out = new Uint8Array(length);
		let offset = 0;
		while (offset < length) {
			const head = this.#chunks[0];
			if (head === undefined) break;
			const need = length - offset;
			if (head.length <= need) {
				out.set(head, offset);
				offset += head.length;
				this.#chunks.shift();
			} else {
				out.set(head.subarray(0, need), offset);
				this.#chunks[0] = head.subarray(need);
				offset += need;
			}
		}
		this.#buffered -= length;
		return out;
	}
}

/** Writes one message; resolves once all of it is handed to the transport, as `write` does. */
export function writeStreamMessage(stream: ChannelStream, message: StreamMessage): Promise<void> {
	const text = typeof message === "string";
	const body = text ? utf8(message) : message;
	return Promise.all([
		stream.write(header(body.length, text ? TEXT : BINARY)),
		stream.write(body),
	]).then(() => {});
}

/**
 * Calls `onMessage` for each message on the stream, awaiting it before the stream credits more data.
 * An oversized or malformed message resets the stream (1009 / 1002, as a WebSocket would close).
 */
export function readStreamMessages(
	stream: ChannelStream,
	maxBytes: number,
	onMessage: (message: StreamMessage) => void | Promise<void>,
): void {
	const reader = new StreamMessageReader(maxBytes);
	let failed = false;
	stream.onData(async (chunk) => {
		if (failed) return;
		let messages: StreamMessage[];
		try {
			messages = reader.push(chunk);
		} catch (error) {
			failed = true;
			stream.reset(
				error instanceof RangeError ? MESSAGE_TOO_BIG : MALFORMED_MESSAGE,
				error instanceof RangeError ? "message too big" : "malformed message",
			);
			return;
		}
		for (const message of messages) {
			const pending = onMessage(message);
			if (pending !== undefined) await pending;
		}
	});
}
