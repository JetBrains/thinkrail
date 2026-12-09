import { ByteWriter, fromUtf8, utf8 } from "./bytes";
import { ChannelError } from "./errors";

export const HTTP_STREAM_KIND = "http";
const MAX_RESPONSE_HEAD = 1024 * 1024;

export type HttpHeaders = [string, string][];

export interface HttpRequestHead {
	method: string;
	path: string;
	headers: HttpHeaders;
}

export interface HttpResponseHead {
	status: number;
	headers: HttpHeaders;
}

function malformed(what: string): ChannelError {
	return new ChannelError("protocol", `malformed HTTP ${what} head`);
}

function parse(bytes: Uint8Array, what: string): Record<string, unknown> {
	let value: unknown;
	try {
		value = JSON.parse(fromUtf8(bytes));
	} catch {
		throw malformed(what);
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw malformed(what);
	return value as Record<string, unknown>;
}

function headersOf(value: unknown, what: string): HttpHeaders {
	if (!Array.isArray(value)) throw malformed(what);
	return value.map((entry: unknown) => {
		if (!Array.isArray(entry) || entry.length !== 2) throw malformed(what);
		const [name, field] = entry as unknown[];
		if (typeof name !== "string" || typeof field !== "string") throw malformed(what);
		return [name, field];
	});
}

/** The OPEN header of an `"http"` stream. */
export function encodeHttpRequestHead(head: HttpRequestHead): Uint8Array {
	return utf8(JSON.stringify({ method: head.method, path: head.path, headers: head.headers }));
}

export function decodeHttpRequestHead(bytes: Uint8Array): HttpRequestHead {
	const value = parse(bytes, "request");
	if (typeof value.method !== "string" || typeof value.path !== "string") {
		throw malformed("request");
	}
	return { method: value.method, path: value.path, headers: headersOf(value.headers, "request") };
}

/** The first DATA of an `"http"` stream's response: a u32 length and the JSON head. */
export function encodeHttpResponseHead(head: HttpResponseHead): Uint8Array {
	const json = utf8(JSON.stringify({ status: head.status, headers: head.headers }));
	return new ByteWriter().u32(json.length).bytes(json).finish();
}

/** Reads the head from the response bytes received so far; `undefined` until it is complete. */
export function decodeHttpResponseHead(
	bytes: Uint8Array,
): { head: HttpResponseHead; body: Uint8Array } | undefined {
	if (bytes.length < 4) return undefined;
	const length = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
	if (length > MAX_RESPONSE_HEAD) throw malformed("response");
	if (bytes.length < 4 + length) return undefined;
	const value = parse(bytes.subarray(4, 4 + length), "response");
	const status = value.status;
	if (typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 999) {
		throw malformed("response");
	}
	return {
		head: { status, headers: headersOf(value.headers, "response") },
		body: bytes.subarray(4 + length),
	};
}
