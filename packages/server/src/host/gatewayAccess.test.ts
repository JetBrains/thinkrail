import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type AccessWhoami,
	GATEWAY_MODELS_ROUTE,
	GATEWAY_PRINCIPAL_HEADER,
	type GatewayModelsProvider,
	type GatewayModelsPush,
	PROTOCOL_VERSION,
	type ServerWelcome,
	WS_CHANNELS,
} from "@thinkrail/contracts";
import { configurePiRuntime, removeCustomEndpoint, saveCustomEndpoint } from "../agent";
import { resetAnalyticsForTests } from "../analytics";
import { getProviderStatus, resetJbcentralStateForTests } from "../auth";
import {
	type GatewayLink,
	newGatewaySecret,
	OWNER_TOKEN_ENV,
	peopleState,
	signGatewayPrincipal,
} from "../people";
import { resetConfigCache } from "../settings";
import { createServer, type RunningServer } from "./server";
import { serverFrames, until } from "./testFixtures";

const saved = {
	agent: process.env.PI_CODING_AGENT_DIR,
	data: process.env.THINKRAIL_DATA_DIR,
	offline: process.env.PI_OFFLINE,
	owner: process.env[OWNER_TOKEN_ENV],
};
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "trpi-gw-host-")));
const socket = join(root, "host.sock");
const link: GatewayLink = { personId: "gw_olya", name: "Olya", secret: newGatewaySecret() };
let server: RunningServer;

