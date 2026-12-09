import { concatBytes, EMPTY, equalBytes, utf8 } from "./bytes";
import { type ChannelPeer, openFrame, type SecureChannel, Session, sealFrame } from "./channel";
import {
	ChannelError,
	type ChannelErrorCode,
	CloseCode,
	closeCodeFor,
	errorForCloseCode,
} from "./errors";
import {
	decodeAccept,
	decodeCode,
	decodeIdentity,
	encodeAccept,
	encodeCode,
	encodeFrame,
	encodeIdentity,
	type Frame,
	FrameType,
	type IdentityRecord,
} from "./frames";
import { type ChannelKeys, verifyBinding } from "./keys";
import {
	HandshakeState,
	type KeyPair,
	MAX_MESSAGE,
	type NoisePattern,
	type TransportCiphers,
} from "./noise";
import type { ChannelTransport } from "./transport";

const PROLOGUE = utf8("thinkrail/channel/v1");
const PATTERN_TAG: Record<NoisePattern, number> = { IK: 1, XX: 2 };
const DEFAULTS = { timeoutMs: 15_000, keepaliveMs: 25_000, deadMs: 60_000 };

interface Timing {
	timeoutMs?: number;
	keepaliveMs?: number;
	deadMs?: number;
}

export interface ConnectOptions extends Timing {
	transport: ChannelTransport;
	keys: ChannelKeys;
	/** `staticPublicKey` pins the responder and selects IK; without it the handshake is XX. */
	expect: { signingPublicKey: Uint8Array; staticPublicKey?: Uint8Array };
	payload?: Uint8Array;
	prologue?: Uint8Array;
}

export type AdmitDecision = { ok: true; payload?: Uint8Array } | { ok: false; reason: string };

export interface AcceptOptions extends Timing {
	transport: ChannelTransport;
	keys: ChannelKeys;
	admit(peer: ChannelPeer): Promise<AdmitDecision>;
	prologue?: Uint8Array;
}

class Link {
	readonly #transport: ChannelTransport;
	readonly #queue: Uint8Array[] = [];
	readonly #failed: Promise<never>;
	#rejectFailed: (error: Error) => void = () => {};
	#waiter: { resolve(bytes: Uint8Array): void; reject(error: Error): void } | undefined;
	#failure: Error | undefined;
	#peerClosed: number | undefined;
	#session: Session | undefined;

