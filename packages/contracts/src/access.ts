import type { MethodAccess } from "./methodAccess";
import type { AccessRelayLink } from "./relay";
import type { AccessScope, AccessScopedGrant } from "./share";

/** What a grant lets its holder do, each role including the ones before it. */
export const ACCESS_ROLES = ["viewer", "prompter", "full", "owner"] as const;
export type AccessRole = (typeof ACCESS_ROLES)[number];

export function isAccessRole(value: unknown): value is AccessRole {
	return typeof value === "string" && (ACCESS_ROLES as readonly string[]).includes(value);
}

/** The highest `METHOD_POLICIES` access level each role reaches. */
export const ROLE_METHOD_ACCESS: { readonly [R in AccessRole]: MethodAccess } = {
	viewer: "read",
	prompter: "write",
	full: "execute",
	owner: "admin",
};

/** Who a connection acts as, as the client sees it: the owner-token holder, a person's device, or nobody. */
export interface AccessPrincipalSummary {
	kind: "owner" | "person" | "anonymous";
	personId?: string;
	name?: string;
	/** The role the principal holds on the whole host, or null when it holds none. */
	role: AccessRole | null;
	/** Its live grants on one project, workspace or chat, from `SHARE_PROTOCOL_VERSION`. */
	grants?: AccessScopedGrant[];
}

export interface AccessDevice {
	id: string;
	name: string;
	createdAt: number;
	lastSeenAt?: number;
}

export interface AccessPerson {
	id: string;
	name: string;
	createdAt: number;
	role: AccessRole | null;
	/** The host's owner person, created on first need; it cannot be removed or given another role. */
	owner: boolean;
	devices: AccessDevice[];
	/** The tailnet logins that sign this person in without a device key, when they have any. */
	tailnetLogins?: string[];
	/** Their live grants on one project, workspace or chat, from `SHARE_PROTOCOL_VERSION`. */
	grants?: AccessScopedGrant[];
}

/** A device that opened an invite needing approval, or a new tailnet login, waiting for an owner. */
export interface PendingJoin {
	id: string;
	personName: string;
	/** The joining device's name; for a tailnet login its machine, empty when `tailscale serve` named none. */
	deviceName: string;
	/** Present when approval adds a device to this existing person: it gets all their access, besides `role` on `scope`. */
	forPersonId?: string;
	role: AccessRole;
	/** The six digits both the joining device and the owner see, from the join handshake; absent for a tailnet login. */
	code?: string;
	/** The tailnet login asking to join, which WhoIs or `tailscale serve` vouched for. */
	tailnetLogin?: string;
	/** What a share invite grants `role` on, instead of the whole host. */
	scope?: AccessScope;
	/** When the share's access ends, once approved; absent, never. */
	grantExpiresAt?: number;
	createdAt: number;
	expiresAt: number;
}

export interface AccessInviteSummary {
	id: string;
	role: AccessRole;
	forPersonId?: string;
	requireApproval: boolean;
	name?: string;
	/** A share invite grants `role` on this scope only. */
	scope?: AccessScope;
	/** When the access a share invite grants ends; absent: never. */
	grantExpiresAt?: number;
	createdAt: number;
	expiresAt: number;
}

/** What a tailnet login that is nobody yet becomes: a join the owner approves, or a person with that role. */
export const TAILNET_NEW_PEOPLE = ["ask", "viewer", "prompter", "full"] as const;
export type TailnetNewPeople = (typeof TAILNET_NEW_PEOPLE)[number];

export function isTailnetNewPeople(value: unknown): value is TailnetNewPeople {
	return typeof value === "string" && (TAILNET_NEW_PEOPLE as readonly string[]).includes(value);
}

/** The role an approved tailnet join gets when new tailnet people are asked about. */
export const TAILNET_APPROVED_ROLE: AccessRole = "viewer";

/** Tailscale mode, from `TAILSCALE_PROTOCOL_VERSION`. */
export interface AccessTailscaleSettings {
	/** Attribute a request from the tailnet to the person its login belongs to. */
	enabled: boolean;
	newPeople: TailnetNewPeople;
	/** Trust the login `tailscale serve` passes on, from a loopback peer only. */
	serve: boolean;
}

/** `access.setTailscale`: the fields to change; `ownerLogins` replaces the owner person's tailnet logins. */
export interface AccessTailscaleParams {
	enabled?: boolean;
	newPeople?: TailnetNewPeople;
	serve?: boolean;
	ownerLogins?: string[];
}

/** `access.tailscaleStatus`: whether a logged-in tailscaled runs next to the host. */
export interface AccessTailscaleStatus {
	available: boolean;
	selfDnsName?: string;
	tailnet?: string;
}

