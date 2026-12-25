import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceRegisteredError, OwnerPersonError, PeopleStore, UnknownPersonError } from "./store";

const KEY_A = "A".repeat(43);
const KEY_B = "B".repeat(43);

let dir: string;
let now: number;
let store: PeopleStore;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "thinkrail-people-store-"));
	now = 1_000;
	store = new PeopleStore(dir, () => now);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("PeopleStore", () => {
	test("starts empty and creates the owner person once, on first need", () => {
		expect(store.people()).toEqual([]);
		expect(store.hasOwner()).toBe(false);
		const owner = store.ownerPerson();
		expect(owner).toMatchObject({ name: "Owner", grants: [{ role: "owner", on: "host" }] });
		expect(store.ownerPerson().id).toBe(owner.id);
		expect(store.hasOwner()).toBe(true);
		expect(new PeopleStore(dir).ownerPersonId()).toBe(owner.id);
		if (process.platform !== "win32") {
			expect(statSync(join(dir, "people.json")).mode & 0o777).toBe(0o600);
		}
	});

	test("adds people and devices, finds devices by key, renames and changes roles", () => {
		const olya = store.addPerson({ name: "Olya", role: "prompter" });
		const laptop = store.addDevice(olya.id, { name: "Laptop", publicKey: KEY_A });
		expect(store.findDeviceByKey(KEY_A)).toMatchObject({
			person: { id: olya.id },
			device: { id: laptop.id },
		});
		expect(() => store.addDevice(olya.id, { name: "Again", publicKey: KEY_A })).toThrow(
			DeviceRegisteredError,
		);
		store.renamePerson(olya.id, "Olga");
		store.renameDevice(laptop.id, "Work laptop");
		store.setRole(olya.id, "full");
		expect(store.person(olya.id)).toMatchObject({
			name: "Olga",
			grants: [{ role: "full", on: "host" }],
			devices: [{ name: "Work laptop", publicKey: KEY_A }],
		});
		expect(() => store.renamePerson("p_missing", "x")).toThrow(UnknownPersonError);
	});

	test("guards the owner person and revokes devices and people", () => {
		const owner = store.ownerPerson();
		expect(() => store.removePerson(owner.id)).toThrow(OwnerPersonError);
		expect(() => store.setRole(owner.id, "viewer")).toThrow(OwnerPersonError);
		const olya = store.addPerson({ name: "Olya", role: "viewer" });
		const phone = store.addDevice(olya.id, { name: "Phone", publicKey: KEY_B });
		expect(store.revokeDevice(phone.id).person.id).toBe(olya.id);
		expect(store.findDeviceByKey(KEY_B)).toBeUndefined();
		store.addDevice(olya.id, { name: "Phone", publicKey: KEY_B });
		expect(store.removePerson(olya.id).devices).toHaveLength(1);
		expect(store.findDeviceByKey(KEY_B)).toBeUndefined();
		expect(store.people().map((person) => person.id)).toEqual([owner.id]);
	});

	test("records last seen at most once a minute per device", () => {
		const olya = store.addPerson({ name: "Olya", role: "viewer" });
		const device = store.addDevice(olya.id, { name: "Phone", publicKey: KEY_A });
		store.touch(device.id);
		expect(store.findDevice(device.id)?.device.lastSeenAt).toBe(1_000);
		now = 30_000;
		store.touch(device.id);
		expect(store.findDevice(device.id)?.device.lastSeenAt).toBe(1_000);
		now = 61_000;
		store.touch(device.id);
		expect(store.findDevice(device.id)?.device.lastSeenAt).toBe(61_000);
	});

	test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"a last seen that cannot be written fails nothing",
		() => {
			const olya = store.addPerson({ name: "Olya", role: "viewer" });
			const device = store.addDevice(olya.id, { name: "Phone", publicKey: KEY_A });
			chmodSync(dir, 0o500);
			try {
				store.touch(device.id);
			} finally {
				chmodSync(dir, 0o700);
			}
			expect(store.findDevice(device.id)?.device.lastSeenAt).toBeUndefined();
		},
	);

	test("rereads a file changed underneath and sets a corrupt one aside", () => {
		store.addPerson({ name: "Olya", role: "viewer" });
		const other = new PeopleStore(dir, () => now);
		other.addPerson({ name: "Ivan", role: "viewer" });
		expect(store.people().map((person) => person.name)).toEqual(["Olya", "Ivan"]);
		writeFileSync(join(dir, "people.json"), "{ not json");
		expect(new PeopleStore(dir).people()).toEqual([]);
		expect(existsSync(join(dir, "people.json"))).toBe(false);
		expect(readdirSync(dir).some((name) => name.startsWith("people.json.corrupt-"))).toBe(true);
	});
});
