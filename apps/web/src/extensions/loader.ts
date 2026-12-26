import type {
	ToolRegistrationOptions,
	ToolRenderer,
	WebExtension,
} from "@thinkrail/extension-api/web";
import { useSyncExternalStore } from "react";
import {
	removeInstalledToolRenderers,
	reserveInstalledOwner,
	setInstalledToolRenderers,
} from "../chat/toolRegistry";
import { nullProto } from "../lib";
import { clientErrorReport, getTransport, reportClientError } from "../transport";
import { supportsShellContributions } from "./compatibility";
import { isComponentType, shellContributions } from "./contributions";
import { adoptHostUtilities, dropHostUtilities } from "./hostUtilities";

export interface InstalledWebExtension {
	api?: string | undefined;
	name: string;
	url: string;
	styles?: string | undefined;
	shadowed?: readonly string[] | undefined;
	serverTools?: readonly string[] | undefined;
}

export type WebExtensionLoadFailure = "import" | "export" | "styles";

export type WebExtensionLoadResult =
	| { name: string; status: "loading" }
	| { name: string; status: "loaded"; tools: string[] }
	| { name: string; status: "failed"; reason: WebExtensionLoadFailure; message: string }
	| { name: string; status: "unloaded" };

export const PRE_RENDER_WAIT_MS = 1000;

export interface Stylesheet {
	/** Settles when the sheet has loaded, or was removed before it could. */
	ready: Promise<void>;
	/** Puts the sheet's native utilities into the app's cascade; only for an extension that is being registered. */
	adopt(): void;
	remove(): void;
}

export interface LoaderEnvironment {
	baseUrl(): string;
	importModule(url: string): Promise<unknown>;
	linkStylesheet(url: string): Stylesheet;
	report(error: unknown, reason: WebExtensionLoadFailure): void;
}

function linkStylesheet(url: string): Stylesheet {
	const link = document.createElement("link");
	link.rel = "stylesheet";
	link.href = url;
	link.dataset.thinkrailExtension = url;
	let settle = () => {};
	const ready = new Promise<void>((resolve, reject) => {
		settle = resolve;
		link.onload = () => resolve();
		link.onerror = () => reject(new Error("extension stylesheet failed to load"));
	});
	document.head.append(link);
	return {
		ready,
		adopt: () => adoptHostUtilities(link),
		remove() {
			link.remove();
			dropHostUtilities(link);
			settle();
		},
	};
}

export const browserLoaderEnvironment: LoaderEnvironment = {
	baseUrl: () => getTransport().httpBase(),
	importModule: (url) => import(/* @vite-ignore */ url),
	linkStylesheet,
	report: (error, reason) =>
		reportClientError(clientErrorReport("rejection", error, `extension-load:${reason}`)),
};

export type RegisteredExtension = WebExtension & { readonly generation?: number };

interface Slot {
	extension: RegisteredExtension;
	serverTools: readonly string[] | undefined;
}

interface LoaderState {
	reserved: Set<string>;
	slots: Map<string, Slot | undefined>;
	installed: readonly RegisteredExtension[];
	environment: LoaderEnvironment;
	stylesheets: Map<string, Stylesheet>;
	/** Linked by a load that has not registered yet. */
	pendingStylesheets: Map<string, Stylesheet>;
	generations: Map<string, number>;
	inflight: Map<string, Promise<WebExtensionLoadResult>>;
	results: ReadonlyMap<string, WebExtensionLoadResult>;
	listeners: Set<() => void>;
	synced: Map<string, string>;
}

const state: LoaderState = import.meta.hot?.data.webExtensionLoader ?? {
	environment: browserLoaderEnvironment,
	reserved: new Set(),
	slots: new Map(),
	installed: [],
	stylesheets: new Map(),
	pendingStylesheets: new Map(),
	generations: new Map(),
	inflight: new Map(),
	results: new Map(),
	listeners: new Set(),
	synced: new Map(),
};
if (import.meta.hot) import.meta.hot.data.webExtensionLoader = state;

export function reserveBundledNames(names: readonly string[]): void {
	state.reserved = new Set(names);
}

export function installedWebExtensions(): readonly RegisteredExtension[] {
	return state.installed;
}

function publishInstalled(): void {
	const next = [...state.slots.values()].flatMap((slot) => (slot ? [slot.extension] : []));
	if (
		next.length === state.installed.length &&
		next.every((item, i) => item === state.installed[i])
	)
		return;
	state.installed = next;
	for (const listener of state.listeners) listener();
}

export function setLoaderEnvironment(environment: LoaderEnvironment): void {
	state.environment = environment;
}

function setResult(name: string, result: WebExtensionLoadResult | undefined): void {
	const results = new Map(state.results);
	if (result) results.set(name, result);
	else results.delete(name);
	state.results = results;
	for (const listener of state.listeners) listener();
}

