import {
	ACCESS_REQUEST_HEADER,
	type AccessChallenge,
	type AccessErrorCode,
	type AccessWhoami,
	isAccessErrorCode,
	OWNER_TOKEN_PARAM,
} from "@thinkrail/contracts";
import { accessEndpoint } from "./endpoint";

/** A refused `/access/*` request, by the host's closed code; `unreachable` when no answer came. */
export class AccessRequestError extends Error {
	readonly code: AccessErrorCode | "unreachable";

	constructor(code: AccessErrorCode | "unreachable") {
		super(`access request failed: ${code}`);
		this.name = "AccessRequestError";
		this.code = code;
	}
}

async function parsed<T>(response: Response): Promise<T> {
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw new AccessRequestError("unreachable");
	}
	if (response.ok) return body as T;
	const code =
		typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
	throw new AccessRequestError(isAccessErrorCode(code) ? code : "unreachable");
}

async function send<T>(path: string, init: RequestInit = {}): Promise<T> {
	let response: Response;
	try {
		response = await fetch(`${accessEndpoint().route}${path}`, {
			credentials: "same-origin",
			cache: "no-store",
			...init,
		});
	} catch {
		throw new AccessRequestError("unreachable");
	}
	return parsed<T>(response);
}

const isWhoami = (value: unknown): value is AccessWhoami =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as AccessWhoami).hostId === "string" &&
	typeof (value as AccessWhoami).hostPublicKey === "string" &&
	typeof (value as AccessWhoami).principal?.kind === "string";

/** Who this page is to the host; an owner token from the page URL becomes an owner session on the way. */
export async function fetchWhoami(ownerToken?: string): Promise<AccessWhoami> {
	const query = ownerToken ? `?${OWNER_TOKEN_PARAM}=${encodeURIComponent(ownerToken)}` : "";
	const who = await send<unknown>(`whoami${query}`);
	if (!isWhoami(who)) throw new AccessRequestError("unreachable");
	return who;
}

export function fetchChallenge(): Promise<AccessChallenge> {
	return send<AccessChallenge>("challenge");
}

export function postAccess<T>(route: string, body: unknown): Promise<T> {
	return send<T>(route, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
		},
		body: JSON.stringify(body),
	});
}
