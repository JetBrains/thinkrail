import { expect, test } from "bun:test";
import { fingerprintOf, linkNames } from "./pair";

test("a fingerprint reads as the host prints it: SHA-256 of the raw key, four groups of four", () => {
	const key = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
	expect(fingerprintOf(key)).toMatch(/^[0-9A-F]{4}( [0-9A-F]{4}){3}$/);
	expect(fingerprintOf(key)).toBe(
		new Bun.CryptoHasher("sha256")
			.update(Buffer.from(key, "base64url"))
			.digest("hex")
			.slice(0, 16)
			.toUpperCase()
			.replace(/(.{4})(?!$)/g, "$1 "),
	);
	expect(fingerprintOf("not base64url!")).toBeNull();
});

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
