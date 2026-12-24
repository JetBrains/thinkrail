import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	ACCESS_REQUEST_HEADER,
	type AccessWhoami,
	claimTranscript,
	GATEWAY_MODELS_ROUTE,
	GATEWAY_PRINCIPAL_HEADER,
	type GatewayModelsPush,
	type GatewayState,
	sessionTranscript,
} from "@thinkrail/contracts";
import { findFreePort } from "@thinkrail/shared/freePort";
import type { Server } from "bun";
import { GatewayVerifier, readGatewayLink, tokenIdOf, tokenMac } from "../people";
import {
	CONTAINER_HOME,
	type CommandRunner,
	createContainerSpawner,
	nodeSpawnerFs,
} from "../spawner";
import { createGateway, type RunningGateway } from "./gateway";

const root = mkdtempSync("/tmp/trpi-ctr-");
const socketRoot = join(root, "c");
const ok = (stdout = "") => ({ exitCode: 0, stdout, stderr: "" });

/** A local address other than 127.0.0.1 this machine can bind, standing in for the engine's bridge gateway. */
function bridgeAddress(): string | null {
	for (const candidate of ["127.0.0.2", "::1"]) {
		try {
			Bun.serve({ hostname: candidate, port: 0, fetch: () => new Response() }).stop(true);
			return candidate;
		} catch {}
	}
	return null;
}

const address = bridgeAddress();
const pushes: GatewayModelsPush[] = [];
const hosts: Server<undefined>[] = [];
let networkInspects = 0;

/** The engine as the container backend drives it: installs are copies, `run` starts a stand-in host on the mounted directories. */
const run: CommandRunner = async (argv) => {
	const [command, ...args] = argv;
	if (command === "install") {
		if (args[0] === "-d") mkdirSync(args.at(-1) ?? "", { recursive: true });
		else copyFileSync(args.at(-2) ?? "", args.at(-1) ?? "");
		return ok();
	}
	const [verb, sub] = args;
	if (verb === "version") return ok("27.0.0\n");
	if (verb === "network" && sub === "inspect") {
		networkInspects += 1;
		return ok(`${address} `);
	}
	if ((verb === "volume" || verb === "container") && sub === "inspect") {
		return { exitCode: 1, stdout: "", stderr: "Error: No such object\n" };
	}
	if (verb === "volume" || verb === "rm") return ok();
	if (verb === "run") {
		const mountedAt = (target: string) =>
			args.find((arg) => arg.split(":")[1] === target)?.split(":")[0] ?? "";
		const dir = mountedAt("/run/thinkrail");
		const link = readGatewayLink(join(mountedAt("/run/thinkrail-gateway"), "gateway-secret"));
		const verifier = new GatewayVerifier(link.secret);
		hosts.push(
			Bun.serve({
				unix: join(dir, "host.sock"),
				async fetch(req) {
					const url = new URL(req.url);
					const header = req.headers.get(GATEWAY_PRINCIPAL_HEADER) ?? "";
					const as = verifier.verify(header, { method: req.method, path: url.pathname });
					if (as !== link.personId) return new Response("unauthorized", { status: 401 });
					if (url.pathname === GATEWAY_MODELS_ROUTE) {
						pushes.push((await req.json()) as GatewayModelsPush);
						return new Response(null, { status: 204 });
					}
					return new Response("host");
				},
			}),
		);
		return ok("c0ffee\n");
	}
	return { exitCode: 1, stdout: "", stderr: "unexpected" };
};

const providerCalls: Headers[] = [];
const provider = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	fetch(req) {
		providerCalls.push(req.headers);
		return Response.json({ usage: { prompt_tokens: 3, completion_tokens: 2 } });
	},
});

let gateway: RunningGateway;
let origin = "";
let cookie = "";

const post = (path: string, body: unknown) =>
	fetch(`${origin}${path}`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
			...(cookie ? { Cookie: cookie } : {}),
		},
		body: JSON.stringify(body),
	});

