import { join, normalize } from "node:path";
import {
	ACCESS_ROUTE,
	GATEWAY_ACCESS_ROUTE,
	GATEWAY_API_ROUTE,
	GATEWAY_LLM_ROUTE,
	GATEWAY_ROUTE,
} from "@thinkrail/contracts";
import type { Server } from "bun";
import {
	ALLOWED_HOSTS_ENV,
	allowedHostsFromEnv,
	cookieValue,
	createAccessRoutes,
	createRequestGuard,
	forwardedRequest,
	type HostTls,
	listen,
	refusalResponse,
} from "../host";
import { logger } from "../log";
import { createPeopleState, liveClaimToken, mintClaimToken, principalFor } from "../people";
import { dataDir } from "../persistence";
import type { HostSpawner } from "../spawner";
import {
	type CertificateIdentifier,
	createAcmeClient,
	createCertificateManager,
	createTlsStore,
	LETS_ENCRYPT_DIRECTORY,
} from "../tls";
import { createAdminApi } from "./admin";
import { PersonHosts } from "./hosts";
import { createModelProxy } from "./modelProxy";
import { GATEWAY_COOKIES, proxyHttp, type RelayedSocket, SocketRelay } from "./proxy";
import { GatewayStore } from "./store";

const log = logger("gateway");
const PAGE = "gateway.html";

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
	/** The built web app; the admin surface is its `gateway/` entry. */
	readonly staticDir?: string;
	/** Each person's host data directory, by OS user: under their home by default. */
	readonly personDataDir?: (osUser: string) => string;
}

export interface RunningGateway {
	readonly port: number;
	readonly llmPort: number;
	readonly fingerprint: string;
	/** What claim and invite links carry as `fp`, so a browser checks it reached this gateway. */
	readonly linkFingerprint: string;
	/** The claim token while nobody administers the gateway yet, for the launcher's claim link. */
	readonly claimToken: { readonly token: string; readonly expiresAt: number } | null;
	stop(): void;
}

