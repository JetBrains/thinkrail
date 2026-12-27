import { ChannelError } from "./errors";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const EMPTY = new Uint8Array(0);

export function utf8(text: string): Uint8Array {
	return encoder.encode(text);
}

export function fromUtf8(bytes: Uint8Array): string {
	return decoder.decode(bytes);
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
	let length = 0;
	for (const part of parts) length += part.length;
	const out = new Uint8Array(length);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
	return diff === 0;
}

export class ByteWriter {
	readonly #parts: Uint8Array[] = [];

	u8(value: number): this {
		this.#parts.push(Uint8Array.of(value));
		return this;
	}

	u16(value: number): this {
		const out = new Uint8Array(2);
		new DataView(out.buffer).setUint16(0, value);
		this.#parts.push(out);
		return this;
	}

	u32(value: number): this {
		const out = new Uint8Array(4);
		new DataView(out.buffer).setUint32(0, value);
		this.#parts.push(out);
		return this;
	}

	u64(value: number): this {
		return this.u32(Math.floor(value / 2 ** 32)).u32(value >>> 0);
	}

	bytes(value: Uint8Array): this {
		this.#parts.push(value);
		return this;
	}

	finish(): Uint8Array {
		return concatBytes(...this.#parts);
	}
}

export class ByteReader {
	readonly #bytes: Uint8Array;
	readonly #view: DataView;
	#offset = 0;

	constructor(bytes: Uint8Array) {
		this.#bytes = bytes;
		this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	get remaining(): number {
		return this.#bytes.length - this.#offset;
	}

	#need(length: number): number {
		if (this.remaining < length) throw new ChannelError("protocol", "truncated record");
		const at = this.#offset;
		this.#offset += length;
		return at;
	}

	u8(): number {
		return this.#view.getUint8(this.#need(1));
	}

	u16(): number {
		return this.#view.getUint16(this.#need(2));
	}

	u32(): number {
		return this.#view.getUint32(this.#need(4));
	}

	u64(): number {
		const high = this.u32();
		return high * 2 ** 32 + this.u32();
	}

	bytes(length: number): Uint8Array {
		const at = this.#need(length);
		return this.#bytes.subarray(at, at + length);
	}

	rest(): Uint8Array {
		return this.bytes(this.remaining);
	}

	end(): void {
		if (this.remaining !== 0) throw new ChannelError("protocol", "trailing bytes in record");
	}
}