/** What an anonymous tailnet request learns from whoami: its login waits for an owner, or was refused. */
export interface AccessTailnetWait {
	loginName: string;
	status: "pending" | "denied";
}

export const TAILNET_LOGIN_MAX_LENGTH = 256;

/** A tailnet login as the host keys it: trimmed, lowercased, without spaces or control characters; else null. */
export function normalizeTailnetLogin(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const login = value.trim().toLowerCase();
	if (login.length === 0 || login.length > TAILNET_LOGIN_MAX_LENGTH) return null;
	for (let index = 0; index < login.length; index += 1) {
		const code = login.charCodeAt(index);
		if (code <= 32 || code === 127) return null;
	}
	return login;
}

/** `access.state` and the `access.changed` push: everything Settings → People & devices shows. */
export interface AccessState {
	hostId: string;
	fingerprint: string;
	/** What claim and invite links carry as `ACCESS_LINK_FINGERPRINT_KEY`: base64url SHA-256 of the raw host key. */
	linkFingerprint: string;
	hostName: string;
	/** The origins people reach this host at (`https://…`), first preferred; empty when only the page's own origin is known. */
	publicUrls: string[];
	people: AccessPerson[];
	pending: PendingJoin[];
	invites: AccessInviteSummary[];
	tailscale: AccessTailscaleSettings;
	/** The host runs behind a reverse proxy, which could pass on anybody's `tailscale serve` headers: serve trust stays off. */
	behindProxy?: true;
	/** The relay this host keeps a link to, from `RELAY_PROTOCOL_VERSION`. */
	relay?: AccessRelayLink;
}

export interface AccessInviteParams {
	role: AccessRole;
	forPersonId?: string;
	/** Defaults to true: the owner approves the joining device after comparing its code. */
	requireApproval?: boolean;
	name?: string;
	/** Defaults to `INVITE_TTL_MINUTES.default`, at most `INVITE_TTL_MINUTES.max`. */
	ttlMinutes?: number;
	/** A share: grant `role` on this project, workspace or chat only, from `SHARE_PROTOCOL_VERSION`. */
	scope?: AccessScope;
	/** With a scope: the granted access ends this many minutes after the invite is created; absent, never. */
	grantTtlMinutes?: number;
}

/** A minted invite; `token` is shown once and travels only in a link's fragment. */
export interface AccessInviteCreated {
	inviteId: string;
	token: string;
	expiresAt: number;
}

/** `server.welcome.access`, from `ACCESS_PROTOCOL_VERSION`. */
export interface ServerWelcomeAccess {
	principal: AccessPrincipalSummary;
}

/** `access.viewToken`: reads one workspace folder for a cookie-less `/view/~<token>/…` page, briefly. */
export interface AccessViewTokenParams {
	workspaceId: string;
	/** The page the client opens; the token reads its folder and everything below it. */
	path: string;
}

export interface AccessViewToken {
	token: string;
	expiresAt: number;
}

/** The segment that starts a browser view URL's token: `/view/~<token>/<workspace>/<path>`. */
export const VIEW_TOKEN_PREFIX = "~";

export const INVITE_TTL_MINUTES = { default: 10, max: 7 * 24 * 60 } as const;
export const ACCESS_NAME_MAX_LENGTH = 64;

/** A person's or device's name as stored: trimmed, one line, at most `ACCESS_NAME_MAX_LENGTH`; else null. */
export function normalizeAccessName(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const name = value.replace(/\s+/g, " ").trim();
	if (name.length === 0 || name.length > ACCESS_NAME_MAX_LENGTH) return null;
	for (let index = 0; index < name.length; index += 1) {
		const code = name.charCodeAt(index);
		if (code <= 31 || code === 127) return null;
	}
	return name;
}

export const ACCESS_ROUTE = "/access/";
/** The non-simple header every `POST /access/*` carries, so a cross-site form cannot send one. */
export const ACCESS_REQUEST_HEADER = { name: "X-ThinkRail-Request", value: "access" } as const;
export const OWNER_TOKEN_PARAM = "owner";

/** The owner-session and device-session cookies of the host listening on `port`; it reads only its own. */
export function accessCookieNames(port: number): { owner: string; session: string } {
	return { owner: `tr_owner_${port}`, session: `tr_session_${port}` };
}

export const CLAIM_PATH = "/claim";
export const JOIN_PATH = "/join";
/** The fragment key a claim or invite link carries its token in; a fragment never reaches the host. */
export const ACCESS_LINK_TOKEN_KEY = "k";
/** The fragment key a link carries the host's key fingerprint in; a client checks it before it trusts the host. */
export const ACCESS_LINK_FINGERPRINT_KEY = "fp";
/** The fragment key that is `1` when a join link adds a device to an existing person, who keeps their name. */
export const ACCESS_LINK_DEVICE_KEY = "device";
/** The fragment key that proposes the name of the person an invite link is for. */
export const ACCESS_LINK_NAME_KEY = "name";

