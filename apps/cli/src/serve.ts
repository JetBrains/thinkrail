import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";
import { isAbsolute, resolve } from "node:path";
import {
	type BootedHost,
	type BootHostOptions,
	type BuildKind,
	bootHost,
	claimUrl,
	detectPublicIp,
} from "@thinkrail/server";
import { printStartupMark } from "@thinkrail/shared/startupMark";
import { channel, posthogProjectKey, version } from "@thinkrail/shared/version";
import {
	CHALLENGE_PORT,
	HTTPS_PORT,
	parseServeArgs,
	publicUrlsOf,
	SERVE_USAGE,
	type ServeIdentifier,
	type ServeOptions,
	serveArgv,
} from "./args";
import { BINARY_SOURCE_MAP_BASE } from "./binarySourceMap";
import { publicBindAddress } from "./bindAddress";
import { claimLinkText, removeServeRecord, writeServeRecord } from "./claimLink";
import { keepRelayRecord, pairingText } from "./relay";
import { relayReporter } from "./relayReport";
import { installUserService, restartAfterUpdate } from "./service";

const ACME_DIRECTORY_ENV = "THINKRAIL_ACME_DIRECTORY";

export interface ServeContext {
	build: BuildKind;
	staticDir: string;
	hostUpdate: BootHostOptions["hostUpdate"];
}

/** Where `serve` listens and what it advertises, from its options and the detected public address. */
export interface ServePlan {
	hostname: string;
	identifiers: ServeIdentifier[];
	publicUrls: string[];
	/** The origin a process on this machine reaches the host at. */
	localUrl: string;
}

export function servePlan(
	options: Pick<ServeOptions, "mode" | "port" | "identifiers">,
	detected: string | null,
	interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): ServePlan {
	if (options.mode === "public") {
		const identifiers = options.identifiers.length
			? options.identifiers
			: detected
				? [{ type: "ip" as const, value: detected }]
				: [];
		if (identifiers.length === 0) {
			throw new Error(
				"This machine has no public IP address on its interfaces (it may be behind NAT): pass --ip <address> or --domain <name>.",
			);
		}
		return {
			hostname: publicBindAddress(identifiers, interfaces),
			identifiers,
			publicUrls: publicUrlsOf(identifiers, options.port),
			localUrl: `https://127.0.0.1:${options.port}`,
		};
	}
	return {
		hostname: "127.0.0.1",
		identifiers: [],
		publicUrls: options.mode === "proxy" ? publicUrlsOf(options.identifiers, HTTPS_PORT) : [],
		localUrl: `http://127.0.0.1:${options.port}`,
	};
}

const lowestPortOf = ({ mode, port }: ServeOptions): number =>
	mode === "public" ? Math.min(port, CHALLENGE_PORT) : port;

function install(options: ServeOptions, socket: string | undefined, build: BuildKind): number {
	return installUserService("serve", build, serveArgv(options, socket), lowestPortOf(options));
}

/** `thinkrail serve`: returns an exit code, or null while the host keeps running. */
export async function runServe(
	argv: readonly string[],
	context: ServeContext,
): Promise<number | null> {
	let options: ServeOptions;
	let plan: ServePlan;
	try {
		options = parseServeArgs(argv);
		if (options.help) {
			console.log(SERVE_USAGE);
			return 0;
		}
		plan = servePlan(options, options.mode === "public" ? detectPublicIp() : null);
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		console.error(`\n${SERVE_USAGE}`);
		return 1;
	}
	const absolute = (path: string | undefined): string | undefined =>
		path === undefined || isAbsolute(path) ? path : resolve(process.cwd(), path);
	const socket = absolute(options.socket);
	const gatewaySecretFile = absolute(options.gatewaySecretFile);
	if (options.install) {
		return install(
			{ ...options, ...(gatewaySecretFile ? { gatewaySecretFile } : {}) },
			socket,
			context.build,
		);
	}

	const restart = restartAfterUpdate(options.service, lowestPortOf(options));
	const acmeDirectory = process.env[ACME_DIRECTORY_ENV]?.trim();
	const { server } = await bootHost({
		port: options.port,
		host: plan.hostname,
		portMode: "exact",
		resolveShellEnv: true,
		staticDir: context.staticDir,
		appVersion: version,
		...(options.verbose ? { verbose: true } : {}),
		analytics: {
			posthogApiKey: posthogProjectKey,
			channel,
			build: context.build,
			...(context.build === "binary" ? { remapBase: BINARY_SOURCE_MAP_BASE } : {}),
			mute: options.noAnalytics,
		},
		...(context.hostUpdate
			? { hostUpdate: { ...context.hostUpdate, ...(restart ? { restart } : {}) } }
			: {}),
		...(options.mode === "public"
			? {
					acme: {
						identifiers: plan.identifiers,
						...(acmeDirectory ? { directoryUrl: acmeDirectory } : {}),
						...(options.service ? { waitForFirst: true } : {}),
					},
				}
			: {}),
		...(options.mode === "proxy" ? { behindProxy: true } : {}),
		...(socket ? { socket } : {}),
		...(gatewaySecretFile ? { gatewaySecretFile } : {}),
		publicUrls: plan.publicUrls,
		...(options.relay
			? {
					relay: {
						publicHost: plan.identifiers[0]?.value ?? "",
						port: options.relay.port,
						hostPorts: options.relay.hostPorts,
					},
				}
			: {}),
		...(options.relayUrl
			? {
					relayLink: {
						url: options.relayUrl,
						...(options.relayToken ? { token: options.relayToken } : {}),
					},
				}
			: {}),
	});

	const localUrl =
		options.port === 0 ? plan.localUrl.replace(/:0$/, `:${server.port}`) : plan.localUrl;
	writeServeRecord({
		pid: process.pid,
		url: localUrl,
		...(plan.identifiers[0] ? { serverName: plan.identifiers[0].value } : {}),
	});
	process.on("exit", () => removeServeRecord(process.pid));

	const origin = plan.publicUrls[0] ?? localUrl;
	printStartupMark({ status: "host ready", endpoint: origin });
	console.log(`thinkrail serve → ${origin}`);
	console.log(`fingerprint: ${server.fingerprint}`);
	for (const url of plan.publicUrls) console.log(`public URL: ${url}`);
	if (socket) console.log(`socket: ${socket}`);
	const claim = server.claimToken;
	console.log(
		claim
			? await claimLinkText(claimUrl(origin, claim.token, server.linkFingerprint), claim.expiresAt)
			: "This host has an owner. Invite people from Settings → People & devices; `thinkrail claim-link` prints a link that adds one more device for the owner.",
	);
	if (server.relay) {
		keepRelayRecord(server.relay.url);
		console.log(`relay → ${server.relay.url}`);
		console.log(`relay fingerprint: ${server.relay.fingerprint}`);
		const { token, expiresAt } = server.relay.mintPairingToken();
		console.log(pairingText(server.relay.url, token, expiresAt));
	}
	reportRelayLink(server);
	return null;
}

/** Keeps the terminal informed about the link to this host's relay. */
function reportRelayLink(server: BootedHost["server"]): void {
	const report = relayReporter({
		log: (line) => console.log(line),
		error: (line) => console.error(line),
		claimText: async (origin) => {
			const claim = server.claimToken;
			return claim
				? claimLinkText(claimUrl(origin, claim.token, server.linkFingerprint), claim.expiresAt)
				: null;
		},
	});
	report(server.relayLink());
	server.onRelayLink(report);
}
