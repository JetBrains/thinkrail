import { createHash } from "node:crypto";
import { hostname } from "node:os";
import {
	type AccessChallenge,
	type AccessErrorCode,
	type AccessJoinResult,
	type AccessJoinStatusResult,
	type AccessPrincipalSummary,
	type AccessScopedGrant,
	type AccessTailnetWait,
	type AccessViewToken,
	type AccessWhoami,
	base64UrlToBytes,
	bytesToBase64Url,
	claimTranscript,
	type GatewayGuest,
	gatewayJoinTranscript,
	isAccessKey,
	joinCode,
	joinCodeInput,
	joinTranscript,
	normalizeAccessName,
	sessionTranscript,
} from "@thinkrail/contracts";
import {
	ANONYMOUS,
	type Grant,
	hasHostAccess,
	hasLapsed,
	hostRoleOf,
	LOCAL_OWNER,
	liveGrants,
	type Principal,
	ROLE_ACCESS,
	type Role,
} from "../access";
import { Challenges } from "./challenges";
import { HostChannelKey } from "./channelKey";
import { type GatewayLink, gatewayKey, gatewayKeyPrincipal, isGatewayKey } from "./gateway";
import { GuestApprovals } from "./guestApprovals";
import { type HostIdentity, loadIdentity, verifySignature } from "./identity";
import { type DeviceJoinRecord, type GatewayJoinRecord, Joins } from "./joins";
import { OwnerToken } from "./ownerToken";
import { OwnerSessions, Sessions } from "./sessions";
import { type DeviceInput, PeopleStore, type StoredPerson } from "./store";
import { admitTailnet, isTailnetKey, tailnetKeyPrincipal } from "./tailnet";
import {
	ClaimTokens,
	type Invite,
	Invites,
	type LinkToken,
	verifyLinkMac,
	verifyTokenMac,
} from "./tokens";
import { type ViewHolder, ViewTokens, viewFolderOf } from "./viewTokens";

const ED25519_SIGNATURE_BYTES = 64;

/** Everything the access flows read and change; one per host process and data dir. */
export interface PeopleState {
	readonly identity: HostIdentity;
	readonly channelKey: HostChannelKey;
	readonly store: PeopleStore;
	readonly ownerToken: OwnerToken;
	readonly challenges: Challenges;
	readonly claims: ClaimTokens;
	readonly invites: Invites;
	readonly joins: Joins;
	readonly sessions: Sessions;
	readonly ownerSessions: OwnerSessions;
	readonly viewTokens: ViewTokens;
	readonly guestApprovals: GuestApprovals;
	readonly hostName: string;
	readonly now: () => number;
}

export interface PeopleStateOptions {
	readonly now?: () => number;
	readonly env?: NodeJS.ProcessEnv;
	readonly hostName?: string;
}

export function createPeopleState(dir: string, options: PeopleStateOptions = {}): PeopleState {
	const now = options.now ?? Date.now;
	const identity = loadIdentity(dir);
	return {
		identity,
		channelKey: new HostChannelKey(dir, identity),
		store: new PeopleStore(dir, now),
		ownerToken: new OwnerToken(dir, options.env),
		challenges: new Challenges(now),
		claims: new ClaimTokens(now),
		invites: new Invites(now),
		joins: new Joins(now),
		sessions: new Sessions(now),
		ownerSessions: new OwnerSessions(),
		viewTokens: new ViewTokens(now),
		guestApprovals: new GuestApprovals(dir, now),
		hostName: options.hostName ?? hostname(),
		now,
	};
}

/** What a change ended, so the host can close the connections it carried. */
export type Revoked =
	| { readonly deviceId: string }
	| { readonly personId: string }
	| { readonly signInIds: readonly string[] }
	| { readonly ownerToken: true }
	| { readonly tailnet: true };

/** A refused access request: an expected outcome named by a closed code, never reported as a fault. */
export class AccessFlowError extends Error {
	readonly code: AccessErrorCode;

	constructor(code: AccessErrorCode) {
		super(`access refused: ${code}`);
		this.name = "AccessFlowError";
		this.code = code;
	}
}

