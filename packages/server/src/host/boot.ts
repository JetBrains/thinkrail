import {
	ACCESS_LINK_DEVICE_KEY,
	ACCESS_LINK_FINGERPRINT_KEY,
	ACCESS_LINK_TOKEN_KEY,
	type AccessOwnerLink,
	CLAIM_PATH,
	JOIN_PATH,
	OWNER_TOKEN_PARAM,
} from "@thinkrail/contracts";
import { findFreePort } from "@thinkrail/shared/freePort";
import { resolveShellEnv } from "@thinkrail/shared/shellEnv";
import { reportError } from "../analytics";
import { applyHostEnvironment } from "../environment";
import { initLogging, logger } from "../log";
import { readGatewayLink } from "../people";
import { type PortRange, type RunningRelay, relayDir, startRelay } from "../relay";
import {
	type CertificateIdentifier,
	type CertificateManager,
	createAcmeClient,
	createCertificateManager,
	createTlsStore,
	LETS_ENCRYPT_DIRECTORY,
} from "../tls";
import { installCrashLog } from "./crashLog";
import { initializeHostRuntime } from "./hostRuntime";
import { certifiedServer, challengeServer } from "./listeners";
import {
	type CreateServerOptions,
	createServer,
	type HostRelayOptions,
	type RunningServer,
} from "./server";

interface AcmeOptions {
	readonly identifiers: readonly CertificateIdentifier[];
	readonly directoryUrl?: string;
	/** Wait for a first certificate instead of failing the start: for a service, which is started again whenever it ends. */
	readonly waitForFirst?: boolean;
}

export interface BootHostOptions {
	port: number;
	host: string;
	portMode: "exact" | "free";
	staticDir?: string;
	projectPath?: string;
	appVersion?: string;
	analytics?: CreateServerOptions["analytics"];
	hostUpdate?: CreateServerOptions["hostUpdate"];
	verbose?: boolean;
	resolveShellEnv?: boolean;
	/** Serve https on `port` with a Let's Encrypt certificate for these identifiers (`serve --public`). */
	acme?: AcmeOptions;
	behindProxy?: boolean;
	socket?: string;
	publicUrls?: readonly string[];
	/** Also serve the relay role (`serve --relay`). */
	relay?: HostRelayOptions;
	/** Keep a link to this relay (`serve --relay-url`). */
	relayLink?: CreateServerOptions["relayLink"];
	push?: CreateServerOptions["push"];
	/** A gateway-spawned host (`serve --gateway-secret-file`): the file naming its person and gateway key. */
	gatewaySecretFile?: string;
}

const log = logger("host");
const ACME_CHALLENGE_PORT = 80;

export interface BootedHost {
	readonly server: RunningServer;
	readonly port: number;
	readonly requested: number;
	/** The owner token at boot; the launcher opens its own client with it (`?owner=`). */
	readonly ownerToken: string;
}

