import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ChannelKeys, channelKeysFrom } from "@thinkrail/channel";
import type { DeviceKey, HostPins, PairedHost } from "@thinkrail/channel/link";
import { base64UrlToBytes, bytesToBase64Url, isAccessKey } from "@thinkrail/contracts";

const DEVICE_FILE = "device.json";
const HOSTS_FILE = "hosts.json";
const DEVICE_VERSION = 1;

interface StoredDevice {
	version: number;
	privateKeyPem: string;
	publicKey: string;
	channelSecret: string;
}

/** This CLI's identity on every host it pairs with: an Ed25519 key and the X25519 channel key it binds. */
export interface AttachDevice {
	readonly deviceKey: DeviceKey;
	readonly channelKeys: ChannelKeys;
}

/** A host this device paired with: where to reach it and the keys pinned at pairing. */
export interface PairedHostRecord {
	readonly name: string;
	readonly origin: string;
	readonly hostId: string;
	readonly hostName: string;
	readonly fingerprint: string;
	readonly pins: HostPins;
	readonly pairedAt: number;
}

function readJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

function writeSecret(dir: string, name: string, value: unknown): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const target = join(dir, name);
	const temp = join(dir, `.${name}.${process.pid}.tmp`);
	writeFileSync(temp, `${JSON.stringify(value, null, "\t")}\n`, { mode: 0o600 });
	chmodSync(temp, 0o600);
	renameSync(temp, target);
}

function storedDevice(value: unknown): StoredDevice | null {
	const device = value as Partial<StoredDevice> | null;
	return device?.version === DEVICE_VERSION &&
		typeof device.privateKeyPem === "string" &&
		typeof device.publicKey === "string" &&
		isAccessKey(device.publicKey) &&
		typeof device.channelSecret === "string" &&
		base64UrlToBytes(device.channelSecret)?.length === 32
		? (device as StoredDevice)
		: null;
}

function newDevice(): StoredDevice {
	const pair = generateKeyPairSync("ed25519");
	return {
		version: DEVICE_VERSION,
		privateKeyPem: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
		publicKey: pair.publicKey.export({ format: "jwk" }).x ?? "",
		channelSecret: bytesToBase64Url(randomBytes(32)),
	};
}

/** Loads this device's keys from `dir`, creating them (0600) on first use. */
export async function loadDevice(dir: string): Promise<AttachDevice> {
	let stored = storedDevice(readJson(join(dir, DEVICE_FILE)));
	if (!stored) {
		stored = newDevice();
		writeSecret(dir, DEVICE_FILE, stored);
	}
	const privateKey = createPrivateKey(stored.privateKeyPem);
	const signer = async (message: Uint8Array): Promise<Uint8Array> =>
		new Uint8Array(sign(null, message, privateKey));
	const signingPublicKey = base64UrlToBytes(stored.publicKey) ?? new Uint8Array();
	return {
		deviceKey: { publicKey: stored.publicKey, sign: signer },
		channelKeys: await channelKeysFrom({
			signingPublicKey,
			sign: signer,
			staticPrivateKey: base64UrlToBytes(stored.channelSecret) ?? new Uint8Array(),
		}),
	};
}

function hostRecord(value: unknown): PairedHostRecord | null {
	const host = value as Partial<PairedHostRecord> | null;
	const pins = host?.pins as Partial<HostPins> | undefined;
	return typeof host?.name === "string" &&
		typeof host.origin === "string" &&
		typeof host.hostId === "string" &&
		typeof host.hostName === "string" &&
		typeof host.fingerprint === "string" &&
		typeof host.pairedAt === "number" &&
		typeof pins?.signingPublicKey === "string" &&
		typeof pins.channelPublicKey === "string"
		? (host as PairedHostRecord)
		: null;
}

export function readHosts(dir: string): PairedHostRecord[] {
	const hosts = readJson(join(dir, HOSTS_FILE));
	return Array.isArray(hosts) ? hosts.flatMap((host) => hostRecord(host) ?? []) : [];
}

function slug(name: string): string {
	return (
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "host"
	);
}

/** Records a paired host (replacing an earlier pairing with the same key) under a name no other host has. */
export function saveHost(dir: string, paired: PairedHost, now: number): PairedHostRecord {
	const hosts = readHosts(dir);
	const known = hosts.find((host) => host.hostId === paired.hostId);
	if (known && known.pins.signingPublicKey !== paired.pins.signingPublicKey) {
		throw new Error(`The saved host "${known.name}" has another key, so it was not replaced.`);
	}
	const others = hosts.filter((host) => host !== known);
	const taken = new Set(others.map((host) => host.name));
	const base = slug(paired.hostName);
	let name = base;
	for (let n = 2; taken.has(name); n += 1) name = `${base}-${n}`;
	const record: PairedHostRecord = {
		name,
		origin: paired.origin,
		hostId: paired.hostId,
		hostName: paired.hostName,
		fingerprint: paired.fingerprint,
		pins: paired.pins,
		pairedAt: now,
	};
	writeSecret(dir, HOSTS_FILE, [...others, record]);
	return record;
}

/** The paired host `query` names: its name, its id, its origin or its origin's host name. */
export function findHost(
	hosts: readonly PairedHostRecord[],
	query: string,
): PairedHostRecord | undefined {
	const wanted = query.toLowerCase();
	return hosts.find(
		(host) =>
			host.name === wanted ||
			host.hostId === wanted ||
			host.origin === wanted.replace(/\/+$/, "") ||
			new URL(host.origin).hostname === wanted,
	);
}