beforeAll(async () => {
	process.env.THINKRAIL_DATA_DIR = join(root, "data");
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	process.env.PI_OFFLINE = "1";
	delete process.env[OWNER_TOKEN_ENV];
	resetConfigCache();
	await resetJbcentralStateForTests();
	configurePiRuntime(null);
	server = await createServer({
		port: 0,
		host: "127.0.0.1",
		analytics: { mute: true },
		socket,
		gateway: link,
	});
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

const signed = (method: string, path: string, personId = link.personId, secret = link.secret) =>
	signGatewayPrincipal(secret, { method, path }, personId);

const overSocket = (path: string, init: RequestInit = {}) =>
	fetch(`http://localhost${path}`, { ...init, unix: socket });

async function whoamiOverSocket(headers: Record<string, string>): Promise<Response> {
	return overSocket("/access/whoami", { headers });
}

/** A raw WebSocket upgrade on the unix socket, its received bytes kept as they arrive. */
function socketUpgrade(path: string, headers: Record<string, string>) {
	const chunks: Buffer[] = [];
	const client = connect(socket);
	client.on("data", (chunk: Buffer) => chunks.push(chunk));
	client.write(
		[
			`GET ${path} HTTP/1.1`,
			"Host: localhost",
			"Upgrade: websocket",
			"Connection: Upgrade",
			`Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
			"Sec-WebSocket-Version: 13",
			...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
			"",
			"",
		].join("\r\n"),
	);
	return { client, received: () => Buffer.concat(chunks) };
}

describe("a gateway-spawned host", () => {
	test("is owned from its first boot by the person it runs for, so it has nothing to claim", () => {
		expect(server.claimToken).toBeNull();
		expect(peopleState().store.ownerPerson().name).toBe("Olya");
	});

	test("its socket takes the gateway's signed principal: the person it runs for is the owner", async () => {
		const answer = await whoamiOverSocket({
			[GATEWAY_PRINCIPAL_HEADER]: signed("GET", "/access/whoami"),
		});
		expect(answer.status).toBe(200);
		const who = (await answer.json()) as AccessWhoami;
		expect(who.principal).toMatchObject({ kind: "owner", name: "Olya", role: "owner" });
	});

	test("another gateway person is nobody here until this host gives them an identity", async () => {
		const who = (await (
			await whoamiOverSocket({
				[GATEWAY_PRINCIPAL_HEADER]: signed("GET", "/access/whoami", "gw_dana"),
			})
		).json()) as AccessWhoami;
		expect(who.principal.kind).toBe("anonymous");
	});

	test("takes the largest set of shared models a gateway can hold", async () => {
		const push: GatewayModelsPush = {
			providers: Array.from({ length: 32 }, (_, p) => ({
				id: `team-${p}`,
				name: `Team ${p}`,
				kind: "openai-compatible",
				baseUrl: `http://127.0.0.1:24241/llm/team-${p}`,
				apiKey: "trg_token",
				models: Array.from({ length: 200 }, (_, m) => `${p}-${m}`.padEnd(256, "x")),
			})),
		};
		const send = (body: GatewayModelsPush) =>
			overSocket(GATEWAY_MODELS_ROUTE, {
				method: "PUT",
				headers: { [GATEWAY_PRINCIPAL_HEADER]: signed("PUT", GATEWAY_MODELS_ROUTE) },
				body: JSON.stringify(body),
			});
		expect((await send(push)).status).toBe(204);
		const file = join(root, "agent", "models.json");
		const shared = readFileSync(file, "utf8").split("\n");
		expect(Math.max(...shared.map((line) => line.length))).toBeLessThan(1_000);
		const own = {
			id: "own",
			contextWindow: null,
			maxTokens: null,
			reasoning: false,
			vision: null,
			tools: null,
			chatTemplateThinking: null,
		};
		const draft = { name: "Mine", baseUrl: "http://127.0.0.1:9/v1", models: [own] };
		const id = (await saveCustomEndpoint(draft))[0]?.id ?? "";
		const saved = readFileSync(file, "utf8").split("\n");
		expect(saved.slice(0, shared.length - 5)).toEqual(shared.slice(0, -5));
		expect((await send(push)).status).toBe(204);
		expect((await send({ providers: [] })).status).toBe(204);
		expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).providers)).toEqual([id]);
		await removeCustomEndpoint(id);
	});

	test("a forged, replayed or misdirected principal is refused on the socket", async () => {
		const forged = await whoamiOverSocket({
			[GATEWAY_PRINCIPAL_HEADER]: signed(
				"GET",
				"/access/whoami",
				link.personId,
				newGatewaySecret(),
			),
		});
		expect(forged.status).toBe(401);

		const once = signed("GET", "/access/whoami");
		expect((await whoamiOverSocket({ [GATEWAY_PRINCIPAL_HEADER]: once })).status).toBe(200);
		expect((await whoamiOverSocket({ [GATEWAY_PRINCIPAL_HEADER]: once })).status).toBe(401);

		const elsewhere = await whoamiOverSocket({
			[GATEWAY_PRINCIPAL_HEADER]: signed("GET", "/access/challenge"),
		});
		expect(elsewhere.status).toBe(401);

		const unsigned = (await (await whoamiOverSocket({})).json()) as AccessWhoami;
		expect(unsigned.principal.kind).toBe("anonymous");
	});

	test("the TCP listener ignores the header entirely, even a valid one", async () => {
		const answer = await fetch(`http://127.0.0.1:${server.port}/access/whoami`, {
			headers: { [GATEWAY_PRINCIPAL_HEADER]: signed("GET", "/access/whoami") },
		});
		expect(answer.status).toBe(200);
		expect(((await answer.json()) as AccessWhoami).principal.kind).toBe("anonymous");
		const forged = await fetch(`http://127.0.0.1:${server.port}/access/whoami`, {
			headers: { [GATEWAY_PRINCIPAL_HEADER]: "v1.forged.1.x.y" },
		});
		expect(forged.status).toBe(200);
	});

	test("a signed socket upgrade opens the wire as the owner", async () => {
		const path = `/ws?client=gw-probe&protocol=${PROTOCOL_VERSION}`;
		const { client, received } = socketUpgrade(path, {
			[GATEWAY_PRINCIPAL_HEADER]: signed("GET", path),
		});
		try {
			const welcome = () =>
				serverFrames(received()).find((frame) => frame.text.includes(WS_CHANNELS.serverWelcome));
			await until(() => welcome() !== undefined, "the welcome");
			const data = (JSON.parse(welcome()?.text ?? "{}") as { data: ServerWelcome }).data;
			expect(data.access?.principal).toMatchObject({ kind: "owner", role: "owner" });
		} finally {
			client.destroy();
		}
		const refused = socketUpgrade(path, { [GATEWAY_PRINCIPAL_HEADER]: "v1.x.1.y.z" });
		try {
			await until(() => refused.received().length > 0, "the refusal");
			expect(refused.received().toString()).toStartWith("HTTP/1.1 401");
		} finally {
			refused.client.destroy();
		}
	});

	test("the gateway's models push writes gateway providers into pi's models.json, and only for the owner", async () => {
		const anthropicEntry: GatewayModelsProvider = {
			id: "team-anthropic",
			name: "Team Anthropic",
			kind: "anthropic",
			baseUrl: "http://127.0.0.1:24241/llm/team-anthropic",
			apiKey: "trg_person-token",
			models: [],
		};
		const openAiEntry: GatewayModelsProvider = {
			id: "team-openai",
			name: "Team OpenAI",
			kind: "openai-compatible",
			baseUrl: "http://127.0.0.1:24241/llm/team-openai",
			apiKey: "trg_person-token",
			models: ["gpt-4o", "local-model"],
		};
		const push: GatewayModelsPush = { providers: [anthropicEntry, openAiEntry] };
		const put = (body: GatewayModelsPush, personId = link.personId) =>
			overSocket(GATEWAY_MODELS_ROUTE, {
				method: "PUT",
				headers: {
					"Content-Type": "application/json",
					[GATEWAY_PRINCIPAL_HEADER]: signed("PUT", GATEWAY_MODELS_ROUTE, personId),
				},
				body: JSON.stringify(body),
			});
		expect((await put(push, "gw_dana")).status).toBe(403);
		expect((await put(push)).status).toBe(204);
		const models = JSON.parse(readFileSync(join(root, "agent", "models.json"), "utf8")) as {
			providers: Record<string, Record<string, unknown> & { models: { id: string }[] }>;
		};
		const anthropic = models.providers["gateway-team-anthropic"];
		expect(anthropic).toMatchObject({
			api: "anthropic-messages",
			baseUrl: "http://127.0.0.1:24241/llm/team-anthropic",
			apiKey: "trg_person-token",
		});
		expect(anthropic?.models.length).toBeGreaterThan(0);
		const openai = models.providers["gateway-team-openai"];
		expect(openai).toMatchObject({ api: "openai-completions" });
		expect(openai?.models.map((model) => model.id)).toEqual(["gpt-4o", "local-model"]);

		expect((await put({ providers: [openAiEntry] })).status).toBe(204);
		const after = JSON.parse(readFileSync(join(root, "agent", "models.json"), "utf8")) as {
			providers: Record<string, unknown>;
		};
		expect(Object.keys(after.providers)).toEqual(["gateway-team-openai"]);

		const tcp = await fetch(`http://127.0.0.1:${server.port}${GATEWAY_MODELS_ROUTE}`, {
			method: "PUT",
			headers: { [GATEWAY_PRINCIPAL_HEADER]: signed("PUT", GATEWAY_MODELS_ROUTE) },
			body: JSON.stringify(push),
		});
		expect(tcp.status).not.toBe(204);
	});

	test("a shared model that arrives or leaves while the host runs changes what counts as connected, and pages are told", async () => {
		const shared = "gateway-office-models";
		const put = async (providers: GatewayModelsPush["providers"]) => {
			const answer = await overSocket(GATEWAY_MODELS_ROUTE, {
				method: "PUT",
				headers: {
					"Content-Type": "application/json",
					[GATEWAY_PRINCIPAL_HEADER]: signed("PUT", GATEWAY_MODELS_ROUTE),
				},
				body: JSON.stringify({ providers }),
			});
			expect(answer.status).toBe(204);
		};
		const connected = async () =>
			(await getProviderStatus()).providers.filter((provider) => provider.configured);
		await put([]);
		expect((await connected()).map((provider) => provider.id)).not.toContain(shared);

		const path = `/ws?client=gw-models&protocol=${PROTOCOL_VERSION}`;
		const { client, received } = socketUpgrade(path, {
			[GATEWAY_PRINCIPAL_HEADER]: signed("GET", path),
		});
		const told = () =>
			serverFrames(received()).filter((frame) => frame.text.includes(WS_CHANNELS.providerChanged))
				.length;
		try {
			await until(() => received().length > 0, "the upgrade");
			await put([
				{
					id: "office-models",
					name: "Office models",
					kind: "openai-compatible",
					baseUrl: "http://127.0.0.1:24241/llm/office-models",
					apiKey: "trg_person-token",
					models: ["office-model"],
				},
			]);
			await until(() => told() === 1, "the page to be told of the new model");
			expect(await connected()).toContainEqual(
				expect.objectContaining({ id: shared, name: "Office models" }),
			);
			await put([]);
			await until(() => told() === 2, "the page to be told the model left");
			expect((await connected()).map((provider) => provider.id)).not.toContain(shared);
		} finally {
			client.destroy();
		}
	});
});
