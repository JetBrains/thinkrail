import {
	PROTOCOL_VERSION,
	type ServerWelcome,
	WS_CHANNELS,
	WS_MAX_FRAME_BYTES,
	type WsErrorCode,
	type WsMethodName,
	type WsParams,
	type WsResult,
} from "@thinkrail/contracts";

/** One wire connection to a host: a `/ws` socket, or a `wire` stream over the channel. */
export interface WireTransport {
	send(text: string): void;
	close(): void;
}

export interface WireEvents {
	message(text: string): void;
	/** The connection ended; `final` when no new one can succeed (the device was refused, say). */
	close(reason: string, final?: boolean): void;
}

/** Opens a connection to the host's `/ws` at `path` (its query names this client); events fire asynchronously. */
export type WireConnect = (path: string, events: WireEvents) => WireTransport;

export type WireStatus =
	| { readonly kind: "connecting" }
	| { readonly kind: "open"; readonly welcome: ServerWelcome }
	| { readonly kind: "closed"; readonly reason: string; readonly final: boolean };

export class WireRequestError extends Error {
	readonly code: WsErrorCode | undefined;

	constructor(message: string, code?: WsErrorCode) {
		super(message);
		this.name = "WireRequestError";
		this.code = code;
	}
}

/** No answer in time; `reached` when the request went out, so the host may still carry it out. */
export class WireTimeoutError extends WireRequestError {
	readonly reached: boolean;

	constructor(method: WsMethodName, reached: boolean) {
		super(
			reached
				? `${method}: no answer from the host, which may still carry it out`
				: `${method}: the host could not be reached`,
		);
		this.name = "WireTimeoutError";
		this.reached = reached;
	}
}

export interface WireClient {
	readonly status: WireStatus;
	/** Sends once the host has welcomed this client; a request in flight across a reconnect is replayed. */
	request<M extends WsMethodName>(
		method: M,
		params: WsParams<M>,
		timeoutMs?: number,
	): Promise<WsResult<M>>;
	onPush(listener: (channel: string, data: unknown) => void): () => void;
	onStatus(listener: (status: WireStatus) => void): () => void;
	/** Ends the client; its listeners hear nothing more. */
	close(): void;
}

export interface WireClientOptions {
	readonly clientId?: string;
	readonly timeoutMs?: number;
	readonly reconnect?: { readonly initialMs: number; readonly maxMs: number };
	/** Why this client must not use the host that sent `welcome`, or null: a refused one is sent nothing. */
	readonly refuse?: (welcome: ServerWelcome) => string | null;
}

