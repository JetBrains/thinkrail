import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateway } from "@thinkrail/server";
import { findFreePort } from "@thinkrail/shared/freePort";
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

async function runClaimLink(dataDir: string, ...args: string[]) {
	const child = Bun.spawn(
		[process.execPath, join(import.meta.dir, "index.ts"), "claim-link", ...args],
		{
			env: { ...process.env, THINKRAIL_DATA_DIR: dataDir, THINKRAIL_OWNER_TOKEN: "" },
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [stdout, stderr] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	return { exitCode: await child.exited, stdout, stderr };
}

test.skipIf(process.platform === "win32")(
	"claim-link finds the running team server by itself and prints a link for its admin",
	async () => {
		const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "trpi-claim-")));
		const first = await findFreePort(21_500, "127.0.0.1");
		const gateway = await createGateway({
			port: 0,
			hostname: "127.0.0.1",
			spawner: {
				kind: "os-user",
				ensure: async () => ({ socketPath: "" }),
				stop: async () => {},
				status: async () => "stopped",
			},
			dir: join(dataDir, "gateway"),
			llmPort: 0,
			hostPorts: { first, last: first },
		});
		const origin = `http://127.0.0.1:${gateway.port}`;
		try {
			const printed = await runClaimLink(dataDir);
			expect([printed.exitCode, printed.stderr]).toEqual([0, ""]);
			expect(printed.stdout).toStartWith(`claim → ${origin}/gateway/claim#k=`);
			expect(printed.stdout).toContain("will administer this team server");
			const asked = await runClaimLink(dataDir, "--url", origin);
			expect(asked.exitCode).toBe(1);
			expect(asked.stderr).toContain("run this as root without --url");
		} finally {
			gateway.stop();
		}
		const stopped = await runClaimLink(dataDir);
		expect([stopped.exitCode, stopped.stdout]).toEqual([1, ""]);
		expect(stopped.stderr).toContain("No `thinkrail serve` or `thinkrail gateway`");
		rmSync(dataDir, { recursive: true, force: true });
	},
	60_000,
);
