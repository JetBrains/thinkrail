import type {
	ExtensionRunner,
	ExtensionRuntime,
	LoadExtensionsResult,
} from "@earendil-works/pi-coding-agent";
import { Semaphore } from "./semaphore";
import { DelegationError } from "./types";

const LOAD_TURN_MS = 10_000;
const PREPARATION_LIMIT_MS = 30_000;

const loads = new Semaphore(1);

export async function withinPreparation<T>(
	work: Promise<T>,
	limitMs = PREPARATION_LIMIT_MS,
): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(
			() =>
				reject(
					new DelegationError(
						"preparation-timeout",
						`The subagent's extensions did not start within ${limitMs / 1000} s`,
					),
				),
			limitMs,
		);
	});
	try {
		return await Promise.race([work, expired]);
	} finally {
		clearTimeout(timer);
	}
}

/** One load at a time in the process, with other work between two: an uncached import blocks the event loop. */
export async function loadInTurn(load: () => Promise<void>, limitMs?: number): Promise<void> {
	const release = await loads.acquire();
	const overdue = setTimeout(release, LOAD_TURN_MS);
	try {
		await withinPreparation(load(), limitMs);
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

function matchesEntry(entry: string, name: string): boolean {
	const source = entry.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
	return new RegExp(`^${source}$`).test(name);
}

export function removedTools(tools: readonly string[] = []): string[] {
	const signs = new Map(
		tools.flatMap((entry) => (/^[+-]/.test(entry) ? [[entry.slice(1), entry[0]] as const] : [])),
	);
	return [...signs].flatMap(([name, sign]) => (sign === "-" ? [name] : []));
}

/** A plain list limits the child's tools; pi's allowlist alone lets every MCP-named tool in. */
export function admitsTool(tools: readonly string[] = ["*"]): (name: string) => boolean {
	if (tools.some((entry) => /^[+-]/.test(entry))) {
		const removed = removedTools(tools);
		return (name) => !removed.includes(name);
	}
	return (name) => tools.some((entry) => matchesEntry(entry, name));
}

export function limitParentExtensions(
	result: LoadExtensionsResult,
	owners: ReadonlySet<string>,
	isAdmitted: (name: string) => boolean,
): void {
	const own = result.extensions.filter((extension) => !owners.has(extension.path));
	const admits = (name: string) =>
		isAdmitted(name) && !own.some((extension) => extension.tools.has(name));
	for (const { path, tools, commands } of result.extensions) {
		if (!owners.has(path)) continue;
		commands.clear();
		commands.set = () => commands;
		for (const name of [...tools.keys()]) if (!admits(name)) tools.delete(name);
		const register = tools.set.bind(tools);
		tools.set = (name, tool) => (admits(name) ? register(name, tool) : tools);
	}
}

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

/** Pi turns a throwing `tool_call` handler into a blocked call without telling the error listeners. */
export function reportGuardErrors(runner: ExtensionRunner, owners: ReadonlySet<string>): void {
	const emitToolCall = runner.emitToolCall.bind(runner);
	runner.emitToolCall = async (event) => {
		try {
			return await emitToolCall(event);
		} catch (error) {
			const stack = error instanceof Error ? error.stack : undefined;
			runner.emitError({
				extensionPath: [...owners].find((path) => stack?.includes(path)) ?? "<runtime>",
				event: event.type,
				error: error instanceof Error ? error.message : String(error),
				...(stack ? { stack } : {}),
			});
			throw error;
		}
	};
}
