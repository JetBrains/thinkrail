import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { blake2s } from "@noble/hashes/blake2.js";
import { hmac } from "@noble/hashes/hmac.js";
import { concatBytes, EMPTY, utf8 } from "./bytes";

const DHLEN = 32;
const HASHLEN = 32;
export const TAGLEN = 16;
export const MAX_MESSAGE = 65535;

export type NoisePattern = "IK" | "XX";

export interface KeyPair {
	readonly publicKey: Uint8Array;
	readonly privateKey: Uint8Array;
}

type Token = "e" | "s" | "ee" | "es" | "se" | "ss";

interface PatternShape {
	readonly responderPreMessage: boolean;
	readonly messages: readonly (readonly Token[])[];
}

const PATTERNS: Record<NoisePattern, PatternShape> = {
	IK: {
		responderPreMessage: true,
		messages: [
			["e", "es", "s", "ss"],
			["e", "ee", "se"],
		],
	},
	XX: {
		responderPreMessage: false,
		messages: [["e"], ["e", "ee", "s", "es"], ["s", "se"]],
	},
};

function protocolName(pattern: NoisePattern): string {
	return `Noise_${pattern}_25519_ChaChaPoly_BLAKE2s`;
}

export function generateKeyPair(privateKey: Uint8Array = x25519.utils.randomSecretKey()): KeyPair {
	return { privateKey, publicKey: x25519.getPublicKey(privateKey) };
}

function hash(...parts: readonly Uint8Array[]): Uint8Array {
	const state = blake2s.create();
	for (const part of parts) state.update(part);
	return state.digest();
}

function hkdf(chainingKey: Uint8Array, inputKeyMaterial: Uint8Array): [Uint8Array, Uint8Array] {
	const tempKey = hmac(blake2s, chainingKey, inputKeyMaterial);
	const first = hmac(blake2s, tempKey, Uint8Array.of(1));
	const second = hmac(blake2s, tempKey, concatBytes(first, Uint8Array.of(2)));
	return [first, second];
}

function nonceBytes(n: number): Uint8Array {
	const nonce = new Uint8Array(12);
	const view = new DataView(nonce.buffer);
	view.setUint32(4, n >>> 0, true);
	view.setUint32(8, Math.floor(n / 2 ** 32), true);
	return nonce;
}

const MAX_NONCE = (() => {
	const nonce = new Uint8Array(12);
	nonce.fill(0xff, 4);
	return nonce;
})();

export class CipherState {
	#key: Uint8Array | undefined;
	#nonce = 0;

	constructor(key?: Uint8Array) {
		this.#key = key;
	}

	get nonce(): number {
		return this.#nonce;
	}

	hasKey(): boolean {
		return this.#key !== undefined;
	}

