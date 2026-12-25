import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createPeopleState,
	mintViewToken,
	type PeopleState,
	principalFor,
	viewPrincipal,
} from "./flows";
import {
	AccessTargetGoneError,
	accessState,
	createInvite,
	peopleDevices,
	removePerson,
	revokeDevice,
	revokeGrant,
	rotateOwnerToken,
	setRole,
	setTailscale,
} from "./manage";
import { VIEW_TOKEN_TTL_MS } from "./viewTokens";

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
	const listed = accessState(state, []);
	expect(listed).toMatchObject({ hostId: state.identity.hostId, hostName: "box" });
	expect(listed.people.map((person) => [person.name, person.owner, person.role])).toEqual([
		["Owner", true, "owner"],
		["Olya", false, "prompter"],
	]);
	expect(listed.people[1]?.devices).toEqual([
		{ id: first.device.id, name: "Phone", createdAt: 5_000 },
	]);
});

test("a view token reads only its page's folder in its workspace, for 15 minutes", () => {
	const owner = principalFor(state, { ownerTokens: [state.ownerToken.value] });
	const { token, expiresAt } = mintViewToken(state, owner, "w1", "site/index.html");
	expect(expiresAt).toBe(5_000 + VIEW_TOKEN_TTL_MS);
	for (const path of ["site/index.html", "site/style.css", "site/img/logo.svg"]) {
		expect([path, viewPrincipal(state, token, "w1", path).kind]).toEqual([path, "owner"]);
	}
	for (const [workspaceId, path] of [
		["w1", "secret.md"],
		["w1", "site-old/index.html"],
		["w1", "site/../secret.md"],
		["w1", "/site/index.html"],
		["w1", "site"],
		["w2", "site/index.html"],
	] as const) {
		expect([workspaceId, path, viewPrincipal(state, token, workspaceId, path).kind]).toEqual([
			workspaceId,
			path,
			"anonymous",
		]);
	}
	const root = mintViewToken(state, owner, "w1", "index.html").token;
	expect(viewPrincipal(state, root, "w1", "docs/notes.md").kind).toBe("owner");
	for (const path of ["", "../index.html", "/etc/passwd", "site/"]) {
		expect(() => mintViewToken(state, owner, "w1", path)).toThrow("Invalid browser view path.");
	}
	expect(() => mintViewToken(state, principalFor(state, {}), "w1", "index.html")).toThrow();

	now = expiresAt;
	expect(viewPrincipal(state, token, "w1", "site/index.html").kind).toBe("anonymous");
});

test("rotating the owner token drops the owner's view tokens", () => {
	const owner = principalFor(state, { ownerTokens: [state.ownerToken.value] });
	const { token } = mintViewToken(state, owner, "w1", "index.html");
	expect(viewPrincipal(state, token, "w1", "index.html").kind).toBe("owner");
	rotateOwnerToken(state);
	expect(viewPrincipal(state, token, "w1", "index.html").kind).toBe("anonymous");
});

test("invites validate their role and person and expire after their minutes", () => {
	expect(() => createInvite(state, { role: "admin" })).toThrow();
	expect(() => createInvite(state, { role: "viewer", forPersonId: "p_none" })).toThrow(
		AccessTargetGoneError,
	);
	const created = createInvite(state, { role: "viewer", name: " Pat ", ttlMinutes: 30 });
	expect(created.expiresAt).toBe(5_000 + 30 * 60_000);
	expect(accessState(state, []).invites).toEqual([
		expect.objectContaining({ id: created.inviteId, name: "Pat", requireApproval: true }),
	]);
	now = created.expiresAt;
	expect(accessState(state, []).invites).toEqual([]);
});

