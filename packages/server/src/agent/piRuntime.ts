import type { AnyModel, AuthResult } from "@earendil-works/pi-ai";
import {
	createAgentSessionServices,
	DefaultPackageManager,
	DefaultResourceLoader,
	getAgentDir,
	type InlineExtension,
	type LoadExtensionsResult,
	ModelRuntime,
	type ModelRuntimeAuthOverrides,
} from "@earendil-works/pi-coding-agent";
import { EXTENSION_LOAD_TIMEOUT_MS, withForcedJitiTransform } from "../extensions";
import { logger } from "../log";
import {
	accountAvailableModels,
	isHiddenProvider,
	type ModelAvailabilityRuntime,
} from "./modelAvailability";
import { advancePiExtensionCache, createPiSettings, piResourcePathKey } from "./packages";

const log = logger("agent");

export interface PiRuntimeGeneration {
	readonly id: number;
	readonly runtime: ModelRuntime;
	readonly providerStatusIds: ReadonlySet<string>;
	readonly providerStatusNames: ReadonlyMap<string, string>;
	readonly opaqueProviderIds: ReadonlySet<string>;
	readonly extensionProviderIds: ReadonlySet<string>;
	readonly additionalExtensionPaths: readonly string[];
	readonly excludedSessionExtensionPaths: readonly string[];
}

export type PreparePiRuntimeGenerationResult =
	| { outcome: "prepared"; generation: PiRuntimeGeneration }
	| { outcome: "failed"; reason: "candidate-failed" };

export type PiRuntimeGenerationInitializer = (runtime: ModelRuntime) => void | Promise<void>;

export const piLoginOptions: NonNullable<Parameters<ModelRuntime["login"]>[3]> = {
	getDeviceId: () =>
		createPiSettings(process.cwd(), undefined, { packages: "none" }).getOrCreateDeviceId(),
};

let nextGenerationId = 1;
let activeGeneration: Promise<PiRuntimeGeneration> | null = null;
let configuredExtensionPaths: readonly string[] = [];
let configuredSessionExtensionExclusions: readonly string[] = [];
interface PreparedRuntime {
	runtime: ModelRuntime;
	providerStatusIds: ReadonlySet<string>;
	providerStatusNames: ReadonlyMap<string, string>;
	opaqueProviderIds: ReadonlySet<string>;
	extensionProviderIds: ReadonlySet<string>;
}
let runtimeFactory: (
	additionalExtensionPaths: readonly string[],
	excludedSessionExtensionPaths: readonly string[],
) => Promise<PreparedRuntime> = createRuntimeWithExtensions;
let generationInitializer: PiRuntimeGenerationInitializer = () => {};

function captureProviderStatus(runtime: ModelRuntime): {
	ids: ReadonlySet<string>;
	names: ReadonlyMap<string, string>;
} {
	const providers = (runtime.getProviders?.() ?? []).filter(
		(provider) => !isHiddenProvider(provider.id),
	);
	return {
		ids: new Set(providers.map((provider) => provider.id)),
		names: new Map(providers.map((provider) => [provider.id, provider.name])),
	};
}

const guardedRuntimes = new WeakSet<ModelRuntime>();

