import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DefaultPackageManager } from "@earendil-works/pi-coding-agent";
import { compile, obj, opt, str } from "@earendil-works/pi-schema";
import type {
	PiBuiltinExtension,
	PiLooseExtension,
	PiPackageResource,
	PiPackageResourceType,
	PiPackageScope,
	PiPackageSummary,
	PiPackagesCatalog,
} from "@thinkrail/contracts";
import { keepValidFields, parseJson } from "@thinkrail/shared/checkedJson";
import { knownExtensionInfo } from "./extensionInfo";
import {
	BUILTIN_PREFIX,
	disabledDeclarationIdentities,
	npmPackageName,
	packageSourceIdentity,
	piDeclarationIdentity,
	piPackageSourceKind,
	piResourcePathKey,
} from "./identity";
import { createPiSettings } from "./settingsView";

const RESOURCE_TYPES: readonly PiPackageResourceType[] = ["extensions", "skills", "prompts"];
/** Every change path invalidates explicitly; the TTL only bounds a change the host did not see. */
const CATALOG_TTL_MS = 5 * 60_000;

export interface PiPackageCatalogOptions {
	/** The workspace path; absent → user scope only, no repository resources. */
	cwd?: string;
	agentDir: string;
	projectTrusted: boolean;
	/** The built-in extension names the host supplies (`mcp`, `tool-search`). */
	builtinExtensions: readonly string[];
	/** Extension paths the host never shows or loads (the Central artifact). */
	excludedExtensionPaths?: readonly string[];
	disabledPackages: ReadonlySet<string>;
}

const cache = new Map<string, { at: number; value: Promise<PiPackagesCatalog> }>();

export function invalidatePiPackageCatalog(): void {
	cache.clear();
}

export function listPiPackageCatalog(options: PiPackageCatalogOptions): Promise<PiPackagesCatalog> {
	const key = JSON.stringify([
		options.cwd ?? null,
		options.agentDir,
		options.projectTrusted,
		[...options.builtinExtensions],
		[...(options.excludedExtensionPaths ?? [])].map((path) => resolve(path)).sort(),
		[...options.disabledPackages].sort(),
	]);
	const cached = cache.get(key);
	if (cached && Date.now() - cached.at < CATALOG_TTL_MS) return cached.value;
	const value = buildCatalog(options);
	cache.set(key, { at: Date.now(), value });
	value.catch(() => cache.delete(key));
	return value;
}

async function buildCatalog(options: PiPackageCatalogOptions): Promise<PiPackagesCatalog> {
	const { agentDir, projectTrusted } = options;
	const cwd = options.cwd ?? agentDir;
	const settingsManager = createPiSettings(cwd, agentDir, { projectTrusted, packages: "all" });
	const packageManager = new DefaultPackageManager({
		cwd,
		agentDir,
		settingsManager,
		builtinExtensions: [...options.builtinExtensions],
	});
	const resolved = await packageManager.resolve(async () => "skip");
	const excluded = new Set((options.excludedExtensionPaths ?? []).map(piResourcePathKey));
	const isExcluded = (path: string) => excluded.has(piResourcePathKey(path));

	const packages = new Map<string, PiPackageSummary>();
	const declarationKey = (scope: PiPackageScope, source: string) => `${scope}\0${source}`;
	const configured = packageManager
		.listConfiguredPackages()
		.filter((entry) => !(entry.scope === "project" && !projectTrusted));
	// Two keys per declaration: pi's own identity decides shadowing, deltas and which rows a switch
	// covers; the switch key is what the row carries and `disabledPackages` stores.
	const piIdentityOf = (source: string, scope: PiPackageScope) =>
		piDeclarationIdentity(source, scope, options.cwd, agentDir);
	const switchKeyOf = (source: string, scope: PiPackageScope) =>
		packageSourceIdentity(source, scope, options.cwd, agentDir);
	const off = disabledDeclarationIdentities(
		configured.map((entry) => ({ source: entry.source, scope: entry.scope })),
		options.disabledPackages,
		options.cwd,
		agentDir,
	);
	// pi keeps a project `autoload: false` declaration as a delta over the user's install, not a
	// replacement: its resources belong on the user row, and that row is not shadowed.
	const projectDeltas = new Set(
		(projectTrusted ? (settingsManager.getProjectSettings().packages ?? []) : [])
			.filter((pkg) => typeof pkg === "object" && pkg.autoload === false)
			.map((pkg) => piIdentityOf(typeof pkg === "string" ? pkg : pkg.source, "project")),
	);
	const projectIdentities = new Set(
		configured
			.filter((entry) => entry.scope === "project")
			.map((entry) => piIdentityOf(entry.source, "project"))
			.filter((identity) => !projectDeltas.has(identity)),
	);
	const userIdentities = new Set(
		configured
			.filter((entry) => entry.scope === "user" && entry.installedPath !== undefined)
			.map((entry) => piIdentityOf(entry.source, "user")),
	);
	const switchKeysByPiIdentity = new Map<string, Set<string>>();
	for (const entry of configured) {
		const piIdentity = piIdentityOf(entry.source, entry.scope);
		const keys = switchKeysByPiIdentity.get(piIdentity) ?? new Set<string>();
		keys.add(switchKeyOf(entry.source, entry.scope));
		switchKeysByPiIdentity.set(piIdentity, keys);
	}
	const rowByIdentity = new Map<string, PiPackageSummary>();
	for (const entry of configured) {
		const piIdentity = piIdentityOf(entry.source, entry.scope);
		if (
			entry.scope === "project" &&
			projectDeltas.has(piIdentity) &&
			userIdentities.has(piIdentity)
		) {
			continue;
		}
		const shadowed = entry.scope === "user" && projectIdentities.has(piIdentity);
		const summary: PiPackageSummary = {
			identity: switchKeyOf(entry.source, entry.scope),
			source: entry.source,
			kind: piPackageSourceKind(entry.source),
			scope: entry.scope,
			...(entry.installedPath
				? {
						...readPackageMetadata(entry.installedPath, entry.source),
						installedPath: entry.installedPath,
					}
				: { name: fallbackName(entry.source, entry.source) }),
			switchKeys: [...(switchKeysByPiIdentity.get(piIdentity) ?? [])],
			enabled: !off.has(piIdentity),
			...(shadowed ? { shadowed: true } : {}),
			resources: [],
		};
		packages.set(declarationKey(entry.scope, entry.source), summary);
		if (!shadowed) rowByIdentity.set(piIdentity, summary);
	}

	const loose: PiLooseExtension[] = [];
	const builtins: PiBuiltinExtension[] = [];
	for (const type of RESOURCE_TYPES) {
		for (const resource of resolved[type]) {
			if (type === "extensions" && isExcluded(resource.path)) continue;
			const { metadata } = resource;
			if (metadata.origin === "package") {
				const scope: PiPackageScope = metadata.scope === "project" ? "project" : "user";
				const row =
					packages.get(declarationKey(scope, metadata.source)) ??
					rowByIdentity.get(piIdentityOf(metadata.source, scope));
				row?.resources.push({
					type,
					path: resource.path,
					displayName: resourceDisplayName(resource.path, type),
					enabled: resource.enabled,
				});
				continue;
			}
			if (type !== "extensions") continue;
			if (metadata.source === "builtin") {
				const name = resource.path.slice(BUILTIN_PREFIX.length);
				if (!options.builtinExtensions.includes(name)) continue;
				builtins.push({
					name,
					enabled: resource.enabled,
					scope: metadata.scope === "project" ? "project" : "user",
				});
				continue;
			}
			loose.push({
				path: resource.path,
				displayName: resourceDisplayName(resource.path, type),
				scope: metadata.scope === "project" ? "project" : "user",
				explicit: metadata.source === "local",
				enabled: resource.enabled,
			});
		}
	}

	const annotate = (entry: PiPackageResource | PiLooseExtension): void => {
		const info = knownExtensionInfo(entry.path);
		if (!info) return;
		if (info.tools) entry.tools = info.tools;
		if (info.commands) entry.commands = info.commands;
		if (info.error !== undefined) entry.error = info.error;
	};
	for (const summary of packages.values()) {
		for (const resource of summary.resources)
			if (resource.type === "extensions") annotate(resource);
	}
	for (const entry of loose) annotate(entry);

	return {
		agentDir,
		settingsPath: join(agentDir, "settings.json"),
		...(options.cwd ? { projectSettingsPath: join(options.cwd, ".pi", "settings.json") } : {}),
		projectTrusted,
		packages: [...packages.values()],
		loose,
		builtins,
	};
}

