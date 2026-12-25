import { chmodSync, lstatSync, rmSync } from "node:fs";
import { connect } from "node:net";
import type { Server, WebSocketHandler } from "bun";
import { logger } from "../log";
import type { CertificateManager, ServedCertificate } from "../tls";

const log = logger("host");
const HTTPS_PORT = 443;
const SOCKET_MODE = 0o600;

/** `createServer({ tls })`: https with the manager's certificate, swapped in on every renewal. */
export interface HostTls {
	readonly certificates: CertificateManager;
	/** Plain http for ACME http-01 and a redirect to https (80 in production); none when absent. */
	readonly httpPort?: number;
}

/** Which listener a request arrived on: only the unix socket may carry a gateway-signed principal. */
export type ListenerKind = "tcp" | "socket";

export interface ListenOptions<D> {
	readonly port: number;
	readonly hostname: string;
	readonly tls?: HostTls;
	/** An additional unix-socket listener for the same handlers, created 0600. */
	readonly socket?: string;
	fetch(
		req: Request,
		server: Server<D>,
		via: ListenerKind,
	): Promise<Response | undefined> | Response | undefined;
	readonly websocket: WebSocketHandler<D>;
}

/** Every listener one host serves on, stopped together. */
export interface Listeners {
	readonly port: number | undefined;
	stop(closeActiveConnections?: boolean): void;
}

/** The plain-http answer for anything but an ACME challenge: the same path on https. */
export function httpsRedirect(req: Request, httpsPort: number): Response {
	const target = new URL(req.url);
	target.protocol = "https:";
	target.port = httpsPort === HTTPS_PORT ? "" : String(httpsPort);
	return new Response(null, { status: 308, headers: { Location: target.href } });
}

const plain = (body: string, status: number): Response =>
	new Response(body, {
		status,
		headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" },
	});

/**
 * `fetch` for a listener anyone can reach: a request whose URL cannot be read (a malformed `Host`) gets a plain 400
 * before any handler parses it, and a fault answers without Bun's development page, which shows folders and source.
 * Outside development Bun lets other processes share the port unless `reusePort` is false.
 */
export function plainFailures<A extends unknown[], R extends Response | undefined>(
	fetch: (req: Request, ...rest: A) => Promise<R> | R,
) {
	return {
		development: false,
		reusePort: false,
		fetch: (req: Request, ...rest: A): Promise<R | Response> | R | Response =>
			URL.canParse(req.url) ? fetch(req, ...rest) : plain("bad request", 400),
		error(error: Error): Response {
			log.error("a request failed", error);
			return plain("internal error", 500);
		},
	};
}

/** A listener's port belongs to another program; `code` stays the system's. */
export class PortInUseError extends Error {
	readonly code = "EADDRINUSE";

	constructor(port: number) {
		super(
			`Port ${port} is already in use. If another ThinkRail runs there, stop it first, or choose another port.`,
		);
		this.name = "PortInUseError";
	}
}

function bind<S>(port: number, serve: () => S): S {
	try {
		return serve();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") throw new PortInUseError(port);
		throw error;
	}
}

/** The plain-http port of a host with a certificate: ACME challenges, and a redirect to https for the rest. */
export function challengeServer(
	certificates: CertificateManager,
	{ port, hostname, httpsPort }: { port: number; hostname: string; httpsPort: () => number },
): Server<undefined> {
	return bind(port, () =>
		Bun.serve({
			port,
			hostname,
			...plainFailures((req) => certificates.http01Handler(req) ?? httpsRedirect(req, httpsPort())),
		}),
	);
}

/** Another process answers on the unix socket; `code` stays the system's. */
export class SocketInUseError extends Error {
	readonly code = "EADDRINUSE";

	constructor(path: string) {
		super(
			`The socket ${path} is already in use. If another ThinkRail runs there, stop it first, or choose another path.`,
		);
		this.name = "SocketInUseError";
	}
}

/** Only a refused connection proves that nobody listens; any other failure rejects. */
function answers(path: string): Promise<boolean> {
	return new Promise((resolve, reject) => {
		const probe = connect(path, () => {
			probe.destroy();
			resolve(true);
		});
		probe.on("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ECONNREFUSED") resolve(false);
			else reject(error);
		});
	});
}

