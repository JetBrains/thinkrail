import { randomUUID } from "node:crypto";
import {
	closeSync,
	fchmodSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { HostPins } from "@thinkrail/channel/link";
import { isAccessKey } from "@thinkrail/contracts";

const STORE_VERSION = 1;
const HOSTS_FILE = "hosts.json";
const KEYS_DIR = "keys";
const SECRET_MODE = 0o600;
const HOST_ID = /^[a-z2-7]{16}$/;
const SSH_ALIAS = /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,254}$/;
const MAX_NAME = 256;

/** A host reached through an SSH tunnel: the `~/.ssh/config` alias and the host's loopback port there. */
export interface SavedSshRoute {
	readonly alias: string;
	readonly remotePort: number;
}

/** One paired host as the desktop keeps it; its device key lives beside it in a 0600 file. */
export interface SavedHost {
	readonly hostId: string;
	readonly name: string;
	readonly fingerprint: string;
	readonly kind: "link" | "ssh";
	/** The origin the host was paired at (for `ssh`, the tunnel's origin then; it is opened anew each run). */
	readonly route: string;
	readonly ssh?: SavedSshRoute;
	readonly pins: HostPins;
	readonly addedAt: number;
}

/** The secret half of a device: its Ed25519 key (PKCS#8 PEM) and the X25519 channel secret. */
export interface StoredDeviceKey {
	readonly privateKeyPem: string;
	readonly publicKey: string;
	/** base64url raw X25519 private key. */
	readonly channelPrivateKey: string;
}

interface HostsDocument {
	version: typeof STORE_VERSION;
	hosts: SavedHost[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown, max = MAX_NAME): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= max;

function origin(value: unknown): string | null {
	if (typeof value !== "string") return null;
	try {
		const url = new URL(value);
		return (url.protocol === "http:" || url.protocol === "https:") && url.origin === value
			? value
			: null;
	} catch {
		return null;
	}
}

function sshRoute(value: unknown): SavedSshRoute | null {
	if (!isRecord(value)) return null;
	const { alias, remotePort } = value;
	if (typeof alias !== "string" || !SSH_ALIAS.test(alias)) return null;
	if (typeof remotePort !== "number" || !Number.isInteger(remotePort)) return null;
	return remotePort > 0 && remotePort < 65536 ? { alias, remotePort } : null;
}

function savedHost(value: unknown): SavedHost | null {
	if (!isRecord(value) || !isRecord(value.pins)) return null;
	const { hostId, name, fingerprint, kind, addedAt } = value;
	const route = origin(value.route);
	const { signingPublicKey, channelPublicKey } = value.pins;
	if (
		typeof hostId !== "string" ||
		!HOST_ID.test(hostId) ||
		!text(name) ||
		!text(fingerprint) ||
		(kind !== "link" && kind !== "ssh") ||
		route === null ||
		typeof addedAt !== "number" ||
		!isAccessKey(signingPublicKey) ||
		!isAccessKey(channelPublicKey)
	) {
		return null;
	}
	const ssh = kind === "ssh" ? sshRoute(value.ssh) : null;
	if (kind === "ssh" && !ssh) return null;
	return {
		hostId,
		name,
		fingerprint,
		kind,
		route,
		...(ssh ? { ssh } : {}),
		pins: { signingPublicKey, channelPublicKey },
		addedAt,
	};
}

function deviceKey(value: unknown): StoredDeviceKey | null {
	if (!isRecord(value) || value.version !== STORE_VERSION) return null;
	const { privateKeyPem, publicKey, channelPrivateKey } = value;
	if (typeof privateKeyPem !== "string" || !privateKeyPem.includes("PRIVATE KEY")) return null;
	if (!isAccessKey(publicKey) || !isAccessKey(channelPrivateKey)) return null;
	return { privateKeyPem, publicKey, channelPrivateKey };
}

/** Writes `body` with `mode` through a temporary file and a rename, so a reader never sees half of it. */
function writeAtomic(path: string, body: string, mode: number): void {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const temporary = `${path}.${randomUUID()}.tmp`;
	try {
		const fd = openSync(temporary, "w", mode);
		try {
			fchmodSync(fd, mode);
			writeFileSync(fd, body);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		renameSync(temporary, path);
	} finally {
		rmSync(temporary, { force: true });
	}
}

function readJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

/** The saved hosts in `hosts.json` and their 0600 device keys; an unreadable entry is left out. */
export class HostStore {
	readonly #dir: string;

	constructor(dir: string) {
		this.#dir = dir;
	}

	#hostsPath(): string {
		return join(this.#dir, HOSTS_FILE);
	}

	#keyPath(hostId: string): string {
		if (!HOST_ID.test(hostId)) throw new Error("not a host id");
		return join(this.#dir, KEYS_DIR, `${hostId}.json`);
	}

	#read(): SavedHost[] {
		const document = readJson(this.#hostsPath());
		if (!isRecord(document) || document.version !== STORE_VERSION) return [];
		if (!Array.isArray(document.hosts)) return [];
		const hosts: SavedHost[] = [];
		for (const entry of document.hosts) {
			const host = savedHost(entry);
			if (host && !hosts.some((known) => known.hostId === host.hostId)) hosts.push(host);
		}
		return hosts;
	}

	#write(hosts: readonly SavedHost[]): void {
		const document: HostsDocument = { version: STORE_VERSION, hosts: [...hosts] };
		writeAtomic(this.#hostsPath(), `${JSON.stringify(document, null, "\t")}\n`, SECRET_MODE);
	}

	/** The saved hosts that still have their key, in the order they were added. */
	hosts(): SavedHost[] {
		return this.#read().filter((host) => this.key(host.hostId) !== null);
	}

	host(hostId: string): SavedHost | undefined {
		return this.hosts().find((host) => host.hostId === hostId);
	}

	key(hostId: string): StoredDeviceKey | null {
		return deviceKey(readJson(this.#keyPath(hostId)));
	}

	/** Saves the key first, so a host entry never names a missing key. */
	save(host: SavedHost, key: StoredDeviceKey): void {
		if (!savedHost(host)) throw new Error("refusing to save an invalid host entry");
		const hosts = this.#read();
		const known = hosts.find((one) => one.hostId === host.hostId);
		if (known && known.pins.signingPublicKey !== host.pins.signingPublicKey) {
			throw new Error("a saved host with this id has another key");
		}
		writeAtomic(
			this.#keyPath(host.hostId),
			`${JSON.stringify({ version: STORE_VERSION, ...key }, null, "\t")}\n`,
			SECRET_MODE,
		);
		this.#write([...hosts.filter((one) => one !== known), host]);
	}

	remove(hostId: string): void {
		this.#write(this.#read().filter((host) => host.hostId !== hostId));
		rmSync(this.#keyPath(hostId), { force: true });
	}
}
