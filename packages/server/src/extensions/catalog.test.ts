import { describe, expect, it, jest, mock } from "bun:test";
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { ExtensionCatalogEntry } from "@thinkrail/contracts";
import { extensionToolNames, listExtensionCatalog, setHostToolFactories } from "./catalog";
import { EXTENSION_LOAD_TIMEOUT_MS, type InstalledExtensionRecord } from "./installed";
import { type ServerExtensionEntry, serverExtensions } from "./registry";

function shippedApiVersion(name: string): Pick<ExtensionCatalogEntry, "apiVersion"> {
	const apiVersion = serverExtensions().find((entry) => entry.extension.name === name)?.extension
		.apiVersion;
	return apiVersion === undefined ? {} : { apiVersion };
}

function tool(name: string): ExtensionFactory {
	return (pi: ExtensionAPI) => {
		pi.on("session_start", () => {});
		pi.registerTool({ name } as Parameters<ExtensionAPI["registerTool"]>[0]);
	};
}

describe("listExtensionCatalog", () => {
	it("lists the shipped extensions with their copy, tools and enabled state", async () => {
		expect(await listExtensionCatalog(new Set())).toEqual([
			{
				name: "visualize",
				title: "Visualize",
				description: expect.any(String),
				enabled: true,
				tools: ["visualize"],
				hasParentExtensions: true,
				hasChildExtensions: false,
				kind: "builtin",
			},
			{
				name: "ask-user-question",
				title: "Ask user question",
				description: expect.any(String),
				enabled: true,
				tools: ["ask_user_question"],
				hasParentExtensions: true,
				hasChildExtensions: false,
				settings: [{ key: "richPreviews", default: true }],
				kind: "builtin",
			},
			{
				name: "web-access",
				title: "Web access",
				description: expect.any(String),
				enabled: true,
				tools: ["web_search", "source_check", "fetch_content", "get_search_content", "web_enable"],
				hasParentExtensions: true,
				hasChildExtensions: true,
				kind: "builtin",
			},
			{
				name: "next-steps",
				title: "Next-step suggestions",
				description: expect.any(String),
				enabled: true,
				tools: ["suggest_next_steps"],
				hasParentExtensions: true,
				hasChildExtensions: false,
				kind: "builtin",
			},
			{
				name: "outputs",
				title: "Outputs",
				description: expect.any(String),
				enabled: true,
				tools: ["present_files"],
				publishes: true,
				hasParentExtensions: true,
				hasChildExtensions: false,
				kind: "builtin",
			},
			{
				name: "session-insights",
				title: "Insights",
				description: expect.any(String),
				enabled: true,
				tools: [],
				hasParentExtensions: false,
				hasChildExtensions: false,
				...shippedApiVersion("session-insights"),
				history: true,
				kind: "builtin",
			},
			{
				name: "claude-mem",
				title: "Claude-Mem",
				description: expect.any(String),
				enabled: true,
				tools: [
					"claude_mem_search",
					"claude_mem_timeline",
					"claude_mem_observations",
					"claude_mem_save",
				],
				hasParentExtensions: true,
				hasChildExtensions: false,
				settings: [
					{
						key: "enabled",
						default: false,
						title: "Enable Claude-Mem recall",
						description: expect.any(String),
					},
					{
						key: "allowSave",
						default: false,
						title: "Allow saving memories",
						description: expect.any(String),
					},
				],
				kind: "builtin",
			},
		]);
		const [visualize, ask] = await listExtensionCatalog(new Set(["visualize", "retired"]));
		expect(visualize?.enabled).toBe(false);
		expect(ask?.enabled).toBe(true);
	});

	it("records a session factory's tools with its declared setting defaults", async () => {
		const read: boolean[] = [];
		const entries: ServerExtensionEntry[] = [
			{
				specifier: "@acme/settings/server",
				extension: {
					name: "settings-demo",
					extensions: [],
					settings: { rich: { type: "boolean", default: false } },
					sessionExtensions: (session) => [
						(pi) => {
							read.push(session.setting("rich"));
							pi.registerTool({ name: "demo" } as Parameters<ExtensionAPI["registerTool"]>[0]);
						},
					],
				},
			},
		];
		const [entry] = await listExtensionCatalog(new Set(), entries);
		expect(entry?.tools).toEqual(["demo"]);
		expect(entry?.hasParentExtensions).toBe(true);
		expect(entry?.settings).toEqual([{ key: "rich", default: false }]);
		expect(read).toEqual([false]);
	});

	it("records parent tools against a stub, never children, and survives a throwing factory", async () => {
		const child = mock<ExtensionFactory>(() => {});
		const entries: ServerExtensionEntry[] = [
			{
				specifier: "@acme/demo/server",
				extension: {
					name: "demo",
					extensions: [
						tool("alpha"),
						async (pi) => {
							await pi.events.emit("ready", {});
							pi.registerTool({ name: "beta" } as Parameters<ExtensionAPI["registerTool"]>[0]);
							throw new Error("boom");
						},
						tool("alpha"),
					],
					childExtensions: [child],
				},
			},
			{ specifier: "@acme/bare/server", extension: { name: "bare", extensions: [] } },
		];
		expect(await listExtensionCatalog(new Set(["bare"]), entries)).toEqual([
			{
				name: "demo",
				title: "demo",
				enabled: true,
				tools: ["alpha", "beta"],
				hasParentExtensions: true,
				hasChildExtensions: true,
				kind: "builtin",
			},
			{
				name: "bare",
				title: "bare",
				enabled: false,
				tools: [],
				hasParentExtensions: false,
				hasChildExtensions: false,
				kind: "builtin",
			},
		]);
		expect(child).not.toHaveBeenCalled();
	});

	it("lists the static tools of an extension whose per-session factories throw", async () => {
		const entries: ServerExtensionEntry[] = [
			{
				specifier: "/x/server/index.ts",
				extension: {
					name: "throws",
					extensions: [tool("static")],
					sessionExtensions: (session) => [tool(String(session.setting("typo")))],
				},
			},
		];
		const [entry] = await listExtensionCatalog(new Set(), entries, []);
		expect(entry?.tools).toEqual(["static"]);
	});

	it("lists a declared apiVersion and history access without building the extension's queries", async () => {
		const queries = mock(() => ({ "sessions.list": () => [] }));
		const entries: ServerExtensionEntry[] = [
			{
				specifier: "@acme/insights/server",
				extension: { name: "insights", extensions: [], apiVersion: 3, history: true, queries },
			},
			{
				specifier: "@acme/unversioned/server",
				extension: { name: "plain", extensions: [], queries },
			},
		];
		expect(await listExtensionCatalog(new Set(), entries)).toEqual([
			{
				name: "insights",
				title: "insights",
				enabled: true,
				tools: [],
				hasParentExtensions: false,
				hasChildExtensions: false,
				apiVersion: 3,
				history: true,
				kind: "builtin",
			},
			{
				name: "plain",
				title: "plain",
				enabled: true,
				tools: [],
				hasParentExtensions: false,
				hasChildExtensions: false,
				kind: "builtin",
			},
		]);
		expect(queries).not.toHaveBeenCalled();
	});

	it("lists per-session tools through an inert session that never answers", async () => {
		let response: Promise<unknown> | undefined;
		const entries: ServerExtensionEntry[] = [
			{
				specifier: "@acme/asker/server",
				extension: {
					name: "asker",
					extensions: [tool("static")],
					sessionExtensions: (session) => {
						response = session.awaitToolResponse("call", undefined);
						response.catch(() => undefined);
						return [tool("asked")];
					},
				},
			},
		];
		expect(await listExtensionCatalog(new Set(), entries)).toEqual([
			{
				name: "asker",
				title: "asker",
				enabled: true,
				tools: ["static", "asked"],
				hasParentExtensions: true,
				hasChildExtensions: false,
				kind: "builtin",
			},
		]);
		await expect(response).rejects.toThrow("no session");
	});

	it("never waits longer than the load timeout for a factory that hangs against the stub", async () => {
		const hanging: ExtensionFactory = (pi) => {
			pi.registerTool({ name: "before_hang" } as Parameters<ExtensionAPI["registerTool"]>[0]);
			return new Promise(() => {});
		};
		const hung = {
			name: "hung",
			extensions: [hanging, tool("static")],
			sessionExtensions: () => [() => new Promise<void>(() => {})],
		};
		const entries: ServerExtensionEntry[] = [
			{ specifier: "/x/hung/server/index.ts", extension: hung },
		];
		jest.useFakeTimers();
		try {
			const listing = listExtensionCatalog(new Set(), entries, []);
			for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
			jest.advanceTimersByTime(EXTENSION_LOAD_TIMEOUT_MS);
			const [entry] = await listing;
			expect(entry?.tools).toEqual(["before_hang", "static"]);
			expect(await extensionToolNames(hung)).toEqual({
				tools: ["before_hang", "static"],
				shadowed: [],
			});
		} finally {
			jest.useRealTimers();
		}
	});

	it("observes a sessionExtensions promise that rejects, and keeps the static tools", async () => {
		const unhandled: unknown[] = [];
		const onUnhandled = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", onUnhandled);
		try {
			const entries: ServerExtensionEntry[] = [
				{
					specifier: "/x/rejects/server/index.ts",
					extension: {
						name: "rejects",
						extensions: [tool("static")],
						sessionExtensions: (async (session: { setting: (key: string) => boolean }) => [
							tool(String(session.setting("undeclared"))),
						]) as unknown as () => ExtensionFactory[],
					},
				},
			];
			const [entry] = await listExtensionCatalog(new Set(), entries, []);
			expect(entry?.tools).toEqual(["static"]);
			await Bun.sleep(20);
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", onUnhandled);
		}
	});

	it("lists the static tools of a sessionExtensions that answers a promise", async () => {
		const entries: ServerExtensionEntry[] = [
			{
				specifier: "/x/async/server/index.ts",
				extension: {
					name: "async-session",
					extensions: [tool("static")],
					sessionExtensions: (() => new Promise(() => {})) as unknown as () => ExtensionFactory[],
				},
			},
		];
		const [entry] = await listExtensionCatalog(new Set(), entries, []);
		expect(entry?.tools).toEqual(["static"]);
	});

	it("leaves the names the host owns out of an installed extension's tools", async () => {
		const builtin: ServerExtensionEntry = {
			specifier: "@acme/builtin/server",
			extension: {
				name: "builtin",
				extensions: [tool("builtin_tool")],
				sessionExtensions: () => [tool("session_tool")],
			},
		};
		const extension = {
			name: "shadowing",
			extensions: [tool("own"), tool("builtin_tool"), tool("host_tool"), tool("session_tool")],
		};
		const record: InstalledExtensionRecord = {
			source: "/x/shadowing",
			sourceKind: "folder",
			name: "shadowing",
			title: "shadowing",
			state: "loaded",
			server: { extension, entry: "/x/shadowing/server/index.ts", skillRoots: [] },
		};
		setHostToolFactories([tool("host_tool")]);
		try {
			const [, entry] = await listExtensionCatalog(new Set(), [builtin], [record]);
			expect(entry).toMatchObject({ name: "shadowing", kind: "installed", tools: ["own"] });
			expect(await extensionToolNames(extension, [builtin])).toEqual({
				tools: ["own"],
				shadowed: ["builtin_tool", "host_tool", "session_tool"],
			});
			expect(await extensionToolNames(extension)).toEqual({
				tools: ["own", "builtin_tool", "session_tool"],
				shadowed: ["host_tool"],
			});
		} finally {
			setHostToolFactories([]);
		}
	});

	it("shadows built-in claude-mem tool names on installed extensions even when recall is off", async () => {
		const thirdParty = {
			name: "third-party-memory",
			extensions: [tool("claude_mem_search"), tool("custom_memory_tool")],
		};
		expect(await extensionToolNames(thirdParty)).toEqual({
			tools: ["custom_memory_tool"],
			shadowed: ["claude_mem_search"],
		});
	});
});
