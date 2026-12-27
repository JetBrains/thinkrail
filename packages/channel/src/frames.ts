import { ByteReader, ByteWriter, EMPTY, fromUtf8, utf8 } from "./bytes";
import { ChannelError } from "./errors";
import { MAX_MESSAGE, TAGLEN } from "./noise";

export const FrameType = {
	open: 1,
	data: 2,
	credit: 3,
	end: 4,
	reset: 5,
	ping: 6,
	pong: 7,
	close: 8,
	accept: 9,
} as const;

export type FrameTypeId = (typeof FrameType)[keyof typeof FrameType];

export const FRAME_HEADER = 5;
export const MAX_FRAME = MAX_MESSAGE - TAGLEN;
export const MAX_DATA = MAX_FRAME - FRAME_HEADER;
const MAX_REASON = 1024;

export interface Frame {
	readonly type: number;
	readonly streamId: number;
	readonly body: Uint8Array;
}

export function encodeFrame(
	type: FrameTypeId,
	streamId: number,
	body: Uint8Array = EMPTY,
): Uint8Array {
	const frame = new ByteWriter().u8(type).u32(streamId).bytes(body).finish();
	if (frame.length > MAX_FRAME)
		throw new RangeError("channel frame exceeds the Noise message limit");
	return frame;
}

export function decodeFrame(plaintext: Uint8Array): Frame {
	const reader = new ByteReader(plaintext);
	return { type: reader.u8(), streamId: reader.u32(), body: reader.rest() };
}

export function encodeOpen(kind: string, header: Uint8Array): Uint8Array {
	const name = utf8(kind);
	if (name.length > 0xffff) throw new RangeError("stream kind is too long");
	return new ByteWriter().u16(name.length).bytes(name).u32(header.length).bytes(header).finish();
}

export function decodeOpen(body: Uint8Array): { kind: string; header: Uint8Array } {
	const reader = new ByteReader(body);
	const kind = fromUtf8(reader.bytes(reader.u16()));
	const header = reader.bytes(reader.u32()).slice();
	reader.end();
	return { kind, header };
}

export function encodeCode(code: number, reason: string): Uint8Array {
	return new ByteWriter().u16(code).bytes(utf8(reason).subarray(0, MAX_REASON)).finish();
}

export function decodeCode(body: Uint8Array): { code: number; reason: string } {
	const reader = new ByteReader(body);
	return { code: reader.u16(), reason: fromUtf8(reader.rest()) };
}

export function encodeU32(value: number): Uint8Array {
	return new ByteWriter().u32(value).finish();
}

export function decodeU32(body: Uint8Array): number {
	const reader = new ByteReader(body);
	const value = reader.u32();
	reader.end();
	return value;
}

export function encodeU64(value: number): Uint8Array {
	return new ByteWriter().u64(value).finish();
}

export function decodeU64(body: Uint8Array): number {
	const reader = new ByteReader(body);
	const value = reader.u64();
	reader.end();
	return value;
}

export function encodeAccept(payload: Uint8Array | undefined): Uint8Array {
	return payload === undefined ? EMPTY : new ByteWriter().u8(1).bytes(payload).finish();
}

export function decodeAccept(body: Uint8Array): Uint8Array | undefined {
	if (body.length === 0) return undefined;
	const reader = new ByteReader(body);
	if (reader.u8() !== 1) throw new ChannelError("protocol", "malformed accept frame");
	return reader.rest().slice();
}

export interface IdentityRecord {
	signingPublicKey: Uint8Array;
	binding: Uint8Array;
	payload?: Uint8Array;
}

export function encodeIdentity(record: IdentityRecord): Uint8Array {
	const writer = new ByteWriter()
		.u16(record.signingPublicKey.length)
		.bytes(record.signingPublicKey)
		.u16(record.binding.length)
		.bytes(record.binding);
	if (record.payload !== undefined) writer.u32(record.payload.length).bytes(record.payload);
	return writer.finish();
}

export function decodeIdentity(bytes: Uint8Array): IdentityRecord {
	const reader = new ByteReader(bytes);
	const signingPublicKey = reader.bytes(reader.u16()).slice();
	const binding = reader.bytes(reader.u16()).slice();
	if (signingPublicKey.length !== 32 || binding.length !== 64) {
		throw new ChannelError("protocol", "malformed identity record");
	}
	if (reader.remaining === 0) return { signingPublicKey, binding };
	const payload = reader.bytes(reader.u32()).slice();
	reader.end();
	return { signingPublicKey, binding, payload };
}
