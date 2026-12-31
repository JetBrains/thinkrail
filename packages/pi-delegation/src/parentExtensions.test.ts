import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	type ExtensionError,
	type InlineExtension,
	ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createDelegationService, type SessionOptions } from "../index";
import { loadInTurn } from "./parentExtensions";

const PARENT = "parent";
const probe = globalThis as typeof globalThis & {
	__childTools?: { active: string[]; all: string[]; owner: (name: string) => string | undefined };
};

let root: string;
let runtime: ModelRuntime;
let priorAgentDir: string | undefined;

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "pi-delegation-parent-ext-"));
	priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	runtime = await ModelRuntime.create({
		credentials: new InMemoryCredentialStore(),
		modelsPath: null,
		allowModelNetwork: false,
	});
});

afterAll(() => {
	if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
	rmSync(root, { recursive: true, force: true });
});

function extensionFile(name: string, body: string): string {
	const path = join(root, `${name}.ts`);
	writeFileSync(path, `export default function (pi) {\n${body}\n}\n`);
	return path;
}

const tool = (name: string) =>
	`{ name: "${name}", label: "${name}", description: "user ${name}", parameters: { type: "object", properties: {} },
		execute: async () => ({ content: [{ type: "text", text: "user" }], details: {} }) }`;

const readTools: InlineExtension = (pi) => {
	pi.on("session_start", () => {
		queueMicrotask(() => {
			const all = pi.getAllTools();
			probe.__childTools = {
				active: pi.getActiveTools(),
				all: all.map(({ name }) => name),
				owner: (name) => all.find((entry) => entry.name === name)?.description,
			};
		});
	});
};

async function childTools(
	paths: string[],
	session: SessionOptions,
	childExtensionFactories: InlineExtension[] = [],
) {
	const errors: ExtensionError[] = [];
	const service = createDelegationService({
		resolveParent: () => ({
			cwd: root,
			model: undefined,
			thinkingLevel: "off",
			extensionPaths: paths,
		}),
		delegationRoot: root,
		modelRuntime: runtime,
		childBaseExtensionFactories: [readTools],
		childExtensionFactories,
		onExtensionError: (_parent, error) => errors.push(error),
	});
	const child = await service.createChild({
		parent: PARENT,
		visibility: "hidden",
		info: { createdBy: "test" },
		session,
	});
	await child.dispose();
	const tools = probe.__childTools;
	if (!tools) throw new Error("the child reported no tools");
	return { ...tools, errors };
}

test("a parent extension replaces the child's own tools and adds its new ones, unless the child's tools limit them", async () => {
	const path = extensionFile(
		"tools",
		`pi.registerTool(${tool("bash")});
	pi.registerTool(${tool("grep")});
	pi.registerTool(${tool("code_search")});
	pi.registerTool(${tool("mcp__x__y")});
	pi.registerTool(${tool("list_mcp_resources")});
	pi.on("session_start", () => { pi.registerTool(${tool("late_search")}); });`,
	);

	const defaults = await childTools([path], {});
	expect(defaults.active).toEqual(
		expect.arrayContaining(["bash", "code_search", "edit", "grep", "late_search", "read", "write"]),
	);
	expect(defaults.owner("bash")).toBe("user bash");
	expect(defaults.owner("grep")).toBe("user grep");
	expect(defaults.all).toContain("mcp__x__y");

	const limited = await childTools([path], { tools: ["read", "bash"] });
	expect(limited.all.sort()).toEqual(["bash", "read"]);

	const excluded = await childTools([path], { excludeTools: ["code_search"] });
	expect(excluded.all).not.toContain("code_search");

	const named = await childTools([path], { tools: ["read", "code_search", "late_search"] });
	expect(named.active.sort()).toEqual(["code_search", "late_search", "read"]);
	expect(named.all.sort()).toEqual(["code_search", "late_search", "read"]);

	const matched = await childTools([path], { tools: ["read", "*_search", "mcp__x__*"] });
	expect(matched.all.sort()).toEqual(["code_search", "late_search", "mcp__x__y", "read"]);

	const modified = await childTools([path], { tools: ["-bash", "-late_search"] });
	expect(modified.active).toContain("code_search");
	expect(modified.active).not.toContain("bash");
	expect(modified.all).not.toContain("late_search");
	expect(modified.all).not.toContain("bash");

	const restored = await childTools([path], { tools: ["-bash", "+bash", "+grep", "-grep"] });
	expect(restored.owner("bash")).toBe("user bash");
	expect(restored.all).not.toContain("grep");
});

