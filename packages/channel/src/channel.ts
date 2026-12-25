import { EMPTY, utf8 } from "./bytes";
import { ChannelError, CloseCode, closeCodeFor, StreamFailure } from "./errors";
import {
	decodeCode,
	decodeFrame,
	decodeOpen,
	decodeU32,
	decodeU64,
	encodeCode,
	encodeFrame,
	encodeOpen,
	encodeU32,
	encodeU64,
	type Frame,
	FrameType,
	type FrameTypeId,
	MAX_DATA,
} from "./frames";
import { type CipherState, MAX_MESSAGE, type TransportCiphers } from "./noise";
import type { ChannelTransport } from "./transport";

export const STREAM_WINDOW = 256 * 1024;
const CREDIT_BATCH = 32 * 1024;
export const HIGH_WATER = 1024 * 1024;
const BACKPRESSURE_POLL_MS = 10;
const REKEY_INTERVAL = 2 ** 32;
const MAX_STREAM_ID = 0xffffffff;
const CONSUMER_FAILED = 1;

export interface ChannelPeer {
	readonly signingPublicKey: Uint8Array;
	readonly staticPublicKey: Uint8Array;
	readonly payload?: Uint8Array;
}

/** `error` is set when this side detected the failure or the transport dropped without a CLOSE. */
export interface ChannelCloseEvent {
	readonly code: number;
	readonly reason: string;
	readonly error?: ChannelError;
}

export interface ChannelStream {
	readonly id: number;
	readonly kind: string;
	readonly header: Uint8Array;
	/** Bytes written but not yet handed to the transport (waiting for credit or for the transport). */
	readonly bufferedAmount: number;
	write(bytes: Uint8Array | string): Promise<void>;
	end(): void;
	/** Ends the stream without calling this side's `onReset`: the caller already knows. */
	reset(code: number, reason?: string): void;
	/** A handler that throws resets the stream, and this side's `onReset` is called too. */
	onData(cb: (bytes: Uint8Array) => void | Promise<void>): void;
	onEnd(cb: () => void): void;
	onReset(cb: (code: number, reason: string) => void): void;
}

export interface SecureChannel {
	readonly peer: ChannelPeer;
	readonly handshakeHash: Uint8Array;
	openStream(kind: string, header?: Uint8Array): ChannelStream;
	onStream(cb: (stream: ChannelStream) => void): void;
	close(code?: number, reason?: string): void;
	onClose(cb: (event: ChannelCloseEvent) => void): void;
}

export function sealFrame(cipher: CipherState, plaintext: Uint8Array): Uint8Array<ArrayBuffer> {
	const ciphertext = cipher.encryptWithAd(EMPTY, plaintext);
	if (cipher.nonce % REKEY_INTERVAL === 0) cipher.rekey();
	return ciphertext;
}

export function openFrame(cipher: CipherState, ciphertext: Uint8Array): Frame {
	if (ciphertext.length > MAX_MESSAGE) throw new ChannelError("protocol", "oversized frame");
	let plaintext: Uint8Array;
	try {
		plaintext = cipher.decryptWithAd(EMPTY, ciphertext);
	} catch {
		throw new ChannelError("protocol", "a frame failed authentication");
	}
	if (cipher.nonce % REKEY_INTERVAL === 0) cipher.rekey();
	return decodeFrame(plaintext);
}

function invoke(fn: () => void): void {
	try {
		fn();
	} catch (error) {
		queueMicrotask(() => {
			throw error;
		});
	}
}

interface QueuedData {
	bytes: Uint8Array;
	readonly done: PendingWrite | undefined;
}

type Queued = QueuedData | "end";

interface PendingWrite {
	resolve(): void;
	reject(error: Error): void;
}

interface Termination {
	readonly code: number;
	readonly reason: string;
}

class Stream implements ChannelStream {
	readonly id: number;
	readonly kind: string;
	readonly header: Uint8Array;
	readonly #session: Session;
	readonly #queue: Queued[] = [];
	readonly #writes = new Set<PendingWrite>();
	readonly #inbox: Uint8Array[] = [];
	#queuedBytes = 0;
	#sendWindow = STREAM_WINDOW;
	#receiveWindow = STREAM_WINDOW;
	#uncredited = 0;
	#delivering = false;
	#localEnded = false;
	#endSent = false;
	#remoteEnded = false;
	#endConsumed = false;
	#endNotified = false;
	#terminated: Termination | undefined;
	#resetNotice: Termination | undefined;
	#onData: ((bytes: Uint8Array) => void | Promise<void>) | undefined;
	#onEnd: (() => void) | undefined;
	#onReset: ((code: number, reason: string) => void) | undefined;

	constructor(session: Session, id: number, kind: string, header: Uint8Array) {
		this.#session = session;
		this.id = id;
		this.kind = kind;
		this.header = header;
	}