export const ACCESS_ERROR_CODES = [
	"invalid-request",
	"missing-header",
	"invalid-proof",
	"unknown-device",
	"device-registered",
	"unknown-token",
	"expired",
	"already-claimed",
	"unknown-join",
	"rate-limited",
	"too-large",
] as const;
export type AccessErrorCode = (typeof ACCESS_ERROR_CODES)[number];

export function isAccessErrorCode(value: unknown): value is AccessErrorCode {
	return typeof value === "string" && (ACCESS_ERROR_CODES as readonly string[]).includes(value);
}

/** `GET /access/whoami`. */
export interface AccessWhoami {
	hostId: string;
	fingerprint: string;
	hostName: string;
	/** The base64url raw Ed25519 public key every device proof is bound to. */
	hostPublicKey: string;
	/** The base64url raw X25519 static key of the host's end-to-end channel, pinned at pairing. */
	channelPublicKey: string;
	/** base64url Ed25519 signature by `hostPublicKey` binding `channelPublicKey` (`@thinkrail/channel`). */
	channelBinding: string;
	protocolVersion: number;
	/** As `AccessState.publicUrls`. */
	publicUrls: string[];
	principal: AccessPrincipalSummary;
	/** For an anonymous request from a tailnet login that waits for an owner or was refused. */
	tailnet?: AccessTailnetWait;
	/** The request is signed by this host's team gateway for another person: they open an invite through `POST /access/gateway-join`, without a device key. */
	gatewayGuest?: true;
	/** The request came through this host's team gateway, which signs a page in: one that lost its session loads again to go there. */
	viaGateway?: true;
	/** The principal is known by its tailnet login alone: a client holding a device key signs in with it first. */
	fromTailnet?: true;
}

/** `POST /access/claim-link`, host admin only: a fresh claim token while the host has no owner person. */
export interface AccessClaimLink {
	token: string;
	expiresAt: number;
	linkFingerprint: string;
}

/** `POST /access/owner-link`, host admin only: a link that pairs one more device as the owner person. */
export interface AccessOwnerLink {
	/** A claim while the host has no owner person, else an invite for the owner person without approval. */
	kind: "claim" | "join";
	token: string;
	expiresAt: number;
	linkFingerprint: string;
}

/** `GET /access/challenge`: single use, short-lived. */
export interface AccessChallenge {
	challenge: string;
	expiresAt: number;
}

/** `POST /access/session`: the device signs `sessionTranscript`. */
export interface AccessSessionRequest {
	devicePublicKey: string;
	challenge: string;
	signature: string;
}

/** `POST /access/claim`: the device signs `claimTranscript` and MACs `tokenMacInput` with the claim token. */
export interface AccessClaimRequest {
	tokenId: string;
	challenge: string;
	devicePublicKey: string;
	deviceName: string;
	personName: string;
	signature: string;
	mac: string;
}

/** `POST /access/join`: as a claim, over `joinTranscript`; no person name when the invite adds a device. */
export interface AccessJoinRequest {
	inviteId: string;
	challenge: string;
	devicePublicKey: string;
	deviceName: string;
	personName?: string;
	/** The page is signed in and only opens the shared chat: its person gets the share's grant, and no device is added. */
	signedIn?: true;
	signature: string;
	mac: string;
}

/** `POST /access/gateway-join`, gateway-signed: the invite token MACs `gatewayJoinTranscript`, and the grant goes to the gateway person's identity. */
export interface AccessGatewayJoinRequest {
	inviteId: string;
	challenge: string;
	personName?: string;
	mac: string;
}

export type AccessJoinResult =
	| { status: "pending"; joinId: string; expiresAt: number }
	| { status: "joined"; principal: AccessPrincipalSummary };

export type AccessJoinStatus = "pending" | "approved" | "denied" | "expired";

export interface AccessJoinStatusRequest {
	joinId: string;
}

export interface AccessJoinStatusResult {
	status: AccessJoinStatus;
}

/** The answer of a successful `POST /access/session` or `/access/claim`. */
export interface AccessSignedIn {
	principal: AccessPrincipalSummary;
}

export interface AccessErrorBody {
	error: AccessErrorCode;
}

/** The byte length of every key, challenge and token id in an access proof. */
export const ACCESS_KEY_BYTES = 32;

const BASE64URL = /^[A-Za-z0-9_-]*$/;

export function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Decodes unpadded base64url, or returns null for anything else. */
export function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> | null {
	if (!BASE64URL.test(text) || text.length % 4 === 1) return null;
	try {
		const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
		const bytes = new Uint8Array(new ArrayBuffer(binary.length));
		for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
		return bytes;
	} catch {
		return null;
	}
}

