export {
	EXTENSION_API_VERSION,
	extensionApiFit,
	supportsShellContributions,
} from "./compatibility";
export { ExtensionContributionBoundary } from "./contributions";
export { followInstalledWebExtensions } from "./follow";
export { installExtensionHost } from "./host";
export { useWebExtensionLoads, type WebExtensionLoadResult } from "./loader";
export {
	currentWebExtensions,
	enabledWebExtensions,
	extensionPanels,
	findExtensionPanel,
	panelKey,
	type RegisteredPanel,
	registerWebExtensions,
	useExtensionPanels,
	useWebExtensions,
	webExtensionCommands,
	webExtensions,
	webExtensionTitle,
	webOnlyExtensions,
} from "./registry";
