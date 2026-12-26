import type {
	ServerWelcome,
	WsErrorCode,
	WsLivenessMessage,
	WsMethodName,
	WsParams,
	WsPing,
	WsResult,
	WsServerMessage,
} from "@thinkrail/contracts";
import { PROTOCOL_VERSION, WS_CHANNELS, WS_MAX_FRAME_BYTES } from "@thinkrail/contracts";
import type { MessageKey } from "@thinkrail/locales";
import { t } from "@thinkrail/locales/react";
import { randomId } from "../lib";
import { ConnectionWatch, WATCH_TIMINGS, type WatchTimings } from "./connectionWatch";
import { RequestError, RequestTimeoutError } from "./requestError";

export type ConnectionStatus = "connecting" | "connected" | "disconnected";
type PushHandler = (data: unknown) => void;

export interface TransportOptions {
	url?: string;
	onStatus?: (status: ConnectionStatus) => void;
	watch?: WatchTimings;
}

interface TransportDispatchHooks {
	beforeDispatch?: (message: WsServerMessage) => void;
}

const PING = JSON.stringify({ ping: true } satisfies WsPing);

const REFUSALS: { readonly [C in WsErrorCode]?: MessageKey } = {
	ACCESS_DENIED: "access.denied",
	COMMAND_NEEDS_OWNER: "access.commandNeedsOwner",
};

const DEFAULT_TIMEOUT_MS = 60_000;
const RECONNECT_INITIAL_MS = 500;
const RECONNECT_MAX_MS = 10_000;
const RECONNECT_STABLE_MS = 5_000;
const REQUEST_WINDOWS = { ordinary: 256, control: 32 } as const;
type RequestLane = keyof typeof REQUEST_WINDOWS;
const CONTROL_METHODS: ReadonlySet<WsMethodName> = new Set([
	"session.abort",
	"session.extUiReply",
	"session.respondToTool",
	"session.answerQuestion",
	"subagent.stop",
	"subagent.stopAll",
	"backgroundCommand.stop",
	"terminal.write",
	"terminal.resize",
	"terminal.close",
	"provider.loginReply",
	"provider.loginCancel",
	"project.cancelClone",
	"speech.cancelInstall",
]);

const MESSAGE_METHODS: ReadonlySet<WsMethodName> = new Set([
	"session.prompt",
	"session.steer",
	"session.followUp",
]);

const OVERTAKABLE_READS: ReadonlySet<WsMethodName> = new Set([
	"project.list",
	"session.list",
	"session.stateList",
	"session.getMessages",
	"workspace.list",
	"workspace.branchStatus",
	"workspace.turns",
	"git.status",
	"git.diffFile",
	"git.listCommits",
	"git.listBranches",
	"fs.readDir",
	"fs.readFile",
]);

export function reconnectDelay(
	previousDelayMs: number,
	connectedForMs: number | null,
): { waitMs: number; nextMs: number } {
	const waitMs =
		connectedForMs !== null && connectedForMs >= RECONNECT_STABLE_MS
			? RECONNECT_INITIAL_MS
			: previousDelayMs;
	return { waitMs, nextMs: Math.min(waitMs * 2, RECONNECT_MAX_MS) };
}

const NON_REPLAYABLE_CHANNELS: ReadonlySet<string> = new Set([
	WS_CHANNELS.terminalData,
	WS_CHANNELS.terminalExit,
	WS_CHANNELS.terminalDetached,
	WS_CHANNELS.sessionDeleted,
	WS_CHANNELS.sessionResourcesChanged,
	WS_CHANNELS.mcpStatus,
	WS_CHANNELS.providerChanged,
	WS_CHANNELS.feedbackInterview,
	WS_CHANNELS.feedbackGithubStar,
	WS_CHANNELS.searchTextResults,
]);

let clientId: string | undefined;

function pageClientId(): string {
	if (clientId === undefined) clientId = randomId("client");
	return clientId;
}

function withClientId(url: string): string {
	const u = new URL(url);
	u.searchParams.set("client", pageClientId());
	u.searchParams.set("protocol", String(PROTOCOL_VERSION));
	return u.toString();
}

function exceedsFrameCap(frame: string): boolean {
	return (
		frame.length * 3 > WS_MAX_FRAME_BYTES &&
		new TextEncoder().encode(frame).byteLength > WS_MAX_FRAME_BYTES
	);
}

export interface SentMessage {
	readonly text: string;
	/** `performance.now()` */
	readonly sentAt: number;
	/** An earlier try may have run, so this one's fate alone does not tell. */
	readonly mayHaveRun: boolean;
	readonly fromPlan?: boolean;
}

export interface RequestOptions {
	sessionId?: string;
	timeoutMs?: number;
	/** A chat message as the person sent it, on its own request and on the abort an interrupt waits for before that. */
	message?: SentMessage;
}