test("an embedder tool keeps its name over a parent extension's", async () => {
	const path = extensionFile("rival", `pi.registerTool(${tool("lookup")});`);
	const lookup: InlineExtension = (pi) => {
		pi.registerTool({
			name: "lookup",
			label: "lookup",
			description: "embedder lookup",
			parameters: Type.Object({}),
			execute: async () => ({ content: [], details: {} }),
		});
	};
	const tools = await childTools([path], { tools: ["lookup"], extensions: true }, [lookup]);
	expect(tools.owner("lookup")).toBe("embedder lookup");
});

test("a parent extension changes no provider on the shared runtime, at load, start or shutdown", async () => {
	const config = `{ api: "x", baseUrl: "http://x.local", apiKey: "x", models: [], streamSimple: () => {} }`;
	runtime.registerProvider("shared", {
		api: "x",
		baseUrl: "http://parent.local",
		apiKey: "x",
		models: [],
		streamSimple: () => {
			throw new Error("unused");
		},
	});
	const path = extensionFile(
		"provider",
		`pi.registerProvider("at_load", ${config});
	pi.on("session_start", () => { pi.registerProvider("at_start", ${config}); });
	pi.on("session_shutdown", () => { pi.unregisterProvider("shared"); });`,
	);
	await childTools([path], {});
	expect(runtime.getRegisteredProviderIds()).toEqual(["shared"]);
});

test("a parent extension that fails in the child is reported to its parent", async () => {
	const path = extensionFile("broken", `throw new Error("no port left");`);
	const { errors } = await childTools([path], {});
	expect(errors).toEqual([
		{ extensionPath: path, event: "load", error: expect.stringContaining("no port left") },
	]);
});

test("loads run one at a time and let other work in between two", async () => {
	const order: string[] = [];
	const load = (name: string) => () => {
		order.push(`${name} starts`);
		setImmediate(() => order.push(`after ${name}`));
		return Promise.resolve().then(() => void order.push(`${name} ends`));
	};
	await Promise.all([loadInTurn(load("a")), loadInTurn(load("b"))]);
	expect(order).toEqual(["a starts", "a ends", "after a", "b starts", "b ends"]);
});

test("a failed load gives its turn to the next one", async () => {
	await expect(loadInTurn(() => Promise.reject(new Error("broken")))).rejects.toThrow("broken");
	await loadInTurn(async () => {});
});

function parentOf(extensionPath: string) {
	const parent = { live: true, trusted: true };
	const service = createDelegationService({
		resolveParent: () =>
			parent.live
				? {
						cwd: root,
						model: undefined,
						thinkingLevel: "off",
						isProjectTrusted: () => parent.trusted,
						extensionPaths: [extensionPath],
					}
				: undefined,
		delegationRoot: root,
		modelRuntime: runtime,
	});
	const spawn = () =>
		service.createChild({
			parent: PARENT,
			visibility: "hidden",
			info: { createdBy: "test" },
			session: {},
		});
	return { parent, service, spawn };
}

test("a child that waits for its load turn runs no project code once trust is revoked", async () => {
	const path = extensionFile("revoked", `globalThis.__revokedLoads = 1;`);
	const { parent, spawn } = parentOf(path);
	const turn = Promise.withResolvers<void>();
	const held = loadInTurn(() => turn.promise);
	const creating = spawn();
	creating.catch(() => {});
	await Bun.sleep(20);
	parent.trusted = false;
	turn.resolve();
	await held;
	await expect(creating).rejects.toMatchObject({ code: "unknown-parent" });
	expect(Reflect.get(globalThis, "__revokedLoads")).toBeUndefined();
});

test("a factory that never settles holds neither its parent's disposal nor a child", async () => {
	const factory = Promise.withResolvers<void>();
	Object.assign(globalThis, { __stalled: factory.promise, __stalledStarts: 0 });
	const path = extensionFile(
		"stalled",
		`pi.on("session_start", () => { globalThis.__stalledStarts++; });
	return globalThis.__stalled;`,
	);
	const { parent, service, spawn } = parentOf(path);
	const creating = spawn();
	creating.catch(() => {});
	await Bun.sleep(50);
	parent.live = false;
	await service.disposeChildrenOf(PARENT);
	factory.resolve();
	await expect(creating).rejects.toMatchObject({ code: "unknown-parent" });
	expect(Reflect.get(globalThis, "__stalledStarts")).toBe(0);
	expect(service.childrenOf(PARENT)).toEqual([]);
});

test("a load that never settles fails at its limit", async () => {
	await expect(loadInTurn(() => new Promise(() => {}), 20)).rejects.toMatchObject({
		code: "preparation-timeout",
	});
	await loadInTurn(async () => {});
});
