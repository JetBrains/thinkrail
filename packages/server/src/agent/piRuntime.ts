import type { AnyModel, AuthResult } from "@earendil-works/pi-ai";
import {
	createAgentSessionServices,
	DefaultPackageManager,
	DefaultResourceLoader,
	type ExtensionFactory,
	getAgentDir,
	type InlineExtension,
	type LoadExtensionsResult,
	ModelRuntime,
	type ModelRuntimeAuthOverrides,
} from "@earendil-works/pi-coding-agent";
import { EXTENSION_LOAD_TIMEOUT_MS, withForcedJitiTransform } from "../extensions";
import { logger } from "../log";
import type { InstalledExtensionHalf } from "./extensions";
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

let installedExtensionHalfSource: () => readonly InstalledExtensionHalf[] = () => [];
/** The installed set and enablement the shared catalog was last built from; grows on each change. */
let installedProviderRevision = 0;
let installedProviderSnapshot: string | undefined;
/** Bumped when the source is rewired, so a pass discovered under a stopped server never applies. */
let installedProviderSeam = 0;
/** The revision each runtime's installed-provider pass saw, so activation can tell a stale catalog. */
const installedProviderRevisions = new WeakMap<ModelRuntime, number>();

/** Supplies installed extensions' server halves to the catalog passes. */
export function configureInstalledExtensionHalves(
	source?: () => readonly InstalledExtensionHalf[],
): void {
	installedExtensionHalfSource = source ?? (() => []);
}

