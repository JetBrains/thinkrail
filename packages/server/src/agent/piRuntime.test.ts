import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import fs, {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	InMemoryCredentialStore,
	type ModelsRefreshOptions,
	type ModelsRefreshResult,
} from "@earendil-works/pi-ai";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import {
	EXTENSION_LOAD_TIMEOUT_MS,
	InstalledExtensions,
	installedExtensions,
	startInstalledExtensions,
} from "../extensions";
import { observeLoggedErrors } from "../log";
import {
	buildResourceLoader,
	installedExtensionHalves,
	setDisabledExtensionsResolver,
} from "./extensions";
import { packageSourceIdentity, setDisabledPackagesResolver } from "./packages";
import {
	fixtureProviderExtensionRuns,
	fixtureProviderExtensionSource,
	writeFixturePiPackage,
} from "./packages/testFixtures";
import {
	activatePiRuntimeGeneration,
	type CatalogRefreshRuntime,
	configureInstalledExtensionHalves,
	configurePiRuntime,
	configurePiRuntimeGenerationInitializer,
	configurePiRuntimeSessionExtensionExclusions,
	getPiRuntime,
	getPiRuntimeGeneration,
	piLoginOptions,
	preparePiRuntimeGeneration,
	refreshCatalogs,
	refreshCatalogsDetached,
	refreshInstalledExtensionProviders,
	resetInstalledExtensionHalves,
	setInstalledProviderPublisher,
	settlePiCredentialWrites,
} from "./piRuntime";

let priorOffline: string | undefined;
beforeEach(() => {
	priorOffline = process.env.PI_OFFLINE;
	delete process.env.PI_OFFLINE;
});
afterEach(() => {
	configureInstalledExtensionHalves();
	setInstalledProviderPublisher(null);
	if (priorOffline === undefined) delete process.env.PI_OFFLINE;
	else process.env.PI_OFFLINE = priorOffline;
});

async function isolatedRuntime() {
	const agentDir = mkdtempSync(join(tmpdir(), "trpi-runtime-"));
	const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	configurePiRuntime(null);
	try {
		return { runtime: await getPiRuntime(), agentDir };
	} finally {
		if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
	}
}

function cleanup(agentDir: string): void {
	configurePiRuntime(null);
	rmSync(agentDir, { recursive: true, force: true });
}

test("a session loader excludes an opaque generation artifact but preserves other discovered extensions", async () => {
	const root = mkdtempSync(join(tmpdir(), "trpi-session-extension-filter-"));
	const agentDir = join(root, "agent");
	const extensionsDir = join(agentDir, "extensions");
	const centralPath = join(extensionsDir, "jetbrains-central.ts");
	const siblingPath = join(extensionsDir, "sibling.ts");
	const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	const counters = globalThis as typeof globalThis & {
		__thinkrailExcludedExtensionLoads?: number;
		__thinkrailSiblingExtensionLoads?: number;
	};
	mkdirSync(extensionsDir, { recursive: true });
	writeFileSync(
		centralPath,
		"export default function excluded() { globalThis.__thinkrailExcludedExtensionLoads = (globalThis.__thinkrailExcludedExtensionLoads ?? 0) + 1; }\n",
	);
	writeFileSync(
		siblingPath,
		"export default function sibling() { globalThis.__thinkrailSiblingExtensionLoads = (globalThis.__thinkrailSiblingExtensionLoads ?? 0) + 1; }\n",
	);
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		await buildResourceLoader(
			root,
			SettingsManager.create(root, agentDir, { projectTrusted: true }),
			() => ({
				trusted: true,
				piResourceTrusted: true,
				acknowledged: [],
				disabled: [],
				disabledGroups: [],
				enabledGroups: [],
				otherAgentSkills: true,
				overrides: {},
			}),
			[centralPath],
		);
		expect(counters.__thinkrailExcludedExtensionLoads).toBeUndefined();
		expect(counters.__thinkrailSiblingExtensionLoads).toBe(1);
	} finally {
		delete counters.__thinkrailExcludedExtensionLoads;
		delete counters.__thinkrailSiblingExtensionLoads;
		if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
		rmSync(root, { recursive: true, force: true });
	}
});

test("an excluding session loader re-resolves its extension set on every reload and honours -builtin:* settings", async () => {
	const root = mkdtempSync(join(tmpdir(), "trpi-session-extension-reload-"));
	const agentDir = join(root, "agent");
	const extensionsDir = join(agentDir, "extensions");
	const centralPath = join(extensionsDir, "jetbrains-central.ts");
	const latePath = join(extensionsDir, "late.ts");
	const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	const counters = globalThis as typeof globalThis & {
		__thinkrailExcludedExtensionLoads?: number;
		__thinkrailLateExtensionLoads?: number;
	};
	mkdirSync(extensionsDir, { recursive: true });
	writeFileSync(
		centralPath,
		"export default function excluded() { globalThis.__thinkrailExcludedExtensionLoads = (globalThis.__thinkrailExcludedExtensionLoads ?? 0) + 1; }\n",
	);
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({ extensions: ["-builtin:probe"] }),
	);
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let probeLoads = 0;
	try {
		const loader = await buildResourceLoader(
			root,
			SettingsManager.create(root, agentDir, { projectTrusted: true }),
			() => ({
				trusted: true,
				piResourceTrusted: true,
				acknowledged: [],
				disabled: [],
				disabledGroups: [],
				enabledGroups: [],
				otherAgentSkills: true,
				overrides: {},
			}),
			[centralPath],
			[
				{
					name: "probe",
					builtin: true,
					factory: () => {
						probeLoads += 1;
					},
				},
			],
		);
		expect(probeLoads).toBe(0);
		expect(counters.__thinkrailLateExtensionLoads).toBeUndefined();

		writeFileSync(
			latePath,
			"export default function late() { globalThis.__thinkrailLateExtensionLoads = (globalThis.__thinkrailLateExtensionLoads ?? 0) + 1; }\n",
		);
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ extensions: [] }));
		await loader.reload();
		expect(counters.__thinkrailLateExtensionLoads).toBe(1);
		expect(probeLoads).toBe(1);
		expect(counters.__thinkrailExcludedExtensionLoads).toBeUndefined();
	} finally {
		delete counters.__thinkrailExcludedExtensionLoads;
		delete counters.__thinkrailLateExtensionLoads;
		if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
		rmSync(root, { recursive: true, force: true });
	}
});

test("the process-local initializer applies to every fresh runtime generation", async () => {
	const agentDir = mkdtempSync(join(tmpdir(), "trpi-generation-initializer-"));
	const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	configurePiRuntime(null);
	let calls = 0;
	configurePiRuntimeGenerationInitializer((runtime) => {
		calls += 1;
		runtime.registerProvider("generation-initializer-probe", { name: "Generation initializer" });
	});
	try {
		const first = await preparePiRuntimeGeneration([]);
		const second = await preparePiRuntimeGeneration([]);
		expect(first.outcome).toBe("prepared");
		expect(second.outcome).toBe("prepared");
		if (first.outcome !== "prepared" || second.outcome !== "prepared") return;
		expect(first.generation.runtime.getRegisteredProviderIds()).toContain(
			"generation-initializer-probe",
		);
		expect(first.generation.providerStatusIds).toContain("generation-initializer-probe");
		expect(first.generation.opaqueProviderIds.size).toBe(0);
		expect(second.generation.runtime.getRegisteredProviderIds()).toContain(
			"generation-initializer-probe",
		);
		expect(second.generation.providerStatusIds).toContain("generation-initializer-probe");
		expect(calls).toBe(2);
	} finally {
		configurePiRuntime(null);
		configurePiRuntimeGenerationInitializer();
		if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
		rmSync(agentDir, { recursive: true, force: true });
	}
});

