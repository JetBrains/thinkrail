import { isAbsolute, resolve } from "node:path";
import {
	type BootedHost,
	type BootHostOptions,
	type BuildKind,
	bootHost,
	claimUrl,
	dataDir,
	detectPublicIp,
} from "@thinkrail/server";
import { printStartupMark } from "@thinkrail/shared/startupMark";
import { channel, posthogProjectKey, version } from "@thinkrail/shared/version";
import {
	HTTPS_PORT,
	parseServeArgs,
	publicUrlsOf,
	SERVE_USAGE,
	type ServeIdentifier,
	type ServeOptions,
	serveArgv,
} from "./args";
import { BINARY_SOURCE_MAP_BASE } from "./binarySourceMap";
import { claimLinkText, removeServeRecord, writeServeRecord } from "./claimLink";
import { keepRelayRecord, pairingText } from "./relay";
import { installService, SERVICE_ENV_KEYS, serviceDefinition } from "./service";

const ACME_DIRECTORY_ENV = "THINKRAIL_ACME_DIRECTORY";
const CHALLENGE_PORT = 80;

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
		const ipv6 = identifiers.some((identifier) => identifier.value.includes(":"));
		return {
			hostname: ipv6 ? "::" : "0.0.0.0",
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

function install(options: ServeOptions, socket: string | undefined, build: BuildKind): number {
	const program = build === "binary" ? [process.execPath] : [process.execPath, Bun.main];
	const env: Record<string, string> = {};
	for (const key of SERVICE_ENV_KEYS) {
		const value = process.env[key];
		if (value?.trim()) env[key] = key === "THINKRAIL_DATA_DIR" ? dataDir() : value;
	}
	const definition = serviceDefinition({
		platform: process.platform,
		home: process.env.HOME ?? "",
		xdgConfigHome: process.env.XDG_CONFIG_HOME,
		uid: process.getuid?.() ?? 0,
		user: process.env.USER ?? "$USER",
		command: [...program, ...serveArgv(options, socket)],
		env,
		lowestPort: options.mode === "public" ? Math.min(options.port, CHALLENGE_PORT) : options.port,
	});
	if (!definition) {
		console.error("--install supports Linux (systemd) and macOS (launchd).");
		return 1;
	}
	return installService(definition);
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
		...(context.hostUpdate ? { hostUpdate: context.hostUpdate } : {}),
		...(options.mode === "public"
			? {
					acme: {
						identifiers: plan.identifiers,
						...(acmeDirectory ? { directoryUrl: acmeDirectory } : {}),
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
			: "This host has an owner; invite people from Settings → People & devices.",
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

/** Tells the terminal when the link to this host's relay opens or is refused, with a claim link through it. */
function reportRelayLink(server: BootedHost["server"]): void {
	let reported: string | undefined;
	const report = (link: ReturnType<typeof server.relayLink>): void => {
		if (!link || link.status === reported) return;
		if (link.status === "connected" && link.browserUrl) {
			reported = link.status;
			console.log(`through the relay → ${link.browserUrl}`);
			if (link.clientUrl) console.log(`installed clients → ${link.clientUrl}`);
			const claim = server.claimToken;
			if (claim) {
				void claimLinkText(
					claimUrl(link.browserUrl, claim.token, server.linkFingerprint),
					claim.expiresAt,
				).then((text) => console.log(text));
			}
		} else if (link.status === "refused") {
			reported = link.status;
			console.error(
				"The relay refused this host: pass a fresh --relay-token (`thinkrail relay-token` on the relay).",
			);
		} else if (link.status === "mismatch") {
			reported = link.status;
			console.error("The relay is not the one its URL names: check the --relay-url.");
		}
	};
	report(server.relayLink());
	server.onRelayLink(report);
}
