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

test("an empty or blank session file is not a session, so it cannot fail the listing", async () => {
	expect(await readSessionFileIdentity(file(""))).toBeNull();
	expect(await readSessionFileIdentity(file("\n  \r\n"))).toBeNull();
});

test("a file with content but no readable header still fails loudly", async () => {
	await expect(readSessionFileIdentity(file('{"type":"sess'))).rejects.toThrow(
		"unreadable or malformed",
	);
});

test("a valid header is read", async () => {
	expect(await readSessionFileIdentity(file('{"type":"session","id":"abc","cwd":"/w"}\n'))).toEqual(
		{ id: "abc", cwd: "/w" },
	);
});
