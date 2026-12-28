import { ByteWriter, fromUtf8, utf8 } from "./bytes";
import type { ChannelStream } from "./channel";
import { ChannelError } from "./errors";

export const HTTP_STREAM_KIND = "http";
const CANCELLED = 1011;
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

const BODY_HIGH_WATER = 256 * 1024;

export interface StreamBody {
	readonly body: ReadableStream<Uint8Array>;
	/** Errors the body; for a stream that was reset, whose `onReset` the caller keeps. */
	fail(): void;
}

/**
 * Takes over the stream's DATA and END as a body (after `first`), crediting the peer as it is read. Cancelling
 * the body resets the stream, or with `discard` only drops the rest of it, so an answer can still be written.
 */
export function streamBody(
	stream: ChannelStream,
	first?: Uint8Array,
	onCancel: "reset" | "discard" = "reset",
): StreamBody {
	let wake: (() => void) | undefined;
	let done = false;
	let fail: () => void = () => {};
	const body = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				fail = () => {
					if (done) return;
					done = true;
					controller.error(new ChannelError("closed", "the stream was reset"));
					wake?.();
				};
				if (first !== undefined && first.length > 0) controller.enqueue(first);
				stream.onData(async (chunk) => {
					if (done) return;
					controller.enqueue(chunk);
					if ((controller.desiredSize ?? 0) > 0) return;
					await new Promise<void>((resolve) => {
						wake = resolve;
					});
				});
				stream.onEnd(() => {
					if (done) return;
					done = true;
					controller.close();
				});
			},
			pull() {
				wake?.();
				wake = undefined;
			},
			cancel() {
				done = true;
				if (onCancel === "reset") stream.reset(CANCELLED, "body cancelled");
				wake?.();
			},
		},
		{ highWaterMark: BODY_HIGH_WATER, size: (chunk) => chunk?.byteLength ?? 0 },
	);
	return { body, fail: () => fail() };
}