beforeAll(async () => {
	if (!address) return;
	const first = await findFreePort(21_000 + Math.floor(Math.random() * 10_000), "127.0.0.1");
	gateway = await createGateway({
		port: 0,
		hostname: "127.0.0.1",
		dir: join(root, "gateway"),
		llmPort: 0,
		hostPorts: { first, last: first + 3 },
		spawner: createContainerSpawner({
			engine: "docker",
			image: "thinkrail-host:1.2.3",
			run,
			socketRoot,
			platform: "linux",
			fs: {
				stat: async (path) =>
					existsSync(path) ? { isSocket: true, uid: 1000, mode: 0o600 } : null,
				remove: async (path) => rmSync(path, { force: true }),
				link: nodeSpawnerFs.link,
				rename: nodeSpawnerFs.rename,
			},
		}),
		personSocket: (osUser) => `${socketRoot}/${osUser}/host.sock`,
		personDataDir: () => `${CONTAINER_HOME}/.thinkrail`,
	});
	origin = `http://127.0.0.1:${gateway.port}`;
	const who = (await (await fetch(`${origin}/gateway/access/whoami`)).json()) as AccessWhoami;
	const pair = generateKeyPairSync("ed25519");
	const devicePublicKey = String(pair.publicKey.export({ format: "jwk" }).x);
	const claim = gateway.claimToken;
	if (!claim) throw new Error("a fresh gateway has a claim token");
	const nextChallenge = async () =>
		(
			(await (await fetch(`${origin}/gateway/access/challenge`)).json()) as {
				challenge: string;
			}
		).challenge;
	const signed = (transcript: Uint8Array) =>
		sign(null, transcript, pair.privateKey).toString("base64url");
	const challenge = await nextChallenge();
	const tokenId = tokenIdOf(claim.token);
	await post("/gateway/access/claim", {
		tokenId,
		challenge,
		devicePublicKey,
		deviceName: "Laptop",
		personName: "Ada",
		signature: signed(claimTranscript(who.hostPublicKey, challenge, tokenId)),
		mac: tokenMac(claim.token, devicePublicKey, challenge),
	});
	const sessionChallenge = await nextChallenge();
	const session = await post("/gateway/access/session", {
		devicePublicKey,
		challenge: sessionChallenge,
		signature: signed(sessionTranscript(who.hostPublicKey, sessionChallenge)),
	});
	cookie = (session.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
});

afterAll(() => {
	gateway?.stop();
	for (const host of hosts) host.stop(true);
	provider.stop(true);
	rmSync(root, { recursive: true, force: true });
});

test.skipIf(address === null)(
	"a container host's models point at the proxy on the network's host side, which keeps per-person token auth",
	async () => {
		await post("/gateway/api/provider", {
			name: "Team",
			kind: "openai-compatible",
			baseUrl: `http://127.0.0.1:${provider.port}/v1`,
			apiKey: "sk-real",
			models: ["m"],
		});
		const state = (await (
			await fetch(`${origin}/gateway/api/state`, { headers: { Cookie: cookie } })
		).json()) as GatewayState;
		const personId = state.access.people[0]?.id ?? "";
		const started = await post("/gateway/api/host", { personId, action: "start" });
		expect(started.status).toBe(200);
		const entry = pushes.at(-1)?.providers[0];
		const host = address?.includes(":") ? `[${address}]` : address;
		expect(entry?.baseUrl).toBe(`http://${host}:${gateway.llmPort}/llm/team`);
		expect(entry?.apiKey).toStartWith("trg_");

		const call = (token: string, base = entry?.baseUrl ?? "") =>
			fetch(`${base}/chat/completions`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}` },
				body: JSON.stringify({ model: "m" }),
			});
		const answer = await call(entry?.apiKey ?? "");
		expect(answer.status).toBe(200);
		await answer.text();
		expect(providerCalls.at(-1)?.get("authorization")).toBe("Bearer sk-real");
		expect((await call("trg_unknown")).status).toBe(401);
		expect((await fetch(`http://${host}:${gateway.llmPort}/other`)).status).toBe(404);
		const loopback = await call(
			entry?.apiKey ?? "",
			`http://127.0.0.1:${gateway.llmPort}/llm/team`,
		);
		expect(loopback.status).toBe(200);
		await loopback.text();

		await post("/gateway/api/host", { personId, action: "restart" });
		expect(networkInspects).toBe(1);
		expect(pushes.at(-1)?.providers[0]?.baseUrl).toBe(entry?.baseUrl);
	},
);
