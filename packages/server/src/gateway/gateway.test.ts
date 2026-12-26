import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ACCESS_REQUEST_HEADER,
	type AccessInviteCreated,
	type AccessJoinResult,
	type AccessWhoami,
	claimTranscript,
	GATEWAY_GUEST_ROUTE,
	GATEWAY_HANDOFF_ROUTE,
	GATEWAY_HOST_SIGN_IN_PATH,
	GATEWAY_MODELS_ROUTE,
	GATEWAY_PRINCIPAL_HEADER,
	type GatewayHandoff,
	type GatewayInviteResult,
	type GatewayModelsPush,
	type GatewaySpawnerSetting,
	type GatewayState,
	joinTranscript,
	sessionTranscript,
} from "@thinkrail/contracts";
import { CodedError } from "@thinkrail/shared/codedError";
import { findFreePort } from "@thinkrail/shared/freePort";
import type { Server } from "bun";
import { GatewayVerifier, readGatewayLink, tokenIdOf, tokenMac } from "../people";
import {
	type CommandRunner,
	type HostSpawner,
	osUserForPerson,
	type PersonHostSpec,
} from "../spawner";
import { createGateway, type RunningGateway } from "./gateway";
import { gatewaySpawner, readSpawnerSetting } from "./spawnerSetting";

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
function fakeSpawner(kind = "os-user") {
	const hosts = new Map<string, { server: Server<{ as: string; host: string }>; path: string }>();
	const specs: PersonHostSpec[] = [];
	const pushes: Push[] = [];
	const granted = new Set<string>();
	const invited = new Set<string>();
	const guestAsks: string[] = [];
	let next = 0;
	let closing = true;
	let started = Promise.resolve();
	let stopped = Promise.resolve();
	const spawner: HostSpawner = {
		kind,
		async ensure(spec) {
			specs.push(spec);
			await started;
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
					if (header === null && url.pathname.startsWith("/view/~")) {
						return new Response("read with the view token alone");
					}
					if (!as) return new Response("unauthorized", { status: 401 });
					if (url.pathname === GATEWAY_MODELS_ROUTE) {
						pushes.push({ owner: link.personId, body: (await req.json()) as GatewayModelsPush });
						return new Response(null, { status: 204 });
					}
					if (url.pathname === GATEWAY_GUEST_ROUTE) {
						if (as !== link.personId) return new Response("forbidden", { status: 403 });
						const person = url.searchParams.get("person") ?? "";
						const invite = url.searchParams.get("invite") ?? "";
						guestAsks.push(`${link.personId}:${person}`);
						return Response.json({
							granted: granted.has(`${link.personId}:${person}`),
							invited: invited.has(`${link.personId}:${invite}`),
						});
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
			if (!closing) throw new CodedError("SPAWNER_COMMAND_FAILED", "the account is locked");
			await stopped;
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
		guestAsks,
		/** On `owner`'s host, a live grant for `guest`, or none. */
		grant: (owner: string, guest: string, live: boolean) => {
			if (live) granted.add(`${owner}:${guest}`);
			else granted.delete(`${owner}:${guest}`);
		},
		/** On `owner`'s host, a live invite with this id, or none. */
		invite: (owner: string, inviteId: string, live: boolean) => {
			if (live) invited.add(`${owner}:${inviteId}`);
			else invited.delete(`${owner}:${inviteId}`);
		},
		running: (personId: string) => hosts.has(personId),
		/** Whether a host can be closed; false makes every close fail. */
		allowClosing: (allowed: boolean) => {
			closing = allowed;
		},
		/** Every start waits until the answered function is called. */
		holdStarts: () => {
			const { promise, resolve } = Promise.withResolvers<void>();
			started = promise;
			return resolve;
		},
		/** Every stop waits until the answered function is called. */
		holdStops: () => {
			const { promise, resolve } = Promise.withResolvers<void>();
			stopped = promise;
			return resolve;
		},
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

/** A browser-like device: an Ed25519 key, the gateway session it signs in to, and its host origin's session. */
class Device {
	readonly publicKey: string;
	readonly #privateKey: KeyObject;
	cookie = "";
	hostOrigin = "";
	hostCookie = "";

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
const contained = fakeSpawner("container");
const unsupported: CommandRunner = async () => ({ exitCode: 1, stdout: "", stderr: "" });

/** Builds the real backend first, so a setting it refuses is refused here, then runs the stand-in of that kind. */
const build = (setting: GatewaySpawnerSetting) => {
	const { personSocket, personDataDir } = gatewaySpawner(
		setting,
		"/opt/thinkrail/bin/thinkrail",
		unsupported,
	);
	const spawner = setting.kind === "container" ? contained.spawner : spawned.spawner;
	return { spawner, personSocket, personDataDir };
};
const provider = fakeProvider();
let otherProgram: Server<undefined>;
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

/** Opens an invite link on `device`; the admin approves its code and it signs in on the gateway. */
async function joinWith(device: Device, deviceName: string, personName: string, params: object) {
	const { body } = await adminApi<GatewayInviteResult>("invite", params);
	const invite: AccessInviteCreated = body.invite;
	const joinChallenge = await challenge();
	const inviteId = tokenIdOf(invite.token);
	const joined = await accessPost("/gateway/access/join", {
		inviteId,
		challenge: joinChallenge,
		devicePublicKey: device.publicKey,
		deviceName,
		personName,
		signature: device.sign(joinTranscript(who.hostPublicKey, joinChallenge, inviteId)),
		mac: tokenMac(invite.token, device.publicKey, joinChallenge),
	});
	const result = (await joined.json()) as AccessJoinResult;
	expect(result.status).toBe("pending");
	const pending = (await state()).access.pending;
	expect(pending.map((join) => join.personName)).toEqual(["Dana"]);
	expect((await adminApi("approve", { joinId: pending[0]?.id })).status).toBe(200);
	await signIn(device);
}

async function signIn(device: Device): Promise<void> {
	const sessionChallenge = await challenge();
	const signedIn = await accessPost("/gateway/access/session", {
		devicePublicKey: device.publicKey,
		challenge: sessionChallenge,
		signature: device.sign(sessionTranscript(who.hostPublicKey, sessionChallenge)),
	});
	expect(signedIn.status).toBe(200);
	device.take(signedIn);
}

async function handoff(device: Device, body: unknown = {}): Promise<GatewayHandoff> {
	const answer = await accessPost(GATEWAY_HANDOFF_ROUTE, body, device.cookie);
	expect(answer.status).toBe(200);
	return (await answer.json()) as GatewayHandoff;
}

/** The form post the gateway page makes on the person's host origin, from the gateway origin. */
const signInAt = (hostOrigin: string, token: string, from = origin, cookie = "", next?: string) =>
	fetch(`${hostOrigin}${GATEWAY_HOST_SIGN_IN_PATH}`, {
		method: "POST",
		redirect: "manual",
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
			Origin: from,
			...(cookie ? { Cookie: cookie } : {}),
		},
		body: new URLSearchParams({ token, ...(next === undefined ? {} : { next }) }).toString(),
	});

/** Signing in on the gateway origin, then on the person's own host origin through a handoff. */
async function openHost(device: Device): Promise<void> {
	const { origin: hostOrigin, token } = await handoff(device);
	const signedIn = await signInAt(hostOrigin, token);
	expect(signedIn.status).toBe(303);
	expect(signedIn.headers.get("location")).toBe("/");
	device.hostOrigin = hostOrigin;
	device.hostCookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

const asPerson = (device: Device, path: string, init: RequestInit = {}) =>
	fetch(`${device.hostOrigin}${path}`, {
		redirect: "manual",
		...init,
		headers: {
			Cookie: device.hostCookie,
			...(init.headers as Record<string, string> | undefined),
		},
	});

const portOf = (hostOrigin: string): number => Number(new URL(hostOrigin).port);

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
	const first = await findFreePort(21_000 + Math.floor(Math.random() * 10_000), "127.0.0.1");
	otherProgram = Bun.serve({ port: first, hostname: "127.0.0.1", fetch: () => new Response() });
	gateway = await createGateway({
		port: 0,
		hostname: "127.0.0.1",
		spawner: spawned.spawner,
		dir: join(root, "gateway"),
		llmPort: 0,
		hostPorts: { first, last: first + 7 },
		staticDir,
		spawnerChoice: { setting: { kind: "os-user" }, build },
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
	const sessionChallenge = await challenge();
	admin.take(
		await accessPost("/gateway/access/session", {
			devicePublicKey: admin.publicKey,
			challenge: sessionChallenge,
			signature: admin.sign(sessionTranscript(who.hostPublicKey, sessionChallenge)),
		}),
	);
	adminId = (await state()).access.people[0]?.id ?? "";
});

afterAll(() => {
	gateway.stop();
	otherProgram.stop(true);
	spawned.stopAll();
	contained.stopAll();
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
		await joinWith(dana, "Phone", "Dana", {});
		danaId = (await state()).access.people.find((person) => person.name === "Dana")?.id ?? "";
		expect(danaId).not.toBe("");
		expect((await adminApi("state", {}, dana.cookie)).status).toBe(403);
		expect(
			(await fetch(`${origin}/gateway/api/state`, { headers: { Cookie: dana.cookie } })).status,
		).toBe(403);
	});

	test("an invite lives as long as the admin chose", async () => {
		const before = Date.now();
		const { body } = await adminApi<GatewayInviteResult>("invite", { ttlMinutes: 24 * 60 });
		expect(body.invite.expiresAt).toBeGreaterThanOrEqual(before + 24 * 60 * 60_000);
		await adminApi("cancel-invite", { inviteId: body.invite.inviteId });
	});

	test("the gateway origin serves only the gateway: its page, access routes, admin API and handoff", async () => {
		const page = await fetch(`${origin}/`, {
			redirect: "manual",
			headers: { Accept: "text/html", Cookie: admin.cookie },
		});
		expect(page.status).toBe(302);
		expect(page.headers.get("location")).toBe("/gateway/");
		const own = await fetch(`${origin}/gateway/`);
		expect(own.status).toBe(200);
		expect(own.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
		expect((await fetch(`${origin}/files/x`, { headers: { Cookie: admin.cookie } })).status).toBe(
			404,
		);
		expect((await fetch(`${origin}/ws`, { headers: { Cookie: admin.cookie } })).status).toBe(404);
		expect((await fetch(`${origin}/gateway/api/state`)).status).toBe(403);
		expect((await accessPost(GATEWAY_HANDOFF_ROUTE, {})).status).toBe(403);
	});
});

describe("each person's host origin", () => {
	test("signing in hands the person off to their own port, which keeps its own session cookie", async () => {
		await openHost(admin);
		await openHost(dana);
		expect(portOf(admin.hostOrigin)).not.toBe(gateway.port);
		expect(portOf(dana.hostOrigin)).not.toBe(portOf(admin.hostOrigin));
		expect(dana.hostCookie).toStartWith(`tr_gateway_host_${portOf(dana.hostOrigin)}=`);
		const again = await handoff(dana);
		expect(again.origin).toBe(dana.hostOrigin);
	});

	test("a port another program holds is passed over", () => {
		expect(portOf(admin.hostOrigin)).toBeGreaterThan(otherProgram.port ?? 0);
	});

	test("the handoff token works once, only on its own port, and only from the gateway origin", async () => {
		const { origin: hostOrigin, token } = await handoff(dana);
		expect((await signInAt(hostOrigin, token, hostOrigin)).status).toBe(403);
		const fresh = await handoff(dana);
		expect((await signInAt(admin.hostOrigin, fresh.token)).status).toBe(403);
		expect((await signInAt(hostOrigin, fresh.token)).status).toBe(403);
		const previous = dana.hostCookie;
		const once = await handoff(dana);
		const first = await signInAt(hostOrigin, once.token);
		expect(first.status).toBe(303);
		dana.hostCookie = (first.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
		expect((await signInAt(hostOrigin, once.token)).status).toBe(403);
		expect((await asPerson(dana, "/x")).status).toBe(200);
		expect((await fetch(`${hostOrigin}/x`, { headers: { Cookie: previous } })).status).toBe(200);
		expect((await accessPost(GATEWAY_HANDOFF_ROUTE, {}, dana.cookie)).status).toBe(200);
		const simple = await fetch(`${origin}${GATEWAY_HANDOFF_ROUTE}`, {
			method: "POST",
			headers: { Cookie: dana.cookie },
		});
		expect(simple.status).toBe(403);
	});

	test("person A's session cannot use person B's port", async () => {
		const adaPort = portOf(admin.hostOrigin);
		const danaPort = portOf(dana.hostOrigin);
		const danaValue = dana.hostCookie.split("=")[1] ?? "";
		const asDanaOnAda = await fetch(`${admin.hostOrigin}/files/x`, {
			headers: { Cookie: `tr_gateway_host_${adaPort}=${danaValue}` },
		});
		expect(asDanaOnAda.status).toBe(401);
		const withBoth = await fetch(`${admin.hostOrigin}/files/x`, {
			headers: { Cookie: `${dana.hostCookie}; ${dana.cookie}` },
		});
		expect(withBoth.status).toBe(401);
		const navigation = await fetch(`${admin.hostOrigin}/`, {
			redirect: "manual",
			headers: { Accept: "text/html", Cookie: `${dana.hostCookie}; ${dana.cookie}` },
		});
		expect(navigation.status).toBe(302);
		expect(navigation.headers.get("location")).toBe(`${origin}/gateway/?port=${adaPort}&next=%2F`);
		const socket = new ClientWebSocket(`ws://127.0.0.1:${adaPort}/ws`, {
			headers: { Cookie: `tr_gateway_host_${adaPort}=${danaValue}` },
		});
		const refused = await new Promise<boolean>((resolve) => {
			socket.onopen = () => resolve(false);
			socket.onerror = () => resolve(true);
		});
		expect(refused).toBe(true);
		expect(((await (await asPerson(dana, "/x")).json()) as FakeHostAnswer).host).toBe(danaId);
		expect(danaPort).not.toBe(adaPort);
	});

	test("without a session a host origin sends navigations to sign in on the gateway, and says who it is", async () => {
		const anonymous = (await (
			await fetch(`${dana.hostOrigin}/access/whoami`)
		).json()) as AccessWhoami;
		expect(anonymous.hostId).toBe(who.hostId);
		expect(anonymous.principal.kind).toBe("anonymous");
		expect((await fetch(`${dana.hostOrigin}/ws`)).status).toBe(401);
		expect(
			(
				await fetch(`${dana.hostOrigin}/gateway/api/state`, {
					headers: { Cookie: dana.hostCookie },
				})
			).status,
		).toBe(404);
	});

	test("the admin API refuses a call from a host origin, even with the admin's cookie", async () => {
		const invites = (await state()).access.invites.length;
		const fromHost = await fetch(`${origin}/gateway/api/state`, {
			headers: { Cookie: admin.cookie, Origin: admin.hostOrigin },
		});
		expect(fromHost.status).toBe(403);
		expect(((await fromHost.json()) as { error: string }).error).toBe("foreign-origin");
		const noCors = await fetch(`${origin}/gateway/api/state`, {
			headers: { Cookie: admin.cookie, "Sec-Fetch-Site": "same-site" },
		});
		expect(noCors.status).toBe(403);
		const invite = await fetch(`${origin}/gateway/api/invite`, {
			method: "POST",
			headers: {
				Cookie: admin.cookie,
				Origin: admin.hostOrigin,
				"Content-Type": "application/json",
				[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
			},
			body: "{}",
		});
		expect(invite.status).toBe(403);
		const simple = await fetch(`${origin}/gateway/api/invite`, {
			method: "POST",
			headers: { Cookie: admin.cookie, "Content-Type": "text/plain" },
			body: "{}",
		});
		expect(((await simple.json()) as { error: string }).error).toBe("missing-header");
		expect((await state()).access.invites.length).toBe(invites);
		const fromGateway = await fetch(`${origin}/gateway/api/state`, {
			headers: { Cookie: admin.cookie, Origin: origin, "Sec-Fetch-Site": "same-origin" },
		});
		expect(fromGateway.status).toBe(200);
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
			headers: { Cookie: `${dana.hostCookie}; ${dana.cookie}; host_cookie=1` },
		});
		expect(((await answer.clone().json()) as FakeHostAnswer).cookie).toBe("host_cookie=1");
		expect(answer.headers.getSetCookie()).toEqual(["host_cookie=1; Path=/"]);
	});

	test("a previewed page's files, asked for without the cookie, reach a running host with the view token alone", async () => {
		const file = `${dana.hostOrigin}/view/~token/ws1/style.css`;
		const forged = { [GATEWAY_PRINCIPAL_HEADER]: "v1.forged" };
		for (const init of [{}, { method: "HEAD" }, { headers: forged }]) {
			expect((await fetch(file, init)).status).toBe(200);
		}
		expect(await (await fetch(file)).text()).toBe("read with the view token alone");
		const post = { method: "POST", headers: { Origin: dana.hostOrigin } };
		expect((await fetch(file, post)).status).toBe(401);
		for (const path of ["/view/ws1/style.css", "/files/ws1/style.css", "/view/~token"]) {
			expect((await fetch(`${dana.hostOrigin}${path}`)).status).toBe(401);
		}

		await adminApi("host", { personId: danaId, action: "stop" });
		expect((await fetch(file)).status).toBe(401);
		const reload = await fetch(file, { headers: { Accept: "text/html" }, redirect: "manual" });
		expect(reload.status).toBe(302);
		const next = new URL(reload.headers.get("location") ?? "").searchParams.get("next");
		expect(next).toBe("/view/~token/ws1/style.css");
		expect(spawned.running(danaId)).toBe(false);
		await adminApi("host", { personId: danaId, action: "start" });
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
		const socket = new ClientWebSocket(`ws://127.0.0.1:${portOf(dana.hostOrigin)}/ws?client=a`, {
			headers: { Cookie: dana.hostCookie },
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

	test("a Stop that fails still ends the open connections and refuses new ones", async () => {
		const socket = new ClientWebSocket(`ws://127.0.0.1:${portOf(dana.hostOrigin)}/ws`, {
			headers: { Cookie: dana.hostCookie },
		});
		await new Promise<void>((resolve) => {
			socket.onopen = () => resolve();
		});
		const closed = new Promise<number>((resolve) => {
			socket.onclose = (event) => resolve(event.code);
		});
		spawned.allowClosing(false);
		expect((await adminApi("host", { personId: danaId, action: "stop" })).status).toBe(502);
		expect(await closed).toBe(1001);
		expect((await asPerson(dana, "/x")).status).toBe(503);
		expect((await state()).hosts.find((host) => host.personId === danaId)).toEqual({
			personId: danaId,
			status: "running",
			held: true,
		});
		spawned.allowClosing(true);
		await adminApi("host", { personId: danaId, action: "restart" });
		expect((await asPerson(dana, "/x")).status).toBe(200);
	});

	test("a host the admin stopped stays stopped, whatever its person opens, until the admin starts it", async () => {
		expect(spawned.running(danaId)).toBe(true);
		const stopped = await adminApi("host", { personId: danaId, action: "stop" });
		expect(stopped.body.hosts.find((host) => host.personId === danaId)).toEqual({
			personId: danaId,
			status: "stopped",
			held: true,
		});
		expect((await asPerson(dana, "/x")).status).toBe(503);
		const page = await fetch(`${dana.hostOrigin}/`, {
			redirect: "manual",
			headers: { Cookie: dana.hostCookie, Accept: "text/html" },
		});
		expect(page.headers.get("location")).toBe(
			`${origin}/gateway/?port=${portOf(dana.hostOrigin)}&next=%2F`,
		);
		const again = await accessPost(GATEWAY_HANDOFF_ROUTE, {}, dana.cookie);
		expect([again.status, await again.json()]).toEqual([409, { error: "host-stopped" }]);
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
			body: JSON.stringify({ model: "gpt-x" }),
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

describe("another gateway person on a shared host", () => {
	const inviteId = tokenIdOf("a-share-link-token");
	let guestCookie = "";
	const asGuest = (path: string, init: RequestInit = {}) =>
		fetch(`${admin.hostOrigin}${path}`, {
			redirect: "manual",
			...init,
			headers: { Cookie: guestCookie, ...(init.headers as Record<string, string> | undefined) },
		});
	const opensSocket = (cookie: string) =>
		new Promise<string | null>((resolve) => {
			const socket = new ClientWebSocket(`ws://127.0.0.1:${portOf(admin.hostOrigin)}/ws`, {
				headers: { Cookie: cookie },
			});
			socket.onmessage = (event) => {
				resolve(String(event.data));
				socket.close();
			};
			socket.onerror = () => resolve(null);
		});

	test("without a grant or a live invite there, the handoff to another person's port is refused", async () => {
		const adaPort = portOf(admin.hostOrigin);
		const refused = await accessPost(GATEWAY_HANDOFF_ROUTE, { port: adaPort }, dana.cookie);
		expect(refused.status).toBe(403);
		expect(((await refused.json()) as { error: string }).error).toBe("forbidden");
		const stale = await accessPost(GATEWAY_HANDOFF_ROUTE, { port: adaPort, inviteId }, dana.cookie);
		expect(stale.status).toBe(403);
		expect(
			(await accessPost(GATEWAY_HANDOFF_ROUTE, { port: adaPort, inviteId: "x" }, dana.cookie))
				.status,
		).toBe(400);
		expect(
			(await accessPost(GATEWAY_HANDOFF_ROUTE, { port: gateway.port }, dana.cookie)).status,
		).toBe(404);
		expect(spawned.guestAsks).toContain(`${adminId}:${danaId}`);
	});

	test("a live invite hands the guest to the owner's port for the join flow and reads only, as themself", async () => {
		spawned.invite(adminId, inviteId, true);
		const { origin: hostOrigin, token } = await handoff(dana, {
			port: portOf(admin.hostOrigin),
			inviteId,
		});
		expect(hostOrigin).toBe(admin.hostOrigin);
		const signedIn = await signInAt(hostOrigin, token, origin, "", "/join?x=1");
		expect(signedIn.status).toBe(303);
		expect(signedIn.headers.get("location")).toBe("/join?x=1");
		guestCookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
		expect(guestCookie).toStartWith(`tr_gateway_host_${portOf(hostOrigin)}=`);
		const page = (await (await asGuest("/join")).json()) as FakeHostAnswer;
		expect(page).toMatchObject({ host: adminId, as: danaId });
		const joining = await asGuest("/access/gateway-join", { method: "POST", body: "{}" });
		expect(((await joining.json()) as FakeHostAnswer).as).toBe(danaId);
		expect((await asGuest("/attachments/upload", { method: "POST", body: "x" })).status).toBe(403);
		expect(await opensSocket(guestCookie)).toBeNull();
		const scheme = await signInAt(
			hostOrigin,
			(await handoff(dana, { port: portOf(hostOrigin), inviteId })).token,
			origin,
			"",
			"//evil.example",
		);
		expect(scheme.headers.get("location")).toBe("/");
		guestCookie = (scheme.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
	});

	test("with a grant on the owner's host the guest's session reaches it with the guest's principal, never the owner's", async () => {
		spawned.invite(adminId, inviteId, false);
		spawned.grant(adminId, danaId, true);
		const read = (await (await asGuest("/files/x")).json()) as FakeHostAnswer;
		expect(read).toMatchObject({ host: adminId, as: danaId });
		const write = await asGuest("/attachments/upload", { method: "POST", body: "x" });
		expect(((await write.json()) as FakeHostAnswer).as).toBe(danaId);
		expect(JSON.parse((await opensSocket(guestCookie)) ?? "{}")).toEqual({
			host: adminId,
			as: danaId,
		});
		expect(((await (await asPerson(admin, "/x")).json()) as FakeHostAnswer).as).toBe(adminId);
		const again = await handoff(dana, { port: portOf(admin.hostOrigin) });
		expect(again.origin).toBe(admin.hostOrigin);
	});

	test("a revocation on the owner's host cuts the guest off at once", async () => {
		spawned.grant(adminId, danaId, false);
		expect((await asGuest("/files/x")).status).toBe(403);
		expect(await opensSocket(guestCookie)).toBeNull();
		const navigation = await asGuest("/", { headers: { Accept: "text/html" } });
		expect(navigation.status).toBe(302);
		expect(navigation.headers.get("location")).toBe(
			`${origin}/gateway/?port=${portOf(admin.hostOrigin)}&next=%2F`,
		);
		expect(
			(await accessPost(GATEWAY_HANDOFF_ROUTE, { port: portOf(admin.hostOrigin) }, dana.cookie))
				.status,
		).toBe(403);
	});
});

describe("a person's devices", () => {
	const laptop = new Device();
	const devicesOf = async (personId: string) =>
		(await state()).access.people.find((person) => person.id === personId)?.devices ?? [];

	test("a device link adds a device to the person it names, who reaches the same host from it", async () => {
		await joinWith(laptop, "Laptop", "Someone else", { forPersonId: danaId, admin: true });
		expect((await state()).access.people.map((person) => [person.name, person.role])).toEqual([
			["Ada", "owner"],
			["Dana", "full"],
		]);
		expect((await devicesOf(danaId)).map((device) => device.name)).toEqual(["Phone", "Laptop"]);
		await openHost(laptop);
		expect(laptop.hostOrigin).toBe(dana.hostOrigin);
		expect(((await (await asPerson(laptop, "/x")).json()) as FakeHostAnswer).host).toBe(danaId);
		expect((await adminApi("invite", { forPersonId: "p_gone" })).status).toBe(404);
	});

	const socketOf = async (device: Device) => {
		const socket = new ClientWebSocket(`ws://127.0.0.1:${portOf(device.hostOrigin)}/ws`, {
			headers: { Cookie: device.hostCookie },
		});
		await new Promise<void>((resolve) => {
			socket.onopen = () => resolve();
		});
		return socket;
	};

	test("signing out on the gateway ends what that browser had open on a host, and nothing else", async () => {
		const left = await socketOf(laptop);
		const kept = await socketOf(dana);
		const closed = new Promise<number>((resolve) => {
			left.onclose = (event) => resolve(event.code);
		});
		expect((await accessPost("/gateway/access/sign-out", {}, laptop.cookie)).status).toBe(200);
		expect(await closed).toBe(1001);
		expect(kept.readyState).toBe(WebSocket.OPEN);
		kept.close();
		await signIn(laptop);
		await openHost(laptop);
	});

	test("a socket or request still waiting for the host to start is refused once its browser signed out", async () => {
		await adminApi("host", { personId: danaId, action: "stop" });
		const starts = spawned.specs.length;
		const start = spawned.holdStarts();
		const started = adminApi("host", { personId: danaId, action: "start" });
		while (spawned.specs.length === starts) await Bun.sleep(5);
		const socket = new ClientWebSocket(`ws://127.0.0.1:${portOf(laptop.hostOrigin)}/ws`, {
			headers: { Cookie: laptop.hostCookie },
		});
		const outcome = new Promise<string>((resolve) => {
			socket.onopen = () => resolve("open");
			socket.onclose = () => resolve("closed");
		});
		const request = asPerson(laptop, "/x");
		const other = asPerson(dana, "/x");
		await Bun.sleep(50);
		expect((await accessPost("/gateway/access/sign-out", {}, laptop.cookie)).status).toBe(200);
		start();
		expect(await outcome).toBe("closed");
		expect((await request).status).toBe(401);
		expect((await other).status).toBe(200);
		await started;
		await signIn(laptop);
		await openHost(laptop);
	});

	test("revoking one device ends its connections and leaves the person's others", async () => {
		const lost = await socketOf(laptop);
		const kept = await socketOf(dana);
		const closed = new Promise<number>((resolve) => {
			lost.onclose = (event) => resolve(event.code);
		});
		const lostDevice = (await devicesOf(danaId)).find((device) => device.name === "Laptop");
		expect((await adminApi("revoke-device", { deviceId: lostDevice?.id })).status).toBe(200);
		expect(await closed).toBe(1001);
		expect(kept.readyState).toBe(WebSocket.OPEN);
		kept.close();
		expect((await asPerson(laptop, "/x")).status).toBe(401);
		expect((await asPerson(dana, "/x")).status).toBe(200);
		expect((await devicesOf(danaId)).map((device) => device.name)).toEqual(["Phone"]);
		expect((await adminApi("revoke-device", { deviceId: lostDevice?.id })).status).toBe(404);
	});

	test("the first admin's last device stays: nobody else could let them back in", async () => {
		const [own] = await devicesOf(adminId);
		expect((await adminApi("revoke-device", { deviceId: own?.id })).status).toBe(400);
		expect((await devicesOf(adminId)).length).toBe(1);
	});
});

describe("removing a person", () => {
	test("ends their access at once, can be tried again when a step fails, stops their host and refuses their session and token", async () => {
		const token =
			spawned.pushes.filter((push) => push.owner === danaId).at(-1)?.body.providers[0]?.apiKey ??
			"";
		const socket = new ClientWebSocket(`ws://127.0.0.1:${portOf(dana.hostOrigin)}/ws`, {
			headers: { Cookie: dana.hostCookie },
		});
		await new Promise<void>((resolve) => {
			socket.onopen = () => resolve();
		});
		const closed = new Promise<number>((resolve) => {
			socket.onclose = (event) => resolve(event.code);
		});
		spawned.allowClosing(false);
		expect((await adminApi("remove-person", { personId: danaId })).status).toBe(502);
		expect(await closed).toBe(1001);
		expect((await asPerson(dana, "/x")).status).toBe(401);
		expect((await state()).access.people.find((person) => person.id === danaId)?.devices).toEqual(
			[],
		);
		expect((await adminApi("invite", { forPersonId: danaId })).status).toBe(400);
		expect((await fetch(`${dana.hostOrigin}/view/~token/ws1/style.css`)).status).toBe(401);

		spawned.allowClosing(true);
		const removed = await adminApi("remove-person", { personId: danaId });
		expect(removed.body.access.people.map((person) => person.name)).toEqual(["Ada"]);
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

describe("removing a person whose host a guest has open", () => {
	const owner = new Device();
	let ownerId = "";
	let guestCookie = "";
	const asGuest = (path: string, headers: Record<string, string> = {}) =>
		fetch(`${owner.hostOrigin}${path}`, {
			redirect: "manual",
			headers: { Cookie: guestCookie, ...headers },
		});

	test("the guest is disconnected at once, and nothing they do starts the host again", async () => {
		await joinWith(owner, "Phone", "Dana", {});
		ownerId = (await state()).access.people.find((person) => person.name === "Dana")?.id ?? "";
		await openHost(owner);
		await asPerson(owner, "/x");
		spawned.grant(ownerId, adminId, true);
		const port = portOf(owner.hostOrigin);
		const { token } = await handoff(admin, { port });
		const signedIn = await signInAt(owner.hostOrigin, token);
		guestCookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
		const socket = new ClientWebSocket(`ws://127.0.0.1:${port}/ws`, {
			headers: { Cookie: guestCookie },
		});
		await new Promise<void>((resolve) => {
			socket.onopen = () => resolve();
		});
		const closed = new Promise<number>((resolve) => {
			socket.onclose = (event) => resolve(event.code);
		});
		const starts = spawned.specs.length;
		const guestTries = async () => {
			const who = (await (await asGuest("/access/whoami")).json()) as AccessWhoami;
			expect(who.principal.kind).toBe("anonymous");
			expect((await asGuest("/files/x")).status).toBe(401);
			const page = await asGuest("/", { Accept: "text/html" });
			expect(page.headers.get("location")).toBe(`${origin}/gateway/?port=${port}&next=%2F`);
			const again = await accessPost(GATEWAY_HANDOFF_ROUTE, { port }, admin.cookie);
			expect(again.status).toBe(403);
		};

		const stop = spawned.holdStops();
		const removal = adminApi("remove-person", { personId: ownerId });
		expect(await closed).toBe(1001);
		await guestTries();
		const start = await adminApi("host", { personId: ownerId, action: "start" });
		expect(start.status).toBe(502);
		stop();
		expect((await removal).status).toBe(200);
		await guestTries();
		expect(spawned.running(ownerId)).toBe(false);
		expect(spawned.specs.length).toBe(starts);
	});
});

describe("the Spawner setting", () => {
	const containers: GatewaySpawnerSetting = {
		kind: "container",
		engine: "docker",
		image: "ghcr.io/jetbrains/thinkrail-host:1.2.3",
	};

	test("the admin switches it for newly started hosts; running hosts keep theirs until restarted", async () => {
		expect((await state()).spawner).toEqual({ kind: "os-user" });
		expect((await state()).hosts.find((host) => host.personId === adminId)).toMatchObject({
			status: "running",
		});
		const switched = await adminApi("spawner", containers);
		expect(switched.status).toBe(200);
		expect(switched.body.spawner).toEqual(containers);
		expect(readSpawnerSetting(join(root, "gateway"))).toEqual(containers);
		expect(switched.body.hosts.find((host) => host.personId === adminId)?.outdated).toEqual({
			kind: "os-user",
		});
		expect(spawned.running(adminId)).toBe(true);

		const restarted = await adminApi("host", { personId: adminId, action: "restart" });
		expect(restarted.body.hosts.find((host) => host.personId === adminId)).toEqual({
			personId: adminId,
			status: "running",
		});
		expect(spawned.running(adminId)).toBe(false);
		expect(contained.running(adminId)).toBe(true);
		expect(contained.specs.at(-1)).toMatchObject({
			socketPath: `/run/thinkrail-containers/${osUserForPerson(adminId)}/host.sock`,
			dataDir: "/home/thinkrail/.thinkrail",
		});
		expect(((await (await asPerson(admin, "/x")).json()) as FakeHostAnswer).as).toBe(adminId);
	});

	test("a new image or engine also flags running hosts until restarted; saving the same setting flags none", async () => {
		const outdated = async (setting: GatewaySpawnerSetting) =>
			(await adminApi("spawner", setting)).body.hosts.find((host) => host.personId === adminId)
				?.outdated;
		expect(await outdated({ ...containers })).toBeUndefined();
		expect(await outdated({ ...containers, image: "thinkrail-host:1.2.4" })).toEqual(containers);
		expect(await outdated({ ...containers, engine: "podman" })).toEqual(containers);
		expect(await outdated(containers)).toBeUndefined();
	});

	test("a setting its backend refuses changes nothing, and only the admin may change it", async () => {
		const refused = await adminApi("spawner", { ...containers, image: "--privileged" });
		expect(refused.status).toBe(400);
		expect(((await adminApi("spawner", { kind: "vm" })).body as { error?: string }).error).toBe(
			"invalid-request",
		);
		expect((await adminApi("spawner", { kind: "os-user" }, "")).status).toBe(403);
		expect(readSpawnerSetting(join(root, "gateway"))).toEqual(containers);
		expect((await state()).spawner).toEqual(containers);
		const back = await adminApi("spawner", { kind: "os-user" });
		expect(back.body.spawner).toEqual({ kind: "os-user" });
		await adminApi("host", { personId: adminId, action: "stop" });
		expect(contained.running(adminId)).toBe(false);
	});
});

test.skipIf(process.platform === "win32")(
	"a gateway start that fails once it listens leaves no port behind",
	async () => {
		const free = (from: number) => findFreePort(from, "127.0.0.1");
		const port = await free(35_000 + Math.floor(Math.random() * 5_000));
		const llmPort = await free(port + 1);
		const hostPort = await free(llmPort + 1);
		const dir = join(root, "failed-gateway");
		const people = join(dir, "access", "people.json");
		mkdirSync(join(dir, "access"), { recursive: true });
		symlinkSync(people, people);
		await expect(
			createGateway({
				port,
				hostname: "127.0.0.1",
				spawner: spawned.spawner,
				dir,
				llmPort,
				hostPorts: { first: hostPort, last: hostPort },
			}),
		).rejects.toThrow("ELOOP");
		for (const left of [port, llmPort]) {
			expect(await free(left)).toBe(left);
		}
	},
);

test("a gateway start that cannot listen retires nobody's port; one that serves does", async () => {
	const free = (from: number) => findFreePort(from, "127.0.0.1");
	const was = await free(41_000 + Math.floor(Math.random() * 5_000));
	const next = await free(was + 1);
	const dir = join(root, "moved-gateway");
	const file = join(dir, "host-ports.json");
	mkdirSync(dir, { recursive: true });
	writeFileSync(file, JSON.stringify({ version: 1, people: { p_ada: was }, retired: [] }));
	const kept = readFileSync(file, "utf8");
	const start = (port: number) =>
		createGateway({
			port,
			hostname: "127.0.0.1",
			spawner: spawned.spawner,
			dir,
			llmPort: 0,
			hostPorts: { first: next, last: next },
		});
	await expect(start(otherProgram.port ?? 0)).rejects.toThrow();
	expect(readFileSync(file, "utf8")).toBe(kept);

	(await start(0)).stop();
	expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ people: {}, retired: [was] });
});
