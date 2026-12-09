import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ACCESS_REQUEST_HEADER,
	type AccessInviteCreated,
	type AccessJoinResult,
	type AccessWhoami,
	claimTranscript,
	GATEWAY_MODELS_ROUTE,
	GATEWAY_PRINCIPAL_HEADER,
	type GatewayInviteResult,
	type GatewayModelsPush,
	type GatewayState,
	joinTranscript,
	sessionTranscript,
} from "@thinkrail/contracts";
import type { Server } from "bun";
import { GatewayVerifier, readGatewayLink, tokenIdOf, tokenMac } from "../people";
import { type HostSpawner, osUserForPerson, type PersonHostSpec } from "../spawner";
import { createGateway, type RunningGateway } from "./gateway";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-gateway-")));
const staticDir = join(root, "web");

interface FakeHostAnswer {
	host: string;
	as: string;
	path: string;
	cookie: string | null;
	body: string | null;
}

interface Push {
	readonly owner: string;
	readonly body: GatewayModelsPush;
}

/** A spawner whose "hosts" are in-process servers on temp unix sockets that check the gateway's signature like a real one. */
function fakeSpawner() {
	const hosts = new Map<string, { server: Server<{ as: string; host: string }>; path: string }>();
	const specs: PersonHostSpec[] = [];
	const pushes: Push[] = [];
	let next = 0;
	const spawner: HostSpawner = {
		kind: "fake",
		async ensure(spec) {
			specs.push(spec);
			const running = hosts.get(spec.personId);
			if (running) return { socketPath: running.path };
			const link = readGatewayLink(spec.gatewaySecretFile);
			const verifier = new GatewayVerifier(link.secret);
			const path = join(root, `host-${next++}.sock`);
			const server = Bun.serve<{ as: string; host: string }, never>({
				unix: path,
				async fetch(req, srv) {
					const url = new URL(req.url);
					const header = req.headers.get(GATEWAY_PRINCIPAL_HEADER);
					const target = `${url.pathname}${url.search}`;
					const as = header ? verifier.verify(header, { method: req.method, path: target }) : null;
					if (!as) return new Response("unauthorized", { status: 401 });
					if (url.pathname === GATEWAY_MODELS_ROUTE) {
						pushes.push({ owner: link.personId, body: (await req.json()) as GatewayModelsPush });
						return new Response(null, { status: 204 });
					}
					if (srv.upgrade(req, { data: { as, host: link.personId } })) return undefined;
					const answer: FakeHostAnswer = {
						host: link.personId,
						as,
						path: target,
						cookie: req.headers.get("cookie"),
						body: req.method === "POST" ? await req.text() : null,
					};
					const headers = new Headers();
					headers.append("set-cookie", "tr_gateway_session=forged; Path=/");
					headers.append("set-cookie", "host_cookie=1; Path=/");
					return Response.json(answer, { headers });
				},
				websocket: {
					open(ws) {
						ws.send(JSON.stringify({ host: ws.data.host, as: ws.data.as }));
					},
					message(ws, message) {
						ws.send(`echo:${String(message)}`);
					},
				},
			});
			hosts.set(spec.personId, { server, path });
			return { socketPath: path };
		},
		async stop(personId) {
			hosts.get(personId)?.server.stop(true);
			hosts.delete(personId);
		},
		async status(personId) {
			return hosts.has(personId) ? "running" : "stopped";
		},
	};
	return {
		spawner,
		specs,
		pushes,
		running: (personId: string) => hosts.has(personId),
		stopAll: () => {
			for (const { server } of hosts.values()) server.stop(true);
		},
	};
}

interface ProviderCall {
	readonly path: string;
	readonly headers: Headers;
	readonly body: string;
}

