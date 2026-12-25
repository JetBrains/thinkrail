import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
	ACCESS_LINK_FINGERPRINT_KEY,
	ACCESS_LINK_TOKEN_KEY,
	ACCESS_REQUEST_HEADER,
	ACCESS_ROUTE,
	type AccessChallenge,
	type AccessErrorCode,
	type AccessJoinResult,
	type AccessJoinStatusResult,
	type AccessWhoami,
	base64UrlToBytes,
	bytesToBase64Url,
	CLAIM_PATH,
	claimTranscript,
	hostFingerprintOfDigest,
	hostIdOfDigest,
	isAccessErrorCode,
	JOIN_PATH,
	joinCode,
	joinCodeInput,
	joinTranscript,
	tokenMacInput,
} from "@thinkrail/contracts";
import { verifyBinding } from "../keys";

/** A device's Ed25519 identity: its public key and a signer (a key file's, or a non-extractable key's). */
export interface DeviceKey {
	/** base64url raw Ed25519 public key. */
	readonly publicKey: string;
	sign(message: Uint8Array): Promise<Uint8Array>;
}

/** The host keys a device pins at pairing and checks on every channel. */
export interface HostPins {
	/** base64url raw Ed25519 host identity key. */
	readonly signingPublicKey: string;
	/** base64url raw X25519 channel key, bound to `signingPublicKey`. */
	readonly channelPublicKey: string;
}

export interface PairedHost {
	/** The origin the link named, where the host's `/channel` lives. */
	readonly origin: string;
	readonly hostId: string;
	readonly hostName: string;
	/** What the host's terminal shows, for a person to compare. */
	readonly fingerprint: string;
	readonly pins: HostPins;
}

export type PairingErrorCode =
	| AccessErrorCode
	| "invalid-link"
	| "identity_mismatch"
	| "denied"
	| "expired"
	| "unreachable";

export class PairingError extends Error {
	readonly code: PairingErrorCode;

	constructor(code: PairingErrorCode, message: string = `pairing failed: ${code}`) {
		super(message);
		this.name = "PairingError";
		this.code = code;
	}
}

export interface PairNames {
	/** The person's name: required to claim a host or to join as a new person. */
	readonly personName?: string;
	readonly deviceName: string;
}

export type PairOptions = ({ readonly claimUrl: string } | { readonly joinUrl: string }) & {
	readonly deviceKey: DeviceKey;
	readonly names: PairNames;
	/** A join that waits for the owner reports the six digits both screens show. */
	readonly onPending?: (pending: { readonly code: string; readonly expiresAt: number }) => void;
	readonly pollMs?: number;
	readonly fetch?: typeof fetch;
	/** Cancels the pairing, until a claim is sent: the host gives its owner's seat only once. */
	readonly signal?: AbortSignal;
	/** The caller can get another owner link, so `signal` also cancels a claim already sent. */
	readonly claimIsRepeatable?: boolean;
};

const DEFAULT_POLL_MS = 2_000;
const encoder = new TextEncoder();

function key(text: string): Uint8Array {
	const bytes = base64UrlToBytes(text);
	if (!bytes) throw new PairingError("identity_mismatch", "the host sent a malformed key");
	return bytes;
}

const tokenIdOf = (token: string): string => bytesToBase64Url(sha256(encoder.encode(token)));

const tokenMac = (token: string, devicePublicKey: string, challenge: string): string =>
	bytesToBase64Url(hmac(sha256, encoder.encode(token), tokenMacInput(devicePublicKey, challenge)));

interface PairingLink {
	readonly kind: "claim" | "join";
	readonly url: URL;
	readonly token: string;
	readonly fingerprint: string;
}

