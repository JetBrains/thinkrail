import { createHash } from "node:crypto";
import {
	type DeviceKey,
	type PairedHost,
	type PairNames,
	pairDevice,
} from "@thinkrail/channel/link";
import { ACCESS_ROUTE, base64UrlToBytes, CLAIM_PATH } from "@thinkrail/contracts";

/** The fragment key a link may carry the host's fingerprint in, for the device to check before it pairs. */
export const LINK_FINGERPRINT_KEY = "fp";
const LINK_NAME_KEY = "name";
const LINK_DEVICE_KEY = "device";

class FingerprintMismatchError extends Error {
	readonly expected: string;
	readonly actual: string | null;

	constructor(expected: string, actual: string | null) {
		super(`the host's fingerprint is ${actual ?? "unreadable"}, the link names ${expected}`);
		this.name = "FingerprintMismatchError";
		this.expected = expected;
		this.actual = actual;
	}
}

const fragmentOf = (link: string): URLSearchParams =>
	new URLSearchParams(new URL(link).hash.replace(/^#/, ""));

const comparable = (fingerprint: string): string =>
	fingerprint.replace(/[\s:-]/g, "").toUpperCase();

/** As the host computes it: four groups of four hex digits of SHA-256(its raw Ed25519 key). */
export function fingerprintOf(publicKey: string): string | null {
	const bytes = base64UrlToBytes(publicKey);
	if (!bytes) return null;
	const hex = createHash("sha256").update(bytes).digest("hex").slice(0, 16).toUpperCase();
	return (hex.match(/.{4}/g) ?? []).join(" ");
}

/** The names a link proposes: the person's for an invite naming one, none for another device of a person. */
export function linkNames(
	link: string,
	given: { deviceName?: string | undefined; personName?: string | undefined },
	defaults: { deviceName: string; personName: string },
): PairNames {
	const fragment = fragmentOf(link);
	const claim = new URL(link).pathname === CLAIM_PATH;
	const forPerson = !claim && fragment.get(LINK_DEVICE_KEY) === "1";
	const personName = forPerson
		? undefined
		: (given.personName ?? fragment.get(LINK_NAME_KEY) ?? defaults.personName);
	return {
		deviceName: given.deviceName ?? defaults.deviceName,
		...(personName ? { personName } : {}),
	};
}

export interface PairWithLinkOptions {
	readonly link: string;
	readonly deviceKey: DeviceKey;
	readonly names: PairNames;
	readonly onPending?: (pending: { readonly code: string; readonly expiresAt: number }) => void;
	readonly fetch?: typeof fetch;
	readonly signal?: AbortSignal;
}

/** Claims or joins through `link`, first checking a fingerprint the link names against the host's `whoami`. */
export async function pairWithLink(options: PairWithLinkOptions): Promise<PairedHost> {
	const expected = fragmentOf(options.link).get(LINK_FINGERPRINT_KEY);
	const inner = options.fetch ?? fetch;
	let mismatch: FingerprintMismatchError | null = null;
	const guarded = Object.assign(
		async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
			const response = await inner(input, init);
			const url = new URL(input instanceof Request ? input.url : input);
			if (expected && url.pathname === `${ACCESS_ROUTE}whoami`) {
				const who = (await response
					.clone()
					.json()
					.catch(() => null)) as { hostPublicKey?: unknown } | null;
				const actual =
					typeof who?.hostPublicKey === "string" ? fingerprintOf(who.hostPublicKey) : null;
				if (actual === null || comparable(actual) !== comparable(expected)) {
					mismatch = new FingerprintMismatchError(expected, actual);
					throw mismatch;
				}
			}
			return response;
		},
		{ preconnect: inner.preconnect },
	);
	const { link, ...rest } = options;
	const target = new URL(link).pathname === CLAIM_PATH ? { claimUrl: link } : { joinUrl: link };
	try {
		return await pairDevice({ ...rest, ...target, fetch: guarded });
	} catch (error) {
		throw mismatch ?? error;
	}
}
