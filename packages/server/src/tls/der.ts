const TAG = {
	boolean: 0x01,
	integer: 0x02,
	bitString: 0x03,
	octetString: 0x04,
	oid: 0x06,
	utf8String: 0x0c,
	sequence: 0x30,
	set: 0x31,
} as const;

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
	const shared = Math.min(a.length, b.length);
	for (let index = 0; index < shared; index++) {
		const difference = (a[index] ?? 0) - (b[index] ?? 0);
		if (difference !== 0) return difference;
	}
	return a.length - b.length;
}

function encodeLength(length: number): Uint8Array {
	if (length < 0x80) return Uint8Array.of(length);
	const bytes: number[] = [];
	for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
	return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

/** One DER element with a single-byte tag (tag numbers up to 30). */
export function tlv(tag: number, content: Uint8Array): Uint8Array {
	return concatBytes([Uint8Array.of(tag), encodeLength(content.length), content]);
}

export const sequence = (...items: readonly Uint8Array[]): Uint8Array =>
	tlv(TAG.sequence, concatBytes(items));

/** A DER SET OF: members sorted by their encodings. */
export const setOf = (...items: readonly Uint8Array[]): Uint8Array =>
	tlv(TAG.set, concatBytes([...items].sort(compareBytes)));

export const booleanTrue = (): Uint8Array => tlv(TAG.boolean, Uint8Array.of(0xff));

export function integer(value: number | Uint8Array): Uint8Array {
	let bytes: number[];
	if (typeof value === "number") {
		bytes = [];
		for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
	} else {
		bytes = [...value];
	}
	while (bytes.length > 0 && bytes[0] === 0) bytes.shift();
	if (bytes.length === 0 || (bytes[0] ?? 0) >= 0x80) bytes.unshift(0);
	return tlv(TAG.integer, Uint8Array.from(bytes));
}

export function oid(dotted: string): Uint8Array {
	const arcs = dotted.split(".").map(Number);
	const [first = 0, second = 0, ...rest] = arcs;
	const bytes: number[] = [];
	for (const arc of [first * 40 + second, ...rest]) {
		const groups = [arc % 128];
		for (
			let remaining = Math.floor(arc / 128);
			remaining > 0;
			remaining = Math.floor(remaining / 128)
		) {
			groups.unshift((remaining % 128) | 0x80);
		}
		bytes.push(...groups);
	}
	return tlv(TAG.oid, Uint8Array.from(bytes));
}

export const bitString = (bytes: Uint8Array): Uint8Array =>
	tlv(TAG.bitString, concatBytes([Uint8Array.of(0), bytes]));

export const octetString = (bytes: Uint8Array): Uint8Array => tlv(TAG.octetString, bytes);

export const utf8String = (text: string): Uint8Array =>
	tlv(TAG.utf8String, new TextEncoder().encode(text));

export const contextPrimitive = (tagNumber: number, content: Uint8Array): Uint8Array =>
	tlv(0x80 | tagNumber, content);

/** `[n]` constructed: an EXPLICIT wrapper, or an IMPLICIT SET/SEQUENCE given its content. */
export const contextConstructed = (tagNumber: number, content: Uint8Array): Uint8Array =>
	tlv(0xa0 | tagNumber, content);