test("candidate generation reloads an opaque extension replaced at the same path", async () => {
	const root = mkdtempSync(join(tmpdir(), "trpi-extension-generation-"));
	const agentDir = join(root, "agent");
	const extensionPath = join(root, "opaque-extension.ts");
	const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	mkdirSync(agentDir, { recursive: true });
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		writeFileSync(
			extensionPath,
			'export default function syntheticExtension(pi) { pi.registerProvider("opaque-probe", { name: "Opaque" }); }\n',
		);
		const initial = await preparePiRuntimeGeneration([extensionPath]);
		expect(initial.outcome).toBe("prepared");
		if (initial.outcome !== "prepared") return;
		expect(initial.generation.runtime.getRegisteredProviderIds()).toContain("opaque-probe");
		expect(initial.generation.providerStatusIds).not.toContain("opaque-probe");
		expect([...initial.generation.opaqueProviderIds]).toEqual(["opaque-probe"]);
		initial.generation.runtime.registerProvider("later-provider", { name: "Later" });
		expect(initial.generation.opaqueProviderIds.has("later-provider")).toBe(false);
		writeFileSync(extensionPath, 'throw new Error("private replacement diagnostic");\n');
		expect(await preparePiRuntimeGeneration([extensionPath])).toEqual({
			outcome: "failed",
			reason: "candidate-failed",
		});
	} finally {
		configurePiRuntime(null);
		if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
		rmSync(root, { recursive: true, force: true });
	}
});

async function inAgentDir(
	run: (dirs: { root: string; agentDir: string; extensionsDir: string }) => Promise<void>,
): Promise<void> {
	const root = mkdtempSync(join(tmpdir(), "trpi-user-extensions-"));
	const agentDir = join(root, "agent");
	const extensionsDir = join(agentDir, "extensions");
	const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	mkdirSync(extensionsDir, { recursive: true });
	process.env.PI_CODING_AGENT_DIR = agentDir;
	configurePiRuntime(null);
	try {
		await run({ root, agentDir, extensionsDir });
	} finally {
		configurePiRuntime(null);
		setDisabledPackagesResolver(null);
		if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
		rmSync(root, { recursive: true, force: true });
	}
}

async function preparedGeneration(paths: readonly string[] = []) {
	const prepared = await preparePiRuntimeGeneration(paths);
	if (prepared.outcome !== "prepared") throw new Error("generation was not prepared");
	return prepared.generation;
}

/** A user extension that registers a native provider, for pi's ordinary-before-native precedence. */
function nativeProviderExtensionSource(providerId: string): string {
	const model = {
		id: `${providerId}-model`,
		name: `${providerId} model`,
		provider: providerId,
		api: "openai-completions",
		baseUrl: `https://${providerId}.invalid/v1`,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 8192,
		maxTokens: 1024,
	};
	return [
		"export default function (pi) {",
		"  pi.registerProvider({",
		`    id: ${JSON.stringify(providerId)},`,
		`    name: ${JSON.stringify(`${providerId} name`)},`,
		`    baseUrl: ${JSON.stringify(`https://${providerId}.invalid/v1`)},`,
		`    auth: { apiKey: { name: ${JSON.stringify(`${providerId} key`)}, resolve: async () => ({ auth: { apiKey: "fixture-key" }, source: "fixture" }) } },`,
		`    getModels: () => [${JSON.stringify(model)}],`,
		'    stream: () => { throw new Error("fixture providers never stream"); },',
		'    streamSimple: () => { throw new Error("fixture providers never stream"); },',
		"  });",
		"}",
		"",
	].join("\n");
}

/** A user extension that registers an ordinary named provider, for cross-source cancellation. */
function namedProviderExtensionSource(providerId: string): string {
	const config = {
		name: `${providerId} name`,
		api: "openai-completions",
		baseUrl: `https://${providerId}.invalid/v1`,
		apiKey: "fixture-key",
		models: [
			{
				id: `${providerId}-model`,
				name: `${providerId} model`,
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 8192,
				maxTokens: 1024,
			},
		],
	};
	return [
		"export default function (pi) {",
		`  pi.registerProvider(${JSON.stringify(providerId)}, ${JSON.stringify(config)});`,
		"}",
		"",
	].join("\n");
}

const installedHalfHooks = globalThis as typeof globalThis & {
	__thinkrailInstalledHalfStarted?: (name: string) => void;
	__thinkrailInstalledHalfGates?: Record<string, Promise<void>>;
};

function writeInstalledHalf(
	root: string,
	name: string,
	{
		fail = false,
		sessionAtLoad = false,
		gate = false,
		virtualModel = false,
		providerId = name,
		cancel = [],
	}: {
		fail?: boolean;
		sessionAtLoad?: boolean;
		gate?: boolean;
		virtualModel?: boolean;
		providerId?: string;
		cancel?: readonly string[];
	} = {},
): string {
	const folder = join(root, name);
	mkdirSync(join(folder, "server"), { recursive: true });
	writeFileSync(
		join(folder, "package.json"),
		JSON.stringify({
			name,
			version: "1.0.0",
			type: "module",
			thinkrail: { api: "1.0", server: "server/index.ts" },
		}),
	);
	const provider = {
		name: `${name} name`,
		api: "openai-completions",
		baseUrl: `https://${name}.invalid/v1`,
		apiKey: "fixture-key",
		models: [
			{
				id: `${name}-model`,
				name: `${name} model`,
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 8192,
				maxTokens: 1024,
			},
		],
	};
	const register = `pi.registerProvider(${JSON.stringify(providerId)}, ${JSON.stringify(provider)})`;
	const registerVirtualModel = `pi.registerVirtualModel({
		provider: ${JSON.stringify(providerId)},
		id: ${JSON.stringify(`${name}-virtual`)},
		name: ${JSON.stringify(`${name} virtual`)},
		route: () => ({ model: null, thinkingLevel: "off" }),
	})`;
	// The settings catalog runs the same factories against an inert API; only the loader throws from
	// getSettings() while a factory runs, so the hooks and registrations stay loader-only.
	const realLoaderCheck = `let real = false;
				try { pi.getSettings(); } catch { real = true; }
				if (!real) return;`;
	const gateWait = gate
		? `await globalThis.__thinkrailInstalledHalfGates?.[${JSON.stringify(name)}];`
		: "";
	const cancellations = cancel
		.map((id) => `pi.unregisterProvider(${JSON.stringify(id)});`)
		.join(" ");
	const body = sessionAtLoad
		? `${register}; pi.getSettings();`
		: virtualModel
			? `${register}; ${registerVirtualModel};`
			: `${register}; ${cancellations}`;
	const factories = fail
		? '[() => { throw new Error("private-installed-diagnostic"); }]'
		: `[(async (pi) => {
				${realLoaderCheck}
				globalThis.__thinkrailInstalledHalfStarted?.(${JSON.stringify(name)});
				${gateWait}
				${body};
			})]`;
	writeFileSync(
		join(folder, "server", "index.ts"),
		`export default { name: ${JSON.stringify(name)}, extensions: ${factories} };\n`,
	);
	return folder;
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await check()) return;
		await Bun.sleep(10);
	}
	throw new Error(`the condition was still false after ${timeoutMs}ms`);
}

function installedExtensionsFor(root: string, sources: readonly string[] = []) {
	const dataDir = join(root, "data");
	mkdirSync(dataDir, { recursive: true });
	writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: sources }));
	return { dataDir, stop: startInstalledExtensions({ dataDir, onChange: () => {} }) };
}

test("providers registered by installed server halves join the shared catalog at startup", async () => {
	await inAgentDir(async ({ root }) => {
		const source = writeInstalledHalf(root, "installed-ext", { virtualModel: true });
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			expect(generation.runtime.getRegisteredProviderIds()).toContain("installed-ext");
			expect(generation.runtime.getModels("installed-ext").map((model) => model.id)).toEqual([
				"installed-ext-model",
			]);
			expect(generation.extensionProviderIds.has("installed-ext")).toBe(true);
		} finally {
			stop();
		}
	});
});