/** A stand-in upstream provider that records what reached it and streams usage back. */
function fakeProvider() {
	const calls: ProviderCall[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req) {
			const url = new URL(req.url);
			calls.push({
				path: `${url.pathname}${url.search}`,
				headers: req.headers,
				body: await req.text(),
			});
			if (url.pathname.endsWith("/v1/messages")) {
				const events = [
					{
						type: "message_start",
						message: {
							model: "claude-x",
							usage: { input_tokens: 10, cache_read_input_tokens: 3, output_tokens: 1 },
						},
					},
					{ type: "content_block_delta", delta: { type: "text_delta", text: "hi" } },
					{ type: "message_delta", usage: { output_tokens: 7 } },
				];
				return new Response(
					events
						.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
						.join(""),
					{ headers: { "content-type": "text/event-stream" } },
				);
			}
			return Response.json({
				choices: [{ message: { content: "hi" } }],
				usage: {
					prompt_tokens: 20,
					completion_tokens: 5,
					prompt_tokens_details: { cached_tokens: 4 },
				},
			});
		},
	});
	return { calls, origin: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

/** A browser-like device: an Ed25519 key and the gateway session it signs in to. */
class Device {
	readonly publicKey: string;
	readonly #privateKey: KeyObject;
	cookie = "";

	constructor() {
		const pair = generateKeyPairSync("ed25519");
		this.publicKey = String(pair.publicKey.export({ format: "jwk" }).x);
		this.#privateKey = pair.privateKey;
	}

	sign(data: Uint8Array): string {
		return sign(null, data, this.#privateKey).toString("base64url");
	}

	take(response: Response): void {
		const pair = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
		if (pair) this.cookie = pair;
	}
}

const spawned = fakeSpawner();
const provider = fakeProvider();
let gateway: RunningGateway;
let origin: string;
let llm: string;
let who: AccessWhoami;
const admin = new Device();
const dana = new Device();
let adminId = "";
let danaId = "";

const accessPost = (path: string, body: unknown, cookie = "") =>
	fetch(`${origin}${path}`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
			...(cookie ? { Cookie: cookie } : {}),
		},
		body: JSON.stringify(body),
	});

const challenge = async (): Promise<string> =>
	((await (await fetch(`${origin}/gateway/access/challenge`)).json()) as { challenge: string })
		.challenge;

async function adminApi<T = GatewayState>(route: string, body: unknown, cookie = admin.cookie) {
	const answer = await accessPost(`/gateway/api/${route}`, body, cookie);
	return { status: answer.status, body: (await answer.json()) as T };
}

const state = async (): Promise<GatewayState> =>
	(await (
		await fetch(`${origin}/gateway/api/state`, { headers: { Cookie: admin.cookie } })
	).json()) as GatewayState;

const asPerson = (device: Device, path: string, init: RequestInit = {}) =>
	fetch(`${origin}${path}`, {
		redirect: "manual",
		...init,
		headers: { Cookie: device.cookie, ...(init.headers as Record<string, string> | undefined) },
	});

/** Bun's client, which takes headers; the DOM lib in scope types only the browser's. */
const ClientWebSocket = WebSocket as unknown as new (
	url: string,
	options: { headers: Record<string, string> },
) => WebSocket;

beforeAll(async () => {
	mkdirSync(join(staticDir, "gateway"), { recursive: true });
	writeFileSync(
		join(staticDir, "gateway", "gateway.html"),
		"<!doctype html><title>gateway</title>",
	);
	gateway = await createGateway({
		port: 0,
		hostname: "127.0.0.1",
		spawner: spawned.spawner,
		dir: join(root, "gateway"),
		llmPort: 0,
		staticDir,
	});
	origin = `http://127.0.0.1:${gateway.port}`;
	llm = `http://127.0.0.1:${gateway.llmPort}`;
	who = (await (await fetch(`${origin}/gateway/access/whoami`)).json()) as AccessWhoami;

	const claimToken = gateway.claimToken;
	if (!claimToken) throw new Error("a fresh gateway has a claim token");
	const claimChallenge = await challenge();
	const tokenId = tokenIdOf(claimToken.token);
	const claimed = await accessPost("/gateway/access/claim", {
		tokenId,
		challenge: claimChallenge,
		devicePublicKey: admin.publicKey,
		deviceName: "Laptop",
		personName: "Ada",
		signature: admin.sign(claimTranscript(who.hostPublicKey, claimChallenge, tokenId)),
		mac: tokenMac(claimToken.token, admin.publicKey, claimChallenge),
	});
	expect(claimed.status).toBe(200);
	admin.take(claimed);
	adminId = (await state()).access.people[0]?.id ?? "";
});

