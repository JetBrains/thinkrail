import { PROTOCOL_VERSION, WS_CHANNELS } from "@thinkrail/contracts";

export const REMOTE_PROBE_TIMEOUT_MS = 5_000;

const MAX_REDIRECTS = 5;
const PROBE_CLIENT_ID = "desktop-launch-probe";

export type RemoteFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ProbeSocket {
	onopen?: (() => void) | null;
	onmessage?: ((event: { data: unknown }) => void) | null;
	onerror?: ((event?: unknown) => void) | null;
	onclose?: ((event?: unknown) => void) | null;
	close(): void;
}

export type RemoteWebSocketFactory = (url: string) => ProbeSocket;

export interface ProbeRemoteHostOptions {
	readonly fetchImpl?: RemoteFetch;
	readonly socketImpl?: RemoteWebSocketFactory;
	readonly timeoutMs?: number;
}

function defaultSocket(url: string): ProbeSocket {
	return new WebSocket(url) as unknown as ProbeSocket;
}

async function probeHttpOrigin(
	origin: string,
	fetchImpl: RemoteFetch,
	signal: AbortSignal,
): Promise<boolean> {
	let current = new URL("/", origin);
	for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
		const response = await fetchImpl(current.href, {
			method: "GET",
			redirect: "manual",
			signal,
		});
		try {
			await response.body?.cancel();
		} catch {}
		if (response.status >= 300 && response.status < 400) {
			const location = response.headers.get("location");
			if (!location || hop === MAX_REDIRECTS) return false;
			let next: URL;
			try {
				next = new URL(location, current);
			} catch {
				return false;
			}
			if (
				(next.protocol !== "http:" && next.protocol !== "https:") ||
				next.origin !== origin ||
				next.username !== "" ||
				next.password !== ""
			) {
				return false;
			}
			current = next;
			continue;
		}
		return response.ok;
	}
	return false;
}

function isWelcomeFrame(value: unknown): boolean {
	if (typeof value !== "string") return false;
	let frame: unknown;
	try {
		frame = JSON.parse(value);
	} catch {
		return false;
	}
	if (typeof frame !== "object" || frame === null || Array.isArray(frame)) return false;
	if (Reflect.get(frame, "channel") !== WS_CHANNELS.serverWelcome) return false;
	const data = Reflect.get(frame, "data");
	if (typeof data !== "object" || data === null || Array.isArray(data)) return false;
	const protocolVersion = Reflect.get(data, "protocolVersion");
	return (
		typeof protocolVersion === "number" && Number.isFinite(protocolVersion) && protocolVersion > 0
	);
}

function welcomeSocketUrl(origin: string): string {
	const url = new URL("/ws", origin);
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	url.searchParams.set("client", PROBE_CLIENT_ID);
	url.searchParams.set("protocol", String(PROTOCOL_VERSION));
	return url.href;
}

function probeWelcome(
	origin: string,
	socketImpl: RemoteWebSocketFactory,
	timeoutMs: number,
): Promise<boolean> {
	return new Promise((resolve) => {
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let socket: ProbeSocket | undefined;
		const finish = (reachable: boolean) => {
			if (settled) return;
			settled = true;
			if (timer !== undefined) clearTimeout(timer);
			try {
				socket?.close();
			} catch {}
			resolve(reachable);
		};
		timer = setTimeout(() => finish(false), Math.max(1, timeoutMs));
		try {
			socket = socketImpl(welcomeSocketUrl(origin));
		} catch {
			finish(false);
			return;
		}
		socket.onmessage = (event) => {
			if (isWelcomeFrame(event.data)) finish(true);
		};
		socket.onerror = () => finish(false);
		socket.onclose = () => finish(false);
	});
}

export async function probeRemoteHost(
	origin: string,
	options: ProbeRemoteHostOptions = {},
): Promise<boolean> {
	const fetchImpl: RemoteFetch = options.fetchImpl ?? fetch;
	const socketImpl = options.socketImpl ?? defaultSocket;
	const timeoutMs = options.timeoutMs ?? REMOTE_PROBE_TIMEOUT_MS;
	const deadline = Date.now() + timeoutMs;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		if (!(await probeHttpOrigin(origin, fetchImpl, controller.signal))) return false;
		const remaining = deadline - Date.now();
		if (remaining <= 0) return false;
		return await probeWelcome(origin, socketImpl, remaining);
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}

export interface RemoteHostWaitOptions {
	readonly probe?: () => Promise<boolean>;
	readonly prompt: (origin: string) => Promise<boolean>;
}

export async function waitForRemoteHost(
	origin: string,
	options: RemoteHostWaitOptions,
): Promise<boolean> {
	const probe = options.probe ?? (() => probeRemoteHost(origin));
	for (;;) {
		if (await probe()) return true;
		if (!(await options.prompt(origin))) return false;
	}
}
