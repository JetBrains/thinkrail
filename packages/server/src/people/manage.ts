import {
	type AccessInviteCreated,
	type AccessOwnerLink,
	type AccessPerson,
	type AccessState,
	type AccessTailscaleSettings,
	isAccessRole,
	isAccessScope,
	isShareRole,
	isTailnetNewPeople,
	normalizeAccessName,
	normalizeTailnetLogin,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { hostRoleOf, type Principal } from "../access";
import {
	AccessFlowError,
	approveJoin,
	denyJoin,
	mintClaimToken,
	type PeopleState,
	scopedGrantsOf,
} from "./flows";
import { OwnerPersonError, type StoredPerson, UnknownPersonError } from "./store";
import { isTailnetKey, TAILNET_KEY_PREFIX, tailnetKey } from "./tailnet";

const MAX_OWNER_LOGINS = 32;

/** A request named a person, device, invite or join that is gone: another owner changed it meanwhile. */
export class AccessTargetGoneError extends CodedError<"ACCESS_UNKNOWN"> {
	constructor() {
		super("ACCESS_UNKNOWN", "That person, device, invite or request no longer exists.");
		this.name = "AccessTargetGoneError";
	}
}

/** What a change ended, so the host can close the connections it carried. */
export type Revoked =
	| { readonly deviceId: string }
	| { readonly personId: string }
	| { readonly ownerToken: true }
	| { readonly tailnet: true };

function gone<T>(run: () => T): T {
	try {
		return run();
	} catch (error) {
		if (error instanceof UnknownPersonError) throw new AccessTargetGoneError();
		if (error instanceof AccessFlowError && error.code === "unknown-join") {
			throw new AccessTargetGoneError();
		}
		throw error;
	}
}

function name(value: unknown): string {
	const normalized = normalizeAccessName(value);
	if (normalized === null) throw new Error("A name is one line of at most 64 characters.");
	return normalized;
}

function tailnetLoginsOf(person: StoredPerson): string[] {
	return (person.identities ?? [])
		.filter(isTailnetKey)
		.map((key) => key.slice(TAILNET_KEY_PREFIX.length));
}

function personOf(state: PeopleState, person: StoredPerson, ownerId: string): AccessPerson {
	const tailnetLogins = tailnetLoginsOf(person);
	const grants = scopedGrantsOf(person.grants, state.now());
	return {
		id: person.id,
		name: person.name,
		createdAt: person.createdAt,
		role: hostRoleOf({ id: person.id, kind: "person", grants: person.grants }, state.now()),
		owner: person.id === ownerId,
		devices: person.devices.map((device) => ({
			id: device.id,
			name: device.name,
			createdAt: device.createdAt,
			...(device.lastSeenAt === undefined ? {} : { lastSeenAt: device.lastSeenAt }),
		})),
		...(tailnetLogins.length > 0 ? { tailnetLogins } : {}),
		...(grants.length > 0 ? { grants } : {}),
	};
}

/** Everything People & devices shows, the owner person first (created on first need). */
export function accessState(state: PeopleState, publicUrls: readonly string[]): AccessState {
	const owner = state.store.ownerPerson();
	const people = [...state.store.people()].sort(
		(a, b) => Number(b.id === owner.id) - Number(a.id === owner.id) || a.createdAt - b.createdAt,
	);
	return {
		hostId: state.identity.hostId,
		fingerprint: state.identity.fingerprint,
		linkFingerprint: state.identity.linkFingerprint,
		hostName: state.hostName,
		publicUrls: [...publicUrls],
		people: people.map((person) => personOf(state, person, owner.id)),
		pending: state.joins.pending(),
		invites: state.invites.list(),
		tailscale: state.store.tailscale(),
	};
}

/** One person as the host reaches their devices on its own, e.g. with a push. */
export interface PersonDevices {
	/** The person's grants as a principal, for the same authorization check a request passes. */
	readonly principal: Principal;
	readonly owner: boolean;
	/** The ids a connection of theirs carries as `deviceId`: their devices and tailnet keys. */
	readonly deviceIds: readonly string[];
}

export function peopleDevices(state: PeopleState): PersonDevices[] {
	const ownerId = state.store.ownerPersonId();
	return state.store.people().map((person) => ({
		principal: { id: person.id, kind: "person", grants: person.grants, personId: person.id },
		owner: person.id === ownerId,
		deviceIds: [
			...person.devices.map((device) => device.id),
			...(person.identities ?? []).filter(isTailnetKey),
		],
	}));
}

export function createInvite(state: PeopleState, params: unknown): AccessInviteCreated {
	if (typeof params !== "object" || params === null) throw new Error("Invalid invite.");
	const input = params as Record<string, unknown>;
	if (!isAccessRole(input.role)) throw new Error("Invalid invite role.");
	const forPersonId = typeof input.forPersonId === "string" ? input.forPersonId : undefined;
	if (forPersonId !== undefined && !state.store.person(forPersonId)) {
		throw new AccessTargetGoneError();
	}
	const inviteName = input.name === undefined || input.name === "" ? undefined : name(input.name);
	if (input.scope !== undefined && !isAccessScope(input.scope)) throw new Error("Invalid share.");
	const scope = isAccessScope(input.scope) ? input.scope : undefined;
	if (scope && !isShareRole(input.role)) throw new Error("A share cannot give that role.");
	const invite = state.invites.create({
		role: input.role,
		...(forPersonId ? { forPersonId } : {}),
		requireApproval: input.requireApproval !== false,
		...(inviteName ? { name: inviteName } : {}),
		...(typeof input.ttlMinutes === "number" ? { ttlMinutes: input.ttlMinutes } : {}),
		...(scope ? { scope } : {}),
		...(typeof input.grantTtlMinutes === "number"
			? { grantTtlMinutes: input.grantTtlMinutes }
			: {}),
	});
	return { inviteId: invite.id, token: invite.token, expiresAt: invite.expiresAt };
}

/** A link that pairs one more device as the owner person: a claim while the host has none, else an invite. */
export function mintOwnerLink(state: PeopleState): AccessOwnerLink {
	const linkFingerprint = state.identity.linkFingerprint;
	const claimToken = mintClaimToken(state);
	if (claimToken) {
		return {
			kind: "claim",
			token: claimToken.token,
			expiresAt: claimToken.expiresAt,
			linkFingerprint,
		};
	}
	const invite = state.invites.create({
		role: "owner",
		forPersonId: state.store.ownerPerson().id,
		requireApproval: false,
	});
	return { kind: "join", token: invite.token, expiresAt: invite.expiresAt, linkFingerprint };
}

export function cancelInvite(state: PeopleState, inviteId: string): void {
	if (!state.invites.delete(inviteId)) throw new AccessTargetGoneError();
}

export function approvePendingJoin(state: PeopleState, joinId: string): void {
	gone(() => approveJoin(state, joinId));
}

export function denyPendingJoin(state: PeopleState, joinId: string): void {
	gone(() => denyJoin(state, joinId));
}

export function renamePerson(state: PeopleState, personId: string, value: unknown): void {
	const next = name(value);
	gone(() => state.store.renamePerson(personId, next));
}

export function renameDevice(state: PeopleState, deviceId: string, value: unknown): void {
	const next = name(value);
	gone(() => state.store.renameDevice(deviceId, next));
}

/** Replaces the person's host role; their connections must reconnect to carry it. */
export function setRole(state: PeopleState, personId: string, role: unknown): Revoked {
	if (!isAccessRole(role)) throw new Error("Invalid role.");
	gone(() => state.store.setRole(personId, role));
	return { personId };
}

/** Ends the person's grant on one scope; a person who then holds no grant at all is removed. */
export function revokeGrant(state: PeopleState, personId: string, scope: unknown): Revoked {
	if (!isAccessScope(scope)) throw new Error("Invalid share.");
	const left = gone(() => state.store.removeGrant(personId, scope));
	if (left === false) throw new AccessTargetGoneError();
	state.guestApprovals.forgetPerson(personId, scope.kind === "session" ? scope.id : undefined);
	if (left === 0) return removePerson(state, personId);
	return { personId };
}

export function revokeDevice(state: PeopleState, deviceId: string): Revoked {
	gone(() => state.store.revokeDevice(deviceId));
	state.sessions.dropWhere((session) => session.deviceId === deviceId);
	state.viewTokens.dropDevice(deviceId);
	return { deviceId };
}

/** Ends all of a person's access but keeps them listed, for a removal whose later steps may fail and run again. */
export function signOutPerson(state: PeopleState, personId: string): Revoked {
	const person = gone(() => {
		if (personId === state.store.ownerPersonId()) throw new OwnerPersonError();
		const found = state.store.person(personId);
		if (!found) throw new UnknownPersonError();
		return found;
	});
	for (const device of person.devices) state.store.revokeDevice(device.id);
	state.sessions.dropWhere((session) => session.personId === personId);
	state.viewTokens.dropPerson(personId);
	state.invites.forgetPerson(personId);
	state.joins.forgetPerson(personId);
	return { personId };
}

export function removePerson(state: PeopleState, personId: string): Revoked {
	gone(() => state.store.removePerson(personId));
	state.sessions.dropWhere((session) => session.personId === personId);
	state.viewTokens.dropPerson(personId);
	state.invites.forgetPerson(personId);
	state.joins.forgetPerson(personId);
	state.guestApprovals.forgetPerson(personId);
	return { personId };
}

/** A new owner token: every browser opened with the old one is signed out. */
export function rotateOwnerToken(state: PeopleState): { token: string; revoked: Revoked } {
	state.ownerSessions.clear();
	state.viewTokens.dropOwner();
	return { token: state.ownerToken.rotate(), revoked: { ownerToken: true } };
}

function flag(value: unknown, current: boolean): boolean {
	if (value === undefined) return current;
	if (typeof value !== "boolean") throw new Error("Invalid Tailscale setting.");
	return value;
}

function ownerLoginKeys(value: unknown): string[] {
	if (!Array.isArray(value) || value.length > MAX_OWNER_LOGINS) {
		throw new Error("Invalid tailnet logins.");
	}
	const logins = value.map(normalizeTailnetLogin);
	if (!logins.every((login): login is string => login !== null)) {
		throw new Error("Invalid tailnet login.");
	}
	return [...new Set(logins)].map(tailnetKey);
}

/** Changes Tailscale mode; turning it or serve trust off or on, or new owner logins, end tailnet connections. */
export function setTailscale(state: PeopleState, params: unknown): Revoked | null {
	if (typeof params !== "object" || params === null) throw new Error("Invalid Tailscale settings.");
	const input = params as Record<string, unknown>;
	if (input.newPeople !== undefined && !isTailnetNewPeople(input.newPeople)) {
		throw new Error("Invalid default for new tailnet people.");
	}
	const current = state.store.tailscale();
	const next: AccessTailscaleSettings = {
		enabled: flag(input.enabled, current.enabled),
		newPeople: isTailnetNewPeople(input.newPeople) ? input.newPeople : current.newPeople,
		serve: flag(input.serve, current.serve),
	};
	const keys = input.ownerLogins === undefined ? null : ownerLoginKeys(input.ownerLogins);
	let ownerChanged = false;
	if (keys) {
		const owner = state.store.ownerPerson();
		const before = (owner.identities ?? []).filter(isTailnetKey);
		ownerChanged = before.length !== keys.length || keys.some((key) => !before.includes(key));
		state.store.setIdentities(owner.id, TAILNET_KEY_PREFIX, keys);
	}
	state.store.setTailscale(next);
	const cut = ownerChanged || next.enabled !== current.enabled || next.serve !== current.serve;
	return cut ? { tailnet: true } : null;
}