afterAll(() => {
	gateway.stop();
	spawned.stopAll();
	provider.stop();
	rmSync(root, { recursive: true, force: true });
});

describe("people on the gateway", () => {
	test("the claimer is the admin; their session cookie is the gateway's own", async () => {
		expect(admin.cookie).toStartWith("tr_gateway_session=");
		const current = await state();
		expect(current.access.people).toEqual([
			expect.objectContaining({ name: "Ada", role: "owner", owner: true }),
		]);
		expect(gateway.claimToken).toBeNull();
	});

	test("an invited person joins once the admin approves their code, and is no admin", async () => {
		const { body } = await adminApi<GatewayInviteResult>("invite", {});
		const invite: AccessInviteCreated = body.invite;
		const joinChallenge = await challenge();
		const inviteId = tokenIdOf(invite.token);
		const joined = await accessPost("/access/join", {
			inviteId,
			challenge: joinChallenge,
			devicePublicKey: dana.publicKey,
			deviceName: "Phone",
			personName: "Dana",
			signature: dana.sign(joinTranscript(who.hostPublicKey, joinChallenge, inviteId)),
			mac: tokenMac(invite.token, dana.publicKey, joinChallenge),
		});
		const result = (await joined.json()) as AccessJoinResult;
		expect(result.status).toBe("pending");
		const pending = (await state()).access.pending;
		expect(pending.map((join) => join.personName)).toEqual(["Dana"]);
		expect((await adminApi("approve", { joinId: pending[0]?.id })).status).toBe(200);

		const sessionChallenge = await challenge();
		const signedIn = await accessPost("/gateway/access/session", {
			devicePublicKey: dana.publicKey,
			challenge: sessionChallenge,
			signature: dana.sign(sessionTranscript(who.hostPublicKey, sessionChallenge)),
		});
		expect(signedIn.status).toBe(200);
		dana.take(signedIn);
		danaId = (await state()).access.people.find((person) => person.name === "Dana")?.id ?? "";
		expect(danaId).not.toBe("");
		expect((await adminApi("state", {}, dana.cookie)).status).toBe(403);
		expect(
			(await fetch(`${origin}/gateway/api/state`, { headers: { Cookie: dana.cookie } })).status,
		).toBe(403);
	});

	test("nobody signed in reaches only the gateway's own pages and access routes", async () => {
		const page = await fetch(`${origin}/`, {
			redirect: "manual",
			headers: { Accept: "text/html" },
		});
		expect(page.status).toBe(302);
		expect(page.headers.get("location")).toBe("/gateway/");
		expect((await fetch(`${origin}/gateway/`)).status).toBe(200);
		expect((await fetch(`${origin}/ws`)).status).toBe(401);
		const anonymous = (await (await fetch(`${origin}/access/whoami`)).json()) as AccessWhoami;
		expect(anonymous.hostId).toBe(who.hostId);
		expect(anonymous.principal.kind).toBe("anonymous");
		expect((await fetch(`${origin}/gateway/api/state`)).status).toBe(403);
	});
});

