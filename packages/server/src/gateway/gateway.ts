import { isIP } from "node:net";
import { join, normalize } from "node:path";
import {
	ACCESS_REQUEST_HEADER,
	ACCESS_ROUTE,
	GATEWAY_ACCESS_ROUTE,
	GATEWAY_API_ROUTE,
	GATEWAY_HANDOFF_NEXT_FIELD,
	GATEWAY_HANDOFF_ROUTE,
	GATEWAY_HANDOFF_TOKEN_FIELD,
	GATEWAY_HOST_PORT_PARAM,
	GATEWAY_HOST_SIGN_IN_PATH,
	GATEWAY_LLM_ROUTE,
	GATEWAY_NEXT_PARAM,
	GATEWAY_ROUTE,
	type GatewayHandoff,
	type GatewayHandoffRequest,
	isAccessKey,
	isGatewayNextPath,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import type { Server } from "bun";
import { ANONYMOUS, type Principal } from "../access";
import {
	ALLOWED_HOSTS_ENV,
	allowedHostsFromEnv,
	certifiedServer,
	cleanStart,
	cookieValue,
	createAccessRoutes,
	createRequestGuard,
	forwardedRequest,
	type HostTls,
	listen,
	plainFailures,
	refusalResponse,
	viewTokenOf,
} from "../host";
import { logger } from "../log";
import { createPeopleState, liveClaimToken, mintClaimToken, principalFor } from "../people";
import type { HostSpawner } from "../spawner";
import {
	type CertificateIdentifier,
	createAcmeClient,
	createCertificateManager,
	createTlsStore,
	LETS_ENCRYPT_DIRECTORY,
} from "../tls";
import { createAdminApi, gatewayRefusal } from "./admin";
import {
	defaultGatewayDir,
	gatewayAccessDir,
	prepareLocalSocket,
	serveAdminLink,
} from "./adminLink";
import { HostSessions, type HostVisitor } from "./handoff";
import { PersonHosts, type ReachedHost } from "./hosts";
import { createModelProxy } from "./modelProxy";
import { HostPorts, type PortRange } from "./ports";
import {
	GATEWAY_COOKIES,
	hostCookieName,
	proxyHttp,
	type RelayedSocket,
	SocketRelay,
} from "./proxy";
import { OS_USER_LAYOUT, type SpawnerChoice, writeSpawnerSetting } from "./spawnerSetting";
import { GatewayStore } from "./store";

const log = logger("gateway");
const PAGE = "gateway.html";
const MAX_SIGN_IN_BODY_BYTES = 4096;
const WHOAMI_PATH = `${ACCESS_ROUTE}whoami`;
const LOOPBACK = "127.0.0.1";
const UNSPECIFIED_ADDRESSES: ReadonlySet<string> = new Set(["0.0.0.0", "::", "0:0:0:0:0:0:0:0"]);

export interface GatewayOptions {
	readonly port: number;
	readonly hostname: string;
	readonly spawner: HostSpawner;
	/** The gateway's own state: people, providers and their keys, tokens, usage. `<dataDir>/gateway` by default. */
	readonly dir?: string;
	/** Serve https with a Let's Encrypt certificate for these identifiers, plus port 80 for http-01. */
	readonly acme?: { identifiers: readonly CertificateIdentifier[]; directoryUrl?: string };
	/** An already-built certificate manager instead of `acme` (tests). */
	readonly tls?: HostTls;
	/** Trust `X-Forwarded-*` from a loopback reverse proxy in front. */
	readonly behindProxy?: boolean;
	readonly publicUrls?: readonly string[];
	/** The loopback port of the model proxy every person's host calls; 0 picks a free one. */
	readonly llmPort: number;
	/** One port per person, kept for good: their host's own origin on the gateway's name. */
	readonly hostPorts: PortRange;
	/** The built web app; the admin surface is its `gateway/` entry. */
	readonly staticDir?: string;
	/** Each person's host data directory, by OS user: under their home by default. */
	readonly personDataDir?: (osUser: string) => string;
	/** Each person's host socket, by OS user: in their runtime directory by default. */
	readonly personSocket?: (osUser: string) => string;
	/** The Spawner setting `spawner` was built from, which the admin page shows and switches; absent, the backend is fixed. */
	readonly spawnerChoice?: SpawnerChoice;
}

export interface RunningGateway {
	readonly port: number;
	readonly llmPort: number;
	readonly fingerprint: string;
	/** What claim and invite links carry as `fp`, so a browser checks it reached this gateway. */
	readonly linkFingerprint: string;
	/** The claim token while nobody administers the gateway yet, for the launcher's claim link. */
	readonly claimToken: { readonly token: string; readonly expiresAt: number } | null;
	/** The kind of backend new hosts start under (`os-user`, `container`). */
	readonly spawner: string;
	stop(): void;
}

const PAGE_HEADERS = {
	"Content-Security-Policy": "frame-ancestors 'none'",
	"X-Frame-Options": "DENY",
} as const;

async function servePage(staticDir: string | undefined, pathname: string): Promise<Response> {
	if (!staticDir) return new Response("not found", { status: 404 });
	const root = join(staticDir, "gateway");
	const safe = normalize(pathname.slice(GATEWAY_ROUTE.length)).replace(/^(\.\.(\/|\\|$))+/, "");
	const file = Bun.file(join(root, safe || PAGE));
	if (safe && (await file.exists())) return new Response(file, { headers: PAGE_HEADERS });
	const page = Bun.file(join(root, PAGE));
	return (await page.exists())
		? new Response(page, { headers: { ...PAGE_HEADERS, "Cache-Control": "no-cache" } })
		: new Response("not found", { status: 404 });
}

const ACME_CHALLENGE_PORT = 80;

function acmeTls(acme: NonNullable<GatewayOptions["acme"]>, dir: string): HostTls {
	const store = createTlsStore(join(dir, "tls"));
	return {
		certificates: createCertificateManager({
			identifiers: acme.identifiers,
			directoryUrl: acme.directoryUrl ?? LETS_ENCRYPT_DIRECTORY,
			store,
			acme: createAcmeClient({ accountKey: store.accountKey() }),
		}),
		httpPort: ACME_CHALLENGE_PORT,
	};
}

const navigates = (req: Request): boolean =>
	req.method === "GET" &&
	(req.headers.get("sec-fetch-mode") === "navigate" ||
		(req.headers.get("accept") ?? "").includes("text/html"));

const isUpgrade = (req: Request): boolean =>
	req.headers.get("upgrade")?.toLowerCase() === "websocket";

const isWrite = (req: Request): boolean => req.method !== "GET" && req.method !== "HEAD";

const redirect = (location: string): Response =>
	new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store" } });

const text = (body: string, status: number): Response =>
	new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

function originAt(url: URL, port: number): string {
	const origin = new URL(url.origin);
	origin.port = String(port);
	return origin.origin;
}

async function boundedText(req: Request): Promise<string | null> {
	const declared = Number(req.headers.get("content-length") ?? Number.NaN);
	if (!(declared <= MAX_SIGN_IN_BODY_BYTES)) return null;
	const raw = await req.text();
	return raw.length > MAX_SIGN_IN_BODY_BYTES ? null : raw;
}

async function signInFieldsOf(req: Request): Promise<{ token: string | null; next: string }> {
	const fields = new URLSearchParams((await boundedText(req)) ?? "");
	const next = fields.get(GATEWAY_HANDOFF_NEXT_FIELD);
	return {
		token: fields.get(GATEWAY_HANDOFF_TOKEN_FIELD),
		next: isGatewayNextPath(next) ? next : "/",
	};
}

async function handoffRequestOf(req: Request): Promise<GatewayHandoffRequest | null> {
	const raw = await boundedText(req);
	if (raw === null) return null;
	let body: unknown;
	try {
		body = raw.trim() === "" ? {} : JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof body !== "object" || body === null) return null;
	const { port, inviteId } = body as Record<string, unknown>;
	if (port !== undefined && !Number.isInteger(port)) return null;
	if (inviteId !== undefined && !isAccessKey(inviteId)) return null;
	return {
		...(typeof port === "number" ? { port } : {}),
		...(typeof inviteId === "string" ? { inviteId } : {}),
	};
}

/** The team server: its own people, one host per person through the spawner, routing, and the model proxy. */
export function createGateway(options: GatewayOptions): Promise<RunningGateway> {
	return cleanStart((onFailure) => startGateway(options, onFailure));
}

async function startGateway(
	options: GatewayOptions,
	onFailure: (undo: () => void) => void,
): Promise<RunningGateway> {
	const { port, hostname, spawner, behindProxy = false, publicUrls = [] } = options;
	const dir = options.dir ?? defaultGatewayDir();
	const tls = options.tls ?? (options.acme ? acmeTls(options.acme, dir) : undefined);
	const state = createPeopleState(gatewayAccessDir(dir), { env: {} });
	const people = () => state;
	const store = new GatewayStore(dir);
	const publicNames = publicUrls.map((url) => new URL(url).hostname);
	const publicOrigins = publicUrls.map((url) => new URL(url).origin);
	const passedHosts = [...allowedHostsFromEnv(), ...publicNames];
	let llmPort = options.llmPort;
	const ports = new HostPorts(dir, options.hostPorts, () => [
		port,
		llmPort,
		...(tls?.httpPort === undefined ? [] : [tls.httpPort]),
	]);
	const choice = options.spawnerChoice;
	const hosts = new PersonHosts({
		backend: {
			backend: {
				spawner,
				personDataDir: options.personDataDir ?? OS_USER_LAYOUT.personDataDir,
				personSocket: options.personSocket ?? OS_USER_LAYOUT.personSocket,
			},
			...(choice ? { setting: choice.setting } : {}),
		},
		...(choice ? { choice } : {}),
		store,
		people,
		env: passedHosts.length > 0 ? { [ALLOWED_HOSTS_ENV]: passedHosts.join(",") } : {},
		modelOrigin: (backend) => modelOriginFor(backend),
	});
	const relay = new SocketRelay((host) => hosts.forget(host.link.personId));
	const sessions = new HostSessions(people);
	const accessRoutes = createAccessRoutes({
		onChanged: () => {},
		onRevoked: (revoked) => relay.closeFor(revoked),
		publicUrls: () => publicUrls,
		state: people,
	});
	let spawnerSetting = choice?.setting;
	const admin = createAdminApi({
		people,
		store,
		hosts,
		publicUrls,
		onRevoked: (revoked) => relay.closeFor(revoked),
		onHostClosed: (personId) => relay.closeHost(personId),
		spawner: choice
			? {
					setting: () => spawnerSetting,
					choose: (setting) => {
						const backend = choice.build(setting);
						writeSpawnerSetting(dir, setting);
						hosts.use({ backend, setting });
						spawnerSetting = setting;
					},
				}
			: null,
	});
	const modelProxy = createModelProxy({ store, people });
	const guard = createRequestGuard({ bindHost: hostname, allowedHosts: passedHosts });

	const serveModels = (hostname: string) =>
		Bun.serve({
			port: llmPort,
			hostname,
			idleTimeout: 0,
			...plainFailures((req) => {
				const url = new URL(req.url);
				return url.pathname.startsWith(GATEWAY_LLM_ROUTE)
					? modelProxy(req, url)
					: new Response("not found", { status: 404 });
			}),
		});
	const llm = serveModels(LOOPBACK);
	llmPort = llm.port ?? llmPort;
	const hostSideListeners = new Map<string, ReturnType<typeof serveModels>>();
	const stopModels = (): void => {
		llm.stop(true);
		for (const listener of hostSideListeners.values()) listener.stop(true);
	};
	onFailure(stopModels);
	const modelOriginFor = async (backend: HostSpawner): Promise<string> => {
		if (!backend.hostAddress) return `http://${LOOPBACK}:${llmPort}`;
		const address = await backend.hostAddress();
		const family = isIP(address);
		if (family === 0 || UNSPECIFIED_ADDRESSES.has(address)) {
			throw new CodedError("SPAWNER_COMMAND_FAILED", "not an address the model proxy may bind");
		}
		if (address !== LOOPBACK && !hostSideListeners.has(address)) {
			hostSideListeners.set(address, serveModels(address));
		}
		return `http://${family === 6 ? `[${address}]` : address}:${llmPort}`;
	};
	let gatewayPort = port;

	const gatewayOrigin = (url: URL): string =>
		publicOrigins.find((origin) => new URL(origin).hostname === url.hostname) ??
		originAt(url, gatewayPort);

	const proxied = async (
		req: Request,
		url: URL,
		srv: Server<RelayedSocket>,
		owner: string,
		visitor: HostVisitor,
	): Promise<Response | undefined> => {
		for (let attempt = 0; ; attempt += 1) {
			let host: Awaited<ReturnType<PersonHosts["reach"]>>;
			try {
				host = await hosts.reach(owner);
			} catch {
				if (hosts.held(owner)) return text("An admin stopped this ThinkRail host.", 503);
				return text("Your ThinkRail host could not be started. Ask your admin.", 503);
			}
			if (visitor.signInId !== undefined && !state.sessions.has(visitor.signInId)) {
				return text("unauthorized", 401);
			}
			if (isUpgrade(req)) {
				return srv.upgrade(req, { data: relay.data(req, url, host, visitor) })
					? undefined
					: text("ws upgrade failed", 400);
			}
			try {
				return await proxyHttp(req, url, host, visitor.personId);
			} catch (error) {
				hosts.forget(owner);
				if (attempt > 0 || req.body !== null || req.signal.aborted) {
					log.warn("a person's host did not answer on its socket", error);
					return text("Your ThinkRail host is not answering.", 502);
				}
			}
		}
	};

	const viewThroughToken = async (req: Request, url: URL, host: ReachedHost): Promise<Response> => {
		try {
			return await proxyHttp(req, url, host, null);
		} catch (error) {
			log.warn("a person's host did not answer for a page it previews", error);
			return text("Your ThinkRail host is not answering.", 502);
		}
	};

	const signIn = async (req: Request, url: URL, port: number): Promise<Response> => {
		if (req.method !== "POST") return text("method not allowed", 405);
		if (req.headers.get("origin") !== gatewayOrigin(url)) {
			return refusalResponse({ code: "HOST_FOREIGN_ORIGIN" });
		}
		const { token, next } = await signInFieldsOf(req);
		const alias = token ? sessions.redeem(token, port) : null;
		if (!alias) {
			return text("This sign-in link was used or has expired. Open your workspace again.", 403);
		}
		const secure = url.protocol === "https:" ? "; Secure" : "";
		return new Response(null, {
			status: 303,
			headers: {
				Location: next,
				"Cache-Control": "no-store",
				"Set-Cookie": `${hostCookieName(port)}=${alias}; HttpOnly; SameSite=Strict; Path=/${secure}`,
			},
		});
	};

	const servePerson = async (
		req: Request,
		srv: Server<RelayedSocket>,
		port: number,
	): Promise<Response | undefined> => {
		const peer = srv.requestIP(req);
		const { url, address, headers } = forwardedRequest(req, peer?.address, behindProxy);
		const signingIn = url.pathname === GATEWAY_HOST_SIGN_IN_PATH;
		const refusal = guard(headers, !signingIn && (isUpgrade(req) || isWrite(req)));
		if (refusal) return refusalResponse(refusal);
		if (signingIn) return signIn(req, url, port);
		if (url.pathname.startsWith(GATEWAY_ROUTE)) return text("not found", 404);
		const owner = ports.personAt(port);
		const alias = sessions.aliasAt(cookieValue(req, hostCookieName(port)), port);
		const toGateway = (): Response =>
			redirect(
				`${gatewayOrigin(url)}${GATEWAY_ROUTE}${
					owner === undefined
						? ""
						: `?${new URLSearchParams({
								[GATEWAY_HOST_PORT_PARAM]: String(port),
								[GATEWAY_NEXT_PARAM]: `${url.pathname}${url.search}`,
							})}`
				}`,
			);
		if (owner === undefined || alias === null || !hosts.allowed(owner)) {
			if (owner !== undefined && hosts.allowed(owner) && !isWrite(req) && !isUpgrade(req)) {
				const host = viewTokenOf(url.pathname) ? hosts.running(owner) : undefined;
				if (host) return viewThroughToken(req, url, host);
			}
			if (url.pathname === WHOAMI_PATH && !isWrite(req)) {
				return accessRoutes.serve(req, url, { principal: ANONYMOUS, address, cookies: null });
			}
			return navigates(req) ? toGateway() : text("unauthorized", 401);
		}
		const visitor = alias.personId;
		const joining = url.pathname.startsWith(ACCESS_ROUTE) && !isUpgrade(req);
		if (visitor !== owner && !joining) {
			const { granted, invited } = await hosts.guestOf(owner, visitor, alias.inviteId);
			const reads = !isUpgrade(req) && !isWrite(req);
			if (!granted && !(invited && reads)) {
				return navigates(req) ? toGateway() : text("This host is not shared with you.", 403);
			}
		}
		if (hosts.held(owner) && navigates(req)) return toGateway();
		return proxied(req, url, srv, owner, alias);
	};

	const personListeners = new Map<number, ReturnType<typeof certifiedServer>>();
	const servePort = (port: number): void => {
		if (personListeners.has(port)) return;
		personListeners.set(
			port,
			certifiedServer<RelayedSocket>({
				port,
				hostname,
				certificates: tls?.certificates ?? null,
				fetch: (req, srv) => servePerson(req, srv, port),
				websocket: relay.handler,
			}),
		);
	};

	const guestPort = async (
		port: number,
		visitor: string,
		inviteId: string | undefined,
	): Promise<number | Response> => {
		const owner = ports.personAt(port);
		if (owner === undefined) return gatewayRefusal("not-found");
		if (!hosts.allowed(owner)) return gatewayRefusal("forbidden");
		const { granted, invited } = await hosts.guestOf(owner, visitor, inviteId);
		return granted || invited ? port : gatewayRefusal("forbidden");
	};

	const handoff = async (
		req: Request,
		url: URL,
		session: string | null,
		principal: Principal,
	): Promise<Response> => {
		if (req.method !== "POST") return gatewayRefusal("invalid-request");
		if (req.headers.get(ACCESS_REQUEST_HEADER.name) !== ACCESS_REQUEST_HEADER.value) {
			return gatewayRefusal("missing-header");
		}
		if (!session || principal.personId === undefined) return gatewayRefusal("forbidden");
		const asked = await handoffRequestOf(req);
		if (!asked) return gatewayRefusal("invalid-request");
		if (!hosts.allowed(principal.personId)) return gatewayRefusal("forbidden");
		let hostPort: number;
		try {
			if (asked.port === undefined || asked.port === ports.heldBy(principal.personId)) {
				if (hosts.held(principal.personId)) return gatewayRefusal("host-stopped");
				hostPort = ports.portOf(principal.personId, servePort);
			} else {
				const chosen = await guestPort(asked.port, principal.personId, asked.inviteId);
				if (chosen instanceof Response) return chosen;
				servePort(chosen);
				hostPort = chosen;
			}
		} catch (error) {
			log.warn("a person's host origin could not be served", error);
			return gatewayRefusal("host-failed");
		}
		const answer: GatewayHandoff = {
			origin: originAt(url, hostPort),
			...sessions.mint(session, hostPort, asked.inviteId),
		};
		return Response.json(answer, { headers: { "Cache-Control": "no-store" } });
	};

	const socket = prepareLocalSocket(dir);
	const listeners = await listen<RelayedSocket>({
		port,
		hostname,
		...(tls ? { tls } : {}),
		...(socket ? { socket } : {}),
		async fetch(req, srv, via) {
			if (via === "socket") {
				return serveAdminLink(req, state, publicOrigins[0] ?? `http://${LOOPBACK}:${gatewayPort}`);
			}
			const peer = srv.requestIP(req);
			const { url, address, headers } = forwardedRequest(req, peer?.address, behindProxy);
			const refusal = guard(headers, isUpgrade(req) || isWrite(req));
			if (refusal) return refusalResponse(refusal);
			if (url.pathname === "/gateway") return redirect(GATEWAY_ROUTE);
			const session = cookieValue(req, GATEWAY_COOKIES.session);
			const principal = principalFor(state, { session });
			if (url.pathname.startsWith(GATEWAY_ACCESS_ROUTE)) {
				const route = url.pathname.slice(GATEWAY_ACCESS_ROUTE.length);
				return accessRoutes.serve(req, new URL(`${ACCESS_ROUTE}${route}${url.search}`, url), {
					principal,
					address,
					cookies: GATEWAY_COOKIES,
				});
			}
			if (url.pathname.startsWith(GATEWAY_API_ROUTE)) return admin(req, url, principal);
			if (url.pathname === GATEWAY_HANDOFF_ROUTE) return handoff(req, url, session, principal);
			if (url.pathname.startsWith(GATEWAY_ROUTE)) return servePage(options.staticDir, url.pathname);
			return navigates(req) ? redirect(GATEWAY_ROUTE) : text("not found", 404);
		},
		websocket: relay.handler,
	});
	const stopPages = (): void => {
		relay.closeAll();
		for (const listener of personListeners.values()) listener.stop(true);
		listeners.stop(true);
	};
	onFailure(stopPages);
	if (mintClaimToken(state)) log.info("this gateway has no admin yet; a claim link is ready");
	gatewayPort = listeners.port ?? port;
	ports.commitRetired();
	for (const held of ports.all()) {
		try {
			servePort(held);
		} catch (error) {
			log.warn("a person's host port could not be bound", error);
		}
	}

	return {
		get port() {
			return listeners.port ?? port;
		},
		llmPort,
		fingerprint: state.identity.fingerprint,
		linkFingerprint: state.identity.linkFingerprint,
		get claimToken() {
			return liveClaimToken(state);
		},
		get spawner() {
			return spawnerSetting?.kind ?? spawner.kind;
		},
		stop() {
			stopPages();
			stopModels();
			store.flush();
		},
	};
}
