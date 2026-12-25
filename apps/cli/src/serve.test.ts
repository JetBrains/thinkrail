import { afterAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { type NetworkInterfaceInfo, tmpdir } from "node:os";
import { join } from "node:path";
import { pairDevice } from "@thinkrail/channel/link";
import { findFreePort } from "@thinkrail/shared/freePort";
import { toolHomeEnv } from "@thinkrail/shared/toolHomes";
import { parseServeArgs } from "./args";
import { publicBindAddress } from "./bindAddress";
import { servePlan } from "./serve";

const address = (family: "IPv4" | "IPv6", internal = false): NetworkInterfaceInfo => ({
	...(family === "IPv6" ? { family, scopeid: 0 } : { family }),
	address: family === "IPv6" ? "2001:4860::8" : "198.51.100.1",
	netmask: "",
	mac: "00:00:00:00:00:00",
	internal,
	cidr: null,
});
const IPV4_ONLY = { lo: [address("IPv6", true)], eth0: [address("IPv4")] };
const DUAL_STACK = { eth0: [address("IPv4"), address("IPv6")] };

describe("servePlan", () => {
	test("--public certifies the given identifiers, else the detected public address", () => {
		const named = parseServeArgs(["--public", "--domain", "host.example.com"]);
		expect(servePlan(named, null, DUAL_STACK).hostname).toBe("::");
		expect(servePlan(named, null, IPV4_ONLY)).toEqual({
			hostname: "0.0.0.0",
			identifiers: [{ type: "dns", value: "host.example.com" }],
			publicUrls: ["https://host.example.com"],
			localUrl: "https://127.0.0.1:443",
		});
		const detected = servePlan(parseServeArgs(["--public", "--port", "8443"]), "2001:4860::8");
		expect(detected).toMatchObject({
			hostname: "::",
			identifiers: [{ type: "ip", value: "2001:4860::8" }],
			publicUrls: ["https://[2001:4860::8]:8443"],
		});
		expect(() => servePlan(parseServeArgs(["--public"]), null)).toThrow("--ip <address>");
	});

	test("a domain is served over IPv6 too where the machine has it, an IP address over its own family", () => {
		const domain = [{ type: "dns" as const, value: "host.example.com" }];
		const v4 = [{ type: "ip" as const, value: "203.0.113.5" }];
		const v6 = [{ type: "ip" as const, value: "2001:4860::8" }];
		expect(publicBindAddress(domain, DUAL_STACK)).toBe("::");
		expect(publicBindAddress([...v4, ...domain], DUAL_STACK)).toBe("::");
		expect(publicBindAddress(domain, IPV4_ONLY)).toBe("0.0.0.0");
		expect(publicBindAddress(v4, DUAL_STACK)).toBe("0.0.0.0");
		expect(publicBindAddress(v6, IPV4_ONLY)).toBe("::");
	});

	test("behind a proxy or local, the host listens on loopback only", () => {
		expect(servePlan(parseServeArgs(["--behind-proxy", "--domain", "a.example"]), null)).toEqual({
			hostname: "127.0.0.1",
			identifiers: [],
			publicUrls: ["https://a.example"],
			localUrl: "http://127.0.0.1:24242",
		});
		expect(servePlan(parseServeArgs([]), "198.51.100.1")).toMatchObject({
			hostname: "127.0.0.1",
			publicUrls: [],
		});
	});
});

const root = mkdtempSync(join(tmpdir(), "thinkrail-serve-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function cliEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !key.startsWith("THINKRAIL_")) env[key] = value;
	}
	return {
		...env,
		...toolHomeEnv(join(root, "home")),
		THINKRAIL_DATA_DIR: join(root, "data"),
		THINKRAIL_STATIC_DIR: join(root, "no-web"),
		THINKRAIL_NO_ANALYTICS: "1",
		PI_CODING_AGENT_DIR: join(root, "agent"),
		PI_OFFLINE: "1",
	};
}

const entry = join(import.meta.dir, "index.ts");
const CLAIM_LINE = /^claim → (http:\/\/127\.0\.0\.1:\d+\/claim#k=([\w-]{43})&fp=([\w-]{43}))$/m;

async function readUntil(
	stream: ReadableStream<Uint8Array>,
	pattern: RegExp,
): Promise<RegExpExecArray> {
	const decoder = new TextDecoder();
	let text = "";
	for await (const chunk of stream) {
		text += decoder.decode(chunk, { stream: true });
		const match = pattern.exec(text);
		if (match) return match;
	}
	throw new Error(`the output ended without ${pattern}:\n${text}`);
}

test("a serve that starts no host asks for no web app", () => {
	const help = Bun.spawnSync([process.execPath, entry, "serve", "--help"], { env: cliEnv() });
	expect(help.exitCode).toBe(0);
	expect(help.stderr.toString()).toBe("");
}, 60_000);

test("serve on an unclaimed host prints a claim link, and claim-link mints a new one", async () => {
	const port = await findFreePort(21_200, "127.0.0.1");
	const env = cliEnv();
	const serve = Bun.spawn([process.execPath, entry, "serve", "--port", String(port)], {
		env,
		stdout: "pipe",
		stderr: "inherit",
	});
	try {
		const printed = await readUntil(serve.stdout, CLAIM_LINE);
		expect(printed[1]).toStartWith(`http://127.0.0.1:${port}/claim#k=`);

		const claimLink = Bun.spawnSync([process.execPath, entry, "claim-link"], { env });
		expect(claimLink.exitCode).toBe(0);
		const minted = CLAIM_LINE.exec(claimLink.stdout.toString());
		expect(minted?.[1]).toStartWith(`http://127.0.0.1:${port}/claim#k=`);
		expect(minted?.[2]).not.toBe(printed[2]);
		expect(minted?.[3]).toBe(printed[3]);
	} finally {
		serve.kill("SIGTERM");
		await serve.exited;
	}
	if (process.platform !== "win32") {
		expect(existsSync(join(root, "data", "serve.json"))).toBe(false);
		expect(Bun.spawnSync([process.execPath, entry, "claim-link"], { env }).exitCode).toBe(1);
	}
}, 60_000);

test("on a host that has an owner, claim-link prints a link that adds a device for the owner", async () => {
	const port = await findFreePort(21_250, "127.0.0.1");
	const env = { ...cliEnv(), THINKRAIL_DATA_DIR: join(root, "owned") };
	const serve = Bun.spawn([process.execPath, entry, "serve", "--port", String(port)], {
		env,
		stdout: "pipe",
		stderr: "inherit",
	});
	const device = async () => {
		const pair = generateKeyPairSync("ed25519");
		const publicKey = pair.publicKey.export({ format: "jwk" }).x ?? "";
		return {
			publicKey,
			sign: async (data: Uint8Array) => new Uint8Array(sign(null, data, pair.privateKey)),
		};
	};
	const claimLink = () => Bun.spawnSync([process.execPath, entry, "claim-link"], { env });
	try {
		const [, claim = ""] = await readUntil(serve.stdout, CLAIM_LINE);
		const names = { personName: "Olivia", deviceName: "Laptop" };
		await pairDevice({ claimUrl: claim, deviceKey: await device(), names });
		const printed = claimLink();
		expect(printed.exitCode).toBe(0);
		const joinUrl = /^join → (\S+)$/m.exec(printed.stdout.toString())?.[1] ?? "";
		expect(joinUrl).toStartWith(`http://127.0.0.1:${port}/join#k=`);
		expect(new URL(joinUrl).hash).toEndWith("&device=1");
		await pairDevice({
			joinUrl,
			deviceKey: await device(),
			names: { deviceName: "New browser" },
		});
		const stored = await Bun.file(join(root, "owned", "access", "people.json")).json();
		expect(stored.people).toMatchObject([
			{ name: "Olivia", devices: [{ name: "Laptop" }, { name: "New browser" }] },
		]);
	} finally {
		serve.kill("SIGTERM");
		await serve.exited;
	}
}, 60_000);

test("serve refuses a port another program holds, on loopback and on every address", async () => {
	for (const hostname of ["127.0.0.1", "0.0.0.0"]) {
		const taken = Bun.serve({
			port: 0,
			hostname,
			development: false,
			fetch: () => new Response("other program"),
		});
		try {
			const serve = Bun.spawn([process.execPath, entry, "serve", "--port", String(taken.port)], {
				env: cliEnv(),
				stdout: "pipe",
				stderr: "pipe",
				timeout: 15_000,
			});
			const stderr = await new Response(serve.stderr).text();
			expect(await serve.exited).toBe(1);
			expect(stderr).toContain(`Port ${taken.port} is already in use.`);
			expect(await (await fetch(`http://127.0.0.1:${taken.port}/`)).text()).toBe("other program");
		} finally {
			await taken.stop(true);
		}
	}
}, 60_000);

test("a second serve cannot join the first one's port", async () => {
	const port = await findFreePort(21_400, "127.0.0.1");
	const start = (data: string) =>
		Bun.spawn([process.execPath, entry, "serve", "--port", String(port)], {
			env: { ...cliEnv(), THINKRAIL_DATA_DIR: join(root, data) },
			stdout: "pipe",
			stderr: "pipe",
			timeout: 20_000,
		});
	const first = start("first");
	try {
		await readUntil(first.stdout, CLAIM_LINE);
		const second = start("second");
		const stderr = await new Response(second.stderr).text();
		expect(await second.exited).toBe(1);
		expect(stderr).toContain(`Port ${port} is already in use.`);
	} finally {
		first.kill("SIGTERM");
		await first.exited;
	}
}, 60_000);

test("serve says when it cannot reach its relay", async () => {
	const port = await findFreePort(21_300, "127.0.0.1");
	const relayPort = await findFreePort(port + 1, "127.0.0.1");
	const relayUrl = `ws://127.0.0.1:${relayPort}#${"A".repeat(43)}`;
	const serve = Bun.spawn(
		[process.execPath, entry, "serve", "--port", String(port), "--relay-url", relayUrl],
		{ env: cliEnv(), stdout: "ignore", stderr: "pipe" },
	);
	try {
		await readUntil(
			serve.stderr,
			new RegExp(`^Cannot reach the relay at 127\\.0\\.0\\.1:${relayPort}\\.`, "m"),
		);
	} finally {
		serve.kill("SIGTERM");
		await serve.exited;
	}
}, 30_000);