async function servePage(staticDir: string | undefined, pathname: string): Promise<Response> {
	if (!staticDir) return new Response("not found", { status: 404 });
	const root = join(staticDir, "gateway");
	const safe = normalize(pathname.slice(GATEWAY_ROUTE.length)).replace(/^(\.\.(\/|\\|$))+/, "");
	const file = Bun.file(join(root, safe || PAGE));
	if (safe && (await file.exists())) return new Response(file);
	const page = Bun.file(join(root, PAGE));
	return (await page.exists())
		? new Response(page, { headers: { "Cache-Control": "no-cache" } })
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

const redirect = (location: string): Response =>
	new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store" } });

/** The team server: its own people, one host per person through the spawner, routing, and the model proxy. */
export async function createGateway(options: GatewayOptions): Promise<RunningGateway> {
	const { port, hostname, spawner, behindProxy = false, publicUrls = [] } = options;
	const dir = options.dir ?? join(dataDir(), "gateway");
	const tls = options.tls ?? (options.acme ? acmeTls(options.acme, dir) : undefined);
	const state = createPeopleState(join(dir, "access"), { env: {} });
	const people = () => state;
	const store = new GatewayStore(dir);
	const publicNames = publicUrls.map((url) => new URL(url).hostname);
	const passedHosts = [...allowedHostsFromEnv(), ...publicNames];
	let llmPort = options.llmPort;
	const hosts = new PersonHosts({
		spawner,
		store,
		people,
		dataDirFor: options.personDataDir ?? ((osUser) => `/home/${osUser}/.thinkrail`),
		env: passedHosts.length > 0 ? { [ALLOWED_HOSTS_ENV]: passedHosts.join(",") } : {},
		modelOrigin: () => `http://127.0.0.1:${llmPort}`,
	});
	const relay = new SocketRelay();
	const accessRoutes = createAccessRoutes({
		onChanged: () => {},
		publicUrls: () => publicUrls,
		state: people,
	});
	const admin = createAdminApi({
		people,
		store,
		hosts,
		publicUrls,
		onRemoved: (personId) => relay.closeFor(personId),
	});
	const modelProxy = createModelProxy({ store, people });
	const guard = createRequestGuard({ bindHost: hostname, allowedHosts: passedHosts });
	if (mintClaimToken(state)) log.info("this gateway has no admin yet; a claim link is ready");

	const llm = Bun.serve({
		port: llmPort,
		hostname: "127.0.0.1",
		idleTimeout: 0,
		fetch(req) {
			const url = new URL(req.url);
			return url.pathname.startsWith(GATEWAY_LLM_ROUTE)
				? modelProxy(req, url)
				: new Response("not found", { status: 404 });
		},
	});
	llmPort = llm.port ?? llmPort;

	const proxied = async (
		req: Request,
		url: URL,
		srv: Server<RelayedSocket>,
		personId: string,
	): Promise<Response | undefined> => {
		for (let attempt = 0; ; attempt += 1) {
			let host: Awaited<ReturnType<PersonHosts["reach"]>>;
			try {
				host = await hosts.reach(personId);
			} catch {
				return new Response("Your ThinkRail host could not be started. Ask your admin.", {
					status: 503,
				});
			}
			if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
				return srv.upgrade(req, { data: relay.data(req, url, host, personId) })
					? undefined
					: new Response("ws upgrade failed", { status: 400 });
			}
			try {
				return await proxyHttp(req, url, host, personId);
			} catch (error) {
				hosts.forget(personId);
				if (attempt > 0 || req.body !== null || req.signal.aborted) {
					log.warn("a person's host did not answer on its socket", error);
					return new Response("Your ThinkRail host is not answering.", { status: 502 });
				}
			}
		}
	};

	const listeners = await listen<RelayedSocket>({
		port,
		hostname,
		...(tls ? { tls } : {}),
		async fetch(req, srv) {
			const peer = srv.requestIP(req);
			const { url, address, headers } = forwardedRequest(req, peer?.address, behindProxy);
			const write = req.method !== "GET" && req.method !== "HEAD";
			const upgrade = req.headers.get("upgrade")?.toLowerCase() === "websocket";
			const own = url.pathname.startsWith(GATEWAY_ROUTE);
			const refusal = guard(
				headers,
				upgrade || (write && (own || url.pathname.startsWith(ACCESS_ROUTE))),
			);
			if (refusal) return refusalResponse(refusal);
			if (url.pathname === "/gateway") return redirect(GATEWAY_ROUTE);
			if (url.pathname.startsWith(GATEWAY_LLM_ROUTE)) {
				return new Response("not found", { status: 404 });
			}
			const principal = principalFor(state, { session: cookieValue(req, GATEWAY_COOKIES.session) });
			const from = { principal, address, cookies: GATEWAY_COOKIES };
			if (url.pathname.startsWith(GATEWAY_ACCESS_ROUTE)) {
				const route = url.pathname.slice(GATEWAY_ACCESS_ROUTE.length);
				return accessRoutes.serve(req, new URL(`${ACCESS_ROUTE}${route}${url.search}`, url), from);
			}
			if (url.pathname.startsWith(GATEWAY_API_ROUTE)) return admin(req, url, principal);
			if (own) return servePage(options.staticDir, url.pathname);
			if (principal.personId === undefined) {
				if (url.pathname.startsWith(ACCESS_ROUTE)) return accessRoutes.serve(req, url, from);
				return navigates(req)
					? redirect(GATEWAY_ROUTE)
					: new Response("unauthorized", { status: 401 });
			}
			return proxied(req, url, srv, principal.personId);
		},
		websocket: relay.handler,
	});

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
		stop() {
			relay.closeAll();
			listeners.stop(true);
			llm.stop(true);
			store.flush();
		},
	};
}
