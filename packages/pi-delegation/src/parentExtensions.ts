import type {
	ExtensionRuntime,
	LoadExtensionsResult,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Semaphore } from "./semaphore";

const PI_DEFAULT_TOOLS = ["read", "bash", "edit", "write"];
const LOAD_TURN_MS = 10_000;

const loads = new Semaphore(1);

/** One load at a time in the process, with other work between two: an uncached import blocks the event loop. */
export async function loadInTurn(load: () => Promise<void>): Promise<void> {
	const release = await loads.acquire();
	const overdue = setTimeout(release, LOAD_TURN_MS);
	try {
		await load();
	} finally {
		clearTimeout(overdue);
		setImmediate(release);
	}
}

export function parentExtensionOwners(
	result: LoadExtensionsResult,
	paths: readonly string[],
): Set<string> {
	return new Set(
		result.extensions.flatMap((extension) =>
			paths.includes(extension.resolvedPath) || paths.includes(extension.path)
				? [extension.path]
				: [],
		),
	);
}

/** `*` matches any characters, as in pi's own allowlist. */
function matchesEntry(entry: string, name: string): boolean {
	const source = entry.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
	return new RegExp(`^${source}$`).test(name);
}

/** Whether the child has the tool by default or by name; pi's allowlist alone lets every MCP-named tool in. */
export function namesTool(
	tools: readonly string[] | undefined,
	settings: SettingsManager,
): (name: string) => boolean {
	const modifiers = tools ?? [];
	if (tools && !modifiers.some((entry) => /^[+-]/.test(entry)))
		return (name) => tools.some((entry) => matchesEntry(entry, name));
	const defaults = settings.getDefaultTools() ?? PI_DEFAULT_TOOLS;
	return (name) =>
		!modifiers.includes(`-${name}`) && (defaults.includes(name) || modifiers.includes(`+${name}`));
}

/** At load and later: only tools the child names, where an embedder tool keeps its name, and no commands. */
export function limitParentExtensions(
	result: LoadExtensionsResult,
	owners: ReadonlySet<string>,
	isNamed: (name: string) => boolean,
): void {
	const own = result.extensions.filter((extension) => !owners.has(extension.path));
	const admits = (name: string) =>
		isNamed(name) && !own.some((extension) => extension.tools.has(name));
	for (const { path, tools, commands } of result.extensions) {
		if (!owners.has(path)) continue;
		commands.clear();
		commands.set = () => commands;
		for (const name of [...tools.keys()]) if (!admits(name)) tools.delete(name);
		const register = tools.set.bind(tools);
		tools.set = (name, tool) => (admits(name) ? register(name, tool) : tools);
	}
}

/** The child runs on its parent's model runtime, so a parent extension's second instance must not change it. */
export function ignoreProviderChanges(
	runtime: ExtensionRuntime,
	owners: ReadonlySet<string>,
): void {
	const { registerProvider, registerNativeProvider, unregisterProvider, registerVirtualModel } =
		runtime;
	const ignored = (path: string | undefined) => path !== undefined && owners.has(path);
	runtime.registerProvider = (name, config, path) => {
		if (!ignored(path)) registerProvider(name, config, path);
	};
	runtime.registerNativeProvider = (provider, path) => {
		if (!ignored(path)) registerNativeProvider(provider, path);
	};
	runtime.unregisterProvider = (name, path) => {
		if (!ignored(path)) unregisterProvider(name, path);
	};
	runtime.registerVirtualModel = (definition, path) => {
		if (!ignored(path)) registerVirtualModel(definition, path);
	};
	runtime.unregisterVirtualModel = () => {};
}
