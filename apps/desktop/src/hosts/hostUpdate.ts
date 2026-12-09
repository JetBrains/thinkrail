import type { DeviceKey } from "@thinkrail/channel/link";
import {
	ACCESS_REQUEST_HEADER,
	ACCESS_ROUTE,
	type AccessChallenge,
	bytesToBase64Url,
	PROTOCOL_VERSION,
	sessionTranscript,
	WS_CHANNELS,
	WS_METHODS,
	type WsResponse,
} from "@thinkrail/contracts";

const UPDATE_TIMEOUT_MS = 20_000;

export interface HostUpdateRequest {
	/** The host's HTTP origin: its own, or the SSH tunnel's. */
	readonly origin: string;
	readonly hostPublicKey: string;
	readonly deviceKey: DeviceKey;
	readonly fetch?: typeof fetch;
	readonly connect?: (url: string, cookie: string) => WebSocket;
}

function socketUrl(origin: string): string {
	const url = new URL("/ws", origin);
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	url.searchParams.set("client", `desktop-update-${crypto.randomUUID()}`);
	url.searchParams.set("protocol", String(PROTOCOL_VERSION));
	return url.toString();
}

/** Bun's client WebSocket takes request headers; lib.dom's constructor type has no such overload. */
function cookieSocket(url: string, cookie: string): WebSocket {
	const socket: WebSocket = Reflect.construct(WebSocket, [url, { headers: { Cookie: cookie } }]);
	return socket;
}

async function signIn(request: HostUpdateRequest): Promise<string> {
	const fetchImpl = request.fetch ?? fetch;
	const challenge = (await (
		await fetchImpl(`${request.origin}${ACCESS_ROUTE}challenge`)
	).json()) as AccessChallenge;
	const signature = await request.deviceKey.sign(
		sessionTranscript(request.hostPublicKey, challenge.challenge),
	);
	const response = await fetchImpl(`${request.origin}${ACCESS_ROUTE}session`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
		},
		body: JSON.stringify({
			devicePublicKey: request.deviceKey.publicKey,
			challenge: challenge.challenge,
			signature: bytesToBase64Url(signature),
		}),
	});
	if (!response.ok) throw new Error(`the host refused the device's sign-in (${response.status})`);
	const cookie = response.headers
		.getSetCookie()
		.map((line) => line.split(";")[0] ?? "")
		.filter((pair) => pair.includes("="))
		.join("; ");
	if (!cookie) throw new Error("the host set no session");
	return cookie;
}

/** Asks a host whose release differs to `host.update` over its plain route (see the hosts SPEC § Update action). */
export async function requestHostUpdate(request: HostUpdateRequest): Promise<void> {
	const cookie = await signIn(request);
	const connect = request.connect ?? cookieSocket;
	const socket = connect(socketUrl(request.origin), cookie);
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(
			() => finish(new Error("the host did not answer host.update")),
			UPDATE_TIMEOUT_MS,
		);
		const finish = (error?: Error) => {
			clearTimeout(timer);
			socket.close();
			if (error) reject(error);
			else resolve();
		};
		socket.addEventListener("message", (event) => {
			let frame: (Partial<WsResponse> & { channel?: string }) | undefined;
			try {
				frame = JSON.parse(String(event.data)) as Partial<WsResponse> & { channel?: string };
			} catch {
				return;
			}
			if (frame.channel === WS_CHANNELS.serverWelcome) {
				socket.send(
					JSON.stringify({ id: "host-update", method: WS_METHODS.hostUpdate, params: {} }),
				);
				return;
			}
			if (frame.id !== "host-update") return;
			finish(frame.ok ? undefined : new Error(frame.error ?? "host.update failed"));
		});
		socket.addEventListener("close", () => finish(new Error("the host closed the socket")));
		socket.addEventListener("error", () => finish(new Error("the socket failed")));
	});
}