test("a broken installed server half is skipped without failing the generation or reaching the logs", async () => {
	await inAgentDir(async ({ root }) => {
		const broken = writeInstalledHalf(root, "broken-ext", { fail: true });
		const working = writeInstalledHalf(root, "installed-ext");
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [broken, working]);
		const written: unknown[] = [];
		const stderr = spyOn(process.stderr, "write");
		const writeSync = spyOn(fs, "writeSync");
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			expect(generation.runtime.getRegisteredProviderIds()).toContain("installed-ext");
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("broken-ext");
		} finally {
			written.push(
				...stderr.mock.calls.map(([chunk]) => chunk),
				...writeSync.mock.calls.map(([, data]) => data),
			);
			stderr.mockRestore();
			writeSync.mockRestore();
			stop();
		}
		const records = written
			.map((data) => (typeof data === "string" ? data : Buffer.from(data as Uint8Array).toString()))
			.join("\n");
		expect(records).not.toContain("private-installed-diagnostic");
		expect(records).toContain("installed extensions: 1 load or registration failure(s)");
	});
});

test("installed halves load side by side, and their queues wait for registry order", async () => {
	const started: string[] = [];
	let openGate = () => {};
	await inAgentDir(async ({ root }) => {
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { dataDir, stop } = installedExtensionsFor(root);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			const stalled = writeInstalledHalf(root, "stalled-ext", { gate: true });
			const healthy = writeInstalledHalf(root, "healthy-ext");
			installedHalfHooks.__thinkrailInstalledHalfStarted = (name) => started.push(name);
			installedHalfHooks.__thinkrailInstalledHalfGates = {
				"stalled-ext": new Promise<void>((resolve) => {
					openGate = resolve;
				}),
			};
			writeFileSync(
				join(dataDir, "extensions.json"),
				JSON.stringify({ extensions: [stalled, healthy] }),
			);
			await installedExtensions()?.reconcile();
			const refreshing = refreshInstalledExtensionProviders();
			await waitFor(() => started.includes("stalled-ext") && started.includes("healthy-ext"));
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("healthy-ext");
			openGate();
			expect(await refreshing).toBe(true);
			expect(generation.runtime.getRegisteredProviderIds()).toContain("healthy-ext");
			expect(generation.runtime.getRegisteredProviderIds()).toContain("stalled-ext");
		} finally {
			delete installedHalfHooks.__thinkrailInstalledHalfStarted;
			delete installedHalfHooks.__thinkrailInstalledHalfGates;
			stop();
		}
	});
});

test("an installed half that never settles is skipped at the shared deadline", async () => {
	let signalStarted = () => {};
	await inAgentDir(async ({ root }) => {
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { dataDir, stop } = installedExtensionsFor(root);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			const source = writeInstalledHalf(root, "stalled-ext", { gate: true });
			const started = new Promise<void>((resolve) => {
				signalStarted = resolve;
			});
			installedHalfHooks.__thinkrailInstalledHalfStarted = () => signalStarted();
			installedHalfHooks.__thinkrailInstalledHalfGates = { "stalled-ext": new Promise(() => {}) };
			writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [source] }));
			await installedExtensions()?.reconcile();
			jest.useFakeTimers();
			const refreshing = refreshInstalledExtensionProviders();
			await started;
			jest.advanceTimersByTime(EXTENSION_LOAD_TIMEOUT_MS);
			expect(await refreshing).toBe(false);
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("stalled-ext");
		} finally {
			jest.useRealTimers();
			delete installedHalfHooks.__thinkrailInstalledHalfStarted;
			delete installedHalfHooks.__thinkrailInstalledHalfGates;
			stop();
		}
	});
});

test("halves overriding one provider id apply in registry order, not completion order", async () => {
	const started: string[] = [];
	let openGate = () => {};
	await inAgentDir(async ({ root }) => {
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { dataDir, stop } = installedExtensionsFor(root);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			// The gated half is declared first, so it finishes last while the other one is long done.
			const slow = writeInstalledHalf(root, "slow-ext", {
				gate: true,
				providerId: "shared-provider",
			});
			const fast = writeInstalledHalf(root, "fast-ext", { providerId: "shared-provider" });
			installedHalfHooks.__thinkrailInstalledHalfStarted = (name) => started.push(name);
			installedHalfHooks.__thinkrailInstalledHalfGates = {
				"slow-ext": new Promise<void>((resolve) => {
					openGate = resolve;
				}),
			};
			writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [slow, fast] }));
			await installedExtensions()?.reconcile();
			const declared = installedExtensionHalves().map((half) => half.name);
			expect(declared.indexOf("slow-ext")).toBeLessThan(declared.indexOf("fast-ext"));
			const refreshing = refreshInstalledExtensionProviders();
			await waitFor(() => started.includes("slow-ext") && started.includes("fast-ext"));
			// The gated half settles last, as a slow factory next to a fast one would.
			await Bun.sleep(50);
			openGate();
			expect(await refreshing).toBe(true);
			expect(generation.runtime.getModels("shared-provider").map((model) => model.id)).toEqual([
				"fast-ext-model",
			]);
		} finally {
			delete installedHalfHooks.__thinkrailInstalledHalfStarted;
			delete installedHalfHooks.__thinkrailInstalledHalfGates;
			stop();
		}
	});
});

test("a half switched off while it loads keeps its queue out of the catalog", async () => {
	let disabled = new Set<string>();
	let openGate = () => {};
	await inAgentDir(async ({ root }) => {
		setDisabledExtensionsResolver(() => disabled);
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { dataDir, stop } = installedExtensionsFor(root);
		let signalStarted = () => {};
		const started = new Promise<void>((resolve) => {
			signalStarted = resolve;
		});
		installedHalfHooks.__thinkrailInstalledHalfStarted = () => signalStarted();
		installedHalfHooks.__thinkrailInstalledHalfGates = {
			"gated-ext": new Promise<void>((resolve) => {
				openGate = resolve;
			}),
		};
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			const source = writeInstalledHalf(root, "gated-ext", { gate: true });
			writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [source] }));
			await installedExtensions()?.reconcile();
			const refreshing = refreshInstalledExtensionProviders();
			await started;
			disabled = new Set(["gated-ext"]);
			openGate();
			expect(await refreshing).toBe(false);
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("gated-ext");
		} finally {
			setDisabledExtensionsResolver(null);
			delete installedHalfHooks.__thinkrailInstalledHalfStarted;
			delete installedHalfHooks.__thinkrailInstalledHalfGates;
			stop();
		}
	});
});

test("a native user provider outranks an ordinary installed one, as a chat's loader would", async () => {
	await inAgentDir(async ({ root, extensionsDir }) => {
		writeFileSync(
			join(extensionsDir, "native-provider.ts"),
			nativeProviderExtensionSource("shared-provider"),
		);
		const source = writeInstalledHalf(root, "installed-ext", { providerId: "shared-provider" });
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			expect(generation.runtime.getModels("shared-provider").map((model) => model.id)).toEqual([
				"shared-provider-model",
			]);
		} finally {
			stop();
		}
	});
});

test("a late refresh does not overturn a native registration for the same id", async () => {
	let disabled = new Set(["installed-ext"]);
	await inAgentDir(async ({ root, extensionsDir }) => {
		writeFileSync(
			join(extensionsDir, "native-provider.ts"),
			nativeProviderExtensionSource("shared-provider"),
		);
		const source = writeInstalledHalf(root, "installed-ext", { providerId: "shared-provider" });
		setDisabledExtensionsResolver(() => disabled);
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			const registerProvider = spyOn(generation.runtime, "registerProvider");
			try {
				disabled = new Set();
				expect(await refreshInstalledExtensionProviders()).toBe(false);
				expect(registerProvider).not.toHaveBeenCalled();
				expect(generation.runtime.getModels("shared-provider").map((model) => model.id)).toEqual([
					"shared-provider-model",
				]);
			} finally {
				registerProvider.mockRestore();
			}
		} finally {
			setDisabledExtensionsResolver(null);
			stop();
		}
	});
});