/** The credentials one request carries; the owner token or an owner session wins over a device session. */
export interface AccessCredentials {
	readonly ownerTokens?: readonly (string | null | undefined)[];
	readonly ownerSession?: string | null;
	readonly session?: string | null;
}

function personPrincipal(
	state: PeopleState,
	person: StoredPerson,
	deviceId?: string,
	signInId?: string,
): Principal {
	return {
		id: person.id,
		kind: "person",
		grants: liveGrants(person.grants, state.now()),
		personId: person.id,
		...(deviceId === undefined ? {} : { deviceId }),
		...(signInId === undefined ? {} : { signInId }),
		generation: state.store.generation(person.id),
	};
}

const ownerPrincipal = (state: PeopleState, signInId?: string): Principal => ({
	...LOCAL_OWNER,
	...(signInId === undefined ? {} : { signInId }),
	generation: state.ownerToken.generation,
});

/** Whether nothing revoked, removed, re-roled, rotated, signed out or outlived the principal's access since it was resolved. */
export function isCurrentPrincipal(state: PeopleState, principal: Principal): boolean {
	const { signInId } = principal;
	if (
		signInId !== undefined &&
		!state.sessions.has(signInId) &&
		!state.ownerSessions.has(signInId)
	) {
		return false;
	}
	if (principal.kind === "owner") return principal.generation === state.ownerToken.generation;
	if (hasLapsed(principal, state.now())) return false;
	const { personId, deviceId } = principal;
	if (personId === undefined) return true;
	if (principal.generation !== state.store.generation(personId)) return false;
	return (
		deviceId === undefined ||
		isTailnetKey(deviceId) ||
		isGatewayKey(deviceId) ||
		state.store.findDevice(deviceId)?.person.id === personId
	);
}

export function principalFor(state: PeopleState, credentials: AccessCredentials): Principal {
	if (credentials.ownerTokens?.some((token) => state.ownerToken.matches(token))) {
		return ownerPrincipal(state);
	}
	const ownerSignInId = state.ownerSessions.idOf(credentials.ownerSession);
	if (ownerSignInId !== undefined) return ownerPrincipal(state, ownerSignInId);
	if (!credentials.session) return ANONYMOUS;
	const session = state.sessions.resolve(credentials.session);
	if (!session) return ANONYMOUS;
	const found = state.store.findDevice(session.deviceId);
	if (!found || found.person.id !== session.personId) {
		state.sessions.drop(credentials.session);
		return ANONYMOUS;
	}
	state.store.touch(found.device.id);
	return personPrincipal(state, found.person, found.device.id, session.id);
}

/** `access.viewToken`: lends the principal's read access to the folder of `path`, for a short while. */
export function mintViewToken(
	state: PeopleState,
	principal: Principal,
	workspaceId: string,
	path: string,
): AccessViewToken {
	const signIn = principal.signInId === undefined ? {} : { signInId: principal.signInId };
	const holder: ViewHolder | null =
		principal.kind === "owner"
			? { owner: true, ...signIn }
			: principal.personId !== undefined && principal.deviceId !== undefined
				? { personId: principal.personId, deviceId: principal.deviceId, ...signIn }
				: null;
	if (holder === null) throw new Error("Only a signed-in principal can open a browser view.");
	const folder = typeof path === "string" ? viewFolderOf(path) : null;
	if (typeof workspaceId !== "string" || workspaceId === "" || folder === null) {
		throw new Error("Invalid browser view path.");
	}
	return state.viewTokens.mint(holder, workspaceId, folder);
}

/** Who a `/view/~<token>/<workspace>/<path>` request reads as: its token's holder, if it covers that file. */
export function viewPrincipal(
	state: PeopleState,
	token: string,
	workspaceId: string,
	path: string,
): Principal {
	const holder = state.viewTokens.holderFor(token, workspaceId, path);
	if (!holder) return ANONYMOUS;
	if ("owner" in holder) return ownerPrincipal(state);
	if (isTailnetKey(holder.deviceId)) return tailnetKeyPrincipal(state, holder.deviceId);
	if (isGatewayKey(holder.deviceId)) return gatewayKeyPrincipal(state, holder.deviceId);
	const found = state.store.findDevice(holder.deviceId);
	return found ? personPrincipal(state, found.person, found.device.id) : ANONYMOUS;
}