function attachProcessSignals(server: RunningServer): RunningServer {
	let signalExit = false;
	const detachSignals = () => {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
	};
	const stop = (): void => {
		detachSignals();
		server.stop();
	};
	const shutdown = (): Promise<void> => {
		detachSignals();
		return server.shutdown();
	};
	const onSignal = (): void => {
		if (signalExit) return;
		signalExit = true;
		void shutdown().finally(() => process.exit(0));
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	return {
		get port() {
			return server.port;
		},
		get ownerToken() {
			return server.ownerToken;
		},
		get fingerprint() {
			return server.fingerprint;
		},
		get linkFingerprint() {
			return server.linkFingerprint;
		},
		get claimToken() {
			return server.claimToken;
		},
		relay: server.relay,
		relayLink: () => server.relayLink(),
		onRelayLink: (listener) => server.onRelayLink(listener),
		startAttributionClaim: () => server.startAttributionClaim(),
		stop,
		shutdown,
	};
}

export async function bootHost(options: BootHostOptions): Promise<BootedHost> {
	const shellEnv = options.resolveShellEnv ? resolveShellEnv() : undefined;
	await initLogging({
		...(options.verbose ? { level: "debug" as const } : {}),
		...(options.appVersion ? { appVersion: options.appVersion } : {}),
	});
	installCrashLog(options.appVersion);
	await shellEnv;
	applyHostEnvironment();
	await initializeHostRuntime();

	const gateway = options.gatewaySecretFile ? readGatewayLink(options.gatewaySecretFile) : null;
	const requested = options.port;
	const port =
		options.portMode === "free" ? await findFreePort(requested, options.host) : requested;
	const running = await createServer({
		port,
		host: options.host,
		...(options.staticDir ? { staticDir: options.staticDir } : {}),
		...(options.projectPath ? { projectPath: options.projectPath } : {}),
		...(options.appVersion ? { appVersion: options.appVersion } : {}),
		...(options.analytics ? { analytics: options.analytics } : {}),
		...(options.hostUpdate ? { hostUpdate: options.hostUpdate } : {}),
		...(options.acme ? { tls: publicTls(options.acme) } : {}),
		...(options.behindProxy ? { behindProxy: true } : {}),
		...(options.socket ? { socket: options.socket } : {}),
		...(options.publicUrls ? { publicUrls: options.publicUrls } : {}),
		...(options.relay ? { relay: options.relay } : {}),
		...(options.relayLink ? { relayLink: options.relayLink } : {}),
		...(options.push ? { push: options.push } : {}),
		...(gateway ? { gateway } : {}),
	});
	const server = attachProcessSignals(running);
	log.info(`listening on port ${server.port}`);
	return { server, port: server.port, requested, ownerToken: server.ownerToken };
}

/** The URL a launcher opens its own client at: it signs the page in as the owner, then drops the token. */
export function ownerUrl(origin: string, ownerToken: string): string {
	return `${origin}/?${OWNER_TOKEN_PARAM}=${encodeURIComponent(ownerToken)}`;
}

/** The link that claims a host without an owner: the token and the host's key fingerprint ride the fragment. */
export function claimUrl(origin: string, claimToken: string, linkFingerprint: string): string {
	const fragment = new URLSearchParams({
		[ACCESS_LINK_TOKEN_KEY]: claimToken,
		[ACCESS_LINK_FINGERPRINT_KEY]: linkFingerprint,
	});
	return `${origin}${CLAIM_PATH}#${fragment}`;
}

/** The link that makes a device the owner's: it claims a host without an owner, else adds a device for them. */
export function ownerLinkUrl(origin: string, link: AccessOwnerLink): string {
	if (link.kind === "claim") return claimUrl(origin, link.token, link.linkFingerprint);
	const fragment = new URLSearchParams({
		[ACCESS_LINK_TOKEN_KEY]: link.token,
		[ACCESS_LINK_FINGERPRINT_KEY]: link.linkFingerprint,
		[ACCESS_LINK_DEVICE_KEY]: "1",
	});
	return `${origin}${JOIN_PATH}#${fragment}`;
}

export interface BootRelayOptions {
	/** The link and client endpoints' port (443). */
	port: number;
	/** One port per paired host, for its browsers. */
	hostPorts: PortRange;
	/** The bind address. */
	host: string;
	/** The IP address or domain hosts and browsers reach the relay at. */
	publicHost: string;
	/** A Let's Encrypt certificate for these identifiers; without, plain http (development only). */
	acme?: AcmeOptions;
	appVersion?: string;
	verbose?: boolean;
}

/** `thinkrail relay`: the relay role alone, with no host, stopped by SIGINT / SIGTERM. */
export async function bootRelay(options: BootRelayOptions): Promise<RunningRelay> {
	await initLogging({
		...(options.verbose ? { level: "debug" as const } : {}),
		...(options.appVersion ? { appVersion: options.appVersion } : {}),
	});
	installCrashLog(options.appVersion);
	let certificates: CertificateManager | null = null;
	let challenges: ReturnType<typeof challengeServer> | null = null;
	if (options.acme) {
		const tls = publicTls(options.acme);
		const manager = tls.certificates;
		challenges = challengeServer(manager, {
			port: ACME_CHALLENGE_PORT,
			hostname: options.host,
			httpsPort: () => options.port,
		});
		try {
			if (!(await manager.start())) throw new Error("No certificate to serve.");
		} catch (error) {
			manager.stop();
			challenges.stop(true);
			throw error;
		}
		certificates = manager;
	}
	let relay: RunningRelay;
	try {
		relay = await startRelay({
			dir: relayDir(),
			publicHost: options.publicHost,
			port: options.port,
			hostPorts: options.hostPorts,
			secure: certificates !== null,
			listen: (port, handlers) => {
				const listener = certifiedServer({
					port,
					hostname: options.host,
					certificates,
					...handlers,
				});
				return { port: listener.port ?? port, stop: listener.stop };
			},
		});
	} catch (error) {
		certificates?.stop();
		challenges?.stop(true);
		throw error;
	}
	const stop = (): void => {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		relay.stop();
		certificates?.stop();
		challenges?.stop(true);
	};
	const onSignal = (): void => {
		stop();
		process.exit(0);
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	log.info(`relay listening on port ${relay.port}`);
	return {
		get url() {
			return relay.url;
		},
		fingerprint: relay.fingerprint,
		get port() {
			return relay.port;
		},
		mintPairingToken: () => relay.mintPairingToken(),
		hosts: () => relay.hosts(),
		stop,
	};
}

function publicTls(acme: AcmeOptions): NonNullable<CreateServerOptions["tls"]> {
	const store = createTlsStore();
	return {
		certificates: createCertificateManager({
			identifiers: acme.identifiers,
			directoryUrl: acme.directoryUrl ?? LETS_ENCRYPT_DIRECTORY,
			store,
			acme: createAcmeClient({ accountKey: store.accountKey() }),
			...(acme.waitForFirst ? { waitForFirst: true } : {}),
		}),
		httpPort: ACME_CHALLENGE_PORT,
	};
}

export function reportDesktopError(error: unknown, scope: string): void {
	reportError(error, { source: "desktop", handled: true, scope });
}