test("a half replaced while it loads registers neither id until the next pass", async () => {
	let openGate = () => {};
	await inAgentDir(async ({ root }) => {
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { dataDir, stop } = installedExtensionsFor(root);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			const before = writeInstalledHalf(root, "gated-ext", { gate: true });
			installedHalfHooks.__thinkrailInstalledHalfStarted = () => {};
			installedHalfHooks.__thinkrailInstalledHalfGates = {
				"gated-ext": new Promise<void>((resolve) => {
					openGate = resolve;
				}),
			};
			writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [before] }));
			await installedExtensions()?.reconcile();
			const refreshing = refreshInstalledExtensionProviders();
			await waitFor(() => generation.runtime.getRegisteredProviderIds().length === 0);
			// The folder is updated while its first load is still running.
			writeInstalledHalf(root, "gated-ext", { providerId: "gated-ext-v2" });
			await installedExtensions()?.reconcile();
			openGate();
			expect(await refreshing).toBe(false);
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("gated-ext");
			expect(await refreshInstalledExtensionProviders()).toBe(true);
			expect(generation.runtime.getRegisteredProviderIds()).toContain("gated-ext-v2");
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("gated-ext");
		} finally {
			delete installedHalfHooks.__thinkrailInstalledHalfStarted;
			delete installedHalfHooks.__thinkrailInstalledHalfGates;
			stop();
		}
	});
});

test("a replacement under one name reaches a candidate activated after it", async () => {
	await inAgentDir(async ({ root }) => {
		const source = writeInstalledHalf(root, "swap-ext");
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		try {
			await installedExtensions()?.reconcile();
			const active = await preparedGeneration();
			activatePiRuntimeGeneration(active);
			const candidate = await preparedGeneration();
			expect(candidate.runtime.getRegisteredProviderIds()).toContain("swap-ext");
			writeInstalledHalf(root, "swap-ext", { providerId: "swap-ext-v2" });
			await installedExtensions()?.reconcile();
			expect(await refreshInstalledExtensionProviders()).toBe(true);
			expect(active.runtime.getRegisteredProviderIds()).toContain("swap-ext-v2");
			activatePiRuntimeGeneration(candidate);
			await waitFor(async () =>
				(await getPiRuntimeGeneration()).extensionProviderIds.has("swap-ext-v2"),
			);
			expect(candidate.runtime.getRegisteredProviderIds()).toContain("swap-ext-v2");
		} finally {
			stop();
		}
	});
});

test("a late pass never registers on a runtime a rebuild retired", async () => {
	const started: string[] = [];
	let openGate = () => {};
	await inAgentDir(async ({ root }) => {
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { dataDir, stop } = installedExtensionsFor(root);
		try {
			await installedExtensions()?.reconcile();
			const first = await preparedGeneration();
			activatePiRuntimeGeneration(first);
			const source = writeInstalledHalf(root, "gated-ext", { gate: true });
			installedHalfHooks.__thinkrailInstalledHalfStarted = (name) => started.push(name);
			installedHalfHooks.__thinkrailInstalledHalfGates = {
				"gated-ext": new Promise<void>((resolve) => {
					openGate = resolve;
				}),
			};
			writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [source] }));
			await installedExtensions()?.reconcile();
			const refreshing = refreshInstalledExtensionProviders();
			await waitFor(() => started.includes("gated-ext"));
			// A rebuild replaces the generation while the half is still loading; it boots before the half
			// settles, so its own pass misses the gate.
			configureInstalledExtensionHalves(() => []);
			const second = await preparedGeneration();
			activatePiRuntimeGeneration(second);
			configureInstalledExtensionHalves(installedExtensionHalves);
			openGate();
			expect(await refreshing).toBe(true);
			expect(first.runtime.getRegisteredProviderIds()).not.toContain("gated-ext");
			expect(second.runtime.getRegisteredProviderIds()).toContain("gated-ext");
		} finally {
			delete installedHalfHooks.__thinkrailInstalledHalfStarted;
			delete installedHalfHooks.__thinkrailInstalledHalfGates;
			stop();
		}
	});
});

test("a later half cancels an earlier half's provider as one chat loader would", async () => {
	await inAgentDir(async ({ root }) => {
		const first = writeInstalledHalf(root, "first-ext", { providerId: "shared-provider" });
		const second = writeInstalledHalf(root, "second-ext", { cancel: ["shared-provider"] });
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [first, second]);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("shared-provider");
			expect(generation.extensionProviderIds.has("shared-provider")).toBe(false);
		} finally {
			stop();
		}
	});
});

test("an installed half's unregisterProvider cancels a user extension's queued provider at boot", async () => {
	await inAgentDir(async ({ root, extensionsDir }) => {
		writeFileSync(
			join(extensionsDir, "named-provider.ts"),
			namedProviderExtensionSource("shared-cancel"),
		);
		const source = writeInstalledHalf(root, "cancelling-ext", { cancel: ["shared-cancel"] });
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("shared-cancel");
			expect(generation.runtime.getRegisteredProviderIds()).toContain("cancelling-ext");
			expect(generation.extensionProviderIds.has("shared-cancel")).toBe(false);
		} finally {
			stop();
		}
	});
});

test("a pass with no new installed half loads no factory", async () => {
	const started: string[] = [];
	await inAgentDir(async ({ root }) => {
		const source = writeInstalledHalf(root, "installed-ext");
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			installedHalfHooks.__thinkrailInstalledHalfStarted = (name) => started.push(name);
			expect(await refreshInstalledExtensionProviders()).toBe(false);
			expect(started).toEqual([]);
		} finally {
			delete installedHalfHooks.__thinkrailInstalledHalfStarted;
			stop();
		}
	});
});

test("a pass whose source is rewired mid-load applies nothing", async () => {
	let openGate = () => {};
	let entered = () => {};
	await inAgentDir(async ({ root }) => {
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { dataDir, stop } = installedExtensionsFor(root);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			const source = writeInstalledHalf(root, "late-ext", { gate: true });
			const started = new Promise<void>((resolve) => {
				entered = resolve;
			});
			installedHalfHooks.__thinkrailInstalledHalfStarted = () => entered();
			installedHalfHooks.__thinkrailInstalledHalfGates = {
				"late-ext": new Promise<void>((resolve) => {
					openGate = resolve;
				}),
			};
			writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [source] }));
			await installedExtensions()?.reconcile();
			const refreshing = refreshInstalledExtensionProviders();
			await started;
			resetInstalledExtensionHalves();
			openGate();
			expect(await refreshing).toBe(false);
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("late-ext");
		} finally {
			delete installedHalfHooks.__thinkrailInstalledHalfStarted;
			delete installedHalfHooks.__thinkrailInstalledHalfGates;
			stop();
		}
	});
});

test("an unrelated pass never replays a half a chat already replaced", async () => {
	await inAgentDir(async ({ root }) => {
		const source = writeInstalledHalf(root, "installed-ext");
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			// A chat's sessionExtensions factory replaces the same provider on the shared runtime.
			generation.runtime.registerProvider("installed-ext", {
				name: "replaced by a chat",
				api: "openai-completions",
				baseUrl: "https://chat.invalid/v1",
				apiKey: "fixture-key",
				models: [
					{
						id: "chat-model",
						name: "chat model",
						reasoning: false,
						input: ["text"],
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						contextWindow: 8192,
						maxTokens: 1024,
					},
				],
			});
			expect(await refreshInstalledExtensionProviders()).toBe(false);
			expect(generation.runtime.getModels("installed-ext").map((model) => model.id)).toEqual([
				"chat-model",
			]);
		} finally {
			stop();
		}
	});
});