/** A request the host's gateway signed for `personId`: the person the host runs for is its owner. */
export function attributeGateway(
	state: PeopleState,
	link: GatewayLink,
	personId: string,
): Principal {
	return personId === link.personId
		? ownerPrincipal(state)
		: gatewayKeyPrincipal(state, gatewayKey(personId));
}

/** The principal a channel's device acts as, or null when the key belongs to no device on this host. */
export function devicePrincipal(state: PeopleState, devicePublicKey: string): Principal | null {
	const found = state.store.findDeviceByKey(devicePublicKey);
	return found ? personPrincipal(state, found.person, found.device.id) : null;
}

/** A device reached the host over a live connection that proved nothing new (a channel). */
export function deviceSeen(state: PeopleState, deviceId: string): void {
	state.store.touch(deviceId);
}

/** The live grants on one project, workspace or chat, as the wire shows them. */
export function scopedGrantsOf(grants: readonly Grant[], now: number): AccessScopedGrant[] {
	const scoped: AccessScopedGrant[] = [];
	for (const grant of liveGrants(grants, now)) {
		if (grant.on === "host") continue;
		const { kind, id } = grant.on;
		if (kind !== "project" && kind !== "workspace" && kind !== "session") continue;
		scoped.push({
			role: grant.role,
			scope: { kind, id },
			...(grant.expiresAt !== undefined ? { expiresAt: grant.expiresAt } : {}),
		});
	}
	return scoped;
}

export function summaryOf(state: PeopleState, principal: Principal): AccessPrincipalSummary {
	if (principal.kind === "anonymous") return { kind: "anonymous", role: null };
	const personId = principal.personId ?? state.store.ownerPersonId();
	const person = personId === undefined ? undefined : state.store.person(personId);
	const now = state.now();
	const grants = scopedGrantsOf(principal.grants, now);
	return {
		kind: principal.kind,
		...(person ? { personId: person.id, name: person.name } : {}),
		role: hostRoleOf(principal, now),
		...(grants.length > 0 ? { grants } : {}),
	};
}

/** What whoami adds: an anonymous request's tailnet login's wait, or that the gateway signed it for another of its people. */
export interface WhoamiExtras {
	readonly tailnet?: AccessTailnetWait;
	readonly gatewayGuest?: boolean;
	readonly viaGateway?: boolean;
}

export async function whoami(
	state: PeopleState,
	principal: Principal,
	protocolVersion: number,
	publicUrls: readonly string[],
	{ tailnet, gatewayGuest, viaGateway }: WhoamiExtras = {},
): Promise<AccessWhoami> {
	const channel = await state.channelKey.keys();
	return {
		hostId: state.identity.hostId,
		fingerprint: state.identity.fingerprint,
		hostName: state.hostName,
		hostPublicKey: state.identity.publicKey,
		channelPublicKey: bytesToBase64Url(channel.staticPublicKey),
		channelBinding: bytesToBase64Url(channel.binding),
		protocolVersion,
		publicUrls: [...publicUrls],
		principal: summaryOf(state, principal),
		...(tailnet && principal.kind === "anonymous" ? { tailnet } : {}),
		...(gatewayGuest ? { gatewayGuest: true as const } : {}),
		...(viaGateway ? { viaGateway: true as const } : {}),
		...(isTailnetKey(principal.deviceId) ? { fromTailnet: true as const } : {}),
	};
}

export function issueChallenge(state: PeopleState): AccessChallenge {
	return state.challenges.issue();
}

/** A fresh claim link token while the host has no owner person, else null. */
export function mintClaimToken(state: PeopleState): LinkToken | null {
	return state.store.hasOwner() ? null : state.claims.mint();
}

