import type { EntryPoint } from "@thinkrail/channel/link";

const LOAD_HEADERS = ["origin", "sec-fetch-site", "sec-fetch-dest"];

interface Relay {
	readonly upstream: WebSocket;
	/** What the host sent before the page's socket opened. */
	readonly early: (string | ArrayBuffer)[];
}

const ClientWebSocket = WebSocket as unknown as new (
	url: string,
	options: { headers: Record<string, string> },
) => WebSocket;

/** `entry` for a page that frames it from `localhost`: each request goes on as the desktop's own webview sends it. */
export function frameableEntry(entry: EntryPoint): EntryPoint {
	const server = Bun.serve<Relay>({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req, srv) {
			const { pathname, search } = new URL(req.url);
			if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
				const upstream = new ClientWebSocket(
					`${entry.origin.replace("http:", "ws:")}${pathname}${search}`,
					{ headers: { Cookie: req.headers.get("cookie") ?? "", Origin: entry.origin } },
				);
				upstream.binaryType = "arraybuffer";
				const early: Relay["early"] = [];
				upstream.onmessage = (event) => early.push(event.data);
				await new Promise<void>((resolve, reject) => {
					upstream.onopen = () => resolve();
					upstream.onerror = () => reject(new Error("the entry point refused the socket"));
				});
				return srv.upgrade(req, { data: { upstream, early } })
					? undefined
					: new Response("ws upgrade failed", { status: 400 });
			}
			const headers = new Headers(req.headers);
			for (const name of ["host", ...LOAD_HEADERS]) headers.delete(name);
			return fetch(`${entry.origin}${pathname}${search}`, {
				method: req.method,
				headers,
				body: req.body,
				redirect: "manual",
				decompress: false,
			});
		},
		websocket: {
			open(ws) {
				const { upstream, early } = ws.data;
				for (const message of early.splice(0)) ws.send(message);
				upstream.onmessage = (event) => ws.send(event.data);
				upstream.onclose = () => ws.close();
			},
			message(ws, message) {
				ws.data.upstream.send(message);
			},
			close(ws) {
				ws.data.upstream.close();
			},
		},
	});
	const origin = `http://localhost:${server.port}`;
	return {
		origin,
		url: entry.url.replace(entry.origin, origin),
		port: server.port ?? 0,
		stop: () => {
			void server.stop(true);
			entry.stop();
		},
	};
}
