import { createServer, type IncomingHttpHeaders, request } from "node:http";
import { type AddressInfo, connect } from "node:net";

export interface FakeTailscaleServe {
	readonly origin: string;
	close(): Promise<void>;
}

/** A stand-in for `tailscale serve`: a loopback proxy to the host that sets the identity headers on every request. */
export async function fakeTailscaleServe(
	hostPort: number,
	identity: { readonly login: string; readonly name: string },
): Promise<FakeTailscaleServe> {
	const withIdentity = (headers: IncomingHttpHeaders): IncomingHttpHeaders => {
		const next: IncomingHttpHeaders = {};
		for (const [name, value] of Object.entries(headers)) {
			if (!name.startsWith("tailscale-")) next[name] = value;
		}
		return {
			...next,
			"tailscale-user-login": identity.login,
			"tailscale-user-name": identity.name,
		};
	};
	const server = createServer((req, res) => {
		const upstream = request(
			{
				host: "localhost",
				port: hostPort,
				method: req.method,
				path: req.url,
				headers: withIdentity(req.headers),
			},
			(answer) => {
				res.writeHead(answer.statusCode ?? 502, answer.headers);
				answer.pipe(res);
			},
		);
		upstream.on("error", () => res.destroy());
		req.pipe(upstream);
	});
	server.on("upgrade", (req, socket, head) => {
		const upstream = connect(hostPort, "localhost", () => {
			const lines = [`${req.method} ${req.url} HTTP/1.1`];
			for (const [name, value] of Object.entries(withIdentity(req.headers))) {
				for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
					lines.push(`${name}: ${one}`);
				}
			}
			upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
			if (head.length > 0) upstream.write(head);
			upstream.pipe(socket);
			socket.pipe(upstream);
		});
		const end = () => {
			upstream.destroy();
			socket.destroy();
		};
		upstream.on("error", end);
		upstream.on("close", end);
		socket.on("error", end);
		socket.on("close", end);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		origin: `http://127.0.0.1:${port}`,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
