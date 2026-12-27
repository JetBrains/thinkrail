import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANONYMOUS } from "../access";
import {
	approveJoin,
	createPeopleState,
	denyJoin,
	mintViewToken,
	type PeopleState,
	viewPrincipal,
} from "./flows";
import { JOIN_TTL_MS } from "./joins";
import { accessState, removePerson, setTailscale } from "./manage";
import { attributeTailnet, type TailnetIdentity } from "./tailnet";

const OLYA: TailnetIdentity = {
	loginName: "Olya@Example.com",
	displayName: "Olya",
	nodeName: "olya-phone.example-tailnet.ts.net",
};

let dir: string;
let now: number;
let state: PeopleState;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "thinkrail-people-tailnet-"));
	now = 1_000_000;
	state = createPeopleState(dir, { now: () => now, env: {}, hostName: "test-host" });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("attributeTailnet", () => {
	test("is nobody while Tailscale mode is off", () => {
		expect(attributeTailnet(state, OLYA)).toEqual({ principal: ANONYMOUS, changed: false });
		expect(state.store.people()).toEqual([]);
	});

	test("provisions a new login with the default role, keyed tailscale:<login>, once", () => {
		setTailscale(state, { enabled: true, newPeople: "prompter" });
		const first = attributeTailnet(state, OLYA);
		expect(first.changed).toBe(true);
		const person = state.store.findByIdentity("tailscale:olya@example.com");
		expect(person).toMatchObject({ name: "Olya", grants: [{ role: "prompter", on: "host" }] });
		expect(first.principal).toEqual({
			id: person?.id ?? "",
			kind: "person",
			grants: [{ role: "prompter", on: "host" }],
			personId: person?.id ?? "",
			deviceId: "tailscale:olya@example.com",
			generation: 0,
		});
		expect(attributeTailnet(state, OLYA)).toEqual({ principal: first.principal, changed: false });
		expect(state.store.people()).toHaveLength(1);
	});

	test("asks the owner once per login and admits the login on approval", () => {
		setTailscale(state, { enabled: true, newPeople: "ask" });
		const asked = attributeTailnet(state, OLYA);
		expect(asked).toEqual({
			principal: ANONYMOUS,
			waiting: { loginName: "olya@example.com", status: "pending" },
			changed: true,
		});
		expect(attributeTailnet(state, OLYA).changed).toBe(false);
		const [pending] = accessState(state, []).pending;
		expect(pending).toMatchObject({
			personName: "Olya",
			deviceName: "olya-phone",
			role: "viewer",
			tailnetLogin: "olya@example.com",
		});
		expect(pending?.code).toBeUndefined();
		attributeTailnet(state, { loginName: "dana@example.com", displayName: "Dana" });
		expect(
			accessState(state, []).pending.find((join) => join.personName === "Dana")?.deviceName,
		).toBe("");
		approveJoin(state, pending?.id ?? "");
		expect(attributeTailnet(state, OLYA).principal).toMatchObject({
			kind: "person",
			grants: [{ role: "viewer", on: "host" }],
		});
		expect(accessState(state, []).people.find((person) => !person.owner)?.tailnetLogins).toEqual([
			"olya@example.com",
		]);
	});

	test("a refused login stays refused for the retention window, then may ask again", () => {
		setTailscale(state, { enabled: true });
		attributeTailnet(state, OLYA);
		denyJoin(state, accessState(state, []).pending[0]?.id ?? "");
		expect(attributeTailnet(state, OLYA)).toMatchObject({
			waiting: { status: "denied" },
			changed: false,
		});
		now += 2 * JOIN_TTL_MS;
		expect(attributeTailnet(state, OLYA)).toMatchObject({
			waiting: { status: "pending" },
			changed: true,
		});
	});

	test("the owner's logins are the owner person, taken from whoever held them", () => {
		setTailscale(state, { enabled: true, newPeople: "full" });
		const olya = attributeTailnet(state, OLYA).principal;
		expect(setTailscale(state, { ownerLogins: [" olya@example.com "] })).toEqual({ tailnet: true });
		const owner = state.store.ownerPerson();
		expect(attributeTailnet(state, OLYA).principal).toMatchObject({
			personId: owner.id,
			grants: [{ role: "owner", on: "host" }],
		});
		expect(state.store.person(olya.personId ?? "")?.identities).toBeUndefined();
		expect(setTailscale(state, { ownerLogins: ["olya@example.com"] })).toBeNull();
		expect(setTailscale(state, { newPeople: "viewer" })).toBeNull();
		expect(setTailscale(state, { serve: true })).toEqual({ tailnet: true });
		expect(accessState(state, []).tailscale).toEqual({
			enabled: true,
			newPeople: "viewer",
			serve: true,
		});
	});

	test("refuses malformed settings without changing anything", () => {
		for (const params of [
			{ newPeople: "owner" },
			{ enabled: "yes" },
			{ ownerLogins: ["has space"] },
			{ ownerLogins: "olya@example.com" },
		]) {
			expect(() => setTailscale(state, params)).toThrow();
		}
		expect(state.store.tailscale()).toEqual({ enabled: false, newPeople: "ask", serve: false });
	});

	test("a removed tailnet person is asked about again, and view URLs follow the mode", () => {
		setTailscale(state, { enabled: true, newPeople: "prompter" });
		const { principal } = attributeTailnet(state, OLYA);
		const { token } = mintViewToken(state, principal, "w1", "site/index.html");
		expect(viewPrincipal(state, token, "w1", "site/index.html")).toEqual(principal);
		setTailscale(state, { enabled: false });
		expect(viewPrincipal(state, token, "w1", "site/index.html")).toBe(ANONYMOUS);
		setTailscale(state, { enabled: true, newPeople: "ask" });
		removePerson(state, principal.personId ?? "");
		expect(viewPrincipal(state, token, "w1", "site/index.html")).toBe(ANONYMOUS);
		expect(attributeTailnet(state, OLYA).waiting).toEqual({
			loginName: "olya@example.com",
			status: "pending",
		});
	});
});
