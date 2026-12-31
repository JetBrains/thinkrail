import type { ExtensionRuntime, LoadExtensionsResult } from "@earendil-works/pi-coding-agent";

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
