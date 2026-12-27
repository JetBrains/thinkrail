import { expect, test } from "bun:test";
import { linkNames } from "./pair";

test("a link's names: the given ones, the invite's person name, none for a person's new device", () => {
	const defaults = { deviceName: "CLI on box", personName: "olya" };
	expect(linkNames("https://h/claim#k=t", {}, defaults)).toEqual({
		deviceName: "CLI on box",
		personName: "olya",
	});
	expect(linkNames("https://h/join#k=t&name=Olya+L", {}, defaults)).toEqual({
		deviceName: "CLI on box",
		personName: "Olya L",
	});
	expect(linkNames("https://h/join#k=t&device=1", { personName: "x" }, defaults)).toEqual({
		deviceName: "CLI on box",
	});
	expect(
		linkNames("https://h/join#k=t&name=Olya", { deviceName: "Laptop", personName: "Me" }, defaults),
	).toEqual({ deviceName: "Laptop", personName: "Me" });
});