test("revoking a device or removing a person ends its sessions and the person's links", () => {
	const first = olya();
	const view = (session: string) =>
		mintViewToken(state, principalFor(state, { session }), "w1", "index.html").token;
	const viewToken = view(first.session);
	expect(viewPrincipal(state, viewToken, "w1", "index.html").personId).toBe(first.person.id);
	expect(revokeDevice(state, first.device.id)).toEqual({ deviceId: first.device.id });
	expect(principalFor(state, { session: first.session }).kind).toBe("anonymous");
	expect(viewPrincipal(state, viewToken, "w1", "index.html").kind).toBe("anonymous");

	const person = state.store.addPerson({ name: "Ivan", role: "viewer" });
	const device = state.store.addDevice(person.id, { name: "Laptop", publicKey: "R".repeat(43) });
	const session = state.sessions.create(person.id, device.id).value;
	createInvite(state, { role: "viewer", forPersonId: person.id });
	expect(setRole(state, person.id, "full")).toEqual({ personId: person.id });
	expect(principalFor(state, { session }).grants).toEqual([{ role: "full", on: "host" }]);
	const ivanView = view(session);
	expect(viewPrincipal(state, ivanView, "w1", "index.html").grants).toEqual([
		{ role: "full", on: "host" },
	]);
	expect(removePerson(state, person.id)).toEqual({ personId: person.id });
	expect(principalFor(state, { session }).kind).toBe("anonymous");
	expect(viewPrincipal(state, ivanView, "w1", "index.html").kind).toBe("anonymous");
	expect(accessState(state, []).invites).toEqual([]);
	expect(() => removePerson(state, person.id)).toThrow(AccessTargetGoneError);
});

test("people's devices carry each person's grants, the owner flag and every device, and tailnet keys only in Tailscale mode", () => {
	const owner = state.store.ownerPerson();
	const first = olya();
	state.store.setIdentities(first.person.id, "tailscale:", ["tailscale:olya@example.com"]);
	expect(peopleDevices(state).map((person) => person.deviceIds)).toEqual([[], [first.device.id]]);
	setTailscale(state, { enabled: true });
	expect(peopleDevices(state)).toEqual([
		{
			principal: { id: owner.id, kind: "person", grants: owner.grants, personId: owner.id },
			owner: true,
			deviceIds: [],
		},
		{
			principal: {
				id: first.person.id,
				kind: "person",
				grants: [{ role: "prompter", on: "host" }],
				personId: first.person.id,
			},
			owner: false,
			deviceIds: [first.device.id, "tailscale:olya@example.com"],
		},
	]);
});

test("a share invite carries its scope and the access expiry, and refuses a share that runs commands or a bad scope", () => {
	createInvite(state, {
		role: "prompter",
		scope: { kind: "session", id: "s1" },
		grantTtlMinutes: 60,
		ttlMinutes: 60,
	});
	expect(accessState(state, []).invites).toEqual([
		expect.objectContaining({
			role: "prompter",
			scope: { kind: "session", id: "s1" },
			grantExpiresAt: 5_000 + 3_600_000,
			expiresAt: 5_000 + 3_600_000,
		}),
	]);
	for (const role of ["full", "owner"]) {
		expect(() => createInvite(state, { role, scope: { kind: "session", id: "s1" } })).toThrow();
	}
	expect(() =>
		createInvite(state, { role: "viewer", scope: { kind: "terminal", id: "t1" } }),
	).toThrow();
});

test("revoking a share ends that grant and removes a person left with none", () => {
	const misha = state.store.addPerson({
		name: "Misha",
		role: "prompter",
		on: { kind: "session", id: "s1" },
	});
	state.store.addGrant(misha.id, { role: "viewer", on: { kind: "workspace", id: "w2" } });
	const device = state.store.addDevice(misha.id, { name: "Phone", publicKey: "R".repeat(43) });
	const session = state.sessions.create(misha.id, device.id).value;
	expect(accessState(state, []).people.find((person) => person.id === misha.id)).toMatchObject({
		role: null,
		grants: [
			{ role: "prompter", scope: { kind: "session", id: "s1" } },
			{ role: "viewer", scope: { kind: "workspace", id: "w2" } },
		],
	});
	expect(revokeGrant(state, misha.id, { kind: "session", id: "s1" })).toEqual({
		personId: misha.id,
	});
	expect(state.store.person(misha.id)?.grants).toEqual([
		{ role: "viewer", on: { kind: "workspace", id: "w2" } },
	]);
	expect(() => revokeGrant(state, misha.id, { kind: "session", id: "s1" })).toThrow(
		AccessTargetGoneError,
	);
	revokeGrant(state, misha.id, { kind: "workspace", id: "w2" });
	expect(state.store.person(misha.id)).toBeUndefined();
	expect(principalFor(state, { session }).kind).toBe("anonymous");
});