test("a generation activated after the installed set changed refreshes and publishes", async () => {
	let disabled = new Set(["nudge-ext"]);
	let published = 0;
	await inAgentDir(async ({ root }) => {
		const source = writeInstalledHalf(root, "nudge-ext");
		setDisabledExtensionsResolver(() => disabled);
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		try {
			await installedExtensions()?.reconcile();
			const active = await preparedGeneration();
			activatePiRuntimeGeneration(active);
			const candidate = await preparedGeneration();
			expect(candidate.runtime.getRegisteredProviderIds()).not.toContain("nudge-ext");
			disabled = new Set();
			setInstalledProviderPublisher(() => {
				published += 1;
			});
			expect(await refreshInstalledExtensionProviders()).toBe(true);
			expect(published).toBe(1);
			expect(active.runtime.getRegisteredProviderIds()).toContain("nudge-ext");
			// The rebuild's own publish races this pass, so the pass publishes again once it applied.
			activatePiRuntimeGeneration(candidate);
			await waitFor(async () =>
				(await getPiRuntimeGeneration()).extensionProviderIds.has("nudge-ext"),
			);
			expect(candidate.runtime.getRegisteredProviderIds()).toContain("nudge-ext");
			expect(published).toBe(2);
		} finally {
			setDisabledExtensionsResolver(null);
			stop();
		}
	});
});

test("installed discovery starts while a stalled user extension still holds the pass", async () => {
	const hooks = globalThis as typeof globalThis & {
		__thinkrailStalledUserGate?: Promise<void>;
		__thinkrailStalledUserStarted?: () => void;
		__thinkrailStalledUserGateOpen?: () => void;
	};
	const started: string[] = [];
	await inAgentDir(async ({ root, extensionsDir }) => {
		const source = writeInstalledHalf(root, "installed-ext");
		let signalUserStarted = () => {};
		const userStarted = new Promise<void>((resolve) => {
			signalUserStarted = resolve;
		});
		hooks.__thinkrailStalledUserStarted = signalUserStarted;
		hooks.__thinkrailStalledUserGate = new Promise((resolve) => {
			hooks.__thinkrailStalledUserGateOpen = resolve;
		});
		writeFileSync(
			join(extensionsDir, "stalled-user.ts"),
			[
				"export default async function (pi) {",
				"  globalThis.__thinkrailStalledUserStarted?.();",
				"  await globalThis.__thinkrailStalledUserGate;",
				'  pi.registerProvider("stalled-user", { name: "Stalled user", api: "openai-completions", baseUrl: "https://stalled-user.invalid/v1", apiKey: "fixture-key", models: [{ id: "stalled-user-model", name: "Stalled user model", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 }] });',
				"}",
				"",
			].join("\n"),
		);
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		installedHalfHooks.__thinkrailInstalledHalfStarted = (name) => started.push(name);
		try {
			await installedExtensions()?.reconcile();
			const pending = preparedGeneration();
			// The user loader is inside its factory and gated; the installed loader must already have started.
			await userStarted;
			await waitFor(() => started.includes("installed-ext"), 2_000);
			hooks.__thinkrailStalledUserGateOpen?.();
			const generation = await pending;
			expect(generation.runtime.getRegisteredProviderIds()).toContain("installed-ext");
			expect(generation.runtime.getRegisteredProviderIds()).toContain("stalled-user");
		} finally {
			delete hooks.__thinkrailStalledUserGate;
			delete hooks.__thinkrailStalledUserStarted;
			delete hooks.__thinkrailStalledUserGateOpen;
			delete installedHalfHooks.__thinkrailInstalledHalfStarted;
			stop();
		}
	});
});

test("a half that needs the session while loading is skipped, and the others still register", async () => {
	await inAgentDir(async ({ root }) => {
		const eager = writeInstalledHalf(root, "eager-ext", { sessionAtLoad: true });
		const working = writeInstalledHalf(root, "installed-ext");
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [eager, working]);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			expect(generation.runtime.getRegisteredProviderIds()).toContain("installed-ext");
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("eager-ext");
		} finally {
			stop();
		}
	});
});

test("a generation swap during a late refresh registers only on the replacement", async () => {
	let openGate = () => {};
	let signalStarted = () => {};
	await inAgentDir(async ({ root }) => {
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { dataDir, stop } = installedExtensionsFor(root);
		const started = new Promise<void>((resolve) => {
			signalStarted = resolve;
		});
		installedHalfHooks.__thinkrailInstalledHalfStarted = () => signalStarted();
		installedHalfHooks.__thinkrailInstalledHalfGates = {
			"gated-ext": new Promise<void>((resolve) => {
				openGate = resolve;
			}),
		};
		try {
			await installedExtensions()?.reconcile();
			const first = await preparedGeneration();
			activatePiRuntimeGeneration(first);
			const source = writeInstalledHalf(root, "gated-ext", { gate: true });
			writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [source] }));
			await installedExtensions()?.reconcile();
			const refreshing = refreshInstalledExtensionProviders();
			await started;
			// The new generation boots before the swap completes, so it misses the half; the retry adds it to
			// that generation only, never to the runtime live chats have retained.
			configureInstalledExtensionHalves(() => []);
			const second = await preparedGeneration();
			activatePiRuntimeGeneration(second);
			configureInstalledExtensionHalves(installedExtensionHalves);
			openGate();
			await refreshing;
			expect(first.runtime.getRegisteredProviderIds()).not.toContain("gated-ext");
			expect(second.runtime.getRegisteredProviderIds()).toContain("gated-ext");
			expect((await getPiRuntimeGeneration()).extensionProviderIds.has("gated-ext")).toBe(true);
		} finally {
			delete installedHalfHooks.__thinkrailInstalledHalfStarted;
			delete installedHalfHooks.__thinkrailInstalledHalfGates;
			stop();
		}
	});
});

test("a generation prepared before the installed registry is up gets providers from the reconcile hook", async () => {
	await inAgentDir(async ({ root }) => {
		const source = writeInstalledHalf(root, "late-boot-ext", { virtualModel: true });
		// The host prepares the first generation before it wires the seam and starts the registry.
		const generation = await preparedGeneration();
		activatePiRuntimeGeneration(generation);
		expect(generation.runtime.getRegisteredProviderIds()).not.toContain("late-boot-ext");
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		try {
			await installedExtensions()?.reconcile();
			expect(await refreshInstalledExtensionProviders()).toBe(true);
			expect(generation.runtime.getRegisteredProviderIds()).toContain("late-boot-ext");
			expect((await getPiRuntimeGeneration()).extensionProviderIds.has("late-boot-ext")).toBe(true);
			expect(generation.runtime.getModels("late-boot-ext").map((model) => model.id)).toEqual([
				"late-boot-ext-model",
			]);
		} finally {
			stop();
		}
	});
});

test("providers from a half installed after startup join the active catalog", async () => {
	await inAgentDir(async ({ root }) => {
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { dataDir, stop } = installedExtensionsFor(root);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("late-ext");
			const source = writeInstalledHalf(root, "late-ext");
			writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [source] }));
			await installedExtensions()?.reconcile();
			await refreshInstalledExtensionProviders();
			expect(generation.runtime.getRegisteredProviderIds()).toContain("late-ext");
			expect((await getPiRuntimeGeneration()).extensionProviderIds.has("late-ext")).toBe(true);
		} finally {
			stop();
		}
	});
});

test("switching an installed extension on re-runs the late pass", async () => {
	await inAgentDir(async ({ root }) => {
		const source = writeInstalledHalf(root, "switch-ext");
		let disabled = new Set(["switch-ext"]);
		setDisabledExtensionsResolver(() => disabled);
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { stop } = installedExtensionsFor(root, [source]);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("switch-ext");
			expect(await refreshInstalledExtensionProviders()).toBe(false);
			disabled = new Set();
			expect(await refreshInstalledExtensionProviders()).toBe(true);
			expect(generation.runtime.getRegisteredProviderIds()).toContain("switch-ext");
			expect((await getPiRuntimeGeneration()).extensionProviderIds.has("switch-ext")).toBe(true);
		} finally {
			setDisabledExtensionsResolver(null);
			stop();
		}
	});
});