/** The claim token still waiting to be used while the host has no owner person, else null. */
export function liveClaimToken(state: PeopleState): LinkToken | null {
	return state.store.hasOwner() ? null : state.claims.live();
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function field(body: Record<string, unknown>, name: string): string {
	const value = body[name];
	if (typeof value !== "string") throw new AccessFlowError("invalid-request");
	return value;
}

function keyField(body: Record<string, unknown>, name: string): string {
	const value = field(body, name);
	if (!isAccessKey(value)) throw new AccessFlowError("invalid-request");
	return value;
}

function nameField(body: Record<string, unknown>, name: string): string {
	const value = normalizeAccessName(body[name]);
	if (value === null) throw new AccessFlowError("invalid-request");
	return value;
}

interface DeviceProof {
	readonly devicePublicKey: string;
	readonly challenge: string;
	readonly signature: Uint8Array;
}

function proofOf(body: unknown): { body: Record<string, unknown>; proof: DeviceProof } {
	if (!isRecord(body)) throw new AccessFlowError("invalid-request");
	const signature = base64UrlToBytes(field(body, "signature"));
	if (signature?.length !== ED25519_SIGNATURE_BYTES) throw new AccessFlowError("invalid-request");
	return {
		body,
		proof: {
			devicePublicKey: keyField(body, "devicePublicKey"),
			challenge: keyField(body, "challenge"),
			signature,
		},
	};
}

/** Uses the challenge up first, so a failed or replayed proof can never be retried with it. */
function verifyProof(state: PeopleState, proof: DeviceProof, transcript: Uint8Array): void {
	if (!state.challenges.consume(proof.challenge)) throw new AccessFlowError("invalid-proof");
	if (!verifySignature(proof.devicePublicKey, transcript, proof.signature)) {
		throw new AccessFlowError("invalid-proof");
	}
}

export interface SignedIn {
	readonly principal: Principal;
	readonly session: { readonly value: string; readonly expiresAt: number };
}

/** `POST /access/session`: a registered device signs the host's challenge. No other flow makes a session. */
export function signIn(state: PeopleState, body: unknown): SignedIn {
	const { proof } = proofOf(body);
	verifyProof(state, proof, sessionTranscript(state.identity.publicKey, proof.challenge));
	const found = state.store.findDeviceByKey(proof.devicePublicKey);
	if (!found) throw new AccessFlowError("unknown-device");
	state.store.touch(found.device.id);
	return {
		principal: personPrincipal(state, found.person, found.device.id),
		session: state.sessions.create(found.person.id, found.device.id),
	};
}

function tokenOrRefuse<T>(lookup: T | "expired" | "unknown"): T {
	if (lookup === "unknown") throw new AccessFlowError("unknown-token");
	if (lookup === "expired") throw new AccessFlowError("expired");
	return lookup;
}

function refuseRegistered(state: PeopleState, devicePublicKey: string): void {
	if (state.store.findDeviceByKey(devicePublicKey)) throw new AccessFlowError("device-registered");
}

/** `POST /access/claim`: the first device of a host without an owner becomes the owner person's. */
export function claim(state: PeopleState, input: unknown): Principal {
	const { body, proof } = proofOf(input);
	const tokenId = keyField(body, "tokenId");
	const mac = field(body, "mac");
	const personName = nameField(body, "personName");
	const deviceName = nameField(body, "deviceName");
	if (state.store.hasOwner()) throw new AccessFlowError("already-claimed");
	const claimToken = tokenOrRefuse(state.claims.find(tokenId));
	verifyProof(state, proof, claimTranscript(state.identity.publicKey, proof.challenge, tokenId));
	if (!verifyTokenMac(claimToken.token, proof.devicePublicKey, proof.challenge, mac)) {
		throw new AccessFlowError("invalid-proof");
	}
	refuseRegistered(state, proof.devicePublicKey);
	const owner = state.store.addPerson({
		name: personName,
		role: "owner",
		owner: true,
		device: { name: deviceName, publicKey: proof.devicePublicKey },
	});
	state.claims.consume();
	return personPrincipal(state, owner, owner.devices[0]?.id);
}

function joinCodeOf(state: PeopleState, proof: DeviceProof, inviteId: string): string {
	const input = joinCodeInput(
		state.identity.publicKey,
		proof.challenge,
		inviteId,
		proof.devicePublicKey,
	);
	return joinCode(createHash("sha256").update(input).digest());
}

type AdmittedJoin = Pick<
	DeviceJoinRecord,
	| "forPersonId"
	| "grantOnly"
	| "personName"
	| "role"
	| "deviceName"
	| "devicePublicKey"
	| "scope"
	| "grantExpiresAt"
>;

function shareGrant(
	join: Pick<AdmittedJoin, "role" | "scope" | "grantExpiresAt">,
): Grant | undefined {
	if (!join.scope) return undefined;
	return {
		role: join.role,
		on: join.scope,
		...(join.grantExpiresAt !== undefined ? { expiresAt: join.grantExpiresAt } : {}),
	};
}

/** Adds the grant (and a device) to someone already on this host, whose connections still carry what they held before. The grant is written last, once their approvals there are gone. */
function regrant(
	state: PeopleState,
	personId: string,
	grant: Grant,
	device?: DeviceInput,
): Revoked {
	state.guestApprovals.resetPerson(
		personId,
		grant.on !== "host" && grant.on.kind === "session" ? grant.on.id : undefined,
	);
	if (device) state.store.addDevice(personId, device, grant);
	else state.store.addGrant(personId, grant);
	return { personId };
}

interface Admitted {
	readonly personId: string;
	readonly revoked?: Revoked;
}

function admit(state: PeopleState, join: AdmittedJoin): Admitted {
	const grant = shareGrant(join);
	const { forPersonId: personId } = join;
	const registered = state.store.findDeviceByKey(join.devicePublicKey);
	if (registered && registered.person.id !== personId) {
		throw new AccessFlowError("device-registered");
	}
	const device = { name: join.deviceName, publicKey: join.devicePublicKey };
	if (personId === undefined) {
		const added = state.store.addPerson({
			name: join.personName,
			role: join.role,
			...(grant && grant.on !== "host" ? { on: grant.on } : {}),
			...(grant?.expiresAt !== undefined ? { expiresAt: grant.expiresAt } : {}),
			device,
		});
		return { personId: added.id };
	}
	if (!state.store.person(personId)) throw new AccessFlowError("unknown-token");
	const added = registered || join.grantOnly ? undefined : device;
	if (grant) return { personId, revoked: regrant(state, personId, grant, added) };
	if (added) state.store.addDevice(personId, added);
	return { personId };
}

export interface Joined {
	readonly result: AccessJoinResult;
	readonly revoked?: Revoked;
}

/** The host role someone already holds that covers all a share would give them, or null. */
const coveringRole = (state: PeopleState, principal: Principal, invite: Invite): Role | null =>
	invite.scope !== undefined &&
	invite.forPersonId === undefined &&
	hasHostAccess(principal, ROLE_ACCESS[invite.role], state.now())
		? hostRoleOf(principal, state.now())
		: null;

/** `POST /access/join`: a device opened an invite; it waits for approval unless none is needed. Whoever is already known here (a registered device, or a page `signedIn` as `principal`) opens a share as themselves, and no device is added. Any other new device on somebody's request is paired with them, always after approval: it gets all their access, not just the share's. */
export function join(state: PeopleState, input: unknown, principal: Principal = ANONYMOUS): Joined {
	const { body, proof } = proofOf(input);
	const inviteId = keyField(body, "inviteId");
	const mac = field(body, "mac");
	const deviceName = nameField(body, "deviceName");
	const invite: Invite = tokenOrRefuse(state.invites.find(inviteId));
	verifyProof(state, proof, joinTranscript(state.identity.publicKey, proof.challenge, inviteId));
	if (!verifyTokenMac(invite.token, proof.devicePublicKey, proof.challenge, mac)) {
		throw new AccessFlowError("invalid-proof");
	}
	const registered = invite.scope ? state.store.findDeviceByKey(proof.devicePublicKey) : undefined;
	if (!registered) refuseRegistered(state, proof.devicePublicKey);
	const current = registered
		? personPrincipal(state, registered.person, registered.device.id)
		: principal;
	const grantOnly = registered !== undefined || body.signedIn === true;
	const heldRole = coveringRole(state, current, invite);
	if (grantOnly && heldRole) {
		return { result: { status: "joined", principal: summaryOf(state, current) } };
	}
	const openerId =
		invite.scope && (registered || !invite.forPersonId) ? current.personId : undefined;
	if (grantOnly && openerId === undefined) throw new AccessFlowError("invalid-request");
	const forPersonId = openerId ?? invite.forPersonId;
	const person = forPersonId === undefined ? undefined : state.store.person(forPersonId);
	if (forPersonId !== undefined && !person) throw new AccessFlowError("unknown-token");
	const personName =
		person?.name ?? normalizeAccessName(body.personName) ?? normalizeAccessName(invite.name);
	if (!personName) throw new AccessFlowError("invalid-request");
	const request = {
		personName,
		deviceName: registered?.device.name ?? deviceName,
		devicePublicKey: proof.devicePublicKey,
		...(forPersonId ? { forPersonId } : {}),
		...(grantOnly ? { grantOnly: true as const } : {}),
		...(openerId && heldRole
			? { role: heldRole }
			: {
					role: invite.role,
					...(invite.scope ? { scope: invite.scope } : {}),
					...(invite.grantExpiresAt !== undefined ? { grantExpiresAt: invite.grantExpiresAt } : {}),
				}),
	};
	const pairsOpener = openerId !== undefined && !grantOnly;
	if (!invite.requireApproval && !pairsOpener) {
		const { personId, revoked } = admit(state, request);
		state.invites.delete(inviteId);
		const joined = state.store.person(personId);
		if (!joined) throw new AccessFlowError("unknown-token");
		return {
			result: { status: "joined", principal: summaryOf(state, personPrincipal(state, joined)) },
			...(revoked ? { revoked } : {}),
		};
	}
	const pending = state.joins.add({
		kind: "device",
		...request,
		code: joinCodeOf(state, proof, inviteId),
	});
	state.invites.delete(inviteId);
	return { result: { status: "pending", joinId: pending.id, expiresAt: pending.expiresAt } };
}

type AdmittedGatewayJoin = Pick<
	GatewayJoinRecord,
	"key" | "personName" | "role" | "scope" | "grantExpiresAt"
>;

function admitGateway(state: PeopleState, join: AdmittedGatewayJoin): Revoked | undefined {
	const grant = shareGrant(join);
	const existing = state.store.findByIdentity(join.key);
	if (existing) {
		if (!grant) throw new AccessFlowError("device-registered");
		return regrant(state, existing.id, grant);
	}
	state.store.addPerson({
		name: join.personName,
		role: join.role,
		...(grant && grant.on !== "host" ? { on: grant.on } : {}),
		...(grant?.expiresAt !== undefined ? { expiresAt: grant.expiresAt } : {}),
		identities: [join.key],
	});
	return undefined;
}

/** `POST /access/gateway-join`, signed by the host's gateway for `personId`: the invite's grant goes to their `gateway:` key, after approval unless none is needed. */
export function gatewayJoin(state: PeopleState, personId: string, input: unknown): Joined {
	if (!isRecord(input)) throw new AccessFlowError("invalid-request");
	const inviteId = keyField(input, "inviteId");
	const challenge = keyField(input, "challenge");
	const mac = field(input, "mac");
	const invite: Invite = tokenOrRefuse(state.invites.find(inviteId));
	if (!state.challenges.consume(challenge)) throw new AccessFlowError("invalid-proof");
	const transcript = gatewayJoinTranscript(state.identity.publicKey, challenge, inviteId);
	if (!verifyLinkMac(invite.token, transcript, mac)) throw new AccessFlowError("invalid-proof");
	if (invite.forPersonId !== undefined || invite.role === "owner") {
		throw new AccessFlowError("unknown-token");
	}
	const key = gatewayKey(personId);
	const current = gatewayKeyPrincipal(state, key);
	if (coveringRole(state, current, invite)) {
		return { result: { status: "joined", principal: summaryOf(state, current) } };
	}
	const existing = state.store.findByIdentity(key);
	if (existing && !invite.scope) throw new AccessFlowError("device-registered");
	const personName =
		existing?.name ?? normalizeAccessName(input.personName) ?? normalizeAccessName(invite.name);
	if (!personName) throw new AccessFlowError("invalid-request");
	const request: AdmittedGatewayJoin = {
		key,
		personName,
		role: invite.role,
		...(invite.scope ? { scope: invite.scope } : {}),
		...(invite.grantExpiresAt !== undefined ? { grantExpiresAt: invite.grantExpiresAt } : {}),
	};
	if (!invite.requireApproval) {
		const revoked = admitGateway(state, request);
		state.invites.delete(inviteId);
		return {
			result: { status: "joined", principal: summaryOf(state, gatewayKeyPrincipal(state, key)) },
			...(revoked ? { revoked } : {}),
		};
	}
	const pending = state.joins.add({
		kind: "gateway",
		...request,
		deviceName: "",
		code: joinCode(createHash("sha256").update(transcript).digest()),
	});
	state.invites.delete(inviteId);
	return { result: { status: "pending", joinId: pending.id, expiresAt: pending.expiresAt } };
}

/** What the host's gateway asks before it lets another of its people reach this host: a live grant of theirs here, or a live invite they opened. */
export function gatewayGuestOf(
	state: PeopleState,
	personId: string,
	inviteId: string | null,
): GatewayGuest {
	const person = state.store.findByIdentity(gatewayKey(personId));
	const granted = liveGrants(person?.grants ?? [], state.now()).length > 0;
	const invite = inviteId ? state.invites.find(inviteId) : "unknown";
	const invited =
		typeof invite === "object" && invite.forPersonId === undefined && invite.role !== "owner";
	return { granted, invited };
}

/** The join a `join-status` body polls when it is well-formed and names a live pending join, else null. */
export function pendingJoinPolled(state: PeopleState, input: unknown): string | null {
	if (!isRecord(input) || typeof input.joinId !== "string") return null;
	return state.joins.status(input.joinId) === "pending" ? input.joinId : null;
}

/** `POST /access/join-status`: what became of a waiting join. */
export function joinStatus(state: PeopleState, input: unknown): AccessJoinStatusResult {
	if (!isRecord(input)) throw new AccessFlowError("invalid-request");
	const status = state.joins.status(field(input, "joinId"));
	if (!status) throw new AccessFlowError("unknown-join");
	return { status };
}

/** An owner approved a waiting join: its device or tailnet login (and person) is added, and may now sign in. */
export function approveJoin(state: PeopleState, joinId: string): Revoked | undefined {
	const pending = state.joins.pendingJoin(joinId);
	if (!pending) throw new AccessFlowError("unknown-join");
	let revoked: Revoked | undefined;
	if (pending.kind === "device") ({ revoked } = admit(state, pending));
	else if (pending.kind === "gateway") revoked = admitGateway(state, pending);
	else admitTailnet(state, pending);
	state.joins.decide(joinId, "approved");
	return revoked;
}

export function denyJoin(state: PeopleState, joinId: string): void {
	if (!state.joins.pendingJoin(joinId)) throw new AccessFlowError("unknown-join");
	state.joins.decide(joinId, "denied");
}

/** `?owner=<token>`: for a matching token the owner session the browser already holds, or a new one; else null. */
export function ownerSignIn(
	state: PeopleState,
	token: string,
	held: string | null = null,
): string | null {
	if (!state.ownerToken.matches(token)) return null;
	return held !== null && state.ownerSessions.idOf(held) !== undefined
		? held
		: state.ownerSessions.create();
}

export function signOut(
	state: PeopleState,
	cookies: { readonly session: string | null; readonly ownerSession: string | null },
): Revoked {
	const signInIds = [
		...(cookies.session === null ? [] : state.sessions.dropDevice(cookies.session)),
		cookies.ownerSession === null ? undefined : state.ownerSessions.drop(cookies.ownerSession),
	].filter((id) => id !== undefined);
	state.viewTokens.dropSignIns(signInIds);
	return { signInIds };
}
