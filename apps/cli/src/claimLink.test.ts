import { expect, test } from "bun:test";
import { claimLinkText } from "./claimLink";

const EXPIRES = Date.UTC(2026, 0, 1, 12, 0);

test("a claim link for this computer prints no QR code, and says why", async () => {
	for (const origin of ["http://127.0.0.1:3000", "http://localhost:3000", "http://[::1]:3000"]) {
		const text = await claimLinkText(`${origin}/claim#k=token&fp=print`, EXPIRES);
		expect(text.split("\n")).toHaveLength(3);
		expect(text).toContain(`claim → ${origin}/claim#k=token&fp=print`);
		expect(text).toContain("only on this computer");
	}
});

test("a link for an owned host says that it adds a device for the owner", async () => {
	const text = await claimLinkText(
		"http://127.0.0.1:3000/join#k=token&fp=print&device=1",
		EXPIRES,
		"join",
	);
	expect(text).toContain("join → http://127.0.0.1:3000/join#k=token&fp=print&device=1");
	expect(text).toContain("add it as the owner's");
	expect(text).not.toContain("will own this host");
});

test("a claim link another device can open prints its QR code", async () => {
	const text = await claimLinkText("https://203.0.113.7/claim#k=token&fp=print", EXPIRES);
	expect(text.split("\n").length).toBeGreaterThan(5);
	expect(text).not.toContain("only on this computer");
});