	constructor(transport: ChannelTransport) {
		this.#transport = transport;
		this.#failed = new Promise<never>((_, reject) => {
			this.#rejectFailed = reject;
		});
		this.#failed.catch(() => {});
		transport.onMessage((bytes) => this.#message(bytes));
		transport.onClose((code) => this.#closed(code));
	}

	#message(bytes: Uint8Array): void {
		if (this.#session !== undefined) {
			this.#session.receive(bytes);
			return;
		}
		if (this.#failure !== undefined) return;
		const waiter = this.#waiter;
		this.#waiter = undefined;
		if (waiter === undefined) this.#queue.push(bytes);
		else waiter.resolve(bytes);
	}

	#closed(code: number): void {
		if (this.#session !== undefined) this.#session.transportClosed(code);
		else if (this.#queue.length > 0) this.#peerClosed = code;
		else this.fail(errorForCloseCode(code), code);
	}

	fail(error: Error, code: number): void {
		if (this.#failure !== undefined || this.#session !== undefined) return;
		this.#failure = error;
		this.#waiter?.reject(error);
		this.#waiter = undefined;
		this.#rejectFailed(error);
		this.#transport.close(code);
	}

	next(): Promise<Uint8Array> {
		const queued = this.#queue.shift();
		if (queued !== undefined) return Promise.resolve(queued);
		if (this.#peerClosed !== undefined) {
			this.fail(errorForCloseCode(this.#peerClosed), this.#peerClosed);
		}
		if (this.#failure !== undefined) return Promise.reject(this.#failure);
		return new Promise((resolve, reject) => {
			this.#waiter = { resolve, reject };
		});
	}

	guard<T>(work: Promise<T>): Promise<T> {
		return Promise.race([work, this.#failed]);
	}

	send(bytes: Uint8Array<ArrayBuffer>): void {
		if (this.#failure !== undefined) throw this.#failure;
		this.#transport.send(bytes);
	}

	attach(create: () => Session): Session {
		if (this.#failure !== undefined) throw this.#failure;
		const session = create();
		this.#session = session;
		for (const bytes of this.#queue.splice(0)) session.receive(bytes);
		if (this.#peerClosed !== undefined) session.transportClosed(this.#peerClosed);
		return session;
	}

	async run(timeoutMs: number, body: () => Promise<Session>): Promise<SecureChannel> {
		const timer = setTimeout(
			() => this.fail(new ChannelError("timeout", "the handshake timed out"), CloseCode.timeout),
			timeoutMs,
		);
		try {
			return await body();
		} catch (error) {
			this.fail(
				error instanceof Error ? error : new Error(String(error)),
				error instanceof ChannelError ? closeCodeFor(error) : CloseCode.internal,
			);
			throw error;
		} finally {
			clearTimeout(timer);
		}
	}
}

function noise<T>(step: () => T, code: ChannelErrorCode, message: string): T {
	try {
		return step();
	} catch (error) {
		if (error instanceof ChannelError) throw error;
		throw new ChannelError(code, message);
	}
}

function tagged(pattern: NoisePattern, message: Uint8Array): Uint8Array<ArrayBuffer> {
	return concatBytes(Uint8Array.of(PATTERN_TAG[pattern]), message);
}

function patternOf(message: Uint8Array): NoisePattern {
	if (message.length > MAX_MESSAGE + 1) throw new ChannelError("protocol", "oversized handshake");
	if (message[0] === PATTERN_TAG.IK) return "IK";
	if (message[0] === PATTERN_TAG.XX) return "XX";
	throw new ChannelError("protocol", "unknown handshake pattern");
}

function untag(message: Uint8Array, expected: NoisePattern): Uint8Array {
	const pattern = patternOf(message);
	if (pattern === expected) return message.subarray(1);
	if (expected === "IK") {
		throw new ChannelError("identity_mismatch", "the pinned responder answered with XX");
	}
	throw new ChannelError("protocol", "the peer switched handshake patterns");
}

function acceptPayload(frame: Frame): Uint8Array | undefined {
	if (frame.streamId === 0 && frame.type === FrameType.close) {
		const { code, reason } = decodeCode(frame.body);
		throw errorForCloseCode(code, reason);
	}
	if (frame.streamId !== 0 || frame.type !== FrameType.accept) {
		throw new ChannelError("protocol", "expected the accept frame");
	}
	return decodeAccept(frame.body);
}

function staticPair(keys: ChannelKeys): KeyPair {
	return { publicKey: keys.staticPublicKey, privateKey: keys.staticPrivateKey };
}

function ownRecord(keys: ChannelKeys, payload?: Uint8Array): Uint8Array {
	const record: IdentityRecord = { signingPublicKey: keys.signingPublicKey, binding: keys.binding };
	if (payload !== undefined) record.payload = payload;
	const encoded = encodeIdentity(record);
	if (encoded.length > MAX_MESSAGE - 128) throw new RangeError("handshake payload is too large");
	return encoded;
}

function authenticate(
	record: IdentityRecord,
	staticPublicKey: Uint8Array | undefined,
	pinnedSigningKey?: Uint8Array,
): Uint8Array {
	if (
		staticPublicKey === undefined ||
		!verifyBinding(record.signingPublicKey, staticPublicKey, record.binding)
	) {
		throw new ChannelError("identity_mismatch", "the peer's binding does not verify");
	}
	if (pinnedSigningKey !== undefined && !equalBytes(record.signingPublicKey, pinnedSigningKey)) {
		throw new ChannelError("identity_mismatch", "the peer is not the pinned identity");
	}
	return staticPublicKey;
}

function sessionFor(
	link: Link,
	options: Timing & { transport: ChannelTransport },
	state: { initiator: boolean; ciphers: TransportCiphers; handshake: HandshakeState },
	peer: ChannelPeer,
): Session {
	return link.attach(
		() =>
			new Session({
				transport: options.transport,
				ciphers: state.ciphers,
				initiator: state.initiator,
				peer,
				handshakeHash: state.handshake.handshakeHash,
				keepaliveMs: options.keepaliveMs ?? DEFAULTS.keepaliveMs,
				deadMs: options.deadMs ?? DEFAULTS.deadMs,
			}),
	);
}

function peerOf(
	record: IdentityRecord,
	staticPublicKey: Uint8Array,
	payload: Uint8Array | undefined,
): ChannelPeer {
	const peer = { signingPublicKey: record.signingPublicKey, staticPublicKey };
	return payload === undefined ? peer : { ...peer, payload };
}

/** Runs the initiator's handshake: IK against a pinned static key, XX for first contact. */
export function connectChannel(options: ConnectOptions): Promise<SecureChannel> {
	const link = new Link(options.transport);
	return link.run(options.timeoutMs ?? DEFAULTS.timeoutMs, async () => {
		const pinned = options.expect.staticPublicKey;
		const pattern: NoisePattern = pinned === undefined ? "XX" : "IK";
		const handshake = new HandshakeState({
			pattern,
			initiator: true,
			prologue: concatBytes(PROLOGUE, options.prologue ?? EMPTY),
			s: staticPair(options.keys),
			...(pinned === undefined ? {} : { rs: pinned }),
		});
		const own = ownRecord(options.keys, options.payload);
		let record: IdentityRecord;
		if (pattern === "IK") {
			link.send(tagged("IK", handshake.writeMessage(own)));
			const reply = untag(await link.next(), "IK");
			record = decodeIdentity(
				noise(() => handshake.readMessage(reply), "identity_mismatch", "the pinned key failed"),
			);
		} else {
			link.send(tagged("XX", handshake.writeMessage(EMPTY)));
			const reply = untag(await link.next(), "XX");
			record = decodeIdentity(
				noise(() => handshake.readMessage(reply), "protocol", "malformed handshake"),
			);
		}
		const staticPublicKey = authenticate(
			record,
			handshake.remoteStatic,
			options.expect.signingPublicKey,
		);
		if (pattern === "XX") link.send(tagged("XX", handshake.writeMessage(own)));
		const ciphers = handshake.split();
		const payload = acceptPayload(openFrame(ciphers.receive, await link.next()));
		link.send(sealFrame(ciphers.send, encodeFrame(FrameType.accept, 0)));
		return sessionFor(
			link,
			options,
			{ initiator: true, ciphers, handshake },
			peerOf(record, staticPublicKey, payload),
		);
	});
}

/** Runs the responder's handshake; `admit` decides before the channel opens. */
export function acceptChannel(options: AcceptOptions): Promise<SecureChannel> {
	const link = new Link(options.transport);
	return link.run(options.timeoutMs ?? DEFAULTS.timeoutMs, async () => {
		const first = await link.next();
		const pattern = patternOf(first);
		const handshake = new HandshakeState({
			pattern,
			initiator: false,
			prologue: concatBytes(PROLOGUE, options.prologue ?? EMPTY),
			s: staticPair(options.keys),
		});
		const own = ownRecord(options.keys);
		let record: IdentityRecord;
		if (pattern === "IK") {
			record = decodeIdentity(
				noise(
					() => handshake.readMessage(first.subarray(1)),
					"identity_mismatch",
					"the initiator pinned another static key",
				),
			);
		} else {
			const opening = noise(
				() => handshake.readMessage(first.subarray(1)),
				"protocol",
				"malformed handshake",
			);
			if (opening.length !== 0) throw new ChannelError("protocol", "XX opens without a payload");
			link.send(tagged("XX", handshake.writeMessage(own)));
			const third = untag(await link.next(), "XX");
			record = decodeIdentity(
				noise(() => handshake.readMessage(third), "protocol", "malformed handshake"),
			);
		}
		const peer = peerOf(record, authenticate(record, handshake.remoteStatic), record.payload);
		const decision = await link.guard(options.admit(peer));
		if (pattern === "IK") {
			if (!decision.ok) throw new ChannelError("refused", "the peer was refused", decision.reason);
			link.send(tagged("IK", handshake.writeMessage(own)));
		}
		const ciphers = handshake.split();
		if (!decision.ok) {
			link.send(
				sealFrame(
					ciphers.send,
					encodeFrame(FrameType.close, 0, encodeCode(CloseCode.refused, decision.reason)),
				),
			);
			throw new ChannelError("refused", "the peer was refused", decision.reason);
		}
		link.send(
			sealFrame(ciphers.send, encodeFrame(FrameType.accept, 0, encodeAccept(decision.payload))),
		);
		acceptPayload(openFrame(ciphers.receive, await link.next()));
		return sessionFor(link, options, { initiator: false, ciphers, handshake }, peer);
	});
}
