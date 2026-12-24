import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GATEWAY_LLM_ROUTE, type GatewayProviderKind } from "@thinkrail/contracts";
import { createPeopleState } from "../people";
import { createModelProxy } from "./modelProxy";
import { GatewayStore } from "./store";

const root = mkdtempSync(join(tmpdir(), "trpi-model-proxy-"));
const calls: string[] = [];
const sentTypes: (string | null)[] = [];
const provider = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(req) {
		sentTypes.push(req.headers.get("content-type"), req.headers.get("content-encoding"));
		calls.push(`${req.method} ${new URL(req.url).pathname} ${await req.text()}`.trim());
		return Response.json({});
	},
});
const people = createPeopleState(join(root, "access"), { env: {} });
const store = new GatewayStore(root);
const proxy = createModelProxy({ store, people: () => people });
const token = store.tokenFor(people.store.ownerPerson().id) ?? "";

const share = (kind: GatewayProviderKind, models: string[]): string =>
	store.saveProvider({
		name: "Team",
		kind,
		baseUrl: `http://127.0.0.1:${provider.port}`,
		apiKey: "sk-admin",
		models,
	}).id;

async function call(
	id: string,
	path: string,
	body?: unknown,
	method = "POST",
	headers: Record<string, string> = {},
): Promise<number> {
	const url = new URL(`http://gateway.test${GATEWAY_LLM_ROUTE}${id}${path}`);
	const request = new Request(url, {
		method,
		headers: { ...headers, authorization: `Bearer ${token}` },
		...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
	});
	return (await proxy(request, url)).status;
}

beforeEach(() => {
	calls.length = 0;
	sentTypes.length = 0;
});
afterAll(() => {
	provider.stop(true);
	rmSync(root, { recursive: true, force: true });
});

test("a person runs the models the admin shared, and no other model reaches the provider", async () => {
	const chat = share("openai-compatible", ["small", "medium"]);
	expect(await call(chat, "/chat/completions", { model: "small", models: ["medium"] })).toBe(200);
	const claude = share("anthropic", ["claude-small"]);
	expect(await call(claude, "/v1/messages?beta=true", { model: "claude-small" })).toBe(200);
	expect(calls).toHaveLength(2);

	calls.length = 0;
	const refused: [string, string, unknown][] = [
		[chat, "/chat/completions", { model: "large" }],
		[chat, "/chat/completions", { model: ["small"] }],
		[chat, "/chat/completions", {}],
		[chat, "/chat/completions", { model: "small", models: ["small", "large"] }],
		[claude, "/v1/messages", { model: "claude-large" }],
		[claude, "/v1/messages", { model: "claude-small", fallbacks: [{ model: "claude-large" }] }],
		[claude, "/v1/messages", { model: "claude-small", tools: [{ model: "claude-large" }] }],
	];
	for (const [id, path, body] of refused) expect(await call(id, path, body)).toBe(403);
	expect(await call(chat, "/chat/completions", "not json")).toBe(400);
	expect(calls).toEqual([]);
});

test("a body that names two models sends on only the one that was checked", async () => {
	const chat = share("openai-compatible", ["small"]);
	expect(await call(chat, "/chat/completions", '{"model":"large","model":"small"}')).toBe(200);
	expect(calls).toEqual(['POST /chat/completions {"model":"small"}']);
});

test("a model field in another case is refused, and the body always goes out as plain JSON", async () => {
	const chat = share("openai-compatible", ["small"]);
	for (const body of [
		{ model: "small", Model: "large" },
		{ model: "small", MODELS: ["large"] },
		{ model: "small", tools: [{ Model: "large" }] },
	]) {
		expect(await call(chat, "/chat/completions", body)).toBe(400);
	}
	expect(calls).toEqual([]);
	const headers = {
		"content-type": "application/x-www-form-urlencoded",
		"content-encoding": "gzip",
	};
	expect(await call(chat, "/chat/completions", { model: "small" }, "POST", headers)).toBe(200);
	expect(sentTypes).toEqual(["application/json", null]);
});

test("the shared key is used for running models only, never for the rest of the account", async () => {
	const chat = share("openai-compatible", ["small"]);
	const claude = share("anthropic", []);
	const refused: [string, string, string][] = [
		[chat, "/files", "GET"],
		[chat, "/files/someone-elses", "DELETE"],
		[chat, "/chat/completions", "GET"],
		[chat, "/chat/completions/batches", "POST"],
		[claude, "/v1/messages/batches", "POST"],
		[claude, "/v1/files", "GET"],
		[claude, "", "POST"],
	];
	for (const [id, path, method] of refused) {
		const body = method === "POST" ? { model: "small" } : undefined;
		expect(await call(id, path, body, method)).toBe(404);
	}
	expect(calls).toEqual([]);
});

test("a provider shared with every built-in model runs any of them", async () => {
	expect(await call(share("anthropic", []), "/v1/messages", { model: "claude-any" })).toBe(200);
});
