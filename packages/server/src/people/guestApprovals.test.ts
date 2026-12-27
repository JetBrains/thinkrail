import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gatewayJoinTranscript } from "@thinkrail/contracts";
import { createPeopleState, gatewayJoin, issueChallenge, type PeopleState } from "./flows";
import { createInvite, removePerson, revokeGrant } from "./manage";
import { tokenIdOf } from "./tokens";

let dir: string;
let state: PeopleState;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "thinkrail-guest-approvals-"));
	state = createPeopleState(dir, { env: {}, hostName: "box" });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const restarted = (): PeopleState => createPeopleState(dir, { env: {}, hostName: "box" });

function guest(chats: readonly string[]) {
	const [first = "s1", ...rest] = chats;
	const person = state.store.addPerson({
		name: "Misha",
		role: "prompter",
		on: { kind: "session", id: first },
	});
	for (const chat of rest) {
		state.store.addGrant(person.id, { role: "prompter", on: { kind: "session", id: chat } });
	}
	return person;
}

test("an approval is kept 0600 by chat and person, and survives a restart", () => {
	const misha = guest(["s1"]);
	state.guestApprovals.allow("s1", misha.id);
	expect(state.guestApprovals.has("s1", misha.id)).toBe(true);
	expect(state.guestApprovals.has("s2", misha.id)).toBe(false);
	expect(state.guestApprovals.has("s1", "p_other")).toBe(false);
	const file = join(dir, "guest-approvals.json");
	expect(statSync(file).mode & 0o777).toBe(0o600);
	expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
		version: 1,
		approvals: [{ sessionId: "s1", personId: misha.id }],
	});
	expect(restarted().guestApprovals.has("s1", misha.id)).toBe(true);
});

test("revoking a chat's grant drops that chat's approval; a wider grant's or the person's removal drops all of theirs", () => {
	const misha = guest(["s1", "s2"]);
	state.guestApprovals.allow("s1", misha.id);
	state.guestApprovals.allow("s2", misha.id);
	revokeGrant(state, misha.id, { kind: "session", id: "s1" });
	expect(restarted().guestApprovals.has("s1", misha.id)).toBe(false);
	expect(restarted().guestApprovals.has("s2", misha.id)).toBe(true);

	state.store.addGrant(misha.id, { role: "viewer", on: { kind: "workspace", id: "w1" } });
	revokeGrant(state, misha.id, { kind: "workspace", id: "w1" });
	expect(state.guestApprovals.has("s2", misha.id)).toBe(false);

	state.guestApprovals.allow("s2", misha.id);
	removePerson(state, misha.id);
	expect(restarted().guestApprovals.has("s2", misha.id)).toBe(false);
});

test("a deleted chat forgets its approvals; a share given anew starts without them", () => {
	const misha = guest(["s1"]);
	state.guestApprovals.allow("s1", misha.id);
	state.guestApprovals.forgetSession("s1");
	expect(state.guestApprovals.has("s1", misha.id)).toBe(false);

	const key = "gateway:gw_dana";
	const dana = state.store.addPerson({
		name: "Dana",
		role: "prompter",
		on: { kind: "session", id: "s1" },
		identities: [key],
	});
	state.guestApprovals.allow("s1", dana.id);
	const invite = createInvite(state, {
		role: "prompter",
		scope: { kind: "session", id: "s1" },
		requireApproval: false,
	});
	const inviteId = tokenIdOf(invite.token);
	const { challenge } = issueChallenge(state);
	const mac = createHmac("sha256", Buffer.from(invite.token, "utf8"))
		.update(gatewayJoinTranscript(state.identity.publicKey, challenge, inviteId))
		.digest("base64url");
	expect(gatewayJoin(state, "gw_dana", { inviteId, challenge, mac }).result.status).toBe("joined");
	expect(state.guestApprovals.has("s1", dana.id)).toBe(false);
});
