import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import {
	type AccessErrorCode,
	claimTranscript,
	joinCode,
	joinCodeInput,
	joinTranscript,
	sessionTranscript,
} from "@thinkrail/contracts";
import { LOCAL_OWNER, type Principal } from "../access";
import { CHALLENGE_TTL_MS } from "./challenges";
import {
	AccessFlowError,
	approveJoin,
	claim,
	createPeopleState,
	denyJoin,
	isCurrentPrincipal,
	issueChallenge,
	join,
	joinStatus,
	liveClaimToken,
	mintClaimToken,
	type PeopleState,
	principalFor,
	signIn,
	summaryOf,
} from "./flows";
import { JOIN_TTL_MS } from "./joins";
import { signOutPerson } from "./manage";
import { CLAIM_TTL_MS, tokenIdOf, tokenMac } from "./tokens";

interface Device {
	readonly publicKey: string;
	sign(data: Uint8Array): string;
}

function newDevice(): Device {
	const pair = generateKeyPairSync("ed25519");
	const privateKey: KeyObject = pair.privateKey;
	const jwk = pair.publicKey.export({ format: "jwk" });
	return {
		publicKey: String(jwk.x),
		sign: (data) => sign(null, data, privateKey).toString("base64url"),
	};
}

let dir: string;
let now: number;
let state: PeopleState;

