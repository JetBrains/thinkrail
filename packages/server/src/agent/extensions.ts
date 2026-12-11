import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
	createSyntheticSourceInfo,
	DefaultPackageManager,
	DefaultResourceLoader,
	type ExtensionAPI,
	type ExtensionFactory,
	getAgentDir,
	type InlineExtension,
	type LoadExtensionsResult,
	type PathMetadata,
	parseFrontmatter,
	type ResourceDiagnostic,
	type ResourceLoader,
	type SettingsManager,
	type Skill,
} from "@earendil-works/pi-coding-agent";
import type {
	ExtensionSettingValues,
	SkillCatalogEntry,
	SlashArgumentCompletion,
	SlashCommandInfo,
} from "@thinkrail/contracts";
import specGraphExtension, { SPEC_SECTION } from "pi-spec-graph";
import {
	extensionSkillRoots,
	type HostSessionServices,
	omitDisabledRegistryExtensions,
	omitSupersededPackages,
	packageNameOf,
	preferRegistryTools,
	registryInlineExtensions,
	type ServerExtensionEntry,
	STAGED_HOST_SKILLS_ROUTE,
	serverExtensions,
	supersedablePackagesIn,
	supersedingExtension,
} from "../extensions";
import { type BundledTrashHelpers, setBundledTrashHelpers } from "../trash";
import { artifactsGuard } from "./artifactsGuard";
import { continueInWorkspaceExtension } from "./continueTool";
import { headlessSearchPolicy } from "./headlessSearch";
import { oversizedImageGuard } from "./imageGuard";
import {
	createPiSettings,
	disabledPackages,
	piResourcePathKey,
	recordLoadedExtensions,
	setDisabledPackagesResolver,
} from "./packages";

export { disabledPackages, setDisabledPackagesResolver };

import { projectToolsExtension } from "./projectTools";
import { requestReviewExtension } from "./requestReviewTool";
import { reviewToolExtension } from "./reviewTool";
import { decideSkill, type SkillAdmissionContext, sourceMayLoad } from "./skillAdmission";
import { skillCarryover } from "./skillCarryover";
import { skillCatalog } from "./skillCatalog";
import {
	type CompatibilitySkillSource,
	candidateCompatibilitySkillRoots,
	discoverCompatibilitySkillSources,
} from "./skillSources";
import { setTitleExtension } from "./titleTool";
import { workspaceToolsExtension } from "./workspaceTools";

export type BundledExtensionFactory = ExtensionFactory;

export interface BundledExtensions {
	factories: BundledExtensionFactory[];
	skillsDir: string;
	trashHelpers: BundledTrashHelpers;
}

let bundled: BundledExtensions | undefined;

export async function registerBundledRuntime(extensions: BundledExtensions): Promise<void> {
	bundled = extensions;
	setBundledTrashHelpers(extensions.trashHelpers);
	const [{ registerBunOAuthFlows }, { bedrockProviderModule }, { setBedrockProviderModule }] =
		await Promise.all([
			import("@earendil-works/pi-ai/bun-oauth"),
			import("@earendil-works/pi-ai/bedrock-provider"),
			import("@earendil-works/pi-ai/compat"),
		]);
	registerBunOAuthFlows();
	setBedrockProviderModule(bedrockProviderModule);
}

let devPaths: { extensionPaths: string[]; hostSkillPaths: string[] } | undefined;
function resolveDevPaths(): { extensionPaths: string[]; hostSkillPaths: string[] } {
	if (devPaths) return devPaths;
	const require = createRequire(import.meta.url);
	const specGraphPath = require.resolve("pi-spec-graph/index.ts");
	const workflowPath = require.resolve("pi-thinkrail-workflow/index.ts");
	const todosPath = require.resolve("pi-todos/index.ts");
	devPaths = {
		extensionPaths: [specGraphPath, workflowPath, todosPath],
		hostSkillPaths: [
			join(dirname(specGraphPath), "skills"),
			join(dirname(workflowPath), "skills"),
			join(dirname(todosPath), "skills"),
			fileURLToPath(new URL("../../skills", import.meta.url)),
		],
	};
	return devPaths;
}

