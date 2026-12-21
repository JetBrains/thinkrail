import askUserQuestion from "@thinkrail/ext-ask-user-question/web";
import hintMode from "@thinkrail/ext-hint-mode/web";
import nextSteps from "@thinkrail/ext-next-steps/web";
import outputs from "@thinkrail/ext-outputs/web";
import sessionInsights from "@thinkrail/ext-session-insights/web";
import visualize from "@thinkrail/ext-visualize/web";
import webAccess from "@thinkrail/ext-web-access/web";
import type {
	ExtensionCommand,
	PanelDeclaration,
	WebExtension,
} from "@thinkrail/extension-api/web";
import { useSyncExternalStore } from "react";
import { registerToolRenderer } from "../chat/toolRegistry";
import {
	installedWebExtensions,
	type RegisteredExtension,
	reserveBundledNames,
	subscribeWebExtensionLoads,
} from "./loader";

export const webExtensions: readonly RegisteredExtension[] = [
	visualize,
	askUserQuestion,
	hintMode,
	nextSteps,
	outputs,
	sessionInsights,
	webAccess,
];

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

export function webExtensionCommands(disabled: readonly string[]): WebExtensionCommands[] {
	return currentWebExtensions().flatMap(({ name, commands }) =>
		commands ? [{ extension: name, enabled: !disabled.includes(name), commands }] : [],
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
