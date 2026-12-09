import {
	type AccessInviteCreated,
	type AccessPerson,
	type AccessState,
	isAccessRole,
	normalizeAccessName,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { hostRoleOf } from "../access";
import { AccessFlowError, approveJoin, denyJoin, type PeopleState } from "./flows";
import { type StoredPerson, UnknownPersonError } from "./store";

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
	| { readonly ownerToken: true };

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

function personOf(state: PeopleState, person: StoredPerson, ownerId: string): AccessPerson {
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
	};
}

/** Everything People & devices shows, the owner person first (created on first need). */
export function accessState(state: PeopleState): AccessState {
	const owner = state.store.ownerPerson();
	const people = [...state.store.people()].sort(
		(a, b) => Number(b.id === owner.id) - Number(a.id === owner.id) || a.createdAt - b.createdAt,
	);
	return {
		hostId: state.identity.hostId,
		fingerprint: state.identity.fingerprint,
		hostName: state.hostName,
		people: people.map((person) => personOf(state, person, owner.id)),
		pending: state.joins.pending(),
		invites: state.invites.list(),
	};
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
	const invite = state.invites.create({
		role: input.role,
		...(forPersonId ? { forPersonId } : {}),
		requireApproval: input.requireApproval !== false,
		...(inviteName ? { name: inviteName } : {}),
		...(typeof input.ttlMinutes === "number" ? { ttlMinutes: input.ttlMinutes } : {}),
	});
	return { inviteId: invite.id, token: invite.token, expiresAt: invite.expiresAt };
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

export function revokeDevice(state: PeopleState, deviceId: string): Revoked {
	gone(() => state.store.revokeDevice(deviceId));
	state.sessions.dropWhere((session) => session.deviceId === deviceId);
	state.viewTokens.dropDevice(deviceId);
	return { deviceId };
}

export function removePerson(state: PeopleState, personId: string): Revoked {
	const removed = gone(() => state.store.removePerson(personId));
	state.sessions.dropWhere((session) => session.personId === personId);
	for (const device of removed.devices) state.viewTokens.dropDevice(device.id);
	state.invites.forgetPerson(personId);
	state.joins.forgetPerson(personId);
	return { personId };
}

/** A new owner token: every browser opened with the old one is signed out. */
export function rotateOwnerToken(state: PeopleState): { token: string; revoked: Revoked } {
	state.ownerSessions.clear();
	state.viewTokens.dropOwner();
	return { token: state.ownerToken.rotate(), revoked: { ownerToken: true } };
}
