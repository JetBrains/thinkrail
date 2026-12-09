import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPeopleState, type PeopleState, principalFor, viewPrincipal } from "./flows";
import {
	AccessTargetGoneError,
	accessState,
	createInvite,
	removePerson,
	revokeDevice,
	rotateOwnerToken,
	setRole,
} from "./manage";

let dir: string;
let now: number;
let state: PeopleState;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "thinkrail-people-manage-"));
	now = 5_000;
	state = createPeopleState(dir, { now: () => now, env: {}, hostName: "box" });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function olya() {
	const person = state.store.addPerson({ name: "Olya", role: "prompter" });
	const device = state.store.addDevice(person.id, { name: "Phone", publicKey: "Q".repeat(43) });
	const session = state.sessions.create(person.id, device.id).value;
	return { person, device, session };
}

test("the state lists the owner person first, created on first need", () => {
	const first = olya();
	const listed = accessState(state);
	expect(listed).toMatchObject({ hostId: state.identity.hostId, hostName: "box" });
	expect(listed.people.map((person) => [person.name, person.owner, person.role])).toEqual([
		["Owner", true, "owner"],
		["Olya", false, "prompter"],
	]);
	expect(listed.people[1]?.devices).toEqual([
		{ id: first.device.id, name: "Phone", createdAt: 5_000 },
	]);
});

test("rotating the owner token drops the owner's view token", () => {
	const token = state.viewTokens.tokenFor(
		principalFor(state, { ownerTokens: [state.ownerToken.value] }),
	);
	if (!token) throw new Error("the owner has a view token");
	expect(viewPrincipal(state, token).kind).toBe("owner");
	rotateOwnerToken(state);
	expect(viewPrincipal(state, token).kind).toBe("anonymous");
});

test("invites validate their role and person and expire after their minutes", () => {
	expect(() => createInvite(state, { role: "admin" })).toThrow();
	expect(() => createInvite(state, { role: "viewer", forPersonId: "p_none" })).toThrow(
		AccessTargetGoneError,
	);
	const created = createInvite(state, { role: "viewer", name: " Pat ", ttlMinutes: 30 });
	expect(created.expiresAt).toBe(5_000 + 30 * 60_000);
	expect(accessState(state).invites).toEqual([
		expect.objectContaining({ id: created.inviteId, name: "Pat", requireApproval: true }),
	]);
	now = created.expiresAt;
	expect(accessState(state).invites).toEqual([]);
});

test("revoking a device or removing a person ends its sessions and the person's links", () => {
	const first = olya();
	const viewToken = state.viewTokens.tokenFor(principalFor(state, { session: first.session }));
	if (!viewToken) throw new Error("a device has a view token");
	expect(viewPrincipal(state, viewToken).personId).toBe(first.person.id);
	expect(revokeDevice(state, first.device.id)).toEqual({ deviceId: first.device.id });
	expect(principalFor(state, { session: first.session }).kind).toBe("anonymous");
	expect(viewPrincipal(state, viewToken).kind).toBe("anonymous");

	const person = state.store.addPerson({ name: "Ivan", role: "viewer" });
	const device = state.store.addDevice(person.id, { name: "Laptop", publicKey: "R".repeat(43) });
	const session = state.sessions.create(person.id, device.id).value;
	createInvite(state, { role: "viewer", forPersonId: person.id });
	expect(setRole(state, person.id, "full")).toEqual({ personId: person.id });
	expect(principalFor(state, { session }).grants).toEqual([{ role: "full", on: "host" }]);
	expect(removePerson(state, person.id)).toEqual({ personId: person.id });
	expect(principalFor(state, { session }).kind).toBe("anonymous");
	expect(accessState(state).invites).toEqual([]);
	expect(() => removePerson(state, person.id)).toThrow(AccessTargetGoneError);
});
