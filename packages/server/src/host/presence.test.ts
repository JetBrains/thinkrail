import { expect, test } from "bun:test";
import type { PresenceViewer } from "@thinkrail/contracts";
import { clientViewWire, createPresence } from "./presence";

const olya = { id: "p_olya", name: "Olya", owner: false };
const owner = { id: "p_owner", name: "Dana", owner: true };

function watched(typingMs = 20) {
	const changes: [string, PresenceViewer[]][] = [];
	const presence = createPresence({
		changed: (sessionId, viewers) => changes.push([sessionId, viewers]),
		typingMs,
	});
	return { presence, changes };
}

test("a chat's viewers are its people, one per person across devices, typing while any device types", () => {
	const { presence, changes } = watched();
	presence.update("phone", olya, "s1", false);
	presence.update("laptop", olya, "s1", true);
	presence.update("desk", owner, "s1", false);
	expect(presence.viewers("s1")).toEqual([
		{ ...olya, typing: true },
		{ ...owner, typing: false },
	]);
	expect(changes.map(([sessionId]) => sessionId)).toEqual(["s1", "s1", "s1"]);
	presence.update("laptop", olya, "s1", true);
	expect(changes).toHaveLength(3);
});

test("an owner who looked before the host had their person stays one viewer, under the person's id", () => {
	for (const order of [
		["desk", "phone"],
		["phone", "desk"],
	]) {
		const { presence } = watched();
		for (const device of order) {
			const viewer = device === "desk" ? { id: "owner", name: "", owner: true } : owner;
			presence.update(device, viewer, "s1", device === "desk");
		}
		expect(presence.viewers("s1")).toEqual([{ ...owner, typing: true }]);
		presence.clear();
	}
});

test("moving to another chat, closing and a typing pause each tell both chats' viewers", async () => {
	const { presence, changes } = watched();
	presence.update("laptop", olya, "s1", true);
	presence.update("laptop", olya, "s2", false);
	expect(changes.slice(-2)).toEqual([
		["s1", []],
		["s2", [{ ...olya, typing: false }]],
	]);
	presence.update("laptop", olya, "s2", true);
	await Bun.sleep(40);
	expect(changes.at(-1)).toEqual(["s2", [{ ...olya, typing: false }]]);
	presence.drop("laptop");
	expect(changes.at(-1)).toEqual(["s2", []]);
	presence.update("laptop", olya, null, false);
	expect(presence.viewers("s2")).toEqual([]);
});

test("the wire refuses a malformed update or interest", () => {
	const ctx = { clientKey: "c" };
	expect(() => clientViewWire.presence({ sessionId: 5 } as never, ctx)).toThrow();
	expect(() => clientViewWire.presence({ sessionId: "s1", typing: "yes" } as never, ctx)).toThrow();
	expect(() => clientViewWire.subscribe({ sessionIds: "s1" } as never, ctx)).toThrow();
	expect(clientViewWire.subscribe({ sessionIds: ["s1"] }, ctx)).toEqual({ ok: true });
	expect(clientViewWire.subscribe({ sessionIds: null }, ctx)).toEqual({ ok: true });
});