test("a late refresh leaves virtual models to the chat that registers them", async () => {
	await inAgentDir(async ({ root }) => {
		configureInstalledExtensionHalves(installedExtensionHalves);
		const { dataDir, stop } = installedExtensionsFor(root);
		try {
			await installedExtensions()?.reconcile();
			const generation = await preparedGeneration();
			activatePiRuntimeGeneration(generation);
			const source = writeInstalledHalf(root, "virtual-ext", { virtualModel: true });
			writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [source] }));
			await installedExtensions()?.reconcile();
			const registerVirtualModel = spyOn(generation.runtime, "registerVirtualModel");
			try {
				await refreshInstalledExtensionProviders();
				expect(generation.runtime.getRegisteredProviderIds()).toContain("virtual-ext");
				expect(registerVirtualModel).not.toHaveBeenCalled();
			} finally {
				registerVirtualModel.mockRestore();
			}
		} finally {
			stop();
		}
	});
});

test("providers registered by user extensions join the shared catalog at startup", async () => {
	await inAgentDir(async ({ extensionsDir }) => {
		writeFileSync(
			join(extensionsDir, "startup-provider.ts"),
			fixtureProviderExtensionSource("startup-ext"),
		);
		const generation = await preparedGeneration();
		expect(generation.runtime.getRegisteredProviderIds()).toContain("startup-ext");
		expect(generation.runtime.getModels("startup-ext").map((model) => model.id)).toEqual([
			"startup-ext-model",
		]);
		expect(generation.extensionProviderIds.has("startup-ext")).toBe(true);
		expect(generation.opaqueProviderIds.has("startup-ext")).toBe(false);
		expect(generation.providerStatusIds.has("startup-ext")).toBe(false);
	});
});

test("a broken user extension never fails the runtime generation nor reaches the logs", async () => {
	await inAgentDir(async ({ extensionsDir }) => {
		writeFileSync(
			join(extensionsDir, "broken.ts"),
			'throw new Error("private-user-extension-diagnostic");\n',
		);
		writeFileSync(
			join(extensionsDir, "startup-provider.ts"),
			fixtureProviderExtensionSource("startup-ext"),
		);
		const observed: unknown[] = [];
		const written: unknown[] = [];
		const stderr = spyOn(process.stderr, "write");
		const writeSync = spyOn(fs, "writeSync");
		observeLoggedErrors((_scope, error) => observed.push(error));
		try {
			const generation = await preparedGeneration();
			expect(generation.runtime.getRegisteredProviderIds()).toContain("startup-ext");
			expect(generation.extensionProviderIds.has("startup-ext")).toBe(true);
		} finally {
			written.push(
				...stderr.mock.calls.map(([chunk]) => chunk),
				...writeSync.mock.calls.map(([, data]) => data),
			);
			observeLoggedErrors(null);
			stderr.mockRestore();
			writeSync.mockRestore();
		}
		const records = written
			.map((data) => (typeof data === "string" ? data : Buffer.from(data as Uint8Array).toString()))
			.filter((line) => line.includes("[agent]") || line.includes('"scope":"agent"'))
			.join("\n");
		expect(records).toContain("1 load or registration failure(s)");
		expect(records).not.toContain("private-user-extension-diagnostic");
		expect(records).not.toContain("broken.ts");
		expect(observed).toEqual([]);
	});
});

test("a hung user extension cannot hold the generation, and none of the pass registers", async () => {
	await inAgentDir(async ({ extensionsDir }) => {
		const hooks = globalThis as typeof globalThis & {
			__thinkrailHungExtensionStarted?: () => void;
		};
		const started = new Promise<void>((resolve) => {
			hooks.__thinkrailHungExtensionStarted = resolve;
		});
		writeFileSync(
			join(extensionsDir, "a-hung.ts"),
			"export default async function () { globalThis.__thinkrailHungExtensionStarted(); await new Promise(() => {}); }\n",
		);
		writeFileSync(join(extensionsDir, "b-provider.ts"), fixtureProviderExtensionSource("hung-ext"));
		jest.useFakeTimers();
		try {
			const pending = preparedGeneration();
			await started;
			jest.advanceTimersByTime(10_000);
			const generation = await pending;
			expect(generation.extensionProviderIds.size).toBe(0);
			expect(generation.runtime.getRegisteredProviderIds()).not.toContain("hung-ext");
		} finally {
			jest.useRealTimers();
			delete hooks.__thinkrailHungExtensionStarted;
		}
	});
});

test("an installed server half that never settles holds a runtime generation only until its load timeout", async () => {
	await inAgentDir(async ({ root }) => {
		const folder = join(root, "hung-ext");
		mkdirSync(join(folder, "server"), { recursive: true });
		writeFileSync(
			join(folder, "package.json"),
			JSON.stringify({
				name: "hung-ext",
				version: "1.0.0",
				type: "module",
				thinkrail: { api: "1.0", server: "server/index.ts" },
			}),
		);
		writeFileSync(join(folder, "server", "index.ts"), "await new Promise(() => {});\n");
		const dataDir = join(root, "data");
		mkdirSync(dataDir, { recursive: true });
		writeFileSync(join(dataDir, "extensions.json"), JSON.stringify({ extensions: [folder] }));
		const installed = new InstalledExtensions({
			dataDir,
			reservedNames: () => [],
			skillRoots: () => [],
			loadTimeoutMs: 300,
		});
		const pass = installed.reconcile();
		await Bun.sleep(50);
		const generation = await preparedGeneration();
		expect(generation.runtime).toBeDefined();
		await pass;
		expect(installed.records()[0]).toMatchObject({ name: "hung-ext", state: "failed" });
	});
});

test("additional-path providers stay Central and never count as user extension providers", async () => {
	await inAgentDir(async ({ root, extensionsDir }) => {
		const opaquePath = join(root, "opaque-extension.ts");
		writeFileSync(
			join(extensionsDir, "startup-provider.ts"),
			fixtureProviderExtensionSource("startup-ext"),
		);
		writeFileSync(
			opaquePath,
			'export default function syntheticExtension(pi) { pi.registerProvider("opaque-probe", { name: "Opaque" }); }\n',
		);
		const generation = await preparedGeneration([opaquePath]);
		expect(generation.opaqueProviderIds.has("opaque-probe")).toBe(true);
		expect(generation.extensionProviderIds.has("opaque-probe")).toBe(false);
		expect(generation.extensionProviderIds.has("startup-ext")).toBe(true);
		expect(generation.opaqueProviderIds.has("startup-ext")).toBe(false);
	});
});

test("an excluded Central artifact never loads through the user pass, in a plain or a Central generation", async () => {
	await inAgentDir(async ({ extensionsDir }) => {
		const artifact = join(extensionsDir, "jetbrains-central.ts");
		writeFileSync(artifact, fixtureProviderExtensionSource("leftover-central"));
		configurePiRuntimeSessionExtensionExclusions([artifact]);
		const before = fixtureProviderExtensionRuns("leftover-central");

		const plain = await preparedGeneration();
		expect(fixtureProviderExtensionRuns("leftover-central")).toBe(before);
		expect(plain.runtime.getRegisteredProviderIds()).not.toContain("leftover-central");
		expect(plain.extensionProviderIds.has("leftover-central")).toBe(false);

		const central = await preparedGeneration([artifact]);
		expect(fixtureProviderExtensionRuns("leftover-central")).toBe(before + 1);
		expect(central.opaqueProviderIds.has("leftover-central")).toBe(true);
		expect(central.extensionProviderIds.has("leftover-central")).toBe(false);
	});
});

