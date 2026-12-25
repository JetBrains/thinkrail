import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { normalizeAccessName } from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { readSecretFile } from "@thinkrail/shared/secretFile";
import { ANONYMOUS, liveGrants, type Principal } from "../access";
import type { PeopleState } from "./flows";
import type { StoredPerson } from "./store";

export const GATEWAY_KEY_PREFIX = "gateway:";
/** How far a signed principal's timestamp may stray from this host's clock. */
export const GATEWAY_MAX_SKEW_MS = 60_000;
const NONCE_RETENTION_MS = 2 * GATEWAY_MAX_SKEW_MS;
const MAX_LIVE_NONCES = 100_000;
const HEADER_VERSION = "v1";
const MAC_DOMAIN = "thinkrail/gateway-principal/v1";
const SECRET_BYTES = 32;
const NONCE_BYTES = 16;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** What `--gateway-secret-file` holds: whom the host runs for, and the key its gateway signs with. */
export interface GatewayLink {
	readonly personId: string;
	readonly name: string;
	readonly secret: string;
}

export const gatewayKey = (personId: string): string => `${GATEWAY_KEY_PREFIX}${personId}`;

/** Whether a principal's `deviceId` is a gateway person's key. */
export const isGatewayKey = (deviceId: string | undefined): deviceId is string =>
	deviceId?.startsWith(GATEWAY_KEY_PREFIX) ?? false;

export function newGatewaySecret(): string {
	return randomBytes(SECRET_BYTES).toString("base64url");
}

export function encodeGatewayLink(link: GatewayLink): string {
	return `${JSON.stringify({ version: 1, ...link })}\n`;
}

export function parseGatewayLink(text: string): GatewayLink | null {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return null;
	}
	if (typeof value !== "object" || value === null) return null;
	const { version, personId, name, secret } = value as Record<string, unknown>;
	if (version !== 1 || typeof personId !== "string" || personId === "") return null;
	if (typeof secret !== "string" || !BASE64URL.test(secret)) return null;
	if (Buffer.from(secret, "base64url").length !== SECRET_BYTES) return null;
	return { personId, name: normalizeAccessName(name) ?? "Owner", secret };
}

/** Reads the gateway link a person's host was started with; a missing or malformed file is refused. */
export function readGatewayLink(path: string): GatewayLink {
	const link = parseGatewayLink(readSecretFile(path) ?? "");
	if (!link) throw new CodedError("GATEWAY_LINK_INVALID", `${path} is not a gateway secret file.`);
	return link;
}

export interface GatewayRequestHead {
	readonly method: string;
	/** The request target: path and query, as sent. */
	readonly path: string;
}

function macOf(
	secret: string,
	head: GatewayRequestHead,
	personId: string,
	at: string,
	nonce: string,
) {
	return createHmac("sha256", Buffer.from(secret, "base64url"))
		.update([MAC_DOMAIN, head.method.toUpperCase(), head.path, personId, at, nonce].join("\n"))
		.digest();
}

/** The header value naming `personId` for one request: HMAC over method, target, person, time and a nonce. */
export function signGatewayPrincipal(
	secret: string,
	head: GatewayRequestHead,
	personId: string,
	now: number = Date.now(),
): string {
	const at = String(Math.trunc(now));
	const nonce = randomBytes(NONCE_BYTES).toString("base64url");
	const mac = macOf(secret, head, personId, at, nonce).toString("base64url");
	return [HEADER_VERSION, Buffer.from(personId).toString("base64url"), at, nonce, mac].join(".");
}

/** Checks gateway-signed principals for one host: right key, fresh, and each nonce once. */
export class GatewayVerifier {
	readonly #secret: string;
	readonly #now: () => number;
	readonly #nonces = new Map<string, number>();

	constructor(secret: string, now: () => number = Date.now) {
		this.#secret = secret;
		this.#now = now;
	}

	#forgetExpired(now: number): void {
		for (const [nonce, seenAt] of this.#nonces) {
			if (now - seenAt < NONCE_RETENTION_MS) break;
			this.#nonces.delete(nonce);
		}
	}

	/** The signed person id, or null for a malformed, foreign, stale or replayed header. */
	verify(header: string, head: GatewayRequestHead): string | null {
		const parts = header.split(".");
		if (parts.length !== 5) return null;
		const [version, encodedPerson = "", at = "", nonce = "", mac = ""] = parts;
		if (version !== HEADER_VERSION || !/^\d{1,16}$/.test(at)) return null;
		if (!BASE64URL.test(encodedPerson) || !BASE64URL.test(nonce) || !BASE64URL.test(mac)) {
			return null;
		}
		const now = this.#now();
		if (Math.abs(now - Number(at)) > GATEWAY_MAX_SKEW_MS) return null;
		const personId = Buffer.from(encodedPerson, "base64url").toString("utf8");
		const expected = macOf(this.#secret, head, personId, at, nonce);
		const given = Buffer.from(mac, "base64url");
		if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
		this.#forgetExpired(now);
		if (this.#nonces.has(nonce) || this.#nonces.size >= MAX_LIVE_NONCES) return null;
		this.#nonces.set(nonce, now);
		return personId;
	}
}

function gatewayPrincipal(state: PeopleState, person: StoredPerson, key: string): Principal {
	const grants = liveGrants(person.grants, state.now());
	if (grants.length === 0) return ANONYMOUS;
	return {
		id: person.id,
		kind: "person",
		grants,
		personId: person.id,
		deviceId: key,
		generation: state.store.generation(person.id),
	};
}

/** The person holding a gateway person's key on this host while a grant of theirs is live, else nobody. */
export function gatewayKeyPrincipal(state: PeopleState, key: string): Principal {
	const person = state.store.findByIdentity(key);
	return person ? gatewayPrincipal(state, person, key) : ANONYMOUS;
}

/** A gateway-spawned host's owner person exists from its first boot, named as the gateway names them. */
export function bindGatewayOwner(state: PeopleState, link: GatewayLink): void {
	if (state.store.hasOwner()) return;
	state.store.addPerson({ name: link.name, role: "owner", owner: true });
}
