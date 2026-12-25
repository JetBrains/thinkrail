import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type BuildKind,
	bootRelay,
	dataDir,
	detectPublicIp,
	mintPairingToken,
} from "@thinkrail/server";
import { version } from "@thinkrail/shared/version";
import {
	parseRelayArgs,
	RELAY_TOKEN_USAGE,
	RELAY_USAGE,
	type RelayOptions,
	relayArgv,
} from "./args";
import { installUserService } from "./service";

const CHALLENGE_PORT = 80;

const ACME_DIRECTORY_ENV = "THINKRAIL_ACME_DIRECTORY";

/** The URL of the relay running on this data dir, for `relay-token` to print. */
interface RelayRecord {
	pid: number;
	url: string;
}

const recordPath = (): string => join(dataDir(), "relay.json");

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** Remembers the relay URL while this process serves it, and forgets it on exit. */
export function keepRelayRecord(url: string): void {
	writeFileSync(recordPath(), `${JSON.stringify({ pid: process.pid, url })}\n`);
	process.on("exit", () => {
		if (readRelayRecord()?.pid === process.pid) rmSync(recordPath(), { force: true });
	});
}

function readRelayRecord(): RelayRecord | null {
	try {
		const record = JSON.parse(readFileSync(recordPath(), "utf8")) as Partial<RelayRecord>;
		if (typeof record.pid !== "number" || typeof record.url !== "string") return null;
		return alive(record.pid) ? { pid: record.pid, url: record.url } : null;
	} catch {
		return null;
	}
}

/** How to pair a host with the relay at `url`: the token, until when it works, and the command. */
export function pairingText(url: string, token: string, expiresAt: number): string {
	const until = new Date(expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	return [
		`pairing token: ${token} (works once, until ${until})`,
		"On the host to reach through this relay, run",
		`  thinkrail serve --relay-url '${url}' --relay-token ${token}`,
		"or paste both in its Settings → People & devices → Remote access.",
	].join("\n");
}

function identifiersOf(options: RelayOptions): RelayOptions["identifiers"] {
	if (options.identifiers.length > 0) return options.identifiers;
	const detected = detectPublicIp();
	if (detected) return [{ type: "ip", value: detected }];
	throw new Error(
		"This machine has no public IP address on its interfaces: pass --ip <address> or --domain <name>.",
	);
}

/** `thinkrail relay`: returns an exit code, or null while the relay keeps running. */
export async function runRelay(
	argv: readonly string[],
	context: { readonly build: BuildKind },
): Promise<number | null> {
	let options: RelayOptions;
	let identifiers: RelayOptions["identifiers"];
	try {
		options = parseRelayArgs(argv);
		if (options.help) {
			console.log(RELAY_USAGE);
			return 0;
		}
		if (options.install) {
			const lowestPort = Math.min(options.port, CHALLENGE_PORT, options.hostPorts.first);
			return installUserService("relay", context.build, relayArgv(options), lowestPort);
		}
		identifiers = identifiersOf(options);
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		console.error(`\n${RELAY_USAGE}`);
		return 1;
	}
	const [first] = identifiers;
	if (!first) return 1;
	const acmeDirectory = process.env[ACME_DIRECTORY_ENV]?.trim();
	const relay = await bootRelay({
		port: options.port,
		hostPorts: options.hostPorts,
		host: identifiers.some((identifier) => identifier.value.includes(":")) ? "::" : "0.0.0.0",
		publicHost: first.value,
		acme: {
			identifiers,
			...(acmeDirectory ? { directoryUrl: acmeDirectory } : {}),
			...(options.service ? { waitForFirst: true } : {}),
		},
		appVersion: version,
		...(options.verbose ? { verbose: true } : {}),
	});
	keepRelayRecord(relay.url);
	console.log(`thinkrail relay → ${relay.url}`);
	console.log(`fingerprint: ${relay.fingerprint}`);
	for (const host of relay.hosts()) console.log(`host ${host.name} → ${host.browserUrl}`);
	const { token, expiresAt } = relay.mintPairingToken();
	console.log(pairingText(relay.url, token, expiresAt));
	return null;
}

/** `thinkrail relay-token`: a new pairing token for the relay of this data dir. */
export function runRelayToken(argv: readonly string[]): number {
	if (argv.includes("-h") || argv.includes("--help")) {
		console.log(RELAY_TOKEN_USAGE);
		return 0;
	}
	if (argv.length > 0) {
		console.error(`Unknown option: ${argv[0]}\n\n${RELAY_TOKEN_USAGE}`);
		return 1;
	}
	const { token, expiresAt } = mintPairingToken();
	const record = readRelayRecord();
	if (record) {
		console.log(pairingText(record.url, token, expiresAt));
		return 0;
	}
	console.log(`pairing token: ${token}`);
	console.log("No relay runs on this data dir now; the token works once it does, for an hour.");
	return 0;
}
