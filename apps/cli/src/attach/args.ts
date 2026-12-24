import {
	ACCESS_LINK_TOKEN_KEY,
	CLAIM_PATH,
	JOIN_PATH,
	normalizeAccessName,
} from "@thinkrail/contracts";
import { readFlagValue } from "../args";

export interface AttachOptions {
	/** A paired host's name, id or origin; absent attaches to the host on this machine. */
	host: string | undefined;
	/** A claim or join link to pair this device with, then attach to that host. */
	pair: string | undefined;
	/** The local host's origin, instead of the running `thinkrail serve` or the default port. */
	url: string | undefined;
	deviceName: string | undefined;
	personName: string | undefined;
	help: boolean;
}

export const ATTACH_USAGE = `Usage: thinkrail attach [<host>] [options]

Lists a host's projects, workspaces and chats, and attaches this terminal to a chat:
its transcript streams in, you prompt (or steer while it works) and answer its
questions. Ctrl+C detaches; the chat keeps running on the host.

Without <host> it attaches to the ThinkRail host on this machine as its owner (the
owner token in the data dir). <host> names a host this device was paired with.

Options:
  --pair <link>     Pair with a host through its claim or invite link, then attach.
                    A #fp=<fingerprint> in the link is checked before anything is sent.
  --name <name>     This device's name on the host when pairing (default: CLI on <machine>).
  --person <name>   Your name, when the link claims the host or adds a new person.
  --url <origin>    The local host to attach to (default: the running \`thinkrail serve\`,
                    else http://127.0.0.1:24242).
  -h, --help        Show this help.`;

function parsePairLink(raw: string): string {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`Invalid --pair: ${raw}`);
	}
	const token = new URLSearchParams(url.hash.replace(/^#/, "")).get(ACCESS_LINK_TOKEN_KEY);
	if (
		(url.protocol !== "http:" && url.protocol !== "https:") ||
		(url.pathname !== CLAIM_PATH && url.pathname !== JOIN_PATH) ||
		!token
	) {
		throw new Error(`Invalid --pair: expected a claim or invite link (…/claim#k=… or …/join#k=…)`);
	}
	return url.toString();
}

function parseOrigin(raw: string): string {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`Invalid --url: ${raw}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:")
		throw new Error(`Invalid --url: ${raw}`);
	return url.origin;
}

function parseName(flag: string, raw: string): string {
	const name = normalizeAccessName(raw);
	if (!name) throw new Error(`Invalid ${flag}: a name is one line of at most 64 characters`);
	return name;
}

export function parseAttachArgs(argv: readonly string[]): AttachOptions {
	let host: string | undefined;
	let pair: string | undefined;
	let url: string | undefined;
	let deviceName: string | undefined;
	let personName: string | undefined;
	let help = false;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i] as string;
		const value = (): string => {
			const read = readFlagValue(arg, argv[i + 1]);
			i += read.consumed - 1;
			return read.value;
		};
		if (arg === "-h" || arg === "--help") help = true;
		else if (arg === "--pair" || arg.startsWith("--pair=")) pair = parsePairLink(value());
		else if (arg === "--url" || arg.startsWith("--url=")) url = parseOrigin(value());
		else if (arg === "--name" || arg.startsWith("--name="))
			deviceName = parseName("--name", value());
		else if (arg === "--person" || arg.startsWith("--person=")) {
			personName = parseName("--person", value());
		} else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
		else if (host === undefined) host = arg;
		else throw new Error(`Unexpected argument: ${arg}`);
	}
	if ([host, pair, url].filter((target) => target !== undefined).length > 1) {
		throw new Error("Pass one of <host>, --pair or --url");
	}
	if (!pair && (deviceName || personName)) throw new Error("--name and --person need --pair");
	return { host, pair, url, deviceName, personName, help };
}