function linkOf(options: PairOptions): PairingLink {
	const kind = "claimUrl" in options ? "claim" : "join";
	let url: URL;
	try {
		url = new URL("claimUrl" in options ? options.claimUrl : options.joinUrl);
	} catch {
		throw new PairingError("invalid-link");
	}
	const fragment = new URLSearchParams(url.hash.replace(/^#/, ""));
	const token = fragment.get(ACCESS_LINK_TOKEN_KEY);
	const fingerprint = fragment.get(ACCESS_LINK_FINGERPRINT_KEY);
	if (url.pathname !== (kind === "claim" ? CLAIM_PATH : JOIN_PATH) || !token || !fingerprint) {
		throw new PairingError("invalid-link");
	}
	return { kind, url, token, fingerprint };
}

class AccessApi {
	readonly #origin: string;
	readonly #fetch: typeof fetch;
	readonly #signal: AbortSignal | undefined;

	constructor(origin: string, fetchImpl: typeof fetch, signal: AbortSignal | undefined) {
		this.#origin = origin;
		this.#fetch = fetchImpl;
		this.#signal = signal;
	}

	get<T>(route: string): Promise<T> {
		return this.#request<T>(route, { method: "GET" });
	}

	/** Cannot be aborted once sent: an answer that is dropped would lose what the host already did. */
	commit<T>(route: string, body: unknown): Promise<T> {
		this.#signal?.throwIfAborted();
		return new AccessApi(this.#origin, this.#fetch, undefined).post<T>(route, body);
	}

	post<T>(route: string, body: unknown): Promise<T> {
		return this.#request<T>(route, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
			},
			body: JSON.stringify(body),
		});
	}

	async #request<T>(route: string, init: RequestInit): Promise<T> {
		let response: Response;
		try {
			response = await this.#fetch(`${this.#origin}${ACCESS_ROUTE}${route}`, {
				...init,
				...(this.#signal ? { signal: this.#signal } : {}),
			});
		} catch (error) {
			if (this.#signal?.aborted) throw error;
			throw new PairingError("unreachable", `the host is unreachable: ${String(error)}`);
		}
		const body: unknown = await response.json().catch(() => undefined);
		if (response.ok) return body as T;
		const code = (body as { error?: unknown } | undefined)?.error;
		throw new PairingError(isAccessErrorCode(code) ? code : "unreachable");
	}
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(signal.reason);
			},
			{ once: true },
		);
	});
}

/** Claims a host or joins one through an invite from a non-browser client; returns the keys to pin. */
export async function pairDevice(options: PairOptions): Promise<PairedHost> {
	const { kind, url, token, fingerprint } = linkOf(options);
	const api = new AccessApi(url.origin, options.fetch ?? fetch, options.signal);
	const who = await api.get<AccessWhoami>("whoami");
	const digest = sha256(key(who.hostPublicKey));
	if (bytesToBase64Url(digest) !== fingerprint) {
		throw new PairingError("identity_mismatch", "the host is not the one the link was made for");
	}
	const hostId = hostIdOfDigest(digest);
	const displayFingerprint = hostFingerprintOfDigest(digest);
	if (who.hostId !== hostId || who.fingerprint !== displayFingerprint) {
		throw new PairingError("identity_mismatch", "the host named itself as another host");
	}
	if (
		typeof who.channelPublicKey !== "string" ||
		typeof who.channelBinding !== "string" ||
		!verifyBinding(key(who.hostPublicKey), key(who.channelPublicKey), key(who.channelBinding))
	) {
		throw new PairingError("identity_mismatch", "the host's channel key is not bound to it");
	}
	const paired: PairedHost = {
		origin: url.origin,
		hostId,
		hostName: who.hostName,
		fingerprint: displayFingerprint,
		pins: { signingPublicKey: who.hostPublicKey, channelPublicKey: who.channelPublicKey },
	};
	const { deviceKey, names } = options;
	const { challenge } = await api.get<AccessChallenge>("challenge");
	const tokenId = tokenIdOf(token);
	const signed = async (transcript: Uint8Array): Promise<string> =>
		bytesToBase64Url(await deviceKey.sign(transcript));
	const proof = {
		challenge,
		devicePublicKey: deviceKey.publicKey,
		deviceName: names.deviceName,
		...(names.personName ? { personName: names.personName } : {}),
		mac: tokenMac(token, deviceKey.publicKey, challenge),
	};
	if (kind === "claim") {
		const signature = await signed(claimTranscript(who.hostPublicKey, challenge, tokenId));
		const claim = { ...proof, tokenId, signature };
		await (options.claimIsRepeatable ? api.post("claim", claim) : api.commit("claim", claim));
		return paired;
	}
	const joined = await api.post<AccessJoinResult>("join", {
		...proof,
		inviteId: tokenId,
		signature: await signed(joinTranscript(who.hostPublicKey, challenge, tokenId)),
	});
	if (joined.status === "joined") return paired;
	options.onPending?.({
		code: joinCode(
			sha256(joinCodeInput(who.hostPublicKey, challenge, tokenId, deviceKey.publicKey)),
		),
		expiresAt: joined.expiresAt,
	});
	for (;;) {
		await wait(options.pollMs ?? DEFAULT_POLL_MS, options.signal);
		const { status } = await api.post<AccessJoinStatusResult>("join-status", {
			joinId: joined.joinId,
		});
		if (status === "approved") return paired;
		if (status === "denied" || status === "expired") throw new PairingError(status);
	}
}