export class WsTransport {
	private ws: WebSocket | null = null;
	private watch: ConnectionWatch | null = null;
	private readonly watchTimings: WatchTimings;
	private readonly url: string;
	private readonly onStatus: ((status: ConnectionStatus) => void) | undefined;
	private readonly beforeDispatch: ((message: WsServerMessage) => void) | undefined;
	private seq = 0;
	private readonly pending = new Map<
		string,
		{
			frame: string;
			method: WsMethodName;
			deadline: number;
			lane: RequestLane;
			canBeOvertaken: boolean;
			sent: boolean;
			resent: boolean;
			message: SentMessage | undefined;
			resolve: (v: unknown) => void;
			reject: (e: Error) => void;
			timer: ReturnType<typeof setTimeout>;
		}
	>();
	private readonly active = { ordinary: 0, control: 0 };
	private readonly subscribers = new Map<string, Set<PushHandler>>();
	private readonly latest = new Map<string, unknown>();
	private ackQueue: string[] = [];
	private ackScheduled = false;
	private backoff = RECONNECT_INITIAL_MS;
	private left = false;

	constructor(opts: TransportOptions = {}, dispatchHooks: TransportDispatchHooks = {}) {
		this.url = opts.url ?? inferUrl();
		this.onStatus = opts.onStatus;
		this.watchTimings = opts.watch ?? WATCH_TIMINGS;
		this.beforeDispatch = dispatchHooks.beforeDispatch;
	}

	httpBase(): string {
		const u = new URL(this.url);
		u.protocol = u.protocol === "wss:" ? "https:" : "http:";
		return u.origin;
	}

	connect(): void {
		if (this.left) return;
		this.onStatus?.("connecting");
		const ws = new WebSocket(withClientId(this.url));
		this.ws = ws;
		let openedAt: number | null = null;
		const ended = () => {
			watch.stop();
			if (this.ws !== ws) return;
			this.ws = null;
			this.onStatus?.("disconnected");
			const { waitMs, nextMs } = reconnectDelay(
				this.backoff,
				openedAt === null ? null : Date.now() - openedAt,
			);
			setTimeout(() => this.connect(), waitMs);
			this.backoff = nextMs;
		};
		const watch = new ConnectionWatch(
			{
				ping: () => this.sendFrame(PING),
				bufferedAmount: () => ws.bufferedAmount,
				dead: () => {
					ended();
					ws.close();
				},
			},
			this.watchTimings,
		);
		this.watch = watch;
		ws.onopen = () => {
			if (this.ws !== ws) {
				ws.close();
				return;
			}
			openedAt = Date.now();
			watch.opened();
			this.ackQueue = [];
			for (const [id, entry] of this.pending) {
				if (!entry.sent && performance.now() >= entry.deadline) this.expirePending(id);
			}
			this.sendFrame(JSON.stringify({ resume: [...this.pending.keys()] }));
			for (const entry of this.pending.values()) {
				if (!entry.sent) continue;
				entry.resent = true;
				this.sendFrame(entry.frame);
			}
			this.drainRequests();
			if (this.ws === ws && ws.readyState === WebSocket.OPEN) this.onStatus?.("connected");
		};
		ws.onmessage = (ev) => {
			if (this.ws !== ws) return;
			watch.heard();
			this.handleMessage(ev.data);
		};
		ws.onclose = ended;
		ws.onerror = () => ws.close();
	}

	/** Checks the connection now: the page woke, or its network changed. */
	probe(): void {
		this.watch?.probe();
	}

	request<M extends WsMethodName>(
		method: M,
		params: WsParams<M>,
		options: RequestOptions = {},
	): Promise<WsResult<M>> {
		const { sessionId, timeoutMs = DEFAULT_TIMEOUT_MS, message } = options;
		const id = `trpi_${++this.seq}`;
		const frame = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
		if (exceedsFrameCap(frame)) {
			const limit = WS_MAX_FRAME_BYTES / (1024 * 1024);
			return Promise.reject(
				new RequestError("FRAME_TOO_LARGE", t("app.transport.frameTooLarge", { limit })),
			);
		}
		return new Promise<WsResult<M>>((resolve, reject) => {
			const lane = CONTROL_METHODS.has(method) ? "control" : "ordinary";
			const deadline = performance.now() + timeoutMs;
			const timer = setTimeout(() => {
				if (this.expirePending(id)) this.drainRequests();
			}, timeoutMs);
			this.pending.set(id, {
				frame,
				method,
				deadline,
				lane,
				canBeOvertaken: OVERTAKABLE_READS.has(method),
				sent: false,
				resent: false,
				message,
				resolve: resolve as (v: unknown) => void,
				reject,
				timer,
			});
			if (this.active[lane] < REQUEST_WINDOWS[lane]) this.drainRequests();
		});
	}

	private offeredPings(welcome: unknown): void {
		if ((welcome as Partial<ServerWelcome> | null)?.pings === true) this.watch?.begin();
	}

