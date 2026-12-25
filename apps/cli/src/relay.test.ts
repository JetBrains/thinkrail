import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

test("relay-token mints a token for the running relay, and none that would never work without one", () => {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !key.startsWith("THINKRAIL_")) env[key] = value;
	}
	const data = join(root, "data");
	env.THINKRAIL_DATA_DIR = data;
	env.THINKRAIL_NO_ANALYTICS = "1";
	const relayToken = (...args: string[]) =>
		Bun.spawnSync([process.execPath, join(import.meta.dir, "index.ts"), "relay-token", ...args], {
			env,
		});
	const stored = join(data, "relay", "pairing-token.json");
	const early = relayToken();
	expect(early.exitCode).toBe(1);
	expect(early.stderr.toString()).toContain("Start it first (`thinkrail relay`)");
	expect(existsSync(stored)).toBe(false);

	mkdirSync(data, { recursive: true });
	const url = "wss://203.0.113.5#key";
	writeFileSync(join(data, "relay.json"), JSON.stringify({ pid: process.pid, url }));
	const minted = relayToken();
	expect(minted.exitCode).toBe(0);
	expect(minted.stdout.toString()).toMatch(/^pairing token: [\w-]{43} \(works once/m);
	expect(minted.stdout.toString()).toContain(`--relay-url '${url}'`);
	expect(existsSync(stored)).toBe(true);
	expect(relayToken("--force").exitCode).toBe(1);
}, 60_000);