function guardHiddenProviders(runtime: ModelRuntime): ModelRuntime {
	if (guardedRuntimes.has(runtime)) return runtime;
	guardedRuntimes.add(runtime);
	if (typeof runtime.resolveModel === "function") {
		const original = runtime.resolveModel.bind(runtime);
		runtime.resolveModel = async (model, messages, options) => {
			const route = await original(model, messages, options);
			if (isHiddenProvider(route.model.provider)) {
				throw new Error(
					`Virtual model ${model.provider}/${model.id} routed to ${route.model.provider}/${route.model.id}, which is not available in ThinkRail.`,
				);
			}
			return route;
		};
	}
	if (typeof runtime.getAuth === "function") {
		const original = runtime.getAuth.bind(runtime);
		function guardedGetAuth(
			providerId: string,
			overrides?: ModelRuntimeAuthOverrides,
		): Promise<AuthResult | undefined>;
		function guardedGetAuth(
			model: AnyModel,
			overrides?: ModelRuntimeAuthOverrides,
		): Promise<AuthResult | undefined>;
		function guardedGetAuth(
			providerOrModel: string | AnyModel,
			overrides?: ModelRuntimeAuthOverrides,
		): Promise<AuthResult | undefined> {
			const providerId =
				typeof providerOrModel === "string" ? providerOrModel : providerOrModel.provider;
			if (isHiddenProvider(providerId)) return Promise.resolve(undefined);
			return typeof providerOrModel === "string"
				? original(providerOrModel, overrides)
				: original(providerOrModel, overrides);
		}
		runtime.getAuth = guardedGetAuth;
	}
	if (typeof runtime.checkAuth === "function") {
		const original = runtime.checkAuth.bind(runtime);
		runtime.checkAuth = async (providerId, options) =>
			isHiddenProvider(providerId) ? undefined : original(providerId, options);
	}
	if (typeof runtime.hasConfiguredAuth === "function") {
		const original = runtime.hasConfiguredAuth.bind(runtime);
		runtime.hasConfiguredAuth = (providerId) =>
			isHiddenProvider(providerId) ? false : original(providerId);
	}
	if (typeof runtime.refresh === "function") {
		const original = runtime.refresh.bind(runtime);
		runtime.refresh = async (options) => {
			if (options?.allowNetwork !== true) return original(options);
			if (options.providers !== undefined) {
				const providers = options.providers.filter((id) => !isHiddenProvider(id));
				return original({ ...options, providers });
			}
			const local = await original({ ...options, allowNetwork: false });
			if (local.aborted || options.signal?.aborted) return local;
			const providers = (runtime.getProviders?.() ?? [])
				.map((provider) => provider.id)
				.filter((id) => !isHiddenProvider(id));
			const network = await original({ ...options, allowNetwork: true, providers });
			const errors = new Map(local.errors);
			for (const [providerId, error] of network.errors) errors.set(providerId, error);
			return { aborted: local.aborted || network.aborted, errors };
		};
	}
	return runtime;
}

export function configurePiRuntime(rt: ModelRuntime | null): void {
	configuredExtensionPaths = [];
	configuredSessionExtensionExclusions = [];
	if (!rt) {
		activeGeneration = null;
		return;
	}
	guardHiddenProviders(rt);
	const providerStatus = captureProviderStatus(rt);
	activeGeneration = Promise.resolve({
		id: nextGenerationId++,
		runtime: rt,
		providerStatusIds: providerStatus.ids,
		providerStatusNames: providerStatus.names,
		opaqueProviderIds: new Set<string>(),
		extensionProviderIds: new Set<string>(),
		additionalExtensionPaths: [],
		excludedSessionExtensionPaths: [],
	});
}

export function configurePiRuntimeFactory(
	factory?: (additionalExtensionPaths: readonly string[]) => Promise<ModelRuntime>,
): void {
	runtimeFactory = factory
		? async (additionalExtensionPaths) => {
				const runtime = guardHiddenProviders(await factory(additionalExtensionPaths));
				await generationInitializer(runtime);
				const providerStatus = captureProviderStatus(runtime);
				return {
					runtime,
					providerStatusIds: providerStatus.ids,
					providerStatusNames: providerStatus.names,
					opaqueProviderIds: new Set<string>(),
					extensionProviderIds: new Set<string>(),
				};
			}
		: createRuntimeWithExtensions;
}

export function configurePiRuntimeGenerationInitializer(
	initializer?: PiRuntimeGenerationInitializer,
): void {
	if (activeGeneration) throw new Error("PI runtime already initialized");
	generationInitializer = initializer ?? (() => {});
}

export function configurePiRuntimeSessionExtensionExclusions(paths: readonly string[]): void {
	if (activeGeneration) throw new Error("PI runtime already initialized");
	configuredSessionExtensionExclusions = [...new Set(paths)];
}

let installedExtensionFactorySource: () => InlineExtension[] = () => [];

/** Supplies installed extensions' server halves to the catalog passes. */
export function configureInstalledExtensionFactories(source?: () => InlineExtension[]): void {
	installedExtensionFactorySource = source ?? (() => []);
}

