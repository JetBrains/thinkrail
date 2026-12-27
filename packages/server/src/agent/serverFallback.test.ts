import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore, type Model } from "@earendil-works/pi-ai";
import { buildSessionContext, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { parse } from "jsonc-parser";
import {
	createSession,
	disableSessionServerFallback,
	disposeAllSessions,
	promptSession,
	setSessionManagerFactory,
	setSessionModel,
	setSessionThinkingLevel,
	toWireModel,
} from "./agentSessionManager";
import { setModelsFilePublisher } from "./modelsFile";
import { configurePiRuntime } from "./piRuntime";
import { declaresServerFallback, disableModelFallback } from "./serverFallback";

const ENV_KEYS = [
	"PI_CODING_AGENT_DIR",
	"THINKRAIL_DATA_DIR",
	"PI_OFFLINE",
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_OAUTH_TOKEN",
] as const;

let agentDir: string;
let dataDir: string;
let cwd: string;
let path: string;
let published: number;
let sessionManager: SessionManager | undefined;
const prior = new Map<string, string | undefined>();
const requests: { body: Record<string, unknown>; beta: string }[] = [];
let proxy: ReturnType<typeof Bun.serve>;

beforeAll(() => {
	proxy = Bun.serve({
		port: 0,
		async fetch(request) {
			requests.push({
				body: (await request.json()) as Record<string, unknown>,
				beta: request.headers.get("anthropic-beta") ?? "",
			});
			return Response.json(
				{
					type: "error",
					error: {
						type: "invalid_request_error",
						message: "Anthropic proxy does not support fallback field",
					},
				},
				{ status: 400 },
			);
		},
	});
});

afterAll(() => {
	proxy.stop(true);
});

beforeEach(() => {
	for (const key of ENV_KEYS) prior.set(key, process.env[key]);
	delete process.env.ANTHROPIC_API_KEY;
	delete process.env.ANTHROPIC_OAUTH_TOKEN;
	agentDir = mkdtempSync(join(tmpdir(), "thinkrail-fallback-agent-"));
	dataDir = mkdtempSync(join(tmpdir(), "thinkrail-fallback-data-"));
	cwd = mkdtempSync(join(tmpdir(), "thinkrail-fallback-cwd-"));
	path = join(agentDir, "models.json");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.THINKRAIL_DATA_DIR = dataDir;
	process.env.PI_OFFLINE = "1";
	published = 0;
	requests.length = 0;
	setModelsFilePublisher(() => {
		published++;
	});
	sessionManager = undefined;
	setSessionManagerFactory(() => {
		sessionManager = SessionManager.inMemory(cwd);
		return sessionManager;
	});
});

afterEach(() => {
	disposeAllSessions();
	configurePiRuntime(null);
	setModelsFilePublisher(null);
	setSessionManagerFactory((sessionCwd) => SessionManager.create(sessionCwd));
	for (const [key, value] of prior) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	for (const dir of [agentDir, dataDir, cwd]) rmSync(dir, { recursive: true, force: true });
});

async function anthropicRuntime(): Promise<ModelRuntime> {
	const credentials = new InMemoryCredentialStore();
	await credentials.modify("anthropic", async () => ({
		type: "api_key",
		key: "fixture-only-key",
	}));
	const runtime = await ModelRuntime.create({ credentials, allowModelNetwork: false });
	runtime.registerProvider("anthropic", { baseUrl: `http://127.0.0.1:${proxy.port}` });
	runtime.registerProvider("other", {
		api: "openai-responses",
		apiKey: "fixture-only-key",
		baseUrl: "http://fixture.invalid",
		models: [
			{
				id: "other-model",
				name: "Other",
				api: "openai-responses",
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 100_000,
				maxTokens: 4096,
			},
		],
	});
	await runtime.refresh({ allowNetwork: false });
	configurePiRuntime(runtime);
	return runtime;
}

function fallbackModel(runtime: ModelRuntime): Model<string> {
	const model = runtime.getModels("anthropic").find(declaresServerFallback);
	if (!model) throw new Error("pi ships no Anthropic model with server-side fallback");
	return model;
}

async function failedChat(model: Model<string>): Promise<string> {
	const { sessionId } = await createSession({ cwd, workspaceId: "ws", model: toWireModel(model) });
	await promptSession(sessionId, "host", "hello");
	return sessionId;
}

function sessionContext() {
	if (!sessionManager) throw new Error("No session created");
	return buildSessionContext(sessionManager.getEntries());
}

function config(): unknown {
	return parse(readFileSync(path, "utf8"), [], { allowTrailingComma: true });
}

const FABLE = { provider: "anthropic", id: "claude-fable-5-2" };

describe("disableModelFallback", () => {
	test("writes the model's compat override once, keeps comments, refreshes each runtime and notifies on change", async () => {
		writeFileSync(
			path,
			'{ // keep this note\n  "providers": {\n    "anthropic": { "baseUrl": "http://proxy.invalid" },\n  },\n}\n',
		);
		let refreshes = 0;
		const runtime = {
			refresh: async () => {
				refreshes++;
			},
		};
		await disableModelFallback(FABLE, [runtime, runtime]);
		expect(readFileSync(path, "utf8")).toContain("// keep this note");
		expect(config()).toEqual({
			providers: {
				anthropic: {
					baseUrl: "http://proxy.invalid",
					modelOverrides: { [FABLE.id]: { compat: { allowedFallbackModels: [] } } },
				},
			},
		});
		expect(refreshes).toBe(1);
		expect(published).toBe(1);
		await disableModelFallback(FABLE, [runtime]);
		expect(refreshes).toBe(2);
		expect(published).toBe(1);
	});

	test("refuses a models.json that isn't valid JSON and leaves it untouched", async () => {
		writeFileSync(path, "{ not json");
		await expect(disableModelFallback(FABLE, [])).rejects.toThrow("isn't valid JSON");
		expect(readFileSync(path, "utf8")).toBe("{ not json");
	});
});

describe("disableSessionServerFallback", () => {
	test("turns fallback off for the failed model only and updates the open chat's model", async () => {
		const runtime = await anthropicRuntime();
		const fable = fallbackModel(runtime);
		const sessionId = await failedChat(fable);

		const model = await disableSessionServerFallback(sessionId);

		expect(model).toMatchObject({ provider: "anthropic", id: fable.id });
		expect(config()).toEqual({
			providers: {
				anthropic: { modelOverrides: { [fable.id]: { compat: { allowedFallbackModels: [] } } } },
			},
		});
		const stillDeclaring = runtime.getModels("anthropic").filter(declaresServerFallback);
		expect(stillDeclaring.map((model) => model.id)).not.toContain(fable.id);
		expect(stillDeclaring.length).toBeGreaterThan(0);
		expect(published).toBe(1);
	});

	test("the open chat's next request carries neither fallbacks nor the fallback beta", async () => {
		const runtime = await anthropicRuntime();
		const sessionId = await failedChat(fallbackModel(runtime));
		expect(requests.at(-1)?.body).toHaveProperty("fallbacks");
		expect(requests.at(-1)?.beta).toContain("server-side-fallback");

		await disableSessionServerFallback(sessionId);
		await promptSession(sessionId, "host", "Try again.");

		expect(requests.at(-1)?.body).not.toHaveProperty("fallbacks");
		expect(requests.at(-1)?.beta).not.toContain("server-side-fallback");
	});

	test("repairs the model that failed, not the one the chat switched to afterwards", async () => {
		const runtime = await anthropicRuntime();
		const fable = fallbackModel(runtime);
		const sibling = runtime
			.getModels("anthropic")
			.find((model) => model.id !== fable.id && declaresServerFallback(model));
		if (!sibling) throw new Error("pi ships a single Anthropic model with fallback");
		const sessionId = await failedChat(fable);
		await setSessionModel(sessionId, toWireModel(sibling));

		const model = await disableSessionServerFallback(sessionId);

		expect(model).toMatchObject({ provider: "anthropic", id: sibling.id });
		expect(config()).toEqual({
			providers: {
				anthropic: { modelOverrides: { [fable.id]: { compat: { allowedFallbackModels: [] } } } },
			},
		});
		expect(sessionContext().model).toEqual({ provider: "anthropic", modelId: sibling.id });
		expect(runtime.getModel("anthropic", sibling.id)).toSatisfy(
			(model) => model !== undefined && declaresServerFallback(model),
		);
	});

	test("keeps a model the user switched to while the fix ran, on any provider", async () => {
		const runtime = await anthropicRuntime();
		const fable = fallbackModel(runtime);
		const sibling = runtime
			.getModels("anthropic")
			.find((model) => model.id !== fable.id && declaresServerFallback(model));
		const other = runtime.getModel("other", "other-model");
		if (!sibling || !other) throw new Error("Missing fixture model");
		for (const picked of [sibling, other]) {
			rmSync(path, { force: true });
			await runtime.refresh({ allowNetwork: false });
			const sessionId = await failedChat(fable);

			const pending = disableSessionServerFallback(sessionId);
			await setSessionModel(sessionId, toWireModel(picked));

			expect(await pending).toMatchObject({ provider: picked.provider, id: picked.id });
			expect(sessionContext().model).toEqual({ provider: picked.provider, modelId: picked.id });
		}
	});

	test("refuses when pi does not apply the override, so the retry cannot loop", async () => {
		writeFileSync(path, JSON.stringify({ providers: { broken: { models: "not-a-list" } } }));
		const runtime = await anthropicRuntime();
		const sessionId = await failedChat(fallbackModel(runtime));

		await expect(disableSessionServerFallback(sessionId)).rejects.toMatchObject({
			code: "SERVER_FALLBACK_STILL_ON",
		});
	});

	test("a model picked while the repair's model switch awaits auth wins", async () => {
		const runtime = await anthropicRuntime();
		const other = runtime.getModel("other", "other-model");
		if (!other) throw new Error("Missing fixture model");
		const sessionId = await failedChat(fallbackModel(runtime));
		const checkAuth = runtime.checkAuth.bind(runtime);
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let reached = () => {};
		const authAsked = new Promise<void>((resolve) => {
			reached = resolve;
		});
		runtime.checkAuth = async (provider: string) => {
			if (provider === "anthropic") {
				reached();
				await held;
			}
			return checkAuth(provider);
		};

		const repair = disableSessionServerFallback(sessionId);
		await authAsked;
		const pick = setSessionModel(sessionId, toWireModel(other));
		release();
		await repair;
		await pick;

		expect(sessionContext().model).toEqual({ provider: "other", modelId: "other-model" });
	});

	test("the repair keeps the chat's effort instead of re-applying the default", async () => {
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ defaultThinkingLevel: "high" }),
		);
		const runtime = await anthropicRuntime();
		const fable = fallbackModel(runtime);
		const { sessionId } = await createSession({
			cwd,
			workspaceId: "ws",
			model: toWireModel(fable),
		});
		setSessionThinkingLevel(sessionId, "low");
		await promptSession(sessionId, "host", "hello");
		expect(sessionContext().thinkingLevel).toBe("low");

		await disableSessionServerFallback(sessionId);

		expect(sessionContext().thinkingLevel).toBe("low");
	});

	test("refuses without touching models.json when the failed model sends no fallbacks", async () => {
		const runtime = await anthropicRuntime();
		const plain = runtime.getModels("anthropic").find((model) => !declaresServerFallback(model));
		if (!plain) throw new Error("pi ships no Anthropic model without fallbacks");
		const sessionId = await failedChat(plain);

		await expect(disableSessionServerFallback(sessionId)).rejects.toMatchObject({
			code: "SERVER_FALLBACK_NOT_USED",
		});
		expect(() => readFileSync(path, "utf8")).toThrow();
	});

	test("refuses without touching models.json when the chat has no failed request", async () => {
		const runtime = await anthropicRuntime();
		const { sessionId } = await createSession({
			cwd,
			workspaceId: "ws",
			model: toWireModel(fallbackModel(runtime)),
		});

		await expect(disableSessionServerFallback(sessionId)).rejects.toMatchObject({
			code: "SERVER_FALLBACK_NOT_USED",
		});
		expect(() => readFileSync(path, "utf8")).toThrow();
	});

	test("replaces a hand-written override that re-enables fallbacks for the failed model", async () => {
		const id = fallbackModel(await anthropicRuntime()).id;
		writeFileSync(
			path,
			JSON.stringify({
				providers: {
					anthropic: {
						modelOverrides: {
							[id]: {
								compat: {
									allowedFallbackModels: [{ provider: "anthropic", model: "claude-opus-5" }],
								},
							},
						},
					},
				},
			}),
		);
		const runtime = await anthropicRuntime();
		const sessionId = await failedChat(fallbackModel(runtime));

		await disableSessionServerFallback(sessionId);

		expect(config()).toEqual({
			providers: {
				anthropic: { modelOverrides: { [id]: { compat: { allowedFallbackModels: [] } } } },
			},
		});
		expect(runtime.getModels("anthropic").find((model) => model.id === id)).toSatisfy(
			(model) => model !== undefined && !declaresServerFallback(model),
		);
	});
});
