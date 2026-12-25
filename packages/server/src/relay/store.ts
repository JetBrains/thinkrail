import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isAccessKey } from "@thinkrail/contracts";
import { readSecretFile, writeSecretFile } from "@thinkrail/shared/secretFile";
import { logger } from "../log";
import { hostIdOf } from "../people";
import { dataDir } from "../persistence";
import { assignmentFrom, type RelayAssignment } from "./protocol";

const HOSTS_FILE = "hosts.json";
const TOKEN_FILE = "pairing-token.json";
const LINK_FILE = "link.json";
const VERSION = 1;
/** How long a relay pairing token stays usable once minted. */
export const PAIRING_TOKEN_TTL_MS = 60 * 60_000;

const log = logger("relay");

/** `<dataDir>/relay/`: the relay role's identity, paired hosts and token, and a host's link to its relay. */
export function relayDir(): string {
	return join(dataDir(), "relay");
}

/** The ports a relay hands out, one per paired host. */
export interface PortRange {
	readonly first: number;
	readonly last: number;
}

/** A host the relay owner paired with this relay. */
export interface RelayedHost {
	readonly hostId: string;
	/** Its Ed25519 identity, base64url: the only key this relay admits for it. */
	readonly publicKey: string;
	readonly name: string;
	/** The port its browsers reach it on. */
	readonly port: number;
	readonly pairedAt: number;
}

export class RelayFullError extends Error {
	constructor() {
		super("Every port in the relay's host range is taken.");
		this.name = "RelayFullError";
	}
}

function isRelayedHost(value: unknown): value is RelayedHost {
	if (typeof value !== "object" || value === null) return false;
	const host = value as Record<string, unknown>;
	return (
		isAccessKey(host.publicKey) &&
		host.hostId === hostIdOf(host.publicKey) &&
		typeof host.name === "string" &&
		Number.isInteger(host.port) &&
		typeof host.pairedAt === "number"
	);
}

function readHosts(path: string, now: () => number): RelayedHost[] {
	const text = readSecretFile(path);
	if (text === null) return [];
	try {
		const stored = JSON.parse(text) as { version?: unknown; hosts?: unknown };
		if (stored.version === VERSION && Array.isArray(stored.hosts)) {
			return stored.hosts.filter(isRelayedHost);
		}
	} catch {}
	const aside = `${path}.corrupt-${now()}`;
	renameSync(path, aside);
	log.warn("the relay's paired hosts did not parse; set aside, starting with none");
	return [];
}

/** The hosts paired with this relay (`<dir>/hosts.json`, 0600); the relay process is its only writer. */
export class RelayHosts {
	readonly #path: string;
	readonly #ports: PortRange;
	readonly #reserved: ReadonlySet<number>;
	readonly #now: () => number;
	#hosts: RelayedHost[];

	constructor(dir: string, ports: PortRange, reserved: readonly number[], now: () => number) {
		this.#path = join(dir, HOSTS_FILE);
		this.#ports = ports;
		this.#reserved = new Set(reserved);
		this.#now = now;
		this.#hosts = readHosts(this.#path, now);
	}

	all(): readonly RelayedHost[] {
		return this.#hosts;
	}

	byKey(publicKey: string): RelayedHost | undefined {
		return this.#hosts.find((host) => host.publicKey === publicKey);
	}

	byId(hostId: string): RelayedHost | undefined {
		return this.#hosts.find((host) => host.hostId === hostId);
	}

	/** Forgets a paired host: its key is refused from now on and its port goes back to the range. */
	unpair(hostId: string): RelayedHost | undefined {
		const host = this.byId(hostId);
		if (!host) return undefined;
		this.#save(this.#hosts.filter((candidate) => candidate.hostId !== hostId));
		return host;
	}

	/** Takes `hosts` once they are on disk; a failed write leaves the list as it was. */
	#save(hosts: RelayedHost[]): void {
		writeSecretFile(this.#path, `${JSON.stringify({ version: VERSION, hosts }, null, "\t")}\n`);
		this.#hosts = hosts;
	}

	/** Remembers `publicKey` with the lowest free port of the range that `serve` can take. */
	pair(
		publicKey: string,
		name: string,
		serve: (host: RelayedHost) => boolean = () => true,
	): RelayedHost {
		const taken = new Set([...this.#reserved, ...this.#hosts.map((host) => host.port)]);
		for (let port = this.#ports.first; port <= this.#ports.last; port += 1) {
			if (taken.has(port)) continue;
			const host: RelayedHost = {
				hostId: hostIdOf(publicKey),
				publicKey,
				name,
				port,
				pairedAt: this.#now(),
			};
			if (!serve(host)) continue;
			this.#save([...this.#hosts, host]);
			return host;
		}
		throw new RelayFullError();
	}
}

const digest = (token: string): Buffer => createHash("sha256").update(token).digest();

/** Mints the one live pairing token (`<dir>/pairing-token.json` keeps only its hash), replacing any other. */
export function mintPairingToken(
	dir: string = relayDir(),
	now: () => number = Date.now,
): { readonly token: string; readonly expiresAt: number } {
	const token = randomBytes(32).toString("base64url");
	const expiresAt = now() + PAIRING_TOKEN_TTL_MS;
	writeSecretFile(
		join(dir, TOKEN_FILE),
		`${JSON.stringify({ version: VERSION, hash: digest(token).toString("base64url"), expiresAt })}\n`,
	);
	return { token, expiresAt };
}

/** Uses the live token up when `token` matches it before it expires; read fresh, so `thinkrail relay-token` may mint meanwhile. */
export function redeemPairingToken(dir: string, token: string, now: () => number): boolean {
	const path = join(dir, TOKEN_FILE);
	let stored: { version?: unknown; hash?: unknown; expiresAt?: unknown };
	try {
		stored = JSON.parse(readSecretFile(path) ?? "null") ?? {};
	} catch {
		return false;
	}
	if (stored.version !== VERSION || typeof stored.hash !== "string") return false;
	if (typeof stored.expiresAt !== "number" || stored.expiresAt <= now()) return false;
	const expected = Buffer.from(stored.hash, "base64url");
	const given = digest(token);
	if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
	writeSecretFile(path, `${JSON.stringify({ version: VERSION })}\n`);
	return true;
}

/** The relay a data folder chose (`<dir>/link.json`) and, once it admitted the host, its assignment. */
export interface RelayLinkRecord {
	readonly url: string;
	readonly assignment?: RelayAssignment;
}

function readLinkFile(dir: string): string | null {
	try {
		return readSecretFile(join(dir, LINK_FILE));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return null;
		throw error;
	}
}

/** Null when no relay is chosen; throws when the file is there but cannot be read. */
export function readLinkRecord(dir: string = relayDir()): RelayLinkRecord | null {
	const text = readLinkFile(dir);
	try {
		const stored = JSON.parse(text ?? "null") as {
			version?: unknown;
			url?: unknown;
			assignment?: unknown;
		} | null;
		if (stored?.version !== VERSION || typeof stored.url !== "string") return null;
		const assignment = assignmentFrom(stored.assignment);
		return assignment ? { url: stored.url, assignment } : { url: stored.url };
	} catch {
		return null;
	}
}

/** Null deletes the file, which a full disk still allows. */
export function writeLinkRecord(record: RelayLinkRecord | null, dir: string = relayDir()): void {
	const path = join(dir, LINK_FILE);
	if (!record) {
		rmSync(path, { force: true });
		return;
	}
	writeSecretFile(path, `${JSON.stringify({ version: VERSION, ...record }, null, "\t")}\n`);
}
