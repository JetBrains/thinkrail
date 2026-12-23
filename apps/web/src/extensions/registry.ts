import type {
	ExtensionCommand,
	PanelDeclaration,
	WebExtension,
} from "@thinkrail/extension-api/web";
import { useSyncExternalStore } from "react";
import { registerToolRenderer } from "../chat/toolRegistry";
import { webExtensions } from "./bundled";
import {
	installedWebExtensions,
	type RegisteredExtension,
	reserveBundledNames,
	subscribeWebExtensionLoads,
} from "./loader";

export { webExtensions };

let snapshot:
	| { installed: readonly RegisteredExtension[]; all: readonly RegisteredExtension[] }
	| undefined;

export function currentWebExtensions(): readonly RegisteredExtension[] {
	const installed = installedWebExtensions();
	if (snapshot?.installed !== installed)
		snapshot = { installed, all: [...webExtensions, ...installed] };
	return snapshot.all;
}

export function useWebExtensions(): readonly RegisteredExtension[] {
	return useSyncExternalStore(
		subscribeWebExtensionLoads,
		currentWebExtensions,
		currentWebExtensions,
	);
}

export interface RegisteredPanel {
	extension: string;
	panel: string;
	declaration: PanelDeclaration;
	generation?: number;
}

/** One id per panel: a package name may contain dots, so the panel's own are escaped. */
export function panelKey({
	extension,
	panel,
}: Pick<RegisteredPanel, "extension" | "panel">): string {
	return `${extension}.${panel.replace(/[%.]/g, encodeDot)}`;
}

const encodeDot = (char: string) => (char === "." ? "%2E" : "%25");

export function registerWebExtensions(): void {
	snapshot = undefined;
	reserveBundledNames(webExtensions.map(({ name }) => name));
	for (const extension of webExtensions) {
		for (const [name, { renderer, options }] of Object.entries(extension.toolRenderers ?? {})) {
			registerToolRenderer(name, renderer, options, extension.name);
		}
	}
}

export function enabledWebExtensions(
	disabled: readonly string[],
	extensions = currentWebExtensions(),
): RegisteredExtension[] {
	return extensions.filter((extension) => !disabled.includes(extension.name));
}

export interface WebExtensionCommands {
	readonly extension: string;
	readonly enabled: boolean;
	readonly commands: readonly ExtensionCommand[];
}

/**
 * Every extension's commands. Package names nest (`gitkit`, `gitkit.diff`), so two can declare one command
 * id or local scope; it belongs to the longest name, whose prefix it is by right, in any load order.
 */
export function webExtensionCommands(disabled: readonly string[]): WebExtensionCommands[] {
	const extensions = currentWebExtensions();
	const owners = new Map<string, string>();
	const claim = (key: string, name: string) => {
		if ((owners.get(key)?.length ?? 0) < name.length) owners.set(key, name);
	};
	for (const { name, commands = [] } of extensions) {
		for (const { id, scope } of commands) {
			claim(`id:${id}`, name);
			if (scope !== undefined) claim(`scope:${scope}`, name);
		}
	}
	return extensions.flatMap(({ name, commands }) =>
		commands
			? [
					{
						extension: name,
						enabled: !disabled.includes(name),
						commands: commands.filter(
							({ id, scope }) =>
								owners.get(`id:${id}`) === name &&
								(scope === undefined || owners.get(`scope:${scope}`) === name),
						),
					},
				]
			: [],
	);
}

/** The translated-title key the web half of `name` declares, for any row that names the extension. */
export function webExtensionTitle(name: string): WebExtension["title"] {
	return currentWebExtensions().find((extension) => extension.name === name)?.title;
}

export function webOnlyExtensions(
	serverNames: ReadonlySet<string>,
): (WebExtension & { title: NonNullable<WebExtension["title"]> })[] {
	return webExtensions.flatMap((extension) => {
		const { title } = extension;
		const webOnly =
			title !== undefined &&
			extension.toolRenderers === undefined &&
			extension.panels === undefined;
		return webOnly && !serverNames.has(extension.name) ? [{ ...extension, title }] : [];
	});
}

function collectPanels(extensions: readonly RegisteredExtension[]): readonly RegisteredPanel[] {
	return extensions.flatMap((extension) =>
		Object.entries(extension.panels ?? {}).map(([panel, declaration]) => ({
			extension: extension.name,
			panel,
			...(extension.generation === undefined ? {} : { generation: extension.generation }),
			declaration,
		})),
	);
}

// Keep the exact same RegisteredPanel for an unchanged descriptor: rail and badge
// readers compare by reference, including across unrelated installs and reordering.
const byDescriptor = new WeakMap<WebExtension, readonly RegisteredPanel[]>();
let panelSnapshot:
	| { extensions: readonly RegisteredExtension[]; panels: readonly RegisteredPanel[] }
	| undefined;

export function extensionPanels(
	extensions?: readonly RegisteredExtension[],
): readonly RegisteredPanel[] {
	if (extensions) return collectPanels(extensions);
	const all = currentWebExtensions();
	if (panelSnapshot?.extensions !== all) {
		const panels = all.flatMap((extension) => {
			const known = byDescriptor.get(extension);
			if (known) return known;
			const declarations = collectPanels([extension]);
			byDescriptor.set(extension, declarations);
			return declarations;
		});
		panelSnapshot = { extensions: all, panels };
	}
	return panelSnapshot.panels;
}

export function useExtensionPanels(): readonly RegisteredPanel[] {
	return useSyncExternalStore(subscribeWebExtensionLoads, extensionPanels, extensionPanels);
}

export function findExtensionPanel(
	extension: string,
	panel: string,
	extensions?: readonly RegisteredExtension[],
): RegisteredPanel | undefined {
	return extensionPanels(extensions).find(
		(candidate) => candidate.extension === extension && candidate.panel === panel,
	);
}