/** Returns the installed-half source to its default and aborts any pass discovered under it. */
export function resetInstalledExtensionHalves(): void {
	installedExtensionHalfSource = () => [];
	installedProviderSnapshot = undefined;
	installedProviderRevision = 0;
	installedProviderSeam += 1;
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
	// Both discovery paths start at once so a stalled user extension cannot starve the installed halves.
	const userLoad = loadUserExtensionProviders(
		[...additionalExtensionPaths, ...excludedSessionExtensionPaths],
		deadline,
	);
	const installedLoads = startInstalledHalfLoads(deadline);
	const user = await userLoad;
	const loads = await Promise.all(installedLoads.loads);
	const installed = installedHalfQueues(runtime, loads);
	// A chat's loader queues user files before inline factories, so a half's `unregisterProvider` also
	// drops an earlier user extension's queued provider.
	const userQueues: ProviderQueue[] = user
		? [{ registrations: user.runtime, virtualModels: true, exclude: installed.cancelled }]
		: [];
	// One pass for both sources: pi's session services apply every ordinary registration before any native
	// one across all the factories a loader holds, so a native user provider outranks an ordinary installed
	// one and the catalog keeps the provider a chat binds.
	const counts = applyProviderQueues(runtime, [...userQueues, ...installed.queues]);
	const userProviders = sumProviderQueues(counts.slice(0, userQueues.length));
	const installedProviders = sumProviderQueues(counts.slice(userQueues.length));
	installedProviderRevisions.set(runtime, installedLoads.revision);
	logUserExtensionCounts(user, userProviders);
	logInstalledHalfCounts(installed, installedProviders);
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

type ProviderRegistrations = Pick<
	LoadExtensionsResult["runtime"],
	| "pendingProviderRegistrations"
	| "pendingNativeProviderRegistrations"
	| "pendingVirtualModelRegistrations"
>;

interface ProviderQueue {
	readonly registrations: ProviderRegistrations;
	/** Only the user set's own loader may register an extension virtual model. */
	readonly virtualModels: boolean;
	/** Ids a later half cancelled in its own loader, as one chat loader would have dropped them. */
	readonly exclude: ReadonlySet<string>;
}

const NO_CANCELLATIONS: ReadonlySet<string> = new Set<string>();

interface ProviderQueueCounts {
	applied: number;
	failures: number;
	registered: Set<string>;
}

/**
 * Applies queues in pi's own order — every ordinary registration, then every native one, then virtual
 * models — keeping queue order inside each phase, so the catalog matches what a chat loader holding the
 * same factories binds: a native registration outranks an ordinary one even across sources.
 */
function applyProviderQueues(
	runtime: ModelRuntime,
	queues: readonly ProviderQueue[],
	{ keepRegisteredNative = false }: { keepRegisteredNative?: boolean } = {},
): ProviderQueueCounts[] {
	const pairs = queues.map((queue): { queue: ProviderQueue; counts: ProviderQueueCounts } => ({
		queue,
		counts: { applied: 0, failures: 0, registered: new Set<string>() },
	}));
	const register = (counts: ProviderQueueCounts, apply: () => void, providerId?: string): void => {
		try {
			apply();
			counts.applied += 1;
			if (providerId !== undefined) counts.registered.add(providerId);
		} catch {
			counts.failures += 1;
		}
	};
	for (const { queue, counts } of pairs) {
		for (const { name, config } of queue.registrations.pendingProviderRegistrations) {
			if (queue.exclude.has(name)) continue;
			// pi applies native registrations last, so a later pass must not overturn that precedence.
			if (keepRegisteredNative && runtime.getRegisteredNativeProvider(name) !== undefined) continue;
			register(counts, () => runtime.registerProvider(name, config), name);
		}
	}
	for (const { queue, counts } of pairs) {
		for (const { provider } of queue.registrations.pendingNativeProviderRegistrations) {
			if (queue.exclude.has(provider.id)) continue;
			register(counts, () => runtime.registerNativeProvider(provider), provider.id);
		}
	}
	for (const { queue, counts } of pairs) {
		if (!queue.virtualModels) continue;
		for (const { definition } of queue.registrations.pendingVirtualModelRegistrations) {
			register(counts, () => runtime.registerVirtualModel(definition));
		}
	}
	return pairs.map(({ counts }) => counts);
}

function sumProviderQueues(results: readonly ProviderQueueCounts[]): ProviderQueueCounts {
	const total: ProviderQueueCounts = { applied: 0, failures: 0, registered: new Set<string>() };
	for (const result of results) {
		total.applied += result.applied;
		total.failures += result.failures;
		for (const id of result.registered) total.registered.add(id);
	}
	return total;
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

async function loadUserExtensionProviders(
	excludedPaths: readonly string[],
	deadline: number,
): Promise<LoadExtensionsResult | undefined> {
	try {
		const loaded = await settleWithin(
			loadUserExtensions(excludedPaths),
			Math.max(0, deadline - Date.now()),
		);
		if (!loaded) {
			log.warn(
				`user extension loading exceeded ${EXTENSION_LOAD_TIMEOUT_MS}ms; their providers join the catalog when a chat loads them`,
			);
		}
		return loaded;
	} catch (error) {
		log.warn("user extensions could not be loaded for the model catalog", error);
		return undefined;
	}
}

/** Wraps every factory so a half's `unregisterProvider` stays visible despite its own loader. */
function recordingCancellations(
	factories: readonly InlineExtension[],
	cancelled: Set<string>,
): InlineExtension[] {
	const wrap =
		(factory: ExtensionFactory): ExtensionFactory =>
		(pi) =>
			factory({
				...pi,
				unregisterProvider: (name: string) => {
					cancelled.add(name);
					pi.unregisterProvider(name);
				},
			});
	return factories.map((factory) =>
		typeof factory === "function" ? wrap(factory) : { ...factory, factory: wrap(factory.factory) },
	);
}

async function loadInstalledServerHalf(
	factories: readonly InlineExtension[],
): Promise<{ result: LoadExtensionsResult; cancelled: ReadonlySet<string> }> {
	const agentDir = getAgentDir();
	const cancelled = new Set<string>();
	const loader = new DefaultResourceLoader({
		cwd: agentDir,
		agentDir,
		settingsManager: createPiSettings(agentDir, agentDir, {
			projectTrusted: false,
			packages: "none",
		}),
		noExtensions: true,
		extensionFactories: recordingCancellations(factories, cancelled),
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await loader.reload();
	return { result: loader.getExtensions(), cancelled };
}

interface InstalledHalfLoad {
	readonly half: InstalledExtensionHalf;
	readonly loaded?: LoadExtensionsResult;
	readonly failures: number;
	readonly missed: boolean;
	readonly cancelled: ReadonlySet<string>;
}

async function loadInstalledHalf(
	half: InstalledExtensionHalf,
	deadline: number,
): Promise<InstalledHalfLoad> {
	let loaded: { result: LoadExtensionsResult; cancelled: ReadonlySet<string> } | undefined;
	try {
		loaded = await settleWithin(
			loadInstalledServerHalf(half.factories),
			Math.max(0, deadline - Date.now()),
		);
	} catch (error) {
		log.warn("an installed extension could not be loaded for the model catalog", error);
		return { half, failures: 1, missed: false, cancelled: new Set() };
	}
	if (!loaded) return { half, failures: 0, missed: true, cancelled: new Set() };
	return {
		half,
		loaded: loaded.result,
		failures: loaded.result.errors.length,
		missed: false,
		cancelled: loaded.cancelled,
	};
}

/** The registry entry identity of every half the source currently offers, keyed by name. */
function currentInstalledHalves(): Map<string, string> {
	return new Map(installedExtensionHalfSource().map((half) => [half.name, half.identity]));
}

/** Bumps the catalog revision when the installed set, its enablement or a replacement under a name differs. */
function recordInstalledProviderSnapshot(halves: readonly InstalledExtensionHalf[]): number {
	const snapshot = halves.map((half) => `${half.name}\u0000${half.identity}`).join("\n");
	if (installedProviderSnapshot !== undefined && installedProviderSnapshot !== snapshot) {
		installedProviderRevision += 1;
	}
	installedProviderSnapshot = snapshot;
	return installedProviderRevision;
}

interface InstalledHalfLoads {
	readonly revision: number;
	readonly loads: readonly Promise<InstalledHalfLoad>[];
}

/**
 * Starts one bounded load per installed half, side by side, and records the revision they will reflect;
 * a half the target runtime already applied is not loaded again.
 */
function startInstalledHalfLoads(deadline: number, runtime?: ModelRuntime): InstalledHalfLoads {
	const halves = installedExtensionHalfSource();
	const revision = recordInstalledProviderSnapshot(halves);
	const applied = runtime ? appliedInstalledHalves.get(runtime) : undefined;
	const toLoad = applied ? halves.filter((half) => !applied.has(halfKey(half))) : halves;
	return { revision, loads: toLoad.map((half) => loadInstalledHalf(half, deadline)) };
}

interface InstalledHalfQueues {
	readonly queues: ProviderQueue[];
	readonly failures: number;
	readonly missed: number;
	readonly cancelled: ReadonlySet<string>;
}

/** Halves already replayed on each runtime, so a later pass never undoes what a chat registered there. */
const appliedInstalledHalves = new WeakMap<ModelRuntime, Set<string>>();

function halfKey(half: InstalledExtensionHalf): string {
	return `${half.name}\u0000${half.identity}`;
}

/**
 * Keeps a queue only while its half is still the registry entry it loaded from and that entry has not
 * applied to this runtime yet, and folds a later half's cancellations over the earlier queues.
 */
function installedHalfQueues(
	runtime: ModelRuntime,
	loads: readonly InstalledHalfLoad[],
): InstalledHalfQueues {
	const current = currentInstalledHalves();
	const applied = appliedInstalledHalves.get(runtime) ?? new Set<string>();
	const fresh: { loaded: LoadExtensionsResult; cancelled: ReadonlySet<string> }[] = [];
	let failures = 0;
	let missed = 0;
	for (const load of loads) {
		failures += load.failures;
		if (load.missed) missed += 1;
		if (load.loaded === undefined) continue;
		if (current.get(load.half.name) !== load.half.identity) continue;
		if (applied.has(halfKey(load.half))) continue;
		applied.add(halfKey(load.half));
		fresh.push({ loaded: load.loaded, cancelled: load.cancelled });
	}
	appliedInstalledHalves.set(runtime, applied);
	// A chat loads every half into one loader, where a later half's `unregisterProvider` drops an earlier
	// half's queued registration; the split loaders hide that, so the captures fold in registry order here.
	const laterCancels = fresh.map(() => new Set<string>());
	const cancelled = new Set<string>();
	for (let index = fresh.length - 1; index >= 0; index -= 1) {
		const suffix = laterCancels[index];
		if (suffix) for (const id of cancelled) suffix.add(id);
		const load = fresh[index];
		if (load) for (const id of load.cancelled) cancelled.add(id);
	}
	const queues: ProviderQueue[] = fresh.map((load, index) => ({
		registrations: load.loaded.runtime,
		virtualModels: false,
		exclude: laterCancels[index] ?? NO_CANCELLATIONS,
	}));
	return { queues, failures, missed, cancelled };
}

function logUserExtensionCounts(
	loaded: LoadExtensionsResult | undefined,
	counts: ProviderQueueCounts,
): void {
	const total = (loaded?.errors.length ?? 0) + counts.failures;
	if (total > 0) {
		log.warn(
			`user extensions: ${total} load or registration failure(s) skipped for the model catalog`,
		);
	}
}

function logInstalledHalfCounts(
	{ failures, missed }: InstalledHalfQueues,
	counts: ProviderQueueCounts,
): void {
	if (failures + counts.failures > 0) {
		log.warn(
			`installed extensions: ${failures + counts.failures} load or registration failure(s) skipped for the model catalog`,
		);
	}
	if (missed > 0) {
		log.warn(
			`installed extensions: ${missed} server half(es) ran out of the ${EXTENSION_LOAD_TIMEOUT_MS}ms catalog deadline; their providers join the catalog when a chat loads them`,
		);
	}
}

function applyInstalledHalfLoads(
	runtime: ModelRuntime,
	loads: readonly InstalledHalfLoad[],
	revision: number,
): ExtensionProviderPass {
	const installed = installedHalfQueues(runtime, loads);
	// A later pass must not overturn a native registration pi applied last for the same id.
	const counts = sumProviderQueues(
		applyProviderQueues(runtime, installed.queues, { keepRegisteredNative: true }),
	);
	installedProviderRevisions.set(runtime, revision);
	logInstalledHalfCounts(installed, counts);
	return { applied: counts.applied, registered: counts.registered };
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
	const builtFrom = installedProviderRevisions.get(generation.runtime);
	if (builtFrom !== undefined && builtFrom !== installedProviderRevision) {
		// The candidate's catalog predates the installed set it now serves; refresh the generation that replaced it.
		void refreshInstalledExtensionProviders().catch((error: unknown) => {
			log.warn("installed extension providers could not be refreshed", error);
		});
	}
}

let installedProviderChain: Promise<void> = Promise.resolve();
let installedProviderPublisher: (() => void) | null = null;

/** Called after a late pass applied providers, so the host can publish `provider.changed`. */
export function setInstalledProviderPublisher(publisher: (() => void) | null): void {
	installedProviderPublisher = publisher;
}

async function applyInstalledExtensionProviders(): Promise<boolean> {
	// A swap during discovery retries against the generation that replaced it; nothing is replayed on a
	// runtime live chats have retained, where a new registration would change their model list.
	const seam = installedProviderSeam;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const active = activeGeneration;
		const generation = await active?.catch(() => undefined);
		if (!generation || installedProviderSeam !== seam) return false;
		const deadline = Date.now() + EXTENSION_LOAD_TIMEOUT_MS;
		const started = startInstalledHalfLoads(deadline, generation.runtime);
		const loads = await Promise.all(started.loads);
		if (installedProviderSeam !== seam) return false;
		if (activeGeneration !== active) continue;
		const pass = applyInstalledHalfLoads(generation.runtime, loads, started.revision);
		if (pass.applied === 0) return false;
		await refreshProviderCatalog(generation.runtime, deadline);
		if (installedProviderSeam !== seam) return false;
		if (activeGeneration !== active) continue;
		activeGeneration = Promise.resolve({
			...generation,
			extensionProviderIds: new Set([...generation.extensionProviderIds, ...pass.registered]),
		});
		installedProviderPublisher?.();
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
