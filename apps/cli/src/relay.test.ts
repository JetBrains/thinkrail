import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pairingText } from "./relay";

const root = mkdtempSync(join(tmpdir(), "thinkrail-relay-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("the pairing block names the token and the command a host runs with the relay URL", () => {
	const text = pairingText("wss://203.0.113.5#key", "t0k", Date.UTC(2026, 0, 1, 12, 30));
	expect(text).toContain("pairing token: t0k (works once, until ");
	expect(text).toContain("thinkrail serve --relay-url 'wss://203.0.113.5#key' --relay-token t0k");
	expect(text).toContain("Settings → People & devices → Remote access");
});

test("relay-token mints a token into the data dir, with or without a relay running", () => {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !key.startsWith("THINKRAIL_")) env[key] = value;
	}
	env.THINKRAIL_DATA_DIR = join(root, "data");
	env.THINKRAIL_NO_ANALYTICS = "1";
	const minted = Bun.spawnSync(
		[process.execPath, join(import.meta.dir, "index.ts"), "relay-token"],
		{
			env,
		},
	);
	expect(minted.exitCode).toBe(0);
	expect(minted.stdout.toString()).toMatch(/^pairing token: [\w-]{43}$/m);
	expect(existsSync(join(root, "data", "relay", "pairing-token.json"))).toBe(true);
	const refused = Bun.spawnSync(
		[process.execPath, join(import.meta.dir, "index.ts"), "relay-token", "--force"],
		{ env },
	);
	expect(refused.exitCode).toBe(1);
}, 60_000);
