import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ACCESS_REQUEST_HEADER,
	type AccessClaimLink,
	type AccessWhoami,
	accessCookieNames,
	claimTranscript,
	PROTOCOL_VERSION,
	type ServerWelcome,
	sessionTranscript,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import { ANONYMOUS } from "../access";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import {
	mintViewToken,
	OWNER_TOKEN_ENV,
	peopleState,
	principalFor,
	rotateOwnerToken,
	tokenIdOf,
	tokenMac,
	viewPrincipal,
} from "../people";
import { resetConfigCache } from "../settings";
import { ownerRedirect } from "./accessAuth";
import { createAccessRoutes, MAX_ACCESS_BODY_BYTES } from "./accessRoutes";
import { createServer, type RunningServer } from "./server";
import { CLOSE_OPCODE, rawSocketClient, serverFrames, until } from "./testFixtures";

const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	owner: process.env[OWNER_TOKEN_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-access-routes-")));
let server: RunningServer;
let origin: string;
let cookieNames: ReturnType<typeof accessCookieNames>;

beforeAll(async () => {
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	delete process.env[OWNER_TOKEN_ENV];
	resetConfigCache();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	server = await createServer({ port: 0, host: "127.0.0.1", analytics: { mute: true } });
	origin = `http://127.0.0.1:${server.port}`;
	cookieNames = accessCookieNames(server.port);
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

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
	fetch(`${origin}${path}`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			[ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value,
			...headers,
		},
		body: JSON.stringify(body),
	});

const whoami = async (headers: Record<string, string> = {}): Promise<AccessWhoami> =>
	(await (await fetch(`${origin}/access/whoami`, { headers })).json()) as AccessWhoami;

const cookiePair = (response: Response): string => {
	const header = response.headers.get("set-cookie") ?? "";
	return header.split(";")[0] ?? "";
};

async function welcomeOf(path: string, headers: Record<string, string>): Promise<ServerWelcome> {
	const client = rawSocketClient(server.port, path, headers);
	try {
		const welcome = () =>
			serverFrames(client.received()).find((frame) =>
				frame.text.includes(WS_CHANNELS.serverWelcome),
			);
		await until(() => welcome() !== undefined, "the welcome");
		return (JSON.parse(welcome()?.text ?? "{}") as { data: ServerWelcome }).data;
	} finally {
		client.socket.destroy();
	}
}

async function ownerSessionCookie(held = ""): Promise<string> {
	const response = await fetch(`${origin}/?owner=${server.ownerToken}`, {
		redirect: "manual",
		headers: { Cookie: held },
	});
	return cookiePair(response);
}

describe("owner credentials", () => {
	test("?owner= is answered with a redirect that drops it and sets an owner-session cookie", async () => {
		const response = await fetch(`${origin}/deep/route?x=1&owner=${server.ownerToken}`, {
			redirect: "manual",
		});
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe("/deep/route?x=1");
		const cookie = response.headers.get("set-cookie") ?? "";
		expect(cookie).toStartWith(`tr_owner_${server.port}=`);
		expect(cookie).not.toContain(server.ownerToken);
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("SameSite=Strict");
		expect(cookie).toContain("Path=/");
		expect(cookie).not.toContain("Secure");

		const wrong = await fetch(`${origin}/?owner=wrong`, { redirect: "manual" });
		expect(wrong.status).toBe(302);
		expect(wrong.headers.get("location")).toBe("/");
		expect(wrong.headers.get("set-cookie")).toBeNull();
	});

	test("only this port's owner-session cookie counts, never the token itself or another port's", async () => {
		const session = await ownerSessionCookie();
		const value = session.slice(session.indexOf("=") + 1);
		expect((await whoami({ Cookie: session })).principal.kind).toBe("owner");
		for (const cookie of [
			`${accessCookieNames(server.port + 1).owner}=${value}`,
			`${cookieNames.owner}=${server.ownerToken}`,
			`tr_owner=${server.ownerToken}`,
			`${cookieNames.session}=${value}`,
		]) {
			expect((await whoami({ Cookie: cookie })).principal.kind).toBe("anonymous");
		}
	});

	test("the redirect stays on this origin, whatever the path looks like", async () => {
		for (const path of [
			"//elsewhere.example/x",
			"///elsewhere.example/x",
			"/\\elsewhere.example/x",
			"\\\\elsewhere.example/x",
			"/.//elsewhere.example/x",
			"/%2F%2Felsewhere.example/x",
			"/%5Celsewhere.example/x",
		]) {
			for (const token of ["wrong", server.ownerToken]) {
				const url = new URL(origin);
				const response = ownerRedirect(
					new Request(origin),
					new URL(`${origin}${path}?owner=${token}`),
					cookieNames,
				);
				const location = response?.headers.get("location") ?? "";
				expect([path, new URL(location, url).origin]).toEqual([path, origin]);
			}
		}
	});

	test("an owner session ends with sign-out, a token rotation or the host process", async () => {
		const signedOut = await ownerSessionCookie();
		const cleared = await post("/access/sign-out", {}, { Cookie: signedOut });
		expect(cleared.headers.getSetCookie()).toContain(
			`${cookieNames.owner}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
		);
		expect((await whoami({ Cookie: signedOut })).principal.kind).toBe("anonymous");

		const rotated = await ownerSessionCookie();
		expect((await whoami({ Cookie: rotated })).principal.kind).toBe("owner");
		rotateOwnerToken(peopleState());
		expect((await whoami({ Cookie: rotated })).principal.kind).toBe("anonymous");
	});

	test("the owner-session cookie, a bearer token or ?owner= on the socket make the local owner", async () => {
		expect((await whoami()).principal).toEqual({ kind: "anonymous", role: null });
		const cookie = { Cookie: await ownerSessionCookie() };
		expect((await whoami(cookie)).principal).toEqual({ kind: "owner", role: "owner" });
		expect((await whoami({ Authorization: `Bearer ${server.ownerToken}` })).principal.kind).toBe(
			"owner",
		);
		const welcome = await welcomeOf(
			`/ws?client=owner-query&protocol=${PROTOCOL_VERSION}&owner=${server.ownerToken}`,
			{},
		);
		expect(welcome.access).toEqual({ principal: { kind: "owner", role: "owner" } });
	});
});

describe("anonymous requests", () => {
	test("sockets answer 401 and byte routes 403; the app, health and /access stay public", async () => {
		expect((await fetch(`${origin}/ws`)).status).toBe(401);
		expect((await fetch(`${origin}/speech`)).status).toBe(401);
		expect((await fetch(`${origin}/files/w1/a.md`)).status).toBe(403);
		expect((await fetch(`${origin}/fonts/a.ttf`)).status).toBe(403);
		expect((await fetch(`${origin}/health`)).status).toBe(200);
		expect((await fetch(`${origin}/access/challenge`)).status).toBe(200);
		const owner = { headers: { Cookie: await ownerSessionCookie() } };
		expect((await fetch(`${origin}/ws`, owner)).status).toBe(400);
	});

	test("a POST from another origin is refused before any access route reads it", async () => {
		for (const foreign of ["https://evil.example", `http://localhost:${server.port}`, "null"]) {
			const refused = await post("/access/sign-out", {}, { Origin: foreign });
			expect(refused.status).toBe(403);
			expect(refused.headers.get("content-type")).toStartWith("text/plain");
		}
		expect((await post("/access/sign-out", {}, { Origin: origin })).status).toBe(200);
		expect((await post("/access/sign-out", {})).status).toBe(200);
		expect(
			(await fetch(`${origin}/access/whoami`, { headers: { Origin: "https://evil.example" } }))
				.status,
		).toBe(200);
	});

	test("every POST needs the access request header", async () => {
		const response = await fetch(`${origin}/access/session`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "missing-header" });
		const malformed = await post("/access/session", { devicePublicKey: 1 });
		expect(malformed.status).toBe(400);
		expect(await malformed.json()).toEqual({ error: "invalid-request" });
	});

	test("only the owner mints a claim link; whoami advertises no public URL by default", async () => {
		expect((await post("/access/claim-link", {})).status).toBe(403);
		expect((await post("/access/owner-link", {})).status).toBe(403);
		expect((await whoami()).publicUrls).toEqual([]);
	});
});

describe("device sessions", () => {
	test("a claim sets no cookie; the device then signs in with its key and its session opens the socket", async () => {
		const pair = generateKeyPairSync("ed25519");
		const devicePublicKey = String(pair.publicKey.export({ format: "jwk" }).x);
		const signWith = (data: Uint8Array) => sign(null, data, pair.privateKey).toString("base64url");
		const owner = { Authorization: `Bearer ${server.ownerToken}` };
		const minted = await post("/access/claim-link", {}, owner);
		expect(minted.status).toBe(200);
		const claimToken = (await minted.json()) as AccessClaimLink;
		expect(server.claimToken).toEqual({ token: claimToken.token, expiresAt: claimToken.expiresAt });
		expect(claimToken.linkFingerprint).toBe(server.linkFingerprint);
		const { hostPublicKey } = await whoami();
		const challenge = async () =>
			((await (await fetch(`${origin}/access/challenge`)).json()) as { challenge: string })
				.challenge;
		const claimChallenge = await challenge();
		const tokenId = tokenIdOf(claimToken.token);
		const claimed = await post("/access/claim", {
			tokenId,
			challenge: claimChallenge,
			devicePublicKey,
			deviceName: "Laptop",
			personName: "Dana",
			signature: signWith(claimTranscript(hostPublicKey, claimChallenge, tokenId)),
			mac: tokenMac(claimToken.token, devicePublicKey, claimChallenge),
		});
		expect(claimed.status).toBe(200);
		expect(((await claimed.json()) as { principal: unknown }).principal).toMatchObject({
			kind: "person",
			name: "Dana",
			role: "owner",
		});
		expect(claimed.headers.getSetCookie()).toEqual([]);
		expect(server.claimToken).toBeNull();
		const again = await post("/access/claim-link", {}, owner);
		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({ error: "already-claimed" });

		const signInChallenge = await challenge();
		const signedIn = await post("/access/session", {
			devicePublicKey,
			challenge: signInChallenge,
			signature: signWith(sessionTranscript(hostPublicKey, signInChallenge)),
		});
		expect(signedIn.status).toBe(200);
		const session = cookiePair(signedIn);
		expect(session).toStartWith(`${cookieNames.session}=`);
		expect((await whoami({ Cookie: session })).principal).toMatchObject({
			kind: "person",
			name: "Dana",
		});
		const welcome = await welcomeOf(`/ws?client=person&protocol=${PROTOCOL_VERSION}`, {
			Cookie: session,
		});
		expect(welcome.access?.principal).toMatchObject({ kind: "person", name: "Dana" });

		const replay = await post("/access/session", {
			devicePublicKey,
			challenge: signInChallenge,
			signature: signWith(sessionTranscript(hostPublicKey, signInChallenge)),
		});
		expect(replay.status).toBe(401);
		expect(await replay.json()).toEqual({ error: "invalid-proof" });

		const signedOut = await post("/access/sign-out", {}, { Cookie: session });
		expect(signedOut.status).toBe(200);
		expect((await whoami({ Cookie: session })).principal.kind).toBe("anonymous");
	});
});

describe("signing out", () => {
	const open = async (client: string, headers: Record<string, string>) => {
		const raw = rawSocketClient(
			server.port,
			`/ws?client=${client}&protocol=${PROTOCOL_VERSION}`,
			headers,
		);
		const saw = (opcode: number) =>
			serverFrames(raw.received()).some((frame) => frame.opcode === opcode);
		await until(() => saw(1), `${client}'s welcome`);
		return { closed: () => saw(CLOSE_OPCODE), destroy: () => raw.socket.destroy() };
	};

	test("closes what that browser had open, and nothing another browser has", async () => {
		const state = peopleState();
		const person = state.store.addPerson({ name: "Olya", role: "full" });
		const signIn = (name: string, key: number) => {
			const device = state.store.addDevice(person.id, {
				name,
				publicKey: Buffer.alloc(32, key).toString("base64url"),
			});
			return `${cookieNames.session}=${state.sessions.create(person.id, device.id).value}`;
		};
		for (const [who, cookie, elsewhere] of [
			["person", signIn("Laptop", 7), signIn("Phone", 8)],
			["owner", await ownerSessionCookie(), await ownerSessionCookie()],
		] as const) {
			const here = await open(`${who}-here`, { Cookie: cookie });
			const there = await open(`${who}-there`, { Cookie: elsewhere });
			try {
				expect((await post("/access/sign-out", {}, { Cookie: cookie })).status).toBe(200);
				await until(() => here.closed(), `the signed-out ${who}'s socket to close`);
				expect(there.closed()).toBe(false);
			} finally {
				here.destroy();
				there.destroy();
			}
		}
	});

	test("closes what that browser opened under an earlier sign-in too", async () => {
		const state = peopleState();
		const person = state.store.addPerson({ name: "Rita", role: "full" });
		const device = state.store.addDevice(person.id, {
			name: "Laptop",
			publicKey: Buffer.alloc(32, 9).toString("base64url"),
		});
		const signIn = () =>
			`${cookieNames.session}=${state.sessions.create(person.id, device.id).value}`;
		const ownerCookie = await ownerSessionCookie();
		for (const [who, earlier, current] of [
			["person", signIn(), signIn()],
			["owner", ownerCookie, await ownerSessionCookie(ownerCookie)],
		] as const) {
			const tab = await open(`${who}-earlier`, { Cookie: earlier });
			try {
				await post("/access/sign-out", {}, { Cookie: current });
				await until(() => tab.closed(), `the earlier ${who} tab to close`);
				expect((await whoami({ Cookie: earlier })).principal.kind).toBe("anonymous");
			} finally {
				tab.destroy();
			}
		}
	});

	test("ends the page previews that browser opened", async () => {
		const cookie = await ownerSessionCookie();
		const principal = principalFor(peopleState(), { ownerSession: cookie.split("=")[1] ?? "" });
		const { token } = mintViewToken(peopleState(), principal, "w1", "site/index.html");
		const reader = () => viewPrincipal(peopleState(), token, "w1", "site/index.html").kind;
		expect(reader()).toBe("owner");
		await post("/access/sign-out", {}, { Cookie: cookie });
		expect(reader()).toBe("anonymous");
	});
});

describe("request limits", () => {
	const accessRequest = (path: string, body: BodyInit, headers: Record<string, string> = {}) =>
		new Request(`${origin}/access/${path}`, {
			method: "POST",
			headers: { [ACCESS_REQUEST_HEADER.name]: ACCESS_REQUEST_HEADER.value, ...headers },
			body,
		});

	function routesAt(address: string) {
		const routes = createAccessRoutes({ onChanged: () => {}, onRevoked: () => {} });
		return async (request: Request) => {
			const response = await routes.serve(request, new URL(request.url), {
				address,
				principal: ANONYMOUS,
				cookies: cookieNames,
			});
			return { status: response.status, body: (await response.json()) as unknown };
		};
	}

	test("a body past 16 KiB is cut off while it streams, with or without Content-Length", async () => {
		let pulled = 0;
		const endless = new ReadableStream<Uint8Array>({
			pull(controller) {
				pulled += 1;
				controller.enqueue(new Uint8Array(4096).fill(32));
			},
		});
		const serve = routesAt("10.0.0.1");
		expect(await serve(accessRequest("session", endless))).toEqual({
			status: 413,
			body: { error: "too-large" },
		});
		expect(pulled).toBeLessThan(MAX_ACCESS_BODY_BYTES / 4096 + 4);

		const declared = await post("/access/session", { padding: "x".repeat(MAX_ACCESS_BODY_BYTES) });
		expect(declared.status).toBe(413);
		expect(await declared.json()).toEqual({ error: "too-large" });
	});

	test("many signed-in tabs behind one address all sign in again; only failed tries are counted", async () => {
		const serve = routesAt("10.0.0.5");
		const read = (path: string) => serve(new Request(`${origin}/access/${path}`));
		const pair = generateKeyPairSync("ed25519");
		const devicePublicKey = String(pair.publicKey.export({ format: "jwk" }).x);
		const { store } = peopleState();
		const person = store.addPerson({ name: "Sam", role: "full" });
		store.addDevice(person.id, { name: "Laptop", publicKey: devicePublicKey });
		const { hostPublicKey } = await whoami();
		const signInAgain = async (key: string) => {
			const { challenge } = (await read("challenge")).body as { challenge: string };
			const signature = sign(null, sessionTranscript(hostPublicKey, challenge), pair.privateKey);
			const proof = { devicePublicKey: key, challenge, signature: signature.toString("base64url") };
			return (await serve(accessRequest("session", JSON.stringify(proof)))).status;
		};
		const tabs = Array.from({ length: 60 }, async () => [
			(await read("whoami")).status,
			await signInAgain(devicePublicKey),
			(await read("whoami")).status,
		]);
		expect((await Promise.all(tabs)).flat().filter((status) => status !== 200)).toEqual([]);

		const forgotten = Buffer.alloc(32, 7).toString("base64url");
		for (let attempt = 0; attempt < 10; attempt += 1) {
			expect(await signInAgain(forgotten)).toBe(401);
		}
		expect(await signInAgain(devicePublicKey)).toBe(429);
	});

	test("malformed sign-ins and a flood of challenges are still cut off", async () => {
		const malformed = routesAt("10.0.0.6");
		for (let attempt = 0; attempt < 30; attempt += 1) {
			expect((await malformed(accessRequest("session", "not json"))).status).toBe(400);
		}
		expect((await malformed(accessRequest("session", "{}"))).status).toBe(429);

		const flood = routesAt("10.0.0.7");
		const statuses: number[] = [];
		for (let attempt = 0; attempt < 301; attempt += 1) {
			statuses.push((await flood(new Request(`${origin}/access/challenge`))).status);
		}
		expect(statuses.indexOf(429)).toBe(300);
	});

	test("malformed and unknown join polls spend the general budget; a live join's polls only their own", async () => {
		const malformed = routesAt("10.0.0.2");
		for (let attempt = 0; attempt < 30; attempt += 1) {
			expect((await malformed(accessRequest("join-status", "not json"))).status).toBe(400);
		}
		expect(await malformed(accessRequest("join-status", "{}"))).toEqual({
			status: 429,
			body: { error: "rate-limited" },
		});
		expect(
			(await malformed(accessRequest("join-status", "{}", { "X-ThinkRail-Request": "" }))).status,
		).toBe(429);

		const guessing = routesAt("10.0.0.3");
		const unknown = () => accessRequest("join-status", JSON.stringify({ joinId: "nope" }));
		for (let attempt = 0; attempt < 10; attempt += 1) {
			expect((await guessing(unknown())).status).toBe(404);
		}
		expect((await guessing(unknown())).status).toBe(429);

		const pending = peopleState().joins.add({
			kind: "device",
			personName: "Pat",
			deviceName: "Phone",
			devicePublicKey: Buffer.alloc(32, 9).toString("base64url"),
			role: "viewer",
			code: "123456",
		});
		const live = () => accessRequest("join-status", JSON.stringify({ joinId: pending.id }));
		for (let attempt = 0; attempt < 40; attempt += 1) {
			expect(await malformed(live())).toEqual({ status: 200, body: { status: "pending" } });
		}
		expect((await malformed(live())).status).toBe(429);
		expect((await routesAt("10.0.0.4")(live())).status).toBe(200);
	});
});