/** The on-disk targets a reveal may open, read without executing any extension. */
export async function listPiPackageRevealTargets(options: {
	cwd?: string;
	agentDir: string;
	projectTrusted: boolean;
	builtinExtensions: readonly string[];
}): Promise<{ packageRoots: string[]; looseFiles: string[] }> {
	const cwd = options.cwd ?? options.agentDir;
	const settingsManager = createPiSettings(cwd, options.agentDir, {
		projectTrusted: options.projectTrusted,
		packages: "all",
	});
	const packageManager = new DefaultPackageManager({
		cwd,
		agentDir: options.agentDir,
		settingsManager,
		builtinExtensions: [...options.builtinExtensions],
	});
	const packageRoots = packageManager
		.listConfiguredPackages()
		.filter((entry) => entry.installedPath !== undefined)
		.filter((entry) => !(entry.scope === "project" && !options.projectTrusted))
		.map((entry) => entry.installedPath as string);
	const resolved = await packageManager.resolve(async () => "skip");
	const looseFiles = resolved.extensions
		.filter((r) => r.metadata.origin !== "package" && r.metadata.source !== "builtin")
		.map((r) => r.path);
	return { packageRoots, looseFiles };
}

function resourceDisplayName(path: string, type: PiPackageResourceType): string {
	const fileName = basename(path);
	const parentFolder = basename(dirname(path));
	if (type === "extensions" && parentFolder !== "extensions") return `${parentFolder}/${fileName}`;
	if (type === "skills" && fileName === "SKILL.md") return parentFolder;
	return fileName;
}

const packageManifest = compile(
	obj({ name: opt(str()), version: opt(str()), description: opt(str()) }, { open: true }),
);

function readPackageMetadata(
	installedPath: string,
	source: string,
): { name: string; version?: string; description?: string } {
	const fallback = { name: fallbackName(installedPath, source) };
	try {
		if (!statSync(installedPath).isDirectory()) return fallback;
		const manifest = keepValidFields(
			parseJson(readFileSync(join(installedPath, "package.json"), "utf8")),
			packageManifest,
		);
		if (!manifest) return fallback;
		return {
			name: manifest.name || fallback.name,
			...(manifest.version === undefined ? {} : { version: manifest.version }),
			...(manifest.description ? { description: manifest.description } : {}),
		};
	} catch {
		return fallback;
	}
}

function fallbackName(installedPath: string, source: string): string {
	const kind = piPackageSourceKind(source);
	if (kind === "npm") return npmPackageName(source.trim().slice(4).trim());
	if (kind === "git") return basename(source.replace(/\.git$/, "").replace(/[#@][^/]*$/, ""));
	return basename(installedPath);
}
