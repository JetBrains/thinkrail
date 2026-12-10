import { ACCESS_LINK_TOKEN_KEY, CLAIM_PATH, OWNER_TOKEN_PARAM } from "@thinkrail/contracts";
import { findFreePort } from "@thinkrail/shared/freePort";
import { resolveShellEnv } from "@thinkrail/shared/shellEnv";
import { reportError } from "../analytics";
import { applyHostEnvironment } from "../environment";
import { initLogging, logger } from "../log";
import {
	type CertificateIdentifier,
	createAcmeClient,
	createCertificateManager,
	createTlsStore,
	LETS_ENCRYPT_DIRECTORY,
} from "../tls";
import { installCrashLog } from "./crashLog";
import { initializeHostRuntime } from "./hostRuntime";
import { type CreateServerOptions, createServer, type RunningServer } from "./server";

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
	acme?: { identifiers: readonly CertificateIdentifier[]; directoryUrl?: string };
	behindProxy?: boolean;
	socket?: string;
	publicUrls?: readonly string[];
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
		get claimToken() {
			return server.claimToken;
		},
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
	});
	const server = attachProcessSignals(running);
	log.info(`listening on port ${server.port}`);
	return { server, port: server.port, requested, ownerToken: server.ownerToken };
}

/** The URL a launcher opens its own client at: it signs the page in as the owner, then drops the token. */
export function ownerUrl(origin: string, ownerToken: string): string {
	return `${origin}/?${OWNER_TOKEN_PARAM}=${encodeURIComponent(ownerToken)}`;
}

/** The link that claims a host without an owner: the token rides the fragment, which never reaches a server. */
export function claimUrl(origin: string, claimToken: string): string {
	return `${origin}${CLAIM_PATH}#${new URLSearchParams({ [ACCESS_LINK_TOKEN_KEY]: claimToken })}`;
}

function publicTls(
	acme: NonNullable<BootHostOptions["acme"]>,
): NonNullable<CreateServerOptions["tls"]> {
	const store = createTlsStore();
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

export function reportDesktopError(error: unknown, scope: string): void {
	reportError(error, { source: "desktop", handled: true, scope });
}
