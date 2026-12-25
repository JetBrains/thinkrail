import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { ProcessTerminal, type Terminal } from "@earendil-works/pi-tui";
import { openHostLink } from "@thinkrail/channel/link";
import { type AccessWhoami, normalizeAccessName, PROTOCOL_VERSION } from "@thinkrail/contracts";
import { dataDir, storedOwnerToken } from "@thinkrail/server";
import { version } from "@thinkrail/shared/version";
import { DEFAULT_PORT } from "../args";
import { ownerRequest, runningServe, type ServeRecord } from "../claimLink";
import { ATTACH_USAGE, type AttachOptions, parseAttachArgs } from "./args";
import { cleanLine } from "./clean";
import { LIVENESS, linkConnect, localConnect, refuseOtherRelease } from "./connect";
import { createAttachController } from "./controller";
import { linkNames, pairWithLink } from "./pair";
import { findHost, loadDevice, type PairedHostRecord, readHosts, saveHost } from "./store";
import { startAttachTui } from "./tui";
import { createWireClient, type WireConnect } from "./wire";

export interface AttachIo {
	/** The terminal the client draws in; the process's own by default. */
	readonly terminal?: Terminal;
	readonly log?: (line: string) => void;
	readonly error?: (line: string) => void;
	/** Whether to attach after pairing; by default when stdin and stdout are terminals. */
	readonly interactive?: boolean;
}

interface Target {
	readonly host: string;
	readonly connect: WireConnect;
	close(): void;
}

const RELEASE = { version, protocolVersion: PROTOCOL_VERSION };

const attachDir = (): string => join(dataDir(), "attach");

function localHost(url: string | undefined): Pick<ServeRecord, "url" | "serverName"> {
	return url ? { url } : (runningServe() ?? { url: `http://127.0.0.1:${DEFAULT_PORT}` });
}

async function localTarget(options: AttachOptions): Promise<Target> {
	const ownerToken = storedOwnerToken();
	if (!ownerToken) throw new Error(`No ThinkRail host has run with the data dir ${dataDir()}.`);
	const { url: origin, serverName } = localHost(options.url);
	let who: AccessWhoami;
	try {
		const response = await fetch(`${origin}/access/whoami`, {
			headers: { Authorization: `Bearer ${ownerToken}` },
			...ownerRequest(serverName),
		});
		who = (await response.json()) as AccessWhoami;
	} catch {
		throw new Error(`No ThinkRail host answers at ${origin}; start one, or pass --url.`);
	}
	if (who.principal?.kind !== "owner") {
		throw new Error(`The host at ${origin} does not use the data dir ${dataDir()}.`);
	}
	return {
		host: who.hostName,
		connect: localConnect(origin, ownerToken, serverName ? { serverName } : {}),
		close: () => {},
	};
}

async function pairedRecord(
	options: AttachOptions,
	io: { log(line: string): void },
): Promise<PairedHostRecord> {
	const dir = attachDir();
	if (!options.pair) {
		const hosts = readHosts(dir);
		const found = findHost(hosts, options.host ?? "");
		if (found) return found;
		const known = hosts.map((host) => host.name).join(", ");
		throw new Error(
			`No paired host is called ${options.host}${known ? ` (paired: ${known})` : ""}. Pair with \`thinkrail attach --pair <link>\`.`,
		);
	}
	const link = options.pair;
	const { deviceKey } = await loadDevice(dir);
	const paired = await pairWithLink({
		link,
		deviceKey,
		names: linkNames(link, options, {
			deviceName: normalizeAccessName(`CLI on ${hostname()}`) ?? "ThinkRail CLI",
			personName: normalizeAccessName(userInfo().username) ?? "Me",
		}),
		onPending: ({ code }) =>
			io.log(
				`Waiting for the owner to approve this device: check that their screen shows ${code}.`,
			),
	});
	const record = saveHost(dir, paired, Date.now());
	io.log(`Paired with ${paired.hostName} as "${record.name}" (fingerprint ${paired.fingerprint}).`);
	return record;
}

async function pairedTarget(record: PairedHostRecord): Promise<Target> {
	const { channelKeys } = await loadDevice(attachDir());
	const link = openHostLink({
		route: record.origin,
		pins: record.pins,
		deviceKeys: channelKeys,
		release: RELEASE,
		...LIVENESS,
	});
	return { host: record.hostName, connect: linkConnect(link), close: () => link.close() };
}

/** `thinkrail attach`: pair if asked, then drive the host's chats from this terminal. */
export async function runAttach(argv: readonly string[], io: AttachIo = {}): Promise<number> {
	const print = io.log ?? ((line) => console.log(line));
	const printError = io.error ?? ((line) => console.error(line));
	const out = {
		log: (line: string) => print(cleanLine(line)),
		error: (line: string) => printError(cleanLine(line)),
		interactive: io.interactive ?? (process.stdin.isTTY === true && process.stdout.isTTY === true),
	};
	let options: AttachOptions;
	try {
		options = parseAttachArgs(argv);
	} catch (error) {
		out.error(error instanceof Error ? error.message : String(error));
		printError(`\n${ATTACH_USAGE}`);
		return 1;
	}
	if (options.help) {
		print(ATTACH_USAGE);
		return 0;
	}
	let target: Target;
	try {
		if (options.pair || options.host) {
			const record = await pairedRecord(options, out);
			if (!out.interactive) {
				if (!options.pair) out.error("`thinkrail attach` needs a terminal.");
				else out.log(`Attach with \`thinkrail attach ${record.name}\`.`);
				return options.pair ? 0 : 1;
			}
			target = await pairedTarget(record);
		} else {
			if (!out.interactive) {
				out.error("`thinkrail attach` needs a terminal.");
				return 1;
			}
			target = await localTarget(options);
		}
	} catch (error) {
		out.error(error instanceof Error ? error.message : String(error));
		return 1;
	}
	const wire = createWireClient(target.connect, { refuse: refuseOtherRelease(RELEASE) });
	const tui = startAttachTui(
		createAttachController(wire, target.host),
		io.terminal ?? new ProcessTerminal(),
	);
	let failure: string | undefined;
	wire.onStatus((status) => {
		if (status.kind !== "closed" || !status.final) return;
		failure = status.reason;
		tui.stop();
	});
	const signals = ["SIGTERM", "SIGHUP"] as const;
	for (const signal of signals) process.once(signal, tui.stop);
	await tui.done;
	for (const signal of signals) process.off(signal, tui.stop);
	target.close();
	if (failure === undefined) return 0;
	out.error(failure);
	return 1;
}