	encryptWithAd(ad: Uint8Array, plaintext: Uint8Array): Uint8Array<ArrayBuffer> {
		if (this.#key === undefined) return plaintext.slice();
		const ciphertext = chacha20poly1305(this.#key, nonceBytes(this.#nonce), ad).encrypt(plaintext);
		this.#nonce++;
		return ciphertext;
	}

	decryptWithAd(ad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
		if (this.#key === undefined) return ciphertext;
		const plaintext = chacha20poly1305(this.#key, nonceBytes(this.#nonce), ad).decrypt(ciphertext);
		this.#nonce++;
		return plaintext;
	}

	rekey(): void {
		if (this.#key === undefined) return;
		this.#key = chacha20poly1305(this.#key, MAX_NONCE, EMPTY)
			.encrypt(new Uint8Array(32))
			.subarray(0, 32);
	}
}

class SymmetricState {
	#cipher = new CipherState();
	#chainingKey: Uint8Array;
	#hash: Uint8Array;

	constructor(name: string) {
		const bytes = utf8(name);
		if (bytes.length <= HASHLEN) {
			this.#hash = new Uint8Array(HASHLEN);
			this.#hash.set(bytes);
		} else {
			this.#hash = hash(bytes);
		}
		this.#chainingKey = this.#hash;
	}

	get handshakeHash(): Uint8Array {
		return this.#hash;
	}

	hasKey(): boolean {
		return this.#cipher.hasKey();
	}

	mixKey(inputKeyMaterial: Uint8Array): void {
		const [chainingKey, key] = hkdf(this.#chainingKey, inputKeyMaterial);
		this.#chainingKey = chainingKey;
		this.#cipher = new CipherState(key);
	}

	mixHash(data: Uint8Array): void {
		this.#hash = hash(this.#hash, data);
	}

	encryptAndHash(plaintext: Uint8Array): Uint8Array {
		const ciphertext = this.#cipher.encryptWithAd(this.#hash, plaintext);
		this.mixHash(ciphertext);
		return ciphertext;
	}

	decryptAndHash(ciphertext: Uint8Array): Uint8Array {
		const plaintext = this.#cipher.decryptWithAd(this.#hash, ciphertext);
		this.mixHash(ciphertext);
		return plaintext;
	}

	split(): [CipherState, CipherState] {
		const [first, second] = hkdf(this.#chainingKey, EMPTY);
		return [new CipherState(first), new CipherState(second)];
	}
}

export interface HandshakeOptions {
	pattern: NoisePattern;
	initiator: boolean;
	prologue: Uint8Array;
	s: KeyPair;
	rs?: Uint8Array;
	e?: KeyPair;
}

export interface TransportCiphers {
	send: CipherState;
	receive: CipherState;
}

export class HandshakeState {
	readonly #symmetric: SymmetricState;
	readonly #messages: readonly (readonly Token[])[];
	readonly #initiator: boolean;
	readonly #s: KeyPair;
	#e: KeyPair | undefined;
	#rs: Uint8Array | undefined;
	#re: Uint8Array | undefined;
	#index = 0;

	constructor(options: HandshakeOptions) {
		const shape = PATTERNS[options.pattern];
		this.#symmetric = new SymmetricState(protocolName(options.pattern));
		this.#messages = shape.messages;
		this.#initiator = options.initiator;
		this.#s = options.s;
		this.#e = options.e;
		this.#rs = options.rs;
		this.#symmetric.mixHash(options.prologue);
		if (shape.responderPreMessage) {
			const responderStatic = options.initiator ? options.rs : options.s.publicKey;
			if (responderStatic === undefined)
				throw new Error("the pattern needs the responder's static key");
			this.#symmetric.mixHash(responderStatic);
		}
	}

	get complete(): boolean {
		return this.#index >= this.#messages.length;
	}

	get handshakeHash(): Uint8Array {
		return this.#symmetric.handshakeHash;
	}

	get remoteStatic(): Uint8Array | undefined {
		return this.#rs;
	}

	#tokens(writing: boolean): readonly Token[] {
		const tokens = this.#messages[this.#index];
		const initiatorTurn = this.#index % 2 === 0;
		if (tokens === undefined || initiatorTurn !== (this.#initiator === writing)) {
			throw new Error("handshake message out of turn");
		}
		this.#index++;
		return tokens;
	}

	#dh(token: "ee" | "es" | "se" | "ss"): void {
		const localStatic = token === (this.#initiator ? "se" : "es") || token === "ss";
		const remoteStatic = token === (this.#initiator ? "es" : "se") || token === "ss";
		const local = localStatic ? this.#s : this.#e;
		const remote = remoteStatic ? this.#rs : this.#re;
		if (local === undefined || remote === undefined) throw new Error(`missing key for ${token}`);
		this.#symmetric.mixKey(x25519.getSharedSecret(local.privateKey, remote));
	}

	writeMessage(payload: Uint8Array): Uint8Array {
		const parts: Uint8Array[] = [];
		for (const token of this.#tokens(true)) {
			if (token === "e") {
				this.#e ??= generateKeyPair();
				parts.push(this.#e.publicKey);
				this.#symmetric.mixHash(this.#e.publicKey);
			} else if (token === "s") {
				parts.push(this.#symmetric.encryptAndHash(this.#s.publicKey));
			} else {
				this.#dh(token);
			}
		}
		parts.push(this.#symmetric.encryptAndHash(payload));
		return concatBytes(...parts);
	}

	readMessage(message: Uint8Array): Uint8Array {
		let offset = 0;
		const take = (length: number): Uint8Array => {
			if (message.length - offset < length) throw new Error("handshake message too short");
			offset += length;
			return message.subarray(offset - length, offset);
		};
		for (const token of this.#tokens(false)) {
			if (token === "e") {
				this.#re = take(DHLEN);
				this.#symmetric.mixHash(this.#re);
			} else if (token === "s") {
				this.#rs = this.#symmetric.decryptAndHash(
					take(this.#symmetric.hasKey() ? DHLEN + TAGLEN : DHLEN),
				);
			} else {
				this.#dh(token);
			}
		}
		return this.#symmetric.decryptAndHash(message.subarray(offset));
	}

	split(): TransportCiphers {
		if (!this.complete) throw new Error("the handshake is not complete");
		const [initiatorToResponder, responderToInitiator] = this.#symmetric.split();
		return this.#initiator
			? { send: initiatorToResponder, receive: responderToInitiator }
			: { send: responderToInitiator, receive: initiatorToResponder };
	}
}
