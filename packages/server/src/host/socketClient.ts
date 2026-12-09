import type { ServerWebSocket } from "bun";
import type { ClientData, HostClient } from "./clientRegistry";

/** A `/ws` socket as a `HostClient`. */
export function socketClient<T>(ws: ServerWebSocket<T>, data: ClientData): HostClient {
	return {
		data,
		get readyState() {
			return ws.readyState;
		},
		send: (frame) => ws.send(frame),
		getBufferedAmount: () => ws.getBufferedAmount(),
		close: () => ws.close(),
		terminate: () => ws.terminate(),
		subscribe: (channel) => {
			ws.subscribe(channel);
		},
		isSubscribed: (channel) => ws.isSubscribed(channel),
	};
}