describe("routing to each person's own host", () => {
	test("every request reaches the signed-in person's host as that person, on a socket of its own", async () => {
		const ada = (await (await asPerson(admin, "/files/x?y=1")).json()) as FakeHostAnswer;
		const danas = (await (await asPerson(dana, "/files/x?y=1")).json()) as FakeHostAnswer;
		expect(ada).toMatchObject({ host: adminId, as: adminId, path: "/files/x?y=1" });
		expect(danas).toMatchObject({ host: danaId, as: danaId });
		const spec = spawned.specs.find((candidate) => candidate.personId === danaId);
		const osUser = osUserForPerson(danaId);
		expect(spec).toMatchObject({
			osUser,
			socketPath: `/run/thinkrail/${osUser}/host.sock`,
			dataDir: `/home/${osUser}/.thinkrail`,
		});
	});

	test("the gateway's own cookies never reach a host, and a host cannot set them", async () => {
		const answer = await asPerson(dana, "/access/whoami", {
			headers: { Cookie: `${dana.cookie}; host_cookie=1` },
		});
		expect(((await answer.clone().json()) as FakeHostAnswer).cookie).toBe("host_cookie=1");
		expect(answer.headers.getSetCookie()).toEqual(["host_cookie=1; Path=/"]);
	});

	test("bodies are forwarded, and a forged principal header from the browser is replaced", async () => {
		const answer = await asPerson(dana, "/attachments/upload", {
			method: "POST",
			headers: { [GATEWAY_PRINCIPAL_HEADER]: "v1.forged.1.x.y", "Content-Type": "text/plain" },
			body: "payload",
		});
		expect((await answer.json()) as FakeHostAnswer).toMatchObject({ as: danaId, body: "payload" });
	});

	test("a WebSocket is relayed to the person's host as that person", async () => {
		const socket = new ClientWebSocket(`ws://127.0.0.1:${gateway.port}/ws?client=a`, {
			headers: { Cookie: dana.cookie },
		});
		const messages: string[] = [];
		socket.onmessage = (event) => messages.push(String(event.data));
		await new Promise<void>((resolve, reject) => {
			socket.onopen = () => resolve();
			socket.onerror = () => reject(new Error("relay failed"));
		});
		socket.send("hi");
		const deadline = Date.now() + 5_000;
		while (messages.length < 2 && Date.now() < deadline) await Bun.sleep(10);
		expect(JSON.parse(messages[0] ?? "{}")).toEqual({ host: danaId, as: danaId });
		expect(messages[1]).toBe("echo:hi");
		socket.close();
	});

	test("the admin stops and starts a person's host through the spawner", async () => {
		expect(spawned.running(danaId)).toBe(true);
		const stopped = await adminApi("host", { personId: danaId, action: "stop" });
		expect(stopped.body.hosts.find((host) => host.personId === danaId)?.status).toBe("stopped");
		expect(spawned.running(danaId)).toBe(false);
		const started = await adminApi("host", { personId: danaId, action: "start" });
		expect(started.body.hosts.find((host) => host.personId === danaId)?.status).toBe("running");
		expect(((await (await asPerson(dana, "/x")).json()) as FakeHostAnswer).as).toBe(danaId);
	});
});