	get hasQueued(): boolean {
		return this.#queue.length > 0;
	}

	get bufferedAmount(): number {
		return this.#queuedBytes;
	}

	write(data: Uint8Array | string): Promise<void> {
		if (this.#terminated !== undefined) {
			return Promise.reject(new ChannelError("closed", "the stream was reset"));
		}
		if (this.#localEnded) return Promise.reject(new ChannelError("closed", "the stream has ended"));
		const bytes = typeof data === "string" ? utf8(data) : data.slice();
		if (bytes.length === 0) return Promise.resolve();
		return new Promise((resolve, reject) => {
			const write = { resolve, reject };
			this.#writes.add(write);
			this.#queuedBytes += bytes.length;
			for (let offset = 0; offset < bytes.length; offset += MAX_DATA) {
				const last = offset + MAX_DATA >= bytes.length;
				this.#queue.push({
					bytes: bytes.subarray(offset, offset + MAX_DATA),
					done: last ? write : undefined,
				});
			}
			this.#session.schedule(this);
		});
	}

	end(): void {
		if (this.#terminated !== undefined || this.#localEnded) return;
		this.#localEnded = true;
		this.#queue.push("end");
		this.#session.schedule(this);
	}

	reset(code: number, reason = ""): void {
		this.#abort({ code, reason }, false);
	}

	onData(cb: (bytes: Uint8Array) => void | Promise<void>): void {
		this.#onData = cb;
		this.#drain();
	}

	onEnd(cb: () => void): void {
		this.#onEnd = cb;
		this.#notifyEnd();
	}

	onReset(cb: (code: number, reason: string) => void): void {
		this.#onReset = cb;
		this.#notifyReset();
	}

	sendNext(): boolean {
		const head = this.#queue[0];
		if (head === undefined) return false;
		if (head === "end") {
			this.#queue.shift();
			this.#endSent = true;
			this.#session.sendFrame(FrameType.end, this.id);
			this.#maybeFinish();
			return true;
		}
		if (this.#sendWindow === 0) return false;
		const size = Math.min(head.bytes.length, this.#sendWindow);
		this.#session.sendFrame(FrameType.data, this.id, head.bytes.subarray(0, size));
		this.#sendWindow -= size;
		this.#queuedBytes -= size;
		if (size < head.bytes.length) {
			head.bytes = head.bytes.subarray(size);
		} else {
			this.#queue.shift();
			if (head.done !== undefined) {
				this.#writes.delete(head.done);
				head.done.resolve();
			}
		}
		return true;
	}

	receiveData(bytes: Uint8Array): void {
		if (this.#remoteEnded) throw new ChannelError("protocol", "data after end");
		if (bytes.length > this.#receiveWindow) {
			throw new ChannelError("protocol", "the peer exceeded the stream window");
		}
		this.#receiveWindow -= bytes.length;
		this.#inbox.push(bytes);
		this.#drain();
	}

	receiveCredit(credit: number): void {
		this.#sendWindow += credit;
		if (this.hasQueued) this.#session.pump();
	}

	receiveEnd(): void {
		if (this.#remoteEnded) throw new ChannelError("protocol", "a second end");
		this.#remoteEnded = true;
		this.#drain();
	}

	receiveReset(code: number, reason: string): void {
		this.#terminate({ code, reason }, true);
	}

	channelClosed(event: ChannelCloseEvent): void {
		this.#terminate({ code: event.code, reason: event.reason }, true);
	}

	#drain(): void {
		if (this.#delivering || this.#terminated !== undefined) return;
		this.#delivering = true;
		this.#deliver().then(
			() => {},
			() => {},
		);
	}

	async #deliver(): Promise<void> {
		while (this.#terminated === undefined && this.#onData !== undefined) {
			const handler = this.#onData;
			const chunk = this.#inbox.shift();
			if (chunk === undefined) break;
			try {
				const pending = handler(chunk);
				if (pending !== undefined) await pending;
			} catch (error) {
				this.#abort(
					error instanceof StreamFailure
						? { code: error.code, reason: error.message }
						: { code: CONSUMER_FAILED, reason: "consumer failed" },
					true,
				);
				break;
			}
			this.#uncredited += chunk.length;
			if (
				this.#terminated === undefined &&
				!this.#remoteEnded &&
				(this.#uncredited >= CREDIT_BATCH || this.#inbox.length === 0)
			) {
				this.#session.sendFrame(FrameType.credit, this.id, encodeU32(this.#uncredited));
				this.#receiveWindow += this.#uncredited;
				this.#uncredited = 0;
			}
		}
		this.#delivering = false;
		if (this.#terminated === undefined && this.#remoteEnded && this.#inbox.length === 0) {
			this.#endConsumed = true;
			this.#notifyEnd();
			this.#maybeFinish();
		}
	}

	#notifyEnd(): void {
		const cb = this.#onEnd;
		if (!this.#endConsumed || this.#endNotified || cb === undefined) return;
		this.#endNotified = true;
		invoke(cb);
	}

	#notifyReset(): void {
		const notice = this.#resetNotice;
		const cb = this.#onReset;
		if (notice === undefined || cb === undefined) return;
		this.#resetNotice = undefined;
		invoke(() => cb(notice.code, notice.reason));
	}

	#maybeFinish(): void {
		if (this.#endSent && this.#endConsumed) this.#session.forget(this);
	}

	#abort(termination: Termination, notify: boolean): void {
		if (this.#terminated !== undefined) return;
		const { code, reason } = termination;
		this.#session.sendFrame(FrameType.reset, this.id, encodeCode(code, reason));
		this.#terminate(termination, notify);
	}

	#terminate(termination: Termination, notify: boolean): void {
		if (this.#terminated !== undefined) return;
		this.#terminated = termination;
		this.#queue.length = 0;
		this.#queuedBytes = 0;
		this.#inbox.length = 0;
		const error = new ChannelError("closed", `the stream was reset (${termination.code})`);
		for (const write of this.#writes) write.reject(error);
		this.#writes.clear();
		this.#session.forget(this);
		if (notify) {
			this.#resetNotice = termination;
			this.#notifyReset();
		}
	}
}

export interface SessionOptions {
	transport: ChannelTransport;
	ciphers: TransportCiphers;
	initiator: boolean;
	peer: ChannelPeer;
	handshakeHash: Uint8Array;
	keepaliveMs: number;
	deadMs: number;
}

export class Session implements SecureChannel {
	readonly peer: ChannelPeer;
	readonly handshakeHash: Uint8Array;
	readonly #transport: ChannelTransport;
	readonly #ciphers: TransportCiphers;
	readonly #initiator: boolean;
	readonly #deadMs: number;
	readonly #streams = new Map<number, Stream>();
	readonly #sending = new Set<Stream>();
	readonly #incoming: Stream[] = [];
	readonly #closeListeners: ((event: ChannelCloseEvent) => void)[] = [];
	readonly #keepalive: ReturnType<typeof setInterval>;
	#onStream: ((stream: ChannelStream) => void) | undefined;
	#nextId: number;
	#lastPeerId = 0;
	#pingNonce = 0;
	#deadline: ReturnType<typeof setTimeout> | undefined;
	#backpressure: ReturnType<typeof setTimeout> | undefined;
	#closed: ChannelCloseEvent | undefined;

	constructor(options: SessionOptions) {
		this.peer = options.peer;
		this.handshakeHash = options.handshakeHash;
		this.#transport = options.transport;
		this.#ciphers = options.ciphers;
		this.#initiator = options.initiator;
		this.#deadMs = options.deadMs;
		this.#nextId = options.initiator ? 1 : 2;
		this.#keepalive = setInterval(() => this.#ping(), options.keepaliveMs);
	}

	openStream(kind: string, header: Uint8Array = EMPTY): ChannelStream {
		if (this.#closed !== undefined) throw new ChannelError("closed", "the channel is closed");
		const body = encodeOpen(kind, header);
		if (this.#nextId > MAX_STREAM_ID) throw new RangeError("stream ids are exhausted");
		const stream = new Stream(this, this.#nextId, kind, header.slice());
		this.#nextId += 2;
		this.sendFrame(FrameType.open, stream.id, body);
		this.#streams.set(stream.id, stream);
		return stream;
	}

	onStream(cb: (stream: ChannelStream) => void): void {
		this.#onStream = cb;
		for (const stream of this.#incoming.splice(0)) invoke(() => cb(stream));
	}

	close(code: number = CloseCode.normal, reason = ""): void {
		if (this.#closed !== undefined) return;
		this.sendFrame(FrameType.close, 0, encodeCode(code, reason));
		this.#finish({ code, reason });
		this.#transport.close(code);
	}

	onClose(cb: (event: ChannelCloseEvent) => void): void {
		const closed = this.#closed;
		if (closed === undefined) this.#closeListeners.push(cb);
		else invoke(() => cb(closed));
	}

	receive(ciphertext: Uint8Array): void {
		if (this.#closed !== undefined) return;
		try {
			this.#dispatch(openFrame(this.#ciphers.receive, ciphertext));
		} catch (error) {
			this.#fail(
				error instanceof ChannelError ? error : new ChannelError("protocol", "malformed frame"),
			);
		}
	}

	transportClosed(code: number): void {
		if (this.#closed !== undefined) return;
		this.#finish({
			code,
			reason: "",
			error: new ChannelError("closed", `the transport closed (${code})`),
		});
	}

	sendFrame(type: FrameTypeId, streamId: number, body?: Uint8Array): void {
		if (this.#closed !== undefined) return;
		this.#transport.send(sealFrame(this.#ciphers.send, encodeFrame(type, streamId, body)));
	}

	schedule(stream: Stream): void {
		this.#sending.add(stream);
		this.pump();
	}

	pump(): void {
		let progressed = true;
		while (progressed && this.#sending.size > 0) {
			progressed = false;
			for (const stream of [...this.#sending]) {
				if (this.#closed !== undefined || this.#backpressure !== undefined) return;
				if ((this.#transport.bufferedAmount?.() ?? 0) >= HIGH_WATER) {
					this.#backpressure = setTimeout(() => {
						this.#backpressure = undefined;
						this.pump();
					}, BACKPRESSURE_POLL_MS);
					return;
				}
				if (stream.sendNext()) progressed = true;
				if (!stream.hasQueued) this.#sending.delete(stream);
			}
		}
	}

	forget(stream: Stream): void {
		this.#streams.delete(stream.id);
		this.#sending.delete(stream);
	}

	#dispatch({ type, streamId, body }: Frame): void {
		switch (type) {
			case FrameType.open:
				this.#opened(streamId, body);
				return;
			case FrameType.data:
				this.#stream(streamId)?.receiveData(body);
				return;
			case FrameType.credit:
				this.#stream(streamId)?.receiveCredit(decodeU32(body));
				return;
			case FrameType.end:
				if (body.length !== 0) throw new ChannelError("protocol", "end carries a body");
				this.#stream(streamId)?.receiveEnd();
				return;
			case FrameType.reset: {
				const { code, reason } = decodeCode(body);
				this.#stream(streamId)?.receiveReset(code, reason);
				return;
			}
			case FrameType.ping:
				this.#control(streamId);
				this.sendFrame(FrameType.pong, 0, encodeU64(decodeU64(body)));
				return;
			case FrameType.pong:
				this.#control(streamId);
				if (decodeU64(body) === this.#pingNonce && this.#deadline !== undefined) {
					clearTimeout(this.#deadline);
					this.#deadline = undefined;
				}
				return;
			case FrameType.close: {
				this.#control(streamId);
				const { code, reason } = decodeCode(body);
				this.#finish({ code, reason });
				this.#transport.close(code);
				return;
			}
			default:
				throw new ChannelError("protocol", `unexpected frame type ${type}`);
		}
	}

	#control(streamId: number): void {
		if (streamId !== 0) throw new ChannelError("protocol", "control frame on a stream");
	}

	#ours(id: number): boolean {
		return (id % 2 === 1) === this.#initiator;
	}

	#stream(id: number): Stream | undefined {
		if (id === 0) throw new ChannelError("protocol", "stream frame on stream 0");
		const stream = this.#streams.get(id);
		if (stream !== undefined) return stream;
		if (this.#ours(id) ? id < this.#nextId : id <= this.#lastPeerId) return undefined;
		throw new ChannelError("protocol", "frame for a stream that was never opened");
	}

	#opened(id: number, body: Uint8Array): void {
		if (id === 0 || this.#ours(id) || id <= this.#lastPeerId) {
			throw new ChannelError("protocol", "invalid stream id");
		}
		const { kind, header } = decodeOpen(body);
		this.#lastPeerId = id;
		const stream = new Stream(this, id, kind, header);
		this.#streams.set(id, stream);
		const cb = this.#onStream;
		if (cb === undefined) this.#incoming.push(stream);
		else invoke(() => cb(stream));
	}

	#ping(): void {
		if (this.#deadline !== undefined) return;
		this.#pingNonce++;
		this.sendFrame(FrameType.ping, 0, encodeU64(this.#pingNonce));
		this.#deadline = setTimeout(
			() => this.#fail(new ChannelError("timeout", "the peer stopped answering pings")),
			this.#deadMs,
		);
	}

	#fail(error: ChannelError): void {
		if (this.#closed !== undefined) return;
		const code = closeCodeFor(error);
		this.sendFrame(FrameType.close, 0, encodeCode(code, error.code));
		this.#finish({ code, reason: error.code, error });
		this.#transport.close(code);
	}

	#finish(event: ChannelCloseEvent): void {
		this.#closed = event;
		clearInterval(this.#keepalive);
		if (this.#deadline !== undefined) clearTimeout(this.#deadline);
		if (this.#backpressure !== undefined) clearTimeout(this.#backpressure);
		for (const stream of [...this.#streams.values()]) stream.channelClosed(event);
		this.#streams.clear();
		this.#sending.clear();
		this.#incoming.length = 0;
		for (const cb of this.#closeListeners.splice(0)) invoke(() => cb(event));
	}
}