function isUnderPath(path: string, root: string): boolean {
	const normalizedPath = resolve(path);
	const normalizedRoot = resolve(root);
	return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}${sep}`);
}

function relabelAliasProvenance(skill: Skill, sources: CompatibilitySkillSource[]): Skill {
	if (skill.sourceInfo.scope !== "temporary") return skill;
	const source = sources.find((candidate) => isUnderPath(skill.filePath, candidate.path));
	if (!source) return skill;
	return {
		...skill,
		sourceInfo: createSyntheticSourceInfo(skill.filePath, {
			source: source.provider,
			scope: source.scope,
			origin: "top-level",
			baseDir: source.path,
		}),
	};
}

const devExtensionSkillRoots = new WeakMap<ServerExtensionEntry, readonly string[]>();
function skillRootsOf(entry: ServerExtensionEntry): readonly string[] {
	const skillsDir = bundled?.skillsDir;
	if (skillsDir !== undefined) return extensionSkillRoots(entry, skillsDir);
	let roots = devExtensionSkillRoots.get(entry);
	if (!roots) {
		roots = extensionSkillRoots(entry);
		devExtensionSkillRoots.set(entry, roots);
	}
	return roots;
}

function extensionSkillRootsByName(): ReadonlyMap<string, readonly string[]> {
	return new Map(serverExtensions().map((entry) => [entry.extension.name, skillRootsOf(entry)]));
}

function extensionSkillPaths(include: (name: string) => boolean): string[] {
	return [...extensionSkillRootsByName()].flatMap(([name, roots]) => (include(name) ? roots : []));
}

function bundledSkillPaths(disabled: ReadonlySet<string> = new Set()): string[] {
	const host = bundled
		? [join(bundled.skillsDir, STAGED_HOST_SKILLS_ROUTE)]
		: resolveDevPaths().hostSkillPaths;
	return [...host, ...extensionSkillPaths((name) => !disabled.has(name))];
}

export function loadsDisabledExtensionSkills(skills: readonly Skill[]): boolean {
	const disabled = disabledExtensions();
	const roots = extensionSkillPaths((name) => disabled.has(name));
	return skills.some((skill) => roots.some((root) => isUnderPath(skill.filePath, root)));
}

function skillGroup(
	filePath: string,
	sources: CompatibilitySkillSource[],
	bundledPaths: string[],
): { group: string; isPlugin: boolean } {
	const source = sources.find((candidate) => isUnderPath(filePath, candidate.path));
	if (source) return sourceGroup(source);
	if (bundledPaths.some((path) => isUnderPath(filePath, path))) {
		return { group: "bundled", isPlugin: false };
	}
	return { group: "pi", isPlugin: false };
}

function sourceGroup(source: CompatibilitySkillSource): { group: string; isPlugin: boolean } {
	if (source.plugin) return { group: source.plugin, isPlugin: true };
	return { group: source.scope === "project" ? "project" : "personal", isPlugin: false };
}

function compatibilityRoots(cwd: string): CompatibilitySkillSource[] {
	const candidates = candidateCompatibilitySkillRoots(cwd);
	return [
		...candidates.filter((source) => source.scope === "user"),
		...candidates.filter((source) => source.scope === "project"),
	];
}

function admittedRoots(
	roots: readonly CompatibilitySkillSource[],
	ctx: SkillAdmissionContext,
): CompatibilitySkillSource[] {
	const loadable = roots.filter((source) => sourceMayLoad(sourceGroup(source), ctx));
	if (!Object.values(ctx.overrides).includes("on")) return loadable;
	return [...loadable, ...roots.filter((source) => !loadable.includes(source))];
}

function skillsGate(cwd: string, bundledPaths: string[], getCtx: () => SkillAdmissionContext) {
	return (current: { skills: Skill[]; diagnostics: ResourceDiagnostic[] }) => {
		const ctx = getCtx();
		const sources = discoverCompatibilitySkillSources(cwd);
		const projectAliasPaths = sources.filter((s) => s.scope === "project").map((s) => s.path);
		const isProjectAlias = (filePath: string) =>
			projectAliasPaths.some((path) => isUnderPath(filePath, path));
		return {
			...current,
			skills: current.skills
				.map((skill) => relabelAliasProvenance(skill, sources))
				.filter((skill) => {
					const { group, isPlugin } = skillGroup(skill.filePath, sources, bundledPaths);
					return (
						decideSkill(
							{ name: skill.name, isProjectAlias: isProjectAlias(skill.filePath), group, isPlugin },
							ctx,
						) === "load"
					);
				}),
		};
	};
}

function resolveSkillInputs(
	cwd: string,
	getCtx: () => SkillAdmissionContext,
	disabled: ReadonlySet<string>,
): {
	additionalSkillPaths: string[];
	skillsOverride: ReturnType<typeof skillsGate>;
	refreshSkillPaths: (disabled: ReadonlySet<string>) => void;
} {
	const additionalSkillPaths: string[] = [];
	const refreshSkillPaths = (current: ReadonlySet<string>): void => {
		additionalSkillPaths.splice(
			0,
			additionalSkillPaths.length,
			...bundledSkillPaths(current),
			...admittedRoots(compatibilityRoots(cwd), getCtx()).map((source) => source.path),
		);
	};
	refreshSkillPaths(disabled);
	return {
		additionalSkillPaths,
		skillsOverride: skillsGate(cwd, bundledSkillPaths(), getCtx),
		refreshSkillPaths,
	};
}

const ARGUMENT_COMPLETIONS: ReadonlySet<string> = new Set<SlashArgumentCompletion>([
	"pull-request",
]);
const argumentCompletionCache = new Map<
	string,
	{ mtimeMs: number; value: SlashArgumentCompletion | null }
>();

export function skillArgumentCompletion(filePath: string): SlashArgumentCompletion | null {
	try {
		const { mtimeMs } = statSync(filePath);
		const hit = argumentCompletionCache.get(filePath);
		if (hit && hit.mtimeMs === mtimeMs) return hit.value;
		const declared = parseFrontmatter(readFileSync(filePath, "utf8")).frontmatter[
			"argument-completion"
		];
		const value =
			typeof declared === "string" && ARGUMENT_COMPLETIONS.has(declared)
				? (declared as SlashArgumentCompletion)
				: null;
		argumentCompletionCache.set(filePath, { mtimeMs, value });
		return value;
	} catch {
		return null;
	}
}

export function toSkillCommands(skills: readonly Skill[]): SlashCommandInfo[] {
	return skills.map((skill) => {
		const argumentCompletion = skillArgumentCompletion(skill.filePath);
		return {
			name: `skill:${skill.name}`,
			description: skill.description,
			source: "skill" as const,
			sourceInfo: skill.sourceInfo,
			...(argumentCompletion ? { argumentCompletion } : {}),
		};
	});
}

const noneDisabled = (): ReadonlySet<string> => new Set();
let disabledExtensionsResolver: () => ReadonlySet<string> = noneDisabled;
export function setDisabledExtensionsResolver(resolver: (() => ReadonlySet<string>) | null): void {
	disabledExtensionsResolver = resolver ?? noneDisabled;
}

export function disabledExtensions(): ReadonlySet<string> {
	try {
		return disabledExtensionsResolver();
	} catch {
		return new Set();
	}
}

const isExtensionDisabled = (name: string): boolean => disabledExtensions().has(name);

const noExtensionSettings = (): ExtensionSettingValues => ({});
let extensionSettingsResolver: () => ExtensionSettingValues = noExtensionSettings;
export function setExtensionSettingsResolver(
	resolver: (() => ExtensionSettingValues) | null,
): void {
	extensionSettingsResolver = resolver ?? noExtensionSettings;
}

export function extensionSettings(): ExtensionSettingValues {
	try {
		return extensionSettingsResolver();
	} catch {
		return {};
	}
}

const byKey = <T>([a]: [string, T], [b]: [string, T]): number => a.localeCompare(b);

/** The extension setting values as one stable string: a change marks every loader built before stale. */
export function extensionSettingsKey(values = extensionSettings()): string {
	return JSON.stringify(
		Object.entries(values)
			.sort(byKey)
			.map(([name, values]) => [name, Object.entries(values).sort(byKey)]),
	);
}

const providerOwners = new Map<string, Set<string>>();

function recordProviderOwners(result: LoadExtensionsResult): void {
	const resolvedPaths = new Map(
		result.extensions.map((extension) => [extension.path, extension.resolvedPath]),
	);
	const { pendingProviderRegistrations, pendingNativeProviderRegistrations } = result.runtime;
	const registrations = [
		...pendingProviderRegistrations,
		...pendingNativeProviderRegistrations.map(({ provider, extensionPath }) => ({
			name: provider.id,
			extensionPath,
		})),
	];
	for (const { name, extensionPath } of registrations) {
		const path = resolvedPaths.get(extensionPath);
		if (path === undefined || !isAbsolute(path)) continue;
		const owners = providerOwners.get(name) ?? new Set<string>();
		owners.add(path);
		providerOwners.set(name, owners);
	}
}

export function providerExtensionPaths(
	loader: ResourceLoader,
	provider: string,
	projectTrusted: boolean,
): string[] {
	const owners = providerOwners.get(provider);
	if (!owners) return [];
	return loader
		.getExtensions()
		.extensions.flatMap((extension) =>
			owners.has(extension.resolvedPath) &&
			(projectTrusted || extension.sourceInfo.scope !== "project")
				? [extension.resolvedPath]
				: [],
		);
}

let packagesRevision = 0;

/** Marks that the set of installed pi packages changed on disk or in settings; loaders built before are stale. */
export function bumpPackagesRevision(): void {
	packagesRevision += 1;
}

let switchGeneration = 0;

/** Every change to the package switch set; a loader that resolved across an off-and-on flip is stale. */
export function bumpPackageSwitchGeneration(): void {
	switchGeneration += 1;
}

/** The package policy a loader is built against: the install revision, the switch generation and the disabled set. */
export function packagePolicyKey(): string {
	return `${packagesRevision}\n${switchGeneration}\n${[...disabledPackages()].sort().join("\n")}`;
}

const loaderPolicies = new WeakMap<ResourceLoader, string>();

function loaderPolicyKey(settings = extensionSettings()): string {
	return `${packagePolicyKey()}\0${extensionSettingsKey(settings)}`;
}

/** What a loader's last load found of the packages registry extensions supersede, and which it left out. */
interface SupersededAtLoad {
	present: ReadonlySet<string>;
	omitted: string;
}

const loaderSupersedes = new WeakMap<ResourceLoader, SupersededAtLoad>();

function omittedKey(present: ReadonlySet<string>, isDisabled: (name: string) => boolean): string {
	return [...present]
		.filter((name) => supersedingExtension(name, isDisabled) !== undefined)
		.sort()
		.join("\n");
}

/**
 * `true` when the loader last resolved under a package policy or extension settings other than the
 * current ones, or when a superseding extension's switch flipped over a package its last load found.
 */
export function isLoaderPolicyStale(loader: ResourceLoader): boolean {
	const recorded = loaderPolicies.get(loader);
	if (recorded !== undefined && recorded !== loaderPolicyKey()) return true;
	const superseded = loaderSupersedes.get(loader);
	return (
		superseded !== undefined &&
		superseded.omitted !== omittedKey(superseded.present, isExtensionDisabled)
	);
}

let installedPackagesListener: (() => void) | null = null;
/** Called when a session's resolve installed a declared package that was missing before it ran. */
export function setInstalledPackagesListener(listener: (() => void) | null): (() => void) | null {
	const previous = installedPackagesListener;
	installedPackagesListener = listener;
	return previous;
}

function installedDeclarations(packageManager: DefaultPackageManager): Set<string> {
	return new Set(
		packageManager
			.listConfiguredPackages()
			.filter((entry) => entry.installedPath !== undefined)
			.map((entry) => `${entry.scope}\0${entry.source}`),
	);
}

// Injected by the host, default on: a workspace without specs (a chat without a project) gets neither the
// spec tools nor the spec rule, in its sessions or their children.
let specsEnabledResolver: (workspaceId: string) => boolean = () => true;
export function setSpecsEnabledResolver(resolver: (workspaceId: string) => boolean): void {
	specsEnabledResolver = resolver;
}

export function specsEnabledFor(workspaceId: string): boolean {
	try {
		return specsEnabledResolver(workspaceId);
	} catch {
		return true;
	}
}

export const SPEC_TOOL_PREFIX = "spec_";

export function withoutSpecRule(workspaceId: string): InlineExtension {
	return (pi) => {
		pi.on("before_agent_start", (event) => {
			if (!specsEnabledFor(workspaceId)) delete event.systemPromptOptions.sections[SPEC_SECTION];
		});
	};
}

export function childBaseExtensionFactories(): InlineExtension[] {
	return [oversizedImageGuard, artifactsGuard, skillCarryover];
}

export function childExtensionFactories(workspaceId: string): InlineExtension[] {
	return [
		headlessSearchPolicy,
		...(specsEnabledFor(workspaceId) ? [specGraphExtension] : []),
		skillCatalog,
		...childRegistryFactories(false),
	];
}

/** Installed extensions' child halves: `pi-delegation` loads them after every host-owned child factory. */
export function childInstalledExtensionFactories(): InlineExtension[] {
	return childRegistryFactories(true);
}

/** One installed extension's server half as the catalog passes see it. */
export interface InstalledExtensionHalf {
	readonly name: string;
	/** The registry entry's fingerprint: a replacement under the same name gets a new one. */
	readonly identity: string;
	readonly factories: readonly InlineExtension[];
}

/**
 * Installed extensions' server halves, for catalog work that runs before any chat loads them; a
 * switched-off extension is left out so the catalog pass can re-read it to notice a change.
 */
export function installedExtensionHalves(): InstalledExtensionHalf[] {
	return serverExtensions().flatMap((entry) => {
		const { installed } = entry;
		const { name } = entry.extension;
		if (installed === undefined || isExtensionDisabled(name)) return [];
		return [
			{
				name,
				identity: installed.fingerprint,
				factories: registryInlineExtensions("extensions", isExtensionDisabled, [entry]),
			},
		];
	});
}

function childRegistryFactories(installed: boolean): InlineExtension[] {
	return registryInlineExtensions(
		"childExtensions",
		isExtensionDisabled,
		serverExtensions().filter((entry) => (entry.installed !== undefined) === installed),
	);
}

interface LoaderInputs {
	cwd: string;
	settingsManager: SettingsManager;
	getAdmission: () => SkillAdmissionContext;
	excludedExtensionPaths: readonly string[];
	extraFactories: InlineExtension[];
	session: HostSessionServices | undefined;
}

/** The host's own dev extensions, which a binary composes inline, are never a user's package to supersede. */
function vanillaPackageOf(devExtensionPaths: readonly string[], file: string): string | null {
	return devExtensionPaths.includes(file) ? null : packageNameOf(file);
}

const devExtensionPathsNow = (): readonly string[] =>
	bundled ? [] : resolveDevPaths().extensionPaths;

function supersedableNames(registry: readonly ServerExtensionEntry[]): Set<string> {
	return new Set(registry.flatMap(({ extension }) => extension.supersedesPackages ?? []));
}

/** Whether a chat here would load a package some registry extension supersedes, on or off. */
async function resolvesSupersedable(
	registry: readonly ServerExtensionEntry[],
	{ cwd, settingsManager, getAdmission }: LoaderInputs,
): Promise<boolean> {
	const supersedable = supersedableNames(registry);
	if (supersedable.size === 0) return false;
	settingsManager.setProjectTrusted(getAdmission().piResourceTrusted);
	await settingsManager.reload();
	const packageManager = new DefaultPackageManager({
		cwd,
		agentDir: getAgentDir(),
		settingsManager,
	});
	const { extensions } = await packageManager.resolve(async () => "skip");
	const devPaths = devExtensionPathsNow();
	return extensions.some(({ path, enabled }) => {
		const name = enabled ? vanillaPackageOf(devPaths, path) : null;
		return name !== null && supersedable.has(name);
	});
}

export async function buildResourceLoader(
	cwd: string,
	settingsManager: SettingsManager,
	getAdmission: () => SkillAdmissionContext,
	excludedExtensionPaths: readonly string[] = [],
	extraFactories: InlineExtension[] = [],
	session?: HostSessionServices,
): Promise<ResourceLoader> {
	const inputs: LoaderInputs = {
		cwd,
		settingsManager,
		getAdmission,
		excludedExtensionPaths,
		extraFactories,
		session,
	};
	let registry = serverExtensions();
	let inner: ResourceLoader | undefined;
	let filtered = excludedExtensionPaths.length > 0;
	const current = (): ResourceLoader => {
		if (!inner) throw new Error("the resource loader has not loaded yet");
		return inner;
	};
	const loader: ResourceLoader = {
		getExtensions: () => current().getExtensions(),
		getSkills: () => current().getSkills(),
		getPrompts: () => current().getPrompts(),
		getThemes: () => current().getThemes(),
		getAgentsFiles: () => current().getAgentsFiles(),
		getSystemPrompt: () => current().getSystemPrompt(),
		getSystemPromptSource: () => current().getSystemPromptSource(),
		getAppendSystemPrompt: () => current().getAppendSystemPrompt(),
		getAppendSystemPromptSources: () => current().getAppendSystemPromptSources(),
		extendResources: (paths) => current().extendResources(paths),
		reload: async (options) => {
			const latest = serverExtensions();
			const load = async (filter: boolean): Promise<void> => {
				if (!inner || latest !== registry || filter !== filtered) {
					registry = latest;
					filtered = filter;
					inner = createRegistryLoader(registry, loader, inputs, filtered);
				}
				await inner.reload(options);
			};
			await load(excludedExtensionPaths.length > 0 || (await resolvesSupersedable(latest, inputs)));
			// That load itself installed a declared package that is superseded: load again without running it.
			if (!filtered && loaderSupersedes.get(loader)?.omitted) await load(true);
		},
	};
	await loader.reload();
	return loader;
}

const REGISTRARS: Readonly<Record<string, string>> = {
	registerTool: "tool",
	registerCommand: "command",
	registerFlag: "flag",
};

function registrationKey(method: string, args: readonly unknown[]): string | undefined {
	const [first] = args;
	const name = method === "registerTool" ? (first as { name?: unknown } | null)?.name : first;
	return typeof name === "string" ? `${REGISTRARS[method]}:${name}` : undefined;
}

function registrationView(pi: ExtensionAPI, admit: (key: string) => boolean): ExtensionAPI {
	return new Proxy(pi, {
		get: (target, key) => {
			const value = Reflect.get(target, key);
			if (typeof key !== "string" || !(key in REGISTRARS) || typeof value !== "function")
				return value;
			return (...args: unknown[]) => {
				const claim = registrationKey(key, args);
				if (claim !== undefined && !admit(claim)) return;
				return Reflect.apply(value, target, args);
			};
		},
	});
}

function builtinSlotClaims(): {
	record: (inline: InlineExtension) => InlineExtension;
	refuse: (inline: InlineExtension) => InlineExtension;
	reset: () => void;
} {
	const claimed = new Set<string>();
	const wrap = (inline: InlineExtension, admit: (key: string) => boolean): InlineExtension => {
		if (typeof inline === "function") return inline;
		return { ...inline, factory: (pi) => inline.factory(registrationView(pi, admit)) };
	};
	return {
		record: (inline) =>
			typeof inline !== "function" && inline.builtin
				? wrap(inline, (key) => {
						claimed.add(key);
						return true;
					})
				: inline,
		refuse: (inline) => wrap(inline, (key) => !claimed.has(key)),
		reset: () => claimed.clear(),
	};
}

export const HOST_INLINE_FACTORIES: readonly ExtensionFactory[] = [
	headlessSearchPolicy,
	reviewToolExtension,
	requestReviewExtension,
	setTitleExtension,
	continueInWorkspaceExtension,
	workspaceToolsExtension,
	projectToolsExtension,
	oversizedImageGuard,
	artifactsGuard,
	skillCatalog,
	skillCarryover,
];

function createRegistryLoader(
	registry: readonly ServerExtensionEntry[],
	owner: ResourceLoader,
	{
		cwd,
		settingsManager,
		getAdmission,
		excludedExtensionPaths,
		extraFactories,
		session,
	}: LoaderInputs,
	filterPaths: boolean,
): ResourceLoader {
	let disabledAtReload = disabledExtensions();
	const isDisabledAtReload = (name: string): boolean => disabledAtReload.has(name);
	let settingsAtReload = extensionSettings();
	const settingAtReload = (extension: string, key: string): boolean | undefined =>
		settingsAtReload[extension]?.[key];
	const registryFactories = (installed: boolean): InlineExtension[] =>
		registryInlineExtensions(
			"extensions",
			isDisabledAtReload,
			registry.filter((entry) => (entry.installed !== undefined) === installed),
			session,
			settingAtReload,
		);
	const slots = builtinSlotClaims();
	const hostFactories: InlineExtension[] = [
		...(bundled?.factories ?? []),
		...registryFactories(false),
		...HOST_INLINE_FACTORIES,
		...extraFactories,
	];
	const extensionFactories = [
		...hostFactories.map(slots.record),
		...registryFactories(true).map(slots.refuse),
	];
	const { refreshSkillPaths, ...skillInputs } = resolveSkillInputs(
		cwd,
		getAdmission,
		disabledAtReload,
	);
	const agentDir = getAgentDir();
	const devExtensionPaths = [...devExtensionPathsNow()];
	const vanillaPackage = (file: string) => vanillaPackageOf(devExtensionPaths, file);
	const supersedable = supersedableNames(registry);
	const leftOut = new Set<string>();
	const superseded: SupersededAtLoad = { present: new Set(), omitted: "" };
	loaderSupersedes.set(owner, superseded);
	const common = {
		cwd,
		agentDir,
		settingsManager,
		...skillInputs,
		extensionFactories,
		extensionsOverride: (result: LoadExtensionsResult) => {
			recordProviderOwners(result);
			recordLoadedExtensions(result);
			superseded.present = new Set([
				...leftOut,
				...supersedablePackagesIn(result, registry, vanillaPackage),
			]);
			superseded.omitted = omittedKey(superseded.present, isDisabledAtReload);
			return preferRegistryTools(
				omitSupersededPackages(
					omitDisabledRegistryExtensions(result, isDisabledAtReload, registry),
					isDisabledAtReload,
					registry,
					vanillaPackage,
				),
				registry,
			);
		},
	};
	const packageManager = new DefaultPackageManager({
		cwd,
		agentDir,
		settingsManager,
		builtinExtensions: builtinExtensionNames(extensionFactories),
	});
	const applyCurrentPolicy = (): void => {
		slots.reset();
		settingsManager.setProjectTrusted(getAdmission().piResourceTrusted);
		disabledAtReload = disabledExtensions();
		settingsAtReload = extensionSettings();
		refreshSkillPaths(disabledAtReload);
		loaderPolicies.set(owner, loaderPolicyKey(settingsAtReload));
	};
	// pi's reload installs a declared package that is missing; the packages layer learns of it here.
	const noticingInstalls = async (reload: () => Promise<void>): Promise<void> => {
		const installedBefore = installedDeclarations(packageManager);
		await reload();
		const installedAfter = installedDeclarations(packageManager);
		if ([...installedAfter].some((key) => !installedBefore.has(key))) {
			installedPackagesListener?.();
		}
	};

	if (!filterPaths) {
		const loader = new DefaultResourceLoader({
			...common,
			additionalExtensionPaths: devExtensionPaths,
		});
		const reloadTrusted = loader.reload.bind(loader);
		loader.reload = async (options) => {
			applyCurrentPolicy();
			await noticingInstalls(() => reloadTrusted(options));
		};
		return loader;
	}

	// pi keeps a reference to this array and reads it on every reload, so it is rebuilt in place.
	const additionalExtensionPaths: string[] = [...devExtensionPaths];
	let discoveredMetadata = new Map<string, PathMetadata>();
	const resolveExtensionPaths = async (): Promise<void> => {
		await settingsManager.reload();
		const resolvedResources = await packageManager.resolve();
		const excluded = new Set(excludedExtensionPaths.map(piResourcePathKey));
		const next: string[] = [];
		const metadata = new Map<string, PathMetadata>();
		leftOut.clear();
		for (const resource of resolvedResources.extensions) {
			if (!resource.enabled) continue;
			if (resource.path.startsWith(BUILTIN_EXTENSION_PREFIX)) {
				next.push(resource.path);
				continue;
			}
			if (excluded.has(piResourcePathKey(resource.path))) continue;
			// `extensionsOverride` is too late: pi has run the factory by then, and its event handlers stay.
			const name = vanillaPackage(resource.path);
			if (
				name !== null &&
				supersedable.has(name) &&
				supersedingExtension(name, isDisabledAtReload, registry)
			) {
				leftOut.add(name);
				continue;
			}
			next.push(resource.path);
			metadata.set(resolve(resource.path), resource.metadata);
		}
		additionalExtensionPaths.splice(
			0,
			additionalExtensionPaths.length,
			...devExtensionPaths,
			...next,
		);
		discoveredMetadata = metadata;
	};
	const loader = new DefaultResourceLoader({
		...common,
		noExtensions: true,
		additionalExtensionPaths,
	});
	const reloadResolved = loader.reload.bind(loader);
	loader.reload = async (options) => {
		applyCurrentPolicy();
		await noticingInstalls(async () => {
			await resolveExtensionPaths();
			await reloadResolved(options);
		});
		relabelDiscoveredExtensions(loader, discoveredMetadata);
	};
	return loader;
}

const BUILTIN_EXTENSION_PREFIX = "builtin:";

export async function isBuiltinExtensionEnabled(
	cwd: string,
	projectTrusted: boolean,
	name: string,
): Promise<boolean> {
	const agentDir = getAgentDir();
	const settingsManager = createPiSettings(cwd, agentDir, { projectTrusted, packages: "none" });
	const packageManager = new DefaultPackageManager({
		cwd,
		agentDir,
		settingsManager,
		builtinExtensions: [name],
	});
	const { extensions } = await packageManager.resolve(async () => "skip");
	const path = `${BUILTIN_EXTENSION_PREFIX}${name}`;
	return extensions.some((resource) => resource.path === path && resource.enabled);
}

function builtinExtensionNames(factories: readonly InlineExtension[]): string[] {
	return factories.flatMap((entry) =>
		typeof entry !== "function" && entry.builtin ? [entry.name] : [],
	);
}

function relabelDiscoveredExtensions(
	loader: DefaultResourceLoader,
	discoveredMetadata: ReadonlyMap<string, PathMetadata>,
): void {
	for (const extension of loader.getExtensions().extensions) {
		const metadata = discoveredMetadata.get(resolve(extension.resolvedPath));
		if (!metadata) continue;
		extension.sourceInfo = createSyntheticSourceInfo(extension.path, metadata);
		for (const command of extension.commands.values()) command.sourceInfo = extension.sourceInfo;
		for (const tool of extension.tools.values()) tool.sourceInfo = extension.sourceInfo;
	}
}

function admissionCacheKey(cwd: string, ctx: SkillAdmissionContext): string {
	return JSON.stringify([
		cwd,
		ctx.trusted,
		ctx.piResourceTrusted,
		[...ctx.acknowledged].sort(),
		[...ctx.disabled].sort(),
		[...ctx.disabledGroups].sort(),
		[...ctx.enabledGroups].sort(),
		ctx.otherAgentSkills,
		Object.entries(ctx.overrides).sort(([a], [b]) => a.localeCompare(b)),
		[...disabledExtensions()].sort(),
		packagePolicyKey(),
	]);
}

const SKILL_LIST_TTL_MS = 5_000;
const skillListCache = new Map<string, { at: number; value: SlashCommandInfo[] }>();

/** Forget the pre-session skill lists: a skill file was just written. */
export function invalidateSkillCommandCache(): void {
	skillListCache.clear();
}

export async function listSkillCommands(
	cwd: string,
	admission: SkillAdmissionContext,
): Promise<SlashCommandInfo[]> {
	const cacheKey = admissionCacheKey(cwd, admission);
	const cached = skillListCache.get(cacheKey);
	if (cached && Date.now() - cached.at < SKILL_LIST_TTL_MS) return cached.value;
	const settingsManager = createPiSettings(cwd, getAgentDir(), {
		projectTrusted: admission.piResourceTrusted,
		packages: "enabled",
	});
	const { additionalSkillPaths, skillsOverride } = resolveSkillInputs(
		cwd,
		() => admission,
		disabledExtensions(),
	);
	const loader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		settingsManager,
		additionalSkillPaths,
		skillsOverride,
		noExtensions: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await loader.reload();
	const value = toSkillCommands(loader.getSkills().skills);
	skillListCache.set(cacheKey, { at: Date.now(), value });
	return value;
}

export async function listProjectAliasSkillNames(cwd: string): Promise<string[]> {
	const projectPaths = discoverCompatibilitySkillSources(cwd)
		.filter((source) => source.scope === "project")
		.map((source) => source.path);
	if (projectPaths.length === 0) return [];
	const settingsManager = createPiSettings(cwd, getAgentDir(), {
		projectTrusted: false,
		packages: "none",
	});
	const loader = new DefaultResourceLoader({
		cwd,
		agentDir: getAgentDir(),
		settingsManager,
		additionalSkillPaths: projectPaths,
		noExtensions: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
	});
	await loader.reload();
	return loader
		.getSkills()
		.skills.filter((skill) => projectPaths.some((path) => isUnderPath(skill.filePath, path)))
		.map((skill) => skill.name);
}

export async function listSkillCatalog(
	cwd: string,
	admission: SkillAdmissionContext,
): Promise<SkillCatalogEntry[]> {
	const discovered = discoverCompatibilitySkillSources(cwd);
	const roots = [
		...discovered.filter((s) => s.scope === "user"),
		...discovered.filter((s) => s.scope === "project"),
	];
	const admitted = admittedRoots(roots, admission);
	const allBundledSkillPaths = bundledSkillPaths();
	const settingsManager = createPiSettings(cwd, getAgentDir(), {
		projectTrusted: admission.piResourceTrusted,
		packages: "enabled",
	});
	const load = async (sources: readonly CompatibilitySkillSource[]): Promise<Skill[]> => {
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir: getAgentDir(),
			settingsManager,
			additionalSkillPaths: [
				...bundledSkillPaths(disabledExtensions()),
				...sources.map((s) => s.path),
			],
			skillsOverride: (current) => ({
				...current,
				skills: current.skills.map((skill) => relabelAliasProvenance(skill, discovered)),
			}),
			noExtensions: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
		});
		await loader.reload();
		return loader.getSkills().skills;
	};
	const loadable = await load(admitted);
	const listed = new Set(loadable.map((skill) => skill.filePath));
	const switchedOff =
		admitted.length === roots.length && admitted.every((source, index) => source === roots[index])
			? []
			: (await load(roots)).filter((skill) => !listed.has(skill.filePath));
	return [...loadable, ...switchedOff].map((skill) => {
		const source = discovered.find((candidate) => isUnderPath(skill.filePath, candidate.path));
		const gated = source?.scope === "project";
		const { group, isPlugin } = skillGroup(skill.filePath, discovered, allBundledSkillPaths);
		return {
			name: skill.name,
			description: skill.description,
			sourceInfo: skill.sourceInfo,
			gated,
			group,
			...(source?.plugin ? { plugin: source.plugin } : {}),
			...(skill.disableModelInvocation ? { manualOnly: true } : {}),
			decision: decideSkill(
				{ name: skill.name, isProjectAlias: gated, group, isPlugin },
				admission,
			),
		};
	});
}