/** Whether `text` is the unpadded base64url of exactly `ACCESS_KEY_BYTES` bytes. */
export function isAccessKey(text: unknown): text is string {
	return typeof text === "string" && base64UrlToBytes(text)?.length === ACCESS_KEY_BYTES;
}

function key(text: string): Uint8Array {
	const bytes = base64UrlToBytes(text);
	if (bytes?.length !== ACCESS_KEY_BYTES) throw new Error("not a 32-byte base64url value");
	return bytes;
}

function transcript(purpose: string, ...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
	const domain = new TextEncoder().encode(`thinkrail/${purpose}/v1`);
	const length = parts.reduce((total, part) => total + part.length, domain.length);
	const out = new Uint8Array(new ArrayBuffer(length));
	out.set(domain);
	let offset = domain.length;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

/** What a known device signs to sign in: bound to the host's key and its single-use challenge. */
export function sessionTranscript(
	hostPublicKey: string,
	challenge: string,
): Uint8Array<ArrayBuffer> {
	return transcript("session", key(hostPublicKey), key(challenge));
}

/** What a device signs to claim a fresh host, bound to the claim token by its id. */
export function claimTranscript(
	hostPublicKey: string,
	challenge: string,
	tokenId: string,
): Uint8Array<ArrayBuffer> {
	return transcript("claim", key(hostPublicKey), key(challenge), key(tokenId));
}

/** What a device signs to join through an invite, bound to the invite by its id. */
export function joinTranscript(
	hostPublicKey: string,
	challenge: string,
	inviteId: string,
): Uint8Array<ArrayBuffer> {
	return transcript("join", key(hostPublicKey), key(challenge), key(inviteId));
}

/** What a gateway person's join is bound to: the HMAC input keyed by the invite token, and, hashed, the join code. */
export function gatewayJoinTranscript(
	hostPublicKey: string,
	challenge: string,
	inviteId: string,
): Uint8Array<ArrayBuffer> {
	return transcript("gateway-join", key(hostPublicKey), key(challenge), key(inviteId));
}

/** The HMAC-SHA256 input, keyed by the link's token, proving the device read the token without sending it. */
export function tokenMacInput(devicePublicKey: string, challenge: string): Uint8Array<ArrayBuffer> {
	const device = key(devicePublicKey);
	const nonce = key(challenge);
	const out = new Uint8Array(new ArrayBuffer(device.length + nonce.length));
	out.set(device);
	out.set(nonce, device.length);
	return out;
}

/** The join handshake both screens hash into the six-digit code (`joinCode`). */
export function joinCodeInput(
	hostPublicKey: string,
	challenge: string,
	inviteId: string,
	devicePublicKey: string,
): Uint8Array<ArrayBuffer> {
	return transcript(
		"join-code",
		key(hostPublicKey),
		key(challenge),
		key(inviteId),
		key(devicePublicKey),
	);
}

/** Six decimal digits from the first four bytes of the handshake's SHA-256. */
export function joinCode(digest: Uint8Array): string {
	if (digest.length < 4) throw new Error("join code digest too short");
	const value =
		((digest[0] ?? 0) * 0x1000000 +
			((digest[1] ?? 0) << 16) +
			((digest[2] ?? 0) << 8) +
			(digest[3] ?? 0)) %
		1_000_000;
	return value.toString().padStart(6, "0");
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const HOST_ID_LENGTH = 16;

/** A host's id: the first 16 lowercase base32 characters of its raw public key's SHA-256. */
export function hostIdOfDigest(digest: Uint8Array): string {
	let bits = 0;
	let value = 0;
	let out = "";
	for (const byte of digest) {
		value = ((value << 8) | byte) & 0xffff;
		bits += 8;
		while (bits >= 5 && out.length < HOST_ID_LENGTH) {
			out += BASE32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (out.length < HOST_ID_LENGTH) throw new Error("host key digest too short");
	return out;
}

/** What a person compares by eye: the first 8 bytes of the raw public key's SHA-256 as four hex groups. */
export function hostFingerprintOfDigest(digest: Uint8Array): string {
	if (digest.length < 8) throw new Error("host key digest too short");
	const hex = Array.from(digest.subarray(0, 8), (byte) => byte.toString(16).padStart(2, "0"));
	return (hex.join("").toUpperCase().match(/.{4}/g) ?? []).join(" ");
}

/** The URL's path and query as a `Location` that stays on the origin: a browser reads `//host` as another one. */
export function sameOriginPath(url: URL): string {
	return `${url.pathname.replace(/^[/\\]+/, "/")}${url.search}`;
}
