import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createLocalApi,
	discoverLocalApi,
	LOCAL_API_WARN_INTERVAL_MS,
	type LocalApiOptions,
} from "./localApi";

const posix = describe.skipIf(process.platform === "win32");

const STATUS = {
	BackendState: "Running",
	Self: { DNSName: "box.example-tailnet.ts.net.", HostName: "box" },
	MagicDNSSuffix: "example-tailnet.ts.net",
	CurrentTailnet: { Name: "olya@example.com", MagicDNSSuffix: "example-tailnet.ts.net" },
};

const PERSON = {
	Node: {
		StableID: "nAbC123CNTRL",
		Name: "olya-phone.example-tailnet.ts.net.",
		Addresses: ["100.64.0.2/32", "fd7a:115c:a1e0::2/128"],
	},
	UserProfile: {
		LoginName: "olya@example.com",
		DisplayName: "Olya",
		ProfilePicURL: "https://example.com/olya.png",
	},
};

const TAGGED = {
	Node: { StableID: "nTag", Name: "ci.example-tailnet.ts.net.", Tags: ["tag:ci"], Addresses: [] },
	UserProfile: { LoginName: "tagged-devices", DisplayName: "tagged-devices" },
};

interface Seen {
	url: string;
	host: string | null;
	secTailscale: string | null;
	authorization: string | null;
}

type Mode = "ok" | "refuse" | "hang" | "garbage";

let dir: string;
let mode: Mode;
let seen: Seen[];
let warnings: string[];
let clock: number;
let servers: { stop(force?: boolean): unknown }[];

function localApiHandler(token?: string): (request: Request) => Response | Promise<Response> {
	return (request) => {
		seen.push({
			url: request.url,
			host: request.headers.get("host"),
			secTailscale: request.headers.get("sec-tailscale"),
			authorization: request.headers.get("authorization"),
		});
		const authorized =
			token === undefined || request.headers.get("authorization") === `Basic ${btoa(`:${token}`)}`;
		if (
			mode === "refuse" ||
			!authorized ||
			request.headers.get("sec-tailscale") !== "localapi" ||
			request.headers.get("host") !== "local-tailscaled.sock"
		) {
			return new Response("forbidden", { status: 403 });
		}
		if (mode === "hang") return new Promise<Response>(() => {});
		if (mode === "garbage") return new Response("not json");
		const url = new URL(request.url);
		if (url.pathname === "/localapi/v0/status") return Response.json(STATUS);
		if (url.pathname === "/localapi/v0/whois") {
			const addr = url.searchParams.get("addr");
			if (addr === "100.64.0.2:51234") return Response.json(PERSON);
			if (addr === "100.64.0.9:443") return Response.json(TAGGED);
			return new Response("no match for IP:port", { status: 404 });
		}
		return new Response("not found", { status: 404 });
	};
}

function serveUnix(): string {
	const socketPath = join(dir, "ts.sock");
	servers.push(Bun.serve({ unix: socketPath, fetch: localApiHandler() }));
	return socketPath;
}

function client(options: LocalApiOptions) {
	return createLocalApi({
		now: () => clock,
		log: { warn: (message) => warnings.push(message) },
		...options,
	});
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "trts-"));
	mode = "ok";
	seen = [];
	warnings = [];
	clock = 1_000_000;
	servers = [];
});

afterEach(() => {
	for (const server of servers) server.stop(true);
	rmSync(dir, { recursive: true, force: true });
});

posix("LocalAPI over the unix socket", () => {
	test("reads status with the LocalAPI headers", async () => {
		const api = client({ platform: "linux", socketPath: serveUnix() });

		expect(await api.status()).toEqual({
			selfDnsName: "box.example-tailnet.ts.net",
			tailnet: "olya@example.com",
			magicDnsSuffix: "example-tailnet.ts.net",
			backendState: "Running",
		});
		expect(seen).toEqual([
			{
				url: "http://local-tailscaled.sock/localapi/v0/status?peers=false",
				host: "local-tailscaled.sock",
				secTailscale: "localapi",
				authorization: null,
			},
		]);
	});

	test("maps a whois answer to the tailnet login and node", async () => {
		const api = client({ platform: "linux", socketPath: serveUnix() });

		expect(await api.whois("100.64.0.2:51234")).toEqual({
			loginName: "olya@example.com",
			displayName: "Olya",
			profilePicUrl: "https://example.com/olya.png",
			nodeName: "olya-phone.example-tailnet.ts.net",
			nodeId: "nAbC123CNTRL",
			tailscaleIps: ["100.64.0.2", "fd7a:115c:a1e0::2"],
		});
		expect(seen[0]?.url).toBe(
			"http://local-tailscaled.sock/localapi/v0/whois?addr=100.64.0.2%3A51234",
		);
	});

	test("answers null for a peer outside the tailnet and for a tagged node, without warning", async () => {
		const api = client({ platform: "linux", socketPath: serveUnix() });

		expect(await api.whois("192.168.1.20:5000")).toBeNull();
		expect(await api.whois("100.64.0.9:443")).toBeNull();
		expect(warnings).toEqual([]);
	});

	test("a request without the LocalAPI headers is refused, and a refusal is a null", async () => {
		const socketPath = serveUnix();
		const bare = await fetch("http://local-tailscaled.sock/localapi/v0/status", {
			unix: socketPath,
		});
		expect(bare.status).toBe(403);

		mode = "refuse";
		const api = client({ platform: "linux", socketPath });
		expect(await api.status()).toBeNull();
		expect(await api.whois("100.64.0.2:51234")).toBeNull();
		expect(warnings).toEqual(["LocalAPI status answered HTTP 403"]);
	});

	test("gives up after the timeout", async () => {
		mode = "hang";
		const api = client({ platform: "linux", socketPath: serveUnix(), timeoutMs: 50 });
		const started = performance.now();

		expect(await api.status()).toBeNull();
		expect(performance.now() - started).toBeLessThan(1_500);
		expect(warnings).toEqual(["LocalAPI status timed out"]);
	});

	test("throttles the warning across repeated failures", async () => {
		mode = "garbage";
		const api = client({ platform: "linux", socketPath: serveUnix() });

		await api.status();
		await api.status();
		clock += LOCAL_API_WARN_INTERVAL_MS;
		await api.status();

		expect(warnings).toEqual(["LocalAPI status failed", "LocalAPI status failed"]);
	});

	test("is null without warning when no tailscaled socket exists", async () => {
		const api = client({ platform: "linux", socketPath: join(dir, "absent.sock") });

		expect(await api.status()).toBeNull();
		expect(seen).toEqual([]);
		expect(warnings).toEqual([]);
	});
});