test("the Central exclusion follows pi's path identity through a symlinked agent dir, at startup and in a chat", async () => {
	const root = mkdtempSync(join(tmpdir(), "trpi-linked-agent-dir-"));
	const piDir = join(root, "data", "pi");
	const agentDir = join(piDir, "agent");
	const extensionsDir = join(agentDir, "extensions");
	const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	mkdirSync(extensionsDir, { recursive: true });
	mkdirSync(join(root, "home"));
	symlinkSync(piDir, join(root, "home", ".pi"), "junction");
	const artifact = join(root, "home", ".pi", "agent", "extensions", "jetbrains-central.ts");
	writeFileSync(artifact, fixtureProviderExtensionSource("linked-central"));
	writeFileSync(
		join(extensionsDir, "linked-sibling.ts"),
		fixtureProviderExtensionSource("linked-sibling"),
	);
	process.env.PI_CODING_AGENT_DIR = agentDir;
	configurePiRuntime(null);
	try {
		configurePiRuntimeSessionExtensionExclusions([artifact]);
		const centralRuns = fixtureProviderExtensionRuns("linked-central");
		const siblingRuns = fixtureProviderExtensionRuns("linked-sibling");

		const generation = await preparedGeneration();
		expect(generation.extensionProviderIds.has("linked-sibling")).toBe(true);
		expect(generation.extensionProviderIds.has("linked-central")).toBe(false);
		expect(generation.runtime.getRegisteredProviderIds()).not.toContain("linked-central");

		await buildResourceLoader(
			root,
			SettingsManager.create(root, agentDir, { projectTrusted: true }),
			() => ({
				trusted: true,
				piResourceTrusted: true,
				acknowledged: [],
				disabled: [],
				disabledGroups: [],
				enabledGroups: [],
				otherAgentSkills: true,
				overrides: {},
			}),
			generation.excludedSessionExtensionPaths,
		);
		expect(fixtureProviderExtensionRuns("linked-sibling")).toBe(siblingRuns + 2);
		expect(fixtureProviderExtensionRuns("linked-central")).toBe(centralRuns);
	} finally {
		configurePiRuntime(null);
		if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
		rmSync(root, { recursive: true, force: true });
	}
});

test("a package switched off in Settings never runs or registers its providers at startup", async () => {
	await inAgentDir(async ({ root, agentDir }) => {
		const pkg = writeFixturePiPackage(join(root, "pkgs", "provider-pkg"), {
			extensions: [],
			skills: [],
			prompts: [],
		});
		writeFileSync(
			join(pkg, "extensions", "provider.ts"),
			fixtureProviderExtensionSource("pkg-ext"),
		);
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [pkg] }));
		const before = fixtureProviderExtensionRuns("pkg-ext");

		const enabled = await preparedGeneration();
		expect(enabled.extensionProviderIds.has("pkg-ext")).toBe(true);
		expect(fixtureProviderExtensionRuns("pkg-ext")).toBe(before + 1);

		setDisabledPackagesResolver(
			() => new Set([packageSourceIdentity(pkg, "user", undefined, agentDir)]),
		);
		const disabled = await preparedGeneration();
		expect(fixtureProviderExtensionRuns("pkg-ext")).toBe(before + 1);
		expect(disabled.runtime.getRegisteredProviderIds()).not.toContain("pkg-ext");
		expect(disabled.extensionProviderIds.has("pkg-ext")).toBe(false);
	});
});

test("opaque registrations that replace existing providers stay visible to provider status and are attributed to Central", async () => {
	const root = mkdtempSync(join(tmpdir(), "trpi-opaque-provider-ownership-"));
	const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	configurePiRuntime(null);
	configurePiRuntimeGenerationInitializer((runtime) => {
		runtime.registerProvider("pre-registered", { name: "Host provider", apiKey: "fixture-key" });
	});
	try {
		const plain = await preparePiRuntimeGeneration([]);
		expect(plain.outcome).toBe("prepared");
		if (plain.outcome !== "prepared") throw new Error("plain fixture failed");
		const preExtensionAnthropicName = plain.generation.providerStatusNames.get("anthropic");
		expect(preExtensionAnthropicName).toBeDefined();

		const path = join(root, "opaque.ts");
		writeFileSync(
			path,
			'export default function opaque(pi) { pi.registerProvider("anthropic", { apiKey: "private-key", name: "private-name" }); pi.registerProvider("pre-registered", { apiKey: "private-replacement" }); pi.registerProvider("central-only", { name: "Central only" }); }\n',
		);
		const prepared = await preparePiRuntimeGeneration([path]);
		expect(prepared.outcome).toBe("prepared");
		if (prepared.outcome !== "prepared") throw new Error("opaque fixture failed");
		expect(prepared.generation.providerStatusNames.get("anthropic")).toBe(
			preExtensionAnthropicName,
		);
		expect(prepared.generation.providerStatusNames.get("anthropic")).not.toBe("private-name");
		expect(prepared.generation.providerStatusNames.get("central-only")).toBeUndefined();
		expect([...prepared.generation.providerStatusNames.keys()]).toEqual([
			...prepared.generation.providerStatusIds,
		]);
		for (const id of ["anthropic", "pre-registered"]) {
			expect(prepared.generation.opaqueProviderIds.has(id)).toBe(true);
			expect(prepared.generation.providerStatusIds.has(id)).toBe(true);
		}
		expect(prepared.generation.opaqueProviderIds.has("central-only")).toBe(true);
		expect(prepared.generation.providerStatusIds.has("central-only")).toBe(false);
	} finally {
		configurePiRuntime(null);
		configurePiRuntimeGenerationInitializer();
		if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
		rmSync(root, { recursive: true, force: true });
	}
});

test("refresh() on the shared runtime never opts into the network (provider.status must not stall on pi.dev)", async () => {
	const { runtime, agentDir } = await isolatedRuntime();
	try {
		expect(process.env.PI_OFFLINE).toBeUndefined();

		await runtime.setRuntimeApiKey("anthropic", "sk-test-never-used");
		const originalFetch = globalThis.fetch;
		const fetched: string[] = [];
		globalThis.fetch = ((input: string | URL | Request) => {
			fetched.push(String(input instanceof Request ? input.url : input));
			return Promise.reject(new Error("unit tests never touch the network"));
		}) as typeof fetch;
		try {
			await runtime.refresh();
			expect(fetched).toEqual([]);

			await runtime.refresh({ allowNetwork: true, force: true });
			expect(fetched.length).toBeGreaterThan(0);
		} finally {
			globalThis.fetch = originalFetch;
		}
	} finally {
		cleanup(agentDir);
	}
});

test("host shutdown waits for the active runtime's credential writes and never creates a runtime for it", async () => {
	configurePiRuntime(null);
	await settlePiCredentialWrites();

	const { runtime, agentDir } = await isolatedRuntime();
	try {
		let settled = false;
		const settle = jest.spyOn(runtime, "settleCredentialWrites").mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			settled = true;
		});
		await settlePiCredentialWrites();
		expect(settle).toHaveBeenCalledTimes(1);
		expect(settled).toBe(true);
	} finally {
		cleanup(agentDir);
	}
});

test("a user-set PI_OFFLINE survives runtime creation untouched", async () => {
	process.env.PI_OFFLINE = "yes";
	const { agentDir } = await isolatedRuntime();
	try {
		expect(process.env.PI_OFFLINE).toBe("yes");
	} finally {
		cleanup(agentDir);
	}
});

const OK: ModelsRefreshResult = { aborted: false, errors: new Map() };

function fakeRuntime() {
	const calls: ModelsRefreshOptions[] = [];
	let settle = { resolve: (_: ModelsRefreshResult) => {}, reject: (_: unknown) => {} };
	const runtime: CatalogRefreshRuntime = {
		refresh: (options?: ModelsRefreshOptions) => {
			calls.push(options ?? {});
			return new Promise<ModelsRefreshResult>((resolve, reject) => {
				settle = { resolve, reject };
			});
		},
	};
	return {
		runtime,
		calls,
		resolve: (result: ModelsRefreshResult = OK) => settle.resolve(result),
		reject: (err: unknown) => settle.reject(err),
	};
}