beforeEach(() => {
	dir = mkdtempSync(joinPath(tmpdir(), "thinkrail-people-flows-"));
	now = 1_000_000;
	state = createPeopleState(dir, { now: () => now, env: {}, hostName: "test-host" });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function refusal(run: () => unknown): AccessErrorCode | "allowed" {
	try {
		run();
		return "allowed";
	} catch (error) {
		if (error instanceof AccessFlowError) return error.code;
		throw error;
	}
}

function sessionBody(device: Device, challenge = issueChallenge(state).challenge) {
	return {
		devicePublicKey: device.publicKey,
		challenge,
		signature: device.sign(sessionTranscript(state.identity.publicKey, challenge)),
	};
}

function claimBody(device: Device, token: string, personName = "Dana") {
	const { challenge } = issueChallenge(state);
	const tokenId = tokenIdOf(token);
	return {
		tokenId,
		challenge,
		devicePublicKey: device.publicKey,
		deviceName: "Laptop",
		personName,
		signature: device.sign(claimTranscript(state.identity.publicKey, challenge, tokenId)),
		mac: tokenMac(token, device.publicKey, challenge),
	};
}

function joinBody(device: Device, token: string, personName?: string) {
	const { challenge } = issueChallenge(state);
	const inviteId = tokenIdOf(token);
	return {
		inviteId,
		challenge,
		devicePublicKey: device.publicKey,
		deviceName: "Phone",
		...(personName ? { personName } : {}),
		signature: device.sign(joinTranscript(state.identity.publicKey, challenge, inviteId)),
		mac: tokenMac(token, device.publicKey, challenge),
	};
}

describe("claim", () => {
	test("makes the first device the owner person's, which then signs in with its key", () => {
		const claimToken = mintClaimToken(state);
		if (!claimToken) throw new Error("no claim token");
		const device = newDevice();
		const claimed = claim(state, claimBody(device, claimToken.token));
		const ownerId = state.store.ownerPersonId();
		expect(claimed).toMatchObject({ kind: "person", personId: ownerId });
		expect(state.store.person(ownerId ?? "")).toMatchObject({
			name: "Dana",
			grants: [{ role: "owner", on: "host" }],
			devices: [{ name: "Laptop", publicKey: device.publicKey }],
		});
		expect(
			principalFor(state, { session: signIn(state, sessionBody(device)).session.value }),
		).toMatchObject({
			kind: "person",
			personId: ownerId,
		});
		expect(mintClaimToken(state)).toBeNull();
	});

	test("refuses a second claim, an expired or unknown token and a wrong MAC", () => {
		const first = mintClaimToken(state);
		if (!first) throw new Error("no claim token");
		expect(liveClaimToken(state)).toEqual(first);
		const body = claimBody(newDevice(), first.token);
		const wrongMac = { ...body, mac: tokenMac("other", body.devicePublicKey, body.challenge) };
		expect(refusal(() => claim(state, wrongMac))).toBe("invalid-proof");
		expect(refusal(() => claim(state, claimBody(newDevice(), "not-the-token")))).toBe(
			"unknown-token",
		);
		now += CLAIM_TTL_MS;
		expect(liveClaimToken(state)).toBeNull();
		expect(refusal(() => claim(state, claimBody(newDevice(), first.token)))).toBe("expired");
		const second = mintClaimToken(state);
		if (!second) throw new Error("no claim token");
		claim(state, claimBody(newDevice(), second.token));
		expect(liveClaimToken(state)).toBeNull();
		const third = state.claims.mint();
		expect(refusal(() => claim(state, claimBody(newDevice(), third.token, "Mallory")))).toBe(
			"already-claimed",
		);
	});
});

describe("signIn", () => {
	test("signs a registered device in and refuses a wrong key, a replay and an expired challenge", () => {
		const olya = state.store.addPerson({ name: "Olya", role: "prompter" });
		const device = newDevice();
		const registered = state.store.addDevice(olya.id, {
			name: "Phone",
			publicKey: device.publicKey,
		});
		const body = sessionBody(device);
		const signed = signIn(state, body);
		expect(signed.principal).toMatchObject({
			kind: "person",
			personId: olya.id,
			deviceId: registered.id,
			grants: [{ role: "prompter", on: "host" }],
		});
		expect(refusal(() => signIn(state, body))).toBe("invalid-proof");
		const stranger = newDevice();
		expect(refusal(() => signIn(state, sessionBody(stranger)))).toBe("unknown-device");
		const forged = { ...sessionBody(device), devicePublicKey: stranger.publicKey };
		expect(refusal(() => signIn(state, forged))).toBe("invalid-proof");
		const stale = sessionBody(device);
		now += CHALLENGE_TTL_MS;
		expect(refusal(() => signIn(state, stale))).toBe("invalid-proof");
		expect(refusal(() => signIn(state, { challenge: "x" }))).toBe("invalid-request");
	});
});

describe("join", () => {
	test("waits for approval with the code both screens derive, then lets the device sign in", () => {
		const invite = state.invites.create({ role: "prompter", name: "Olya" });
		const device = newDevice();
		const body = joinBody(device, invite.token, "Olya");
		const joined = join(state, body);
		if (joined.result.status !== "pending") throw new Error("expected a pending join");
		const { joinId } = joined.result;
		const expected = joinCode(
			createHash("sha256")
				.update(
					joinCodeInput(state.identity.publicKey, body.challenge, invite.id, device.publicKey),
				)
				.digest(),
		);
		expect(state.joins.pending()).toEqual([
			expect.objectContaining({ personName: "Olya", role: "prompter", code: expected }),
		]);
		expect(joinStatus(state, { joinId })).toEqual({ status: "pending" });
		expect(refusal(() => signIn(state, sessionBody(device)))).toBe("unknown-device");
		expect(refusal(() => join(state, joinBody(newDevice(), invite.token, "Again")))).toBe(
			"unknown-token",
		);

		approveJoin(state, joinId);
		expect(joinStatus(state, { joinId })).toEqual({ status: "approved" });
		expect(signIn(state, sessionBody(device)).principal).toMatchObject({ kind: "person" });
		const person = state.store.findDeviceByKey(device.publicKey)?.person;
		expect(person).toMatchObject({ name: "Olya", grants: [{ role: "prompter", on: "host" }] });
		expect(refusal(() => approveJoin(state, joinId))).toBe("unknown-join");
	});

	test("a denied or expired join never adds the device", () => {
		const denied = join(
			state,
			joinBody(newDevice(), state.invites.create({ role: "viewer" }).token, "Ivan"),
		);
		if (denied.result.status !== "pending") throw new Error("expected a pending join");
		denyJoin(state, denied.result.joinId);
		expect(joinStatus(state, { joinId: denied.result.joinId })).toEqual({ status: "denied" });

		const late = join(
			state,
			joinBody(newDevice(), state.invites.create({ role: "viewer" }).token, "Ivan"),
		);
		if (late.result.status !== "pending") throw new Error("expected a pending join");
		const lateId = late.result.joinId;
		now += JOIN_TTL_MS;
		expect(joinStatus(state, { joinId: lateId })).toEqual({ status: "expired" });
		expect(refusal(() => approveJoin(state, lateId))).toBe("unknown-join");
		expect(state.store.people()).toEqual([]);
		expect(refusal(() => joinStatus(state, { joinId: "nope" }))).toBe("unknown-join");
	});

	test("without approval adds the device at once; an invite for a person adds it to them", () => {
		const open = state.invites.create({ role: "viewer", requireApproval: false });
		const first = join(state, joinBody(newDevice(), open.token, "Ivan"));
		expect(first.result).toMatchObject({ status: "joined", principal: { name: "Ivan" } });

		const ivan = state.store.people()[0];
		if (!ivan) throw new Error("no person");
		const forIvan = state.invites.create({
			role: "owner",
			forPersonId: ivan.id,
			requireApproval: false,
		});
		join(state, joinBody(newDevice(), forIvan.token));
		expect(state.store.people()).toHaveLength(1);
		expect(state.store.person(ivan.id)?.devices).toHaveLength(2);
		expect(state.store.person(ivan.id)?.grants).toEqual([{ role: "viewer", on: "host" }]);
	});

	test("refuses an expired invite and a device that is already registered", () => {
		const invite = state.invites.create({ role: "viewer", ttlMinutes: 1 });
		now += 60_000;
		expect(refusal(() => join(state, joinBody(newDevice(), invite.token, "Ivan")))).toBe("expired");
		const person = state.store.addPerson({ name: "Ivan", role: "viewer" });
		const device = newDevice();
		state.store.addDevice(person.id, { name: "Phone", publicKey: device.publicKey });
		const again = state.invites.create({ role: "viewer" });
		expect(refusal(() => join(state, joinBody(device, again.token, "Ivan")))).toBe(
			"device-registered",
		);
	});
});

describe("share invites", () => {
	test("a share grants its role on one chat only, until its expiry, and is no host role", () => {
		const invite = state.invites.create({
			role: "prompter",
			requireApproval: false,
			scope: { kind: "session", id: "s1" },
			grantTtlMinutes: 60,
		});
		const device = newDevice();
		const joined = join(state, joinBody(device, invite.token, "Misha"));
		expect(joined.result).toMatchObject({
			status: "joined",
			principal: {
				name: "Misha",
				role: null,
				grants: [
					{ role: "prompter", scope: { kind: "session", id: "s1" }, expiresAt: now + 3_600_000 },
				],
			},
		});
		const misha = state.store.people()[0];
		expect(misha?.grants).toEqual([
			{ role: "prompter", on: { kind: "session", id: "s1" }, expiresAt: now + 3_600_000 },
		]);
		now += 3_600_000;
		expect(summaryOf(state, signIn(state, sessionBody(device)).principal).grants).toBeUndefined();
	});

	test("a waiting share join names its scope, and approving it grants the scope", () => {
		const invite = state.invites.create({ role: "viewer", scope: { kind: "workspace", id: "w1" } });
		expect(state.invites.list()).toEqual([
			expect.objectContaining({ scope: { kind: "workspace", id: "w1" } }),
		]);
		const device = newDevice();
		const joined = join(state, joinBody(device, invite.token, "Olya"));
		if (joined.result.status !== "pending") throw new Error("expected a pending join");
		expect(state.joins.pending()).toEqual([
			expect.objectContaining({ scope: { kind: "workspace", id: "w1" }, role: "viewer" }),
		]);
		approveJoin(state, joined.result.joinId);
		expect(state.store.findDeviceByKey(device.publicKey)?.person.grants).toEqual([
			{ role: "viewer", on: { kind: "workspace", id: "w1" } },
		]);
	});

	test("a share join waits no longer than the access it asks for", () => {
		const invite = state.invites.create({
			role: "viewer",
			scope: { kind: "session", id: "s1" },
			ttlMinutes: 60,
			grantTtlMinutes: 60,
		});
		const grantExpiresAt = now + 60 * 60_000;
		now += 59 * 60_000;
		const joined = join(state, joinBody(newDevice(), invite.token, "Olya"));
		if (joined.result.status !== "pending") throw new Error("expected a pending join");
		expect(joined.result.expiresAt).toBe(grantExpiresAt);
		expect(state.joins.pending()).toMatchObject([{ grantExpiresAt, expiresAt: grantExpiresAt }]);
		const { joinId } = joined.result;
		now += 2 * 60_000;
		expect(refusal(() => approveJoin(state, joinId))).toBe("unknown-join");
		expect(state.store.people()).toEqual([]);
	});

	test("a device already on the host that opens a share gets the grant on its own person", () => {
		const person = state.store.addPerson({
			name: "Ivan",
			role: "viewer",
			on: { kind: "session", id: "s1" },
		});
		const device = newDevice();
		const registered = state.store.addDevice(person.id, {
			name: "Phone",
			publicKey: device.publicKey,
		});
		const before = state.store.generation(person.id);
		const invite = state.invites.create({
			role: "prompter",
			requireApproval: false,
			scope: { kind: "session", id: "s2" },
		});
		const joined = join(state, joinBody(device, invite.token, "Someone else"));
		expect(joined.result).toMatchObject({ status: "joined", principal: { name: "Ivan" } });
		expect(signIn(state, sessionBody(device)).principal.deviceId).toBe(registered.id);
		expect(state.store.people()).toHaveLength(1);
		expect(state.store.person(person.id)?.grants).toEqual([
			{ role: "viewer", on: { kind: "session", id: "s1" } },
			{ role: "prompter", on: { kind: "session", id: "s2" } },
		]);
		expect(state.store.person(person.id)?.devices).toHaveLength(1);
		expect(state.store.generation(person.id)).toBeGreaterThan(before);
		expect(joined.revoked).toEqual({ personId: person.id });
	});
});

test("a request that is already somebody's opens a share as them, on a new device; a host invite does not", () => {
	const person = state.store.addPerson({ name: "Ivan", role: "viewer", identities: ["tailnet:i"] });
	const principal: Principal = { id: person.id, kind: "person", grants: [], personId: person.id };
	const share = state.invites.create({ role: "prompter", scope: { kind: "session", id: "s2" } });
	const device = newDevice();
	const joined = join(state, joinBody(device, share.token, "Someone else"), principal);
	if (joined.result.status !== "pending") throw new Error("expected a pending join");
	expect(state.joins.pending()).toMatchObject([{ personName: "Ivan", forPersonId: person.id }]);
	approveJoin(state, joined.result.joinId);
	expect(state.store.people()).toHaveLength(1);
	expect(state.store.findDeviceByKey(device.publicKey)?.person.grants).toEqual([
		{ role: "viewer", on: "host" },
		{ role: "prompter", on: { kind: "session", id: "s2" } },
	]);

	const invite = state.invites.create({ role: "full", requireApproval: false });
	join(state, joinBody(newDevice(), invite.token, "Petra"), principal);
	expect(state.store.person(person.id)?.grants[0]).toEqual({ role: "viewer", on: "host" });
	expect(state.store.people().map(({ name }) => name)).toEqual(["Ivan", "Petra"]);
});

test("a share for no more than someone's role on the host adds nothing, waits for nobody and stays open", () => {
	const guest = newDevice();
	const invite = state.invites.create({ role: "prompter", requireApproval: false });
	join(state, joinBody(guest, invite.token, "Petra"));
	const scope = { kind: "session", id: "s2" } as const;
	const share = state.invites.create({ role: "prompter", scope });
	expect(join(state, joinBody(guest, share.token)).result).toMatchObject({
		status: "joined",
		principal: { name: "Petra", role: "prompter" },
	});
	expect(state.store.people()).toMatchObject([{ grants: [{ role: "prompter", on: "host" }] }]);
	expect(join(state, joinBody(newDevice(), share.token, "Sam")).result.status).toBe("pending");

	const more = state.invites.create({ role: "full", scope });
	expect(join(state, joinBody(guest, more.token)).result.status).toBe("pending");
});

describe("principalFor", () => {
	test("the owner token wins, a session names its person, anything else is anonymous", () => {
		expect(principalFor(state, { ownerTokens: [null, state.ownerToken.value] })).toEqual({
			...LOCAL_OWNER,
			generation: 0,
		});
		expect(principalFor(state, { ownerTokens: ["wrong"] }).kind).toBe("anonymous");
		expect(principalFor(state, { session: "unknown" }).kind).toBe("anonymous");
		expect(summaryOf(state, LOCAL_OWNER)).toEqual({ kind: "owner", role: "owner" });

		const olya = state.store.addPerson({ name: "Olya", role: "viewer" });
		const device = newDevice();
		const registered = state.store.addDevice(olya.id, {
			name: "Phone",
			publicKey: device.publicKey,
		});
		const { session } = signIn(state, sessionBody(device));
		const principal = principalFor(state, { session: session.value });
		expect(summaryOf(state, principal)).toEqual({
			kind: "person",
			personId: olya.id,
			name: "Olya",
			role: "viewer",
		});
		state.store.revokeDevice(registered.id);
		expect(principalFor(state, { session: session.value }).kind).toBe("anonymous");
	});

	test("a principal goes stale once its person is re-roled, revoked or removed, or the token rotates", () => {
		const owner = principalFor(state, { ownerTokens: [state.ownerToken.value] });
		const olya = state.store.addPerson({ name: "Olya", role: "full" });
		const phone = state.store.addDevice(olya.id, {
			name: "Phone",
			publicKey: newDevice().publicKey,
		});
		const laptop = state.store.addDevice(olya.id, {
			name: "Laptop",
			publicKey: newDevice().publicKey,
		});
		const resolved = (deviceId = laptop.id) =>
			principalFor(state, { session: state.sessions.create(olya.id, deviceId).value });
		const before = resolved();
		expect(isCurrentPrincipal(state, before)).toBe(true);
		expect(isCurrentPrincipal(state, owner)).toBe(true);
		expect(isCurrentPrincipal(state, principalFor(state, {}))).toBe(true);

		state.store.setRole(olya.id, "viewer");
		expect(isCurrentPrincipal(state, before)).toBe(false);
		const reRoled = resolved();
		expect(isCurrentPrincipal(state, reRoled)).toBe(true);
		const onPhone = resolved(phone.id);
		state.store.revokeDevice(phone.id);
		expect(isCurrentPrincipal(state, onPhone)).toBe(false);
		expect(isCurrentPrincipal(state, reRoled)).toBe(true);
		signOutPerson(state, olya.id);
		expect(isCurrentPrincipal(state, reRoled)).toBe(false);
		const tablet = state.store.addDevice(olya.id, {
			name: "Tablet",
			publicKey: newDevice().publicKey,
		});
		const onTablet = resolved(tablet.id);
		expect(isCurrentPrincipal(state, onTablet)).toBe(true);
		state.store.removePerson(olya.id);
		expect(isCurrentPrincipal(state, onTablet)).toBe(false);

		state.ownerToken.rotate();
		expect(isCurrentPrincipal(state, owner)).toBe(false);
		expect(
			isCurrentPrincipal(state, principalFor(state, { ownerTokens: [state.ownerToken.value] })),
		).toBe(true);
	});
});