describe("the model proxy", () => {
	const danaToken = (): string => {
		const last = spawned.pushes.filter((push) => push.owner === danaId).at(-1);
		return last?.body.providers[0]?.apiKey ?? "";
	};
	const messages = (token: string, providerId = "team-anthropic") =>
		fetch(`${llm}/llm/${providerId}/v1/messages`, {
			method: "POST",
			headers: { "x-api-key": token, "content-type": "application/json" },
			body: JSON.stringify({ model: "claude-x", stream: true }),
		});

	test("a shared provider's key is write-only and every running host gets an entry with its own token", async () => {
		const saved = await adminApi("provider", {
			name: "Team Anthropic",
			kind: "anthropic",
			baseUrl: provider.origin,
			apiKey: "sk-ant-real-key",
			models: ["claude-x"],
		});
		expect(saved.status).toBe(200);
		expect(JSON.stringify(saved.body)).not.toContain("sk-ant-real-key");
		expect(saved.body.providers).toEqual([
			expect.objectContaining({ id: "team-anthropic", kind: "anthropic", models: ["claude-x"] }),
		]);
		const token = danaToken();
		expect(token).toStartWith("trg_");
		const push = spawned.pushes.filter((entry) => entry.owner === danaId).at(-1);
		expect(push?.body.providers[0]).toMatchObject({
			id: "team-anthropic",
			baseUrl: `${llm}/llm/team-anthropic`,
		});
		const adminPush = spawned.pushes.filter((entry) => entry.owner === adminId).at(-1);
		expect(adminPush?.body.providers[0]?.apiKey).not.toBe(token);
		expect(JSON.stringify(spawned.pushes)).not.toContain("sk-ant-real-key");
	});

	test("it swaps the person's token for the real key and records their usage from the stream", async () => {
		const calls = provider.calls.length;
		const answer = await messages(danaToken());
		expect(answer.status).toBe(200);
		expect(await answer.text()).toContain("message_delta");
		const call = provider.calls[calls];
		expect(call?.path).toBe("/v1/messages");
		expect(call?.headers.get("x-api-key")).toBe("sk-ant-real-key");
		expect(call?.headers.get("authorization")).toBeNull();
		expect(call?.body).toContain("claude-x");
		await Bun.sleep(20);
		const usage = (await state()).usage.find((row) => row.personId === danaId);
		expect(usage).toMatchObject({
			providerId: "team-anthropic",
			requests: 1,
			inputTokens: 10,
			outputTokens: 7,
			cacheReadTokens: 3,
		});
	});

	test("an unknown token or provider is refused before anything reaches the provider", async () => {
		const calls = provider.calls.length;
		expect((await messages("trg_unknown")).status).toBe(401);
		expect((await messages("")).status).toBe(401);
		expect((await messages(danaToken(), "nope")).status).toBe(404);
		expect(provider.calls.length).toBe(calls);
		expect(
			(await fetch(`${origin}/llm/team-anthropic/v1/messages`, { method: "POST" })).status,
		).toBe(404);
	});

	test("an OpenAI-compatible provider gets the key as a bearer and usage from the body", async () => {
		await adminApi("provider", {
			name: "Team OpenAI",
			kind: "openai-compatible",
			baseUrl: `${provider.origin}/v1`,
			apiKey: "sk-openai-real",
			models: ["gpt-x"],
		});
		const answer = await fetch(`${llm}/llm/team-openai/chat/completions`, {
			method: "POST",
			headers: { authorization: `Bearer ${danaToken()}` },
			body: "{}",
		});
		expect(answer.status).toBe(200);
		await answer.text();
		expect(provider.calls.at(-1)?.headers.get("authorization")).toBe("Bearer sk-openai-real");
		expect(provider.calls.at(-1)?.path).toBe("/v1/chat/completions");
		await Bun.sleep(20);
		expect(
			(await state()).usage.find(
				(row) => row.personId === danaId && row.providerId === "team-openai",
			),
		).toMatchObject({ inputTokens: 20, outputTokens: 5, cacheReadTokens: 4 });
	});

	test("revoking a person's token refuses it at once and empties their host's entries; restoring issues a new one", async () => {
		const old = danaToken();
		const revoked = await adminApi("model-access", { personId: danaId, enabled: false });
		expect(revoked.body.revoked).toEqual([danaId]);
		expect((await messages(old)).status).toBe(401);
		expect(spawned.pushes.filter((push) => push.owner === danaId).at(-1)?.body.providers).toEqual(
			[],
		);
		await adminApi("model-access", { personId: danaId, enabled: true });
		const restored = danaToken();
		expect(restored).not.toBe(old);
		expect((await messages(old)).status).toBe(401);
		expect((await messages(restored)).status).toBe(200);
	});
});

describe("removing a person", () => {
	test("ends their relayed sockets, stops their host and refuses their session and token", async () => {
		const token =
			spawned.pushes.filter((push) => push.owner === danaId).at(-1)?.body.providers[0]?.apiKey ??
			"";
		const socket = new ClientWebSocket(`ws://127.0.0.1:${gateway.port}/ws`, {
			headers: { Cookie: dana.cookie },
		});
		await new Promise<void>((resolve) => {
			socket.onopen = () => resolve();
		});
		const closed = new Promise<number>((resolve) => {
			socket.onclose = (event) => resolve(event.code);
		});
		const removed = await adminApi("remove-person", { personId: danaId });
		expect(removed.body.access.people.map((person) => person.name)).toEqual(["Ada"]);
		expect(await closed).toBe(1001);
		expect(spawned.running(danaId)).toBe(false);
		expect((await asPerson(dana, "/x")).status).toBe(401);
		expect(
			(
				await fetch(`${llm}/llm/team-anthropic/v1/messages`, {
					method: "POST",
					headers: { "x-api-key": token },
				})
			).status,
		).toBe(401);
	});
});
