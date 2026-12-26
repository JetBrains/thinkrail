import type { WsIncoming, WsPong } from "@thinkrail/contracts";

export const SLOW_CONSUMER_DRAIN_DEADLINE_MS = 30_000;

/** A message this large may take a slow link longer than a ping's answer is waited for. */
const ANNOUNCED_FRAME_BYTES = 256 * 1024;

export const PONG = JSON.stringify({ pong: true } satisfies WsPong);

export class SlowConsumerError extends Error {
	readonly code = "WS_SLOW_CONSUMER";

	constructor() {
		super("a socket fell past the outbound buffer limit and was closed");
		this.name = "SlowConsumerError";
	}
}

export type SendOutcome = "delivered" | "backpressured" | "dropped";

export interface OutboundSocket {
	readonly readyState: number;
	readonly data: { readonly pings?: boolean; slowSince?: number };
	send(frame: string): number;
	getBufferedAmount(): number;
	close(): void;
	terminate(): void;
}

/** The bytes of a frame large enough to announce. No character takes over 3 bytes, so a small one is not measured. */
function announcedBytes(frame: string): number | null {
	if (frame.length * 3 <= ANNOUNCED_FRAME_BYTES) return null;
	const bytes = Buffer.byteLength(frame);
	return bytes > ANNOUNCED_FRAME_BYTES ? bytes : null;
}

/** Tells a client that watches its connection how large the next frame is, since it hears nothing until all of it is there. */
export function announceLargeFrame(
	ws: OutboundSocket,
	frame: string,
	watches = ws.data.pings === true,
): void {
	const incoming = watches ? announcedBytes(frame) : null;
	if (incoming !== null) ws.send(JSON.stringify({ incoming } satisfies WsIncoming));
}

export function sendOrQuarantine(
	ws: OutboundSocket,
	frame: string,
	what: string,
	warn: (message: string, error: SlowConsumerError) => void,
	now: number = performance.now(),
): SendOutcome {
	if (ws.data.slowSince !== undefined) return "dropped";
	let status: number;
	try {
		announceLargeFrame(ws, frame);
		status = ws.send(frame);
	} catch {
		ws.close();
		return "dropped";
	}
	if (status > 0) return "delivered";
	if (status === -1) return "backpressured";
	if (ws.readyState !== WebSocket.OPEN) {
		ws.close();
		return "dropped";
	}
	ws.data.slowSince = now;
	warn(
		`${what} dropped with ${ws.getBufferedAmount()} bytes buffered; closing the socket once it drains`,
		new SlowConsumerError(),
	);
	return "dropped";
}

export function settleSlowConsumer(
	ws: OutboundSocket,
	now: number = performance.now(),
): "healthy" | "draining" | "closed" {
	const since = ws.data.slowSince;
	if (since === undefined) return "healthy";
	if (ws.getBufferedAmount() === 0) {
		ws.close();
		return "closed";
	}
	if (now - since < SLOW_CONSUMER_DRAIN_DEADLINE_MS) return "draining";
	ws.terminate();
	return "closed";
}