async function removeStaleSocket(path: string): Promise<void> {
	const found = lstatSync(path, { throwIfNoEntry: false });
	if (!found) return;
	if (!found.isSocket()) throw new Error(`${path} exists and is not a socket.`);
	if (await answers(path)) throw new SocketInUseError(path);
	const left = lstatSync(path, { throwIfNoEntry: false });
	if (!left) return;
	if (left.ino !== found.ino || left.dev !== found.dev) throw new SocketInUseError(path);
	rmSync(path);
}

function serveSocket<D>(options: ListenOptions<D>, path: string): Server<D> {
	const { reusePort: _tcpOnly, ...handlers } = plainFailures((req, srv: Server<D>) =>
		options.fetch(req, srv, "socket"),
	);
	const umask = process.umask(0o177);
	try {
		const server = Bun.serve<D, never>({
			unix: path,
			...handlers,
			websocket: options.websocket,
		});
		chmodSync(path, SOCKET_MODE);
		return server;
	} finally {
		process.umask(umask);
	}
}

export interface CertifiedOptions<D> {
	readonly port: number;
	readonly hostname: string;
	/** A started manager; null serves plain http. */
	readonly certificates: CertificateManager | null;
	fetch: ListenOptions<D>["fetch"];
	readonly websocket: WebSocketHandler<D>;
}

/** One listener on `port` with the manager's current certificate, rebound on the same port on every renewal. */
export function certifiedServer<D>(options: CertifiedOptions<D>): Listeners {
	const { hostname, certificates } = options;
	let certificate = certificates?.current() ?? null;
	if (certificates && !certificate) throw new Error("No certificate to serve.");
	let port = options.port;
	const serve = (served: ServedCertificate | null): Server<D> =>
		bind(port, () =>
			Bun.serve<D, never>({
				port,
				hostname,
				...(served ? { tls: { cert: served.cert, key: served.key } } : {}),
				...plainFailures((req, srv: Server<D>) => options.fetch(req, srv, "tcp")),
				websocket: options.websocket,
			}),
		);
	let main = serve(certificate);
	port = main.port ?? port;
	const draining = new Set<Server<D>>();
	const swap = (next: ServedCertificate): void => {
		for (const old of draining) {
			if (old.pendingRequests + old.pendingWebSockets === 0) draining.delete(old);
		}
		const previous = main;
		previous.stop(false);
		draining.add(previous);
		try {
			main = serve(next);
		} catch (error) {
			log.error("Could not serve the renewed certificate; restoring the previous listener.", error);
			main = serve(certificate);
			return;
		}
		certificate = next;
	};
	const unsubscribe = certificates?.onChange(swap);
	return {
		get port() {
			return main.port;
		},
		stop(closeActiveConnections = false) {
			unsubscribe?.();
			for (const old of draining) old.stop(closeActiveConnections);
			draining.clear();
			main.stop(closeActiveConnections);
		},
	};
}

/** Serves on `port` (https once `tls` holds a certificate), the challenge port and the socket alike. */
export async function listen<D>(options: ListenOptions<D>): Promise<Listeners> {
	const { hostname, tls, socket } = options;
	const certificates = tls?.certificates ?? null;
	let port = options.port;
	let challenges: Server<undefined> | null = null;
	let main: Listeners | null = null;
	let local: Server<D> | null = null;
	const stop = (closeActiveConnections = false): void => {
		certificates?.stop();
		challenges?.stop(closeActiveConnections);
		local?.stop(closeActiveConnections);
		main?.stop(closeActiveConnections);
	};
	try {
		if (certificates) {
			if (tls?.httpPort !== undefined) {
				challenges = challengeServer(certificates, {
					port: tls.httpPort,
					hostname,
					httpsPort: () => port,
				});
			}
			if (!(await certificates.start())) throw new Error("No certificate to serve.");
		}
		if (socket) await removeStaleSocket(socket);
		const bound = certifiedServer({
			port,
			hostname,
			certificates,
			fetch: options.fetch,
			websocket: options.websocket,
		});
		main = bound;
		port = bound.port ?? port;
		if (socket) local = serveSocket(options, socket);
		return {
			get port() {
				return bound.port;
			},
			stop,
		};
	} catch (error) {
		stop(true);
		throw error;
	}
}
