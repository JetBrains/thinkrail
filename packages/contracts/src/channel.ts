/** The host's end-to-end channel endpoint: a binary WebSocket carrying `@thinkrail/channel`. */
export const CHANNEL_ROUTE = "/channel";
/** A channel stream carrying one wire client, as a `/ws` socket would. */
export const WIRE_STREAM_KIND = "wire";
/** A channel stream carrying one voice-input relay, as a `/speech` socket would. */
export const SPEECH_STREAM_KIND = "speech";

/** The only stream a host serves a device of another release: the device asks it to update itself. */
export const UPDATE_STREAM_KIND = "update";

/** What both ends of a channel compare in the handshake; a client and a host must match exactly. */
export interface ChannelRelease {
	version: string;
	protocolVersion: number;
}

/** The host's handshake answer: its own release, and `refused` when the device's does not match it. */
export interface ChannelAdmission {
	release: ChannelRelease;
	refused?: typeof CHANNEL_VERSION_MISMATCH;
}

/** The reason a host closes a channel whose release does not match its own. */
export const CHANNEL_VERSION_MISMATCH = "version_mismatch";
/** The reason a host closes a channel whose device was revoked or whose person changed. */
export const CHANNEL_REVOKED = "revoked";
/** The channel close code a host refuses with once the channel is open (the handshake's `refused`). */
export const CHANNEL_REFUSED_CODE = 4403;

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

function releaseOf(value: unknown): ChannelRelease | null {
	if (!isRecord(value)) return null;
	const { version, protocolVersion } = value;
	if (typeof version !== "string" || typeof protocolVersion !== "number") return null;
	return { version, protocolVersion };
}

export function sameRelease(a: ChannelRelease, b: ChannelRelease): boolean {
	return a.version === b.version && a.protocolVersion === b.protocolVersion;
}

/** The device's handshake payload. */
export function encodeChannelRelease(release: ChannelRelease): Uint8Array<ArrayBuffer> {
	return json({ version: release.version, protocolVersion: release.protocolVersion });
}

export function decodeChannelRelease(bytes: Uint8Array | undefined): ChannelRelease | null {
	return releaseOf(parsed(bytes));
}

/** The host's accept payload. */
export function encodeChannelAdmission(admission: ChannelAdmission): Uint8Array<ArrayBuffer> {
	return json(admission);
}

export function decodeChannelAdmission(bytes: Uint8Array | undefined): ChannelAdmission | null {
	const value = parsed(bytes);
	if (!isRecord(value)) return null;
	const release = releaseOf(value.release);
	if (!release) return null;
	return value.refused === CHANNEL_VERSION_MISMATCH
		? { release, refused: CHANNEL_VERSION_MISMATCH }
		: { release };
}

/** Who starts the installed release: the host itself, a person there, or a person who also gives it back its port below 1024. */
export type HostUpdateRestart = "self" | "manual" | "port";

/** The one message a host answers an `update` stream with, once its install ended; hosts and clients of different releases share it, so it never changes. */
export type HostUpdateAnswer =
	| { ok: true; restart: HostUpdateRestart }
	| { ok: false; error: "unavailable" | "failed" };

export function encodeHostUpdateAnswer(answer: HostUpdateAnswer): string {
	return JSON.stringify(answer);
}

export function decodeHostUpdateAnswer(text: string): HostUpdateAnswer | null {
	const value = parsed(new TextEncoder().encode(text));
	if (!isRecord(value)) return null;
	const { ok, restart, error } = value;
	if (ok === true && (restart === "self" || restart === "manual" || restart === "port")) {
		return { ok, restart };
	}
	return ok === false && (error === "unavailable" || error === "failed") ? { ok, error } : null;
}