async function createRuntimeOfflineByDefault(): Promise<ModelRuntime> {
	const prior = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	try {
		return await ModelRuntime.create({ allowModelNetwork: false });
	} finally {
		if (prior === undefined) delete process.env.PI_OFFLINE;
		else process.env.PI_OFFLINE = prior;
	}
}

async function createRuntimeWithExtensions(
	additionalExtensionPaths: readonly string[],
	excludedSessionExtensionPaths: readonly string[],
): Promise<PreparedRuntime> {
	await advancePiExtensionCache(getAgentDir());
	const runtime = guardHiddenProviders(await createRuntimeOfflineByDefault());
	await generationInitializer(runtime);
	const providerStatus = captureProviderStatus(runtime);
	const priorRegistrations = new Map(
		runtime.getRegisteredProviderIds().map((id) => [
			id,
			{
				provider: runtime.getRegisteredNativeProvider(id),
				registration: runtime.getRegisteredProviderConfig(id),
			},
		]),
	);
	const services = await withForcedJitiTransform(() =>
		createAgentSessionServices({
			cwd: getAgentDir(),
			settingsManager: createPiSettings(getAgentDir(), getAgentDir(), { packages: "none" }),
			modelRuntime: runtime,
			resourceLoaderOptions: {
				noExtensions: true,
				additionalExtensionPaths: [...additionalExtensionPaths],
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
				noContextFiles: true,
			},
		}),
	);
	const extensionErrors = services.resourceLoader.getExtensions().errors;
	if (
		extensionErrors.length > 0 ||
		services.diagnostics.some((diagnostic) => diagnostic.type === "error")
	) {
		throw new Error("PI runtime extension loading failed");
	}
	const postExtensionProviderStatus = captureProviderStatus(runtime);
	const opaqueProviderIds = new Set(
		additionalExtensionPaths.length > 0
			? [
					...[...postExtensionProviderStatus.ids].filter((id) => !providerStatus.ids.has(id)),
					...runtime.getRegisteredProviderIds().filter((id) => {
						const prior = priorRegistrations.get(id);
						return (
							!prior ||
							prior.provider !== runtime.getRegisteredNativeProvider(id) ||
							prior.registration !== runtime.getRegisteredProviderConfig(id)
						);
					}),
				]
			: [],
	);
	const deadline = Date.now() + EXTENSION_LOAD_TIMEOUT_MS;
	const userProviders = await registerUserExtensionProviders(
		runtime,
		[...additionalExtensionPaths, ...excludedSessionExtensionPaths],
		deadline,
	);
	const installedProviders = await registerInstalledExtensionProviders(runtime, deadline, {
		virtualModels: false,
	});
	if (userProviders.applied + installedProviders.applied > 0) {
		await refreshProviderCatalog(runtime, deadline);
	}
	const extensionProviderIds = new Set([
		...userProviders.registered,
		...installedProviders.registered,
	]);
	return {
		runtime,
		providerStatusIds: providerStatus.ids,
		providerStatusNames: providerStatus.names,
		opaqueProviderIds,
		extensionProviderIds,
	};
}

