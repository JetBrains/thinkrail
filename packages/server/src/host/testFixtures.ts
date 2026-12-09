import { randomBytes } from "node:crypto";
import { connect, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";
import { PROTOCOL_VERSION, WS_CHANNELS } from "@thinkrail/contracts";

export const CLOSE_OPCODE = 0x8;

export interface ServerFrame {
	opcode: number;
	text: string;
}

export function serverFrames(received: Buffer): ServerFrame[] {
	const frames: ServerFrame[] = [];
	const headerEnd = received.indexOf("\r\n\r\n");
	if (headerEnd < 0) return frames;
	let offset = headerEnd + 4;
	while (offset + 2 <= received.length) {
		const opcode = (received[offset] ?? 0) & 0x0f;
		let length = (received[offset + 1] ?? 0) & 0x7f;
		let header = 2;
		if (length === 126) {
			if (offset + 4 > received.length) break;
			length = received.readUInt16BE(offset + 2);
			header = 4;
		} else if (length === 127) {
			if (offset + 10 > received.length) break;
			length = Number(received.readBigUInt64BE(offset + 2));
			header = 10;
		}
		if (offset + header + length > received.length) break;
		frames.push({
			opcode,
			text: received.subarray(offset + header, offset + header + length).toString(),
		});
		offset += header + length;
	}
	return frames;
}

export async function until(
	condition: () => boolean,
	what: string,
	timeoutMs = 15_000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(10);
	}
}

/** A raw WebSocket upgrade with extra request headers (a cookie), its received bytes kept as they arrive. */
export function rawSocketClient(
	port: number,
	path: string,
	headers: Readonly<Record<string, string>> = {},
	secure = false,
): { socket: Socket; received: () => Buffer } {
	const chunks: Buffer[] = [];
	const socket = secure
		? connectTls({ port, host: "127.0.0.1", rejectUnauthorized: false })
		: connect(port, "127.0.0.1");
	socket.on("data", (chunk: Buffer) => chunks.push(chunk));
	socket.write(
		[
			`GET ${path} HTTP/1.1`,
			`Host: 127.0.0.1:${port}`,
			"Upgrade: websocket",
			"Connection: Upgrade",
			`Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
			"Sec-WebSocket-Version: 13",
			...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
			"",
			"",
		].join("\r\n"),
	);
	return { socket, received: () => Buffer.concat(chunks) };
}

export async function stalledClient(
	port: number,
	clientKey: string,
	ownerToken: string,
): Promise<{ socket: Socket; received: () => Buffer }> {
	const client = rawSocketClient(
		port,
		`/ws?client=${clientKey}&protocol=${PROTOCOL_VERSION}&owner=${ownerToken}`,
	);
	await until(
		() =>
			serverFrames(client.received()).some((frame) =>
				frame.text.includes(WS_CHANNELS.serverWelcome),
			),
		"the stalled client's welcome",
	);
	client.socket.pause();
	return client;
}

/** Sends one masked text frame, as a browser's WebSocket does, over a raw upgraded socket. */
export function sendTextFrame(socket: Socket, text: string): void {
	const payload = Buffer.from(text);
	const length =
		payload.length < 126
			? Buffer.from([0x80 | payload.length])
			: payload.length < 65_536
				? Buffer.from([0x80 | 126, payload.length >> 8, payload.length & 0xff])
				: Buffer.concat([Buffer.from([0x80 | 127]), bigLength(payload.length)]);
	const mask = randomBytes(4);
	const masked = Buffer.from(payload.map((byte, index) => byte ^ (mask[index % 4] ?? 0)));
	socket.write(Buffer.concat([Buffer.from([0x81]), length, mask, masked]));
}

function bigLength(length: number): Buffer {
	const buffer = Buffer.alloc(8);
	buffer.writeBigUInt64BE(BigInt(length));
	return buffer;
}
