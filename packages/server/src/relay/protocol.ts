import { normalizeAccessName } from "@thinkrail/contracts";

/** A relay stream carrying an installed client's own end-to-end channel to the host, as opaque bytes. */
export const CLIENT_STREAM_KIND = "client";
/** The one stream a host opens over its link: forget me. The relay answers by closing the link with `UNPAIRED_CLOSE_CODE`. */
export const UNPAIR_STREAM_KIND = "unpair";
export const UNPAIRED_CLOSE_CODE = 4410;
/** The relay closes a link with it when the same host linked again, from another process. */
export const REPLACED_CLOSE_CODE = 4409;
/** Why the relay refuses a `standby` hello: the host's link is up. */
export const IN_USE = "in-use";
/** The header a relayed request or client stream names its peer address in; the relay sets it alone. */
export const RELAYED_FOR_HEADER = "x-forwarded-for";
/** On a host's answer to the relay: the request came from a signed-in person. The relay never passes it on. */
export const SIGNED_IN_HEADER = "x-thinkrail-signed-in";
/** The text message a host writes on a `client` stream once it admitted the device; the relay keeps it. */
export const CLIENT_ADMITTED = "admitted";

/** The host's handshake payload: its name, and the relay's one-time token while it is not paired yet. */
export interface RelayHello {
	readonly name: string;
	readonly token?: string;
	/** Link only while no other process with this host's key holds the link; refused otherwise. */
	readonly standby?: true;
}

/** The relay's accept payload: where browsers and installed clients reach the host through it. */
export interface RelayAssignment {
	readonly hostId: string;
	readonly browserUrl: string;
	readonly clientUrl: string;
}

const MAX_TOKEN_LENGTH = 256;
/** Text no address holds and a terminal may obey: control and format characters, and white space. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\s]/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function json(value: unknown): Uint8Array<ArrayBuffer> {
	const text = new TextEncoder().encode(JSON.stringify(value));
	const out = new Uint8Array(new ArrayBuffer(text.length));
	out.set(text);
	return out;
}

function parsed(bytes: Uint8Array | undefined): unknown {
	if (bytes === undefined) return undefined;
	try {
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		return undefined;
	}
}

export function encodeHello(hello: RelayHello): Uint8Array<ArrayBuffer> {
	return json(hello);
}

export function decodeHello(bytes: Uint8Array | undefined): RelayHello | null {
	const value = parsed(bytes);
	if (!isRecord(value)) return null;
	const name = normalizeAccessName(value.name) ?? "Host";
	const { token } = value;
	const hello: RelayHello = value.standby === true ? { name, standby: true } : { name };
	if (token === undefined) return hello;
	return typeof token === "string" && token.length > 0 && token.length <= MAX_TOKEN_LENGTH
		? { ...hello, token }
		: null;
}

export function encodeAssignment(assignment: RelayAssignment): Uint8Array<ArrayBuffer> {
	return json(assignment);
}

function httpUrl(value: unknown, protocols: readonly string[]): value is string {
	if (typeof value !== "string" || UNPRINTABLE.test(value)) return false;
	try {
		return protocols.includes(new URL(value).protocol);
	} catch {
		return false;
	}
}

/** A stored or received assignment, or null when it is not one. */
export function assignmentFrom(value: unknown): RelayAssignment | null {
	if (!isRecord(value)) return null;
	const { hostId, browserUrl, clientUrl } = value;
	if (typeof hostId !== "string" || hostId === "") return null;
	if (!httpUrl(browserUrl, ["https:", "http:"]) || !httpUrl(clientUrl, ["wss:", "ws:"])) {
		return null;
	}
	return { hostId, browserUrl, clientUrl };
}

export function decodeAssignment(bytes: Uint8Array | undefined): RelayAssignment | null {
	return assignmentFrom(parsed(bytes));
}