function settleWithin<T>(task: Promise<T>, ms: number): Promise<T | undefined> {
	return new Promise((settle, fail) => {
		const timer = setTimeout(() => settle(undefined), ms);
		void task.then(
			(value) => {
				clearTimeout(timer);
				settle(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				fail(error);
			},
		);
	});
}

async function loadUserExtensions(excludedPaths: readonly string[]): Promise<LoadExtensionsResult> {
	const agentDir = getAgentDir();
	const { extensions } = await new DefaultPackageManager({
		cwd: agentDir,
		agentDir,
		settingsManager: createPiSettings(agentDir, agentDir, {
			projectTrusted: false,
			packages: "enabled",
		}),
	}).resolve(async () => "skip");
	const excluded = new Set(excludedPaths.map(piResourcePathKey));
	const loader = new DefaultResourceLoader({
		cwd: agentDir,
		agentDir,
		settingsManager: createPiSettings(agentDir, agentDir, {
			projectTrusted: false,
			packages: "none",
		}),
		noExtensions: true,
		additionalExtensionPaths: extensions
			.filter((resource) => resource.enabled && !excluded.has(piResourcePathKey(resource.path)))
			.map((resource) => resource.path),
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await loader.reload();
	return loader.getExtensions();
}

interface ExtensionProviderPass {
	readonly applied: number;
	readonly registered: ReadonlySet<string>;
}

const NO_EXTENSION_PROVIDERS: ExtensionProviderPass = { applied: 0, registered: new Set() };

function applyPendingProviderRegistrations(
	runtime: ModelRuntime,
	loaded: LoadExtensionsResult,
	{ virtualModels = true }: { virtualModels?: boolean } = {},
): { applied: number; failures: number; registered: ReadonlySet<string> } {
	let failures = 0;
	let applied = 0;
	const registered = new Set<string>();
	const register = (apply: () => void, providerId?: string): void => {
		try {
			apply();
			applied += 1;
			if (providerId !== undefined) registered.add(providerId);
		} catch {
			failures += 1;
		}
	};
	for (const { name, config } of loaded.runtime.pendingProviderRegistrations) {
		register(() => runtime.registerProvider(name, config), name);
	}
	for (const { provider } of loaded.runtime.pendingNativeProviderRegistrations) {
		register(() => runtime.registerNativeProvider(provider), provider.id);
	}
	if (virtualModels) {
		for (const { definition } of loaded.runtime.pendingVirtualModelRegistrations) {
			register(() => runtime.registerVirtualModel(definition));
		}
	}
	return { applied, failures, registered };
}

async function refreshProviderCatalog(runtime: ModelRuntime, deadline: number): Promise<void> {
	try {
		const refreshed = await settleWithin(
			runtime.refresh({ allowNetwork: false }).then(() => true),
			Math.max(0, deadline - Date.now()),
		);
		if (!refreshed) log.warn("extension provider catalog refresh exceeded the deadline");
	} catch {
		log.warn("extension provider catalog refresh failed");
	}
}

async function registerUserExtensionProviders(
	runtime: ModelRuntime,
	excludedPaths: readonly string[],
	deadline: number,
): Promise<ExtensionProviderPass> {
	let loaded: LoadExtensionsResult | undefined;
	try {
		loaded = await settleWithin(
			loadUserExtensions(excludedPaths),
			Math.max(0, deadline - Date.now()),
		);
	} catch (error) {
		log.warn("user extensions could not be loaded for the model catalog", error);
		return NO_EXTENSION_PROVIDERS;
	}
	if (!loaded) {
		log.warn(
			`user extension loading exceeded ${EXTENSION_LOAD_TIMEOUT_MS}ms; their providers join the catalog when a chat loads them`,
		);
		return NO_EXTENSION_PROVIDERS;
	}
	const { applied, failures, registered } = applyPendingProviderRegistrations(runtime, loaded);
	const total = loaded.errors.length + failures;
	if (total > 0) {
		log.warn(
			`user extensions: ${total} load or registration failure(s) skipped for the model catalog`,
		);
	}
	return { applied, registered };
}

async function loadInstalledServerHalves(
	factories: readonly InlineExtension[],
): Promise<LoadExtensionsResult> {
	const agentDir = getAgentDir();
	const loader = new DefaultResourceLoader({
		cwd: agentDir,
		agentDir,
		settingsManager: createPiSettings(agentDir, agentDir, {
			projectTrusted: false,
			packages: "none",
		}),
		noExtensions: true,
		extensionFactories: [...factories],
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await loader.reload();
	return loader.getExtensions();
}

function installedHalfGroups(factories: readonly InlineExtension[]): InlineExtension[][] {
	const groups = new Map<string, InlineExtension[]>();
	factories.forEach((factory, index) => {
		const name = typeof factory === "function" ? `#${index}` : factory.name.replace(/#\d+$/, "");
		const group = groups.get(name);
		if (group) group.push(factory);
		else groups.set(name, [factory]);
	});
	return [...groups.values()];
}

interface InstalledHalfPass {
	readonly applied: number;
	readonly failures: number;
	readonly registered: ReadonlySet<string>;
	readonly missed: boolean;
}

async function registerInstalledHalf(
	runtime: ModelRuntime,
	factories: readonly InlineExtension[],
	deadline: number,
	options?: { virtualModels?: boolean },
): Promise<InstalledHalfPass> {
	let loaded: LoadExtensionsResult | undefined;
	try {
		loaded = await settleWithin(
			loadInstalledServerHalves(factories),
			Math.max(0, deadline - Date.now()),
		);
	} catch (error) {
		log.warn("an installed extension could not be loaded for the model catalog", error);
		return { applied: 0, failures: 1, registered: new Set(), missed: false };
	}
	if (!loaded) return { applied: 0, failures: 0, registered: new Set(), missed: true };
	const { applied, failures, registered } = applyPendingProviderRegistrations(
		runtime,
		loaded,
		options,
	);
	return {
		applied,
		failures: failures + loaded.errors.length,
		registered,
		missed: false,
	};
}

async function registerInstalledExtensionProviders(
	runtime: ModelRuntime,
	deadline: number,
	options?: { virtualModels?: boolean },
): Promise<ExtensionProviderPass> {
	const groups = installedHalfGroups(installedExtensionFactorySource());
	if (groups.length === 0) return NO_EXTENSION_PROVIDERS;
	const passes = await Promise.all(
		groups.map((factories) => registerInstalledHalf(runtime, factories, deadline, options)),
	);
	let applied = 0;
	let failures = 0;
	let missed = 0;
	const registered = new Set<string>();
	for (const pass of passes) {
		applied += pass.applied;
		failures += pass.failures;
		missed += pass.missed ? 1 : 0;
		for (const id of pass.registered) registered.add(id);
	}
	if (failures > 0) {
		log.warn(
			`installed extensions: ${failures} load or registration failure(s) skipped for the model catalog`,
		);
	}
	if (missed > 0) {
		log.warn(
			`installed extensions: ${missed} server half(es) ran out of the ${EXTENSION_LOAD_TIMEOUT_MS}ms catalog deadline; their providers join the catalog when a chat loads them`,
		);
	}
	return { applied, registered };
}

async function createGeneration(paths: readonly string[]): Promise<PiRuntimeGeneration> {
	const additionalExtensionPaths = [...new Set(paths)];
	const excludedSessionExtensionPaths = [...configuredSessionExtensionExclusions];
	const prepared = await runtimeFactory(additionalExtensionPaths, excludedSessionExtensionPaths);
	return {
		id: nextGenerationId++,
		runtime: prepared.runtime,
		providerStatusIds: prepared.providerStatusIds,
		providerStatusNames: prepared.providerStatusNames,
		opaqueProviderIds: prepared.opaqueProviderIds,
		extensionProviderIds: prepared.extensionProviderIds,
		additionalExtensionPaths,
		excludedSessionExtensionPaths,
	};
}

export function getPiRuntimeGeneration(): Promise<PiRuntimeGeneration> {
	if (!activeGeneration) {
		const created = createGeneration(configuredExtensionPaths);
		activeGeneration = created;
		created.catch(() => {
			if (activeGeneration === created) activeGeneration = null;
		});
	}
	return activeGeneration;
}

export async function getPiRuntime(): Promise<ModelRuntime> {
	return (await getPiRuntimeGeneration()).runtime;
}

/** Settle in-flight credential writes on the active generation and `others`; never creates a generation. */
export async function settlePiCredentialWrites(others: Iterable<ModelRuntime> = []): Promise<void> {
	const runtimes = new Set(others);
	if (activeGeneration) {
		try {
			runtimes.add((await activeGeneration).runtime);
		} catch {}
	}
	await Promise.allSettled([...runtimes].map((runtime) => runtime.settleCredentialWrites()));
}

export async function preparePiRuntimeGeneration(
	additionalExtensionPaths: readonly string[],
): Promise<PreparePiRuntimeGenerationResult> {
	try {
		return { outcome: "prepared", generation: await createGeneration(additionalExtensionPaths) };
	} catch {
		return { outcome: "failed", reason: "candidate-failed" };
	}
}

export function activatePiRuntimeGeneration(generation: PiRuntimeGeneration): void {
	configuredExtensionPaths = generation.additionalExtensionPaths;
	configuredSessionExtensionExclusions = generation.excludedSessionExtensionPaths;
	activeGeneration = Promise.resolve(generation);
}

let installedProviderChain: Promise<void> = Promise.resolve();

async function applyInstalledExtensionProviders(): Promise<boolean> {
	// A swap drops this pass's registrations; retry once against the generation that replaced it.
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const active = activeGeneration;
		const generation = await active?.catch(() => undefined);
		if (!generation) return false;
		const deadline = Date.now() + EXTENSION_LOAD_TIMEOUT_MS;
		// A virtual model's route binds the loader's session ctx, so only a chat's loader may register one.
		const pass = await registerInstalledExtensionProviders(generation.runtime, deadline, {
			virtualModels: false,
		});
		if (pass.applied === 0) return false;
		await refreshProviderCatalog(generation.runtime, deadline);
		if (activeGeneration !== active) continue;
		activeGeneration = Promise.resolve({
			...generation,
			extensionProviderIds: new Set([...generation.extensionProviderIds, ...pass.registered]),
		});
		return true;
	}
	log.warn("installed extension providers were dropped while the runtime generation kept changing");
	return false;
}

/** Adds providers installed server halves registered since the catalog was built; answers whether it did. */
export function refreshInstalledExtensionProviders(): Promise<boolean> {
	const pass = installedProviderChain.then(applyInstalledExtensionProviders);
	installedProviderChain = pass.then(
		() => undefined,
		() => undefined,
	);
	return pass;
}

export type AvailableModelsRuntime = ModelAvailabilityRuntime;

export function settledAvailableModels(
	runtime: AvailableModelsRuntime,
): ReturnType<ModelRuntime["getAvailableSnapshot"]> {
	return accountAvailableModels(runtime);
}

export type CatalogRefreshRuntime = Pick<ModelRuntime, "refresh">;

export interface CatalogRefreshOutcome {
	completed: boolean;
}

const inflightCatalogRefresh = new WeakMap<
	CatalogRefreshRuntime,
	{ task: Promise<void>; force: boolean }
>();

const CATALOG_REFRESH_TIMEOUT_MS = 15_000;

export function refreshCatalogs(
	runtime: CatalogRefreshRuntime,
	{ force = false }: { force?: boolean } = {},
): Promise<CatalogRefreshOutcome> {
	if (process.env.PI_OFFLINE) return Promise.resolve({ completed: true });
	const existing = inflightCatalogRefresh.get(runtime);
	if (existing && (existing.force || !force)) return withDeadline(existing.task);
	const started = existing
		? existing.task.then(() => runCatalogRefresh(runtime, force))
		: runCatalogRefresh(runtime, force);
	const task: Promise<void> = started.finally(() => {
		if (inflightCatalogRefresh.get(runtime)?.task === task) {
			inflightCatalogRefresh.delete(runtime);
		}
	});
	inflightCatalogRefresh.set(runtime, { task, force });
	return withDeadline(task);
}

function withDeadline(task: Promise<void>): Promise<CatalogRefreshOutcome> {
	return new Promise<CatalogRefreshOutcome>((resolve) => {
		const timer = setTimeout(() => {
			log.warn(
				`model catalog refresh exceeded ${CATALOG_REFRESH_TIMEOUT_MS}ms; serving cached catalogs`,
			);
			resolve({ completed: false });
		}, CATALOG_REFRESH_TIMEOUT_MS);
		timer.unref?.();
		void task.then(() => {
			clearTimeout(timer);
			resolve({ completed: true });
		});
	});
}

function runCatalogRefresh(runtime: CatalogRefreshRuntime, force: boolean): Promise<void> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), CATALOG_REFRESH_TIMEOUT_MS);
	timer.unref?.();
	return runtime
		.refresh({ allowNetwork: true, force, signal: controller.signal })
		.then((result) => {
			if (result.aborted) {
				log.warn(
					`model catalog refresh timed out after ${CATALOG_REFRESH_TIMEOUT_MS}ms; serving cached catalogs`,
				);
			} else if (result.errors.size > 0) {
				log.warn(`model catalog refresh: ${result.errors.size} provider(s) failed`);
			}
		})
		.catch(() => {
			log.warn("model catalog refresh failed");
		})
		.finally(() => clearTimeout(timer));
}

export function refreshCatalogsDetached(runtime: CatalogRefreshRuntime): void {
	void refreshCatalogs(runtime);
}