interface Pending {
	readonly frame: string;
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
	readonly timer: ReturnType<typeof setTimeout>;
	/** On the present connection. */
	sent: boolean;
	/** On any connection. */
	reached: boolean;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_RECONNECT = { initialMs: 500, maxMs: 10_000 };

const exceedsFrameCap = (frame: string): boolean =>
	frame.length * 3 > WS_MAX_FRAME_BYTES && Buffer.byteLength(frame) > WS_MAX_FRAME_BYTES;

/** The wire as the web transport speaks it: id-correlated requests, acked replies, replay after a reconnect. */
export function createWireClient(
	connect: WireConnect,
	options: WireClientOptions = {},
): WireClient {
	const clientId = options.clientId ?? `attach-${crypto.randomUUID()}`;
	const path = `/ws?client=${encodeURIComponent(clientId)}&protocol=${PROTOCOL_VERSION}`;
	const reconnect = options.reconnect ?? DEFAULT_RECONNECT;
	const pending = new Map<string, Pending>();
	const pushListeners = new Set<(channel: string, data: unknown) => void>();
	const statusListeners = new Set<(status: WireStatus) => void>();
	let status: WireStatus = { kind: "connecting" };
	let transport: WireTransport | null = null;
	let active: object | null = null;
	let retryMs = reconnect.initialMs;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	let sequence = 0;
	let acks: string[] = [];

	const setStatus = (next: WireStatus): void => {
		status = next;
		for (const listener of statusListeners) listener(next);
	};

	const send = (frame: unknown): void => {
		transport?.send(JSON.stringify(frame));
	};

	const ack = (id: string): void => {
		acks.push(id);
		if (acks.length > 1) return;
		queueMicrotask(() => {
			if (status.kind === "open") send({ ack: acks });
			acks = [];
		});
	};

	const flush = (): void => {
		send({ resume: [...pending.keys()] });
		for (const request of pending.values()) {
			transport?.send(request.frame);
			request.sent = true;
			request.reached = true;
		}
	};

	const end = (reason: string, final: boolean): void => {
		active = null;
		transport = null;
		for (const request of pending.values()) request.sent = false;
		if (closed) return;
		setStatus({ kind: "closed", reason, final });
		if (final) {
			for (const request of pending.values()) {
				clearTimeout(request.timer);
				request.reject(new WireRequestError(reason));
			}
			pending.clear();
			return;
		}
		retryTimer = setTimeout(open, retryMs);
		retryMs = Math.min(reconnect.maxMs, retryMs * 2);
	};

	const onMessage = (text: string): void => {
		let frame: { channel?: unknown; data?: unknown; id?: unknown; ok?: unknown } & Record<
			string,
			unknown
		>;
		try {
			frame = JSON.parse(text);
		} catch {
			return;
		}
		if (typeof frame.channel === "string") {
			if (frame.channel === WS_CHANNELS.serverWelcome) {
				const welcome = frame.data as ServerWelcome;
				const refusal = options.refuse?.(welcome) ?? null;
				if (refusal !== null) {
					const refused = transport;
					end(refusal, true);
					refused?.close();
					return;
				}
				retryMs = reconnect.initialMs;
				flush();
				setStatus({ kind: "open", welcome });
			}
			for (const listener of pushListeners) listener(frame.channel, frame.data);
			return;
		}
		if (typeof frame.id !== "string" || typeof frame.ok !== "boolean") return;
		ack(frame.id);
		const request = pending.get(frame.id);
		if (!request) return;
		pending.delete(frame.id);
		clearTimeout(request.timer);
		if (frame.ok) request.resolve(frame.result);
		else {
			request.reject(
				new WireRequestError(
					typeof frame.error === "string" ? frame.error : "the host refused the request",
					typeof frame.errorCode === "string" ? (frame.errorCode as WsErrorCode) : undefined,
				),
			);
		}
	};

	const open = (): void => {
		if (closed) return;
		setStatus({ kind: "connecting" });
		const connection = {};
		active = connection;
		const opened = connect(path, {
			message: (text) => {
				if (active === connection) onMessage(text);
			},
			close: (reason, final = false) => {
				if (active === connection) end(reason, final);
			},
		});
		if (active === connection) transport = opened;
	};

	open();

	return {
		get status() {
			return status;
		},
		request(method, params, timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS) {
			if (closed || (status.kind === "closed" && status.final)) {
				return Promise.reject(new WireRequestError("the host connection is closed"));
			}
			sequence += 1;
			const id = `${clientId}:${sequence}`;
			const frame = JSON.stringify({ id, method, params });
			if (exceedsFrameCap(frame)) {
				const limit = WS_MAX_FRAME_BYTES / (1024 * 1024);
				return Promise.reject(
					new WireRequestError(`Not sent: it is over the ${limit} MB limit.`, "FRAME_TOO_LARGE"),
				);
			}
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					const request = pending.get(id);
					pending.delete(id);
					if (request?.sent) ack(id);
					reject(new WireTimeoutError(method, request?.reached === true));
				}, timeoutMs);
				const request: Pending = {
					frame,
					resolve: (value) => resolve(value as WsResult<typeof method>),
					reject,
					timer,
					sent: false,
					reached: false,
				};
				pending.set(id, request);
				if (status.kind === "open") {
					transport?.send(frame);
					request.sent = true;
					request.reached = true;
				}
			});
		},
		onPush(listener) {
			pushListeners.add(listener);
			return () => pushListeners.delete(listener);
		},
		onStatus(listener) {
			statusListeners.add(listener);
			return () => statusListeners.delete(listener);
		},
		close() {
			if (closed) return;
			closed = true;
			if (retryTimer !== undefined) clearTimeout(retryTimer);
			for (const request of pending.values()) {
				clearTimeout(request.timer);
				request.reject(new WireRequestError("the host connection is closed"));
			}
			pending.clear();
			const last = transport;
			transport = null;
			active = null;
			status = { kind: "closed", reason: "closed", final: true };
			last?.close();
		},
	};
}
