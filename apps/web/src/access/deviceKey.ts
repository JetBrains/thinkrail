import { bytesToBase64Url } from "@thinkrail/contracts";

/** This browser's Ed25519 key for one host: a private key that never leaves the platform, and its public key. */
export interface DeviceKey {
	readonly privateKey: CryptoKey;
	/** The raw public key, base64url — what the host knows the device by. */
	readonly publicKey: string;
}

/** Where device keys persist; IndexedDB holds a non-extractable `CryptoKey` by structured clone. */
export interface DeviceKeyStore {
	load(hostId: string): Promise<DeviceKey | null>;
	/** Stores `key` unless one is already there, and resolves with the key that is kept. */
	keep(hostId: string, key: DeviceKey): Promise<DeviceKey>;
}

const DB_NAME = "thinkrail.access";
const STORE = "deviceKeys";

function settled<T>(request: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

function openDb(): Promise<IDBDatabase> {
	const request = indexedDB.open(DB_NAME, 1);
	request.onupgradeneeded = () => request.result.createObjectStore(STORE);
	return settled(request);
}

function isDeviceKey(value: unknown): value is DeviceKey {
	if (typeof value !== "object" || value === null) return false;
	const { privateKey, publicKey } = value as Partial<DeviceKey>;
	return privateKey instanceof CryptoKey && typeof publicKey === "string";
}

export const indexedDbKeyStore: DeviceKeyStore = {
	async load(hostId) {
		const db = await openDb();
		try {
			const value: unknown = await settled(
				db.transaction(STORE, "readonly").objectStore(STORE).get(hostId),
			);
			return isDeviceKey(value) ? value : null;
		} finally {
			db.close();
		}
	},
	async keep(hostId, key) {
		const db = await openDb();
		try {
			const store = db.transaction(STORE, "readwrite").objectStore(STORE);
			const held: unknown = await settled(store.get(hostId));
			if (isDeviceKey(held)) return held;
			await settled(store.put(key, hostId));
			return key;
		} finally {
			db.close();
		}
	},
};

/** Whether this page may hold a device key: WebCrypto exists only in a secure context (https, localhost). */
export function hasDeviceCrypto(): boolean {
	return typeof indexedDB !== "undefined" && globalThis.crypto?.subtle !== undefined;
}

/** A key that is kept nowhere yet. */
export async function newDeviceKey(): Promise<DeviceKey> {
	const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, [
		"sign",
		"verify",
	])) as CryptoKeyPair;
	const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
	return { privateKey: pair.privateKey, publicKey: bytesToBase64Url(raw) };
}

let keyStore: DeviceKeyStore = indexedDbKeyStore;

/** The stored key for `hostId`, or null; a store that cannot be read has none. */
export async function storedDeviceKey(hostId: string): Promise<DeviceKey | null> {
	if (!hasDeviceCrypto()) return null;
	try {
		return await keyStore.load(hostId);
	} catch {
		return null;
	}
}

/** The key for `hostId`, created and kept on first use; two pages racing keep the same one. */
export async function deviceKeyFor(hostId: string): Promise<DeviceKey> {
	const stored = await storedDeviceKey(hostId);
	if (stored) return stored;
	return keyStore.keep(hostId, await newDeviceKey());
}

/** Points the device keys at another store (tests). */
export function setDeviceKeyStore(store: DeviceKeyStore): void {
	keyStore = store;
}