test("Windows is unsupported", () => {
	expect(discoverLocalApi({ platform: "win32", socketPath: import.meta.path })).toBeNull();
});

posix("macOS sameuserproof discovery", () => {
	const containerDir = (home: string) =>
		join(home, "Library", "Group Containers", "W5364U7YZB.io.tailscale.ipn.macos");

	test("finds the App Store proof in the group container and uses it as Basic auth", async () => {
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: localApiHandler("s3cr3t-tok"),
		});
		servers.push(server);
		const port = Number(server.port);
		const home = join(dir, "home");
		mkdirSync(containerDir(home), { recursive: true });
		writeFileSync(join(containerDir(home), `sameuserproof-${port}-s3cr3t-tok`), "");
		const options = { platform: "darwin" as const, home, macsysDir: join(dir, "no-macsys") };

		expect(discoverLocalApi(options)).toEqual({
			kind: "tcp",
			port,
			token: "s3cr3t-tok",
		});
		expect((await client(options).status())?.backendState).toBe("Running");
		expect(seen[0]).toMatchObject({
			host: "local-tailscaled.sock",
			secTailscale: "localapi",
			authorization: `Basic ${btoa(":s3cr3t-tok")}`,
		});
	});

	test("keeps the discovered endpoint until a request to it fails, then looks again", async () => {
		const home = join(dir, "home");
		mkdirSync(containerDir(home), { recursive: true });
		const serveWithProof = (token: string) => {
			const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: localApiHandler(token) });
			const proof = join(containerDir(home), `sameuserproof-${server.port}-${token}`);
			writeFileSync(proof, "");
			return { server, proof };
		};
		const first = serveWithProof("first");
		const api = client({ platform: "darwin", home, macsysDir: join(dir, "none") });
		expect((await api.status())?.backendState).toBe("Running");

		await first.server.stop(true);
		rmSync(first.proof);
		servers.push(serveWithProof("second").server);

		expect(await api.status()).toBeNull();
		expect((await api.status())?.backendState).toBe("Running");
		expect(seen.map((request) => request.authorization)).toEqual([
			`Basic ${btoa(":first")}`,
			`Basic ${btoa(":second")}`,
		]);
	});

	test("prefers the newest App Store proof", () => {
		const home = join(dir, "home");
		mkdirSync(containerDir(home), { recursive: true });
		const old = join(containerDir(home), "sameuserproof-41000-old");
		writeFileSync(old, "");
		utimesSync(old, new Date(2_000_000_000), new Date(2_000_000_000));
		writeFileSync(join(containerDir(home), "sameuserproof-42000-new"), "");
		writeFileSync(join(containerDir(home), "sameuserproof-notaport-x"), "");

		expect(discoverLocalApi({ platform: "darwin", home, macsysDir: join(dir, "none") })).toEqual({
			kind: "tcp",
			port: 42000,
			token: "new",
		});
	});

	test("reads the standalone app's ipnport link and proof file first", () => {
		const home = join(dir, "home");
		mkdirSync(containerDir(home), { recursive: true });
		writeFileSync(join(containerDir(home), "sameuserproof-42000-appstore"), "");
		const macsys = join(dir, "Library-Tailscale");
		mkdirSync(macsys);
		symlinkSync("43210", join(macsys, "ipnport"));
		writeFileSync(join(macsys, "sameuserproof-43210"), "macsys-token\n");

		expect(discoverLocalApi({ platform: "darwin", home, macsysDir: macsys })).toEqual({
			kind: "tcp",
			port: 43210,
			token: "macsys-token",
		});
	});

	test("accepts ipnport as a plain file", () => {
		const macsys = join(dir, "Library-Tailscale");
		mkdirSync(macsys);
		writeFileSync(join(macsys, "ipnport"), "43211\n");
		writeFileSync(join(macsys, "sameuserproof-43211"), "tok");

		expect(discoverLocalApi({ platform: "darwin", home: dir, macsysDir: macsys })).toEqual({
			kind: "tcp",
			port: 43211,
			token: "tok",
		});
	});

	test("falls back to an explicit socket, and is null with neither", () => {
		const options = { platform: "darwin" as const, home: dir, macsysDir: join(dir, "none") };
		const socketPath = serveUnix();

		expect(discoverLocalApi(options)).toBeNull();
		expect(discoverLocalApi({ ...options, socketPath })).toEqual({ kind: "unix", socketPath });
	});
});
