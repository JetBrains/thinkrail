import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ACCESS_REQUEST_HEADER,
	type AccessWhoami,
	accessCookieNames,
	claimTranscript,
	PROTOCOL_VERSION,
	type ServerWelcome,
	sessionTranscript,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import { configurePiRuntime } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { resetJbcentralStateForTests } from "../auth";
import {
	mintClaimToken,
	OWNER_TOKEN_ENV,
	peopleState,
	rotateOwnerToken,
	tokenIdOf,
	tokenMac,
} from "../people";
import { resetConfigCache } from "../settings";
import { createServer, type RunningServer } from "./server";
import { rawSocketClient, serverFrames, until } from "./testFixtures";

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

async function ownerSessionCookie(): Promise<string> {
	const response = await fetch(`${origin}/?owner=${server.ownerToken}`, { redirect: "manual" });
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
		expect(welcome.access).toEqual({
			principal: { kind: "owner", role: "owner" },
			viewToken: expect.any(String),
		});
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
});

describe("device sessions", () => {
	test("a claim signs the first device in; its session cookie opens the socket as that person", async () => {
		const pair = generateKeyPairSync("ed25519");
		const devicePublicKey = String(pair.publicKey.export({ format: "jwk" }).x);
		const signWith = (data: Uint8Array) => sign(null, data, pair.privateKey).toString("base64url");
		const claimToken = mintClaimToken(peopleState());
		if (!claimToken) throw new Error("the fresh host has an owner");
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
		const session = cookiePair(claimed);
		expect(session).toStartWith(`${cookieNames.session}=`);
		expect((await whoami({ Cookie: session })).principal).toMatchObject({
			kind: "person",
			name: "Dana",
		});

		const signInChallenge = await challenge();
		const signedIn = await post("/access/session", {
			devicePublicKey,
			challenge: signInChallenge,
			signature: signWith(sessionTranscript(hostPublicKey, signInChallenge)),
		});
		expect(signedIn.status).toBe(200);
		const welcome = await welcomeOf(`/ws?client=person&protocol=${PROTOCOL_VERSION}`, {
			Cookie: cookiePair(signedIn),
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
