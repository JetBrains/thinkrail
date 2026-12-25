import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { connect as connectPlain, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { connect } from "node:tls";
import { type AccessWhoami, PROTOCOL_VERSION, WS_CHANNELS } from "@thinkrail/contracts";
import { findFreePort } from "@thinkrail/shared/freePort";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import { OWNER_TOKEN_ENV } from "../people";
import { resetConfigCache } from "../settings";
import type { CertificateManager, ServedCertificate } from "../tls";
import { issueTestCertificate } from "../tls/testAcme";
import {
	certifiedServer,
	httpsRedirect,
	type ListenOptions,
	listen,
	PortInUseError,
	plainFailures,
	SocketInUseError,
} from "./listeners";
import { createServer, type RunningServer } from "./server";
import { rawSocketClient, sendTextFrame, serverFrames, until } from "./testFixtures";

const HOUR = 60 * 60_000;
const PUBLIC_URLS = ["https://203.0.113.7", "https://host.example.com"];
const CHALLENGE = "/.well-known/acme-challenge/token-1";
const insecure = { tls: { rejectUnauthorized: false } };

function selfSignedCertificate(): ServedCertificate {
	const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
	const now = Math.floor(Date.now() / 1000) * 1000;
	return {
		cert: issueTestCertificate({
			publicKey,
			identifiers: [{ type: "ip", value: "127.0.0.1" }],
			notBefore: now - HOUR,
			notAfter: now + 24 * HOUR,
		}),
		key: String(privateKey.export({ type: "pkcs8", format: "pem" })),
		notAfter: now + 24 * HOUR,
	};
}

/** A certificate manager that serves what the test hands it and renews on demand. */
function injectedCertificates(first: ServedCertificate) {
	const listeners = new Set<(certificate: ServedCertificate) => void>();
	let current = first;
	let stopped = false;
	const certificates: CertificateManager = {
		start: async () => current,
		current: () => current,
		onChange(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		http01Handler: (request) =>
			new URL(request.url).pathname === CHALLENGE ? new Response("token-1.thumbprint") : null,
		stop: () => {
			stopped = true;
		},
	};
	return {
		certificates,
		renew(next: ServedCertificate) {
			current = next;
			for (const listener of listeners) listener(next);
		},
		stopped: () => stopped,
	};
}

const fingerprintOf = (certificate: ServedCertificate): string =>
	new X509Certificate(certificate.cert).fingerprint256;

function servedFingerprint(port: number): Promise<string> {
	return new Promise((resolve, reject) => {
		const socket = connect({ host: "127.0.0.1", port, rejectUnauthorized: false }, () => {
			resolve(socket.getPeerCertificate().fingerprint256);
			socket.destroy();
		});
		socket.on("error", reject);
	});
}

const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	owner: process.env[OWNER_TOKEN_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-listeners-")));
const socketPath = join(root, "host.sock");
const first = selfSignedCertificate();
const injected = injectedCertificates(first);
let server: RunningServer;
let origin: string;
let httpPort: number;

beforeAll(async () => {
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	delete process.env[OWNER_TOKEN_ENV];
	resetConfigCache();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	httpPort = await findFreePort(21_000 + Math.floor(Math.random() * 10_000), "127.0.0.1");
	server = await createServer({
		port: 0,
		host: "127.0.0.1",
		analytics: { mute: true },
		tls: { certificates: injected.certificates, httpPort },
		socket: socketPath,
		publicUrls: PUBLIC_URLS,
	});
	origin = `https://127.0.0.1:${server.port}`;
});

afterAll(async () => {
	await server.shutdown();
	resetAnalyticsForTests();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	resetConfigCache();
	for (const [key, value] of [
		["PI_CODING_AGENT_DIR", saved.agent],
		["THINKRAIL_DATA_DIR", saved.data],
		["PI_OFFLINE", saved.offline],
		[OWNER_TOKEN_ENV, saved.owner],
	] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

describe("https from an injected certificate", () => {
	test("serves the app over https and advertises its public URLs", async () => {
		expect(await (await fetch(`${origin}/health`, insecure)).text()).toBe("ok");
		expect(await servedFingerprint(server.port)).toBe(fingerprintOf(first));
		const who = (await (await fetch(`${origin}/access/whoami`, insecure)).json()) as AccessWhoami;
		expect(who.publicUrls).toEqual(PUBLIC_URLS);
		expect(who.fingerprint).toBe(server.fingerprint);
	});

	test("the request guard admits the public URLs' host names", async () => {
		const withHost = (host: string) =>
			fetch(`${origin}/health`, { ...insecure, headers: { Host: host } });
		expect((await withHost("host.example.com")).status).toBe(200);
		expect((await withHost("other.example.com")).status).toBe(403);
	});

	test("sets Secure credential cookies on https", async () => {
		const response = await fetch(`${origin}/?owner=${server.ownerToken}`, {
			...insecure,
			redirect: "manual",
		});
		expect(response.status).toBe(302);
		expect(response.headers.get("set-cookie")).toContain("; Secure");
	});

	test("a renewal swaps the served certificate and keeps an open socket working", async () => {
		const client = rawSocketClient(
			server.port,
			`/ws?client=renewal&protocol=${PROTOCOL_VERSION}&owner=${server.ownerToken}`,
			{},
			true,
		);
		const texts = () => serverFrames(client.received()).map((frame) => frame.text);
		await until(
			() => texts().some((text) => text.includes(WS_CHANNELS.serverWelcome)),
			"the welcome",
		);

		const second = selfSignedCertificate();
		injected.renew(second);
		expect(await servedFingerprint(server.port)).toBe(fingerprintOf(second));
		expect(await (await fetch(`${origin}/health`, insecure)).text()).toBe("ok");

		sendTextFrame(
			client.socket,
			JSON.stringify({ id: "after-renewal", method: "project.list", params: {} }),
		);
		const reply = () => texts().find((text) => text.includes('"after-renewal"'));
		await until(() => reply() !== undefined, "the reply");
		expect(JSON.parse(reply() ?? "{}")).toMatchObject({ id: "after-renewal", ok: true });
		client.socket.destroy();
	});
});

describe("the plain-http port", () => {
	test("answers ACME challenges and redirects everything else to https", async () => {
		const challenge = await fetch(`http://127.0.0.1:${httpPort}${CHALLENGE}`);
		expect(await challenge.text()).toBe("token-1.thumbprint");
		const redirected = await fetch(`http://127.0.0.1:${httpPort}/deep/path?x=1`, {
			redirect: "manual",
		});
		expect(redirected.status).toBe(308);
		expect(redirected.headers.get("location")).toBe(
			`https://127.0.0.1:${server.port}/deep/path?x=1`,
		);
	});

	test("the redirect omits the default https port", () => {
		const response = httpsRedirect(new Request("http://host.example.com/a?b=1"), 443);
		expect(response.headers.get("location")).toBe("https://host.example.com/a?b=1");
	});

	test("the redirect stays on the host it was asked on, whatever the path looks like", () => {
		const request = new Request("http://host.example.com//elsewhere.example/a");
		for (const [port, origin] of [
			[443, "https://host.example.com"],
			[8443, "https://host.example.com:8443"],
		] as const) {
			const location = httpsRedirect(request, port).headers.get("location") ?? "";
			expect(new URL(location).origin).toBe(origin);
		}
	});
});

/** The whole answer to a request written byte for byte, as no HTTP client would send it. */
const raw = (socket: Socket, head: string): Promise<string> => {
	socket.write(`${head}\r\nConnection: close\r\n\r\n`);
	return text(socket);
};

test("a request that cannot be read gets a short plain 400 on every port, with nothing about this machine", async () => {
	const ports = [
		() => connect({ port: server.port, host: "127.0.0.1", rejectUnauthorized: false }),
		() => connectPlain(httpPort, "127.0.0.1"),
		() => connectPlain(socketPath),
	];
	for (const open of ports) {
		for (const host of ["a b!", "[", "a%%", ""]) {
			for (const path of ["/", "/access/whoami", "/?owner=x"]) {
				const answer = await raw(open(), `GET ${path} HTTP/1.1\r\nHost: ${host}`);
				expect(answer).toStartWith("HTTP/1.1 400");
				expect(answer).toContain("text/plain");
				expect(answer).toEndWith("\r\n\r\nbad request");
			}
		}
	}
});

test("a fault while answering says nothing about what failed", async () => {
	const { fetch, error, development } = plainFailures((): Response => {
		throw new Error("secret detail");
	});
	expect(development).toBe(false);
	const server = Bun.serve({ port: 0, hostname: "127.0.0.1", development, fetch, error });
	try {
		const response = await globalThis.fetch(server.url);
		expect(response.status).toBe(500);
		expect(await response.text()).toBe("internal error");
	} finally {
		server.stop(true);
	}
});

describe("the unix socket", () => {
	test("serves the same handlers, created 0600", async () => {
		const response = await fetch("http://localhost/health", { unix: socketPath });
		expect(await response.text()).toBe("ok");
		if (process.platform !== "win32") expect(statSync(socketPath).mode & 0o777).toBe(0o600);
	});
});

test("stopping the host stops the certificate manager", async () => {
	await server.shutdown();
	expect(injected.stopped()).toBe(true);
});

test("a taken port refuses the listener, whichever side holds loopback only", () => {
	const listenOn = (hostname: string, port: number) =>
		certifiedServer<undefined>({
			port,
			hostname,
			certificates: null,
			fetch: () => new Response("ok"),
			websocket: { message: () => {} },
		});
	for (const [holder, second] of [
		["127.0.0.1", "0.0.0.0"],
		["0.0.0.0", "127.0.0.1"],
		["127.0.0.1", "127.0.0.1"],
	] as const) {
		const held = listenOn(holder, 0);
		try {
			expect(() => listenOn(second, held.port ?? 0)).toThrow(PortInUseError);
		} finally {
			held.stop(true);
		}
	}
});

const listenWith = (options: Partial<ListenOptions<undefined>>) =>
	listen<undefined>({
		port: 0,
		hostname: "127.0.0.1",
		fetch: () => new Response("ok"),
		websocket: { message: () => {} },
		...options,
	});

test("a taken main port leaves no challenge port and no certificate timer behind", async () => {
	const holder = await listenWith({});
	const held = injectedCertificates(first);
	const challengePort = await findFreePort(httpPort, "127.0.0.1");
	try {
		await expect(
			listenWith({
				port: holder.port ?? 0,
				tls: { certificates: held.certificates, httpPort: challengePort },
			}),
		).rejects.toBeInstanceOf(PortInUseError);
	} finally {
		holder.stop(true);
	}
	expect(held.stopped()).toBe(true);
	await expect(fetch(`http://127.0.0.1:${challengePort}/`)).rejects.toThrow();
});

describe.skipIf(process.platform === "win32")("a socket path that exists", () => {
	const answer = async (path: string) =>
		(await fetch("http://localhost/", { unix: path, keepalive: false })).text();

	test("is refused while a host answers on it, and that host keeps it", async () => {
		const socket = join(root, "live.sock");
		const running = await listenWith({ socket, fetch: () => new Response("first") });
		try {
			await expect(listenWith({ socket })).rejects.toBeInstanceOf(SocketInUseError);
			expect(await answer(socket)).toBe("first");
		} finally {
			running.stop(true);
		}
	});

	test("is replaced when the process that made it was killed", async () => {
		const socket = join(root, "stale.sock");
		const script = `Bun.serve({ unix: ${JSON.stringify(socket)}, fetch: () => new Response("dead") }); console.log("up");`;
		const killed = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" });
		await killed.stdout.getReader().read();
		killed.kill("SIGKILL");
		await killed.exited;
		expect(existsSync(socket)).toBe(true);
		const running = await listenWith({ socket });
		try {
			expect(await answer(socket)).toBe("ok");
		} finally {
			running.stop(true);
		}
	});

	test("is refused and kept when it is not a socket", async () => {
		const path = join(root, "notes.txt");
		writeFileSync(path, "mine");
		await expect(listenWith({ socket: path })).rejects.toThrow("is not a socket");
		expect(existsSync(path)).toBe(true);
	});
});

test("a claim link has its whole ten minutes left after a certificate that took longer", async () => {
	const slow = injectedCertificates(first);
	const started = Date.now();
	const host = await createServer({
		port: 0,
		host: "127.0.0.1",
		analytics: { mute: true },
		tls: {
			certificates: {
				...slow.certificates,
				start: async () => {
					setSystemTime(started + 605_000);
					return first;
				},
			},
		},
	});
	try {
		const remaining = (host.claimToken?.expiresAt ?? 0) - Date.now();
		expect(remaining).toBeGreaterThan(9.5 * 60_000);
	} finally {
		setSystemTime();
		await host.shutdown();
	}
});

test.skipIf(process.platform === "win32")(
	"a start that fails once it listens leaves no port, no certificate timer and no socket behind",
	async () => {
		const held = injectedCertificates(first);
		const [port, challengePort] = [
			await findFreePort(httpPort, "127.0.0.1"),
			await findFreePort(httpPort + 1000, "127.0.0.1"),
		];
		const people = join(root, "data", "access", "people.json");
		const socket = join(root, "failed.sock");
		try {
			await expect(
				createServer({
					port,
					host: "127.0.0.1",
					analytics: { mute: true },
					socket,
					tls: {
						httpPort: challengePort,
						certificates: {
							...held.certificates,
							start: async () => {
								symlinkSync(people, people);
								return first;
							},
						},
					},
				}),
			).rejects.toThrow("ELOOP");
		} finally {
			rmSync(people, { force: true });
		}
		expect(held.stopped()).toBe(true);
		await expect(fetch(`https://127.0.0.1:${port}/health`, insecure)).rejects.toThrow();
		await expect(fetch(`http://127.0.0.1:${challengePort}/`)).rejects.toThrow();
		await expect(fetch("http://localhost/health", { unix: socket })).rejects.toThrow();
	},
);
