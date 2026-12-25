import {
	type ChannelStream,
	encodeHttpRequestHead,
	readStreamMessages,
	writeStreamMessage,
} from "@thinkrail/channel";
import { type HostLink, type HostLinkStop, HostLinkStoppedError } from "@thinkrail/channel/link";
import {
	type ChannelRelease,
	OWNER_TOKEN_PARAM,
	type ServerWelcome,
	sameRelease,
	WIRE_STREAM_KIND,
} from "@thinkrail/contracts";
import type { WireConnect } from "./wire";

const MAX_HOST_MESSAGE_BYTES = 1024 * 1024 * 1024;
const CLIENT_CLOSED = 1000;
const ClientSocket = WebSocket as unknown as new (
	url: URL,
	options: Bun.WebSocketOptions,
) => Bun.WebSocket;

/** A ping goes out every `keepaliveMs`; an answer missing for `deadMs` ends the connection. */
export const LIVENESS = { keepaliveMs: 5_000, deadMs: 20_000 };

/** Calls `dead` once the socket did not open, or stopped answering pings, for `deadMs`. */
function watchSocket(socket: Bun.WebSocket, liveness: typeof LIVENESS, dead: () => void): void {
	const expectAnswer = () => setTimeout(dead, liveness.deadMs);
	let deadline: ReturnType<typeof setTimeout> | undefined = expectAnswer();
	const pings = setInterval(() => {
		if (deadline !== undefined) return;
		socket.ping();
		deadline = expectAnswer();
	}, liveness.keepaliveMs);
	const alive = (): void => {
		clearTimeout(deadline);
		deadline = undefined;
	};
	for (const event of ["open", "message", "pong"]) socket.addEventListener(event, alive);
	socket.addEventListener("close", () => {
		clearInterval(pings);
		alive();
	});
}

/** The local host's `/ws`, as its owner: the data dir's owner token rides `?owner=`. An https host is checked against `serverName`. */
export function localConnect(
	origin: string,
	ownerToken: string,
	options: { readonly liveness?: typeof LIVENESS; readonly serverName?: string } = {},
): WireConnect {
	return (path, events) => {
		const url = new URL(path, origin);
		url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
		url.searchParams.set(OWNER_TOKEN_PARAM, ownerToken);
		const { serverName } = options;
		const socket = new ClientSocket(url, serverName ? { tls: { serverName } } : {});
		socket.addEventListener("message", (event) => {
			if (typeof event.data === "string") events.message(event.data);
		});
		socket.addEventListener("close", (event) =>
			events.close(event.reason || `the connection closed (${event.code})`),
		);
		watchSocket(socket, options.liveness ?? LIVENESS, () => {
			events.close("the host stopped answering");
			socket.terminate();
		});
		return {
			send: (text) => {
				if (socket.readyState === WebSocket.OPEN) socket.send(text);
			},
			close: () => socket.close(CLIENT_CLOSED),
		};
	};
}

function otherRelease(host: ChannelRelease | null, client: ChannelRelease): string {
	if (!host || host.protocolVersion === client.protocolVersion) {
		return `The host runs ${host?.version ?? "another release"}, this CLI ${client.version}: update the older one.`;
	}
	const older = host.protocolVersion < client.protocolVersion ? "the host" : "this CLI";
	return `The host runs ${host.version} (protocol ${host.protocolVersion}), this CLI ${client.version} (protocol ${client.protocolVersion}): update ${older}.`;
}

/** What a stopped link tells the person to do. */
export function linkStopMessage(stop: HostLinkStop): string {
	switch (stop.code) {
		case "refused":
			return "The host refused this device: it was removed or never approved. Pair it again.";
		case "identity_mismatch":
			return "The host's keys are not the ones pinned at pairing. Pair it again if it was reinstalled.";
		case "version_mismatch":
			return otherRelease(stop.host, stop.client);
		case "closed":
			return "detached";
	}
}

/** The version of a CLI run from source; a host run from source may send none. */
const SOURCE_VERSION = "0.0.0-dev";

/** Refuses a host of another release than this CLI's. */
export function refuseOtherRelease(
	client: ChannelRelease,
): (welcome: Pick<ServerWelcome, "appVersion" | "protocolVersion">) => string | null {
	return ({ appVersion, protocolVersion }) => {
		const host = { version: appVersion ?? SOURCE_VERSION, protocolVersion };
		return sameRelease(host, client)
			? null
			: linkStopMessage({ code: "version_mismatch", host, client });
	};
}

/** A `wire` stream over the paired host's channel; the link reconnects the channel, this reopens the stream. */
export function linkConnect(link: HostLink): WireConnect {
	return (path, events) => {
		let stream: ChannelStream | null = null;
		let ended = false;
		const end = (reason: string, final = false): void => {
			if (ended) return;
			ended = true;
			events.close(reason, final);
		};
		link.channel().then(
			(channel) => {
				if (ended) return;
				const opened = channel.openStream(
					WIRE_STREAM_KIND,
					encodeHttpRequestHead({ method: "GET", path, headers: [] }),
				);
				stream = opened;
				opened.onEnd(() => end("the host closed the connection"));
				opened.onReset((code, reason) => end(reason || `the connection was reset (${code})`));
				readStreamMessages(opened, MAX_HOST_MESSAGE_BYTES, (message) => {
					if (!ended && typeof message === "string") events.message(message);
				});
			},
			(error: unknown) =>
				end(
					error instanceof HostLinkStoppedError ? linkStopMessage(error.stop) : String(error),
					true,
				),
		);
		return {
			send: (text) => {
				if (stream && !ended) writeStreamMessage(stream, text).catch(() => {});
			},
			close: () => {
				ended = true;
				stream?.reset(CLIENT_CLOSED, "client closed");
			},
		};
	};
}