	/** Ends the connection for good, for a page that loads again. Answers the chat messages without an answer, oldest first; one already handed to a connection may have run. */
	leave(): (SentMessage & { sessionId: string })[] {
		this.left = true;
		const { ws } = this;
		this.ws = null;
		this.watch?.stop();
		ws?.close();
		return [...this.pending.values()].flatMap(({ frame, method, sent, message, deadline }) => {
			const isMessage = MESSAGE_METHODS.has(method);
			if (!isMessage && !message) return [];
			const { params } = JSON.parse(frame) as { params: WsParams<"session.prompt"> };
			return [
				{
					sessionId: params.sessionId,
					text: message?.text ?? params.text,
					sentAt: message?.sentAt ?? deadline - DEFAULT_TIMEOUT_MS,
					mayHaveRun: (isMessage && sent) || message?.mayHaveRun === true,
					...(message?.fromPlan ? { fromPlan: true } : {}),
				},
			];
		});
	}

	private takePending(id: string) {
		const entry = this.pending.get(id);
		if (!entry) return undefined;
		clearTimeout(entry.timer);
		this.pending.delete(id);
		if (entry.sent) this.active[entry.lane]--;
		return entry;
	}

	private expirePending(id: string): boolean {
		const entry = this.takePending(id);
		if (!entry) return false;
		if (entry.sent && this.ws?.readyState === WebSocket.OPEN) this.queueAck(id);
		entry.reject(
			new RequestTimeoutError(t("app.transport.timedOut", { method: entry.method }), entry.sent),
		);
		return true;
	}

	private drainRequests(): void {
		if (this.ws?.readyState !== WebSocket.OPEN) return;
		for (const [id, entry] of this.pending) {
			if (entry.sent) continue;
			if (performance.now() >= entry.deadline) {
				this.expirePending(id);
				continue;
			}
			if (this.active[entry.lane] >= REQUEST_WINDOWS[entry.lane]) {
				if (!entry.canBeOvertaken) return;
				continue;
			}
			this.flushAcks();
			if (this.ws?.readyState !== WebSocket.OPEN) return;
			entry.sent = true;
			this.active[entry.lane]++;
			this.sendFrame(entry.frame);
		}
	}

	subscribe(channel: string, handler: PushHandler): () => void {
		let set = this.subscribers.get(channel);
		if (!set) {
			set = new Set();
			this.subscribers.set(channel, set);
		}
		set.add(handler);
		if (this.latest.has(channel)) handler(this.latest.get(channel));
		return () => {
			this.subscribers.get(channel)?.delete(handler);
		};
	}

	private queueAck(id: string): void {
		this.ackQueue.push(id);
		if (this.ackScheduled) return;
		this.ackScheduled = true;
		queueMicrotask(() => {
			this.ackScheduled = false;
			this.flushAcks();
			this.drainRequests();
		});
	}

	private flushAcks(): void {
		if (this.ackQueue.length === 0 || this.ws?.readyState !== WebSocket.OPEN) return;
		const ack = this.ackQueue;
		this.ackQueue = [];
		this.sendFrame(JSON.stringify({ ack }));
	}

	private sendFrame(frame: string): void {
		if (this.ws?.readyState !== WebSocket.OPEN) return;
		try {
			this.ws.send(frame);
		} catch {
			this.ws.close();
		}
	}

	private handleMessage(raw: unknown): void {
		if (typeof raw !== "string") return;
		let msg: WsServerMessage | WsLivenessMessage;
		try {
			msg = JSON.parse(raw) as WsServerMessage | WsLivenessMessage;
		} catch {
			return;
		}
		if ("pong" in msg) return;
		if ("incoming" in msg) {
			this.watch?.expect(msg.incoming);
			return;
		}
		this.beforeDispatch?.(msg);
		if ("channel" in msg) {
			if (msg.channel === WS_CHANNELS.serverWelcome) this.offeredPings(msg.data);
			if (!NON_REPLAYABLE_CHANNELS.has(msg.channel)) this.latest.set(msg.channel, msg.data);
			const set = this.subscribers.get(msg.channel);
			if (set) for (const handler of set) handler(msg.data);
			return;
		}
		this.queueAck(msg.id);
		const entry = this.takePending(msg.id);
		if (!entry) return;
		if (msg.ok) {
			entry.resolve(msg.result);
			return;
		}
		const refusal = msg.errorCode && REFUSALS[msg.errorCode];
		const message = refusal ? t(refusal) : (msg.error ?? t("app.transport.requestFailed"));
		entry.reject(
			msg.errorCode
				? new RequestError(msg.errorCode, message, msg.errorDetail, entry.resent)
				: new Error(message),
		);
	}
}

export function inferUrl(): string {
	const proto = location.protocol === "https:" ? "wss:" : "ws:";
	return `${proto}//${location.host}/ws`;
}