const settled = () => new Promise<void>((r) => setTimeout(r, 0));

test("an implicit trigger opts into the network per-call but stays behind pi's freshness throttle", () => {
	const { runtime, calls } = fakeRuntime();
	refreshCatalogsDetached(runtime);
	expect(calls.length).toBe(1);
	const options = calls[0];
	expect(options?.allowNetwork).toBe(true);
	expect(options?.force).toBe(false);
	expect(options?.signal).toBeInstanceOf(AbortSignal);
});

test("an explicit refresh forces past the freshness throttle", () => {
	const { runtime, calls } = fakeRuntime();
	void refreshCatalogs(runtime, { force: true });
	expect(calls[0]?.force).toBe(true);
});

test("a forced refresh does not settle for an in-flight throttled pass — it queues behind it", async () => {
	const { runtime, calls, resolve } = fakeRuntime();
	refreshCatalogsDetached(runtime);
	const forced = refreshCatalogs(runtime, { force: true });
	expect(calls.length).toBe(1);

	resolve();
	await settled();
	expect(calls.length).toBe(2);
	expect(calls[1]?.force).toBe(true);
	resolve();
	await forced;
});

test("an implicit trigger joins an in-flight forced pass (a forced result satisfies it)", () => {
	const { runtime, calls } = fakeRuntime();
	void refreshCatalogs(runtime, { force: true });
	refreshCatalogsDetached(runtime);
	expect(calls.length).toBe(1);
});

test("single-flight: repeated triggers while one refresh is pending don't stack network tasks", async () => {
	const { runtime, calls, resolve } = fakeRuntime();
	refreshCatalogsDetached(runtime);
	refreshCatalogsDetached(runtime);
	refreshCatalogsDetached(runtime);
	expect(calls.length).toBe(1);

	resolve();
	await settled();
	refreshCatalogsDetached(runtime);
	expect(calls.length).toBe(2);
});

test("a rejected refresh is swallowed and does not wedge future refreshes", async () => {
	const { runtime, calls, reject } = fakeRuntime();
	refreshCatalogsDetached(runtime);
	reject(new Error("pi.dev unreachable"));
	await settled();

	refreshCatalogsDetached(runtime);
	expect(calls.length).toBe(2);
});

test("an aborted (timed-out) refresh is tolerated and frees the single-flight slot", async () => {
	const { runtime, calls, resolve } = fakeRuntime();
	refreshCatalogsDetached(runtime);
	resolve({ aborted: true, errors: new Map() });
	await settled();

	refreshCatalogsDetached(runtime);
	expect(calls.length).toBe(2);
});

test("a caller's await is bounded even when pi's pass never settles", async () => {
	jest.useFakeTimers();
	try {
		const { runtime, calls } = fakeRuntime();
		const awaited = refreshCatalogs(runtime, { force: true });
		jest.advanceTimersByTime(15_000);
		await awaited;

		void refreshCatalogs(runtime, { force: true });
		expect(calls.length).toBe(1);
	} finally {
		jest.useRealTimers();
	}
});

test("per-provider failures in a completed refresh are tolerated (result is only logged)", async () => {
	const { runtime, calls, resolve } = fakeRuntime();
	refreshCatalogsDetached(runtime);
	resolve({ aborted: false, errors: new Map([["someprovider", new Error("boom")]]) });
	await settled();

	refreshCatalogsDetached(runtime);
	expect(calls.length).toBe(2);
});

test("awaited refresh shares the single-flight slot with a detached trigger", async () => {
	const { runtime, calls, resolve } = fakeRuntime();
	refreshCatalogsDetached(runtime);
	const awaited = refreshCatalogs(runtime);
	expect(calls.length).toBe(1);

	let done = false;
	void awaited.then(() => {
		done = true;
	});
	await settled();
	expect(done).toBe(false);
	resolve();
	await awaited;
	expect(calls.length).toBe(1);
});

test("awaited refresh RESOLVES on a failed refresh (caller then serves the current snapshot)", async () => {
	const { runtime, reject } = fakeRuntime();
	const awaited = refreshCatalogs(runtime);
	reject(new Error("pi.dev unreachable"));
	await awaited;
});

test("awaited refresh under PI_OFFLINE resolves immediately without a network task", async () => {
	process.env.PI_OFFLINE = "1";
	const { runtime, calls } = fakeRuntime();
	await refreshCatalogs(runtime);
	expect(calls.length).toBe(0);
});

test("PI_OFFLINE disables the refresh entirely", () => {
	process.env.PI_OFFLINE = "1";
	const { runtime, calls } = fakeRuntime();
	refreshCatalogsDetached(runtime);
	expect(calls.length).toBe(0);
});

test("network catalog refresh excludes hidden providers even with a stored sign-in while keeping local rebuilds intact", async () => {
	const dir = mkdtempSync(join(tmpdir(), "trpi-catalog-refresh-"));
	const modelsPath = join(dir, "models.json");
	writeFileSync(modelsPath, JSON.stringify({ providers: {} }));
	const paths: string[] = [];
	const server = Bun.serve({
		port: 0,
		fetch(request) {
			paths.push(new URL(request.url).pathname);
			return Response.json({ models: [] }, { status: 404 });
		},
	});
	const priorOffline = process.env.PI_OFFLINE;
	delete process.env.PI_OFFLINE;
	try {
		const credentials = new InMemoryCredentialStore();
		await credentials.modify("google-ai-ultra", async () => ({
			type: "oauth",
			access: "access",
			refresh: "refresh",
			expires: Date.now() + 3_600_000,
		}));
		await credentials.modify("anthropic", async () => ({
			type: "api_key",
			key: "sk-test",
		}));
		const runtime = await ModelRuntime.create({
			credentials,
			modelsPath,
			allowModelNetwork: false,
			catalogBaseUrl: server.url.origin,
		});
		configurePiRuntime(runtime);

		writeFileSync(
			modelsPath,
			JSON.stringify({
				providers: {
					"added-later": {
						baseUrl: "http://added-later.local/v1",
						apiKey: "sk-added",
						api: "openai-completions",
						models: [{ id: "fresh-model", name: "Fresh Model" }],
					},
				},
			}),
		);
		await refreshCatalogs(runtime, { force: true });
		expect(paths.some((path) => path.includes("anthropic"))).toBe(true);
		expect(paths.some((path) => path.includes("google-ai-ultra"))).toBe(false);
		expect(runtime.getModel("added-later", "fresh-model")).toBeDefined();
		expect(
			runtime
				.getAvailableSnapshot()
				.some((m) => m.provider === "added-later" && m.id === "fresh-model"),
		).toBe(true);

		paths.length = 0;
		await runtime.refresh({ allowNetwork: false });
		expect(paths).toEqual([]);
		expect(runtime.getAvailableSnapshot().some((m) => m.provider === "anthropic")).toBe(true);
	} finally {
		configurePiRuntime(null);
		server.stop(true);
		rmSync(dir, { recursive: true, force: true });
		if (priorOffline === undefined) delete process.env.PI_OFFLINE;
		else process.env.PI_OFFLINE = priorOffline;
	}
});

test("login options supply pi's per-installation device id from the global settings", async () => {
	const agentDir = mkdtempSync(join(tmpdir(), "trpi-device-id-"));
	const priorAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		const first = piLoginOptions.getDeviceId?.();
		expect(first).toMatch(/^[0-9a-f-]{36}$/);
		const persisted = () => {
			try {
				return JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).deviceId;
			} catch {
				return undefined;
			}
		};
		for (let i = 0; i < 100 && persisted() === undefined; i++) await Bun.sleep(10);
		expect(persisted()).toBe(first);
	} finally {
		if (priorAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = priorAgentDir;
		rmSync(agentDir, { recursive: true, force: true });
	}
});
