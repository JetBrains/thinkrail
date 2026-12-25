import { expect, test } from "bun:test";
import type { AccessPerson, PendingJoin } from "@thinkrail/contracts";
import { t } from "@thinkrail/locales/react";
import { joinAccessText } from "./accessText";

const chat = { kind: "session", id: "s1" } as const;
const vera: AccessPerson = {
	id: "p_vera",
	name: "Vera",
	createdAt: 0,
	role: "viewer",
	owner: false,
	devices: [],
	grants: [
		{ role: "viewer", scope: chat },
		{ role: "prompter", scope: { kind: "session", id: "s2" } },
		{ role: "prompter", scope: { kind: "workspace", id: "w1" }, expiresAt: 900 },
	],
};
const join: PendingJoin = {
	id: "j1",
	personName: "Vera",
	deviceName: "Laptop",
	role: "prompter",
	createdAt: 0,
	expiresAt: 2_000,
};
const text = (asked: Partial<PendingJoin>) =>
	joinAccessText(t, { ...join, ...asked }, [vera], 1_000);

test("a request says all the access its approval gives, also what a new device gets from its person", () => {
	expect(text({ scope: chat })).toBe("1 chat: Prompter");
	expect(text({})).toBe("Whole host: Prompter");
	expect(text({ role: "owner", forPersonId: vera.id })).toBe(
		"Whole host: Viewer · 1 chat: Viewer · 1 chat: Prompter",
	);
	expect(text({ scope: chat, forPersonId: vera.id })).toBe(
		"Whole host: Viewer · 2 chats: Prompter",
	);
});
