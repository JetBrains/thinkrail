import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSessionFileIdentity } from "./agentSessionManager";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "trpi-session-id-"));
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

const file = (body: string) => {
	const path = join(dir, "s.jsonl");
	writeFileSync(path, body);
	return path;
};

test("a strict scan still rejects an empty transcript, so reconnect and disk lookups never see it as absent", async () => {
	await expect(readSessionFileIdentity(file(""))).rejects.toThrow("unreadable or malformed");
	await expect(readSessionFileIdentity(file("\n  \r\n"))).rejects.toThrow(
		"unreadable or malformed",
	);
});

test("the state snapshot may skip an empty or blank transcript", async () => {
	expect(await readSessionFileIdentity(file(""), { skipEmpty: true })).toBeNull();
	expect(await readSessionFileIdentity(file("\n  \r\n"), { skipEmpty: true })).toBeNull();
});

test("content without a readable header fails loudly even for the snapshot", async () => {
	await expect(readSessionFileIdentity(file('{"type":"sess'), { skipEmpty: true })).rejects.toThrow(
		"unreadable or malformed",
	);
});

test("a valid header is read", async () => {
	expect(await readSessionFileIdentity(file('{"type":"session","id":"abc","cwd":"/w"}\n'))).toEqual(
		{ id: "abc", cwd: "/w" },
	);
});