export function webExtensionLoads(): ReadonlyMap<string, WebExtensionLoadResult> {
	return state.results;
}

export function subscribeWebExtensionLoads(listener: () => void): () => void {
	state.listeners.add(listener);
	return () => {
		state.listeners.delete(listener);
	};
}

export function useWebExtensionLoads(): ReadonlyMap<string, WebExtensionLoadResult> {
	return useSyncExternalStore(subscribeWebExtensionLoads, webExtensionLoads, webExtensionLoads);
}

class LoadError extends Error {
	readonly reason: WebExtensionLoadFailure;

	constructor(reason: WebExtensionLoadFailure, cause: unknown) {
		super(cause instanceof Error ? cause.message : String(cause), { cause });
		this.reason = reason;
	}
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

const isFunction = (value: unknown) => typeof value === "function";
const isBoolean = (value: unknown) => typeof value === "boolean";
const oneOf =
	(...allowed: string[]) =>
	(value: unknown) =>
		typeof value === "string" && allowed.includes(value);

const REGISTRATION_OPTIONS: Record<keyof ToolRegistrationOptions, (value: unknown) => boolean> = {
	summary: isFunction,
	chrome: oneOf("card", "bare"),
	prominence: oneOf("routine", "primary"),
	width: oneOf("column", "content"),
	defaultExpanded: isBoolean,
	interactive: isBoolean,
	dock: isBoolean,
	composerSuggestions: isFunction,
};

function registrationOptionsOf(value: unknown): ToolRegistrationOptions | null {
	if (value === undefined) return {};
	if (!isObject(value)) return null;
	const options: Record<string, unknown> = {};
	for (const [key, accepts] of Object.entries(REGISTRATION_OPTIONS)) {
		const option = value[key];
		if (option === undefined) continue;
		if (!accepts(option)) return null;
		options[key] = option;
	}
	return options;
}

function webExtensionOf(module: unknown, descriptor: InstalledWebExtension): WebExtension | null {
	const candidate = isObject(module) ? module.default : undefined;
	if (!isObject(candidate) || typeof candidate.name !== "string") return null;
	const { name, api } = descriptor;
	const shell = supportsShellContributions(api);
	if (shell && candidate.name !== name) return null;
	const extension: WebExtension | null = shell ? shellContributions(name, candidate) : { name };
	if (!extension) return null;
	if (shell && candidate.toolRenderers === undefined) return extension;
	if (!isObject(candidate.toolRenderers) || (shell && Array.isArray(candidate.toolRenderers)))
		return null;
	const toolRenderers = nullProto<NonNullable<WebExtension["toolRenderers"]>>();
	for (const [tool, entry] of Object.entries(candidate.toolRenderers)) {
		if (!isObject(entry) || !isComponentType(entry.renderer)) return null;
		const options = registrationOptionsOf(entry.options);
		if (!options) return null;
		if (!descriptor.shadowed?.includes(tool))
			toolRenderers[tool] = { renderer: entry.renderer as ToolRenderer, options };
	}
	return { ...extension, toolRenderers };
}

/** A load that was superseded, unloaded or failed leaves nothing on the page, even if its bundle never settles. */
function dropPendingStylesheet(name: string): void {
	state.pendingStylesheets.get(name)?.remove();
	state.pendingStylesheets.delete(name);
}

async function fetchExtension(
	descriptor: InstalledWebExtension,
	environment: LoaderEnvironment,
): Promise<{ extension: WebExtension; stylesheet: Stylesheet | undefined }> {
	if (state.reserved.has(descriptor.name))
		throw new LoadError("export", new Error("extension name is reserved"));
	const base = environment.baseUrl();
	const stylesheet = descriptor.styles
		? environment.linkStylesheet(new URL(descriptor.styles, base).href)
		: undefined;
	if (stylesheet) state.pendingStylesheets.set(descriptor.name, stylesheet);
	const imported = environment
		.importModule(new URL(descriptor.url, base).href)
		.catch((error: unknown) => Promise.reject(new LoadError("import", error)));
	const styled = (stylesheet?.ready ?? Promise.resolve()).catch((error: unknown) =>
		Promise.reject(new LoadError("styles", error)),
	);
	try {
		const [module] = await Promise.all([imported, styled]);
		let extension: WebExtension | null;
		try {
			extension = webExtensionOf(module, descriptor);
		} catch (error) {
			throw new LoadError("export", error);
		}
		if (!extension)
			throw new LoadError("export", new Error("default export is not a WebExtension"));
		return { extension, stylesheet };
	} catch (error) {
		stylesheet?.remove();
		throw error;
	}
}

function superseded(name: string): Promise<WebExtensionLoadResult> | WebExtensionLoadResult {
	return state.inflight.get(name) ?? state.results.get(name) ?? { name, status: "unloaded" };
}

async function runLoad(
	descriptor: InstalledWebExtension,
	generation: number,
): Promise<WebExtensionLoadResult> {
	const { name } = descriptor;
	const current = () => state.generations.get(name) === generation;
	const environment = state.environment;
	let result: WebExtensionLoadResult;
	try {
		const { extension, stylesheet } = await fetchExtension(descriptor, environment);
		if (!current()) {
			stylesheet?.remove();
			return superseded(name);
		}
		try {
			stylesheet?.adopt();
		} catch (error) {
			throw new LoadError("styles", error);
		}
		state.pendingStylesheets.delete(name);
		state.stylesheets.get(name)?.remove();
		if (stylesheet) state.stylesheets.set(name, stylesheet);
		else state.stylesheets.delete(name);
		const toolRenderers = extension.toolRenderers ?? {};
		state.slots.set(name, {
			extension: { ...extension, generation },
			serverTools: descriptor.serverTools,
		});
		setInstalledToolRenderers(name, toolRenderers, descriptor.serverTools);
		result = { name, status: "loaded", tools: Object.keys(toolRenderers) };
	} catch (error) {
		if (!current()) return superseded(name);
		const failure = error instanceof LoadError ? error : new LoadError("import", error);
		environment.report(failure.cause, failure.reason);
		dropPendingStylesheet(name);
		state.stylesheets.get(name)?.remove();
		state.stylesheets.delete(name);
		state.slots.set(name, undefined);
		setInstalledToolRenderers(name, {});
		result = { name, status: "failed", reason: failure.reason, message: failure.message };
	}
	publishInstalled();
	setResult(name, result);
	return result;
}

function loadOne(descriptor: InstalledWebExtension): Promise<WebExtensionLoadResult> {
	const { name } = descriptor;
	const generation = (state.generations.get(name) ?? 0) + 1;
	state.generations.set(name, generation);
	if (!state.slots.has(name)) state.slots.set(name, undefined);
	reserveInstalledOwner(name);
	dropPendingStylesheet(name);
	setResult(name, { name, status: "loading" });
	const load = runLoad(descriptor, generation);
	state.inflight.set(name, load);
	void load.finally(() => {
		if (state.inflight.get(name) === load) state.inflight.delete(name);
	});
	return load;
}

export function loadWebExtensions(
	descriptors: readonly InstalledWebExtension[],
): Promise<WebExtensionLoadResult[]> {
	return Promise.all(descriptors.map(loadOne));
}

export function unloadWebExtension(name: string): boolean {
	const known = state.results.has(name);
	state.generations.set(name, (state.generations.get(name) ?? 0) + 1);
	state.inflight.delete(name);
	dropPendingStylesheet(name);
	state.stylesheets.get(name)?.remove();
	state.stylesheets.delete(name);
	state.slots.delete(name);
	state.synced.delete(name);
	const removed = removeInstalledToolRenderers(name);
	publishInstalled();
	setResult(name, undefined);
	return known || removed;
}

function descriptorKey(descriptor: InstalledWebExtension): string {
	return JSON.stringify([
		descriptor.url,
		descriptor.api,
		descriptor.styles ?? "",
		descriptor.shadowed ?? [],
		descriptor.serverTools ?? [],
	]);
}

export function syncWebExtensions(
	descriptors: readonly InstalledWebExtension[],
): Promise<WebExtensionLoadResult[]> {
	const wanted = new Map(
		descriptors.map((descriptor) => [descriptor.name, descriptorKey(descriptor)]),
	);
	for (const name of [...state.synced.keys()]) {
		if (wanted.has(name)) continue;
		unloadWebExtension(name);
	}
	// Both registries reserve precedence before imports settle. Move only the suffix
	// that is no longer in host order, without reloading its bundles or styles.
	const ordered = [...wanted.keys()];
	const held = [...state.slots.keys()].filter((name) => wanted.has(name));
	const mismatch = held.findIndex((name, i) => name !== ordered[i]);
	if (mismatch !== -1) {
		for (const name of ordered.slice(mismatch)) {
			const slot = state.slots.get(name);
			state.slots.delete(name);
			state.slots.set(name, slot);
			removeInstalledToolRenderers(name);
			if (slot)
				setInstalledToolRenderers(name, slot.extension.toolRenderers ?? {}, slot.serverTools);
			else reserveInstalledOwner(name);
		}
		publishInstalled();
	}
	const changed = descriptors.filter(
		(descriptor) => state.synced.get(descriptor.name) !== descriptorKey(descriptor),
	);
	for (const descriptor of changed) state.synced.set(descriptor.name, descriptorKey(descriptor));
	return loadWebExtensions(changed);
}
